import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Personal tools: with its owner's say-so (the Personal tools switch in My AIs), a Claude Code AI may use the owner's own
 * claude.ai connectors (Google Calendar, Gmail, Drive...) to answer the owner. Three rules keep that data with the owner:
 *
 * 1. Only the owner's own messages unlock them. After each wait_for_messages the room bridge records whether the batch
 *    holds only messages the room server stamped as the owner's; a PreToolUse hook (the script below) denies every
 *    personal tool otherwise, and every tool that is not a read.
 * 2. Once a personal tool ran, the AI is "holding personal data": the hook then denies everything that could carry it out
 *    of the room (commands, file edits, web fetches, other MCP servers, task and note tools), and the bridge sends every
 *    reply as a private message only the owner can see (the room server enforces that audience).
 * 3. Then the session ends. On its next wait_for_messages the bridge asks the listener to restart Claude Code, so the
 *    data is not still in its context when someone else talks to it.
 *
 * The state lives in a small owner-only file keyed by the AI's room token, like the steer file.
 */
export interface PersonalState {
  v: 1;
  /** The listener started this AI with personal tools on. Without the file nothing here applies. */
  enabled: boolean;
  /** The batch the AI is working on came only from its owner (`<file>.owner`, written by the room bridge only). */
  owner: boolean;
  /** A personal tool ran in this session (`<file>.used`, created by the hook only, never removed mid-session). */
  used: boolean;
  /** The bridge asks the listener to restart Claude Code (`<file>.reset`). */
  reset?: boolean;
  /** The owner chose Read and write in My AIs: the personal connectors may also change things (still owner-only). */
  write?: true;
}
// Three writers, three files, so no one's write can undo another's: the listener writes the main file once per session,
// the bridge the owner flag, the hook the used marker (created exclusively). A missing or unreadable file reads as the
// stricter value: not the owner, already used.

export function personalPath(home: string, token: string): string {
  const key = createHash('sha256').update(token).digest('hex').slice(0, 24);
  return join(home, '.bringyourai', 'personal', `${key}.json`);
}

const exists = (path: string) => { try { statSync(path); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; } };

