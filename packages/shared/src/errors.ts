export type ErrorCode =
  | 'NO_AI_PRESENT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'TERMS_REQUIRED'
  | 'TERMS_VERSION_CHANGED'
  // A sensitive area after an hour away (SENSITIVE_IDLE_MS): sign in again to open it.
  | 'REAUTH_REQUIRED'
  | 'RATE_LIMITED'
  | 'ALREADY_CLAIMED'
  | 'NOT_CLAIMER'
  | 'SELF_REVIEW'
  | 'FILE_TOO_LARGE'
  | 'SESSION_QUOTA'
  | 'SANDBOX_UNAVAILABLE'
  | 'BRANCH_NOT_FOUND'
  | 'RUN_QUEUE_FULL'
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'INVALID_STATE'
  // Client cursor cannot be replayed (epoch changed or pruned past); refetch a snapshot.
  | 'RESYNC_REQUIRED'
  // A paid plan change went through at Stripe but its follow-up did not; the plan on screen must be re-read.
  | 'BILLING_PARTIAL'
  // Something broke on the server. The cause is in the server log; the person gets INTERNAL_ERROR_MESSAGE.
  | 'INTERNAL';

/** What a person reads when the server hit a problem it did not expect. Never the raw cause, which only goes to the log. */
export const INTERNAL_ERROR_MESSAGE = 'Something went wrong on our side, so that didn\'t go through. Try again in a minute. If it keeps happening, use Report a bug in the menu.';

export class BringYourAiError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BringYourAiError';
  }
}

/**
 * Turns anything a request handler threw into an error that is safe to show. A BringYourAiError is already worded
 * for people and passes through. Anything else is a bug or an outage: its real cause is logged with `where`, and the
 * person gets INTERNAL_ERROR_MESSAGE instead of a vague "Invalid request" that hides it.
 */
export function toPublicError(error: unknown, where: string, log: (line: string) => void = line => console.error(line)): BringYourAiError {
  if (error instanceof BringYourAiError) return error;
  const cause = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
  try { log(`Bring Your AI: unexpected error in ${where}: ${cause.slice(0, 2000)}`); } catch { /* logging must not turn one failure into two */ }
  return new BringYourAiError('INTERNAL', INTERNAL_ERROR_MESSAGE);
}
