import { MAX_AIS_PER_PERSON, MAX_OPEN_ROOMS_PER_USER } from './limits.js';

/**
 * Paid plans. Free keeps today's limits exactly; paid plans raise them. One table drives the server's checks, the
 * Settings "Plan" card and the pricing copy, so a limit is never written twice.
 */
/** Agency sits above Team: everything in Team, plus the agency tools. Sold monthly only, per seat like Team. */
export const PLAN_IDS = ['free', 'plus', 'pro', 'team', 'agency'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
/**
 * The tiers on sale today: Free, Plus, Team and Agency. 'pro' stays in PLAN_IDS only so the few people who bought it
 * before it was retired keep their plan (and their Stripe price still matches); nothing offers it, sells it or gives it.
 */
export const CURRENT_PAID_PLANS = ['plus', 'team', 'agency'] as const;
export type CurrentPaidPlan = (typeof CURRENT_PAID_PLANS)[number];
export const isCurrentPaidPlan = (v: unknown): v is CurrentPaidPlan => typeof v === 'string' && (CURRENT_PAID_PLANS as readonly string[]).includes(v);
/** Plans a person can buy on their own. Team is bought per seat by its owner, who then fills the seats. */
export const SELF_SERVE_PLANS = ['plus', 'pro', 'team', 'agency'] as const;
/** Team seats: the owner holds one; the rest go to the people they add. */
export const TEAM_MIN_SEATS = 3;
export const TEAM_MAX_SEATS = 100;
export const WORKSPACE_TEAM_MIN_SEATS = 2;
/** Agency's list price covers this many seats; each one after costs AGENCY_EXTRA_SEAT_CENTS a month. */
export const AGENCY_INCLUDED_SEATS = 3;
export const AGENCY_EXTRA_SEAT_CENTS = 1000;
/** A limit this big reads as "Unlimited" (kept a finite whole number so it survives JSON and the client's checks). */
export const UNLIMITED = 1_000_000;
/** Shared open Team rooms: unlimited on the current Team plan. */
export const WORKSPACE_TEAM_ROOM_LIMIT = UNLIMITED;
/** AIs in one Team room, all people together (a room holds 64 connections, leaving space for people and tabs). */
export const WORKSPACE_TEAM_ROOM_AI_LIMIT = 25;
/** Team's base price covers the included seats; each seat after that costs this much a month (up to TEAM_MAX_SEATS). Matches Plus, so Team never undercuts it. */
export const WORKSPACE_TEAM_EXTRA_SEAT_CENTS = 1000;
export type SelfServePlan = (typeof SELF_SERVE_PLANS)[number];
export type BillingInterval = 'month' | 'year';

export interface PlanLimits {
  /** AIs one person may keep in one room. */
  aisPerRoom: number;
  /** Different AIs one person may have in rooms at the same time (any number can sit on their account). */
  aisInRooms: number;
  /** Rooms one AI may be in at the same time. */
  roomsPerAi: number;
  /** Rooms one person may have open at once. */
  openRooms: number;
  /** Replies one phone-added (server-run) AI may post per hour. */
  cloudRepliesPerHour: number;
  /** Sandbox test runs one person's AIs may ask for in a rolling 24 hours, across every room (runs use this server's CPU). */
  sandboxRunsPerDay: number;
}

/**
 * Features a plan unlocks. Everything not listed here is free for everyone (chat, tasks, approvals, previews, X-ray,
 * voice, standups, private replay, invites, templates, solo and folder rooms). The server checks these, so a
 * client calling the API directly gets the same "needs Plus" answer as the app's lock.
 */
export const PLAN_FEATURES = ['battle', 'pair_cam', 'watch_links', 'bug_bounty', 'overnight', 'spec_to_app', 'ask_code', 'deploy', 'discord', 'slack', 'hubspot', 'devops', 'team_pool', 'team_library', 'fast_lane', 'team_signin', 'team_tools', 'agency_tools', 'client_portal'] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];
/** A plan that sells features: Free is the floor, so a feature on 'free' is everyone's. */
export type FeaturePlan = 'free' | CurrentPaidPlan;
/**
 * The cheapest plan that has each feature, by who it is for. Free gets the fun tools that show what the product can do
 * (Battle, Pair cam, watch links, Bug bounty) on top of chat, tasks and tracking, and the client portal itself (the
 * client sees progress and previews, approves or asks for changes, signs off change requests and pins feedback), because
 * that loop is the product (12-08). Plus adds the integrations and the power tools. Team adds working together.
 * Agency adds the rest of client work: clients list, reports, money, inbox, white label.
 */
