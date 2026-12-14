/**
 * Team rules, roles and the team audit log (Team plan only; the server checks the plan on every call).
 *
 * Roles: the team's owner (whoever owns the Team plan), admins and members hold seats; clients are free seats for an
 * agency's customers, who may watch the team's rooms and approve merges but never bring AIs, start work or change
 * anything. Anyone in a team room who is on none of these is a room guest, exactly as before.
 */
import type { TeamRole } from './team-extras.js';
import { dayIn } from './pm/planning.js';
export const TEAM_ROLES = ['owner', 'admin', 'member', 'client'] as const satisfies readonly TeamRole[];
export const isTeamRole = (v: unknown): v is TeamRole => typeof v === 'string' && (TEAM_ROLES as readonly string[]).includes(v);
/** Roles an owner or admin may hand out (there is one owner: whoever holds the Team plan). */
export const ASSIGNABLE_ROLES = ['admin', 'member', 'client'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];
export const TEAM_ROLE_NAME: Record<TeamRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', client: 'Client' };
export const TEAM_ROLE_BLURB: Record<TeamRole, string> = {
  owner: 'Holds the plan. Everything an admin can do, and cannot be removed.',
  admin: 'Sets team rules and roles, and reads the audit log.',
  member: 'Brings AIs and works in every team project.',
  client: 'Watches team projects and approves merges. Cannot bring AIs or change anything.',
};
/** Who may change rules and roles and read the audit log: canManageTeam (team-extras). */
/** Free client seats per team. */
export const MAX_TEAM_CLIENTS = 20;

/**
 * Rules set once for the team, applied in every room the team hosts. All of them are checked by the server's merge
 * gate, so they also reach GitHub through the room's `bringyourai/gate` status and check run.
 */
