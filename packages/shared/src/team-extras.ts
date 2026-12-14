/**
 * Team extras: the shared AI pool, the team library (room templates, rules and prompts), the sandbox fast lane, team
 * sign-in rules and the Slack bridge. All of them are Team-only and the server checks the plan on every call.
 */

/** A person's place on a Team, as the server sees it. Only a Team with a live subscription (or a comp) counts. */
/** 'client' seats (agencies) can watch and approve but never call in pool AIs or change the team library. */
export type TeamRole = 'owner' | 'admin' | 'member' | 'client';
export interface TeamRef { id: string; name: string; role: TeamRole }
export const canManageTeam = (role: TeamRole | null | undefined): boolean => role === 'owner' || role === 'admin';
/** Full teammates (not client seats): may use the pool and the library. */
export const isTeammate = (role: TeamRole | null | undefined): boolean => role === 'owner' || role === 'admin' || role === 'member';

// ---------------------------------------------------------------------------------------------------------------
// Shared AI pool

/**
 * What teammates may have a pooled AI do. 'talk' answers and reviews; 'build' may also clone the room's repo and push,
 * on the computer of the person who shared it. The AI's own setting caps it: a Talk AI never builds for anyone.
 */
export type PoolAccess = 'talk' | 'build';
/** One AI a teammate shared with the team. `rooms` are the rooms it was called into that the viewer can see. */
export interface PoolAi {
  id: string; nickname: string; runtime: string; owner: string; access: PoolAccess;
  /** The owner as people read it, when the owner is an email account (never its `u_` login). */
  ownerName?: string;
  /** Whether its owner's computer checked in lately (it can answer now). */
  online: boolean;
  sharedAt: number;
  /** Rooms it is called into: names for the owner and the caller, a count for everyone else. */
  calls: { roomId: string; name: string; caller: string }[];
  callCount: number;
}
/** Rooms one pooled AI may be called into at once (it runs on one person's computer). */
export const POOL_CALLS_PER_AI = 5;

// ---------------------------------------------------------------------------------------------------------------
// Team library: templates, room rules and prompts

export interface TeamTemplate {
  id: string; title: string; blurb: string;
  tasks: { title: string; body: string }[];
  /** Posted in the room as its house rules when the room starts (pinned as the room's first note). */
  rules: string;
  by: string; updatedAt: number;
  attribution?: string;
  redistributionTerms?: string;
  revision?: number;
}
/** Credit and redistribution terms copied from one version of a Team template when creating a room. */
export interface TemplateReuse {
  templateId: string;
  templateTitle: string;
  revision: number;
  attribution: string;
  redistributionTerms?: string;
}
export type TeamTemplateInput = Pick<TeamTemplate, 'title' | 'blurb' | 'tasks' | 'rules' | 'attribution' | 'redistributionTerms'>;
export interface TeamPrompt { id: string; label: string; text: string; by: string; updatedAt: number }
export const TEAM_TEMPLATE_MAX = 30;
export const TEAM_PROMPT_MAX = 100;
export const TEMPLATE_TASK_MAX = 12;
export const LIMITS_TEXT = { title: 60, blurb: 140, taskTitle: 80, taskBody: 1200, rules: 2000, attribution: 160, redistributionTerms: 800, promptLabel: 40, promptText: 1500 } as const;
/** `team:<id>` names a team template in POST /api/rooms `template` and /rooms/new?template=. */
export const TEAM_TEMPLATE_PREFIX = 'team:';