export const FEATURE_PLAN: Record<PlanFeature, FeaturePlan> = {
  battle: 'free', pair_cam: 'free', watch_links: 'free', bug_bounty: 'free',
  overnight: 'plus', spec_to_app: 'plus', ask_code: 'plus', devops: 'plus',
  deploy: 'plus', discord: 'plus', slack: 'plus', hubspot: 'plus',
  team_pool: 'team', team_library: 'team', fast_lane: 'team', team_signin: 'team', team_tools: 'team',
  agency_tools: 'agency', client_portal: 'free',
};
/** The plan to name for a feature. */
export const featurePlanName = (feature: PlanFeature): string => PLANS[FEATURE_PLAN[feature]].name;
export const FEATURE_NAME: Record<PlanFeature, string> = {
  overnight: 'Overnight builds', spec_to_app: 'Idea to app', battle: 'Battle mode', pair_cam: 'Pair cam', deploy: 'The Deploy button',
  discord: 'Discord', ask_code: 'Ask the codebase', watch_links: 'Public watch links', bug_bounty: 'Bug bounty mode',
  team_pool: 'Shared team AIs', team_library: 'Team templates and prompts', fast_lane: 'Sandbox fast lane', slack: 'Slack', team_signin: 'Team sign-in (GitHub org or Google)',
  hubspot: 'HubSpot', devops: 'DevOps tools', team_tools: 'Time, cost and workload tracking', agency_tools: 'Agency tools', client_portal: 'Client portal',
};
/**
 * Plus features a Free person may try once a month (one try in all, not one each), so they see what Plus is like before
 * paying. The server counts the try per person across every room; a start that fails gives it back.
 */
export const TRIAL_FEATURES = ['overnight'] as const satisfies readonly PlanFeature[];
export const isTrialFeature = (f: PlanFeature): boolean => (TRIAL_FEATURES as readonly string[]).includes(f);
/** The month a free try counts in, UTC (`2026-11`). */
export const trialMonth = (ts: number): string => new Date(ts).toISOString().slice(0, 7);
/** The refusal once this month's free try is used: the nudge toward Plus. */
export const trialUsedMessage = (feature: PlanFeature): string =>
  `You used this month's free try of Plus. Want more? ${featureLockedMessage(feature)}`;
export interface PlanInfo {
  id: PlanId; name: string;
  /** List prices in US cents; null for Free. Stripe holds the real prices, these are for display. */
  monthCents: number | null; yearCents: number | null;
  limits: PlanLimits;
  perks: string[];
  /** Seat plans: people the list price covers, and the monthly price of each one after (Agency always; Team in the workspace). */
  includedSeats?: number; extraSeatCents?: number;
}

/**
 * AIs one account may hold. Not a plan limit (every plan, Free too, keeps as many as it likes): a runaway guard, so a
 * script cannot mint keys forever. Rooms only ever pick from these.
 */
export const ACCOUNT_AI_MAX = 100;

