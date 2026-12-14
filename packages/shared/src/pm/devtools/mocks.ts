/** Developer tools: API mock server (Team). Types, limits and its commands; the runtime helpers are in mocks-kit.ts (spread into PM_COMMANDS by devtools/index.ts). */
import { z } from 'zod';
import { id, note, reqId } from './common.js';

// ---------- API mock server (Team) ----------
export const DT_MAX_MOCK_ENDPOINTS = 100;
export const DT_MAX_MOCK_SCENARIOS = 10;
export const DT_MAX_MOCK_HEADERS = 20;
export const DT_MOCK_BODY_CHARS = 64 * 1024;
export const DT_MOCK_MAX_DELAY_MS = 5_000;
/** Published versions kept; publishing past it drops the oldest. */
export const DT_MAX_MOCK_VERSIONS = 20;
/** The draft's size (every endpoint and scenario, as stored). */
export const DT_MOCK_DRAFT_BYTES = 2 * 1024 * 1024;
/** The draft plus every published version. */
export const DT_MOCK_PROJECT_BYTES = 20 * 1024 * 1024;
/** Recent requests kept per project (in memory, shown on the page). */
export const DT_MOCK_HITS = 50;
/** Request bodies are read up to this, then thrown away (mocks never match on bodies). */
export const DT_MOCK_REQUEST_BYTES = 16 * 1024;
export const DT_MOCK_ROOM_PER_MIN = 300;
export const DT_MOCK_IP_PER_MIN = 120;
/** Delayed answers waiting at once per project; past it, answers go out without their delay. */
export const DT_MOCK_MAX_DELAYED = 4;

export const DT_MOCK_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type DtMockMethod = (typeof DT_MOCK_METHODS)[number];
/** Response types a mock may send from our origin: data only, never HTML, SVG or script. */
export const DT_MOCK_CONTENT_TYPES = ['application/json', 'text/plain', 'application/xml', 'text/xml', 'text/csv'] as const;
export const dtMockContentTypeOk = (ct: string): boolean =>
  (DT_MOCK_CONTENT_TYPES as readonly string[]).includes(ct) || /^application\/[a-z0-9][a-z0-9.-]{0,80}\+json$/.test(ct);
/**
 * Response headers a scenario may not set: cookies, security and CORS policy, redirects, framing of the body, and
 * anything that would change how a browser treats our origin (auth prompts, clearing site data, alternative services).
 */
export const DT_MOCK_BLOCKED_HEADERS = ['set-cookie', 'set-cookie2', 'strict-transport-security', 'location', 'refresh', 'link', 'content-length',
  'transfer-encoding', 'content-type', 'content-encoding', 'content-disposition', 'x-content-type-options', 'cache-control', 'www-authenticate',
  'clear-site-data', 'alt-svc', 'service-worker-allowed', 'nel', 'report-to', 'reporting-endpoints', 'connection', 'keep-alive', 'upgrade',
  'trailer', 'x-frame-options', 'x-mock-scenario'] as const;
const BLOCKED_PREFIXES = ['content-security-policy', 'access-control-', 'proxy-', 'sec-'];
export const dtMockHeaderBlocked = (name: string): boolean => {
  const n = name.trim().toLowerCase();
  return (DT_MOCK_BLOCKED_HEADERS as readonly string[]).includes(n) || BLOCKED_PREFIXES.some(p => n.startsWith(p));
};
export const DT_MOCK_HEADER_NAME = /^[A-Za-z0-9-]{1,60}$/;
/** Printable ASCII and tabs only: no line breaks, so a value cannot start another header. */
export const DT_MOCK_HEADER_VALUE = /^[\t\x20-\x7e]{0,500}$/;

export interface DtMockScenario { name: string; status: number; body: string; contentType: string; delayMs: number; headers?: Record<string, string> }
export interface DtMockEndpoint { id: number; method: DtMockMethod; path: string; description: string; scenarios: DtMockScenario[]; active: string; fixtureId: number | null; updatedAt: number }
export interface DtMockVersion { version: number; note: string; byId: string; at: number; endpoints: number; bytes: number }
export interface DtMockHit { method: string; path: string; status: number; scenario: string | null; version: number | null; ms: number; at: number }
/** A webhook fixture offered as a starting point (read from the webhook inbox). */
export interface DtMockFixture { id: number; name: string; version: number; method: string; contentType: string | null }
export interface DtMocksView {
  endpoints: DtMockEndpoint[]; versions: DtMockVersion[]; hits: DtMockHit[]; fixtures: DtMockFixture[];
  /** The link's last characters, or null when no link was made yet. */
  hint: string | null; madeAt: number | null;
  /** The project's id for the serving address, when the server knows it. */
  room: string | null;
  /** Draft size and the whole project's (draft and versions), in bytes. */
  draftBytes: number; projectBytes: number;
  canEdit: boolean; canLink: boolean;
}
/** pm_mock_link: the token only when just made (shown this once). */
export interface DtMockLink { token: string | null; hint: string | null; madeAt: number | null }
export interface DtMockExport { filename: string; mime: string; text: string }

