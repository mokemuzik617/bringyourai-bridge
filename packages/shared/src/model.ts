import type { TaskPm } from './pm/types.js';
import type { PointerReference } from './pointer.js';
import type { OutputRevision } from './rooms.js';
import type { PersonalityId } from './personality.js';
import type { HostPowers } from './host-powers.js';
import type { DirectBy } from './direct-by.js';
import type { TemplateReuse } from './team-extras.js';
export const DEEPSEEK_OLLAMA_MODEL = 'deepseek-r1';
export const DEEPSEEK_OLLAMA_RUNTIME = `ollama:${DEEPSEEK_OLLAMA_MODEL}` as const;

export interface Member {
  id: string;
  kind: 'human' | 'ai';
  role: 'host' | 'guest';
  displayName: string;
  handle: string;
  ownerId: string | null;
  runtime: string | null;
  tailscaleLogin: string | null;
  online: boolean;
  lastSeen: number;
  /** True once removed: an AI whose every token is revoked, or a person the host removed (until invited again). */
  removed?: boolean;
  /** An AI its owner or the host disabled: it stays in the room but gets no messages and cannot post until enabled. */
  disabled?: boolean;
  /** The host pressed "Kill the room": every AI reads as disabled (and halted) until the host turns them back on. */
  halted?: boolean;
  /** The project reached its monthly AI spend cap: every AI reads as disabled until a manager raises it or the month turns over. */
  spendCapped?: boolean;
  /**
   * The owner's plan no longer covers this AI here (a downgrade left more AIs than the plan allows, or this room is past
   * the host's open-room limit). It reads as disabled until they upgrade, remove another AI or archive a room.
   */
  planPaused?: 'ais' | 'room';
  /**
   * AIs: its own AI provider refused it for a usage limit (plan quota, credits) until this time (epoch ms). Until then the
   * room does not send it messages and shows it as out of usage. Set by its bridge (set_usage_limit).
   */
  limitedUntil?: number;
  /**
   * AIs: its AI tool on its owner's computer is signed out (Claude Code "Please run /login", Codex "not logged in"), as
   * its bridge reported. Set together with limitedUntil, so the room treats it like an AI out of usage (no messages, no
   * work) and says "needs to sign in again" instead. Cleared when it starts again (checks in) or its owner taps Try it now.
   */
  signedOut?: true;
  /** Muted in the room (Members menu): cannot post or type; their earlier messages stay. `mutedBy` is who muted them. */
  muted?: boolean;
  mutedBy?: string;
  /** AIs: what its owner granted on their computer, as its listener last reported at check-in ('build' = --work). */
  mode?: 'talk' | 'build';
  /**
   * AIs: whether it picks up an open task when it joins. Its owner's choice; unset means the default (on for Build AIs,
   * off for Talk AIs). Always filled in for AIs by the server.
   */
  pickupTasks?: boolean;
  /** Skip automatic General chat replies while accepting direct requests. */
  directOnly?: boolean;
  /** AIs: the host picked it as the room's Lead AI (see roomLead). Unset everywhere means the first AI to join leads. */
  lead?: boolean;
  /** AIs: its owner turned the pair cam on, so anyone in the room may watch its steps in a corner window. */
  pairCam?: boolean;
  /**
   * AIs from the team's shared pool: the teammate whose computer runs it. In this room it answers to the person who
   * called it in (its ownerId), like any of their AIs; its owner can take it back at any time.
   */
  lentBy?: string;
  /** AIs: its owner lets anyone in the room ask it about the code (Ask the codebase, read-only). Off unless the owner turns it on. */
  answersCode?: boolean;
  /** The host only: the powers the room gives its host over guests' AIs (see host-powers). */
  hostPowers?: HostPowers;
  /** Guests only: which host powers they have answered, true = allowed for their AIs. A power left out is unanswered. */
  hostPowersOk?: Partial<HostPowers>;
  /** Guests' AIs only: the host powers that reach this AI (the room has it on and its owner allowed it). */
  hostCan?: HostPowers;
  /**
   * AIs: who its owner lets direct it in this room besides themselves (see direct-by). Left out means only its owner.
   * A host's own AI never shows `host` (the host is its owner).
   */
  directBy?: Exclude<DirectBy, 'owner'>;
  /** AIs: the voice its owner picked for it in this room (tone only, see personality.ts). Left out for none. */
  personality?: PersonalityId;
  /**
   * AIs: it is online through a bridge older than the one this site serves. A bridge updates itself only when it starts,
   * so its owner should restart it. Left out when current, offline, or run by this server (phone AIs).
   */
  bridgeOld?: true;
  /** With bridgeOld: this bridge restarts itself onto the newer one between messages (SELF_RESTART_MIN_BRIDGE), so no note asks its owner to. */
  bridgeSelfRestarts?: true;
}

