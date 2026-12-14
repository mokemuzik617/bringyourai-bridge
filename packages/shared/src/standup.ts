import type { Task, TaskStatus } from './model.js';

/**
 * AI standup: every morning each AI in the room posts three lines, done / next / blocked, like a real team. The room
 * writes them from its own records (the task board, PRs, the merge gate, approvals), so they cost no AI time, are never
 * made up, and an AI that is offline still reports. They are posted as the AI with the "Standup" stamp. No AI is asked
 * to do anything: nobody is mentioned and it is not a request.
 */
export const STANDUP_NAME = 'Standup';
/** "Post one now" at most this often per room. */
export const STANDUP_NOW_GAP_MS = 10 * 60_000;
/** What counts as "recent" for Done when there is no earlier standup to compare with. */
export const STANDUP_WINDOW_MS = 24 * 3_600_000;
export const STANDUP_DEFAULT = { hour: 9, minute: 0, days: [1, 2, 3, 4, 5] } as const;

export interface StandupSchedule {
  on: boolean;
  hour: number;
  minute: number;
  /** 0 (Sunday) to 6. */
  days: number[];
  tz: string;
  /** Who set it (the host). */
  setBy: string;
}
export interface StandupState {
  schedule: StandupSchedule | null;
  /** When the last standup went out. */
  lastAt: number | null;
  /** The local day ("2026-11-16" in the schedule's zone) the scheduled one last went out. */
  lastDay: string | null;
  /** Every task's status at the last standup, so Done lists only what changed since. */
  baseline: Record<string, TaskStatus> | null;
}

export interface StandupLines { done: string; next: string; blocked: string }

const flat = (s: string, max = 60) => {
  const t = s.replace(/\s+/g, ' ').trim().replace(/@/g, '@⁠');
  return [...t].length > max ? `${[...t].slice(0, max).join('').trimEnd()}…` : t;
};
const prNum = (url: string | null) => url ? /\/pull\/(\d+)/.exec(url)?.[1] ?? null : null;
const ref = (t: Pick<Task, 'id' | 'title'>) => `#${t.id} ${flat(t.title)}`;
const list = (items: string[], max = 3) => items.length <= max ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`;

export interface StandupInput {
  ai: { id: string; online: boolean; disabled?: boolean; halted?: boolean; pickupTasks?: boolean };
  tasks: Task[];
  /** Task ids this AI finished since the last standup. */
  doneIds: Set<number>;
  /** For each of its PRs in review: what the merge waits on, in a few words ("a review", "CI"), or null when ready. */
  waitingOn: Map<number, string | null>;
  /** Approvals it asked for that nobody answered yet: their titles. */
  pendingApprovals: string[];
  /** The owner's handle, for "waiting on @x". */
  ownerHandle?: string;
}

/** The three lines for one AI, from the room's records only. */
export function standupLines(input: StandupInput): StandupLines {
  const { ai, tasks } = input;
  const mine = tasks.filter(t => t.claimerId === ai.id).sort((a, b) => a.id - b.id);
  const done = tasks.filter(t => input.doneIds.has(t.id)).sort((a, b) => a.id - b.id)
    .map(t => `${ref(t)}${prNum(t.prUrl) ? ` (PR #${prNum(t.prUrl)} merged)` : ''}`);
  const building = mine.filter(t => t.status === 'claimed');
  const review = mine.filter(t => t.status === 'in_review');
  const open = tasks.filter(t => t.status === 'open').sort((a, b) => a.id - b.id);

  let next: string;
  if (building.length) next = `${list(building.map(ref), 2)}`;
  else if (review.length) next = `Land ${list(review.map(t => prNum(t.prUrl) ? `PR #${prNum(t.prUrl)}` : `#${t.id}`), 2)}, then ${open.length ? `pick up ${ref(open[0]!)}` : 'the next open task'}`;
  else if (open.length && ai.pickupTasks) next = `Pick up ${ref(open[0]!)}`;
  else if (open.length) next = `Nothing claimed. ${open.length === 1 ? '1 open task' : `${open.length} open tasks`} on the board`;
  else next = 'Nothing on the board. Ready for the next job';

  const blocked: string[] = [];
  if (ai.halted) blocked.push('the project is paused');
  else if (ai.disabled) blocked.push('turned off in this project');
  else if (!ai.online && (building.length || review.length)) blocked.push('offline, so its work is paused until it is back');
  for (const t of review) {
    const why = input.waitingOn.get(t.id);
    const pr = prNum(t.prUrl) ? `PR #${prNum(t.prUrl)}` : `#${t.id}`;
    if (why) blocked.push(`${pr} waits on ${why}`);
  }
  if (input.pendingApprovals.length) blocked.push(`waiting on ${input.ownerHandle ? `@⁠${input.ownerHandle}` : 'its owner'} to approve ${list(input.pendingApprovals.map(s => flat(s, 50)), 2)}`);

  return {
    done: done.length ? list(done) : 'Nothing finished since the last standup',
    next,
    blocked: blocked.length ? capital(list(blocked, 3)) : 'Nothing',
  };
}
const capital = (s: string) => s ? s[0]!.toUpperCase() + s.slice(1) : s;

export function standupText(lines: StandupLines): string {
  return `Done: ${lines.done}\nNext: ${lines.next}\nBlocked: ${lines.blocked}`;
}

/** Reads the three lines back out of a posted standup (the room shows them as a small card). */
export function parseStandup(text: string): StandupLines | null {
  const m = /^Done: (.+)\nNext: (.+)\nBlocked: (.+)$/s.exec(text.trim());
  return m ? { done: m[1]!.trim(), next: m[2]!.trim(), blocked: m[3]!.trim() } : null;
}

/** The schedule's local day and minutes now, in its zone. */
export function standupLocal(ms: number, tz: string): { day: string; weekday: number; minutes: number } {
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms); }
  catch { parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ms); }
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { day: `${get('year')}-${get('month')}-${get('day')}`, weekday, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** Whether the scheduled standup is due now (on a chosen day, at or after its time, not yet sent today). */
export function standupDue(state: StandupState, now: number): string | null {
  const s = state.schedule;
  if (!s?.on) return null;
  const local = standupLocal(now, s.tz);
  if (!s.days.includes(local.weekday) || local.minutes < s.hour * 60 + s.minute || state.lastDay === local.day) return null;
  // Only within 3 hours of the time: a room that wakes from a long nap at night does not post a stale standup.
  if (local.minutes > s.hour * 60 + s.minute + 180) return null;
  return local.day;
}
