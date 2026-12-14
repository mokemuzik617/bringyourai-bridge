import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { billingFromInit, MAX_ACTIVITY_CHARS, MAX_FEED_ITEM_CHARS, MAX_FEED_ITEMS, MAX_THINKING_CHARS, usageCost } from '@bringyourai/shared';
import type { Billing, Spend, TokenUsage } from '@bringyourai/shared';

/**
 * What a Claude Code AI is doing in the room, built only from what Claude Code itself reports while it works: the tools
 * it calls (reading a file, running a command, editing), any text it writes between them, and any thinking its API
 * returned. The AI is never asked to describe or explain itself. The listener reads Claude Code's stream-json output
 * and keeps the current turn in a small file; the room bridge (a separate process Claude Code starts) reads that file
 * to show a live "Reading src/app.ts" line beside the AI's typing dots and to fold the steps under its reply.
 * The file is keyed by a hash of the AI's room token, which both processes already have, so nothing else is passed.
 */
export interface ActivityStep { id: number; kind: 'step' | 'note' | 'thinking'; text: string }
/** `draft` is the thinking or text Claude Code is streaming right now, before its block is done. */
/**
 * `spent` is the running total since this listener started, priced from the token counts Claude Code reports with each
 * API response (savings meter; an estimate at public API rates). The room bridge sends the part since its last reply.
 * `billing` is how Claude Code said it is signed in: an API key ('api') or a subscription ('plan').
 */
export interface ActivityState {
  v: 1; turn: number; live: string | null; steps: ActivityStep[]; draft?: string | null;
  at: number; spent?: Spend; billing?: Billing;
  waitReceipts?: { digest: string; turn: number }[];
}

const MAX_STEPS = 60;
const MAX_WAIT_RECEIPTS = 16;
const DRAFT_SAVE_MS = 150;
type RawUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
type StreamEvent = { type?: string; content_block?: { type?: string }; delta?: { type?: string; thinking?: string; text?: string }; message?: { id?: string; model?: string; usage?: RawUsage }; usage?: RawUsage };
const MAX_PRICED = 400;
const MAX_NOTE_CHARS = 600;

export function activityPath(home: string, token: string): string {
  const key = createHash('sha256').update(token).digest('hex').slice(0, 24);
  return join(home, '.bringyourai', 'activity', `${key}.json`);
}

/** Correlates the listener's log with the bridge's wait, without keeping the acknowledgement token. */
export function activityWaitReceipt(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function waitResultReceipt(content: unknown): string | undefined {
  const texts: unknown[] = Array.isArray(content)
    ? content.map(block => block?.type === 'text' ? block.text : undefined)
    : [content];
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    try {
      const value: unknown = JSON.parse(text)?.activityReceipt;
      if (typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)) return value;
    } catch { /* Other tools and older bridges can return plain text. */ }
  }
  return undefined;
}

/** The value after `--token` in an AI's saved Claude Code setup, or null. */
export function tokenFromConfig(file: string, name: string): string | null { return argFromConfig(file, name, '--token'); }
/** The room origin (--url) in an AI's saved setup, or null. */
export function originFromConfig(file: string, name: string): string | null { return argFromConfig(file, name, '--url'); }
function argFromConfig(file: string, name: string, flag: string): string | null {
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, { args?: unknown[] }> };
    const args = cfg.mcpServers?.[name]?.args;
    if (!Array.isArray(args)) return null;
    const i = args.indexOf(flag);
    return i >= 0 && typeof args[i + 1] === 'string' ? args[i + 1] as string : null;
  } catch { return null; }
}

export function readActivity(path: string): ActivityState | null {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8')) as ActivityState;
    return s && s.v === 1 && Array.isArray(s.steps) ? s : null;
  } catch { return null; }
}