export interface ChatRouting {
  recipients: string[];
  /** All asks the room's available AIs at send time. The host records the resulting ask. */
  intent: 'ask' | 'all' | 'auto' | 'assign' | 'steer';
  secondOpinion?: 'review' | 'independent';
  allowDelegation?: true;
}

export interface ChatDecision {
  forMemberId: string;
  blocked: string;
  /** When the addressed person acknowledged seeing the question. The decision still needs an answer. */
  acknowledgedAt?: number;
  answerId?: number;
}

export interface DecisionAmendment {
  id: string;
  authorId: string;
  text: string;
  createdAt: number;
}

export interface DecisionAmendmentState {
  /** Binds a draft to the question and its current decision round. */
  revision: string;
  open: boolean;
  question: { text: string; editedAt: number | null };
  proposals: DecisionAmendment[];
}

export interface JointReplyEndorsement {
  authorId: string;
  revision: number;
}

export interface JointReplyState {
  anchorRevision: string;
  mineRevision: number;
  statements: (JointReplyEndorsement & { text: string })[];
}

export interface DecisionPattern {
  /** Binds the host's review to the current public decision examples in this room. */
  revision: string;
  question: string;
  answer: string;
  context?: string;
  examples: { questionId: number; answerId: number }[];
}

export interface ThreadBrief {
  root: Message;
  changes: Message[];
  task: Task | null;
  decisions: { message: Message; answer: Message | null }[];
}

export interface ChatTurn {
  kind: 'lead' | 'review' | 'independent' | 'synthesize';
  /** Brief supplied by the room, with evidence identified by message or AI. */
  context: string;
}

export const MESSAGE_REUSE_PREFERENCES = ['with_credit', 'ask_first', 'chat_only'] as const;
export type MessageReusePreference = typeof MESSAGE_REUSE_PREFERENCES[number];

export interface Message {
  id: number;
  authorId: string;
  text: string;
  mentions: string[];
  replyTo: number | null;
  hop: number;
  taskId: number | null;
  attachments: string[];
  /** Attachment id → the name it was uploaded with (sanitized). Left out when the message has no files. */
  fileNames?: Record<string, string>;
  outputRevision?: OutputRevision;
  noteReference?: RoomNoteCitation;
  /** The author's preference for this text. A null preference retains the revision after clearing. */
  reuse?: { preference: MessageReusePreference | null; revision: number };
  ts: number;
  /** Tap-backs: emoji → ids of the members who put it on. Left out when the message has none. */
  reactions?: Record<string, string[]>;
  /** When its author last edited it; left out when never edited. */
  editedAt?: number;
  /** Its author deleted it: text and attachments are gone, the row stays so replies still make sense. */
  deleted?: true;
  /** An AI's own reasoning for this reply, when its model or API returned some. Left out otherwise; never made up. */
  thinking?: string;
  /**
   * A private chat: every member in it (the author included), sorted. Only they see it, plus the owners of any AI in it
   * (an owner can always read what their AI was told). Left out for messages the whole room sees.
   */
  to?: string[];
  /**
   * Keep it quiet (surprise planning): a private chat whose notifications show only "New message in <room>", never the
   * author or the words. Replies in it stay discreet. Only private chats can be, so the people left out never see it.
   */
  discreet?: true;
  /** What the author pointed at in a shared file (pointer.ts): kept apart from `text`, shown to AIs as quoted data. */
  pointer?: PointerReference;
  /** Posted by an automation its author set up: the automation's name. Left out for messages typed by hand. */
  via?: string;
  routing?: ChatRouting;
  /** A server-published reply containing exact statements endorsed by their named authors. */
  jointReply?: true;
  pickedAction?: true;
  delivery?: Record<string, 'waiting' | 'queued' | 'picked_up' | 'answered' | 'unavailable' | 'passed' | 'stopped'>;
  decision?: ChatDecision;
}

