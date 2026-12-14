import { z } from 'zod';
import { chatParagraphs } from './chat-paragraphs.js';
import type { Member, RoomNoteCorrection, RoomNoteRuleException } from './model.js';

export const CROSS_ROOM_VALIDATE_PATH = '/api/delegation/validate';
export const CROSS_ROOM_ACCOUNT_SCOPE_HEADER = 'x-byai-main-chat-account-scope';
/**
 * The Main chat account scope the browser sends in that header. It must equal the server's key (host cross-room.ts
 * delegationOwnerKey): a Google-first account by its room key, every other account (GitHub or email sign-in) by its id.
 */
export const crossRoomAccountScope = (user: { provider?: string | undefined; id: number | string; login: string }): string =>
  user.provider === 'google' ? `login:${user.login.toLowerCase()}` : `github:${user.id}`;
export const CROSS_ROOM_NOTE_CORRECTIONS_PATH = '/api/delegation/note-corrections';
export const CROSS_ROOM_MAX_TARGETS = 3;
export const CROSS_ROOM_TIMEOUT_MS = 10 * 60_000;
export const CROSS_ROOM_TEXT_MAX = 1000;
export const CROSS_ROOM_SOURCE_MAX_BYTES = 4096;
export const CROSS_ROOM_REPORT_MAX_CHARS = 1800;
export const CROSS_ROOM_REQUEST_MAX_CHARS = 6 * (CROSS_ROOM_SOURCE_MAX_BYTES + CROSS_ROOM_TEXT_MAX * (CROSS_ROOM_MAX_TARGETS + 1)) + 1024;

export const CrossRoomSourceSchema = z.object({
  purpose: z.enum(['evidence', 'example', 'revise']),
  text: z.string().min(1).max(CROSS_ROOM_SOURCE_MAX_BYTES).refine(text => !!text.trim() && new TextEncoder().encode(text).length <= CROSS_ROOM_SOURCE_MAX_BYTES),
});
export type CrossRoomSource = z.infer<typeof CrossRoomSourceSchema>;

const roomId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const workerId = z.string().min(1).max(80);
// Each nonempty visible paragraph uses at least one character and all but the last need a two-character separator.
const maxReportParagraphs = Math.ceil(CROSS_ROOM_REPORT_MAX_CHARS / 3);
const paragraphIndices = z.array(z.number().int().min(0).max(maxReportParagraphs - 1)).min(1).max(maxReportParagraphs)
  .refine(indices => indices.every((index, i) => i === 0 || index > indices[i - 1]!), 'Choose distinct paragraphs in source order');

export const CrossRoomReportSourceSchema = z.object({
  runId: z.uuid(),
  roomId,
  workerId,
  taskId: z.number().int().positive(),
  reportDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  paragraphIndices,
}).strict();
export type CrossRoomReportSource = z.infer<typeof CrossRoomReportSourceSchema>;

/** Builds quoted evidence from the exact currently visible report, using the same paragraph rules as the picker. */
export function crossRoomReportEvidence(result: string, indices: readonly number[]): CrossRoomSource | null {
  const selection = paragraphIndices.safeParse(indices);
  if (!selection.success) return null;
  const paragraphs = chatParagraphs(result);
  const evidence: string[] = [];
  for (const index of selection.data) {
    const paragraph = paragraphs[index];
    if (!paragraph) return null;
    evidence.push(`Paragraph ${index + 1}\n${paragraph.text}`);
  }
  const parsed = CrossRoomSourceSchema.safeParse({ purpose: 'evidence', text: evidence.join('\n\n') });
  return parsed.success ? parsed.data : null;
}

export const CrossRoomRequestSchema = z.object({
  id: z.uuid(),
  goal: z.string().trim().min(1).max(CROSS_ROOM_TEXT_MAX),
  work: z.enum(['research', 'build']),
  source: CrossRoomSourceSchema.optional(),
  reportSource: CrossRoomReportSourceSchema.optional(),
  targets: z.array(z.object({
    roomId,
    workerId,
    direction: z.string().trim().max(CROSS_ROOM_TEXT_MAX),
  })).min(1).max(CROSS_ROOM_MAX_TARGETS),
}).refine(input => new Set(input.targets.map(target => target.roomId)).size === input.targets.length,
  'Choose each destination project once').refine(input => {
  const source = input.reportSource;
  if (!source) return true;
  const target = input.targets[0];
  return !input.source && input.work === 'research' && input.id !== source.runId && input.targets.length === 1 &&
    target?.roomId === source.roomId && target.workerId === source.workerId;
}, { path: ['reportSource'], message: 'Follow up on a report in Research with its original project and AI' });

export type CrossRoomRequest = z.infer<typeof CrossRoomRequestSchema>;
export interface CrossRoomDestination {
  id: string;
  name: string;
  workers: { id: string; name: string; mode: 'build' | 'talk'; runtime?: Member['runtime'] }[];
}
export interface CrossRoomNoteSummary { id: string; title: string; revision: number }
export interface CrossRoomNoteCorrections {
  note: CrossRoomNoteSummary;
  corrections: RoomNoteCorrection[];
  ruleException?: RoomNoteRuleException;
}
export interface CrossRoomAssignment {
  roomId: string;
  roomName: string;
  workerId: string;
  workerName: string;
  direction: string;
  taskId: number | null;
  /** Milliseconds from account acceptance to durable room dispatch. Null or absent when unmeasured. */
  dispatchElapsedMs?: number | null;
  status: 'queued' | 'working' | 'complete' | 'blocked' | 'interrupted';
  result: string | null;
  /** Server-stamped version of a completed report visible to the account. */
  reportDigest?: string;
  prUrl: string | null;
}
export interface CrossRoomRun {
  id: string;
  goal: string;
  work: CrossRoomRequest['work'];
  source?: CrossRoomSource;
  reportSource?: CrossRoomReportSource;
  createdAt: number;
  finishedAt: number | null;
  assignments: CrossRoomAssignment[];
}
export interface CrossRoomState {
  /** The authenticated owner of this snapshot. */
  accountScope: string;
  destinations: CrossRoomDestination[];
  runs: CrossRoomRun[];
}
