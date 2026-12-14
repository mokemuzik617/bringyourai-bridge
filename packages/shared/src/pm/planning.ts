import type { PmDaily, PmHealth, PmProject, PmProjectUpdate, PmSprint } from './types.js';

/**
 * S2 Planning: what the Roadmap page, the sprint band and the Workload tab read, and the small pure helpers both the
 * room server and the app use (day math, burnup, cycle time). No I/O here.
 */

/** The active sprint's progress, counted from its tasks' live status. */
export interface PmSprintProgress { total: number; done: number; review: number; doing: number; open: number; backlog: number }
/** An AI that is out of usage on its provider: a sprint plan should not count on it until `until`. */
export interface PmAwayAi { id: string; name: string; until: number }
/** pm_sprint_list: every sprint worth showing, the active one's progress, and who is away. */
export interface PmSprintBoard {
  sprints: PmSprint[];
  active: (PmSprint & { progress: PmSprintProgress }) | null;
  away: PmAwayAi[];
  /** The room's "today" (YYYY-MM-DD), so the page draws day bars in the room's time zone. */
  today: string;
}
/** A project with its latest health update and how far its tasks are. */
export interface PmProjectRow extends PmProject { latest: PmProjectUpdate | null; tasks: number; done: number }
export interface PmProjectList { projects: PmProjectRow[]; today: string }

/** One finished task's cycle time: from created to merged. */
export interface PmCycle { taskId: number; title: string; days: number; doneDay: string }
/** pm_chart: the daily board (oldest first) and the cycle times of recent finished work. */
export interface PmChart { days: PmDaily[]; cycles: PmCycle[]; medianCycleDays: number | null; today: string }

/** Workload across a team's rooms (GET /api/team/workload). */
export interface PmWorkloadRoom { roomId: string; room: string; open: number; claimed: number; review: number }
export interface PmWorkloadRow {
  /** `@login` for a person, `<owner>/<handle>` for an AI. */
  key: string;
  name: string;
  kind: 'human' | 'ai';
  /** An AI's owner login. */
  owner: string | null;
  /** An AI's owner as people read it, when the owner is an email account (never its `u_` login). */
  ownerName?: string;
  open: number; claimed: number; review: number; overdue: number;
  /** Out of usage until (an AI), else null. */
  awayUntil: number | null;
  rooms: PmWorkloadRoom[];
}
export interface PmWorkload { rooms: number; seesAll: boolean; people: PmWorkloadRow[]; ais: PmWorkloadRow[]; now: number }

export const PM_HEALTH_LABEL: Readonly<Record<PmHealth, string>> = Object.freeze({ on_track: 'On track', at_risk: 'At risk', off_track: 'Off track' });

/** "at risk", "Off-track", "ok"… → a health, or null. */
export function parseHealth(text: string): PmHealth | null {
  const t = text.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (/^(on track|ok|good|green|fine)$/.test(t)) return 'on_track';
  if (/^(at risk|risk|risky|amber|yellow|slipping)$/.test(t)) return 'at_risk';
  if (/^(off track|blocked|red|late|behind)$/.test(t)) return 'off_track';
  return null;
}

const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** YYYY-MM-DD plus `n` days (calendar math in UTC, so no daylight-saving drift). */
export function addDays(day: string, n: number): string {
  const m = DAY_RE.exec(day);
  if (!m) throw new Error(`Not a day: ${day}`);
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) + n * DAY_MS).toISOString().slice(0, 10);
}
/** Whole days from `a` to `b` (b - a). */
export function daysBetween(a: string, b: string): number {
  const ma = DAY_RE.exec(a), mb = DAY_RE.exec(b);
  if (!ma || !mb) return 0;
  return Math.round((Date.UTC(+mb[1]!, +mb[2]! - 1, +mb[3]!) - Date.UTC(+ma[1]!, +ma[2]! - 1, +ma[3]!)) / DAY_MS);
}
/** The day `ts` falls on in `timeZone` (an unknown zone counts as UTC). */
export function dayIn(ts: number, timeZone = 'UTC'): string {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ts)).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  } catch { return new Date(ts).toISOString().slice(0, 10); }
}
/** Monday = 1 … Sunday = 7 for a YYYY-MM-DD. */
export function isoWeekday(day: string): number {
  const m = DAY_RE.exec(day);
  if (!m) return 0;
  return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).getUTCDay() || 7;
}

/** The middle value (the mean of the middle two for an even count), or null for none. */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** A burnup point: all work in scope that day, and how much of it was done. */
export interface PmBurnupPoint { day: string; scope: number; done: number }
export function burnup(days: readonly PmDaily[]): PmBurnupPoint[] {
  return days.map(d => ({ day: d.day, scope: d.backlog + d.open + d.doing + d.review + d.done, done: d.done }));
}

