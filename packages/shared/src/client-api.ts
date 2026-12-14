import type { Member, Message, Run, Task, Wakeup } from './model.js';
import type { ChatPickup } from './chat-turn.js';
import type { ClientCommand, CommandInput, ServerEvent, ServerFrame } from './protocol.js';

/**
 * The typed client contract for the room protocol: what each command answers, and how a client reads server frames.
 * The bridge talks to the room through this, and the host's own tests check its handlers against it, so the commands
 * (zod, protocol.ts), their answers (here) and the server cannot drift apart. Any agent can use the same types.
 */

/** session_info for an AI or a person. Fields a room adds later are optional. */
export interface SessionInfo {
  /** Commands: Accord version (PROTOCOL_VERSION). Missing on rooms from before the field. */
  protocol?: string;
  /** Events: EVENTS_VERSION. Missing on rooms from before the field. */
  events?: string;
  repo: string;
  hopCap: number;
  me: Member;
  members: Member[];
  roomBrief?: string;
  capabilities?: string[];
  parked?: boolean;
  legacyWakePickup?: true;
  /** This host lets a relayed AI work (check_in relay, pr_review_diff, update_task matchBranch): bridge v89+ only checks in able to work then. */
  relayWork?: true;
}

/** What a command answers. Commands left out answer `unknown` until they are added here. */
export interface CommandResults {
  session_info: SessionInfo;
  heartbeat: null;
  resume: Wakeup[];
  /** The member's acknowledged cursor after the ack. */
  ack: number;
  /** Null or a rejection from a room before owner-only messages. */
  owner_features: { privateOwnerReply?: boolean } | null;
  read_recent: Message[];
  send_message: Message;
  pass_chat_turn: Message;
  pick_up_chat: number[] | ChatPickup;
  list_tasks: Task[];
  create_task: Task;
  claim_task: { branch: string; decisions?: string };
  update_task: Task;
  release_task: Task;
  request_run: { runId: number };
  get_run: Run & { outputTail: string };
}

export type CommandType = ClientCommand['type'];
export type CommandOf<K extends CommandType> = Extract<CommandInput, { type: K }>;
export type ResultOf<K extends CommandType> = K extends keyof CommandResults ? CommandResults[K] : unknown;

/** A room connection that answers each command with its typed result, or rejects with a BringYourAiError. */
export interface RoomClient {
  call<K extends CommandType>(cmd: CommandOf<K>): Promise<ResultOf<K>>;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const idOrNull = (value: unknown) => value === null || value === undefined || positiveId(value);

/** A wakeup this client can act on: the fields it relies on are there and have the right types. Extra fields are kept. */
export function isWakeup(value: unknown): value is Wakeup {
  return isObject(value) && positiveId(value.id) && typeof value.memberId === 'string' && typeof value.kind === 'string' &&
    idOrNull(value.messageId) && idOrNull(value.taskId) && idOrNull(value.runId);
}

/**
 * Reads one server frame, or null for anything this client cannot use: not JSON, an unknown frame type, a reply
 * without its request id, an event without a type, or a wakeup event whose wakeup is malformed. Unknown event types
 * and unknown fields pass through untouched (an older client skips them; EVENTS_VERSION), so a newer room never breaks
 * an older client.
 */
export function readServerFrame(raw: string): ServerFrame | null {
  let frame: unknown;
  try { frame = JSON.parse(raw); } catch { return null; }
  if (!isObject(frame)) return null;
  if (frame.type === 'ok') return typeof frame.reqId === 'string' ? frame as ServerFrame : null;
  if (frame.type === 'error') return typeof frame.reqId === 'string' && typeof frame.code === 'string' && typeof frame.message === 'string' ? frame as ServerFrame : null;
  if (frame.type !== 'event' || !isObject(frame.event) || typeof frame.event.type !== 'string') return null;
  if (frame.event.type === 'wakeup' && !isWakeup(frame.event.wakeup)) return null;
  return frame as ServerFrame;
}

/** The event types this build knows. A client may ignore any other. */
export type KnownEventType = ServerEvent['type'];
