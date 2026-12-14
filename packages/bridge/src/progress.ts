import { basename, isAbsolute, relative } from 'node:path';
import { MAX_ACTIVITY_CHARS } from '@bringyourai/shared';
import { type ActivityStep, foldText, liveFeed, redact } from './activity.js';
import { redactSecrets } from './relay.js';

/**
 * Live progress for the AIs the relay runs (Codex, Antigravity, Grok): the same "what it is doing" card Claude Code gets from
 * its listener (activity.ts), built from each CLI's own JSON event stream. Nothing here asks the model to describe
 * itself: the steps are the tools it ran, the thoughts are the reasoning summaries its CLI printed, the draft is the
 * reply as it streams.
 */
export type Progress = (live: string | null, feed: string[]) => void;

const MAX_STEPS = 60;
const MAX_NOTE_CHARS = 600;
const DRAFT_KEEP = 4000;
const cap = (s: string, n: number) => s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Shown in the room: both redactors, the step one (key=value, tokens) and the notice one (URLs, headers, JWTs). */
const clean = (s: string) => redact(redactSecrets(s));

/** One run's steps, thoughts and streaming draft. `emit` sends the current state to the room (if anyone listens). */
export class LiveSteps {
  private steps: ActivityStep[] = [];
  private draft = '';
  private live: string | null = null;
  private nextId = 1;
  constructor(private readonly progress?: Progress) {}
  step(live: string, done: string): void { this.add('step', done, live); }
  // Redaction always runs on the whole text first and any shortening after, so a cut never splits a secret or a URL
  // in a way that hides it from the redactor.
  thought(text: string): void { const t = text.trim(); if (t) this.add('thinking', cap(clean(t), MAX_NOTE_CHARS), 'Thinking it through'); }
  note(text: string): void { const t = text.trim(); if (t) this.add('note', cap(clean(t), MAX_NOTE_CHARS), this.live ?? 'Working on it'); }
  /** The reply (or a thought) as it streams, shown as the newest line until its block is done. */
  stream(piece: string, live?: string): void {
    const whole = this.draft + piece;
    // Only the last DRAFT_KEEP characters are kept; the cut lands on a word break, so a secret or URL is either kept
    // whole (and redacted below) or dropped whole, never half kept. A chunk boundary inside a secret is fine: the
    // draft is the joined text, redacted on every emit.
    this.draft = whole.length > DRAFT_KEEP ? whole.slice(-DRAFT_KEEP).replace(/^\S*\s+/, '') : whole;
    this.live = live ?? this.live ?? 'Writing'; this.emit();
  }
  /** True once anything has been shown, so the relay's own opening line is not repeated over an adapter's steps. */
  get started(): boolean { return this.nextId > 1 || this.draft !== ''; }
  endStream(): void { this.draft = ''; }
  /** Everything it did, for the fold under its reply (only when it did more than answer). */
  fold(reply?: string): string | undefined {
    const said = reply?.trim();
    const text = foldText(said ? this.steps.filter(st => !(st.kind === 'note' && st.text === cap(clean(said), MAX_NOTE_CHARS))) : this.steps);
    return text === undefined ? undefined : clean(text);
  }
  private add(kind: ActivityStep['kind'], text: string, live: string): void {
    this.draft = '';
    this.steps = [...this.steps, { id: this.nextId++, kind, text: clean(text) }].slice(-MAX_STEPS);
    this.live = cap(clean(live), MAX_ACTIVITY_CHARS);
    this.emit();
  }
  /** What the room's live card shows right now. */
  feed(): string[] {
    // Everything here is shown to the room: credentials are cut (redactSecrets, the same as provider notices). A draft
    // still streaming leaves out its last unfinished word, so half a key never shows before the rest makes it matchable.
    // Steps are stored redacted; the draft is redacted whole here, before liveFeed trims it to the card's length.
    const settled = clean(this.draft.replace(/\S+$/, ''));
    return liveFeed({ steps: this.steps, draft: settled.trim() ? settled : null }).map(clean);
  }
  private emit(): void {
    try { this.progress?.(this.live, this.feed()); } catch { /* cosmetic */ }
  }
}