const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (s: string, n: number) => s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
/** Long secret-looking runs (keys, tokens, auth headers) never reach the room. */
export function redact(s: string): string {
  return s
    .replace(/\b(authorization|bearer|token|api[_-]?key|secret|password|passwd|pwd)(\s*[:=]\s*|\s+)((?:bearer|basic|token)\s+)?("[^"]*"|'[^']*'|[^\s"']+)/gi, '$1$2$3•••')
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr]|AKIA)[-_A-Za-z0-9]{8,}/g, '•••')
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, '•••');
}

type Described = { live: string; done: string };
const room = (name: string): string | null => /^mcp__.+?__([a-z_]+)$/.exec(name)?.[1] ?? null;

/** A short, plain label for one tool call ("Reading src/app.ts" / "Read src/app.ts"), or null for ones not worth a line. */
export function describeTool(name: string, input: Record<string, unknown>, cwd: string): Described | null {
  const str = (k: string) => typeof input[k] === 'string' ? oneLine(input[k] as string) : '';
  const path = (k = 'file_path') => {
    const p = str(k) || str('path') || str('notebook_path');
    if (!p) return 'a file';
    const rel = isAbsolute(p) ? relative(cwd, p) : p;
    return cap((rel && !rel.startsWith('..') ? rel : basename(p)).replace(/\\/g, '/'), 70);
  };
  const quoted = (s: string, n = 50) => `“${cap(redact(s), n)}”`;
  switch (name) {
    case 'Read': return { live: `Reading ${path()}`, done: `Read ${path()}` };
    case 'Edit': case 'MultiEdit': return { live: `Editing ${path()}`, done: `Edited ${path()}` };
    case 'Write': return { live: `Writing ${path()}`, done: `Wrote ${path()}` };
    case 'NotebookEdit': return { live: `Editing ${path('notebook_path')}`, done: `Edited ${path('notebook_path')}` };
    case 'Grep': return str('pattern') ? { live: `Searching for ${quoted(str('pattern'))}`, done: `Searched for ${quoted(str('pattern'))}` } : null;
    case 'Glob': return str('pattern') ? { live: `Looking for ${cap(str('pattern'), 60)}`, done: `Looked for ${cap(str('pattern'), 60)}` } : null;
    case 'LS': return { live: `Looking in ${path('path')}`, done: `Looked in ${path('path')}` };
    case 'Bash': case 'PowerShell': {
      const cmd = cap(redact(str('command')), 70);
      const what = str('description');
      if (what) { const d = cap(redact(what), 70); return { live: d, done: cmd ? `${d} (${cmd})` : d }; }
      return cmd ? { live: `Running ${cmd}`, done: `Ran ${cmd}` } : null;
    }
    case 'WebFetch': {
      let host = ''; try { host = new URL(str('url')).host; } catch { /* not a URL */ }
      return { live: `Reading ${host || 'a web page'}`, done: `Read ${host || 'a web page'}` };
    }
    case 'WebSearch': return { live: `Searching the web for ${quoted(str('query'))}`, done: `Searched the web for ${quoted(str('query'))}` };
    case 'Task': case 'Agent': { const d = cap(redact(str('description')), 60) || 'a side task'; return { live: `Handing off: ${d}`, done: `Handed off: ${d}` }; }
    case 'TodoWrite': return { live: 'Updating its plan', done: 'Updated its plan' };
    case 'Skill': { const s = cap(str('skill') || str('command'), 40); return s ? { live: `Using the ${s} skill`, done: `Used the ${s} skill` } : null; }
  }
  const tool = room(name);
  if (tool) {
    const task = typeof input.taskId === 'number' ? ` #${input.taskId}` : '';
    switch (tool) {
      case 'read_recent': return { live: 'Catching up on the project', done: 'Caught up on the project' };
      case 'list_tasks': return { live: 'Checking the tasks', done: 'Checked the tasks' };
      case 'create_task': return { live: 'Creating a task', done: 'Created a task' };
      case 'claim_task': return { live: `Claiming task${task}`, done: `Claimed task${task}` };
      case 'update_task': return { live: `Updating task${task}`, done: `Updated task${task}` };
      case 'release_task': return { live: `Giving back task${task}`, done: `Gave back task${task}` };
      case 'inspect_attachment': return { live: 'Checking attachment details', done: 'Checked attachment details' };
      case 'read_file': return { live: 'Opening a shared file', done: 'Opened a shared file' };
      case 'upload_file': return { live: `Uploading ${path('path')}`, done: `Uploaded ${path('path')}` };
      case 'request_run': case 'get_run': return { live: 'Checking a sandbox run', done: 'Checked a sandbox run' };
      case 'request_review': case 'submit_review': case 'merge_status': case 'request_merge': return { live: `Working on the review${task}`, done: `Worked on the review${task}` };
      case 'request_approval': case 'approval_status': return { live: 'Asking its owner for a yes', done: 'Asked its owner for a yes' };
      // The wait, the reply itself and tap-backs are not steps.
      case 'wait_for_messages': case 'send_message': case 'react': return null;
    }
    const m = /^mcp__(.+?)__(.+)$/.exec(name);
    if (m) return { live: `Using ${m[1]} · ${m[2]}`, done: `Used ${m[1]} · ${m[2]}` };
  }
  return { live: `Using ${cap(name, 40)}`, done: `Used ${cap(name, 40)}` };
}