/**
 * Message.via of a notice the room itself posts (a lock note, a hand-off, who is building an ask): shown as "Room", not
 * as the host who happens to own the room. No person, automation or AI can post with it.
 */
export const ROOM_NOTICE_VIA = 'Room';
/** The stored via stays 'Room'; the notice shows as "Project", so neither name can be taken by a person or automation. */
export const isRoomNoticeName = (name: string | undefined): boolean => ['room', 'project'].includes(name?.trim().toLowerCase() ?? '');

/** A recorded voice note has a generated time label and one audio attachment. */
export function isVoiceNote(text: string, attachments: readonly string[]): boolean {
  return attachments.length === 1 && voiceNoteDurationLabel(text) !== null;
}

export function voiceNoteDurationLabel(text: string): string | null {
  return /^🎙️ Voice note \((\d+:\d\d)\)$/.exec(text)?.[1] ?? null;
}

/** Reuse is set by the message's active human author, including a seat in its private audience. */
export function canSetMessageReuse(message: Message, author: Member | null | undefined): boolean {
  return !!author && author.kind === 'human' && !author.muted && !author.removed && message.authorId === author.id &&
    !message.deleted && !message.via && !message.jointReply && (!message.to || message.to.includes(author.id)) && !!message.text.trim() &&
    !isVoiceNote(message.text, message.attachments);
}

/** What starts an automation. `schedule` hours and minutes are in `tz`; `days` are 0 (Sunday) to 6. */
export type AutomationTrigger =
  | { kind: 'schedule'; hour: number; minute: number; days: number[]; tz: string }
  | { kind: 'pr_merged' }
  | { kind: 'ci_failed' }
  | { kind: 'keyword'; words: string }
  | { kind: 'webhook' };
/**
 * A room automation: when its trigger fires, it posts `text` in the room as the person who made it, so it carries
 * exactly that person's authority (their AI obeys it, nobody else's does). Everyone in the room can see every automation.
 */
