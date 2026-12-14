/**
 * Project tools ("PM"): tracking, agency tools and DevOps, built our way: AIs do the busywork and people approve.
 * Every PM table lives beside the room's own (host/src/store/pm-schema.ts); every PM command is `pm_*`
 * (pm/protocol.ts); one event, `pm_updated`, tells viewers which area to refetch.
 */

/** What a `pm_updated` event names, so a viewer refetches only that page. */
export const PM_AREAS = [
  'triage', 'tasks', 'sprints', 'projects', 'charts',
  'portal', 'change_requests', 'feedback', 'assets', 'contractors',
  'time', 'rates', 'retainer', 'quotes', 'invoices', 'costs',
  'reports', 'intake', 'forms', 'brand', 'care_plan', 'white_label', 'clients',
  'environments', 'pipeline', 'health', 'launch', 'vault', 'shots', 'analytics', 'wiki',
  // Developer tools (devtools.ts DEVTOOLS_AREAS).
  'images', 'l10n', 'webhooks', 'mocks', 'backups', 'consent',
  // Chat notes (chat-signals.ts): what the project chat said, routed into the tools above.
  'notes',
  // The autonomy dial (autonomy.ts).
  'autonomy',
] as const;
export type PmArea = (typeof PM_AREAS)[number];
export const isPmArea = (v: unknown): v is PmArea => typeof v === 'string' && (PM_AREAS as readonly string[]).includes(v);

/** The admin kill switches (flags.ts), one per part of the product. */
export type PmFlag = 'pm_tracking' | 'pm_agency' | 'pm_devops';

export const PM_PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export type PmPriority = (typeof PM_PRIORITIES)[number];
/** Backlog is a stage beside the task's status: a backlog task cannot be claimed until someone moves it to Ready. */
export const PM_STAGES = ['backlog', 'ready'] as const;
export type PmStage = (typeof PM_STAGES)[number];

/** The extra fields a task carries (task_meta, task_labels): `Task.pm` on every task_updated. */
export interface TaskPm {
  priority: PmPriority;
  stage: PmStage;
  /** The person who owns the outcome (the AI doing it is the task's claimer). */
  ownerId: string | null;
  /** YYYY-MM-DD in the room's time zone. */
  dueDay: string | null;
  kind: string | null;
  projectId: number | null;
  sprintId: number | null;
  /** The parent task, for a sub-task. */
  parentId: number | null;
  estimateMin: number | null;
  labels: string[];
}
export const DEFAULT_TASK_PM: TaskPm = Object.freeze({
  priority: 'none', stage: 'ready', ownerId: null, dueDay: null, kind: null, projectId: null, sprintId: null, parentId: null, estimateMin: null, labels: [],
}) as TaskPm;

export type PmStepState = 'done' | 'doing' | 'next';
/** One live step an AI took on a task, kept (task_steps) instead of fading with the typing line. */
export interface PmTaskStep { id: number; taskId: number; aiId: string; text: string; state: PmStepState; ts: number }

export const PM_TRIAGE_SOURCES = ['chat', 'ai', 'email', 'form', 'client', 'feedback', 'incident', 'portal'] as const;
export type PmTriageSource = (typeof PM_TRIAGE_SOURCES)[number];
export type PmTriageStatus = 'new' | 'accepted' | 'dismissed' | 'merged';
/** What a client sent through a form, email or the portal (masked), for the host alone. */
export interface PmTriageOriginal { triageId: number; sender: string | null; subject: string | null; body: string; receivedAt: number }
export interface PmTriageItem {
  id: number; source: PmTriageSource; sourceRef: string | null; title: string; body: string;
  reporterId: string | null; reporterLabel: string | null; priority: PmPriority | null; suggestedTakerId: string | null;
  leadNote: string | null; mergedInto: number | null; status: PmTriageStatus; taskId: number | null;
  createdAt: number; decidedBy: string | null; decidedAt: number | null;
  /** Pre-work: a plan an AI drafted while the item waited for Accept (prework.ts); it goes into the task on Accept. */
  plan?: { text: string; byId: string | null; at: number } | null;
  /** The AI the room asked to pre-work it (its brief shows that AI the item). */
  planAskedId?: string | null;
}

