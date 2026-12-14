import type { PmChangeRequest, PmHealth, PmPageFeedback, PmProjectStatus, PmTriageStatus } from './types.js';

/**
 * S3 Client loop: what the portal and its pages send back. The portal is a client-safe projection of the room: never
 * costs, time, rates, AI spend or profit (pm_portal_view builds it field by field, so nothing leaks by accident).
 */

/** Portal settings (settings `pm:portal`). The share link's token is kept only as a hash. */
export interface PmPortalSettings {
  welcome: string; showPreviews: boolean; showProgress: boolean; shareOn: boolean;
  /** Email the client a short daily note when something waits on them (approvals, files, sign-offs). Off until the host turns it on. */
  emailDigest?: boolean;
  /** Why the daily note can't go out yet (no email on this server, or the client has no email address); null when it can. */
  digestBlocked?: string | null;
}
export const DEFAULT_PORTAL_SETTINGS: PmPortalSettings = Object.freeze({ welcome: '', showPreviews: true, showProgress: true, shareOn: false, emailDigest: false });

export interface PmPortalTask { id: number; title: string; status: 'open' | 'claimed' | 'in_review' | 'done' }
export interface PmPortalPreview { taskId: number; title: string; url: string; provider: string; kind: 'preview' | 'live' }
export interface PmPortalProject { id: number; name: string; status: PmProjectStatus; done: number; total: number; endDay: string | null; health: PmHealth | null }
/** A "Request changes" the viewer sent from the portal, and where it stands in Triage. */
export interface PmPortalRequest { id: number; taskId: number | null; title: string; status: PmTriageStatus; createdAt: number }
export interface PmPortalAsset { id: number; title: string; detail: string; dueDay: string | null; status: 'waiting' | 'received' | 'skipped' }
export interface PmPortalUpdate { id: number; body: string; at: number; preview?: string; signOff?: boolean; weeklyReport?: boolean }

export interface PmPortalView {
  welcome: string;
  showPreviews: boolean;
  showProgress: boolean;
  /** Whole percent of tasks done (0 with no tasks). */
  percentDone: number;
  done: number;
  total: number;
  /** Tasks waiting on a yes (in review): the client approves with the room's approve_merge. */
  needsOk: PmPortalTask[];
  previews: PmPortalPreview[];
  projects: PmPortalProject[];
  requests: PmPortalRequest[];
  /** "We need from you". */
  assets: PmPortalAsset[];
  /** Private updates addressed to this seat, or sent by the project's host. */
  updates?: PmPortalUpdate[];
  /** Change requests sent to the client to sign. */
  toSign: number;
  /** Invoices sent to the client and not paid yet (the overview points to Billing). Missing from older hosts. */
  invoicesDue?: number;
  /** Counts that decide which client tabs show (NAVMAP: Requests, Feedback only once they have content). */
  counts: { changeRequests: number; feedback: number };
}

/** pm_portal_share's answer: the link's token only right after it is made (the server keeps a hash). The page is /p/<room>/<token>. */
/** origin: the team's own portal domain (white label) when set, else null and the app's own origin is used. */
export interface PmPortalShare { on: boolean; token: string | null; origin?: string | null }

/** A pin with where its Triage item stands. */
export type PmFeedbackRow = PmPageFeedback & { status: PmTriageStatus | null; authorName: string | null };
/** A change request as the list shows it: names for the ids. */
export type PmChangeRequestRow = PmChangeRequest & { requestedByName: string | null; sizedByName: string | null; signedByName: string | null };

export interface PmContractorRow { memberId: string; name: string; projectId: number | null; projectName: string | null }
export interface PmContractorList { people: PmContractorRow[]; projects: { id: number; name: string }[] }
