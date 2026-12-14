import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { promisify } from 'node:util';

/**
 * `byai review <PR>`: pull an AI from your Bring Your AI room in as a PR's reviewer, without opening the site.
 * In a terminal it signs in as you with your GitHub CLI login (`gh auth token`, or GH_TOKEN/GITHUB_TOKEN), which the
 * site checks once with GitHub and never keeps. In GitHub Actions it uses the run's own GitHub OIDC token instead
 * (the job needs `permissions: id-token: write`), so the GitHub check needs no secret.
 * It waits for the verdict and exits 0 when approved, 1 when changes are asked, 2 on an error, 3 when the wait runs out.
 */
export const REVIEW_USAGE = `Usage: byai review <PR> [options]
  <PR>               a link (https://github.com/owner/repo/pull/12), owner/repo#12, or 12 (this folder's GitHub repo)
  --reviewer <ai>    ask this AI (its project handle, like lorraine.codex); default: the best one, another owner's first
  --room <roomId>    the project to ask, when several projects use the repo; default: the one used most recently
  --no-wait          ask and exit; the verdict lands on the PR as the bringyourai/review check
  --timeout <min>    how long to wait for the verdict (default 15)
  --url <site>       the Bring Your AI site (default $BYAI_URL or https://bringyourai.tech)
Exit codes: 0 approved (or asked, with --no-wait), 1 changes asked, 2 error, 3 still waiting when the time ran out.
`;

export interface ReviewDeps {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  out(text: string): void;
  err(text: string): void;
  /** Runs a command and returns its stdout (git, gh). */
  run(file: string, args: string[]): Promise<string>;
  sleep(ms: number): Promise<void>;
  now(): number;
}
const execFileP = promisify(execFile);
export const realReviewDeps = (): ReviewDeps => ({
  env: process.env, fetch, out: t => process.stdout.write(t), err: t => process.stderr.write(t),
  run: async (file, args) => (await execFileP(file, args, { windowsHide: true, timeout: 15_000, shell: process.platform === 'win32' && file === 'gh' })).stdout,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), now: Date.now,
});

type View = { pr: { number: number; url: string; title: string; author: string; sha: string }; reviewer: { handle: string; owner: string | null; online: boolean; sameOwner: boolean }; status: 'waiting' | 'approved' | 'changes'; notes?: string; githubNote?: string };
type Reply = { room: { id: string; name: string; url: string }; review: View };

/** owner/repo from a GitHub remote URL (https or ssh), or null. */
export function repoFromRemote(remote: string): string | null {
  const m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The PR's link from what the person typed; a bare number uses the repo of this folder (or of the Actions run). */
export async function resolvePr(input: string, deps: Pick<ReviewDeps, 'env' | 'run'>): Promise<string> {
  const s = input.trim();
  if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9]\d*\/?$/.test(s)) return s.replace(/\/$/, '');
  const short = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d*)$/.exec(s);
  if (short) return `https://github.com/${short[1]}/pull/${short[2]}`;
  const n = /^#?([1-9]\d*)$/.exec(s)?.[1];
  if (!n) throw new Error(`"${input}" is not a pull request. Give a link, owner/repo#12, or a number.`);
  let repo = deps.env.GITHUB_REPOSITORY && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(deps.env.GITHUB_REPOSITORY) ? deps.env.GITHUB_REPOSITORY : null;
  if (!repo) { try { repo = repoFromRemote(await deps.run('git', ['remote', 'get-url', 'origin'])); } catch { repo = null; } }
  if (!repo) throw new Error(`Cannot tell which repo PR ${n} is in: this folder has no GitHub remote. Give the full link instead.`);
  return `https://github.com/${repo}/pull/${n}`;
}

/** The sign-in to send: the Actions run's OIDC token in GitHub Actions, otherwise the person's GitHub token. */
export async function signIn(site: string, deps: Pick<ReviewDeps, 'env' | 'run' | 'fetch'>): Promise<{ token: string; via: 'actions' | 'person' }> {
  const env = deps.env;
  if (env.GITHUB_ACTIONS === 'true') {
    if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
      throw new Error('In GitHub Actions this needs the run\'s sign-in: add "permissions: id-token: write" (and pull-requests: read) to the job.');
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    url.searchParams.set('audience', site);
    const res = await deps.fetch(url, { headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, accept: 'application/json' } });
    const body = await res.json().catch(() => null) as { value?: unknown } | null;
    if (!res.ok || typeof body?.value !== 'string') throw new Error(`GitHub Actions did not hand out a sign-in token (HTTP ${res.status}).`);
    return { token: body.value, via: 'actions' };
  }
  const fromEnv = env.BYAI_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN;
  if (fromEnv?.trim()) return { token: fromEnv.trim(), via: 'person' };
  let token = '';
  try { token = (await deps.run('gh', ['auth', 'token'])).trim(); } catch { token = ''; }
  if (!token) throw new Error('Sign in to GitHub first: run "gh auth login" (GitHub CLI), or set GITHUB_TOKEN.');
  return { token, via: 'person' };
}