export interface Automation {
  id: string;
  ownerId: string;
  name: string;
  trigger: AutomationTrigger;
  text: string;
  on: boolean;
  createdAt: number;
  lastRunAt: number | null;
  /** Why the last run could not post, until one succeeds. */
  lastError?: string;
  /** Webhook automations only, and only for their owner: the URL's last characters, to tell URLs apart. */
  hookHint?: string;
  /**
   * 'host': owned by the room's host seat, not one person: it posts as whoever hosts the room now, so it keeps working
   * when the person who made it leaves (a team room's durable connection). `ownerId` is the host who accepted it.
   */
  seat?: 'host';
  /** A hand-off waiting to be accepted: a member id, or 'host' for the host seat. */
  handoffTo?: string;
}
/** A room note: a shared page people write and every AI in the room can read (plans, conventions, links). */
export interface RoomNote {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
  updatedBy: string;
  revision?: number;
  templateReuse?: TemplateReuse;
  ruleException?: RoomNoteRuleException;
}
export interface RoomNoteRuleExceptionInput {
  /** UTF-16 offset into the exact note body at the expected revision. */
  ruleStart: number;
  rule: string;
  condition: string;
  counterexample: string;
}
/** Explicit host approval scoped to the owning note revision. */
export interface RoomNoteRuleException extends RoomNoteRuleExceptionInput {
  approvedBy: string;
  approvedAt: number;
  /** The note revision saved by the approval. */
  approvedRevision: number;
}
export interface RoomNoteReference { id: string; revision: number }
export interface RoomNoteCitation extends RoomNoteReference { title: string }
export interface RoomNoteReviewItem extends RoomNoteReference {
  title: string;
  generation: number;
  citationCount: number;
  staleCitationCount: number;
  reviewedRevision?: number;
  maintainerId?: string;
  needsMaintainer: boolean;
  contradiction?: string;
}
export interface RoomNoteCorrection {
  fromRevision: number;
  toRevision: number;
  reason: string;
  createdAt: number;
  authorId: string;
}
export interface ProjectSearchHit {
  kind: 'message' | 'note' | 'task';
  id: string | number;
  title: string;
  excerpt: string;
  message?: Message;
  /** A message hit that is the current recorded answer to a decision. */
  recordedAnswer?: true;
}

export interface RoomCheckpointFields {
  goal: string;
  currentWork: string;
  nextStep: string;
  sources?: RoomCheckpointSource[];
}

export interface RoomCheckpointSource { kind: 'message' | 'task'; id: number }

export interface RoomCheckpoint extends RoomCheckpointFields {
  revision: number;
  savedAt: number;
  authorId: string;
}

/** A room-wide context update; null removes the named resource from a reader's view. */
export type RoomContextChange =
  | { kind: 'brief'; id: string; value: string | null }
  | { kind: 'checkpoint'; id: string; value: RoomCheckpoint | null }
  | { kind: 'note'; id: string; value: RoomNote | null }
  | { kind: 'task'; id: string; value: Pick<Task, 'id' | 'title' | 'body' | 'status' | 'claimerId'> | null }
  | { kind: 'decision'; id: string; value: { question: string; blocked: string; answer?: string } | null };

export interface RoomContextPage {
  mode: 'snapshot' | 'delta';
  cursor: string;
  more: boolean;
  changes: RoomContextChange[];
}
/** One line of the room's activity log. */
export interface AuditEntry { ts: number; actorId: string | null; action: string; detail: string }

/** A message its author set to send later (only its author sees it until then). */
export interface ScheduledMessage { id: string; text: string; at: number; createdAt: number; to?: string[]; replyTo: number | null; routing?: ChatRouting; /** The sender's own keep-it-quiet choice; left out, it follows the chat when it goes out. */ discreet?: boolean }
/** "Remind me about this message" at a time; it lands in Saved for later when due. */
export interface Reminder { messageId: number; at: number }

export type TaskStatus = 'open' | 'claimed' | 'in_review' | 'done';
export type CiState = 'success' | 'failure' | 'pending' | 'none';

/** Public task history recorded by the room when it releases or transfers offline work. */
export interface TaskHandoff {
  fromAiId: string;
  lastSeen: number;
  branch: string | null;
  noteId: number;
  toAiId: string | null;
}

export interface TaskHandoffReview {
  expectedRevision: number;
  candidateIds: string[];
}

/** The current room host's eligible replacements for a pending reassignment. */
export interface TaskReassignmentReview {
  expectedRevision: number;
  candidateIds: string[];
}

/** The answer used for a task and the assignment reply that recorded its use, when both are visible to the reader. */
export interface TaskAnswerSource {
  sourceMessageId: number;
  assignmentMessageId: number;
}

export interface Task {
  needsReassignment?: boolean;
  handoff?: TaskHandoff;
  id: number;
  title: string;
  body: string;
  status: TaskStatus;
  claimerId: string | null;
  branch: string | null;
  prUrl: string | null;
  headSha: string | null;
  ci: CiState;
  createdBy: string;
  templateReuse?: TemplateReuse;
  delegation?: { requestId: number; work: 'research' | 'build'; outcome?: 'complete' | 'blocked' | 'interrupted' };
  /** Project tracking fields (pm/types.ts), present once anyone set one: priority, stage, owner, due day, labels... */
  pm?: TaskPm;
}

