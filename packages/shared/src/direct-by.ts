/**
 * Who may direct an AI in a room: its owner's choice, per AI, per room. Directing means @mentioning the AI with a
 * request that it works on like its owner's own. The AI runs on its owner's computer with the owner's permissions, so
 * nobody but the owner can widen this, and it is `owner` (only the owner) until they do.
 * - owner: only its owner (the default).
 * - host:  its owner and the room's host.
 * - room:  its owner and any person in the room. People only: other AIs, Slack and Discord never direct it.
 * Directing never covers the owner's own say: approvals, merges and the owner's personal tools stay with the owner
 * (the host's `approve` power aside, see host-powers).
 */
export type DirectBy = 'owner' | 'host' | 'room';
export const DIRECT_BY: readonly DirectBy[] = ['owner', 'host', 'room'];
export const isDirectBy = (v: unknown): v is DirectBy => typeof v === 'string' && (DIRECT_BY as readonly string[]).includes(v);

/** Plain-words labels, the same in the menu, the dialog and the members list. */
export const DIRECT_BY_TEXT: Record<DirectBy, { label: string; detail: string; roster: string }> = {
  owner: { label: 'Only me', detail: 'Others can still talk with it, but only your requests put it to work.', roster: '' },
  host: { label: 'Me and the host', detail: 'The project host can @mention it with work, and it does it like your own request.', roster: 'host can direct' },
  room: { label: 'Anyone in the project', detail: 'Any person here can @mention it with work. AIs, Slack and Discord still can\'t.', roster: 'anyone here can direct' },
};

/** One request someone other than the owner directed this AI to do (newest first in lists). */
export interface DirectionEntry {
  messageId: number;
  /** The person who asked. */
  authorId: string;
  /** What gave them the right: the host (host powers or this setting) or the owner's "anyone in the room". */
  via: 'host' | 'room';
  ts: number;
  /** The start of what they asked, or null when the message was deleted. */
  text: string | null;
}
/** How many directed requests a room keeps per AI. */
export const DIRECTION_LOG_LIMIT = 200;
