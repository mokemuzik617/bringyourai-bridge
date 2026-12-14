/**
 * Chat setup codes: the way to connect an AI from its own chat instead of a terminal. The website turns a setup line
 * into a short one-time code; the AI's chat runs `bringyourai-bridge pair --url <site> --code <code>`, which trades the
 * code for that line on this computer. The chat only ever sees the code, never the AI's key, and the code works once,
 * for a few minutes.
 */
/** Unambiguous letters and digits (no 0/O, 1/I/L): read aloud or retyped without mistakes. */
export const SETUP_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
/** Two groups of four, like K7Q4-M2XD (about 40 bits: with the redeem limit and the short life, not guessable). */
export const SETUP_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
/** How long a code works after it is made. */
export const SETUP_CODE_TTL_MS = 10 * 60_000;
/** Signed in: make a code for a setup line (POST), or check one (GET /api/setup-codes/<code>). */
export const SETUP_CODES_PATH = '/api/setup-codes';
/** No sign-in (the bridge on the AI's computer): trade a code for its line, once (POST {code}). */
export const SETUP_CODE_REDEEM_PATH = '/api/setup-codes/redeem';
/** The most flags a setup line carries, and the longest one value may be. */
export const SETUP_CODE_MAX_ARGS = 40;
export const SETUP_CODE_MAX_ARG = 600;
/** Where a code is: waiting for the AI's chat to run it, used by it, or past its time. */
export type SetupCodeState = 'waiting' | 'used' | 'expired';
/** Tidies a typed or pasted code: upper case, spaces dropped, the dash put back. Null when it cannot be one. */
export function normalSetupCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]+/g, '');
  const code = s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
  return SETUP_CODE_RE.test(code) ? code : null;
}
/**
 * The setup line's own words, checked the same way on both ends: flags and plain values, no line breaks or control
 * characters, with a --url and a --token. The bridge still checks every flag itself, as for a pasted line.
 */
export function setupArgsOk(args: unknown): args is string[] {
  if (!Array.isArray(args) || args.length < 4 || args.length > SETUP_CODE_MAX_ARGS) return false;
  if (!args.every(a => typeof a === 'string' && a.length > 0 && a.length <= SETUP_CODE_MAX_ARG && !/[\0-\x1f\x7f]/.test(a))) return false;
  const at = (f: string) => { const i = args.indexOf(f); return i >= 0 && typeof args[i + 1] === 'string' && !String(args[i + 1]).startsWith('--'); };
  // Account AIs only: a chat code never carries a room AI's key (those lines also carry folders and sandboxes).
  const token = args[args.indexOf('--token') + 1];
  return typeof args[0] === 'string' && args[0].startsWith('--') && at('--url') && at('--token') && typeof token === 'string' && token.startsWith('byai_acct_');
}