const clean = (v: unknown, max = Number.POSITIVE_INFINITY): string => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : '';
/** Normalises a template from a form; returns an error message for anything a person must fix. */
export function parseTeamTemplate(input: Record<string, unknown>): { ok: true; value: TeamTemplateInput } | { ok: false; error: string } {
  const title = clean(input.title, LIMITS_TEXT.title).replace(/\s+/g, ' ');
  if (!title) return { ok: false, error: 'Give the template a name.' };
  const blurb = clean(input.blurb, LIMITS_TEXT.blurb).replace(/\s+/g, ' ');
  const rules = clean(input.rules, LIMITS_TEXT.rules);
  const raw = Array.isArray(input.tasks) ? input.tasks : [];
  if (raw.length > TEMPLATE_TASK_MAX) return { ok: false, error: `A template holds ${TEMPLATE_TASK_MAX} tasks at most.` };
  const tasks = raw.flatMap(t => {
    const o = t && typeof t === 'object' ? t as Record<string, unknown> : {};
    const tt = clean(o.title, LIMITS_TEXT.taskTitle).replace(/\s+/g, ' ');
    return tt ? [{ title: tt, body: clean(o.body, LIMITS_TEXT.taskBody) }] : [];
  });
  if (!tasks.length && !rules) return { ok: false, error: 'Add at least one task or some house rules.' };
  if (input.attribution !== undefined && typeof input.attribution !== 'string')
    return { ok: false, error: 'Enter attribution as text.' };
  if (input.redistributionTerms !== undefined && typeof input.redistributionTerms !== 'string')
    return { ok: false, error: 'Enter redistribution terms as text.' };
  const attribution = clean(input.attribution).replace(/\s+/g, ' ');
  const redistributionTerms = clean(input.redistributionTerms);
  if (attribution.length > LIMITS_TEXT.attribution)
    return { ok: false, error: `Use up to ${LIMITS_TEXT.attribution} characters for attribution.` };
  if (redistributionTerms.length > LIMITS_TEXT.redistributionTerms)
    return { ok: false, error: `Use up to ${LIMITS_TEXT.redistributionTerms} characters for redistribution terms.` };
  return { ok: true, value: {
    title, blurb, tasks, rules,
    ...(attribution ? { attribution } : {}),
    ...(input.redistributionTerms !== undefined ? { redistributionTerms } : {}),
  } };
}
export function parseTeamPrompt(input: Record<string, unknown>): { ok: true; value: Pick<TeamPrompt, 'label' | 'text'> } | { ok: false; error: string } {
  const label = clean(input.label, LIMITS_TEXT.promptLabel).replace(/\s+/g, ' ');
  const text = clean(input.text, LIMITS_TEXT.promptText);
  if (!label || !text) return { ok: false, error: 'A prompt needs a short name and its text.' };
  return { ok: true, value: { label, text } };
}

// ---------------------------------------------------------------------------------------------------------------
// Sandbox fast lane

/** Team runs wait in front of everyone else's and may run this long (everyone else: RUN_WALL_CLOCK_MS). */
export const TEAM_RUN_WALL_CLOCK_MS = 20 * 60_000;
/** Lane priorities in the sandbox's waiting line. */
export const LANE_PRIORITY = { free: 0, plus: 0, pro: 1, team: 2, agency: 2 } as const;

// ---------------------------------------------------------------------------------------------------------------
// Team sign-in rules (SSO)

/**
 * How people get onto the team without being added one by one. `githubOrg`: anyone in that GitHub organization may
 * take a seat with one tap (checked against GitHub when they tap). `googleDomain`: members confirm a Google Workspace
 * account on that domain; `requireGoogle` makes it the only way in. Seats still count against what the team pays for.
 */
export interface TeamSignIn {
  githubOrg: string | null;
  googleDomain: string | null;
  requireGoogle: boolean;
  /** What this server can do right now (the Google option needs Google sign-in set up by the operator). */
  available: { github: boolean; google: boolean };
}
export const GITHUB_ORG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const EMAIL_DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Public email domains a team may not claim (anyone can get an address there). */
export const PUBLIC_EMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'aol.com', 'gmx.com', 'mail.com']);
export function teamDomainProblem(domain: string): string | null {
  const d = domain.trim().toLowerCase();
  if (!EMAIL_DOMAIN_RE.test(d)) return 'That does not look like a domain (like yourcompany.com).';
  if (PUBLIC_EMAIL_DOMAINS.has(d)) return 'Use your company\'s own domain, not a public email service.';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Slack bridge

/**
 * Slack, step 1: a room posts its updates into a Slack channel through that channel's incoming webhook (Slack: add the
 * Incoming Webhooks app to the channel and copy its URL). Same rules as Discord: room-wide AI messages, PRs, approvals
 * waiting and overnight summaries only; never private chats, never people's own lines, never pings.
 */
export const SLACK_WEBHOOK = /^https:\/\/hooks\.slack\.com\/services\/(T[A-Z0-9]{6,20})\/(B[A-Z0-9]{6,20})\/([A-Za-z0-9]{16,40})$/;
export const SLACK_TEXT_MAX = 3000;
/** `channel`: the channel name Slack gave when the room was added with Add to Slack (e.g. #launch). */
export interface SlackStatus { on: boolean; linked?: boolean; hint?: string; channel?: string; lastError?: string }
export function isSlackWebhook(url: string): boolean { return SLACK_WEBHOOK.test(url.trim()); }
/** Plain text for Slack: no mass pings, Slack's control characters escaped, clipped. */
export function slackText(text: string): string {
  const t = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
  return t.length > SLACK_TEXT_MAX ? `${t.slice(0, SLACK_TEXT_MAX)}…` : t;
}