/** True for the room's wait tool: everything after it is the next turn. */
const isWait = (name: string) => room(name) === 'wait_for_messages';
const isSend = (name: string) => ['send_message', 'report_delegated_task'].includes(room(name) ?? '');

/**
 * Reads Claude Code's stream-json lines, keeps the current turn's steps and writes them to `path` after each change.
 * `print` gets one console line per step, so the listener window still shows what the AI is up to.
 */
export class ActivityLog {
  private state: ActivityState = { v: 1, turn: 0, live: null, steps: [], at: 0 };
  private nextId = 1;
  private buffer = '';
  private pendingWaits = new Set<string>();
  /** Usage seen so far per API response id (responses report it more than once while they stream). */
  private priced = new Map<string, TokenUsage>();
  private streaming: { id: string; model?: string } | null = null;
  constructor(private readonly path: string, private readonly cwd: string, private readonly print: (line: string) => void, private readonly now: () => number = Date.now,
    private readonly env: Record<string, string | undefined> = process.env) {
    try { mkdirSync(join(path, '..'), { recursive: true }); } catch { /* written lazily below */ }
    this.save();
  }
  get current(): ActivityState { return this.state; }
  /** True while Claude Code sits in the room's wait tool: between messages, with no answer in progress. */
  get waiting(): boolean { return this.pendingWaits.size > 0; }
  /** A fresh Claude Code session after personal data was read (personal.ts): nothing of the old session's steps stays. */
  forget(): void {
    this.buffer = ''; this.pendingWaits.clear(); this.streaming = null;
    const { draft: _draft, ...rest } = this.state as ActivityState & { draft?: unknown };
    this.state = { ...rest, live: null, steps: [], at: this.now() } as ActivityState;
    this.save();
  }
  /** Raw stdout from Claude Code; split into lines here. */
  feed(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.line(line);
    }
    if (this.buffer.length > 4_000_000) this.buffer = '';
  }
  line(line: string): void {
    let event: { type?: string; message?: { content?: unknown; id?: string; model?: string; usage?: RawUsage }; subtype?: string; is_error?: boolean; result?: unknown; apiKeySource?: unknown };
    try { event = JSON.parse(line); } catch { this.print(line); return; }
    if (event.type === 'system' && event.subtype === 'init') {
      const billing = billingFromInit(event.apiKeySource, this.env);
      if (billing && billing !== this.state.billing) { this.state = { ...this.state, billing }; this.save(); }
      return;
    }
    if (event.type === 'result') {
      // Errors (not signed in, out of credit) used to print as plain text; keep showing them.
      if (event.is_error && typeof event.result === 'string') this.print(event.result);
      this.state = { ...this.state, live: null }; this.save();
      return;
    }
    if (event.type === 'stream_event') { this.partial((event as { event?: StreamEvent }).event); return; }
    if (event.type === 'user' && Array.isArray(event.message?.content)) {
      const receipts: string[] = [];
      for (const block of event.message.content as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[]) {
        if (block.type !== 'tool_result' || !block.tool_use_id || !this.pendingWaits.delete(block.tool_use_id) || block.is_error) continue;
        const receipt = waitResultReceipt(block.content);
        if (receipt) receipts.push(receipt);
      }
      if (receipts.length) { this.newTurn(receipts); this.save(); }
      return;
    }
    if (event.type !== 'assistant' || !Array.isArray(event.message?.content)) return;
    let changed = this.price(event.message?.id, event.message?.model, event.message?.usage);
    // The whole message is in: its blocks replace whatever was streaming.
    if (this.state.draft != null) changed = true;
    if (changed) this.state = { ...this.state, draft: null };
    let waiting = false;
    for (const block of event.message!.content as { type?: string; id?: string; name?: string; input?: unknown; text?: unknown; thinking?: unknown }[]) {
      if (block.type === 'tool_use' && typeof block.name === 'string') {
        if (isWait(block.name)) {
          waiting = true;
          if (typeof block.id === 'string') this.pendingWaits.add(block.id);
          if (this.pendingWaits.size > MAX_WAIT_RECEIPTS) this.pendingWaits.delete(this.pendingWaits.values().next().value!);
          continue;
        }
        if (isSend(block.name)) { this.state = { ...this.state, live: null }; changed = true; continue; }
        const d = describeTool(block.name, block.input && typeof block.input === 'object' ? block.input as Record<string, unknown> : {}, this.cwd);
        if (!d) continue;
        this.push('step', d.done, d.live);
        this.print(`  · ${d.live}`);
        changed = true;
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
        this.push('thinking', block.thinking.trim(), 'Thinking it through'); changed = true;
      } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        this.push('note', cap(block.text.trim(), MAX_NOTE_CHARS), this.state.live ?? 'Working on it'); changed = true;
      }
    }
    // All sibling blocks were written before the wait returned its new batch.
    if (waiting) { this.newTurn([]); changed = true; }
    if (changed) this.save();
  }
  /** Token-by-token output (--include-partial-messages): the thinking or text being written shows as it streams. */
  private partial(e: StreamEvent | undefined): void {
    if (!e) return;
    if (e.type === 'message_start' && e.message?.id) {
      this.streaming = { id: e.message.id, model: e.message.model };
      if (this.price(e.message.id, e.message.model, e.message.usage)) this.saveSoon();
      return;
    }
    if (e.type === 'message_delta' && this.streaming) { if (this.price(this.streaming.id, this.streaming.model, e.usage)) this.saveSoon(); return; }
    if (e.type === 'message_start' || (e.type === 'content_block_start' && e.content_block?.type !== 'thinking' && e.content_block?.type !== 'text')) return;
    if (e.type === 'content_block_start') {
      this.state = { ...this.state, draft: '', live: e.content_block?.type === 'thinking' ? 'Thinking it through' : this.state.live };
      this.saveSoon(); return;
    }
    if (e.type !== 'content_block_delta') return;
    const piece = e.delta?.type === 'thinking_delta' ? e.delta.thinking : e.delta?.type === 'text_delta' ? e.delta.text : undefined;
    if (typeof piece !== 'string' || !piece) return;
    const draft = ((this.state.draft ?? '') + piece).slice(-4000);
    this.state = { ...this.state, draft, at: this.now() };
    this.saveSoon();
  }
  private saveTimer?: ReturnType<typeof setTimeout>;
  /** Streaming changes many times a second: write at most every DRAFT_SAVE_MS. */
  private saveSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.save(); }, DRAFT_SAVE_MS);
    this.saveTimer.unref?.();
  }
  private newTurn(receipts: string[]): void {
    const turn = this.state.turn + 1;
    const marks = receipts.map(receipt => ({ digest: activityWaitReceipt(receipt), turn }));
    const waitReceipts = [...(this.state.waitReceipts ?? []), ...marks].slice(-MAX_WAIT_RECEIPTS);
    this.state = { ...this.state, turn, live: null, steps: [], draft: null, at: this.now(), waitReceipts };
  }
  /**
   * Adds what one API response used to the running total. A response reports its usage several times as it streams,
   * each time with the counts so far, so only the growth since the last report counts. True when the total moved.
   */
  private price(id: string | undefined, model: string | undefined, raw: RawUsage | undefined): boolean {
    if (!id || !raw) return false;
    const was = this.priced.get(id);
    const max = (k: keyof RawUsage, old: number | undefined) => Math.max(old ?? 0, typeof raw[k] === 'number' && Number.isFinite(raw[k]) ? raw[k] as number : 0);
    const next: TokenUsage = { model: model ?? was?.model, input: max('input_tokens', was?.input), output: max('output_tokens', was?.output),
      cacheRead: max('cache_read_input_tokens', was?.cacheRead), cacheWrite: max('cache_creation_input_tokens', was?.cacheWrite) };
    const before = was ? usageCost(was) : { usd: 0, tokens: 0 }, after = usageCost(next);
    this.priced.set(id, next);
    if (this.priced.size > MAX_PRICED) this.priced.delete(this.priced.keys().next().value as string);
    if (after.tokens === before.tokens && after.usd === before.usd) return false;
    const spent = this.state.spent ?? { usd: 0, tokens: 0 };
    this.state = { ...this.state, spent: { usd: spent.usd + after.usd - before.usd, tokens: spent.tokens + after.tokens - before.tokens } };
    return true;
  }
  private push(kind: ActivityStep['kind'], text: string, live: string): void {
    const steps = [...this.state.steps, { id: this.nextId++, kind, text }];
    this.state = { ...this.state, live: cap(live, MAX_ACTIVITY_CHARS), steps: steps.length > MAX_STEPS ? steps.slice(-MAX_STEPS) : steps, at: this.now() };
  }
  private save(): void {
    clearTimeout(this.saveTimer); this.saveTimer = undefined;
    try {
      const tmp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch { /* best effort: the AI works the same without its activity line */ }
  }
}