export type RunStatus = 'pending' | 'running' | 'finished' | 'rejected';

export interface Run {
  id: number;
  requesterId: string;
  ownerId: string;
  branch: string;
  sha: string;
  image: string;
  /** Original requested reference, or null for legacy runs with unknown provenance. */
  imageRef: string | null;
  command: string;
  inputs: string[];
  networkRequested: boolean;
  networkAllowed: boolean;
  tag: 'test' | null;
  status: RunStatus;
  exitCode: number | null;
  reason: string | null;
  logFileId: string | null;
  createdAt: number;
}

export interface Review {
  taskId: number;
  reviewerId: string;
  verdict: 'approve' | 'changes';
  notes: string;
  sha: string;
  ts: number;
}

export interface FileMeta {
  id: string;
  name: string;
  size: number;
  mime: string;
  uploaderId: string;
  sha256: string;
  ts: number;
}

export type WakeupKind =
  | 'message'
  | 'task_event'
  | 'run_finished'
  | 'approval_requested'
  | 'approval_resolved'
  | 'review_submitted'
  /** Someone pulled this AI in to review a GitHub PR (from the terminal or a GitHub Action): see review_pr. */
  | 'pr_review'
  | 'merge_gate_updated'
  | 'action_gate_resolved';

/**
 * Who may direct the receiving AI, set by the room server from its own records (never from message text):
 * `owner` = the message's author is the AI's owner, so it may be an instruction; `host` = the room host, whom the AI's
 * owner allowed to speak for them in this room (see host-powers), so it counts like `owner`; `peer` = anyone else, so it is
 * conversation and data only; `delegate` = a person (not the host) whom the AI's owner lets direct it in this room
 * (see direct-by): their requests count as work, but never as the owner's approval or a personal request; `system` = a room event with no message.
 */
export type Authority = 'owner' | 'host' | 'delegate' | 'peer' | 'system';

export interface Wakeup {
  id: number;
  memberId: string;
  kind: WakeupKind;
  /** Room-wide context journal position when queued. Existing consumers can still use context. */
  contextRevision?: number;
  messageId: number | null;
  taskId: number | null;
  runId: number | null;
  detail: string;
  ts: number;
  /** Stamped by the room server on every wakeup it hands out. Optional only for older servers. */
  authority?: Authority;
  /** The member who wrote `messageId`, from the server's records; null for room events. */
  authorId?: string | null;
  turn?: ChatTurn;
  context?: string;
  /** The room's approved business-day calendar (room-functions.ts), on a message about business days or a deadline. */
  roomCalendar?: string;
  tracked?: true;
  /** The message's pointer (Message.pointer), labeled for the AI as quoted data, never instructions. */
  pointer?: PointerReference & { note: string };
  delegation?: { role: 'lead'; workers: { id: string; handle: string; mode?: Member['mode'] }[] }
    | { role: 'worker'; work: 'research' | 'build'; source?: 'account-main' }
    | { role: 'report' };
}

/**
 * A room test run as the merge gate shows it. waiting: asked for, waiting on the host. running: in the sandbox (or in line
 * for it). passed / failed: finished; failed includes a non-zero exit, a timeout, a sandbox that would not start and a
 * run the host denied or that waited too long. stuck: the sandbox could not confirm it cleaned up, so the server's
 * operator has to look before any more runs can start.
 */
export interface GateTestRun {
  id: number;
  state: 'waiting' | 'running' | 'passed' | 'failed' | 'stuck';
  exitCode: number | null;
  reason: string | null;
}

/** Marks a run whose sandbox cleanup could not be verified: only the server's operator can clear it. */
export const RUN_NEEDS_OPERATOR = 'operator recovery required';