export type PmProjectStatus = 'proposed' | 'planned' | 'active' | 'done';
export interface PmProject {
  id: number; name: string; clientLabel: string | null; startDay: string | null; endDay: string | null; status: PmProjectStatus;
  budgetCents: number | null; rateCents: number | null; sort: number; createdAt: number;
}
export type PmHealth = 'on_track' | 'at_risk' | 'off_track';
export interface PmProjectUpdate { id: number; projectId: number; authorId: string; health: PmHealth; text: string; ts: number }

export type PmSprintStatus = 'proposed' | 'active' | 'closed' | 'declined';
export interface PmSprint {
  id: number; name: string; goal: string; startDay: string; endDay: string; status: PmSprintStatus;
  proposedBy: string; approvedBy: string | null; taskIds: number[]; plan: string | null; createdAt: number;
}
/** One day of the board, for burnup and cycle time (task_daily). */
export interface PmDaily { day: string; backlog: number; open: number; doing: number; review: number; done: number; added: number; closed: number }

export interface PmTimeEntry {
  id: number; taskId: number | null; memberId: string; kind: 'ai' | 'human'; minutes: number; source: 'auto' | 'manual';
  note: string | null; day: string; ts: number;
}

export type PmCrSize = 'S' | 'M' | 'L' | 'XL';
export type PmCrStatus = 'draft' | 'sized' | 'sent' | 'approved' | 'declined' | 'done';
export interface PmChangeRequest {
  id: number; projectId: number | null; title: string; body: string; size: PmCrSize | null; hoursEst: number | null; priceCents: number | null;
  status: PmCrStatus; requestedBy: string; sizedBy: string | null; signedBy: string | null; signedAt: number | null; taskId: number | null; createdAt: number;
}

export type PmQuoteStatus = 'draft' | 'sent' | 'accepted' | 'declined';
export interface PmQuoteLine { id?: number; text: string; qty: number; unitCents: number }
export interface PmQuote {
  id: number; projectId: number | null; title: string; status: PmQuoteStatus; totalCents: number; validUntil: string | null;
  acceptedBy: string | null; acceptedAt: number | null; createdAt: number; lines: PmQuoteLine[];
}

export interface PmRetainer { id: number; projectId: number | null; hoursPerMonth: number; rateCents: number; rollover: boolean; startDay: string; status: 'active' | 'paused' | 'ended' }

export type PmInvoiceStatus = 'draft' | 'sent' | 'paid' | 'void';
export interface PmInvoiceLine { id?: number; taskId: number | null; text: string; minutes: number | null; unitCents: number }
/** Who an invoice is from or to, as printed on it. */
export interface PmInvoiceParty { name: string | null; email: string | null; address: string | null; taxId: string | null }
/** The agency on the invoice: its business details, how to pay, and its white label. Fixed when the invoice is sent. */
export interface PmInvoiceIssuer extends PmInvoiceParty { payNote: string | null; logoUrl: string | null; color: string | null }
export interface PmInvoice {
  id: number; projectId: number | null; number: string; status: PmInvoiceStatus; currency: string; totalCents: number; dueDay: string | null;
  payUrl: string | null; paidAt: number | null; createdAt: number; lines: PmInvoiceLine[];
  /** Days from the invoice date to the due date (0 = due on receipt); null on invoices made before terms existed. */
  termsDays: number | null;
  /** The lines' sum before tax; totalCents is this plus taxCents. */
  subtotalCents: number; taxName: string | null; taxRate: number; taxCents: number;
  /** The client's PO or reference number, and a note printed under the lines. */
  reference: string | null; notes: string | null;
  billTo: PmInvoiceParty; issuer: PmInvoiceIssuer;
  sentAt: number | null;
  /** The invoice date in the room's own calendar: the day it was drafted, then the day it was sent. */
  issuedDay: string | null;
}

