import type { PlanLimits } from './plans.js';
import { isUnlimited } from './plans.js';

/**
 * Which of a person's AIs sit in which of their rooms. AIs live on the account (any number of them, on every plan);
 * a room only ever picks from them. Three limits shape the picks:
 *   aisPerRoom  how many of your AIs one room holds (Free 1)
 *   aisInRooms  how many different AIs of yours can be in rooms at the same time (Free 1)
 *   roomsPerAi  how many rooms one AI can be in at once (Free 2)
 * So on Free one AI can sit in two rooms, and putting a second AI in a room swaps the first one out.
 *
 * One pure function decides, so the app's "Swap in" label and the server's check can never disagree.
 */
export type PlacementLimits = Pick<PlanLimits, 'aisPerRoom' | 'aisInRooms' | 'roomsPerAi'>;
export interface PlacementState {
  /** Your account AIs and the open rooms each one is in now. */
  ais: { id: string; rooms: string[] }[];
  /** Your other AIs (a phone AI, an older room-only AI), by room: each counts as one more AI in rooms. */
  roomAis?: Record<string, string[]>;
  limits: PlacementLimits;
}
/** One AI leaving or joining one room. `ai` is an account AI id, or `member:<id>` for a room-only AI. */
export interface PlacementMove { ai: string; roomId: string }
export type PlacementPlan =
  | { ok: true; join: PlacementMove[]; leave: PlacementMove[] }
  /** Some other AI has to leave first: `swap` says so, and these moves are what a swap does. */
  | { ok: false; reason: 'swap'; why: 'room-full' | 'one-ai'; join: PlacementMove[]; leave: PlacementMove[] }
  /** This AI is already in as many rooms as the plan allows: take it out of one of `rooms` first (or move it). */
  | { ok: false; reason: 'ai-rooms'; rooms: string[] };

export const ROOM_AI_PREFIX = 'member:';

/**
 * What putting `aiId` into `roomId` does. `opts.swap` accepts the swap; `opts.replace` picks which AI leaves a full
 * room (default: the one that has been there longest, i.e. the first listed); `opts.from` moves the AI out of that
 * room when it is already in its most rooms.
 */
export function planPlacement(state: PlacementState, aiId: string, roomId: string, opts: { swap?: boolean; replace?: string; from?: string } = {}): PlacementPlan {
  const { aisPerRoom, aisInRooms, roomsPerAi } = state.limits;
  const rooms = new Map<string, Set<string>>();
  for (const a of state.ais) rooms.set(a.id, new Set(a.rooms));
  for (const [room, members] of Object.entries(state.roomAis ?? {})) for (const m of members) rooms.set(`${ROOM_AI_PREFIX}${m}`, new Set([room]));
  if (!rooms.has(aiId)) rooms.set(aiId, new Set());
  const mine = rooms.get(aiId)!;
  if (mine.has(roomId)) return { ok: true, join: [], leave: [] };
  const leave: PlacementMove[] = [];
  const join: PlacementMove[] = [{ ai: aiId, roomId }];
  const drop = (ai: string, room: string) => { if (rooms.get(ai)?.delete(room)) leave.push({ ai, roomId: room }); };
  let why: 'room-full' | 'one-ai' | null = null;

  // 1. This AI is already in its most rooms: it can only move (from one of them), never be in one more.
  if (mine.size >= roomsPerAi) {
    if (!opts.from || !mine.has(opts.from)) return { ok: false, reason: 'ai-rooms', rooms: [...mine] };
    drop(aiId, opts.from);
  }

  // 2. Too many different AIs in rooms: the others step out of every room, and this one takes over their rooms
  //    (up to its own room limit), so "Swap in Codex" on Free puts Codex everywhere Claude was.
  const others = [...rooms.entries()].filter(([id, set]) => id !== aiId && set.size > 0).map(([id]) => id);
  const over = others.length + 1 - aisInRooms;
  if (mine.size === 0 && over > 0) {
    why = 'one-ai';
    for (const id of others.slice(0, over)) {
      for (const room of [...rooms.get(id)!]) {
        drop(id, room);
        // A room-only AI's room is not inherited: it was that AI's own room line, not a seat this one can take.
        if (!id.startsWith(ROOM_AI_PREFIX) && room !== roomId && mine.size + 1 < roomsPerAi && !mine.has(room)) { mine.add(room); join.push({ ai: aiId, roomId: room }); }
      }
    }
  }

  // 3. Every room still holds at most aisPerRoom of your AIs (this one included).
  for (const move of join) {
    const inRoom = () => [...rooms.entries()].filter(([id, set]) => id !== aiId && set.has(move.roomId)).map(([id]) => id);
    let here = inRoom();
    while (here.length + 1 > aisPerRoom) {
      why ??= 'room-full';
      const pick = move.roomId === roomId && opts.replace && here.includes(opts.replace) ? opts.replace : here[0]!;
      drop(pick, move.roomId);
      here = inRoom();
    }
  }
  mine.add(roomId);
  if (why && !opts.swap) return { ok: false, reason: 'swap', why, join, leave };
  return { ok: true, join, leave };
}

/** The one line Free shows when it says no, so no refusal is ever a dead end. */
export function placementLimitText(limits: PlacementLimits): string {
  const parts = [
    limits.aisInRooms === 1 ? 'one of your AIs can be in projects at a time' : `${limits.aisInRooms} of your AIs can be in projects at a time`,
    limits.roomsPerAi === 1 ? 'in one project' : isUnlimited(limits.roomsPerAi) ? 'in any number of projects' : `in up to ${limits.roomsPerAi} projects`,
  ];
  return `${parts[0]}, ${parts[1]}`;
}
