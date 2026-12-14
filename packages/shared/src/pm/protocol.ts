import { z } from 'zod';
import {
  PM_BODY_CHARS, PM_CHART_MAX_DAYS, PM_LABEL_CHARS, PM_MAX_CARE_PLAN_JOBS, PM_MAX_CENTS, PM_MAX_ENTRY_MINUTES, PM_MAX_INVOICE_LINES, PM_MAX_LABELS,
  PM_MAX_QUOTE_LINES, PM_MAX_SPRINT_TASKS, PM_MAX_TRIAGE_SORT, PM_NOTE_CHARS, PM_PLAN_CHARS, PM_REPORT_CHARS, PM_TITLE_CHARS, PM_URL_CHARS, PM_VAULT_VALUE_CHARS,
} from '../limits.js';
import { PM_AUTONOMY_LEVELS, PM_PRIORITIES, PM_STAGES, PM_TRIAGE_SOURCES, type PmArea, type PmFlag } from './types.js';
import { PM_MAX_TAX_RATE } from './invoicing.js';
import { DEVTOOLS_COMMANDS, DEVTOOLS_COMMAND_FLAGS } from './devtools/index.js';
import { PM_IMPORT_BATCH, PM_IMPORT_BODY_CHARS, PM_IMPORT_FORMATS, PM_IMPORT_REF_CHARS } from './import.js';

/**
 * Every project-tools command, in one place so slices never edit the room's protocol.ts: it spreads PM_COMMANDS into
 * ClientCommandSchema with one line. A slice may add optional fields to its own commands here; a new command or table
 * is a small follow-up to the foundation. The room server routes any `pm_*` command through session/pm/router.ts.
 */

const reqId = z.string();
const id = z.number().int().positive();
const memberId = z.string().min(1).max(100);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a day like 2026-12-05');
const month = z.string().regex(/^\d{4}-\d{2}$/, 'a month like 2026-12');
const cents = z.number().int().min(0).max(PM_MAX_CENTS);
const title = z.string().trim().min(1).max(PM_TITLE_CHARS);
const body = z.string().max(PM_BODY_CHARS);
const note = z.string().trim().max(PM_NOTE_CHARS);
const str = (max: number) => z.string().trim().max(max).nullable();
const url = z.string().trim().min(1).max(PM_URL_CHARS);
const priority = z.enum(PM_PRIORITIES);
const label = z.string().trim().min(1).max(PM_LABEL_CHARS);
const quoteLine = z.object({ text: z.string().trim().min(1).max(300), qty: z.number().positive().max(100_000), unitCents: cents }).strict();
const envName = z.string().trim().min(1).max(40);