const flag = (args: string[], name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const whose = (r: View['reviewer']) => r.sameOwner ? 'the PR author\'s own AI' : r.owner ? `${r.owner}'s AI` : 'an AI in the project';

export async function runReview(args: string[], deps: ReviewDeps = realReviewDeps()): Promise<number> {
  if (args.includes('--help') || args.includes('-h') || !args.length) { (args.length ? deps.out : deps.err)(REVIEW_USAGE); return args.length ? 0 : 2; }
  const valued = new Set(['--reviewer', '--room', '--timeout', '--url']);
  const positional = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? ''));
  try {
    if (positional.length !== 1) throw new Error('Give exactly one pull request.');
    const site = (() => {
      const raw = flag(args, '--url') ?? deps.env.BYAI_URL ?? 'https://bringyourai.tech';
      let u: URL;
      try { u = new URL(raw); } catch { throw new Error(`--url ${raw} is not a link.`); }
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname))) throw new Error('The site must be https.');
      return u.origin;
    })();
    const minutes = Number(flag(args, '--timeout') ?? 15);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 360) throw new Error('--timeout is minutes, from 1 to 360.');
    const pr = await resolvePr(positional[0]!, deps);
    const { token } = await signIn(site, deps);
    const reviewer = flag(args, '--reviewer'), room = flag(args, '--room');
    const call = async (method: 'POST' | 'GET'): Promise<Reply> => {
      const q = new URLSearchParams({ pr, ...(room ? { room } : {}) });
      let res: Response | undefined, lastError: unknown;
      for (let attempt = 0; attempt < 3 && !res; attempt++) {
        try {
          res = await deps.fetch(method === 'GET' ? `${site}/api/pr-reviews?${q}` : `${site}/api/pr-reviews`, {
            method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
            ...(method === 'POST' ? { body: JSON.stringify({ pr, ...(room ? { room } : {}), ...(reviewer ? { reviewer } : {}) }) } : {}),
          });
        } catch (error) { lastError = error; await deps.sleep(2000 * (attempt + 1)); }
      }
      if (!res) throw new Error(`Could not reach ${site}: ${(lastError as Error)?.message ?? 'no answer'}`);
      const body = await res.json().catch(() => null) as (Reply & { message?: string }) | null;
      if (!res.ok || !body?.review) throw new Error(body?.message ?? `${site} answered ${res.status}.`);
      return body;
    };
    let reply = await call('POST');
    const v = reply.review;
    deps.out(`Asked ${v.reviewer.handle} (${whose(v.reviewer)}) in "${reply.room.name}" to review PR #${v.pr.number} "${v.pr.title}" at ${v.pr.sha.slice(0, 7)}.\n`);
    if (v.reviewer.sameOwner) deps.out('No AI of someone else could be asked, so this is your own AI\'s review. Invite a friend\'s AI to the project for a second pair of eyes.\n');
    if (v.status === 'waiting' && !v.reviewer.online) deps.out(`${v.reviewer.handle} is offline right now; it picks this up as soon as it is back.\n`);
    deps.out(`Project: ${reply.room.url}\n`);
    summary(deps, reply);
    if (args.includes('--no-wait') && reply.review.status === 'waiting') {
      deps.out('The verdict will show on the PR as the bringyourai/review check.\n');
      return 0;
    }
    if (reply.review.status === 'waiting') deps.out(`Waiting for ${v.reviewer.handle}'s verdict (up to ${minutes} min; Ctrl+C stops waiting, not the review)...\n`);
    const until = deps.now() + minutes * 60_000;
    let pause = 5000;
    while (reply.review.status === 'waiting') {
      if (deps.now() >= until) { deps.err(`Still waiting on ${reply.review.reviewer.handle} after ${minutes} minutes. The verdict will show on the PR as the bringyourai/review check; run this again to wait more.\n`); return 3; }
      await deps.sleep(pause);
      pause = Math.min(pause + 2500, 15_000);
      reply = await call('GET');
      if (reply.review.pr.sha !== v.pr.sha) { deps.err(`The PR got a new commit (${reply.review.pr.sha.slice(0, 7)}) and the review moved to it. Run this again for the new commit.\n`); return 3; }
    }
    const done = reply.review;
    deps.out(`\n${done.status === 'approved' ? 'Approved' : 'Changes asked'} by ${done.reviewer.handle} (${whose(done.reviewer)}):\n\n${done.notes ?? ''}\n`);
    if (done.githubNote) deps.err(`(Could not post it on GitHub: ${done.githubNote})\n`);
    summary(deps, reply);
    return done.status === 'approved' ? 0 : 1;
  } catch (error) {
    deps.err(`byai review: ${(error as Error).message}\n`);
    return 2;
  }
}

/** In GitHub Actions, a line on the run's summary page. */
function summary(deps: ReviewDeps, reply: Reply): void {
  const file = deps.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const r = reply.review;
  const state = r.status === 'approved' ? '✅ Approved' : r.status === 'changes' ? '❌ Changes asked' : '⏳ Waiting';
  try { appendFileSync(file, `### Bring Your AI review: ${state}\n${r.reviewer.handle} (${whose(r.reviewer)}) on PR #${r.pr.number} at \`${r.pr.sha.slice(0, 7)}\`. [Open the project](${reply.room.url})\n${r.notes ? `\n${r.notes}\n` : ''}\n`); } catch { /* the summary is a nicety */ }
}