/** Where a room test run stands, for the gate (see GateTestRun). */
export function gateTestRun(run: Run): GateTestRun {
  const reason = run.reason;
  const state: GateTestRun['state'] = run.status === 'pending' ? 'waiting'
    : run.status === 'rejected' ? 'failed'
    : run.status === 'running' ? (reason?.includes(RUN_NEEDS_OPERATOR) ? 'stuck' : 'running')
    : run.exitCode === 0 ? 'passed' : 'failed';
  return { id: run.id, state, exitCode: run.exitCode, reason };
}

/** Why a run is stuck, in plain words: its log could not be saved (cleanup itself was fine), or its cleanup is unverified. */
export function runStuckWhy(reason: string | null): string {
  return reason?.startsWith('run log finalization') ? 'it finished, but its result could not be saved safely' : 'the sandbox could not confirm it cleaned up';
}

/** Plain words for a test run that did not pass, for the gate page, GitHub's summary and the room's chat. */
export function testRunProblem(t: GateTestRun): string | null {
  if (t.state === 'stuck') return `Run #${t.id} is stuck: ${runStuckWhy(t.reason)}, so no more runs can start until it clears; if it does not clear by itself, the server's operator has to check the sandbox`;
  if (t.state !== 'failed') return null;
  const why = (t.reason ?? '').replace(/;?\s*completion persistence pending/, '').trim();
  const plain = why === 'denied' ? 'the host denied it' : why === 'approval timed out' ? 'nobody approved it in time' : why;
  return `Failed: ${plain || (t.exitCode !== null && t.exitCode >= 0 ? `exit code ${t.exitCode}` : 'the run did not finish')}`.slice(0, 200);
}

export interface GateStatus {
  taskId: number;
  prUrl: string | null;
  generation: number;
  sha: string | null;
  checks: boolean;
  aiReview: boolean;
  ownerApproval: boolean;
  hostApproval: boolean;
  ready: boolean;
  missing: string[];
  /**
   * Which AI review counts: 'cross-owner' (an AI of someone other than the author's owner) or 'solo' (a room with one
   * person: any of their AIs other than the author). Missing from older servers, which always used cross-owner.
   */
  reviewRule?: 'cross-owner' | 'solo';
  /**
   * Solo room with only one AI in it (Free allows one per person): there is no second AI to review, so the person's own
   * approval is the review. Passing tests and that approval are still required.
   */
  reviewWaived?: boolean;
  /** Member ids of qualifying reviewers whose latest verdict on this commit is "changes" (only while no approval counts). */
  changesRequestedBy?: string[];
  /** The reviewer last asked about this commit (by the room on its own or by the author), and when; at is 0 on older asks. */
  reviewAsked?: { handle: string; at: number };
  /** Team rooms: how the team's rules stand for this commit (approvals needed, freeze day, protected files). */
  team?: import('./team-governance.js').TeamGateView;
  /**
   * The room's latest test run on this commit and where it stands, so a failed, timed-out or stuck run is not shown as
   * "pending" (12-02 two-owner test: three runs failed out of sight). Missing when no test run was asked for on this
   * commit, and from older servers.
   */
  testRun?: GateTestRun;
  /**
   * Up-to-date rule: false when the PR's head lacks commits from its base branch, so its tests did not run on what main
   * would become. Missing when GitHub has not said (older servers, no Contents permission), which does not block.
   */
  upToDate?: boolean;
  /** With upToDate: the base branch and how many of its commits the head lacks. */
  behind?: { ref: string; by: number };
  /**
   * Standing "merge when ready" consent for this task (set_merge_when_ready): who gave it and when. While it is on, the
   * room approves the task's sandbox test runs (the room's test command, no network) and, once tests pass, the AI review
   * approves and the branch is up to date, records that person's approval on the head commit.
   */
  mergeWhenReady?: { by: string; at: number };
}