export const PM_COMMANDS = /* @__PURE__ */ (() => [
  // S1 Tracking: richer tasks (task_meta, task_labels, task_steps) and Triage.
  z.object({ type: z.literal('pm_task_meta_set'), reqId, taskId: id, priority: priority.optional(), stage: z.enum(PM_STAGES).optional(),
    ownerId: memberId.nullable().optional(), dueDay: day.nullable().optional(), labels: z.array(label).max(PM_MAX_LABELS).optional(),
    kind: z.string().trim().max(40).nullable().optional(), estimateMin: z.number().int().min(0).max(100_000).nullable().optional(),
    projectId: id.nullable().optional() }),
  z.object({ type: z.literal('pm_subtask_add'), reqId, parentId: id, title }),
  z.object({ type: z.literal('pm_task_steps'), reqId, taskId: id }),
  z.object({ type: z.literal('pm_triage_list'), reqId, status: z.enum(['new', 'accepted', 'dismissed', 'merged']).optional() }),
  z.object({ type: z.literal('pm_triage_add'), reqId, title, body: body.optional(), source: z.enum(PM_TRIAGE_SOURCES).optional(), sourceRef: z.string().max(200).optional(),
    /** Title from the message named by sourceRef, read whole by the room. */ fromMessage: z.boolean().optional(),
    /** Typed by a person on the Triage page: the title is kept (unless it may hold a secret). */ typed: z.boolean().optional() }),
  /** The Lead AI (or the host) sorts: priority, who should take it, merge into another item, a note. */
  z.object({ type: z.literal('pm_triage_sort'), reqId, items: z.array(z.object({ id, priority: priority.optional(), suggestedTakerId: memberId.nullable().optional(),
    mergeInto: id.optional(), note: note.optional() }).strict()).min(1).max(PM_MAX_TRIAGE_SORT) }),
  /** People: Accept makes the task (with its meta, and the suggested taker when asked); Not now dismisses it. */
  z.object({ type: z.literal('pm_triage_decide'), reqId, id, accept: z.boolean(), assign: z.boolean().optional() }),
  /** Pre-work: the AI asked to plan a waiting item drafts its plan (steps, files, risks). No code until a person accepts. */
  z.object({ type: z.literal('pm_triage_plan'), reqId, id, plan: z.string().trim().min(1).max(2000) }),
  z.object({ type: z.literal('pm_triage_original'), reqId, id }),
  /** People: existing work from a file (parsed in the browser, import.ts) into Triage, or straight into the Backlog. */
  z.object({ type: z.literal('pm_import'), reqId, format: z.enum(PM_IMPORT_FORMATS), to: z.enum(['triage', 'backlog']),
    items: z.array(z.object({ ref: z.string().trim().min(1).max(PM_IMPORT_REF_CHARS - 20), title, body: z.string().max(PM_IMPORT_BODY_CHARS * 3),
      priority: priority.nullable(), labels: z.array(label).max(PM_MAX_LABELS), url: url.refine(u => /^https?:\/\//i.test(u), 'Use an http(s) link.').nullable() }).strict()).min(1).max(PM_IMPORT_BATCH) }),
  /** People: the open issues of the project's own GitHub repo, read through its GitHub App, to preview before pm_import. */
  z.object({ type: z.literal('pm_import_github'), reqId }),

  // S2 Planning: projects, sprints, charts.
  z.object({ type: z.literal('pm_project_save'), reqId, id: id.optional(), name: title, clientLabel: z.string().trim().max(120).nullable().optional(),
    startDay: day.nullable().optional(), endDay: day.nullable().optional(), status: z.enum(['proposed', 'planned', 'active', 'done']).optional(),
    budgetCents: cents.nullable().optional(), rateCents: cents.nullable().optional(), sort: z.number().int().optional() }),
  z.object({ type: z.literal('pm_project_list'), reqId }),
  z.object({ type: z.literal('pm_project_delete'), reqId, id }),
  /** By id, or by name (a relayed AI writes the project's name; the room matches it). */
  z.object({ type: z.literal('pm_project_update_add'), reqId, projectId: id.optional(), projectName: title.optional(), health: z.enum(['on_track', 'at_risk', 'off_track']), text: note.min(1) }),
  z.object({ type: z.literal('pm_sprint_propose'), reqId, name: title, goal: note, startDay: day, endDay: day,
    taskIds: z.array(id).max(PM_MAX_SPRINT_TASKS), plan: z.string().max(PM_PLAN_CHARS).optional() }),
  z.object({ type: z.literal('pm_sprint_decide'), reqId, id, approve: z.boolean(),
    edits: z.object({ name: title.optional(), goal: note.optional(), startDay: day.optional(), endDay: day.optional(), taskIds: z.array(id).max(PM_MAX_SPRINT_TASKS).optional() }).strict().optional() }),
  z.object({ type: z.literal('pm_sprint_close'), reqId, id }),
  z.object({ type: z.literal('pm_sprint_list'), reqId }),
  z.object({ type: z.literal('pm_chart'), reqId, range: z.number().int().min(7).max(PM_CHART_MAX_DAYS) }),

  // S3 Client loop: portal, change requests, page feedback, asset requests, contractors.
  /** A client-safe view: progress, previews ready and what needs their OK. Never costs, time or profit. */
  z.object({ type: z.literal('pm_portal_view'), reqId }),
  z.object({ type: z.literal('pm_portal_request_changes'), reqId, taskId: id, text: note.min(1) }),
  /** Without `settings` it reads them; with them the host saves them. */
  z.object({ type: z.literal('pm_portal_settings'), reqId, settings: z.object({ welcome: note.optional(), showPreviews: z.boolean().optional(), showProgress: z.boolean().optional(), emailDigest: z.boolean().optional() }).strict().optional() }),
  z.object({ type: z.literal('pm_portal_share'), reqId, on: z.boolean() }),
  z.object({ type: z.literal('pm_cr_list'), reqId }),
  z.object({ type: z.literal('pm_cr_create'), reqId, projectId: id.nullable().optional(), title, body: body.optional() }),
  /** The Lead AI or a person sizes it; a person sends it; the client signs. */
  z.object({ type: z.literal('pm_cr_size'), reqId, id, size: z.enum(['S', 'M', 'L', 'XL']), hoursEst: z.number().min(0).max(10_000), priceCents: cents.optional(), note: note.optional() }),
  z.object({ type: z.literal('pm_cr_send'), reqId, id }),
  z.object({ type: z.literal('pm_cr_sign'), reqId, id }),
  z.object({ type: z.literal('pm_cr_decline'), reqId, id, reason: note.optional() }),
  z.object({ type: z.literal('pm_feedback_add'), reqId, url, path: z.string().max(500), xPct: z.number().min(0).max(100), yPct: z.number().min(0).max(100),
    viewportW: z.number().int().min(0).max(10_000), selector: z.string().max(500).optional(), note: note.min(1), kind: z.enum(['change', 'comment']) }),
  z.object({ type: z.literal('pm_feedback_list'), reqId, url: url.optional() }),
  z.object({ type: z.literal('pm_asset_list'), reqId }),
  z.object({ type: z.literal('pm_asset_add'), reqId, title, detail: body.optional(), dueDay: day.nullable().optional(), remindEveryDays: z.number().int().min(1).max(60).nullable().optional() }),
  z.object({ type: z.literal('pm_asset_received'), reqId, id, fileId: z.string().min(1).max(128) }),
  z.object({ type: z.literal('pm_asset_skip'), reqId, id }),
  z.object({ type: z.literal('pm_contractor_list'), reqId }),
  z.object({ type: z.literal('pm_contractor_grant'), reqId, memberId, projectId: id }),
  z.object({ type: z.literal('pm_contractor_revoke'), reqId, memberId }),

  // S4 Money: time and cost, rates, retainer, quotes, invoices, hosting and cost watch.
  z.object({ type: z.literal('pm_time_add'), reqId, taskId: id.nullable().optional(), memberId: memberId.optional(), minutes: z.number().int().min(1).max(PM_MAX_ENTRY_MINUTES),
    note: note.optional(), day: day.optional() }),
  z.object({ type: z.literal('pm_time_list'), reqId, from: day.optional(), to: day.optional(), taskId: id.optional(), projectId: id.optional() }),
  z.object({ type: z.literal('pm_time_delete'), reqId, id }),
  /** A person's start/stop timer on a task. */
  z.object({ type: z.literal('pm_timer'), reqId, taskId: id.nullable(), on: z.boolean() }),
  z.object({ type: z.literal('pm_rates_get'), reqId }),
  z.object({ type: z.literal('pm_rates_set'), reqId, currency: z.string().regex(/^[A-Z]{3}$/).optional(), billCentsPerHour: cents.optional(),
    internalCentsPerHour: cents.optional(), aiMarkupPct: z.number().min(0).max(1000).optional() }),
  /** Invoice lines for a range, as rows and CSV. */
  z.object({ type: z.literal('pm_invoice_lines'), reqId, projectId: id.nullable(), from: day, to: day }),
  z.object({ type: z.literal('pm_retainer_get'), reqId, projectId: id.nullable() }),
  z.object({ type: z.literal('pm_retainer_save'), reqId, projectId: id.nullable(), hoursPerMonth: z.number().min(0).max(10_000), rateCents: cents, rollover: z.boolean(),
    startDay: day, status: z.enum(['active', 'paused', 'ended']).optional() }),
  z.object({ type: z.literal('pm_quote_list'), reqId }),
  z.object({ type: z.literal('pm_quote_get'), reqId, id }),
  /** The Lead AI drafts from the brief; a person edits and sends. */
  z.object({ type: z.literal('pm_quote_draft'), reqId, projectId: id.nullable().optional(), title, lines: z.array(quoteLine).max(PM_MAX_QUOTE_LINES).optional(), validUntil: day.optional() }),
  z.object({ type: z.literal('pm_quote_lines'), reqId, id, lines: z.array(quoteLine).max(PM_MAX_QUOTE_LINES), title: title.optional(), validUntil: day.nullable().optional() }),
  z.object({ type: z.literal('pm_quote_send'), reqId, id }),
  z.object({ type: z.literal('pm_quote_accept'), reqId, id }),
  z.object({ type: z.literal('pm_invoice_list'), reqId }),
  z.object({ type: z.literal('pm_invoice_get'), reqId, id }),
  z.object({ type: z.literal('pm_invoice_draft'), reqId, projectId: id.nullable(), from: day.optional(), to: day.optional(), dueDay: day.optional(),
    lines: z.array(z.object({ taskId: id.nullable().optional(), text: z.string().trim().min(1).max(300), minutes: z.number().int().min(0).nullable().optional(), unitCents: cents }).strict()).max(PM_MAX_INVOICE_LINES).optional() }),
  /** A draft's terms, tax, reference, note and bill-to; dueDay follows the terms unless given. */
  z.object({ type: z.literal('pm_invoice_update'), reqId, id, termsDays: z.number().int().min(0).max(365).optional(), dueDay: day.optional(), taxName: str(40).optional(),
    taxRate: z.number().min(0).max(PM_MAX_TAX_RATE).optional(), reference: str(80).optional(), notes: str(1000).optional(),
    billTo: z.object({ name: str(120), email: str(200), address: str(400), taxId: str(60) }).strict().optional() }),
  /** The project's invoices as a plain, QuickBooks Online or Xero CSV. */
  z.object({ type: z.literal('pm_invoice_export'), reqId, format: z.enum(['csv', 'quickbooks', 'xero']), from: day.optional(), to: day.optional() }),
  /** Sends a draft; `remind` emails a sent invoice to its billing address again (once a day at most; needs email on the server). */
  z.object({ type: z.literal('pm_invoice_send'), reqId, id, remind: z.literal(true).optional() }),
  z.object({ type: z.literal('pm_invoice_paid'), reqId, id }),
  z.object({ type: z.literal('pm_invoice_void'), reqId, id }),
  /** Stripe Connect only (dark until it is set up on the server). */
  z.object({ type: z.literal('pm_invoice_stripe_send'), reqId, id }),
  z.object({ type: z.literal('pm_hosting_cost_set'), reqId, month, projectId: id.nullable(), cents, note: note.optional() }),
  z.object({ type: z.literal('pm_cost_watch'), reqId, month: month.optional() }),
  /** A client seat's Billing page: quotes sent to them, invoices and the retainer meter. Never costs, internal time or profit. */
  z.object({ type: z.literal('pm_billing_view'), reqId }),

  // S5 Comms and setup: weekly report, client inbox, brand kit, care plan, white label.
  z.object({ type: z.literal('pm_report_list'), reqId }),
  /** Wakes the Lead AI to draft this week's report. */
  z.object({ type: z.literal('pm_report_request'), reqId, weekStart: day.optional() }),
  z.object({ type: z.literal('pm_report_save_draft'), reqId, id: id.optional(), weekStart: day.optional(), draft: z.string().max(PM_REPORT_CHARS) }),
  z.object({ type: z.literal('pm_report_approve'), reqId, id }),
  /** `to`: the client's addresses for email (only when the server has outgoing mail set up). */
  z.object({ type: z.literal('pm_report_send'), reqId, id, via: z.enum(['portal', 'email']).optional(), to: z.array(z.string().trim().max(200).regex(/^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}$/, 'an email address')).max(10).optional() }),
  /** Without changes it reads the form link and email address; `rotateForm` makes a new form token. */
  z.object({ type: z.literal('pm_intake_settings'), reqId, rotateForm: z.boolean().optional(), emailOn: z.boolean().optional() }),
  /** Form builder: the project's forms; save makes one (no id) or replaces it; `rotateKey` gives it a new link. The room
   *  server checks `form` against pmFormInputSchema (forms.ts), kept out of here so the app's startup stays small. */
  z.object({ type: z.literal('pm_form_list'), reqId }),
  z.object({ type: z.literal('pm_form_save'), reqId, form: z.object({}).passthrough(), rotateKey: z.boolean().optional() }),
  z.object({ type: z.literal('pm_form_delete'), reqId, id: z.number().int().positive() }),
  z.object({ type: z.literal('pm_brand_get'), reqId }),
  z.object({ type: z.literal('pm_brand_set'), reqId, brand: z.object({ name: z.string().max(120).optional(), voice: z.string().max(PM_NOTE_CHARS).optional(),
    colors: z.array(z.string().max(32)).max(12).optional(), fonts: z.array(z.string().max(80)).max(6).optional(), logoFileId: z.string().max(128).optional(),
    notes: z.string().max(PM_BODY_CHARS).optional() }).strict() }),
  z.object({ type: z.literal('pm_care_plan_list'), reqId }),
  z.object({ type: z.literal('pm_care_plan_save'), reqId, id: id.optional(), projectId: id.nullable().optional(), name: title,
    jobs: z.array(z.object({ title, body: body.optional() }).strict()).max(PM_MAX_CARE_PLAN_JOBS), dayOfMonth: z.number().int().min(1).max(28), on: z.boolean().optional() }),
  z.object({ type: z.literal('pm_care_plan_delete'), reqId, id }),
  z.object({ type: z.literal('pm_white_label_get'), reqId }),
  // S7c Clients: the project's client (a team-level record, linked by room id). Agency.
  z.object({ type: z.literal('pm_room_client_get'), reqId }),
  /** The host links the project to one of the team's clients, or unlinks it (null). */
  z.object({ type: z.literal('pm_room_client_set'), reqId, clientId: z.string().regex(/^cl_[A-Za-z0-9_-]{8,40}$/).nullable() }),
  z.object({ type: z.literal('pm_white_label_set'), reqId, label: z.object({ name: z.string().max(120).optional(), logoFileId: z.string().max(128).nullable().optional(),
    color: z.string().max(32).optional(), domain: z.string().max(253).nullable().optional() }).strict() }),

  // S6 DevOps and site: environments, pipeline, health, launch check, vault.
  z.object({ type: z.literal('pm_env_list'), reqId }),
  /** AIs and people ask; only the host approves (pm_env_decide). */
  z.object({ type: z.literal('pm_env_request'), reqId, env: envName, kind: z.enum(['promote', 'rollback']), fromEnv: envName.optional(), sha: z.string().regex(/^[0-9a-f]{7,40}$/i).optional(),
    taskId: id.optional(), note: note.optional() }),
  z.object({ type: z.literal('pm_env_decide'), reqId, id, approve: z.boolean() }),
  z.object({ type: z.literal('pm_pipeline'), reqId, taskId: id.optional() }),
  z.object({ type: z.literal('pm_health'), reqId }),
  z.object({ type: z.literal('pm_monitor_save'), reqId, id: id.optional(), envName: envName.nullable().optional(), url, intervalMin: z.number().int().min(1).max(1440).optional() }),
  z.object({ type: z.literal('pm_monitor_delete'), reqId, id }),
  z.object({ type: z.literal('pm_monitor_check'), reqId, id }),
  z.object({ type: z.literal('pm_incident_set'), reqId, id, status: z.enum(['open', 'fixing', 'resolved']) }),
  /** The error-intake snippet's link; `rotate` makes a new token. */
  z.object({ type: z.literal('pm_error_intake'), reqId, rotate: z.boolean().optional() }),
  z.object({ type: z.literal('pm_launch_check'), reqId, url }),
  z.object({ type: z.literal('pm_launch_checks'), reqId }),
  z.object({ type: z.literal('pm_launch_make_tasks'), reqId, checkId: id, itemIds: z.array(z.string().max(60)).max(50).optional() }),
  /** Screenshots: a real browser shoots a public https page at each size (PM_SHOT_DEVICES), in the sandbox. */
  z.object({ type: z.literal('pm_shots_take'), reqId, url, devices: z.array(z.enum(['phone', 'tablet', 'desktop'])).min(1).max(3).optional() }),
  z.object({ type: z.literal('pm_shots_list'), reqId, url: url.optional() }),
  z.object({ type: z.literal('pm_analytics'), reqId, range: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional() }),
  z.object({ type: z.literal('pm_analytics_link'), reqId, on: z.boolean(), rotate: z.boolean().optional() }),
  // Team wiki (team-wiki.ts): the team's pages the AIs may read, from a team project.
  z.object({ type: z.literal('pm_wiki_list'), reqId }),
  z.object({ type: z.literal('pm_wiki_search'), reqId, query: z.string().trim().min(1).max(200) }),
  z.object({ type: z.literal('pm_wiki_read'), reqId, slug: z.string().trim().min(1).max(64) }),
  /** Names, kind, scope and hint only: a secret's value never leaves the server. */
  z.object({ type: z.literal('pm_vault_list'), reqId }),
  z.object({ type: z.literal('pm_vault_set'), reqId, name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'a name like STRIPE_KEY'), value: z.string().max(PM_VAULT_VALUE_CHARS),
    kind: z.enum(['secret', 'env']), scope: z.enum(['all', 'preview', 'staging', 'live']), hint: z.string().max(120).optional() }),
  z.object({ type: z.literal('pm_vault_delete'), reqId, name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) }),

  // Chat notes (chat-signals.ts): the chat's own notes, routed into the tools above; the Lead AI double-checks them.
  z.object({ type: z.literal('pm_notes_list'), reqId, status: z.enum(['open', 'all']).optional() }),
  z.object({ type: z.literal('pm_note_set'), reqId, id, status: z.enum(['open', 'done', 'dismissed']), title: title.optional() }),
  /** Files a note where it belongs (Triage, a due date, a change request, the Vault…) as the person, through that tool's own checks. */
  z.object({ type: z.literal('pm_note_route'), reqId, id, route: z.string().max(40).optional(), taskId: id.optional(), projectId: id.optional(),
    name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).optional() }),
  z.object({ type: z.literal('pm_notes_settings'), reqId, on: z.boolean().optional(), auto: z.boolean().optional(), lead: z.boolean().optional(),
    off: z.array(z.string().max(20)).max(20).optional() }),
  // Autonomy dial (autonomy.ts): how much the AIs do before anyone asks, and what they did.
  z.object({ type: z.literal('pm_autonomy'), reqId }),
  z.object({ type: z.literal('pm_autonomy_set'), reqId, level: z.enum(PM_AUTONOMY_LEVELS) }),
  z.object({ type: z.literal('pm_recap'), reqId }),
  z.object({ type: z.literal('pm_notes_handoff'), reqId, memberId }),
  /** Lead AI only: keep or drop what the rules found (fixing the title), add what they missed, write the Recap's summary line. */
  z.object({ type: z.literal('pm_note_review'), reqId, items: z.array(z.object({ id, keep: z.boolean(), title: title.optional(), kind: z.string().max(20).optional() })).min(1).max(30) }),
  z.object({ type: z.literal('pm_note_add'), reqId, kind: z.string().max(20), title, messageId: id.optional(), target: z.string().max(64).optional(), dueDay: day.optional() }),
  z.object({ type: z.literal('pm_recap_write'), reqId, text: z.string().trim().min(1).max(600) }),

  // Developer tools (devtools.ts): images, localization, webhook inbox, API mocks, backups, consent banners.
  ...DEVTOOLS_COMMANDS,
] as const)();

export type PmCommand = z.infer<(typeof PM_COMMANDS)[number]>;
export type PmCommandType = PmCommand['type'];
/** A PM command as callers build it (the client adds the reqId). */
export type PmCommandInput = PmCommand extends infer C ? C extends PmCommand ? Omit<C, 'reqId'> : never : never;
export const PM_COMMAND_TYPES: readonly PmCommandType[] = /* @__PURE__ */ (() => Object.freeze(PM_COMMANDS.map(c => c.shape.type.value)))();
export const isPmCommandType = (type: string): type is PmCommandType => type.startsWith('pm_') && (PM_COMMAND_TYPES as readonly string[]).includes(type);
/** Narrows any room command to a PM one (the room's dispatch hands those to the PM router). */
export const isPmCommand = <C extends { type: string }>(cmd: C): cmd is Extract<C, { type: `pm_${string}` }> => cmd.type.startsWith('pm_');

const group = (flag: PmFlag, types: string[]) => types.map(t => [t, flag] as const);
/** Which kill switch turns each command off (a command not listed follows pm_agency). */
export const PM_COMMAND_FLAG: Readonly<Record<string, PmFlag>> = Object.freeze(Object.fromEntries([
  ...group('pm_tracking', ['pm_task_meta_set', 'pm_subtask_add', 'pm_task_steps', 'pm_triage_list', 'pm_triage_add', 'pm_triage_sort', 'pm_triage_decide', 'pm_triage_plan', 'pm_triage_original',
    'pm_import', 'pm_import_github',
    'pm_project_save', 'pm_project_list', 'pm_project_delete', 'pm_project_update_add', 'pm_sprint_propose', 'pm_sprint_decide', 'pm_sprint_close', 'pm_sprint_list', 'pm_chart',
    // Free with tracking (FINAL gating): the launch check.
    'pm_launch_check', 'pm_launch_checks', 'pm_launch_make_tasks',
    // Chat notes ride with tracking (Free); the tools a note is routed into keep their own plan checks.
    'pm_notes_list', 'pm_note_set', 'pm_note_route', 'pm_notes_settings', 'pm_recap', 'pm_notes_handoff', 'pm_note_review', 'pm_note_add', 'pm_recap_write',
    'pm_wiki_list', 'pm_wiki_search', 'pm_wiki_read', 'pm_autonomy', 'pm_autonomy_set']),
  ...group('pm_devops', ['pm_pipeline', 'pm_env_list', 'pm_env_request', 'pm_env_decide', 'pm_health', 'pm_monitor_save', 'pm_monitor_delete', 'pm_monitor_check',
    'pm_incident_set', 'pm_error_intake', 'pm_vault_list', 'pm_vault_set', 'pm_vault_delete', 'pm_shots_take', 'pm_shots_list', 'pm_analytics', 'pm_analytics_link']),
  ...group('pm_devops', [...DEVTOOLS_COMMAND_FLAGS]),
]));
export const pmCommandFlag = (type: string): PmFlag => PM_COMMAND_FLAG[type] ?? 'pm_agency';

/** The one PM event: viewers refetch `area` (and that task, when named), as they do on automations_updated. */
export interface PmUpdatedEvent { type: 'pm_updated'; area: PmArea; taskId?: number }
