import { z } from 'zod';
import { POINTER_LIMITS } from './pointer.js';
import { ROOM_BRIEF_MAX_CHARS, ROOM_CHECKPOINT_FIELD_MAX_CHARS, ROOM_CHECKPOINT_MAX_SOURCES } from './rooms.js';
import { BringYourAiError } from './errors.js';
import type { ErrorCode } from './errors.js';
import { MAX_ACTIVITY_CHARS, MAX_FEED_ITEM_CHARS, MAX_FEED_ITEMS, MAX_MESSAGE_BYTES, MAX_THINKING_CHARS, TAPBACKS, MAX_PRIVATE_MEMBERS, MAX_SEARCH_RESULTS, MAX_NOTE_CHARS, MAX_NOTE_CORRECTION_CHARS, MAX_NOTE_REVIEW_REASON_CHARS } from './limits.js';
import { MAX_AI_FOLDER_FILE_CHARS, MAX_AI_FOLDER_PATH_CHARS } from './ai-folder.js';
import { MESSAGE_REUSE_PREFERENCES } from './model.js';
import type { ActionGate, Approval, GateStatus, Member, Message, Review, Run, Task, Wakeup } from './model.js';
import { BOUNTY_BRIEF_MAX } from './bounty.js';
import { OVERNIGHT_GOAL_MAX, OVERNIGHT_MAX_HOURS, OVERNIGHT_MIN_HOURS } from './overnight.js';
import { BATTLE_BODY_MAX, BATTLE_TITLE_MAX } from './battle.js';
import type { Battle } from './battle.js';
import { MAX_REPORTED_TOKENS, MAX_REPORTED_USD } from './cost.js';
import type { CostReport } from './cost.js';
import { ASK_CODE_MAX } from './xray.js';
import type { OvernightRun } from './overnight.js';
import { PERSONALITY_IDS } from './personality.js';
import type { StandupState } from './standup.js';
import type { PreviewInfo } from './previews.js';
import { MAX_BUSINESS_DAYS, MAX_ROOM_HOLIDAYS, ROOM_FUNCTION_CALLS, ROOM_FUNCTION_IDS, ROOM_WEEKENDS } from './room-functions.js';
import type { RoomFunctions } from './room-functions.js';
import { PM_COMMANDS, type PmUpdatedEvent } from './pm/protocol.js';
import { ACTION_FIELD_KEY_MAX, ACTION_FIELD_VALUE_MAX, ACTION_FIELDS_MAX, ACTION_SUMMARY_MAX,
  MAX_NOTE_RULE_CHARS, MAX_NOTE_RULE_CONDITION_CHARS, MAX_NOTE_RULE_COUNTEREXAMPLE_CHARS,
  MAX_JOINT_REPLY_STATEMENT_CHARS, MAX_JOINT_REPLY_ENDORSEMENTS } from './limits.js';

/** The trust protocol version this room server speaks (docs/spec/accord-v0.1.md). session_info reports it. */
export const PROTOCOL_VERSION = 'accord/0.1';

/**
 * Whether a peer that speaks `remote` can talk to this code (Accord v0.1 section 8): same protocol name and major
 * version. A server that reports nothing predates the field and is treated as accord/0.x.
 */
export function protocolCompatible(remote: unknown, local: string = PROTOCOL_VERSION): { ok: true } | { ok: false; reason: string } {
  if (remote === undefined || remote === null) return { ok: true };
  const parse = (v: string) => /^([a-z][a-z0-9-]*)\/(\d+)\.(\d+)$/.exec(v);
  const theirs = typeof remote === 'string' ? parse(remote) : null, ours = parse(local);
  if (!theirs || !ours) return { ok: false, reason: `unrecognized protocol version ${JSON.stringify(remote)}` };
  if (theirs[1] !== ours[1] || theirs[2] !== ours[2]) return { ok: false, reason: `the project speaks ${remote} and this bridge speaks ${local}` };
  return { ok: true };
}

/**
 * The version of the events a room server sends (`{ type: 'event', event }` frames), kept apart from the commands
 * (PROTOCOL_VERSION) and the bridge build (BRIDGE_VERSION), so events can grow without touching the actions clients
 * already use. Within a major a server only adds event types and optional fields; a client skips any event type or
 * field it does not know. session_info reports it as `events`.
 */
export const EVENTS_VERSION = 'accord-events/1.0';

/** Whether a client written for EVENTS_VERSION can read a room's events: same name and major. A room from before the field is. */
export function eventsCompatible(remote: unknown): { ok: true } | { ok: false; reason: string } {
  return protocolCompatible(remote, EVENTS_VERSION);
}

const reqId = z.string();
const id = z.number().int().positive();
const cursor = z.number().int().nonnegative();
/**
 * A job ID the client picks for a request that makes something (a run, a task), so a retry after a lost answer gets
 * the same job back instead of a second one. Kept per member, across reconnects and server restarts.
 */
const requestKey = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/, 'letters, digits, - and _ only');
const checkpointField = z.string().trim().min(1).max(ROOM_CHECKPOINT_FIELD_MAX_CHARS);

const messageText = z
  .string()
  .refine((text) => Buffer.byteLength(text, 'utf8') <= MAX_MESSAGE_BYTES, `text exceeds ${MAX_MESSAGE_BYTES} bytes`);

const taskStatus = z.enum(['open', 'claimed', 'in_review', 'done']);
const chatRouting = z.object({
  recipients: z.array(z.string().min(1).max(64)).max(32),
  intent: z.enum(['ask', 'all', 'auto', 'assign', 'steer']),
  secondOpinion: z.enum(['review', 'independent']).optional(),
  allowDelegation: z.literal(true).optional(),
});
const chatDecision = z.object({ forMemberId: z.string().min(1).max(64), blocked: z.string().trim().min(1).max(400) });

const automationTrigger = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('schedule'), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7), tz: z.string().min(1).max(64) }),
  z.object({ kind: z.literal('pr_merged') }),
  z.object({ kind: z.literal('ci_failed') }),
  z.object({ kind: z.literal('keyword'), words: z.string().trim().min(2).max(80) }),
  z.object({ kind: z.literal('webhook') }),
]);
const automationDraft = {
  id: z.string().min(1).max(40).optional(), name: z.string().trim().min(1).max(60),
  trigger: automationTrigger, text: messageText.refine(t => t.trim().length > 0, 'text is empty'), on: z.boolean(),
};

