/**
 * Room-approved functions: small deterministic helpers a room's host turns on, so every AI in the room (whatever its
 * vendor) gets the same answer for a repeatable rule instead of working it out in its head. The first one is
 * business-day math on the room's own holiday list. Everything here is pure: the room server stores the approval and
 * runs it, the bridge only asks.
 */
import { BringYourAiError } from './errors.js';

/** The functions a host can approve. `business_days` covers add_business_days and business_days_between. */
export const ROOM_FUNCTION_IDS = ['business_days'] as const;
export type RoomFunctionId = typeof ROOM_FUNCTION_IDS[number];
export const ROOM_FUNCTION_CALLS = ['add_business_days', 'business_days_between'] as const;
export type RoomFunctionCall = typeof ROOM_FUNCTION_CALLS[number];
export const MAX_ROOM_HOLIDAYS = 120;
/** Further than ten years either way is not a business-day question. */
export const MAX_BUSINESS_DAYS = 2600;
/** How many business days ahead the calendar handed to every AI lists. */
export const BUSINESS_DAY_CALENDAR_DAYS = 30;
/** Which days a room's week takes off. Saturday and Sunday unless the host picks another. */
export const ROOM_WEEKENDS = ['sat-sun', 'fri-sat', 'sun'] as const;
export type RoomWeekend = typeof ROOM_WEEKENDS[number];
export const ROOM_WEEKEND_LABEL: Record<RoomWeekend, string> = { 'sat-sun': 'Saturday and Sunday', 'fri-sat': 'Friday and Saturday', sun: 'Sunday' };
const WEEKEND_DAYS: Record<RoomWeekend, readonly number[]> = { 'sat-sun': [6, 0], 'fri-sat': [5, 6], sun: [0] };

export interface RoomFunctions {
  approved: RoomFunctionId[];
  /** YYYY-MM-DD, sorted, no repeats. */
  holidays: string[];
  /** Goes up by one each time the host changes the approval or the holidays; every answer names it. */
  version: number;
  /** The days off each week. */
  weekend: RoomWeekend;
  /** The IANA time zone "today" is counted in: set when the host saves (the room's standup or team time zone, else the host's). */
  timeZone: string;
  /** The host picked the zone; otherwise it follows the room's standup zone when that changes. */
  timeZoneChosen?: true;
  approvedBy?: string;
  approvedAt?: number;
}
export interface RoomFunctionInput { name: RoomFunctionCall; start: string; days?: number; end?: string }
export interface RoomFunctionResult { name: RoomFunctionCall; result: string | number; version: number; holidays: string[]; weekend: string; /** "2026-11-20 Fri (America/New_York)": the room's today, so a relative ask ("in 5 business days") starts right. */ today?: string }

const DAY_MS = 86_400_000;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Days since the epoch for a real calendar date in YYYY-MM-DD form; throws for anything else. */
function dayOf(date: string, label = 'date'): number {
  const m = typeof date === 'string' ? ISO.exec(date) : null;
  const t = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  if (!m || !Number.isFinite(t) || isoOf(t / DAY_MS) !== date) throw new BringYourAiError('BAD_REQUEST', `The ${label} must be a real date written YYYY-MM-DD`);
  return t / DAY_MS;
}
const isoOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (day: number) => new Date(day * DAY_MS).getUTCDay();
const isBusiness = (day: number, off: ReadonlySet<number>, weekend: RoomWeekend) => !WEEKEND_DAYS[weekend].includes(weekdayOf(day)) && !off.has(day);
const holidaySet = (holidays: readonly string[]) => new Set(holidays.map(h => dayOf(h, 'holiday')));

/**
 * The date `days` business days after `start` (before it when negative). The weekend (Saturday and Sunday unless the
 * room picks another) and the holidays are not business days. Zero days gives `start` itself when it is a business
 * day, otherwise the next business day.
 */
export function addBusinessDays(start: string, days: number, holidays: readonly string[], weekend: RoomWeekend = 'sat-sun'): string {
  if (!Number.isInteger(days) || Math.abs(days) > MAX_BUSINESS_DAYS) throw new BringYourAiError('BAD_REQUEST', `days must be a whole number from -${MAX_BUSINESS_DAYS} to ${MAX_BUSINESS_DAYS}`);
  const off = holidaySet(holidays);
  let day = dayOf(start, 'start date');
  if (days === 0) { while (!isBusiness(day, off, weekend)) day++; return isoOf(day); }
  const step = days > 0 ? 1 : -1;
  for (let left = Math.abs(days); left > 0;) { day += step; if (isBusiness(day, off, weekend)) left--; }
  return isoOf(day);
}

/**
 * Business days after `start` up to and including `end`; negative when `end` comes first. For a positive count it
 * undoes addBusinessDays (businessDaysBetween(s, addBusinessDays(s, n)) === n for n > 0); zero or a negative count from
 * a start that is not itself a business day does not round-trip.
 */
export function businessDaysBetween(start: string, end: string, holidays: readonly string[], weekend: RoomWeekend = 'sat-sun'): number {
  const off = holidaySet(holidays);
  const a = dayOf(start, 'start date'), b = dayOf(end, 'end date');
  if (Math.abs(b - a) > MAX_BUSINESS_DAYS * 2) throw new BringYourAiError('BAD_REQUEST', 'Those dates are too far apart');
  const [lo, hi, sign] = a <= b ? [a, b, 1] : [b, a, -1];
  let n = 0;
  for (let day = lo + 1; day <= hi; day++) if (isBusiness(day, off, weekend)) n++;
  return sign * n;
}