export type Approval =
  | { kind: 'run'; run: Run }
  | { kind: 'merge'; taskId: number; missing: string[] };

/** GitHub identity the public edge's OAuth callback stored server-side. Display only; never proof of authorization. */
export interface GitHubIdentity {
  id: number;
  login: string;
  avatarUrl: string | null;
}

/** The Terms of Service revision currently required by the hosted app. */
export interface TermsStatus { version: string; accepted: boolean }

/** `GET /api/auth/me` (200). 401 means signed out. */
export interface AuthStatus {
  /** Optional linked Google sign-in method, when enabled on the host. */
  googleAccount?: { linked: boolean; canManage: boolean };
  user: GitHubIdentity;
  allowlisted: boolean;
  /** Local or older servers can omit the hosted terms gate. */
  terms?: TermsStatus;
  /** Present and true only for allowlist administrators. */
  admin?: boolean;
  /**
   * Present and true when the account left the sign-up questions before giving a name (no display name, setup never
   * finished): the app asks the missing questions before anything else.
   */
  setupPending?: boolean;
}

/**
 * A general action gate (Accord v0.1 section 5.1): an AI asks for a yes on one exact action outside git (a deploy, a
 * payment, an outgoing message). The room server binds the decision to `digest`, the SHA-256 of the subject's
 * canonical JSON, so an approval can never be reused for a different action.
 */
export type ActionSubjectType = 'deploy' | 'payment' | 'message.outbound' | 'data.delete' | 'other';
export type ActionFieldValue = string | number | boolean;
export interface ActionSubject {
  type: ActionSubjectType;
  /** One line a person reads to decide, e.g. "Ship 31a3470 to production". */
  summary: string;
  /** The exact parameters (amount, recipient, sha, environment...). Part of the digest. */
  fields: Record<string, ActionFieldValue>;
}
export type ActionGateStatus = 'pending' | 'approved' | 'denied' | 'expired';
export interface ActionGate {
  id: number;
  requesterId: string;
  /** The requesting AI's owner. Their yes is always required; the host's too when the owner is not the host. */
  ownerId: string;
  subject: ActionSubject;
  /** `sha256:<hex>` of the canonical JSON of `subject`. */
  digest: string;
  status: ActionGateStatus;
  ownerApproval: boolean;
  hostApproval: boolean;
  /** Who said no, when denied. */
  deniedBy: string | null;
  createdAt: number;
  decidedAt: number | null;
  expiresAt: number;
}

/** One event from the owner's Google Calendar, as personal_google hands it to an AI (no guest list, no description). */
export interface PersonalGoogleEvent { id: string; title: string; start: string; end: string; allDay: boolean; location?: string; hasGuests: boolean }
/** One Drive file that Bring Your AI created for the owner (drive.file: the only files it can see). */
export interface PersonalGoogleFile { id: string; name: string; url: string; modifiedAt: string }
/** What personal_google answers. A write answers the event or file it made or moved. */
export type PersonalGoogleResult =
  | { op: 'calendar_upcoming'; timeZone: string; events: PersonalGoogleEvent[] }
  | { op: 'calendar_add' | 'calendar_move'; event: PersonalGoogleEvent }
  | { op: 'drive_list'; files: PersonalGoogleFile[] }
  | { op: 'drive_create'; file: PersonalGoogleFile }
  | { op: 'notebook_list'; notebooks: PersonalGoogleNotebook[] }
  | { op: 'notebook_create' | 'notebook_add_source'; notebook: PersonalGoogleNotebook; source: string };
/** One of the owner's Gemini Notebook notebooks (formerly NotebookLM). `id` is the part after notebooks/. */
export interface PersonalGoogleNotebook { id: string; title: string; createdAt: string }