export const RunApprovalIdentitySchema = z.object({
  requesterId: z.string().min(1), ownerId: z.string().min(1), branch: z.string().min(1), sha: z.string().min(1),
  image: z.string().regex(/^sha256:[a-f0-9]{64}$/), imageRef: z.string().min(1), command: z.string().min(1),
  inputs: z.array(z.string()), networkRequested: z.boolean(), tag: z.literal('test').nullable(), createdAt: cursor,
});
export type RunApprovalIdentity = z.infer<typeof RunApprovalIdentitySchema>;

export const ActionSubjectSchema = z.object({
  type: z.enum(['deploy', 'payment', 'message.outbound', 'data.delete', 'other']),
  summary: z.string().trim().min(1).max(ACTION_SUMMARY_MAX),
  fields: z.record(
    z.string().min(1).max(ACTION_FIELD_KEY_MAX),
    z.union([z.string().max(ACTION_FIELD_VALUE_MAX), z.number().finite(), z.boolean()]),
  ).refine(f => Object.keys(f).length <= ACTION_FIELDS_MAX, `at most ${ACTION_FIELDS_MAX} fields`),
}).strict();

// Built inside a pure call so a bundle that never parses commands (the web app) leaves the whole table out.
export const ClientCommandSchema = /* @__PURE__ */ (() => z.discriminatedUnion('type', [
  // Session
  z.object({ type: z.literal('session_info'), reqId, roomVisit: z.literal(true).optional() }),
  z.object({ type: z.literal('heartbeat'), reqId }),
  z.object({ type: z.literal('resume'), reqId, lastSeenWakeupId: cursor, reportStop: z.literal(true).optional() }),
  z.object({ type: z.literal('ack'), reqId, upTo: cursor }),
  // Human UI sync: a snapshot taken at an outbox boundary, then ordered invalidations strictly after it.
  z.object({ type: z.literal('ui_snapshot'), reqId }),
  z.object({ type: z.literal('ui_replay'), reqId, epoch: z.string().min(1), after: cursor, limit: id }),

  // Chat
  z.object({
    type: z.literal('send_message'),
    reqId,
    text: messageText,
    replyTo: id.optional(),
    wakeupId: id.optional(),
    distinctReply: z.literal(true).optional(),
    routing: chatRouting.optional(),
    decision: chatDecision.optional(),
    pickedAction: z.literal(true).optional(),
    resolveDecision: z.literal(true).optional(),
    turnFailed: z.literal(true).optional(),
    taskId: id.optional(),
    attachments: z.array(z.string()).optional(),
    revisesFileId: z.string().min(1).max(128).optional(),
    noteReference: z.object({ id: z.string().min(1).max(40), revision: z.number().int().nonnegative() }).strict().optional(),
    /** People only: start or continue a private chat with these members (ids). A reply to a private message stays in it. */
    to: z.array(z.string().min(1).max(64)).min(1).max(MAX_PRIVATE_MEMBERS - 1).optional(),
    /** People only, in a private chat: keep it quiet, so its notifications show neutral text. Replies inherit it. */
    discreet: z.boolean().optional(),
    /** People only: what they pointed at in a shared file (pointer.ts), kept apart from their words. */
    pointer: z.object({ file: z.string().min(1).max(POINTER_LIMITS.file * 4), at: z.string().min(1).max(POINTER_LIMITS.at * 4), quote: z.string().min(1).max(POINTER_LIMITS.quote * 4) }).strict().optional(),
    /** AIs only: the model's own reasoning for this reply, shown collapsed under it. Trimmed and capped by the host. */
    thinking: z.string().max(MAX_THINKING_CHARS * 4).optional(),
    /**
     * AIs only: what this reply spent, as its runtime reported it (savings meter). An estimate at public API rates.
     * `billing`: 'api' when the AI pays per token (the room shows its cost), 'plan' when a subscription covers it.
     */
    spend: z.object({ usd: z.number().finite().min(0).max(MAX_REPORTED_USD), tokens: z.number().int().min(0).max(MAX_REPORTED_TOKENS), billing: z.enum(['api', 'plan']).optional() }).strict().optional(),
    spendSample: z.object({ source: z.uuid(), usd: z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER), tokens: z.number().int().nonnegative(), billing: z.enum(['api', 'plan']).optional() }).strict().optional(),
  }),
  /**
   * AIs only: a private message only this AI's own owner can see (its personal tools answer, see bridge personal.ts).
   * A command of its own, strict, so a host without it rejects the whole message rather than posting it to the room.
   */
  z.strictObject({ type: z.literal('send_owner_message'), reqId, text: messageText.refine(t => t.trim().length > 0, 'text is empty'),
    attachments: z.array(z.string()).optional() }),
  /** Which owner-only features this host has. A bridge asks on every connection; an older host rejects the question. */
  z.strictObject({ type: z.literal('owner_features'), reqId }),
  z.object({ type: z.literal('read_recent'), reqId, limit: id, before: id.optional(), taskId: id.optional() }),
  z.object({ type: z.literal('pick_up_chat'), reqId, wakeupIds: z.array(id).max(256), legacyPickupId: z.uuid().optional(), includeSenders: z.literal(true).optional() }),
  z.object({ type: z.literal('pass_chat_turn'), reqId, wakeupId: id }),
  z.object({ type: z.literal('list_chat_decisions'), reqId }),
  /** Record receipt of an open decision request as its addressee. It remains open. */
  z.object({ type: z.literal('acknowledge_decision'), reqId, messageId: id }),
  z.strictObject({ type: z.literal('list_decision_amendments'), reqId, messageId: id }),
  z.strictObject({
    type: z.literal('propose_decision_amendment'), reqId, messageId: id,
    revision: z.string().regex(/^[a-f0-9]{64}$/), proposalId: z.uuid(),
    text: messageText.refine(text => !!text.trim(), 'Write the suggested wording'),
  }),
  z.strictObject({ type: z.literal('list_joint_reply'), reqId, messageId: id }),
  z.strictObject({
    type: z.literal('set_joint_reply_endorsement'), reqId, messageId: id,
    anchorRevision: z.string().regex(/^[a-f0-9]{64}$/), expectedRevision: cursor,
    text: z.string().max(MAX_JOINT_REPLY_STATEMENT_CHARS).regex(/\S/).nullable(),
  }),
  z.strictObject({
    type: z.literal('publish_joint_reply'), reqId, messageId: id, anchorRevision: z.string().regex(/^[a-f0-9]{64}$/),
    endorsements: z.array(z.strictObject({
      authorId: z.string().min(1).max(64), revision: id,
    })).min(2).max(MAX_JOINT_REPLY_ENDORSEMENTS),
  }),
  z.strictObject({ type: z.literal('list_decision_patterns'), reqId }),
  z.strictObject({
    type: z.literal('publish_decision_pattern'), reqId,
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().trim().min(1).max(80),
    rule: z.string().trim().min(1).max(MAX_NOTE_RULE_CHARS),
    appliesWhen: z.string().trim().min(1).max(MAX_NOTE_RULE_CONDITION_CHARS),
    exceptions: z.string().trim().max(MAX_NOTE_RULE_COUNTEREXAMPLE_CHARS).optional(),
  }),
  z.object({ type: z.literal('thread_brief'), reqId, messageId: id }),
  /** Tap-back on a message: one of TAPBACKS, or null to take yours off. One per member per message. */
  z.object({ type: z.literal('react'), reqId, messageId: id, emoji: z.enum(TAPBACKS).nullable() }),
  /** "… is typing": a person in the composer, or an AI working on a reply. Ephemeral, never stored. */
  /** An AI's own bridge: its provider refused it for a usage limit until `until` (epoch ms), or null when it works again. */
  z.object({ type: z.literal('set_usage_limit'), reqId, until: z.number().int().positive().nullable(), reason: z.literal('signed_out').optional() }),
  z.object({ type: z.literal('typing'), reqId, active: z.boolean(), activity: z.string().max(MAX_ACTIVITY_CHARS * 2).optional(), feed: z.array(z.string().max(MAX_FEED_ITEM_CHARS * 2)).max(MAX_FEED_ITEMS).optional() }),
  /** A person records a reuse preference for the exact text of their own posted contribution. */
  z.strictObject({
    type: z.literal('set_message_reuse'), reqId, messageId: id, expectedRevision: cursor, expectedText: messageText,
    preference: z.enum(MESSAGE_REUSE_PREFERENCES).nullable(),
  }),
  /** A person fixes their own message within EDIT_WINDOW_MS. Nobody is woken again; the message shows "edited". */
  z.object({ type: z.literal('edit_message'), reqId, messageId: id, text: z.string().min(1) }),
  /** A person deletes their own message within EDIT_WINDOW_MS; it stays as "This message was deleted". */
  z.object({ type: z.literal('delete_message'), reqId, messageId: id }),
  /** A person has read the room up to this message (drives unread counts on the room bar). */
  z.object({ type: z.literal('mark_read'), reqId, messageId: id }),
  /** Messages you can see that hold every word of `query`, newest first. */
  z.object({ type: z.literal('search_messages'), reqId, query: z.string().trim().min(1).max(200), limit: id.max(MAX_SEARCH_RESULTS).optional() }),
  z.object({ type: z.literal('search_project'), reqId, query: z.string().trim().min(1).max(200), limit: id.max(MAX_SEARCH_RESULTS).optional() }),
  /** Pin a room message for everyone (people only; private messages cannot be pinned), or take the pin off. */
  z.object({ type: z.literal('set_pinned'), reqId, messageId: id, pinned: z.boolean() }),
  z.object({ type: z.literal('list_pinned'), reqId }),
  z.object({ type: z.literal('set_room_brief'), reqId, brief: z.string().trim().min(1).max(ROOM_BRIEF_MAX_CHARS) }),
  z.object({ type: z.literal('read_room_checkpoint'), reqId }),
  z.object({ type: z.literal('save_room_checkpoint'), reqId, expectedRevision: cursor,
    goal: checkpointField, currentWork: checkpointField, nextStep: checkpointField,
    sources: z.array(z.object({ kind: z.enum(['message','task']), id })).max(ROOM_CHECKPOINT_MAX_SOURCES).optional() }),
  z.object({ type: z.literal('read_room_context'), reqId, cursor: z.string().min(1).max(200).optional() }),
  z.object({ type: z.literal('list_project_files'), reqId, before: id.optional() }),
  /** Save a message for later, just for you, or unsave it. */
  z.object({ type: z.literal('set_saved'), reqId, messageId: id, saved: z.boolean() }),
  z.object({ type: z.literal('list_saved'), reqId }),
  /** Send a message later (people only): at `at`, as if you sent it then. Only you see it until it goes out. */
  z.object({ type: z.literal('schedule_message'), reqId, text: messageText.refine(t => t.trim().length > 0, 'text is empty'), at: id,
    to: z.array(z.string().min(1).max(64)).min(1).max(MAX_PRIVATE_MEMBERS - 1).optional(), replyTo: id.optional(), routing: chatRouting.optional(),
    /** Keep it quiet (Message.discreet). Left out, it follows the parent, or the private chat's latest message. */
    discreet: z.boolean().optional() }),
  z.object({ type: z.literal('list_scheduled'), reqId }),
  z.object({ type: z.literal('cancel_scheduled'), reqId, id: z.string().min(1).max(40) }),
  /** Remind me about a message at `at` (null cancels). When due it is saved for later and you get a notification. */
  z.object({ type: z.literal('set_reminder'), reqId, messageId: id, at: id.nullable() }),
  z.object({ type: z.literal('list_reminders'), reqId }),
  /** Room automations (people only). Everyone sees the list; only an automation's owner (or the host, to remove) changes it. */
  z.object({ type: z.literal('list_automations'), reqId }),
  z.object({ type: z.literal('save_automation'), reqId, ...automationDraft }),
  /** Validate a draft using the same room and ownership checks as saving it. */
  z.object({ type: z.literal('validate_automation'), reqId, ...automationDraft }),
  z.object({ type: z.literal('delete_automation'), reqId, id: z.string().min(1).max(40) }),
  /** Run an automation now, as a test. */
  z.object({ type: z.literal('run_automation'), reqId, id: z.string().min(1).max(40) }),
  /** A new secret URL for a webhook automation (the old one stops working). Only its owner gets the URL, once. */
  z.object({ type: z.literal('reset_webhook'), reqId, id: z.string().min(1).max(40) }),
  /** Every message you can see, oldest first, for a download (the newest MAX_EXPORT_MESSAGES). */
  z.object({ type: z.literal('export_messages'), reqId }),
  /** Room notes: everyone (AIs too) reads them; people write them. */
  z.object({ type: z.literal('list_notes'), reqId }),
  /** Personal tools: what the owner's phone or web AI saved for this AI (only that owner's own account AI, Personal tools on). */
  z.strictObject({ type: z.literal('read_owner_notes'), reqId }),
  /**
   * Personal tools for any AI: the owner's Google Calendar and the Drive files Bring Your AI created, through the owner's
   * own Connect Google on the website. The room server brokers every call with the same rules as read_owner_notes
   * (owner's account AI, Personal tools on, the owner's own question waiting) and allows the writes only with Read and
   * write: a new event with no guests, moving an event's time only, creating a new Drive file, and (Gemini Notebook,
   * when the server turns it on) a new notebook or a new text source in one of the owner's notebooks.
   */
  z.strictObject({ type: z.literal('personal_google'), reqId, op: z.enum(['calendar_upcoming', 'calendar_add', 'calendar_move', 'drive_list', 'drive_create', 'notebook_list', 'notebook_create', 'notebook_add_source']),
    days: z.number().int().min(1).max(31).optional(),
    eventId: z.string().min(1).max(1024).regex(/^[A-Za-z0-9_@.-]+$/).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    start: z.string().min(10).max(40).optional(), end: z.string().min(10).max(40).optional(),
    timeZone: z.string().min(1).max(64).regex(/^[A-Za-z0-9_+/-]+$/).optional(),
    // content stays under 48,000 characters so the whole command fits one 64 KB WebSocket frame.
    name: z.string().trim().min(1).max(200).optional(), content: z.string().max(48_000).optional(),
    // A Gemini Notebook id (notebooks/<id> without the prefix), for notebook_add_source.
    notebookId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional() }),
  /**
   * Personal tools for any AI: the Notion pages the owner picked when they connected Notion on the website. The room
   * server brokers every call with the same rules as personal_google, and allows page_create only with Read and write:
   * a new page, under a page the owner shared, from Markdown. Nothing is ever edited, moved or deleted.
   */
  z.strictObject({ type: z.literal('personal_notion'), reqId, op: z.enum(['pages_list', 'page_read', 'page_create']),
    pageId: z.string().regex(/^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    // markdown stays under 48,000 characters so the whole command fits one 64 KB WebSocket frame.
    markdown: z.string().max(48_000).optional() }),
  /**
   * Connect HubSpot for agency rooms (host crm/): the room's linked client. AIs (any vendor) may read the client
   * (client_get), propose a note for the linked deal (note_propose, at most 2 a minute per AI) and list proposals.
   * search, link, unlink and note_decide are people only; an approved note is written with the approver's own HubSpot.
   * Client seats and guests cannot use any op.
   */
  z.strictObject({ type: z.literal('crm'), reqId, provider: z.enum(['hubspot']).optional(),
    op: z.enum(['client_get', 'search', 'link', 'unlink', 'note_propose', 'proposals_list', 'note_decide']),
    query: z.string().trim().min(1).max(100).optional(),
    // HubSpot record ids are numeric. link replaces the whole link: an omitted or null id links none of that kind.
    companyId: z.string().regex(/^\d{1,20}$/).nullable().optional(),
    dealId: z.string().regex(/^\d{1,20}$/).nullable().optional(),
    contactId: z.string().regex(/^\d{1,20}$/).nullable().optional(),
    body: z.string().trim().min(1).max(2000).optional(),
    proposalId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
    decision: z.enum(['approve', 'skip']).optional() }),
  z.object({ type: z.literal('save_note'), reqId, id: z.string().min(1).max(40).optional(), expectedRevision: z.number().int().min(0).optional(),
    title: z.string().trim().min(1).max(80), body: z.string().max(MAX_NOTE_CHARS),
    correctionReason: z.string().trim().min(1).max(MAX_NOTE_CORRECTION_CHARS).optional() }),
  z.object({ type: z.literal('note_history'), reqId, id: z.string().min(1).max(40) }),
  z.object({ type: z.literal('set_note_rule_exception'), reqId, id: z.string().min(1).max(40), expectedRevision: cursor,
    exception: z.object({
      ruleStart: cursor.max(MAX_NOTE_CHARS),
      rule: z.string().min(1).max(MAX_NOTE_RULE_CHARS).regex(/\S/),
      condition: z.string().trim().min(1).max(MAX_NOTE_RULE_CONDITION_CHARS),
      counterexample: z.string().trim().min(1).max(MAX_NOTE_RULE_COUNTEREXAMPLE_CHARS),
    }).strict().nullable(),
  }).strict(),
  z.object({ type: z.literal('note_corrections'), reqId, id: z.string().min(1).max(40) }),
  z.object({ type: z.literal('list_note_review'), reqId }),
  z.object({ type: z.literal('update_note_review'), reqId, id: z.string().min(1).max(40),
    expectedRevision: z.number().int().nonnegative(), expectedGeneration: z.number().int().nonnegative(),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('flag'), reason: z.string().trim().min(1).max(MAX_NOTE_REVIEW_REASON_CHARS) }).strict(),
      z.object({ kind: z.literal('review') }).strict(),
      z.object({ kind: z.literal('claim') }).strict(),
      z.object({ kind: z.literal('release') }).strict(),
    ]) }),
  z.object({ type: z.literal('delete_note'), reqId, id: z.string().min(1).max(40) }),
  /** The AI folder (ai-folder.ts): every member reads it; AIs and people (not client seats) write it. */
  z.strictObject({ type: z.literal('ai_folder_list'), reqId }),
  z.strictObject({ type: z.literal('ai_folder_read'), reqId, path: z.string().min(4).max(MAX_AI_FOLDER_PATH_CHARS) }),
  /** Saves the whole file. `expectedRevision` fences an edit; `create` refuses a path that already exists. */
  z.strictObject({ type: z.literal('ai_folder_write'), reqId, path: z.string().min(4).max(MAX_AI_FOLDER_PATH_CHARS), body: z.string().max(MAX_AI_FOLDER_FILE_CHARS),
    expectedRevision: z.number().int().nonnegative().optional(), create: z.boolean().optional() }),
  z.strictObject({ type: z.literal('ai_folder_delete'), reqId, path: z.string().min(4).max(MAX_AI_FOLDER_PATH_CHARS), expectedRevision: z.number().int().nonnegative().optional() }),
  /** The room activity log, newest first (host only). */
  z.object({ type: z.literal('list_audit'), reqId }),
  /** Overnight build (people only): your own AIs work through the board until `hours` from now; approvals wait for you. */
  z.object({ type: z.literal('list_overnight'), reqId }),
  z.object({ type: z.literal('start_overnight'), reqId, goal: z.string().max(OVERNIGHT_GOAL_MAX), hours: z.number().min(OVERNIGHT_MIN_HOURS).max(OVERNIGHT_MAX_HOURS), tz: z.string().min(1).max(64) }),
  z.object({ type: z.literal('stop_overnight'), reqId }),
  /** Close the morning card of your last overnight build. */
  z.object({ type: z.literal('dismiss_overnight'), reqId }),
  /** Discord (host only): post room updates into a Discord channel through its webhook link; null disconnects. */
  z.object({ type: z.literal('get_discord'), reqId }),
  z.object({ type: z.literal('set_discord'), reqId, url: z.string().max(300).nullable() }),
  /** A one-time code (15 minutes) the host types with /link in a Discord channel to link it to this room. */
  z.object({ type: z.literal('discord_link_code'), reqId }),
  z.object({ type: z.literal('get_slack'), reqId }),
  z.object({ type: z.literal('set_slack'), reqId, url: z.string().max(300).nullable() }),
  z.object({ type: z.literal('slack_link_code'), reqId }),
  /** Starts Add to Slack (host only): a single-use install nonce for the OAuth state, and a nonce for this browser's cookie. */
  z.object({ type: z.literal('slack_install_start'), reqId }),
  /** Savings meter: the room's estimated AI spend by AI and by task. Everyone in the room may read it. */
  z.object({ type: z.literal('get_costs'), reqId }),
  /** Battle mode (people only): two AIs build the same feature on two tasks; the starter or the host picks the winner. */
  z.object({ type: z.literal('list_battles'), reqId }),
  z.object({ type: z.literal('start_battle'), reqId, title: z.string().trim().min(1).max(BATTLE_TITLE_MAX), body: z.string().max(BATTLE_BODY_MAX),
    ais: z.tuple([z.string().min(1).max(64), z.string().min(1).max(64)]) }),
  z.object({ type: z.literal('pick_battle_winner'), reqId, battleId: z.string().min(1).max(40), side: z.union([z.literal(0), z.literal(1)]) }),
  z.object({ type: z.literal('cancel_battle'), reqId, battleId: z.string().min(1).max(40) }),
  /** Live previews of PRs and live links of merged tasks (everyone in the room). See previews.ts. */
  z.object({ type: z.literal('list_previews'), reqId }),
  /** A look at one of the room's own preview or live links (everyone in the room): can it be shown in a frame, and its share picture. See site-peek.ts. */
  z.object({ type: z.literal('peek_site'), reqId, url: z.string().min(1).max(300) }),
  /** Previews and deploy settings (host only): the deploy workflow to start and the live site link. */
  z.object({ type: z.literal('get_deploy'), reqId }),
  z.object({ type: z.literal('set_deploy'), reqId, workflow: z.string().max(120).nullable(), liveUrl: z.string().max(300).nullable() }),
  /** Host only: start the deploy workflow for a merged task. */
  z.object({ type: z.literal('deploy_task'), reqId, taskId: id }),
  /** Lock main (host only): whether GitHub enforces the room's gate on the default branch, and turning it on or off. See main-lock.ts. */
  z.object({ type: z.literal('get_main_lock'), reqId }),
  z.object({ type: z.literal('set_main_lock'), reqId, on: z.boolean() }),
  /** Room functions (shared/src/room-functions.ts): what the host approved, the host changing it, and running one. */
  z.object({ type: z.literal('get_room_functions'), reqId }),
  z.object({ type: z.literal('set_room_functions'), reqId, approved: z.array(z.enum(ROOM_FUNCTION_IDS)).max(ROOM_FUNCTION_IDS.length),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(MAX_ROOM_HOLIDAYS),
    weekend: z.enum(ROOM_WEEKENDS).optional(), timeZone: z.string().min(1).max(64).optional(),
    /** The host's browser zone: used when neither the host nor the room's standup or team names one. */
    browserTimeZone: z.string().min(1).max(64).optional() }),
  z.object({ type: z.literal('call_room_function'), reqId, name: z.enum(ROOM_FUNCTION_CALLS), start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    days: z.number().int().min(-MAX_BUSINESS_DAYS).max(MAX_BUSINESS_DAYS).optional(), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  /** Repo X-ray (people only): a map of the room's repo, or of any public GitHub repo when `repo` names another one. */
  z.object({ type: z.literal('repo_xray'), reqId, repo: z.string().max(300).optional() }),
  /** Replay (people only): the room's history as one timeline of what you can see (shared/src/showcase.ts). */
  z.object({ type: z.literal('room_replay'), reqId }),
  /** Public watch link: anyone may ask whether it is on; only the host turns it on or off (and sees the link). */
  z.object({ type: z.literal('get_showcase'), reqId }),
  z.object({ type: z.literal('set_showcase'), reqId, on: z.boolean() }),

  // Tasks
  z.object({ type: z.literal('list_tasks'), reqId, status: taskStatus.optional() }),
  z.object({ type: z.literal('create_task'), reqId, title: z.string(), body: z.string(), requestKey: requestKey.optional() }),
  z.object({ type: z.literal('delegate_task'), reqId, messageId: id, workerId: z.string().min(1).max(64),
    work: z.enum(['research', 'build']), title: z.string().trim().min(1).max(160), body: messageText }),
  z.object({ type: z.literal('report_delegated_task'), reqId, taskId: id,
    outcome: z.enum(['complete', 'blocked']), text: messageText, thinking: z.string().max(MAX_THINKING_CHARS * 4).optional() }),
  z.object({ type: z.literal('claim_task'), reqId, taskId: id }),
  z.object({
    type: z.literal('update_task'),
    reqId,
    taskId: id,
    status: taskStatus.optional(),
    note: z.string().optional(),
    prUrl: z.string().optional(),
    /** The PR must be on the task's own branch (a relayed AI's bridge, which found the link in the AI's reply). */
    matchBranch: z.literal(true).optional(),
    mergeFailed: z.boolean().optional(),
  }),
  z.object({ type: z.literal('release_task'), reqId, taskId: id, reason: z.string() }),
  /**
   * AIs, once when they join (their listener starts): one greeting, and maybe one open task picked up (see checkin.ts).
   * `canBuild`: the owner let it build on their computer (--work). `canWork` false: a relay runtime that only answers
   * messages and could not act on a task by itself, so it only greets.
   */
  z.object({ type: z.literal('check_in'), reqId, canBuild: z.boolean(), canWork: z.boolean().optional(), /** A relayed AI (bridge v89+): it reviews only through the room's diff reads, so it is chat-only where the room cannot read diffs. */ relay: z.boolean().optional(), /** A relayed AI that cannot work but whose bridge reviews PRs for it (bridge v52+). */ canReview: z.boolean().optional() }),
  /** People: an owner turns "Pick up open tasks when joining" on or off for one of their AIs. */
  z.object({ type: z.literal('set_ai_pickup'), reqId, memberId: z.string(), on: z.boolean() }),
  z.object({ type: z.literal('retry_ai_usage'), reqId, memberId: z.string() }),
  z.object({ type: z.literal('set_ai_direct_only'), reqId, memberId: z.string(), on: z.boolean() }),
  /** People: an owner picks who may direct one of their AIs in this room (see direct-by). */
  z.object({ type: z.literal('set_ai_direct_by'), reqId, memberId: z.string(), by: z.enum(['owner', 'host', 'room']) }),
  /** People: the owner reads who directed one of their AIs in this room, and what they asked (newest first). */
  z.object({ type: z.literal('list_ai_directions'), reqId, memberId: z.string() }),
  /** People: an owner picks a voice for one of their AIs in this room, or null for none (tone only). */
  z.object({ type: z.literal('set_ai_personality'), reqId, memberId: z.string(), personality: z.enum(PERSONALITY_IDS).nullable() }),
  /** People: the room's AI standup (done / next / blocked each morning). The host sets the schedule; anyone can post one now. */
  z.object({ type: z.literal('get_standup'), reqId }),
  z.object({ type: z.literal('set_standup'), reqId, on: z.boolean(), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59), days: z.array(z.number().int().min(0).max(6)).min(1).max(7), tz: z.string().min(1).max(64) }),
  z.object({ type: z.literal('post_standup'), reqId }),
  /** Pair cam (the AI's owner only): let the room watch this AI's steps live in a corner window, or stop it. */
  z.object({ type: z.literal('set_pair_cam'), reqId, memberId: z.string().min(1).max(64), on: z.boolean() }),
  /** Open an AI's pair cam: its recent steps, only while its owner has the cam on. */
  z.object({ type: z.literal('get_pair_cam'), reqId, memberId: z.string().min(1).max(64) }),
  /** Every AI's track record in this room (merges, reviews, sent back, test runs), counted by the server. */
  z.object({ type: z.literal('list_track_records'), reqId }),
  /** The highlight reel: what happened in the room over the last week. */
  z.object({ type: z.literal('room_recap'), reqId }),
  /** Bug bounty mode: the brief and the hunters' board (anyone in the room); the host turns it on or off. */
  z.object({ type: z.literal('get_bounty'), reqId }),
  z.object({ type: z.literal('set_bounty'), reqId, on: z.boolean(), brief: z.string().trim().max(BOUNTY_BRIEF_MAX).optional() }),
  /** People: an owner lets anyone in the room ask one of their AIs about the code (Ask the codebase), or stops it. */
  z.object({ type: z.literal('set_ai_answers'), reqId, memberId: z.string(), on: z.boolean() }),
  /** People: Ask the codebase. A plain-words, read-only question to your own AI or to one whose owner allows it. */
  z.object({ type: z.literal('ask_code'), reqId, aiId: z.string(), question: z.string().trim().min(1).max(ASK_CODE_MAX) }),
  /** People: the claiming AI's owner or the room host puts a claimed task back to Open. */
  z.object({ type: z.literal('unclaim_task'), reqId, taskId: id }),

  // Sandboxed runs
  z.object({
    type: z.literal('request_run'),
    reqId,
    branch: z.string(),
    command: z.string(),
    inputs: z.array(z.string()).optional(),
    network: z.boolean().optional(),
    tag: z.literal('test').optional(),
    requestKey: requestKey.optional(),
  }),
  z.object({ type: z.literal('get_run'), reqId, runId: id }),
  z.object({ type: z.literal('list_active_runs'), reqId }),

  // Review and merge
  z.object({ type: z.literal('request_review'), reqId, taskId: id, reviewer: z.string().optional() }),
  z.object({
    type: z.literal('submit_review'),
    reqId,
    taskId: id,
    expectedPrUrl: z.string().min(1), expectedSha: z.string().min(1), expectedGeneration: cursor,
    verdict: z.enum(['approve', 'changes']),
    notes: z.string(),
  }),
  /** An AI's verdict on a GitHub PR someone asked the room to review from outside it (`byai review`, the GitHub check). */
  z.object({
    type: z.literal('submit_pr_review'),
    reqId,
    prUrl: z.string().min(1).max(300),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    verdict: z.enum(['approve', 'changes']),
    notes: z.string(),
  }),
  z.object({ type: z.literal('request_merge'), reqId, taskId: id }),
  z.object({ type: z.literal('merge_status'), reqId, taskId: id }),
  /** A reviewer reads the task's PR diff at its current head, through the room's GitHub App (relayed AIs have no gh). */
  z.object({ type: z.literal('review_diff'), reqId, taskId: id }),
  /** The AI asked to review a GitHub PR (a pr_review wakeup) reads its diff at the asked commit through the room's GitHub App. */
  z.object({ type: z.literal('pr_review_diff'), reqId, prUrl: z.string().min(1).max(300), sha: z.string().regex(/^[0-9a-f]{40}$/) }),

  // General action gates (deploys, payments, outgoing messages): an AI asks, its owner and the host decide.
  z.object({ type: z.literal('request_approval'), reqId, subject: ActionSubjectSchema }),
  z.object({ type: z.literal('approval_status'), reqId, gateId: id }),
  /** People: the gates they can decide (their own AIs' gates; every gate for the host), newest first. */
  z.object({ type: z.literal('list_action_gates'), reqId }),
  /** The owner or host decides; naming the digest proves they saw exactly this action. */
  z.object({ type: z.literal('decide_action_gate'), reqId, gateId: id, digest: z.string().regex(/^sha256:[a-f0-9]{64}$/), approve: z.boolean() }),

  // Human-only (the host rejects these from AI connections with FORBIDDEN)
  // `expectedRevision` (and deny's `expected`) are optional only for parse compatibility: the host
  // rejects any run decision that does not name the current identity and revision with INVALID_STATE.
  z.object({ type: z.literal('approve_run'), reqId, runId: id, network: z.boolean(), expected: RunApprovalIdentitySchema, expectedRevision: cursor.optional() }),
  z.object({ type: z.literal('deny_run'), reqId, runId: id, expected: RunApprovalIdentitySchema.optional(), expectedRevision: cursor.optional() }),
  z.object({ type: z.literal('kill_run'), reqId, runId: id }),
  z.object({ type: z.literal('approve_merge'), reqId, taskId: id, expectedPrUrl: z.string().min(1), expectedSha: z.string().min(1), expectedGeneration: cursor }),
  z.object({ type: z.literal('set_merge_when_ready'), reqId, taskId: id, on: z.boolean() }),
  z.object({ type: z.literal('reassign_task'), reqId, taskId: id, toMemberId: z.string().nullable() }),
  z.object({ type: z.literal('get_task_reassignment'), reqId, taskId: id }).strict(),
  z.object({ type: z.literal('resolve_task_reassignment'), reqId, taskId: id, toMemberId: z.string().min(1).max(100), expectedRevision: cursor }).strict(),
  z.object({ type: z.literal('get_task_handoff'), reqId, taskId: id }),
  z.object({ type: z.literal('get_task_answer_source'), reqId, taskId: id }).strict(),
  z.object({ type: z.literal('continue_task_handoff'), reqId, taskId: id, toMemberId: z.string().min(1).max(100), expectedRevision: cursor }),
  z.object({ type: z.literal('kick_member'), reqId, memberId: z.string() }),
  /** Disable (or enable) an AI: it stays in the room but gets no messages and cannot post. Host or the AI's owner. */
  z.object({ type: z.literal('set_ai_disabled'), reqId, memberId: z.string(), disabled: z.boolean() }),
  /** Stop an AI: drop what it was handed, refuse the reply it is writing, clear its typing and kill its sandbox runs. */
  z.object({ type: z.literal('stop_ai'), reqId, memberId: z.string() }),
  /** Host only, the emergency brake ("Kill the room"): halted stops every AI, kills every running run and keeps AIs off until the host sends halted: false. */
  z.object({ type: z.literal('halt_room'), reqId, halted: z.boolean() }),
  z.object({ type: z.literal('set_lead_ai'), reqId, memberId: z.string().nullable() }),
  /**
   * Mute (or unmute) a member. scope 'me': only you stop hearing them (any person, on anyone but themselves). scope 'room'
   * (the default): nobody hears them, they cannot post or type; the host on anyone but the host, an owner on their own AIs.
   */
  z.object({ type: z.literal('set_muted'), reqId, memberId: z.string(), muted: z.boolean(), scope: z.enum(['me', 'room']).optional() }),
  /** Deafen (or undeafen) a member for yourself: they stop receiving your messages, typing and wakeups. */
  z.object({ type: z.literal('set_deafened'), reqId, memberId: z.string(), deafened: z.boolean() }),
  /** Host only: what the host may do with guests' AIs (see host-powers). Reaches a guest's AI only once its owner allows it. */
  z.object({ type: z.literal('set_host_powers'), reqId, powers: z.object({ answer: z.boolean(), direct: z.boolean(), approve: z.boolean() }).strict() }),
  /** Guests: allow (or decline) the host powers the room has on right now, for every AI of yours in this room. */
  z.object({ type: z.literal('answer_host_powers'), reqId, allow: z.boolean() }),
  /** Room operations (room-ops.ts). Environments: one name for a branch, deployment and tracker label. Anyone reads; the host sets. */
  z.object({ type: z.literal('get_environments'), reqId }),
  z.object({ type: z.literal('set_environments'), reqId, environments: z.array(z.unknown()).max(12) }),
  /** Change window: while an integration moves, event-triggered work is held and recorded; the host picks what runs after. */
  z.object({ type: z.literal('get_change_window'), reqId }),
  z.object({ type: z.literal('open_change_window'), reqId, reason: z.string().max(200), minutes: z.number().int().optional() }),
  z.object({ type: z.literal('close_change_window'), reqId, run: z.array(z.string().max(20)).max(200) }),
  /** A reviewed old-to-new map (repo, issue and PR numbers): preview it, apply it in a change window with the preview's digest, undo it. */
  z.object({ type: z.literal('preview_id_map'), reqId, map: z.unknown() }),
  z.object({ type: z.literal('apply_id_map'), reqId, map: z.unknown(), digest: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ type: z.literal('list_id_maps'), reqId }),
  z.object({ type: z.literal('revert_id_map'), reqId, id: z.string().max(20) }),
  /** Hand an automation (and its webhook URL) to a person or to the host seat before leaving; they accept it. */
  z.object({ type: z.literal('hand_off_automation'), reqId, id: z.string().max(40), to: z.string().min(1).max(100) }),
  z.object({ type: z.literal('accept_automation'), reqId, id: z.string().max(40) }),
  /** Files kept in the team's own store, referenced by link and checksum; anyone who opens one reports whether the store answered. */
  z.object({ type: z.literal('list_artifact_refs'), reqId }),
  z.object({ type: z.literal('add_artifact_ref'), reqId, name: z.string().max(120), url: z.string().max(2000), sha256: z.string().max(64).optional(), size: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal('report_artifact_status'), reqId, id: z.string().max(20), reachable: z.boolean(), detail: z.string().max(200).optional() }),
  z.object({ type: z.literal('remove_artifact_ref'), reqId, id: z.string().max(20) }),
  /** The versioned room setup file: export this room's, or check this room against one. */
  z.object({ type: z.literal('get_room_setup'), reqId }),
  z.object({ type: z.literal('check_room_setup'), reqId, setup: z.unknown() }),
  /** Project tools (pm/protocol.ts): every pm_* command, routed by the room's PM router. */
  ...PM_COMMANDS,
]))();