/** A stored or submitted approval, cleaned: unknown functions and malformed holidays are dropped, never trusted. */
export function parseRoomFunctions(value: unknown): RoomFunctions {
  const v = value && typeof value === 'object' ? value as Partial<Record<keyof RoomFunctions, unknown>> : {};
  const approved = Array.isArray(v.approved) ? ROOM_FUNCTION_IDS.filter(id => (v.approved as unknown[]).includes(id)) : [];
  const holidays = Array.isArray(v.holidays)
    ? [...new Set((v.holidays as unknown[]).filter((h): h is string => { try { dayOf(h as string); return true; } catch { return false; } }))].sort().slice(0, MAX_ROOM_HOLIDAYS)
    : [];
  const version = typeof v.version === 'number' && Number.isInteger(v.version) && v.version >= 0 ? v.version : 0;
  const weekend = ROOM_WEEKENDS.find(w => w === v.weekend) ?? 'sat-sun';
  const timeZone = typeof v.timeZone === 'string' && isTimeZone(v.timeZone) ? v.timeZone : 'UTC';
  return { approved, holidays, version, weekend, timeZone, ...(v.timeZoneChosen === true ? { timeZoneChosen: true as const } : {}),
    ...(typeof v.approvedBy === 'string' ? { approvedBy: v.approvedBy } : {}), ...(typeof v.approvedAt === 'number' ? { approvedAt: v.approvedAt } : {}) };
}

/** Whether the runtime knows this IANA time zone. */
export function isTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** The zone in effect: the host's pick, else the room's standup zone when it has one, else the zone saved with it. */
export function effectiveRoomFunctions(config: RoomFunctions, standupZone?: string | null): RoomFunctions {
  return !config.timeZoneChosen && standupZone && isTimeZone(standupZone) ? { ...config, timeZone: standupZone } : config;
}
const todayIn = (timeZone: string, now: number) => dayOf(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now));
/** "2026-11-20 Fri (America/New_York)". */
export const roomToday = (config: RoomFunctions, now: number): string => { const d = todayIn(config.timeZone, now); return `${isoOf(d)} ${WEEKDAY[weekdayOf(d)]} (${config.timeZone})`; };

/** Runs one call against the room's approval. Refuses anything the host has not turned on. */
export function runRoomFunction(config: RoomFunctions, input: RoomFunctionInput, now?: number): RoomFunctionResult {
  if (!config.approved.includes('business_days')) throw new BringYourAiError('FORBIDDEN', 'Business-day math is not turned on in this project. The host can turn it on under Project functions.');
  const result = input.name === 'add_business_days'
    ? (() => { if (input.days === undefined) throw new BringYourAiError('BAD_REQUEST', 'add_business_days needs days'); return addBusinessDays(input.start, input.days, config.holidays, config.weekend); })()
    : (() => { if (input.end === undefined) throw new BringYourAiError('BAD_REQUEST', 'business_days_between needs end'); return businessDaysBetween(input.start, input.end, config.holidays, config.weekend); })();
  // Only the holidays between the two dates, so the answer shows what it skipped without the whole list.
  const to = typeof result === 'string' ? result : input.end!;
  const [lo, hi] = [input.start, to].sort() as [string, string];
  return { name: input.name, result, version: config.version, holidays: config.holidays.filter(h => h >= lo && h <= hi), weekend: ROOM_WEEKEND_LABEL[config.weekend], ...(now !== undefined ? { today: roomToday(config, now) } : {}) };
}

/**
 * The next business days counted from today, for the room's AIs. A model that can look a count up in a list does not
 * have to do calendar arithmetic, so this works for an AI with no tools at all. Empty when the room has not approved it.
 */
export function businessDayCalendar(config: RoomFunctions, now: number, days = BUSINESS_DAY_CALENDAR_DAYS): string {
  if (!config.approved.includes('business_days')) return '';
  const off = holidaySet(config.holidays);
  const today = todayIn(config.timeZone, now);
  const label = (day: number) => `${isoOf(day)} ${WEEKDAY[weekdayOf(day)]}`;
  const list: string[] = [];
  for (let day = today, n = 0; n < days;) { day++; if (isBusiness(day, off, config.weekend)) list.push(`${label(day)} = ${++n}`); }
  const last = isoOf(today + 400);
  const upcoming = config.holidays.filter(h => h > isoOf(today) && h <= last);
  return `Project business-day calendar (approved by the host, version ${config.version}; ${ROOM_WEEKEND_LABEL[config.weekend]} and the project's holidays are not business days). ` +
    `Today (${config.timeZone}) is ${label(today)}. Business days from today: ${list.join(', ')}. ` +
    `Project holidays ahead: ${upcoming.length ? upcoming.join(', ') : 'none'}. ` +
    'For any business-day date or count, use this list (or the room_function tool when you have it) instead of working it out yourself, and say the date it gives.';
}

/** Whether a message is about business days or a deadline, so the calendar only rides along when it can help. */
export function mentionsBusinessDays(text: string): boolean {
  return /\b(business|working|work|week)[ -]?days?\b|\bholidays?\b|\bdeadlines?\b|\bdue (date|on|by|in)\b|\bsla\b/i.test(text);
}