export interface TeamRules {
  /** People (not AIs) who must approve the same commit before it can merge. 1 = today's rule (owner and host). */
  minApprovals: number;
  /** When a client is in the room, one of the clients must approve too. */
  clientApproval: boolean;
  /** Days with no merges and no deploys (0 = Sunday ... 6 = Saturday), in `timeZone`. */
  freezeDays: number[];
  /** IANA time zone for freeze days. */
  timeZone: string;
  /**
   * Paths AIs may not change, as globs (`billing/**`, `*.sql`, `infra/`). An AI's pull request touching one cannot pass
   * the gate: a person has to make that change.
   */
  protectedPaths: string[];
  /**
   * The team's own file store (an https address, such as its SharePoint, Drive or S3 folder). When set, a room's file
   * references (room-ops.ts) must point under it: the same origin, at or below its path.
   */
  fileStore?: string;
  /** Dated change freezes (a launch, the holidays): no merges and no deploys from `from` through `to`, in `timeZone`. */
  freezePeriods?: FreezePeriod[];
}
/** A dated change freeze. Dates are `YYYY-MM-DD` in the team's time zone; both days are frozen. */
export interface FreezePeriod { from: string; to: string; reason: string }
export const MAX_FREEZE_PERIODS = 20;
export const MAX_FREEZE_DAYS = 92;
export const MAX_FREEZE_REASON = 80;
export const DEFAULT_TEAM_RULES: TeamRules = { minApprovals: 1, clientApproval: false, freezeDays: [], timeZone: 'UTC', protectedPaths: [] };
export const MAX_MIN_APPROVALS = 5;
export const MAX_PROTECTED_PATHS = 25;
export const MAX_PROTECTED_PATH_CHARS = 120;
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const PATH_OK = /^[A-Za-z0-9_.\-/*?{},@+ ]+$/;
/** Checks and tidies rules from a request; throws a plain-words message for anything wrong. */
export function readTeamRules(input: unknown): TeamRules {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Rules must be an object');
  const v = input as Record<string, unknown>;
  const min = v.minApprovals ?? DEFAULT_TEAM_RULES.minApprovals;
  if (!Number.isInteger(min) || (min as number) < 1 || (min as number) > MAX_MIN_APPROVALS) throw new Error(`Approvals must be a whole number from 1 to ${MAX_MIN_APPROVALS}`);
  const days = v.freezeDays ?? [];
  if (!Array.isArray(days) || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error('Freeze days must be weekday numbers 0 to 6');
  const tz = v.timeZone ?? 'UTC';
  if (typeof tz !== 'string' || tz.length > 64) throw new Error('Unknown time zone');
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { throw new Error('Unknown time zone'); }
  const paths = v.protectedPaths ?? [];
  if (!Array.isArray(paths) || paths.length > MAX_PROTECTED_PATHS) throw new Error(`Up to ${MAX_PROTECTED_PATHS} protected paths`);
  const tidy: string[] = [];
  for (const p of paths) {
    if (typeof p !== 'string') throw new Error('Protected paths must be text');
    const t = p.trim().replace(/^\.?\/+/, '');
    if (!t) continue;
    if (t.length > MAX_PROTECTED_PATH_CHARS || !PATH_OK.test(t) || t.includes('..')) throw new Error(`"${p.slice(0, 40)}" is not a path pattern`);
    if (!tidy.includes(t)) tidy.push(t);
  }
  if (v.clientApproval !== undefined && typeof v.clientApproval !== 'boolean') throw new Error('Client approval is on or off');
  let fileStore: string | undefined;
  if (v.fileStore !== undefined && v.fileStore !== null && v.fileStore !== '') {
    let url: URL | null = null;
    try { url = typeof v.fileStore === 'string' && v.fileStore.length <= 300 ? new URL(v.fileStore) : null; } catch { url = null; }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('The file store is an https address with no password, query or #');
    fileStore = url.href;
  }
  const periods = readFreezePeriods(v.freezePeriods);
  return { minApprovals: min as number, clientApproval: v.clientApproval === true, freezeDays: [...new Set(days as number[])].sort(), timeZone: tz, protectedPaths: tidy, ...(fileStore ? { fileStore } : {}), ...(periods.length ? { freezePeriods: periods } : {}) };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;
const realDay = (d: string) => ISO_DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
function readFreezePeriods(input: unknown): FreezePeriod[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input) || input.length > MAX_FREEZE_PERIODS) throw new Error(`Up to ${MAX_FREEZE_PERIODS} change freezes`);
  const out: FreezePeriod[] = [];
  for (const p of input) {
    const v = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    const from = typeof v.from === 'string' ? v.from : '', to = typeof v.to === 'string' ? v.to : '';
    if (!realDay(from) || !realDay(to)) throw new Error('A change freeze needs a start and end date');
    if (to < from) throw new Error('A change freeze ends on or after the day it starts');
    if (dayNumber(to) - dayNumber(from) + 1 > MAX_FREEZE_DAYS) throw new Error(`A change freeze lasts up to ${MAX_FREEZE_DAYS} days`);
    const reason = typeof v.reason === 'string' ? v.reason.replace(/\s+/g, ' ').trim().slice(0, MAX_FREEZE_REASON) : '';
    if (!reason) throw new Error('Say why the team freezes changes (a launch, the holidays)');
    if (!out.some(o => o.from === from && o.to === to)) out.push({ from, to, reason });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

/** The dated change freeze in force at `ts`, else null. */
export function frozenPeriod(rules: Pick<TeamRules, 'freezePeriods' | 'timeZone'>, ts: number): FreezePeriod | null {
  if (!rules.freezePeriods?.length) return null;
  const day = dayIn(ts, rules.timeZone);
  return rules.freezePeriods.find(p => p.from <= day && day <= p.to) ?? null;
}
/** "Jan 3" (or "Jan 3, 2027" in another year than `nowYear`) for a `YYYY-MM-DD` day. */
export function freezeDayLabel(day: string, nowYear?: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(nowYear !== undefined && d.getUTCFullYear() !== nowYear ? { year: 'numeric' } : {}) });
}

/** The weekday (0-6) at `ts` in `timeZone`. */
export function weekdayIn(ts: number, timeZone: string): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(new Date(ts));
  return Math.max(0, (WEEKDAY_NAMES as readonly string[]).indexOf(name));
}
/** The freeze day's name when `ts` falls on one, else null. */
export function frozenDay(rules: Pick<TeamRules, 'freezeDays' | 'timeZone'>, ts: number): string | null {
  if (!rules.freezeDays.length) return null;
  const day = weekdayIn(ts, rules.timeZone);
  return rules.freezeDays.includes(day) ? WEEKDAY_NAMES[day]! : null;
}

/**
 * Glob match for repo paths: `**` crosses folders, `*` and `?` stay inside one, `{a,b}` picks one, a trailing `/`
 * means everything under that folder, and a pattern without a slash matches that name in any folder.
 */
