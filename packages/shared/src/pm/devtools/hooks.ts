/** Developer tools: webhook test inbox (Plus). Types, limits and its commands; the runtime helpers are in hooks-kit.ts (spread into PM_COMMANDS by devtools/index.ts). */
import { z } from 'zod';
import { id, name, reqId } from './common.js';

// ---------- Webhook test inbox (Plus) ----------
/** Capture addresses per project. */
export const DT_MAX_HOOK_ENDPOINTS = 5;
/** Captures kept per project, per address, and for how long. */
export const DT_MAX_HOOK_EVENTS = 200;
export const DT_MAX_HOOK_EVENTS_PER_ENDPOINT = 80;
export const DT_HOOK_KEEP_MS = 7 * 86_400_000;
export const DT_HOOK_KEEP_DAYS = 7;
/** Body bytes kept per capture; past it the rest is read (up to DT_HOOK_READ_BYTES) and dropped, and the capture is flagged. */
export const DT_HOOK_BODY_BYTES = 64 * 1024;
export const DT_HOOK_READ_BYTES = 1024 * 1024;
/** Headers kept per capture: at most this many, and this many bytes in all. */
export const DT_HOOK_MAX_HEADERS = 50;
export const DT_HOOK_HEADER_BYTES = 16 * 1024;
/** Captures one address takes per minute (past it the sender gets 429). */
export const DT_HOOK_PER_MINUTE = 60;
/** The reply a capture address gives: a short body. */
export const DT_HOOK_REPLY_BODY_CHARS = 2_000;
export const DT_HOOK_REPLY_TYPES = ['text/plain', 'application/json'] as const;
export type DtHookReplyType = (typeof DT_HOOK_REPLY_TYPES)[number];
/** Fixtures (rows, all versions) per project, and versions kept per name. */
export const DT_MAX_FIXTURES = 100;
export const DT_HOOK_FIXTURE_VERSIONS = 3;
/** Replays: per hour per project, results kept, reply bytes kept. */
export const DT_HOOK_REPLAYS_PER_HOUR = 20;
export const DT_HOOK_KEEP_REPLAYS = 50;
export const DT_HOOK_REPLY_KEEP_BYTES = 4 * 1024;

export const DT_HOOK_SIGNINGS = ['stripe', 'github', 'shopify', 'hmac'] as const;
export type DtHookSigning = (typeof DT_HOOK_SIGNINGS)[number];
/** Where each signing scheme puts its signature (hmac: the header the person names, this by default). */
export const DT_HOOK_SIGNING_HEADER: Record<DtHookSigning, string> = {
  stripe: 'stripe-signature', github: 'x-hub-signature-256', shopify: 'x-shopify-hmac-sha256', hmac: 'x-signature',
};
export const DT_HOOK_SIGNING_LABEL: Record<DtHookSigning, string> = {
  stripe: 'Stripe', github: 'GitHub', shopify: 'Shopify', hmac: 'HMAC-SHA256 (hex)',
};
/** A capture's signature check: valid, invalid, or not checked (no secret set, or the server cannot open it). */
export type DtHookSig = 'valid' | 'invalid' | 'unchecked';