export interface PmAssetRequest {
  id: number; title: string; detail: string; dueDay: string | null; status: 'waiting' | 'received' | 'skipped'; fileId: string | null;
  remindEveryDays: number | null; lastRemindedAt: number | null; requestedBy: string; createdAt: number;
}

export type PmVaultScope = 'all' | 'preview' | 'staging' | 'live';
/** What anyone may see of a vault entry: never the value of a secret. */
export interface PmVaultEntry { name: string; kind: 'secret' | 'env'; scope: PmVaultScope; hint: string | null; value?: string; updatedBy: string; updatedAt: number }

export interface PmPageFeedback {
  id: number; url: string; path: string; xPct: number; yPct: number; viewportW: number; selector: string | null; note: string;
  kind: 'change' | 'comment'; authorId: string; triageId: number | null; taskId: number | null; ts: number;
}

export interface PmMonitor { id: number; envName: string | null; url: string; intervalMin: number; lastStatus: number | null; lastMs: number | null; lastChecked: number | null; downSince: number | null }
/**
 * Domain and SSL watch for one monitored address: when its certificate and its domain registration run out. Null dates
 * mean "not known" (the registry publishes no date, or the check could not reach it); `error` says why in plain words.
 */
export interface PmExpiry {
  certExpiresAt: number | null; certIssuer: string | null; certValid: boolean | null;
  domain: string | null; domainExpiresAt: number | null; registrar: string | null;
  checkedAt: number; error: string | null;
}

/** The screen sizes a screenshot set can take, with their CSS viewport and pixel density. */
export const PM_SHOT_DEVICES = [
  { id: 'phone', label: 'Phone', width: 390, height: 844, scale: 2 },
  { id: 'tablet', label: 'Tablet', width: 820, height: 1180, scale: 1 },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900, scale: 1 },
] as const;
export type PmShotDevice = (typeof PM_SHOT_DEVICES)[number]['id'];
/** One picture in a screenshot set; `fileId` is a project file (Library > Files), so the picture loads like any upload. */
export interface PmShot { device: PmShotDevice; width: number; height: number; fileId: string | null; error: string | null }
/** One run of Screenshots: a page, shot at each size it asked for. Sets are kept, so a page builds up a history. */
export interface PmShotSet { id: number; url: string; byId: string; at: number; shots: PmShot[]; messageId: number | null }

export interface PmIncident {
  id: number; monitorId: number | null; kind: 'down' | 'error' | 'slow'; fingerprint: string; title: string; detail: string; count: number;
  firstAt: number; lastAt: number; status: 'open' | 'fixing' | 'resolved'; triageId: number | null; taskId: number | null;
}

export type PmPromotionStatus = 'requested' | 'approved' | 'running' | 'done' | 'failed' | 'declined';
export interface PmEnvPromotion {
  id: number; envName: string; fromEnv: string | null; sha: string | null; taskId: number | null; kind: 'promote' | 'rollback';
  status: PmPromotionStatus; requestedBy: string; approvedBy: string | null; runUrl: string | null; at: number;
  /** Done and confirmed: GitHub shows a ready deployment of that exact commit. A green workflow alone is not proof. */
  verified: boolean;
  /** Why it failed when GitHub could not be asked about the run (the last lookup error, or no answer in time). */
  reason?: string | null;
}

export type PmReportStatus = 'drafting' | 'ready' | 'approved' | 'sent';
export interface PmClientReport { id: number; weekStart: string; draft: string; status: PmReportStatus; draftedBy: string | null; approvedBy: string | null; sentAt: number | null; sentVia: string | null }

export interface PmLaunchCheck { id: number; url: string; byId: string; results: { id: string; ok: boolean; label: string; detail?: string; group?: string; value?: number }[]; passed: number; failed: number; runAt: number }
export interface PmCarePlan { id: number; projectId: number | null; name: string; jobs: { title: string; body?: string }[]; dayOfMonth: number; nextRunDay: string | null; status: 'on' | 'off' }