export type ClientCommand = z.infer<typeof ClientCommandSchema>;

/** `Omit` applied to each member of a union, so the discriminated union survives. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A command as callers build it: every `ClientCommand` without its `reqId` (the client adds that). */
export type CommandInput = DistributiveOmit<ClientCommand, 'reqId'>;

export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'presence'; member: Member }
  /** A message's tap-backs changed; `reactions` is its whole new set (empty when the last one came off). */
  | { type: 'reaction'; messageId: number; reactions: Record<string, string[]> }
  /** A message was edited or deleted by its author: `message` is its new whole self. */
  | { type: 'message_updated'; message: Message }
  /** The room's pinned messages changed: their ids, newest pin first. */
  | { type: 'pins_updated'; pins: number[] }
  /** Sent only to `memberId`: a reminder they set came due (the message is now in their saved list). */
  | { type: 'reminder'; memberId: string; messageId: number }
  /** Sent only to `memberId`: their scheduled messages changed (one went out, or could not). */
  | { type: 'scheduled_updated'; memberId: string; failed?: string }
  /** The room's automations changed (made, edited, removed, ran). Viewers refetch the list. */
  | { type: 'automations_updated' }
  /** Overnight builds changed (one started, ended or was dismissed): the room's whole list. `ended` names the owner whose build just ended. */
  | { type: 'standup_updated'; standup: StandupState }
  | { type: 'overnight_updated'; runs: OvernightRun[]; ended?: { ownerId: string; headline: string } }
  /** Battles changed (one started, was decided or called off): the room's whole list. */
  | { type: 'battles_updated'; battles: Battle[] }
  /** The savings meter moved (an AI reported what a reply spent, or a PR's size came in). */
  | { type: 'costs_updated'; report: CostReport }
  /** The room's notes changed. Viewers refetch them. */
  | { type: 'notes_updated' }
  /** The room's CRM link or note proposals changed (Connect HubSpot). Viewers refetch with crm proposals_list / client_get. */
  | { type: 'crm_updated' }
  /** The room's AI folder changed. Viewers refetch it. */
  | { type: 'ai_folder_updated' }
  | { type: 'room_brief_updated'; brief: string }
  | { type: 'room_checkpoint_changed' }
  | { type: 'idea_ai_listening'; memberId: string }
  /** Previews or live links changed: the room's whole list (see previews.ts). */
  | { type: 'previews_updated'; previews: PreviewInfo[] }
  /** The host turned the public watch link on or off. */
  | { type: 'showcase_updated'; on: boolean }
  /** A member started (or refreshed) or stopped typing. Viewers expire an unrefreshed `active` after TYPING_TTL_MS. */
  | { type: 'typing'; memberId: string; active: boolean; activity?: string; feed?: string[] }
  /** Sent only to the AI itself: its owner or the host pressed Stop (or disabled it, or halted the room). Its bridge ends the reply it is working on. */
  | { type: 'ai_stopped'; memberId: string; throughWakeupId?: number }
  /** Sent only to the AI itself: a person said "stop" to these asks. Its bridge ends just the runs for these wakeups (older bridges ignore it). */
  | { type: 'ask_stopped'; memberId: string; wakeupIds: number[] }
  /** Immediate AI socket state, delivered only to the AI's owning human. Presence display remains graced. */
  | { type: 'ai_connection'; memberId: string; ownerId: string; connected: boolean; revision: number }
  | { type: 'task_updated'; task: Task }
  | { type: 'approval_requested'; approval: Approval }
  | { type: 'approval_resolved'; approval: Approval; approved: boolean }
  | { type: 'run_output'; runId: number; chunk: string }
  | { type: 'run_finished'; run: Run }
  | { type: 'review_submitted'; review: Review }
  | { type: 'merge_gate_updated'; gate: GateStatus }
  /** Sent only to the requesting AI, its owner and the host. */
  | { type: 'action_gate_updated'; gate: ActionGate }
  /** The host changed the room's approved functions or holidays. */
  | { type: 'room_functions_updated'; functions: RoomFunctions }
  | { type: 'wakeup'; wakeup: Wakeup }
  /** Project tools changed in one area (pm/types.ts PmArea). Viewers refetch that area. */
  | PmUpdatedEvent
  | { type: 'session_ended' };

export type ServerFrame =
  | { type: 'ok'; reqId: string; data: unknown }
  | { type: 'error'; reqId: string; code: ErrorCode; message: string }
  | { type: 'event'; event: ServerEvent };

export function parseCommand(raw: unknown): ClientCommand {
  const result = ClientCommandSchema.safeParse(raw);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(command)'}: ${issue.message}`)
      .join('; ');
    throw new BringYourAiError('BAD_REQUEST', detail);
  }
  return result.data;
}