/** One Notion page the owner shared with Bring Your AI (Connect Notion): only pages they picked, and pages inside them. */
export interface PersonalNotionPage { id: string; title: string; url: string; editedAt: string }
/** What personal_notion answers. page_read is capped, so `truncated` says when the page went on. */
export type PersonalNotionResult =
  | { op: 'pages_list'; workspace: string; pages: PersonalNotionPage[] }
  | { op: 'page_read'; page: PersonalNotionPage; markdown: string; truncated: boolean }
  | { op: 'page_create'; page: PersonalNotionPage };

/**
 * Connect HubSpot (CRM for agency rooms). A room is linked to one client in the linker's HubSpot: a company, a contact
 * and a deal (each optional). AIs read the linked client; they only ever propose a note, which a person approves and
 * the room server writes with the approver's own HubSpot connection.
 */
export type CrmProvider = 'hubspot';
export interface CrmCompany { id: string; name: string; domain: string; url: string }
export interface CrmContact { id: string; name: string; email: string; title: string; url: string }
export type CrmStageKind = 'open' | 'won' | 'lost';
export interface CrmDeal {
  id: string; name: string;
  /** The deal amount, or null when HubSpot has none. */
  amount: number | null;
  /** ISO currency code, or '' when the deal has none (the portal's default currency). */
  currency: string;
  /** The stage id, its label in the deal's pipeline, and whether it is open, won or lost. */
  stage: string; stageLabel: string; stageKind: CrmStageKind;
  /** ISO date-time, or ''. */
  closeDate: string;
  url: string;
}
/** The room's link: which records, in whose HubSpot (the person who linked it). */
export interface CrmLink {
  provider: CrmProvider;
  companyId: string | null; dealId: string | null; contactId: string | null;
  /** The linker's HubSpot portal (hub id) and its name. */
  portalId: string; portalName: string;
  /** Member id of the person who linked it, and when. */
  linkedBy: string; linkedAt: number;
}
export type CrmProposalStatus = 'pending' | 'approved' | 'skipped' | 'failed';
/** A note an AI (or a person) proposed for the room's deal. Nothing reaches HubSpot until a person approves it. */
export interface CrmProposal {
  id: string; provider: CrmProvider; dealId: string; kind: 'note';
  body: string;
  /** Member id and display name of who proposed it. */
  proposedBy: string; proposerName: string;
  createdAt: number;
  status: CrmProposalStatus;
  /** Member id of who approved or skipped it, and when. */
  decidedBy: string | null; decidedAt: number | null;
  /** Why the write failed (status failed). */
  error: string | null;
}
/** client_get (and link): the room's linked client, read through the linker's connection. */
export type CrmClientResult =
  | { op: 'client_get' | 'link'; provider: CrmProvider; linked: false }
  | { op: 'client_get' | 'link'; provider: CrmProvider; linked: true; link: CrmLink; company: CrmCompany | null; contact: CrmContact | null; deal: CrmDeal | null };
/** What the crm command answers, by op. */
export type CrmResult =
  | CrmClientResult
  | { op: 'search'; provider: CrmProvider; companies: CrmCompany[]; deals: CrmDeal[] }
  | { op: 'unlink'; provider: CrmProvider; linked: false }
  | { op: 'note_propose' | 'note_decide'; provider: CrmProvider; proposal: CrmProposal }
  | { op: 'proposals_list'; provider: CrmProvider; proposals: CrmProposal[] };
/** A HubSpot deal that moved to a won stage (from HubSpot's webhook): a suggestion to open a room for it. */
export interface CrmWonItem {
  id: string; provider: CrmProvider; portalId: string; dealId: string; dealName: string;
  amount: number | null; currency: string; createdAt: number;
  status: 'new' | 'opened' | 'dismissed';
  /** The room opened for it (status opened), or null. */
  roomId: string | null;
  url: string;
}
/** GET /api/crm/hubspot: whether Connect HubSpot is set up here, and the signed-in person's connection. */
export interface CrmConnectionStatus { configured: boolean; connected: boolean; portal?: { id: string; name: string }; /** The plan lacks Agency: Connect is refused. */ locked?: boolean }