/** The brand kit (settings `pm:brand`), also written to the AI folder as brand.md so every vendor sees it. */
export interface PmBrand { name?: string; voice?: string; colors?: string[]; fonts?: string[]; logoFileId?: string; notes?: string }

/** Chat notes (12-06): one thing the project chat said, kept with a link to its message and routed into a project tool. */
export type PmNoteStatus = 'open' | 'done' | 'dismissed';
/** How the note came to be: the rules read it, the Lead AI kept, fixed or added it. */
export type PmNoteReview = 'rules' | 'kept' | 'lead';
export interface PmChatNote {
  id: number; messageId: number | null; kind: string; route: string; title: string; sure: boolean;
  authorId: string | null; authorLabel: string | null; client: boolean; targetId: string | null;
  dueDay: string | null; amountCents: number | null; minutes: number | null; health: 'on_track' | 'at_risk' | 'off_track' | null; secretName: string | null;
  taskId: number | null; triageId: number | null; status: PmNoteStatus; applied: string | null; review: PmNoteReview; again: number;
  createdAt: number; resolvedAt: number | null; resolvedBy: string | null;
}
export interface PmNotesSettings {
  /** Read chat at all. */
  on: boolean;
  /** File plainly said asks, bugs, blockers and outages into Triage by itself (a person still accepts them). */
  auto: boolean;
  /** The project's Lead AI double-checks new notes, adds what the rules missed and keeps the Recap's summary line. */
  lead: boolean;
  /** Kinds turned off by the host. */
  off: string[];
}
export interface PmRecapLine { noteId: number; messageId: number | null; kind: string; title: string; who: string | null; at: number; route: string; dueDay: string | null }
export interface PmRecap {
  asOf: number;
  /** The Lead AI's summary line, when it wrote one (quoted as its words), and when. */
  summary: { text: string; at: number; by: string | null } | null;
  counts: Record<string, number>;
  /** Open items by group, newest first, a few each. */
  waitingOnYou: PmRecapLine[];
  blockers: PmRecapLine[];
  bugs: PmRecapLine[];
  asks: PmRecapLine[];
  decisions: PmRecapLine[];
  dates: PmRecapLine[];
  money: PmRecapLine[];
  /** One-tap suggestions not filed yet (scope, files owed, status, time, quotes). */
  suggested: PmRecapLine[];
  /** Secrets the viewer pasted (only theirs; the host sees all). */
  secrets: PmRecapLine[];
  /** Kinds the room stopped filing by itself because people dismissed most of them. */
  learned: string[];
  /** Spotted but not filed because of the hourly cap. */
  heldBack: number;
}

/**
 * How much a project's AIs do before anyone asks (session/pm/autonomy.ts). Sign-off never changes: merges, sends,
 * payments and invites still wait for a person at every level, and Triage items still wait for a person's Accept.
 * - ask: the room never wakes an AI by itself (no Lead sorting, no auto-filing from chat, no weekly nudges).
 * - draft: today's default. The Lead sorts Triage, chat notes file what was plainly said, weekly report and sprint drafts.
 * - run: also keeps idle AIs (that pick up tasks) working through the open board, like an overnight build all day.
 */
export const PM_AUTONOMY_LEVELS = ['ask', 'draft', 'run'] as const;
export type PmAutonomyLevel = typeof PM_AUTONOMY_LEVELS[number];
export interface PmAutonomyScore {
  days: number;
  /** Lead-sorted Triage items, items filed from chat, items an AI proposed, tasks merged. */
  sorted: number; filed: number; proposed: number; merged: number;
  /** Of what the AIs put in Triage and a person decided: how many were accepted. */
  decided: number; accepted: number;
}
export interface PmAutonomy { level: PmAutonomyLevel; runAllowed: boolean; canChange: boolean; score: PmAutonomyScore }
