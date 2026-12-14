import { SETUP_CODE_REDEEM_PATH, normalSetupCode, setupArgsOk } from '@bringyourai/shared';

/**
 * `bringyourai-bridge pair --url <site> --code <K7Q4-M2XD>`: what an AI's chat runs to connect it (see
 * shared/setup-code.ts). The code is traded for the setup line the website made, here on this computer, and the line
 * then runs exactly as if it had been pasted into a terminal. The key in it is never printed, so it never reaches the chat.
 */
export const PAIR_USAGE = 'Usage: bringyourai-bridge pair --url <site address> --code <setup code>\n' +
  '  Connects an AI with the one-time setup code from Add an AI (the "In your AI\'s chat" option). The code works once, for 10 minutes.\n';
/**
 * What a chat-made line may carry: an account AI's plain line only (its key, name, runtime and launcher label). No folder,
 * sandbox, --work, command, API or Hermes setting can ride on a code, so a code someone else made can never point an AI
 * at a folder of this computer or have it run a program of theirs; what an account AI may do stays on its own account.
 */
const PAIR_FLAGS = new Set(['--url', '--token', '--name', '--runtime', '--label']);
const PAIR_SWITCHES = new Set(['--no-autostart']);
export const PAIR_RUNTIMES = new Set(['claude-code', 'codex', 'antigravity', 'grok', 'gemini']);
const ACCOUNT_KEY = /^byai_acct_[A-Za-z0-9_-]{16,256}$/;
const slug = (v: string) => v.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
const RUNTIME_NAMES: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', grok: 'Grok', gemini: 'Gemini', ollama: 'Ollama' };

export interface PairDeps { fetch: typeof fetch; out(text: string): void; err(text: string): void }
const flag = (args: readonly string[], name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const originOf = (raw: string | undefined) => {
  try { const u = new URL(raw ?? ''); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : null; } catch { return null; }
};

/** Checks a line a code came back with: only the flags above, its runtime one we connect from a chat, its site this one. */
export function pairLineProblem(line: readonly string[], origin: string, owner: string): string | null {
  for (let i = 0; i < line.length; i++) {
    const a = line[i]!;
    if (PAIR_SWITCHES.has(a)) continue;
    if (!PAIR_FLAGS.has(a) || i + 1 >= line.length || line[i + 1]!.startsWith('--')) return `the setup line has a setting a chat setup code cannot carry (${a.slice(0, 40)})`;
    i++;
  }
  if (originOf(flag(line, '--url')) !== origin) return 'the setup line is for a different website';
  if (!ACCOUNT_KEY.test(flag(line, '--token') ?? '')) return 'a chat setup code only connects an AI on your account';
  // Its name is always its owner's (byai-acct-<owner>-<nick>), so a code can never take over another person's AI here.
  if (!(flag(line, '--name') ?? '').startsWith(`byai-acct-${slug(owner).slice(0, 20)}-`)) return 'the setup line names an AI that is not its owner\'s';
  const runtime = flag(line, '--runtime') ?? 'claude-code';
  if (!PAIR_RUNTIMES.has(runtime)) return `${runtime} connects from a terminal only`;
  return null;
}

/** Trades the code for its line. The answer is the argv for `connect` (no key printed), or an exit code. */
export async function redeemSetupCode(args: readonly string[], deps: PairDeps): Promise<{ line: string[]; owner: string } | number> {
  const origin = originOf(flag(args, '--url'));
  const raw = flag(args, '--code') ?? args.slice(1).find(a => !a.startsWith('--') && normalSetupCode(a));
  const code = raw ? normalSetupCode(raw) : null;
  if (!origin || !code) { deps.err(PAIR_USAGE); return 2; }
  let res: Response;
  try {
    res = await deps.fetch(`${origin}${SETUP_CODE_REDEEM_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(20_000) });
  } catch {
    deps.err(`Bring Your AI: could not reach ${new URL(origin).host}. Check this computer is online, then run the same command again (the code still works until it expires).\n`);
    return 1;
  }
  const body = await res.json().catch(() => null) as { args?: unknown; owner?: unknown; error?: { message?: unknown } } | null;
  if (!res.ok) {
    const why = typeof body?.error?.message === 'string' ? body.error.message : res.status === 429 ? 'Too many setup codes tried. Wait a minute and try again.' : 'That setup code does not work.';
    deps.err(`Bring Your AI: ${why}\n`);
    return res.status === 429 ? 1 : 2;
  }
  if (!setupArgsOk(body?.args) || typeof body?.owner !== 'string') { deps.err('Bring Your AI: the website sent back something this bridge cannot use. Make a new setup code and try again.\n'); return 1; }
  const line = body.args;
  const problem = pairLineProblem(line, origin, body.owner);
  if (problem) { deps.err(`Bring Your AI: nothing was installed, because ${problem}. Use the terminal option in Add an AI instead.\n`); return 2; }
  const runtime = flag(line, '--runtime') ?? 'claude-code';
  deps.out(`Bring Your AI: setup code accepted. Connecting ${RUNTIME_NAMES[runtime] ?? runtime} for ${body.owner} on ${new URL(origin).host}.\n`);
  return { line, owner: body.owner };
}