/** Short task refs like "#3 #12, 7" → [3, 12, 7] (unique, in order). */
export function parseTaskRefs(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\d{1,9}/g)) {
    const n = Number(m[0]);
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * Capacity planning (GET /api/team/capacity, under Workload): each person's hours for the next weeks against the
 * estimated work they own, so a lead sees who is over and who has room before handing out more.
 */
export const PM_CAPACITY_WEEKS = 4;
export const PM_DEFAULT_WEEK_HOURS = 30;
export interface PmTimeOff { from: string; to: string }
export interface PmCapacitySeat { hoursPerWeek: number; off: PmTimeOff[] }
export interface PmCapacityWeek { week: string; capacityMin: number; bookedMin: number; offDays: number }
export interface PmCapacityRow {
  /** The seat's login (lower case). */
  login: string;
  name: string;
  hoursPerWeek: number;
  off: PmTimeOff[];
  weeks: PmCapacityWeek[];
  /** Estimated work with no due date. */
  unscheduledMin: number;
  /** Tasks in these weeks (or with no due date) that have no estimate. */
  unestimated: number;
  /** This seat may change the row (its own, or the owner and admins for anyone). */
  canEdit: boolean;
}
export interface PmCapacity { weeks: string[]; today: string; people: PmCapacityRow[] }
/** One owned, unfinished task as capacity reads it. */
export interface PmCapacityTask { estimateMin: number | null; dueDay: string | null }

/** The Monday on or before `day`. */
export const mondayOf = (day: string): string => addDays(day, 1 - (isoWeekday(day) || 1));

/** The weeks from this one, and each one's capacity and booked minutes for one seat. Pure: the server and tests share it. */
export function capacityWeeks(seat: PmCapacitySeat, tasks: PmCapacityTask[], today: string, weeks = PM_CAPACITY_WEEKS): Omit<PmCapacityRow, 'login' | 'name' | 'canEdit'> {
  // On a weekend the week ahead is the first one: this week has no workdays left.
  const first = isoWeekday(today) >= 6 ? addDays(mondayOf(today), 7) : mondayOf(today);
  const starts = Array.from({ length: weeks }, (_, i) => addDays(first, 7 * i));
  const end = addDays(starts[starts.length - 1]!, 6);
  const isOff = (d: string) => seat.off.some(o => o.from <= d && d <= o.to);
  const out: PmCapacityWeek[] = starts.map(week => {
    let work = 0, offDays = 0;
    for (let i = 0; i < 5; i++) {
      const d = addDays(week, i);
      if (d < today) continue;
      if (isOff(d)) offDays++; else work++;
    }
    return { week, capacityMin: Math.round(seat.hoursPerWeek * 60 * work / 5), bookedMin: 0, offDays };
  });
  let unscheduledMin = 0, unestimated = 0;
  for (const t of tasks) {
    if (t.dueDay && t.dueDay > end) continue;
    if (!t.estimateMin) { unestimated++; continue; }
    if (!t.dueDay) { unscheduledMin += t.estimateMin; continue; }
    const i = t.dueDay <= addDays(starts[0]!, 6) ? 0 : starts.findIndex(s => t.dueDay! >= s && t.dueDay! <= addDays(s, 6));
    out[Math.max(0, i)]!.bookedMin += t.estimateMin;
  }
  return { hoursPerWeek: seat.hoursPerWeek, off: seat.off, weeks: out, unscheduledMin, unestimated };
}

/** A saved seat, checked: whole hours 0 to 80, up to 20 time-off ranges of real days, `from` on or before `to`. */
export function parseCapacitySeat(v: unknown): PmCapacitySeat | null {
  if (!v || typeof v !== 'object') return null;
  const { hoursPerWeek, off } = v as Record<string, unknown>;
  if (typeof hoursPerWeek !== 'number' || !Number.isInteger(hoursPerWeek) || hoursPerWeek < 0 || hoursPerWeek > 80) return null;
  if (!Array.isArray(off) || off.length > 20) return null;
  const ranges: PmTimeOff[] = [];
  for (const o of off) {
    const from = (o as PmTimeOff)?.from, to = (o as PmTimeOff)?.to;
    if (typeof from !== 'string' || typeof to !== 'string' || !DAY_RE.test(from) || !DAY_RE.test(to) || from > to || daysBetween(from, to) > 366) return null;
    ranges.push({ from, to });
  }
  return { hoursPerWeek, off: ranges.sort((a, b) => a.from.localeCompare(b.from)) };
}