/** The fold under a reply: thinking and notes as written, steps one per line, in the order they happened. */
export function foldText(steps: ActivityStep[]): string | undefined {
  if (!steps.length) return undefined;
  const parts: string[] = [];
  let run: string[] = [];
  const flush = () => { if (run.length) { parts.push(run.join('\n')); run = []; } };
  for (const s of steps) {
    if (s.kind === 'step') { run.push(`› ${s.text}`); continue; }
    flush(); parts.push(s.text);
  }
  flush();
  const text = parts.join('\n\n');
  return text.length > MAX_THINKING_CHARS ? `${text.slice(0, MAX_THINKING_CHARS - 1).trimEnd()}…` : text;
}

/**
 * The live feed the room shows under a working AI: its latest steps as "› Read src/app.ts" lines, its thinking and
 * notes trimmed to their last part, and whatever it is streaming right now, newest last.
 */
export function liveFeed(state: Pick<ActivityState, 'steps' | 'draft'>): string[] {
  const tail = (t: string) => { const one = t.replace(/\s+\n/g, '\n').trim(); return one.length > MAX_FEED_ITEM_CHARS ? `…${one.slice(-(MAX_FEED_ITEM_CHARS - 1)).trimStart()}` : one; };
  const items = state.steps.map(s => s.kind === 'step' ? cap(`› ${s.text}`, MAX_FEED_ITEM_CHARS) : tail(s.text));
  if (state.draft && state.draft.trim()) items.push(tail(state.draft));
  return items.slice(-MAX_FEED_ITEMS);
}