/** A path like /users/:id/orders: segments of letters, numbers, - _ . ~ and :params. Paths under /_ are reserved. */
export const dtMockPathOk = (p: string): boolean => p.length <= 300 && !p.startsWith('/_')
  && /^\/(?:[A-Za-z0-9._~-]+|:[A-Za-z][A-Za-z0-9_]*)?(?:\/(?:[A-Za-z0-9._~-]+|:[A-Za-z][A-Za-z0-9_]*))*\/?$/.test(p)
  && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(p) && !p.includes('//')
  && (() => { const names = [...p.matchAll(/:([A-Za-z][A-Za-z0-9_]*)/g)].map(m => m[1]); return new Set(names).size === names.length; })();
export type DtMockRoute<E> = { kind: 'bad' } | { kind: 'match'; endpoint: E; params: Record<string, string> }
  | { kind: 'method'; allow: string[] } | { kind: 'none'; nearest: string | null };

export const DT_MOCK_COMMANDS = /* @__PURE__ */ (() => {
  // Built inside so a bundle that leaves the commands out leaves these schemas out too.
  const scenario = z.object({
    name: z.string().trim().min(1).max(40),
    status: z.number().int().min(200).max(599),
    body: z.string().max(DT_MOCK_BODY_CHARS),
    contentType: z.string().trim().toLowerCase().refine(dtMockContentTypeOk, 'JSON, plain text, XML or CSV'),
    delayMs: z.number().int().min(0).max(DT_MOCK_MAX_DELAY_MS),
    headers: z.record(z.string().regex(DT_MOCK_HEADER_NAME).refine(h => !dtMockHeaderBlocked(h), 'that header cannot be set on a mock'),
      z.string().regex(DT_MOCK_HEADER_VALUE, 'plain text on one line, up to 500 characters'))
      .refine(h => Object.keys(h).length <= DT_MAX_MOCK_HEADERS, `at most ${DT_MAX_MOCK_HEADERS} headers`).optional(),
  }).strict();
  const mockPath = z.string().trim().refine(dtMockPathOk, 'a path like /users/:id (not starting with /_)');
  return [
    // API mock server (Team).
    z.object({ type: z.literal('pm_mock_view'), reqId }),
    z.object({ type: z.literal('pm_mock_hits'), reqId }),
    z.object({ type: z.literal('pm_mock_save'), reqId, id: id.optional(), method: z.enum(DT_MOCK_METHODS), path: mockPath,
      description: z.string().trim().max(300).optional(), scenarios: z.array(scenario).min(1).max(DT_MAX_MOCK_SCENARIOS), active: z.string().trim().min(1).max(40) })
      .superRefine((v, c) => {
        const names = v.scenarios.map(s => s.name.toLowerCase());
        if (new Set(names).size !== names.length) c.addIssue({ code: 'custom', message: 'Give each scenario its own name.', path: ['scenarios'] });
        if (!v.scenarios.some(s => s.name === v.active)) c.addIssue({ code: 'custom', message: 'The default scenario must be one of the scenarios.', path: ['active'] });
      }),
    z.object({ type: z.literal('pm_mock_delete'), reqId, id }),
    z.object({ type: z.literal('pm_mock_from_fixture'), reqId, fixtureId: id, method: z.enum(DT_MOCK_METHODS).optional(), path: mockPath }),
    z.object({ type: z.literal('pm_mock_publish'), reqId, note: note.optional() }),
    z.object({ type: z.literal('pm_mock_link'), reqId, rotate: z.boolean().optional() }),
    z.object({ type: z.literal('pm_mock_export'), reqId, format: z.enum(['json', 'openapi']), version: z.number().int().min(1).optional() }),
  ] as const;
})();