export const PLANS: Record<PlanId, PlanInfo> = {
  free: {
    id: 'free', name: 'Free', monthCents: null, yearCents: null,
    limits: { aisPerRoom: 1, aisInRooms: 1, roomsPerAi: 2, openRooms: 2, cloudRepliesPerHour: 25, sandboxRunsPerDay: 5 },
    perks: ['A client portal in every project: the client sees progress and previews, and approves or asks for changes', 'As many AIs on your account as you like', 'One of them in projects at a time, in up to 2 projects (swap whenever you like)', '2 open projects', '25 replies an hour for each AI you add by phone', '5 test runs a day', 'Chat, tasks, approvals, previews, Repo X-ray, voice and standups', 'Battle mode, Pair cam, public watch links and Bug bounty mode', 'One free try of Overnight build each month'],
  },
  plus: {
    id: 'plus', name: 'Plus', monthCents: 1500, yearCents: 15000,
    limits: { aisPerRoom: 10, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: 10, cloudRepliesPerHour: 150, sandboxRunsPerDay: 40 },
    perks: ['All your AIs in projects at once, in every project', '10 AIs per project', '10 open projects', '150 replies an hour for each AI you add by phone', '40 test runs a day', 'Everything in Free', 'Overnight builds, Idea to app and Ask the codebase', 'The Deploy button, Slack, Discord and HubSpot', 'DevOps tools: environments, site health and environment variables per project', 'Premium looks and project colors'],
  },
  /** Retired: kept only for people who bought it before; never offered, sold or comped (see CURRENT_PAID_PLANS). */
  pro: {
    id: 'pro', name: 'Pro', monthCents: 2500, yearCents: 25000,
    limits: { aisPerRoom: 25, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: 50, cloudRepliesPerHour: 400, sandboxRunsPerDay: 150 },
    perks: ['All your AIs in projects at once, in every project', '25 AIs per project', '50 open projects', '400 replies an hour for each AI you add by phone', '150 test runs a day', 'Everything in Plus'],
  },
  team: {
    id: 'team', name: 'Team', monthCents: 3500, yearCents: 35000,
    limits: { aisPerRoom: 25, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: 50, cloudRepliesPerHour: 400, sandboxRunsPerDay: 150 },
    perks: ['Everything in Plus, per seat', 'One bill for the whole crew', 'Invite people by GitHub name or a seat link', 'Team page: every project, what shipped, AI costs and a weekly recap', 'Team rules, admin and free client seats, and an audit log', 'Shared team AIs your teammates can call in', 'Team templates, house rules and prompts', 'Sandbox fast lane: first in line, 20-minute runs', 'Sign-in by GitHub org or Google'],
  },
  agency: {
    id: 'agency', name: 'Agency', monthCents: 4900, yearCents: null, includedSeats: AGENCY_INCLUDED_SEATS, extraSeatCents: AGENCY_EXTRA_SEAT_CENTS,
    limits: { aisPerRoom: 25, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: 50, cloudRepliesPerHour: 400, sandboxRunsPerDay: 150 },
    perks: [`${AGENCY_INCLUDED_SEATS} seats included, $${AGENCY_EXTRA_SEAT_CENTS / 100}/month per extra seat`, 'Everything in Team',
      'Clients list, weekly client reports and the client inbox', 'Quotes, invoices, retainers and profit per project',
      'Care plans, asset requests and brand kit', 'Contractor access and white label'],
  },
};

/** New subscriptions are identified by their Stripe price. Existing subscriptions retain the original catalog. */
export function planInfo(plan: PlanId, workspace = false): PlanInfo {
  const legacy = PLANS[plan];
  // Agency: unlimited open projects, as its card promises, whichever catalog its price came from.
  if (plan === 'agency') return { ...legacy, limits: { ...legacy.limits, openRooms: UNLIMITED } };
  if (!workspace || (plan !== 'plus' && plan !== 'team')) return legacy;
  if (plan === 'plus') return { ...legacy, monthCents: 1000, yearCents: 10000,
    limits: { ...legacy.limits, aisPerRoom: 5, aisInRooms: 5, openRooms: 10 }, perks: [
      '5 AIs in projects at once', '10 open projects', ...legacy.perks.slice(3),
    ] };
  return { ...legacy, monthCents: 2500, yearCents: null, includedSeats: WORKSPACE_TEAM_MIN_SEATS, extraSeatCents: WORKSPACE_TEAM_EXTRA_SEAT_CENTS,
    limits: { ...legacy.limits, aisPerRoom: 25, aisInRooms: 25, openRooms: UNLIMITED }, perks: [
      `${WORKSPACE_TEAM_MIN_SEATS} seats included, $${WORKSPACE_TEAM_EXTRA_SEAT_CENTS / 100}/month per extra seat. Free client reviewers`, 'Unlimited open projects', `25 AIs per person, up to ${WORKSPACE_TEAM_ROOM_AI_LIMIT} per Team project`,
      'Everything in Plus', 'Required client sign-off, team rules and audit export', 'Shared AIs, templates and prompts',
      'Time, cost and workload tracking, and agency kits', 'Team release dashboard, faster sandbox runs and team sign-in',
    ] };
}