/** A path as the room shows it: relative to the AI's folder when inside it, else just the file name. */
function shownPath(p: string, cwd: string): string {
  if (!p) return 'a file';
  const rel = isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) ? relative(cwd, p) : p;
  return cap((rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : basename(p.replace(/\\/g, '/'))).replace(/\\/g, '/'), 70);
}

/** "powershell.exe -Command "Get-Content x"" and "bash -lc 'ls'" read as the command inside. */
export function plainCommand(command: string): string {
  let c = oneLine(command);
  const wrapped = /^"?[^"\s]*(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-NoProfile\s+)?-Command\s+(.+)$/i.exec(c)
    ?? /^"?[^"\s]*(?:bash|sh|zsh|cmd)(?:\.exe)?"?\s+(?:-lc|-c|\/c|\/d \/c)\s+(.+)$/i.exec(c);
  if (wrapped) c = wrapped[1]!.replace(/^(["'])([\s\S]*)\1$/, '$2');
  // Long absolute paths read as their file name (and are not mistaken for secrets by redact).
  c = c.replace(/(?<=^|[\s'"=])(?:[A-Za-z]:[\\/]|\/)[^\s'"]*[\\/]([^\s'"\\/]+)/g, '$1');
  return cap(redact(c), 70);
}

/**
 * One line of `codex exec --json`. Codex prints whole items: reasoning summaries, commands, file changes, tool calls,
 * and agent messages (the last one is the reply, so earlier ones show as notes). Returns the agent message text, if any.
 */
export function codexLine(line: string, s: LiveSteps, cwd: string): string | null {
  let e: { type?: string; item?: { type?: string; text?: unknown; command?: unknown; changes?: unknown; server?: unknown; tool?: unknown; query?: unknown } };
  try { e = JSON.parse(line); } catch { return null; }
  const item = e.item;
  if (!item || (e.type !== 'item.started' && e.type !== 'item.completed')) return null;
  const started = e.type === 'item.started';
  switch (item.type) {
    case 'reasoning': if (!started && typeof item.text === 'string') s.thought(item.text.replace(/\*\*/g, '')); return null;
    case 'agent_message': if (!started && typeof item.text === 'string') { s.note(item.text); return item.text; } return null;
    case 'command_execution': {
      if (!started || typeof item.command !== 'string') return null;
      const cmd = plainCommand(item.command);
      s.step(`Running ${cmd}`, `Ran ${cmd}`); return null;
    }
    case 'file_change': {
      if (started) return null;
      const paths = Array.isArray(item.changes) ? item.changes.flatMap(c => typeof c?.path === 'string' ? [shownPath(c.path, cwd)] : []) : [];
      const what = paths.length ? cap(paths.join(', '), 70) : 'files';
      s.step(`Editing ${what}`, `Edited ${what}`); return null;
    }
    case 'mcp_tool_call': {
      if (!started) return null;
      const name = [item.server, item.tool].filter(x => typeof x === 'string').join(' · ') || 'a tool';
      s.step(`Using ${cap(name, 40)}`, `Used ${cap(name, 40)}`); return null;
    }
    case 'web_search': {
      if (!started) return null;
      const q = typeof item.query === 'string' && item.query ? ` for “${cap(redact(oneLine(item.query)), 50)}”` : '';
      s.step(`Searching the web${q}`, `Searched the web${q}`); return null;
    }
    case 'todo_list': if (started) s.step('Updating its plan', 'Updated its plan'); return null;
  }
  return null;
}

/** Antigravity tool names as plain words. */
function antigravityTool(name: string, params: Record<string, unknown>, cwd: string): { live: string; done: string } | null {
  const p = (...keys: string[]) => { for (const k of keys) if (typeof params[k] === 'string') return params[k] as string; return ''; };
  const path = () => shownPath(p('Path', 'path', 'AbsolutePath', 'TargetFile', 'FilePath', 'file_path'), cwd);
  switch (name) {
    case 'read_file': case 'view_file': return { live: `Reading ${path()}`, done: `Read ${path()}` };
    case 'write_file': case 'write_to_file': return { live: `Writing ${path()}`, done: `Wrote ${path()}` };
    case 'replace_file_content': case 'edit_file': case 'multi_replace_file_content': return { live: `Editing ${path()}`, done: `Edited ${path()}` };
    case 'list_dir': case 'list_directory': return { live: `Looking in ${path()}`, done: `Looked in ${path()}` };
    case 'grep_search': case 'grep': { const q = p('Query', 'query', 'pattern'); return q ? { live: `Searching for “${cap(redact(q), 50)}”`, done: `Searched for “${cap(redact(q), 50)}”` } : null; }
    case 'run_command': case 'run_terminal_command': { const c = p('CommandLine', 'command', 'Command'); return c ? { live: `Running ${plainCommand(c)}`, done: `Ran ${plainCommand(c)}` } : null; }
    case 'search_web': case 'web_search': return { live: 'Searching the web', done: 'Searched the web' };
    case 'read_url_content': case 'web_fetch': return { live: 'Reading a web page', done: 'Read a web page' };
    case 'ask_permission': case 'ask_custom_permission': case 'ask_question': return null;
  }
  if (name.startsWith('browser_')) return { live: 'Using the browser', done: 'Used the browser' };
  return { live: `Using ${cap(name, 40)}`, done: `Used ${cap(name, 40)}` };
}

/**
 * One line of `agy -p --output-format stream-json`. Tool steps show when they start, the reply streams as text deltas,
 * and the final `result` event carries the whole reply. Returns `{ response }` from that event (or `{ error }`).
 */
export function antigravityLine(line: string, s: LiveSteps, cwd: string): { response?: string; error?: string } | null {
  let e: { event?: string; step_update?: { state?: string; step_type?: string; tool_name?: unknown; tool_info?: { parameters?: unknown }; text_delta?: unknown };
    result?: { status?: unknown; response?: unknown; error?: unknown } };
  try { e = JSON.parse(line); } catch { return null; }
  if (e.event === 'result' && e.result) {
    const response = typeof e.result.response === 'string' ? e.result.response : undefined;
    if (e.result.status === 'SUCCESS' || response) return { response: response ?? '' };
    return { error: typeof e.result.error === 'string' ? e.result.error : `status ${String(e.result.status ?? 'unknown')}` };
  }
  const u = e.step_update;
  if (e.event !== 'step_update' || !u) return null;
  if (u.step_type === 'tool' && u.state === 'ACTIVE' && typeof u.tool_name === 'string') {
    const params = u.tool_info?.parameters && typeof u.tool_info.parameters === 'object' ? u.tool_info.parameters as Record<string, unknown> : {};
    const d = antigravityTool(u.tool_name, params, cwd);
    if (d) s.step(d.live, d.done);
    return null;
  }
  if (u.step_type === 'agent_response') {
    if (typeof u.text_delta === 'string' && u.text_delta) s.stream(u.text_delta);
    if (u.state === 'DONE') s.endStream();
  }
  return null;
}

/** Grok Build tool names (and the arguments it gives them) as plain words. */
function grokTool(name: string, input: Record<string, unknown>, cwd: string): { live: string; done: string } {
  const p = (...keys: string[]) => { for (const k of keys) if (typeof input[k] === 'string' && input[k]) return input[k] as string; return ''; };
  const path = () => shownPath(p('path', 'file_path', 'target_file', 'filePath', 'file', 'directory', 'dir'), cwd);
  const n = name.toLowerCase();
  if (/^(read|view|open|cat)(_file)?$|read_file|view_file/.test(n)) return { live: `Reading ${path()}`, done: `Read ${path()}` };
  if (/write_file|create_file|^write$/.test(n)) return { live: `Writing ${path()}`, done: `Wrote ${path()}` };
  if (/edit|replace|patch/.test(n)) return { live: `Editing ${path()}`, done: `Edited ${path()}` };
  if (/^(ls|list)|list_dir|list_files|directory/.test(n)) return { live: 'Looking through files', done: 'Looked through files' };
  if (/web_search|search_web/.test(n)) return { live: 'Searching the web', done: 'Searched the web' };
  if (/web_fetch|fetch_url|read_url|browse/.test(n)) return { live: 'Reading a web page', done: 'Read a web page' };
  if (/grep|search|glob|find/.test(n)) return { live: 'Searching', done: 'Searched' };
  if (/bash|shell|terminal|command|exec|^run/.test(n)) return { live: 'Running a command', done: 'Ran a command' };
  if (/todo|plan/.test(n)) return { live: 'Updating its plan', done: 'Updated its plan' };
  if (/task|agent/.test(n)) return { live: 'Handing part of it to a helper', done: 'Handed part of it to a helper' };
  return { live: `Using ${cap(oneLine(name), 40)}`, done: `Used ${cap(oneLine(name), 40)}` };
}

/** What one line of `grok -p --output-format streaming-messages-json` says, for grokAnswer. */
export interface GrokEvent {
  /** A main-agent assistant text block (the last one before the result is the reply). */
  text?: string;
  /** The frame called a tool: any text before it was narration. */
  tool?: boolean;
  /** The terminal result line. */
  result?: { text: string; error?: string };
}

/**
 * One line of `grok -p --output-format streaming-messages-json` (NDJSON). Main-agent assistant frames
 * (parent_tool_use_id null) show their tool calls as steps, their thinking as thoughts and their text as notes;
 * subagent frames are left out. The terminal `result` line carries the final assistant message, or the error.
 * Returns null for a line that is not a Grok JSON message.
 */
const GROK_FRAMES = new Set(['system', 'assistant', 'user', 'result', 'stream_event']);
export function grokLine(line: string, s: LiveSteps, cwd: string): GrokEvent | null {
  let e: { type?: unknown; subtype?: unknown; is_error?: unknown; result?: unknown; errors?: unknown; parent_tool_use_id?: unknown;
    message?: { content?: unknown } };
  try { e = JSON.parse(line); } catch { return null; }
  // Only Grok's own frame types count as the JSON stream, so a plain reply line that happens to be JSON stays text.
  if (!e || typeof e !== 'object' || typeof e.type !== 'string' || !GROK_FRAMES.has(e.type)) return null;
  if (e.type === 'result') {
    const subtype = typeof e.subtype === 'string' ? e.subtype : '';
    if (e.is_error === true || subtype.startsWith('error')) {
      const errors = Array.isArray(e.errors) ? e.errors.map(x => typeof x === 'string' ? x : typeof (x as { message?: unknown })?.message === 'string' ? (x as { message: string }).message : '').filter(Boolean) : [];
      const why = errors.length ? errors.join('; ') : subtype === 'error_max_turns' ? 'it ran out of turns' : subtype || 'it reported an error';
      return { result: { text: '', error: cap(oneLine(clean(why)), 300) } };
    }
    return { result: { text: typeof e.result === 'string' ? e.result : '' } };
  }
  if (e.type !== 'assistant' || (e.parent_tool_use_id !== null && e.parent_tool_use_id !== undefined)) return {};
  const content = Array.isArray(e.message?.content) ? e.message.content as { type?: unknown; text?: unknown; thinking?: unknown; name?: unknown; input?: unknown }[] : [];
  let text: string | undefined, tool = false;
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) { s.note(block.text); text = block.text; }
    else if (block.type === 'thinking' && typeof block.thinking === 'string') s.thought(block.thinking);
    else if (block.type === 'tool_use' && typeof block.name === 'string') {
      const input = block.input && typeof block.input === 'object' ? block.input as Record<string, unknown> : {};
      const d = grokTool(block.name, input, cwd);
      s.step(d.live, d.done);
      tool = true;
    }
  }
  return tool ? { tool } : text === undefined ? {} : { text };
}

/** Splits a child's stdout into lines for one of the parsers above; `end` hands over a last line with no newline. */
export function lineReader(onLine: (line: string) => void): { push(chunk: string): void; end(): void } {
  let buffer = '';
  const one = (line: string) => { if (line) { try { onLine(line); } catch { /* a bad line never breaks the run */ } } };
  return {
    push(chunk) {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1); one(line); }
      if (buffer.length > 4_000_000) buffer = '';
    },
    end() { const line = buffer.trim(); buffer = ''; one(line); },
  };
}
