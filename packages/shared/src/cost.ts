/**
 * Savings meter (a cost meter for AIs on an API key): what an AI's work would cost at public API rates, next to a rough
 * guess of what a contractor would bill for the same change. Both numbers are estimates and the room labels them so.
 *
 * How an AI is billed decides what the room shows. On a subscription (Claude Pro or Max), the API-rate number is not a
 * bill, so the room shows what the work saved: the contractor's guess minus the AI's API-rate estimate. On an API key,
 * every token is a real charge, so the room shows that AI's cost. Claude Code says which one it is when it starts.
 *
 * - AI side: Claude Code reports the tokens each reply used; the listener prices them with the table below (public
 *   per-million-token API rates). People on a subscription pay a flat fee, so for them this is "what it would have cost
 *   on the API", not a bill.
 * - Contractor side: the PR's changed lines at CONTRACTOR_LINES_PER_HOUR, never less than one hour, at CONTRACTOR_RATE.
 */

/** Input and output dollars per million tokens, matched on the model id's start (first match wins). */
const PRICES: [prefix: string, input: number, output: number][] = [
  ['claude-fable-5-2', 8, 40], ['claude-mythos-5-2', 8, 40],
  ['claude-fable-5', 10, 50], ['claude-mythos-5', 10, 50],
  ['claude-opus-5-5', 4, 20], ['claude-opus-5', 5, 25],
  ['claude-opus-4-5', 5, 25], ['claude-opus-4-6', 5, 25], ['claude-opus-4-7', 5, 25], ['claude-opus-4-8', 5, 25],
  ['claude-opus-4', 15, 75],
  ['claude-sonnet-5', 2, 10], ['claude-sonnet-4', 3, 15], ['claude-sonnet', 3, 15],
  ['claude-haiku-5', 0.1, 0.5], ['claude-haiku-4', 1, 5], ['claude-haiku-3-5', 0.8, 4], ['claude-haiku', 1, 5],
];
/** Unknown models are priced like the current default Claude model. */
const DEFAULT_PRICE: [number, number] = [4, 20];
/** Cache writes cost 1.25x input; cache reads 0.1x input (Anthropic's published multipliers). */
const CACHE_WRITE = 1.25, CACHE_READ = 0.1;

export const CONTRACTOR_RATE = 100;
export const CONTRACTOR_LINES_PER_HOUR = 40;

/** 'api': the AI pays per token (an API key, Bedrock or Vertex). 'plan': a subscription covers it. */
export type Billing = 'api' | 'plan';

/**
 * How a Claude Code AI is billed, from the `apiKeySource` its stream-json `init` event reports: "none" means it signed
 * in with a subscription; anything else is an API key. Bedrock and Vertex bill per token too.
 */
export function billingFromInit(apiKeySource: unknown, env: Record<string, string | undefined> = {}): Billing | undefined {
  if (env.CLAUDE_CODE_USE_BEDROCK === '1' || env.CLAUDE_CODE_USE_VERTEX === '1') return 'api';
  if (typeof apiKeySource !== 'string' || !apiKeySource) return undefined;
  return apiKeySource === 'none' ? 'plan' : 'api';
}

export interface TokenUsage { model?: string; input: number; output: number; cacheRead?: number; cacheWrite?: number }
/** What one reply (or a running total) spent: estimated dollars and total tokens. */
export interface Spend { usd: number; tokens: number }

export function modelPrice(model: string | undefined): [input: number, output: number] {
  const id = (model ?? '').toLowerCase();
  const hit = PRICES.find(([prefix]) => id.startsWith(prefix));
  return hit ? [hit[1], hit[2]] : DEFAULT_PRICE;
}

export function usageCost(u: TokenUsage): Spend {
  const [inRate, outRate] = modelPrice(u.model);
  const n = (v: number | undefined) => Number.isFinite(v) && (v as number) > 0 ? v as number : 0;
  const input = n(u.input), output = n(u.output), read = n(u.cacheRead), write = n(u.cacheWrite);
  return {
    usd: ((input + write * CACHE_WRITE + read * CACHE_READ) * inRate + output * outRate) / 1_000_000,
    tokens: input + output + read + write,
  };
}

export function addSpend(a: Spend, b: Spend): Spend { return { usd: a.usd + b.usd, tokens: a.tokens + b.tokens }; }

/** A contractor's rough bill for a change of `lines` added plus deleted lines: hours rounded up to the half hour. */
export function contractorEstimate(lines: number, rate = CONTRACTOR_RATE): { hours: number; usd: number } {
  const hours = Math.max(1, Math.ceil((Math.max(0, lines) / CONTRACTOR_LINES_PER_HOUR) * 2) / 2);
  return { hours, usd: hours * rate };
}

/**
 * What the room saved: for each task with both an opened PR (so it has a size) and reported AI usage, the contractor's
 * rough bill minus the AI's estimated spend. Tasks done by an AI on an API key are left out (their spend is shown as a
 * cost instead), and so are tasks missing either side, so the room never shows a saving it can't back up. `saved` can
 * be negative when the AI cost more.
 */
export function roomSavings(report: Pick<CostReport, 'byTask'> | null | undefined): { prs: number; ai: number; contractor: number; saved: number } {
  const sized = Object.values(report?.byTask ?? {}).filter(t => t.lines !== undefined && t.tokens > 0 && t.billing !== 'api');
  const ai = sized.reduce((sum, t) => sum + t.usd, 0);
  const contractor = sized.reduce((sum, t) => sum + contractorEstimate(t.lines!).usd, 0);
  return { prs: sized.length, ai, contractor, saved: contractor - ai };
}

/** "$0.42", "<$0.01", "$1,250". */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0';
  if (usd < 0.01) return '<$0.01';
  if (usd < 100) return `$${usd.toFixed(2)}`;
  return `$${Math.round(usd).toLocaleString('en-US')}`;
}

/** "12k tokens", "1.4M tokens". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tokens`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k tokens`;
  return `${Math.max(0, Math.round(n))} tokens`;
}

/** The room's running totals. Kept by the room server; everyone in the room can read it. */
export interface CostReport {
  /** By AI member id. `replies` counts the replies that carried usage. `billing`: as the AI last reported it. */
  byAi: Record<string, Spend & { replies: number; billing?: Billing }>;
  /**
   * By task id: the work its claiming AI did while it held the task, plus the PR's size once there is one. `billing` is
   * 'api' once any of that work was paid per token.
   */
  byTask: Record<string, Spend & { lines?: number; billing?: Billing }>;
  /** When the meter started counting in this room. */
  since: number;
}

/** A spend an AI may report with one message: generous caps, since a long build can use millions of tokens. */
export const MAX_REPORTED_USD = 500;
export const MAX_REPORTED_TOKENS = 200_000_000;

/** A listener's cumulative usage since its bridge connected, independent of reply delivery. */
export type SpendSample = Spend & { source: string; billing?: Billing };

export const MAX_HOSTED_MONTHLY_REQUESTS = 1_000_000;

/** Requests counted by Bring Your AI's hosted workers during the current UTC month. */
export interface HostedRequestBudget {
  limit: number | null;
  used: number;
  resetsAt: number;
}
