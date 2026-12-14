/**
 * How a room reply can end early, for every AI the relay runs (any adapter, today's and later ones). The relay enforces
 * both itself, so an adapter only has to pass the signal on (and end its own processes) to stop promptly.
 */

/**
 * How long one room message may take before the agent is stopped: an hour, so a relayed AI can do real work in one
 * reply the way Claude Code does (it has no per-reply limit). Stop in the room ends a run at any time.
 */
export const ANSWER_TIMEOUT_MS = 60 * 60_000;

/** The agent ran past its time limit and was stopped, along with everything it started. */
export class AnswerTimeout extends Error {
  override readonly name = 'AnswerTimeout';
  constructor(readonly limitMs: number) { super(`no answer after ${limitMs >= 60_000 ? `${Math.round(limitMs / 60_000)} min` : `${Math.round(limitMs / 1000)}s`}, so it was stopped`); }
}

/** A person in the room pressed Stop (or the host halted the room): the run was ended, and nothing is posted. */
export class AnswerStopped extends Error {
  override readonly name = 'AnswerStopped';
  constructor() { super('stopped from the project'); }
}

/** Why `signal` was aborted, as the error a run rejects with: a time limit, a Stop, or whatever the caller gave. */
export function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new AnswerStopped();
}