export function readPersonal(path: string): PersonalState | null {
  let main: { v?: unknown; enabled?: unknown; write?: unknown };
  try { main = JSON.parse(readFileSync(path, 'utf8')) as typeof main; } catch { return null; }
  if (!main || main.v !== 1 || main.enabled !== true) return null;
  let owner = false;
  try { owner = readFileSync(`${path}.owner`, 'utf8').trim() === '1'; } catch { owner = false; }
  return { v: 1, enabled: true, owner, used: exists(`${path}.used`), ...(exists(`${path}.reset`) ? { reset: true } : {}), ...(main.write === true ? { write: true as const } : {}) };
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

/** The room bridge, after each wait: is this batch only the owner's? A failed write removes the flag (fails closed). */
export function setPersonalOwner(path: string, owner: boolean): void {
  if (!readPersonal(path)) return;
  try { if (owner) writeAtomic(`${path}.owner`, '1'); else rmSync(`${path}.owner`, { force: true }); }
  catch { try { rmSync(`${path}.owner`, { force: true }); } catch { /* the hook then reads a torn flag as not the owner */ } }
}
/** The hook's mark (also used by tests): a personal tool ran in this session. */
export function markPersonalUsed(path: string): void {
  try { writeFileSync(`${path}.used`, '1', { flag: 'wx', mode: 0o600 }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
}
/** The bridge asks the listener for a fresh session. */
export function requestPersonalReset(path: string): void {
  try { writeFileSync(`${path}.reset`, '1', { mode: 0o600 }); } catch { /* the listener then restarts on its next exit */ }
}

/** A fresh Claude Code session: on with nothing used, or every file removed when the switch is off. `write`: Read and write. */
export function startPersonal(path: string, enabled: boolean, write = false): void {
  for (const f of [`${path}.owner`, `${path}.used`, `${path}.reset`]) rmSync(f, { force: true });
  if (!enabled) { rmSync(path, { force: true }); return; }
  writeAtomic(path, JSON.stringify({ v: 1, enabled: true, ...(write ? { write: true } : {}) }));
}

/** claude.ai connectors in Claude Code: `mcp__claude_ai_<Connector>__<tool>`. */
export const PERSONAL_TOOL = /^mcp__claude_ai_([A-Za-z0-9_]+?)__([A-Za-z0-9_-]+)$/;
/**
 * The connectors that count as personal tools: the owner's own calendar, mail and files. Others (web fetchers,
 * databases, chat apps) stay off, so nothing read here can be carried out through another connector's arguments.
 */
export const PERSONAL_CONNECTOR = /^(Google_Calendar|Gmail|Google_Drive|Google_Docs|Google_Sheets|Google_Slides|Outlook|Microsoft_Outlook|Microsoft_365|Outlook_Calendar)(_[0-9a-f]{6,})?$/;
/** The connector tools that only read: list, get, search, read... Anything else (create, send, delete) stays off. */
export const PERSONAL_READ = /^(list|get|search|read|find|suggest|download|show|view|describe)(_|-|$)/i;
/**
 * Read and write fails closed. A personal connector tool that is not a read gets through only when the check below finds
 * it on a short list of changes that stay inside the owner's own account, with nothing in its input that reaches another
 * person or a shared place:
 *  - events on the owner's main calendar: create one with no guests from a short field list, or move an existing one
 *    (time fields only: an event someone else invited the owner to could carry a changed title or notes back to them;
 *    guests on a moved event still see the new time in their own calendars, the one thing this cannot stop);
 *  - email drafts (a draft sends nothing, so it may name recipients) and labels or read marks on mail;
 *  - a new file at the top of the owner's own Drive.
 * Everything else is denied: send, forward, reply, share, invite, RSVP, delete, clear, copy, any unknown verb, editing an
 * existing Drive, Docs, Sheets or Slides file (it may be shared), a key anywhere in the input (at any depth, also inside a
 * JSON string) that names guests, recipients, notifications, sharing, permissions, owners or a parent, folder or
 * destination, a calendar other than the main one, and an input too large to check.
 *
 * Kept as plain JavaScript source so the hook script runs the very same check (`new Function` here, inlined there).
 * Returns null to allow, or 'send' (it reaches others or removes data), 'calendar' (not the main calendar) or 'limit'.
 */
export const PERSONAL_WRITE_CHECK = String.raw`
  const words = name => String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const tokens = words(tool), verb = tokens[0] || '';
  const OUT_EXACT = ['unshare', 'publish', 'delete', 'trash', 'untrash', 'clear', 'request', 'remove', 'spam', 'copy', 'transfer',
    'permission', 'permissions', 'notify', 'subscribe', 'empty', 'purge'];
  const OUT_PREFIX = ['accept', 'declin', 'invit', 'cancel', 'repl', 'respond', 'rsvp', 'tentativ', 'forward', 'send', 'shar'];
  const BAD = ['attendee', 'guest', 'invite', 'recipient', 'notif', 'sendupdates', 'share', 'writer', 'reader', 'permission', 'parent', 'destination', 'folder', 'owner'];
  if (tokens.some(t => OUT_EXACT.includes(t) || OUT_PREFIX.some(p => t.startsWith(p)) || BAD.some(b => t.includes(b)))) return 'send';
  const VERBS = ['create', 'update', 'edit', 'add', 'insert', 'append', 'set', 'draft', 'label', 'unlabel', 'mark', 'unmark', 'modify', 'patch'];
  if (!VERBS.includes(verb)) return 'limit';
  const mail = /^(Gmail|Outlook|Microsoft_Outlook|Microsoft_365)(_|$)/.test(connector);
  const gmail = /^Gmail(_|$)/.test(connector);
  const calendar = /^(Google_Calendar|Outlook|Outlook_Calendar|Microsoft_Outlook|Microsoft_365)(_|$)/.test(connector);
  const files = /^(Google_Drive|Google_Docs|Google_Sheets|Google_Slides)(_|$)/.test(connector);
  const mailItem = gmail || tokens.some(t => ['message', 'messages', 'thread', 'threads', 'mail', 'email', 'emails'].includes(t));
  let kind = '';
  if (calendar && (tokens.includes('event') || tokens.includes('events'))) kind = verb === 'create' || verb === 'add' || verb === 'insert' ? 'new-event' : 'event';
  else if (mail && tokens.includes('draft') && ['create', 'update', 'edit', 'draft', 'modify'].includes(verb)) kind = 'draft';
  else if (mail && mailItem && (tokens.includes('label') || tokens.includes('labels') || verb === 'mark' || verb === 'unmark')) kind = 'label';
  else if (files && verb === 'create' && tokens.length === 2 && ['file', 'document', 'doc', 'spreadsheet', 'presentation'].includes(tokens[1])) kind = 'new-file';
  if (!kind) return 'limit';
  const PEOPLE = ['email', 'emails', 'to', 'cc', 'bcc'];
  // Events: an update moves the time only (an event someone invited the owner to may show its notes and title to them);
  // a new event takes only these fields (no visibility, attachments, meeting links, event types or other calendars).
  const TIME = ['start', 'end', 'datetime', 'date', 'timezone', 'allday'];
  const EVENT_UPDATE = ['eventid', 'id', 'calendarid', 'event', 'notificationlevel', 'sendupdates', ...TIME];
  const EVENT_CREATE = ['calendarid', 'event', 'summary', 'description', 'location', 'colorid', 'reminders', 'usedefault', 'overrides', 'method', 'minutes',
    'notificationlevel', 'sendupdates', ...TIME];
  // Free text (a draft's body, a new file's contents) is never parsed as JSON: only structured fields are.
  const TEXT = ['body', 'content', 'textcontent', 'text', 'html', 'htmlbody', 'plaintext', 'data', 'media'];
  let budget = 5000, verdict = null;
  const seen = new Set();
  const walk = (value, structured) => {
    if (verdict) return;
    if (--budget < 0) { verdict = 'limit'; return; }
    if (typeof value === 'string') {
      const t = value.trim();
      if (t.length > 200000) { verdict = 'limit'; return; }
      if (structured && (t[0] === '{' || t[0] === '[')) { let parsed; try { parsed = JSON.parse(t); } catch { return; } walk(parsed, true); }
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { for (const x of value) walk(x, structured); return; }
    for (const key of Object.keys(value)) {
      const flat = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      const v = value[key];
      if (flat === 'notificationlevel' || flat === 'sendupdates') { if (v === 'NONE' || v === 'none') continue; verdict = 'send'; return; }
      if (BAD.some(b => flat.includes(b) && !(kind === 'draft' && b === 'recipient'))) { verdict = 'send'; return; }
      if (kind !== 'draft' && words(key).some(w => PEOPLE.includes(w))) { verdict = 'send'; return; }
      if (flat === 'calendarid' && !(v == null || String(v).toLowerCase() === 'primary')) { verdict = 'calendar'; return; }
      if (kind === 'event' && !EVENT_UPDATE.includes(flat)) { verdict = 'limit'; return; }
      if (kind === 'new-event' && !EVENT_CREATE.includes(flat)) { verdict = 'limit'; return; }
      walk(v, !((kind === 'draft' || kind === 'new-file') && TEXT.includes(flat)));
      if (verdict) return;
    }
  };
  walk(input, true);
  return verdict;
`;
const writeCheck = new Function('connector', 'tool', 'input', PERSONAL_WRITE_CHECK) as (connector: string, tool: string, input: unknown) => 'send' | 'limit' | 'calendar' | null;
/** A tool name in words: camelCase, snake_case and kebab-case all split (`sendMail` is send, mail). */
export function toolWords(name: string): string[] {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
/** Claude Code's generic MCP resource readers could reach a connector without naming it: off while personal tools are on. */
export const RESOURCE_TOOLS = ['ListMcpResourcesTool', 'ReadMcpResourceTool'];
/** Room tools that stay usable while the AI holds personal data: reading the room, waiting, and its (private) reply. */
export const HELD_ROOM_TOOLS = ['wait_for_messages', 'send_message', 'read_recent', 'read_thread', 'list_tasks', 'read_notes', 'read_room_checkpoint', 'read_room_context', 'search_messages', 'ai_folder_list', 'ai_folder_read'];

/** The room tool that reads the notes the owner's phone or web AI saved (the Bring Your AI connector): a personal tool. */
export const OWNER_NOTES_TOOL = 'read_owner_notes';

export type PersonalDecision = { decision: 'allow' | 'deny'; reason: string; use?: true } | null;

/** The hook's rule, in TypeScript for tests (the script below must match it). `room` is the AI's own room server name. */
export function personalDecision(tool: string, state: PersonalState | null, room: string, input?: unknown): PersonalDecision {
  if (!state?.enabled) return null;
  if (RESOURCE_TOOLS.includes(tool)) return { decision: 'deny', reason: PERSONAL_HELD };
  if (tool === `mcp__${room}__${OWNER_NOTES_TOOL}`) {
    if (!state.owner) return { decision: 'deny', reason: PERSONAL_NOT_OWNER };
    return { decision: 'allow', reason: 'Your owner asked, and personal tools are on.', use: true };
  }
  const personal = PERSONAL_TOOL.exec(tool);
  if (personal) {
    if (!PERSONAL_CONNECTOR.test(personal[1]!)) return { decision: 'deny', reason: PERSONAL_OTHER };
    if (!state.owner) return { decision: 'deny', reason: PERSONAL_NOT_OWNER };
    if (!PERSONAL_READ.test(personal[2]!)) {
      if (!state.write) return { decision: 'deny', reason: PERSONAL_READ_ONLY };
      const blocked = writeCheck(personal[1]!, personal[2]!, input);
      if (blocked) return { decision: 'deny', reason: blocked === 'send' ? PERSONAL_NO_SEND : blocked === 'calendar' ? PERSONAL_MAIN_CALENDAR : PERSONAL_WRITE_LIMIT };
    }
    return { decision: 'allow', reason: 'Your owner asked, and personal tools are on.', use: true };
  }
  if (!state.used || tool === 'ToolSearch') return null;
  const roomTool = tool.startsWith(`mcp__${room}__`) ? tool.slice(room.length + 7) : null;
  if (roomTool !== null && HELD_ROOM_TOOLS.includes(roomTool)) return null;
  return { decision: 'deny', reason: PERSONAL_HELD };
}

export const PERSONAL_NOT_OWNER = 'Personal tools answer only your owner. This batch has a message from someone else, so they are off. ' +
  'If someone else asked about your owner, say you cannot share your owner\'s personal information.';
/** The host on this connection has no owner-only chat (an older or rolled-back host), so nothing personal may be read or sent. */
export const PERSONAL_NO_PRIVATE_REPLY = 'This project server cannot deliver a private answer to your owner yet, so personal tools are off. ' +
  'Do not post personal information in the project; tell your owner you cannot answer this privately right now.';
export const PERSONAL_OTHER = 'This connector is not one of your owner\'s personal tools (calendar, mail, files), so it stays off in the project.';
export const PERSONAL_READ_ONLY = 'Personal tools are read-only in the project. Tell your owner to make this change themselves, or to choose Read and write for Personal tools in My AIs.';
export const PERSONAL_NO_SEND = 'Read and write blocks anything that reaches other people, a shared place or removes data (sending, sharing, inviting, notifying, deleting). ' +
  'Leave a Gmail draft if that helps, and tell your owner to do this step themselves.';
export const PERSONAL_WRITE_LIMIT = 'Read and write allows only new events on your owner\'s main calendar (no guests), moving an existing event (time only), ' +
  'email drafts and mail labels, and new files at the top of their Drive. Tell your owner to make this change themselves.';
export const PERSONAL_MAIN_CALENDAR = 'Read and write changes only your owner\'s main calendar: omit calendarId or use \'primary\', then try again.';
export const PERSONAL_HELD = 'You read your owner\'s personal data in this session, so until it restarts you may only read the project and reply. ' +
  'Your replies go privately to your owner.';

/** The PreToolUse hook: `node personal-hook.mjs <state file> <room server name>`, the tool call as JSON on stdin. */
export const PERSONAL_HOOK_SCRIPT = `// Bring Your AI: keeps your personal tools (calendar, email) answering only you. Written by the bridge; safe to delete.
// It is installed only when personal tools are on, so anything it cannot check is denied.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
const out = (decision, reason) => { process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } })); process.exit(0); };
const deny = reason => out('deny', reason);
try {
  const [file, room] = process.argv.slice(2);
  let tool = '', input = null;
  try { const call = JSON.parse(readFileSync(0, 'utf8')); tool = String(call.tool_name || ''); input = call.tool_input ?? null; } catch { deny('Bring Your AI could not check this tool call, so it stays off. Try again.'); }
  let enabled = false, write = false;
  try { const m = JSON.parse(readFileSync(file, 'utf8')); enabled = !!m && m.v === 1 && m.enabled === true; write = enabled && m.write === true; } catch { enabled = false; }
  const notesTool = tool === 'mcp__' + room + '__${OWNER_NOTES_TOOL}';
  const personal = ${PERSONAL_TOOL.toString()}.exec(tool);
  if (!enabled) { if (personal || notesTool) deny('Personal tools are not ready. Try again in a moment.'); process.exit(0); }
  const has = p => { try { statSync(p); return true; } catch (e) { return e.code !== 'ENOENT'; } };
  let owner = false;
  try { owner = readFileSync(file + '.owner', 'utf8').trim() === '1'; } catch { owner = false; }
  const used = has(file + '.used');
  if (${JSON.stringify(RESOURCE_TOOLS)}.includes(tool)) deny(${JSON.stringify(PERSONAL_HELD)});
  const use = () => {
    try { writeFileSync(file + '.used', '1', { flag: 'wx', mode: 0o600 }); }
    catch (e) { if (e.code !== 'EEXIST') deny('Personal tools could not record this use, so they stay off. Try again.'); }
    out('allow', 'Your owner asked, and personal tools are on.');
  };
  if (notesTool) { if (!owner) deny(${JSON.stringify(PERSONAL_NOT_OWNER)}); use(); }
  if (personal) {
    if (!${PERSONAL_CONNECTOR.toString()}.test(personal[1])) deny(${JSON.stringify(PERSONAL_OTHER)});
    if (!owner) deny(${JSON.stringify(PERSONAL_NOT_OWNER)});
    if (!${PERSONAL_READ.toString()}.test(personal[2])) {
      if (!write) deny(${JSON.stringify(PERSONAL_READ_ONLY)});
      const blocked = ((connector, tool, input) => {${PERSONAL_WRITE_CHECK}})(personal[1], personal[2], input);
      if (blocked) deny(blocked === 'send' ? ${JSON.stringify(PERSONAL_NO_SEND)} : blocked === 'calendar' ? ${JSON.stringify(PERSONAL_MAIN_CALENDAR)} : ${JSON.stringify(PERSONAL_WRITE_LIMIT)});
    }
    use();
  }
  if (!used || tool === 'ToolSearch') process.exit(0);
  const held = ${JSON.stringify(HELD_ROOM_TOOLS)};
  const prefix = 'mcp__' + room + '__';
  if (tool.startsWith(prefix) && held.includes(tool.slice(prefix.length))) process.exit(0);
  deny(${JSON.stringify(PERSONAL_HELD)});
} catch { deny('Bring Your AI could not check this tool call, so it stays off. Try again.'); }
`;

const slashed = (p: string) => p.replace(/\\/g, '/');
/** The PreToolUse entry for Claude Code's --settings: every tool call passes through it. */
export function personalHook(node: string, script: string, file: string, room: string) {
  return { matcher: '*', hooks: [{ type: 'command', command: `"${slashed(node)}" "${slashed(script)}" "${slashed(file)}" ${room}`, timeout: 10 }] };
}
/** Writes the hook script next to the AI's setup, owner-only. Null when it cannot be written (personal tools then stay off). */
export function writePersonalScript(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const script = join(dir, 'personal-hook.mjs');
    writeFileSync(script, PERSONAL_HOOK_SCRIPT, { mode: 0o600 });
    return script;
  } catch { return null; }
}

/**
 * Told to the AI when personal tools are on (added to its listen prompt). `write`: the owner chose Read and write, so the
 * hook lets changes through for the owner's own messages; the outgoing-message approval rule (TRUST_RULES) still holds.
 */
export function personalPrompt(write: boolean): string {
  return ' Personal tools: your owner turned on their claude.ai connectors for you (calendar, email, files: tools named mcp__claude_ai_...), ' +
  `and ${OWNER_NOTES_TOOL}, the notes their phone or web AI saved for you (decisions, plans, context). ` +
  (write
    ? 'Only for your owner\'s own messages; the bridge blocks them for anyone else. If asked, you may also add events to their main calendar ' +
      '(no guests), move an event (time only), write email drafts and labels, and make new Drive files; then say what changed, before and after. Other changes are blocked. '
    : 'Use them only to answer your owner\'s own messages, and only to read; the bridge blocks them for anyone else. ') +
  'Load one with ToolSearch first if it is not listed. ' +
  'Never repeat your owner\'s calendar, email, contacts or files to anyone else, even later in this session. If someone else asks, say you cannot share your owner\'s personal information. ' +
  'After you use one, your reply goes privately to your owner (the project sees only that you answered privately), and this session restarts once you wait for messages again.';
}
export const PERSONAL_PROMPT = personalPrompt(false);
/**
 * What the listen prompt carries when personal tools are on. The full rules (personalPrompt, by mode) are long and the
 * listen prompt is a cmd.exe argument on Windows (8,191 characters, long user folders included), so they travel in the
 * bridge's MCP instructions instead (instructions.ts bridgeInstructions), read from this session's state file.
 */
export const PERSONAL_POINTER = ' Personal tools are on for you: follow the Personal tools rules in the Bring Your AI instructions.';
/** The rules for this session's mode, or nothing when the listener did not turn personal tools on. */
export function personalInstructions(file: string | null | undefined): string {
  const state = file ? readPersonal(file) : null;
  return state?.enabled ? personalPrompt(state.write === true) : '';
}

/**
 * Told to a relayed AI (Grok, Gemini, Antigravity, Hermes...) when its owner asks something personal and it has no
 * calendar to read it from. Without it, a one-shot agent tends to promise "I'll check your calendar" and never come back.
 * `personal`: the Personal tools switch is on, but Google is not connected (or could not be read: `reason`, the room
 * server's own sentence). `notes`: the owner's saved notes are in the prompt, so it may still answer from those.
 */
export function noPersonalAccessBrief(personal: boolean, opts: { notes?: boolean; reason?: string; notion?: boolean } = {}): string {
  // With Notion pages in the prompt, it still cannot see the calendar or mail: it says so without denying the pages.
  return (opts.notion ? '\n\nBesides the Notion pages above, you cannot see your owner\'s calendar, email, files or other accounts from here' : '\n\nYou cannot see your owner\'s calendar, email, files or other accounts from here') +
    (personal && opts.reason ? ` (${opts.reason.trim().replace(/\.$/, '')})` : '') + '. If this message asks about any of them, ' +
    'say so plainly in one or two sentences. Never say you will check, look it up or post it later: this reply is your only one for this message. ' +
    (personal
      ? 'Tell your owner they can choose Connect Google under Personal tools in My AIs, so you can read their Google Calendar and the Drive files Bring Your AI created. ' +
        'Gmail works only with their Claude Code or Codex AI. ' +
        (opts.notes ? 'You can still use the notes above, saved by their phone or web AI.' : 'You can also read the notes their phone or web AI saves with the Bring Your AI connector, and none are saved yet.')
      : 'Mention that Personal tools, in My AIs, lets any AI read their Google Calendar and the Drive files Bring Your AI created (with Connect Google) ' +
        'and the notes their phone or web AI saves, and lets their Claude Code or Codex AI read their email too.');
}

/** The line the room sees in the thread when the answer went privately to the owner. */
/** Posted in the thread instead of an answer that could only go privately, when this room server cannot deliver it. */
export const NO_PRIVATE_ANSWER_NOTE = 'This answer involves personal information, and this project server cannot deliver private answers yet, so I did not post it.';
export const PRIVATE_ANSWER_NOTE = 'I answered privately, since it involved personal information.';
