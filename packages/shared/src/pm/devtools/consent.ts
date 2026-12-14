/** Developer tools: consent banner manager (Agency). Types, limits and its commands; the runtime helpers are in consent-kit.ts (spread into PM_COMMANDS by devtools/index.ts). */
import { z } from 'zod';
import { id, name, note, reqId } from './common.js';
export const DT_MAX_CONSENT_SITES = 25;
/** Choices kept per project. Past it the oldest go first; the page warns from DT_CONSENT_RECORDS_WARN. */
export const DT_MAX_CONSENT_RECORDS = 200_000;
export const DT_CONSENT_RECORDS_WARN = 0.8;
/** Published revisions per site (they are never deleted while the site exists: records point at them). */
export const DT_MAX_CONSENT_REVISIONS = 200;
/** How long records are kept: 36 months unless the site says otherwise (6 to 60). */
export const DT_CONSENT_RETENTION_DEFAULT = 36;
export const DT_CONSENT_RETENTION_MIN = 6;
export const DT_CONSENT_RETENTION_MAX = 60;
/** A stored choice older than this is asked again (12 months). */
export const DT_CONSENT_REASK_MS = 365 * 86_400_000;
/** Rows per export page (the browser joins pages into one CSV). */
export const DT_CONSENT_EXPORT_PAGE = 10_000;
// ---------- Consent banner manager (Agency) ----------
export const DT_CONSENT_CATEGORIES = ['necessary', 'preferences', 'analytics', 'marketing'] as const;
export type DtConsentCategory = (typeof DT_CONSENT_CATEGORIES)[number];
export const DT_CONSENT_ACTIONS = ['accept_all', 'reject_all', 'custom', 'withdraw'] as const;
export type DtConsentAction = (typeof DT_CONSENT_ACTIONS)[number];
export type DtConsentSource = 'banner' | 'gpc';
/**
 * A banner's words, categories and look. There is deliberately no "checked by default" field and no separate style for
 * the reject button: every optional category starts off, and Reject all always sits on the first layer looking exactly
 * like Accept all (consent-embed.ts draws them with one style), whatever the layout.
 */
export interface DtConsentBanner {
  title: string; text: string; policyUrl: string | null; policyLabel: string;
  /** What each category is for: changing ids or descriptions (the purposes) asks every visitor again on publish. */
  categories: { id: DtConsentCategory; label: string; description: string }[];
  acceptLabel: string; rejectLabel: string; customizeLabel: string; saveLabel: string;
  /** The floating button and link that reopen the choices (withdrawal as easy as consent). */
  privacyLabel: string;
  /** Shown when the browser sends Global Privacy Control. */
  gpcLabel: string;
  position: 'bottom' | 'center'; background: string; color: string; accent: string; language: string;
}
export interface DtConsentRevision { revision: number; hash: string; askAgain: boolean; note: string; byId: string; at: number; banner?: DtConsentBanner }
export interface DtConsentSite {
  id: number; name: string; domains: string[]; key: string; draft: DtConsentBanner; live: number | null; retentionMonths: number; createdAt: number;
  /** The draft differs from the live revision (or nothing is published yet). */
  draftChanged: boolean;
  /** Publishing the draft now would ask visitors again (categories or purposes changed). */
  askAgainNeeded: boolean;
  /** Choices recorded in the last 30 days. */
  last30: { total: number; acceptAll: number; rejectAll: number; custom: number; withdraw: number };
}
export interface DtConsentRecord {
  id: number; siteId: number; visitor: string; revision: number; revisionHash: string; action: DtConsentAction; choices: DtConsentCategory[];
  source: DtConsentSource; language: string;
  /** The page's origin as reported by the visitor's browser. */
  origin: string; at: number;
}
export interface DtConsentView {
  sites: DtConsentSite[]; revisions: Record<number, DtConsentRevision[]>; recent: Record<number, DtConsentRecord[]>;
  canEdit: boolean; isHost: boolean;
  /** Records kept in the project and the cap. */
  records: { total: number; max: number };
}

/** A host name a consent site lists (example.com, shop.example.co.uk); `*.example.com` covers its subdomains. */
export const dtDomainOk = (d: string): boolean => /^(\*\.)?(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) || d === 'localhost';
/** What the visitor script posts (text/plain JSON through sendBeacon). */
export interface DtConsentPost { visitor: string; revision: number; action: DtConsentAction; choices: DtConsentCategory[]; source: DtConsentSource; language: string }

export const DT_CONSENT_BANNER_SCHEMA = /* @__PURE__ */ (() => {
  const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a color like #2f5bea');
  const label = z.string().trim().min(1).max(40);
  return z.object({
    title: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(1_200),
    policyUrl: z.string().trim().max(500).regex(/^https:\/\/[^\s"'<>]+$/, 'an https:// link').nullable(), policyLabel: label,
    categories: z.array(z.object({ id: z.enum(DT_CONSENT_CATEGORIES), label, description: z.string().trim().max(240) }).strict()).min(1).max(4),
    acceptLabel: label, rejectLabel: label, customizeLabel: label, saveLabel: label, privacyLabel: label, gpcLabel: z.string().trim().min(1).max(80),
    position: z.enum(['bottom', 'center']), background: color, color, accent: color, language: z.string().trim().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/, 'a language code like en or en-US'),
  }).strict();
})();
export const DT_CONSENT_COMMANDS = /* @__PURE__ */ (() => {
  // Built inside so a bundle that leaves the commands out leaves these schemas out too.
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  return [
    // Consent banners (Agency).
    z.object({ type: z.literal('pm_consent_view'), reqId }),
    z.object({ type: z.literal('pm_consent_site_save'), reqId, id: id.optional(), name, domains: z.array(z.string().trim().max(253).refine(d => dtDomainOk(d.toLowerCase()), 'a domain like example.com').transform(d => d.toLowerCase())).min(1).max(10),
      draft: DT_CONSENT_BANNER_SCHEMA.optional(), retentionMonths: z.number().int().min(DT_CONSENT_RETENTION_MIN).max(DT_CONSENT_RETENTION_MAX).optional() }),
    z.object({ type: z.literal('pm_consent_site_delete'), reqId, id }),
    z.object({ type: z.literal('pm_consent_publish'), reqId, siteId: id, askAgain: z.boolean().optional(), note: note.optional() }),
    z.object({ type: z.literal('pm_consent_revision'), reqId, siteId: id, revision: id }),
    /** One page of records as CSV (revision rows first, with their text) for one site or, without siteId, every site; `after` is the previous page's `next`. */
    z.object({ type: z.literal('pm_consent_export'), reqId, siteId: id.optional(), from: day.optional(), to: day.optional(), after: z.number().int().min(0).optional() }),
  ] as const;
})();