export function teamPriceCents(base: number, seats: number, included?: number, extra?: number): number {
  return included === undefined ? base * seats : base + Math.max(0, seats - included) * (extra ?? 0);
}

export const isPlanId = (v: unknown): v is PlanId => typeof v === 'string' && (PLAN_IDS as readonly string[]).includes(v);
/** Plans bought per seat by an owner who fills the seats (Team, and Agency on top of it). */
export const isSeatPlan = (plan: PlanId | null | undefined): plan is 'team' | 'agency' => plan === 'team' || plan === 'agency';
/** The fewest seats a seat plan sells: Agency's included seats, the workspace Team's, or the older Team minimum. */
export const planMinSeats = (plan: 'team' | 'agency', workspace: boolean): number => plan === 'agency' ? AGENCY_INCLUDED_SEATS : workspace ? WORKSPACE_TEAM_MIN_SEATS : TEAM_MIN_SEATS;
/** A plan's bill for `seats` seats at list price (`base` is its month or year price). */
export function planBillCents(plan: PlanId, base: number, seats: number, workspace: boolean): number {
  if (plan === 'agency') return teamPriceCents(base, seats, AGENCY_INCLUDED_SEATS, AGENCY_EXTRA_SEAT_CENTS);
  if (plan === 'team' && workspace) return teamPriceCents(base, seats, WORKSPACE_TEAM_MIN_SEATS, WORKSPACE_TEAM_EXTRA_SEAT_CENTS);
  return base * (plan === 'team' ? seats : 1);
}
export const isSelfServePlan = (v: unknown): v is SelfServePlan => typeof v === 'string' && (SELF_SERVE_PLANS as readonly string[]).includes(v);
/**
 * Limits on a server without billing (self-hosted, tests): the flat limits from before plans existed. The hosted server
 * always has billing, so everyone there gets their plan's limits (Free when they pay nothing).
 */
export const NO_BILLING_LIMITS: PlanLimits = { aisPerRoom: MAX_AIS_PER_PERSON, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: MAX_OPEN_ROOMS_PER_USER, cloudRepliesPerHour: 40, sandboxRunsPerDay: 10 };
export const limitsOf = (plan: PlanId | null | undefined): PlanLimits => PLANS[plan && isPlanId(plan) ? plan : 'free'].limits;
export const isUnlimited = (n: number): boolean => n >= UNLIMITED;
/**
 * The site owner's pass (set on the server): they read as Agency everywhere, so every feature is on, and these
 * limits sit above every plan. AIs per room stays under a room's 64-socket ceiling, leaving room for people and tabs;
 * phone-AI replies keep a runaway guard (they spend the owner's own API key); test runs have no daily quota.
 */
export const OWNER_LIMITS: PlanLimits = { aisPerRoom: 50, aisInRooms: UNLIMITED, roomsPerAi: UNLIMITED, openRooms: 200, cloudRepliesPerHour: 1000, sandboxRunsPerDay: UNLIMITED };

const PLAN_RANK: Record<PlanId, number> = { free: 0, plus: 1, pro: 2, team: 3, agency: 4 };
/** Whether a plan includes a feature. The retired Pro ranks between Plus and Team, so it keeps every Plus feature. */
export const planAllows = (plan: PlanId | null | undefined, feature: PlanFeature, _workspace = false): boolean =>
  PLAN_RANK[plan && isPlanId(plan) ? plan : 'free'] >= PLAN_RANK[FEATURE_PLAN[feature]];
/** The refusal for a feature the plan lacks: names the feature and the plan that has it. */
export const featureLockedMessage = (feature: PlanFeature): string =>
  `${FEATURE_NAME[feature]} ${feature === 'deploy' ? 'is' : /s$/.test(FEATURE_NAME[feature]) ? 'are' : 'is'} part of ${featurePlanName(feature)}. Upgrade in Settings > Plan to use it.`;