export interface DtHookEndpoint {
  id: number; name: string; hint: string; replyStatus: number; replyBody: string; replyType: DtHookReplyType;
  metaChallenge: boolean; slackChallenge: boolean; paused: boolean;
  signing: DtHookSigning | null; signingHeader: string | null; hasSecret: boolean;
  createdAt: number; events: number; lastAt: number | null;
}
/** A save's answer: `token` only when a new address was made (create or rotate), shown this once. */
export interface DtHookEndpointSaved { endpoint: DtHookEndpoint; token: string | null }
export interface DtHookEventSummary {
  id: number; endpointId: number; method: string; path: string; query: string; contentType: string | null;
  bytes: number; truncated: boolean; binary: boolean; sig: DtHookSig; sigNote: string | null; at: number;
  /** The first characters of a text body. */
  preview: string;
}
/** One capture in full. A binary or compressed body is base64 (`binary`). */
export interface DtHookEvent extends DtHookEventSummary { headers: Record<string, string>; body: string }
export interface DtHookFixtureSummary {
  id: number; name: string; version: number; method: string; contentType: string | null; bytes: number; redacted: string[];
  fromEventId: number | null; endpointId: number | null; byId: string; at: number;
}
export interface DtHookFixture extends DtHookFixtureSummary { headers: Record<string, string>; body: string }
export interface DtHookReplay {
  id: number; target: string; method: string; sourceKind: 'event' | 'fixture'; sourceId: number; signed: boolean;
  status: number | null; ms: number | null; reply: string; error: string | null; byId: string; at: number;
}
export interface DtHooksView {
  endpoints: DtHookEndpoint[]; events: DtHookEventSummary[]; fixtures: DtHookFixtureSummary[]; replays: DtHookReplay[];
  /** The capture or fixture asked for (eventId / fixtureId), in full. */
  event: DtHookEvent | null; fixture: DtHookFixture | null;
  /** The host changes addresses and replays; anyone on the team saves fixtures. */
  canEdit: boolean; canFixture: boolean;
  /** The capture addresses' start, e.g. https://bringyourai.tech/hooks/pm/wh/<room>/ ('' when the page should use its own origin). */
  base: string;
  /** Whether signing secrets can be kept (the vault key is set up on this server). */
  signingReady: boolean;
  replaysLeft: number;
}
/** One page of the free export: no tokens, no signing secrets. Ask again with `next` until it is null. */
export interface DtHooksExport {
  exportedAt: number;
  endpoints: Omit<DtHookEndpoint, 'hint'>[];
  events: DtHookEvent[]; fixtures: DtHookFixture[]; replays: DtHookReplay[];
  next: { part: 'events' | 'fixtures'; beforeId: number } | null;
}

export type DtDiffKind = 'added' | 'removed' | 'changed';
export interface DtDiffLine { path: string; kind: DtDiffKind; before?: string; after?: string }

export const DT_HOOK_COMMANDS = /* @__PURE__ */ (() => {
  // Built inside so a bundle that leaves the commands out leaves these schemas out too.
  const replyStatus = z.number().int().min(200).max(599).refine(n => n < 300 || n >= 400, 'Pick a 2xx, 4xx or 5xx status.');
  const signing = z.object({
    /** 'none' takes the secret away. */
    scheme: z.enum([...DT_HOOK_SIGNINGS, 'none']),
    /** Left out: keep the secret already set. */
    secret: z.string().min(1).max(500).optional(),
    /** hmac only: the header the signature comes in. */
    header: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{1,60}$/).optional(),
  });
  return [
    // Webhook test inbox (Plus).
    z.object({ type: z.literal('pm_hooks_view'), reqId, endpointId: id.optional(), method: z.string().trim().max(10).optional(), q: z.string().trim().max(200).optional(),
      eventId: id.optional(), fixtureId: id.optional() }),
    z.object({ type: z.literal('pm_hook_endpoint_save'), reqId, id: id.optional(), name, replyStatus: replyStatus.optional(),
      replyBody: z.string().max(DT_HOOK_REPLY_BODY_CHARS).optional(), replyType: z.enum(DT_HOOK_REPLY_TYPES).optional(),
      metaChallenge: z.boolean().optional(), slackChallenge: z.boolean().optional(), paused: z.boolean().optional(), rotate: z.boolean().optional(),
      signing: signing.optional() }),
    z.object({ type: z.literal('pm_hook_endpoint_delete'), reqId, id }),
    z.object({ type: z.literal('pm_hook_clear'), reqId, endpointId: id }),
    z.object({ type: z.literal('pm_hook_fixture_save'), reqId, eventId: id, name, redact: z.array(z.string().max(200)).max(50).optional() }),
    z.object({ type: z.literal('pm_hook_fixture_delete'), reqId, id }),
    /** The host only: sends a captured event or a fixture to a public https address (a staging site). */
    z.object({ type: z.literal('pm_hook_replay'), reqId, kind: z.enum(['event', 'fixture']), id, target: z.string().trim().min(1).max(2_000),
      method: z.enum(['POST', 'PUT', 'PATCH']).optional() }),
    /** Free (no plan check): one page; ask again with the answer's `next`. */
    z.object({ type: z.literal('pm_hook_export'), reqId, part: z.enum(['events', 'fixtures']).optional(), beforeId: id.optional() }),
  ] as const;
})();
