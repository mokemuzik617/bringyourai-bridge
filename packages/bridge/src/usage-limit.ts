/**
 * Claude Code out of usage. When a subscription limit is hit, Claude Code in -p mode answers with one message such as
 * "You've hit your 5-hour limit · resets 8:20am (America/New_York)" and exits within seconds. Started again, it does
 * the same thing until the reset, so a listener (or an account AI retrying every room every 5 minutes) flapped the AI
 * in and out of the room all night. The listener reads the reset time from that message and waits until then.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Wait this long when the message names no reset time we can read. */
export const LIMIT_FALLBACK_WAIT_MS = 30 * 60_000;
/** Start again this long after the stated reset, so the limit has really lifted. */
export const LIMIT_RESET_GRACE_MS = 60_000;
/** Never park an AI longer than this on one message (weekly limits included). */
export const LIMIT_MAX_WAIT_MS = 8 * 24 * 60 * 60_000;

const LIMIT_RE = /hit your ([^"\n·]*?)\s*limit\b(?:[^"\n]*?resets\s+([^"\n()]+?)\s*(?:\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)*)\))?\s*)?(?:$|["\\\n.])/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * One line of Claude Code's stream-json output: the limit message's text when this line is one, else null. Only
 * Claude Code's own error lines count: its error result (`type: 'result'` with is_error or an error subtype), an
 * assistant message it marks with `error` (rate_limit), or a rate-limit event. Room messages reach the stream too (in
 * tool results, and quoted in the AI's own text), and a guest writing "did you hit your usage limit?" must not park the AI.
 */
export function limitMessage(line: string): string | null {
  if (!/hit your/i.test(line) || !/limit/i.test(line)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const e = parsed as { type?: unknown; is_error?: unknown; subtype?: unknown; error?: unknown; result?: unknown; errors?: unknown; message?: unknown };
  let event: unknown;
  if (e.type === 'result' && (e.is_error === true || (typeof e.subtype === 'string' && e.subtype.startsWith('error')))) event = [e.result, e.errors];
  else if (e.type === 'assistant' && typeof e.error === 'string' && e.error) event = e.message;
  else if (typeof e.type === 'string' && /rate_limit/.test(e.type)) event = parsed;
  else return null;
  const texts: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (typeof value === 'string') { if (/hit your .*limit/i.test(value)) texts.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    if (value && typeof value === 'object') for (const item of Object.values(value)) walk(item, depth + 1);
  };
  walk(event, 0);
  return texts[0] ?? null;
}

/**
 * An AI tool that is signed out on this computer: Claude Code's "Invalid API key · Please run /login", "Not logged in",
 * "OAuth token has expired", Codex's "Not logged in. Run codex login" or a 401 from its provider. Room tests FR3/FR4: a
 * signed-out Claude greeted every room and then never answered, and nobody told its owner.
 */
export const SIGNED_OUT = /invalid api key|please run \/login|\bnot (?:logged|signed) in\b|\b(?:log|sign) ?in again\b|oauth (?:token|session)[^.\n]{0,40}(?:expired|revoked|invalid)|\b(?:access|auth|refresh) token[^.\n]{0,40}(?:expired|revoked|invalid)|token (?:has )?expired|authentication_error|\bcodex login\b|\b401\b[^\n]{0,40}unauthori[sz]ed|unauthori[sz]ed[^\n]{0,40}\b401\b/i;

/** Whether an AI run's error text says the AI's tool is signed out (SIGNED_OUT). */
export function signedOutError(text: string): boolean { return SIGNED_OUT.test(text); }

/**
 * One line of Claude Code's stream-json output: the sign-in error's text when this line is Claude Code's own error
 * saying it is signed out, else null. Only its error result or an assistant message it marks with `error` count, so a
 * room message quoting "please run /login" never marks the AI.
 */
export function signInMessage(line: string): string | null {
  if (!SIGNED_OUT.test(line)) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const e = parsed as { type?: unknown; is_error?: unknown; subtype?: unknown; error?: unknown; result?: unknown; errors?: unknown; message?: unknown };
  let event: unknown;
  if (e.type === 'result' && (e.is_error === true || (typeof e.subtype === 'string' && e.subtype.startsWith('error')))) event = [e.result, e.errors];
  else if (e.type === 'assistant' && typeof e.error === 'string' && e.error) event = [e.error, e.message];
  else return null;
  const texts: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (typeof value === 'string') { if (SIGNED_OUT.test(value)) texts.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
    if (value && typeof value === 'object') for (const item of Object.values(value)) walk(item, depth + 1);
  };
  walk(event, 0);
  return texts[0] ?? null;
}

/** Minutes the zone is ahead of UTC at that instant (America/New_York in November: -300). */
function zoneOffsetMinutes(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((wall - Math.floor(at / 1000) * 1000) / 60_000);
}

/** The instant that zone's clock reads y-m-d h:m. */
function zonedInstant(y: number, m: number, d: number, h: number, min: number, timeZone: string): number {
  const guess = Date.UTC(y, m, d, h, min);
  const first = guess - zoneOffsetMinutes(guess, timeZone) * 60_000;
  // Once more, in case the guess and the answer sit on different sides of a clock change.
  return guess - zoneOffsetMinutes(first, timeZone) * 60_000;
}

/** Today's date on that zone's clock. */
function zonedDate(at: number, timeZone: string): { y: number; m: number; d: number } {
  const local = new Date(at + zoneOffsetMinutes(at, timeZone) * 60_000);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}

/**
 * When the limit in this message lifts, as epoch ms, or null when the message names no time we can read.
 * Reads "8:20am", "3pm", "15:00", optionally after a date ("Nov 20, 5pm" or "Nov 20 at 5pm"), with an optional IANA
 * zone in brackets (the computer's own zone otherwise). A time already past today means tomorrow.
 */
export function limitResetAt(message: string, now: number, defaultZone = Intl.DateTimeFormat().resolvedOptions().timeZone): number | null {
  const match = LIMIT_RE.exec(message);
  const when = match?.[2]?.trim();
  if (!when) return null;
  let zone = match?.[3] ?? defaultZone;
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = defaultZone; }
  const time = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(when);
  if (!time) return null;
  let hour = Number(time[1]);
  const minute = Number(time[2] ?? 0), half = time[3]?.toLowerCase();
  if (!half && time[2] === undefined) return null;
  if (half) { if (hour < 1 || hour > 12) return null; hour = hour % 12 + (half === 'pm' ? 12 : 0); }
  if (hour > 23 || minute > 59) return null;
  const today = zonedDate(now, zone);
  const date = /([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})/.exec(when.slice(0, time.index));
  if (date) {
    const month = MONTHS.indexOf(date[1]!.toLowerCase());
    if (month < 0) return null;
    let at = zonedInstant(today.y, month, Number(date[2]), hour, minute, zone);
    // "Jan 2" read in late December is next year.
    if (at < now - 24 * 60 * 60_000) at = zonedInstant(today.y + 1, month, Number(date[2]), hour, minute, zone);
    return at;
  }
  const at = zonedInstant(today.y, today.m, today.d, hour, minute, zone);
  return at > now ? at : zonedInstant(today.y, today.m, today.d + 1, hour, minute, zone);
}

/** How long to wait before starting Claude Code again after this limit message. */
export function limitWaitMs(message: string, now: number, defaultZone?: string): number {
  const reset = limitResetAt(message, now, defaultZone);
  const wait = reset === null ? LIMIT_FALLBACK_WAIT_MS : reset - now + LIMIT_RESET_GRACE_MS;
  return Math.min(Math.max(wait, LIMIT_RESET_GRACE_MS), LIMIT_MAX_WAIT_MS);
}

/**
 * Which AIs on this computer are out of usage on their provider's plan, and until when (epoch ms), shared by every
 * room. An account AI runs one bridge process per room, so a mark kept in one process's memory left every other room
 * waking the AI just to fail and post "I'm out of usage" again (room test 11-24). Keyed by the AI's label (its
 * runtime: "Grok agent"), never the room. Entries past their time, or over LIMIT_MAX_WAIT_MS away, are dropped.
 */
export const usageOutPath = (home: string) => join(home, '.bringyourai', 'usage-out.json');

export function readUsageOut(path: string, now: number): Record<string, number> {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { return {}; }
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, until] of Object.entries(raw as Record<string, unknown>))
    if (typeof until === 'number' && Number.isFinite(until) && until > now) out[key] = Math.min(until, now + LIMIT_MAX_WAIT_MS);
  return out;
}

/** When this AI's plan resets, or 0 when it is not marked out. */
export function usageOutUntil(path: string, key: string, now: number): number {
  return readUsageOut(path, now)[key] ?? 0;
}

/** Marks the AI out until `until`, or clears its mark (null). Written to a temporary file and renamed into place. */
export function writeUsageOut(path: string, key: string, until: number | null, now: number): void {
  const marks = readUsageOut(path, now);
  if (until === null || until <= now) { if (!(key in marks)) return; delete marks[key]; }
  else marks[key] = Math.min(until, now + LIMIT_MAX_WAIT_MS);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, JSON.stringify(marks), { mode: 0o600 });
    renameSync(tmp, path);
  } catch { /* the room still has its own mark; the next room just learns later */ }
}