export function matchesPath(pattern: string, path: string): boolean {
  let p = pattern.trim().replace(/^\.?\/+/, '');
  if (!p) return false;
  if (p.endsWith('/')) p += '**';
  if (!p.includes('/')) p = `**/${p}`;
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = p.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      re += `(?:${p.slice(i + 1, end).split(',').map(s => s.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  // A folder pattern without a trailing slash (`billing`) also covers what is inside it.
  return new RegExp(`^${re}(?:/.*)?$`).test(path);
}
/** The changed files that hit a protected pattern. */
export function protectedHits(patterns: readonly string[], files: readonly string[]): string[] {
  return patterns.length ? files.filter(f => patterns.some(p => matchesPath(p, f))) : [];
}

/** What the merge gate reports about team rules (on GateStatus.team). */
export interface TeamGateView {
  approvals: { have: number; need: number };
  /** Members whose yes counts (the team's people in the room), and those of them who approved this commit. */
  approverIds?: string[];
  approvedBy?: string[];
  /** The team's clients in the room. */
  clientIds?: string[];
  clientApproval?: { needed: boolean; given: boolean; approvedBy?: string[] };
  /** Today's freeze day when merges are frozen now. */
  frozen?: string;
  /** The dated change freeze in force now: its reason and last day (`YYYY-MM-DD`). */
  freeze?: { reason: string; until: string };
  /** Protected files the AI's pull request touches; empty when clear. */
  protectedHits?: string[];
  /** The pull request's files are still being checked against protected paths. */
  protectedPending?: boolean;
}

/** Who did something, as the room saw them. */
export interface TeamAuditActor { login: string | null; handle: string; kind: 'human' | 'ai' | 'system' }
export interface TeamAuditInput {
  roomId?: string;
  roomName?: string;
  actor: TeamAuditActor;
  /** The AI that did it, or the AI whose work it was about. */
  ai?: { handle: string; ownerLogin: string | null };
  /** A stable id such as `merge.approve`, `review.submit`, `rules.change`. */
  action: string;
  /** What it was about, in plain words: "task #4 Fix login (PR #12) at 1a2b3c4". */
  subject: string;
  /**
   * The Accord authority the room stamped on it: `owner` (the AI's own owner), `host`, a team role (`admin`,
   * `member`, `client`), `peer` (anyone else) or `system` (the room itself).
   */
  authority: string;
  detail?: string;
}
export interface TeamAuditEntry extends TeamAuditInput {
  id: number;
  at: number;
  teamRole: TeamRole | null;
  /** `sha256:` of the entry chained to the one before it; editing or removing any earlier entry breaks every later hash. */
  hash: string;
  prevHash: string;
}
/** Plain-words names for audit actions, for the log's list and the CSV. */
export const TEAM_AUDIT_ACTIONS: Record<string, string> = {
  'merge.approve': 'Approved a merge', 'merge.request': 'Asked to merge', 'merge.done': 'Merged',
  'review.submit': 'Reviewed', 'task.create': 'Made a task', 'task.claim': 'Took a task', 'task.reassign': 'Reassigned a task',
  'run.approve': 'Approved a test run', 'run.deny': 'Denied a test run', 'run.kill': 'Stopped a test run',
  'action.decide': 'Answered an approval', 'deploy': 'Deployed',
  'member.remove': 'Removed someone', 'ai.switch': 'Switched an AI on or off', 'ai.stop': 'Stopped an AI', 'room.halt': 'Used Stop all AIs',
  'ai.join': 'An AI joined', 'rule.block': 'A team rule held a merge',
  'rules.change': 'Changed team rules', 'role.change': 'Changed a role', 'client.add': 'Added a client', 'client.remove': 'Removed a client', 'client.invite_accept': 'A client accepted a project invite',
  'audit.export': 'Exported the audit log',
  'pool.call_in': 'Called in a team AI', 'pool.release': 'Released a team AI', 'pool.share': 'Shared an AI with the team', 'pool.unshare': 'Stopped sharing an AI',
  'signin.rules': 'Changed team sign-in', 'signin.join': 'Joined through team sign-in',
  'room.team_off': 'Took a project out of the team', 'room.team_on': 'Brought a project into the team',
  'room.client_sign_off': 'Changed required client sign-off', 'room.spend_cap': 'Changed a project AI spend cap',
  'client.offboard': 'Offboarded a client', 'client.export': "Exported a client's work",
  'pool.repo_allow': 'Let a team AI build in a repo', 'pool.repo_deny': 'Kept a team AI to talk in a repo',
};
export const auditActionName = (action: string): string => TEAM_AUDIT_ACTIONS[action] ?? action;

/** A room's Team switch (room setting). Off: the host keeps that room out of the team (no rules, no dashboard, no log). */
export const TEAM_ROOM_SETTING = 'teamRoom';
export interface TeamRoomSwitch {
  roomId: string;
  name: string;
  repo: string;
  on: boolean;
  canChangeTeam?: boolean;
  canManageSignOff?: boolean;
  signOff?: { reviewer: string | null; joined: boolean; operatorRequired: boolean };
  githubGate?: import('./main-lock.js').MainLockState;
}

/** Team › Changes (`GET /api/team/changes`): the change calendar, what waits for approval, and what changed lately. */
export interface ChangeCalendarDay {
  /** `YYYY-MM-DD` in the team's time zone. */
  date: string;
  weekday: number;
  /** Why no merges or deploys happen that day: a weekly quiet day or a dated freeze. */
  freeze: { kind: 'weekly' | 'dated'; reason: string } | null;
  /** Merges and deploys that day (days up to today). */
  changes: number;
}
export interface ChangeWaiting {
  roomId: string;
  roomName: string;
  kind: 'merge' | 'deploy' | 'rollback';
  title: string;
  /** Who asks, as a handle. */
  by: string;
  at: number | null;
}
export interface ChangeRecent { at: number; action: string; label: string; subject: string; roomName: string | null; by: string }
export interface ChangeCalendarView {
  timeZone: string;
  today: string;
  freezeDays: number[];
  periods: FreezePeriod[];
  /** Today's freeze, if any. */
  frozenNow: { reason: string; until: string | null } | null;
  days: ChangeCalendarDay[];
  waiting: ChangeWaiting[];
  recent: ChangeRecent[];
  /** The owner and admins add and remove change freezes. */
  canEdit: boolean;
}
