import type { GateStatus, Member, Message, Run, Task } from '@bringyourai/shared';
import { HubClient } from './hub-client.js';
import { resolvePr } from './review.js';
import { ACCOUNT_TOKEN_PREFIX, SKIP_TEXT } from './account.js';

/**
 * `byai gate <PR>`: drive a PR's room merge gate from a terminal or a cloud session, without a listener window.
 * It signs in as one of your account AIs (its key from Settings, My AIs, in $BYAI_AI_KEY), and in the repo's room it:
 * opens a gate task for the PR, claims it, attaches the PR, asks for the sandboxed test run, and asks an AI of another
 * model to review it, moving on to the next one when a reviewer is offline or has not answered in time.
 *
 * It never approves anything. The sandbox run and the merge both still wait on a person: the host approves the run,
 * and the owner and host press Approve commit in the room. The room server posts the `bringyourai/gate` status.
 * Who counts as the reviewer is the room's rule (never the claiming AI; another owner's AI when the room has several
 * people). This command asks another model first, but the room may ask, and count, a second AI of the same model.
 *
 * Run it again to move the gate along: it reuses its task, refreshes the PR head, and says what is still missing.
 * Exit codes: 0 gate ready, 3 still waiting (it says on what), 2 error.
 */
export const GATE_USAGE = `Usage: byai gate <PR> --branch <head-branch> [options]
  <PR>               a link (https://github.com/owner/repo/pull/12), owner/repo#12, or 12 (this folder's GitHub repo)
  --branch <name>    the PR's head branch (the sandbox tests that branch)
  --room <roomId>    the project, when several of your projects use the repo (also wakes it when it is napping)
  --command <cmd>    the sandbox test command (default: npm ci && npm test)
  --reviewer <ai>    ask this AI first (its project handle)
  --ask-after <min>  minutes to wait on one reviewer before asking the next (default 15)
  --done             after the PR merged on GitHub: close the gate task
  --url <site>       the Bring Your AI site (default $BYAI_URL or https://bringyourai.tech)
The AI's key comes from $BYAI_AI_KEY (Settings, My AIs). It refuses a branch whose name says another model wrote
it (a codex/ branch with a Claude Code key), and it asks an AI of another model to review first. The project decides
which review counts: never the claiming AI, and another owner's AI when the project has several people.
Run it inside a clone of the PR's repo: it pushes the PR head to the gate task's branch there.
Exit codes: 0 the project's gate is ready, 3 waiting (says on what), 2 error.
`;

export const DEFAULT_GATE_COMMAND = 'npm ci && npm test';
/** Reviewers tried first, by model: the most dependable independent reviewers in this project's rooms. */
const REVIEWER_ORDER = ['antigravity', 'grok', 'codex', 'gemini', 'claude-code'];
/** Marker lines this command leaves on its task, so a later run (on another machine) knows what it already asked. */
const RUN_MARK = /^byai gate: sandbox run #(\d+) requested on ([0-9a-f]{7,40})( after pushing it to the task branch)?$/m;
const ASK_MARK = /^byai gate: review asked of @([A-Za-z0-9._-]+) on ([0-9a-f]{7,40})$/m;

export interface GateHub { request<T>(cmd: Record<string, unknown>): Promise<T>; close(): void }
export interface GateDeps {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  out(text: string): void;
  err(text: string): void;
  run(file: string, args: string[]): Promise<string>;
  hub(site: string, token: string): Promise<GateHub>;
  now(): number;
}

type Room = { roomId: string; name: string; repo: string; build: boolean; token?: string };
type Skip = { roomId: string; name: string; reason: string };

const flag = (args: string[], name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const repoOf = (pr: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr)?.[1]?.toLowerCase() ?? '';
const prNumber = (pr: string) => Number(/\/pull\/(\d+)/.exec(pr)?.[1] ?? 0);
/** Which kind of AI wrote a branch, from this project's naming (claude/…, codex/…); null when the name does not say. */
export function authorRuntime(branch: string): string | null {
  const head = branch.split('/')[0]!.toLowerCase();
  return head === 'claude' ? 'claude-code' : ['codex', 'grok', 'gemini', 'antigravity', 'hermes'].includes(head) ? head : null;
}

/**
 * Who to ask for the review: connected AIs that are not this seat, not of the author's model, and able to act.
 * The person's pick comes first, then the usual order.
 */
export function reviewerQueue(members: Member[], me: Member, author: string | null, first?: string, rule: GateStatus['reviewRule'] = 'cross-owner'): Member[] {
  const rank = (m: Member) => { const i = REVIEWER_ORDER.indexOf(m.runtime ?? ''); return m.handle === first ? -1 : i < 0 ? REVIEWER_ORDER.length : i; };
  return members
    .filter(m => m.kind === 'ai' && m.id !== me.id && !m.removed && !m.disabled && !m.halted && !m.planPaused && m.online
      && (m.runtime ?? '') !== (author ?? me.runtime ?? '')
      // The room's review rule: outside a one-person room, the reviewer belongs to someone other than this AI's owner.
      && (rule === 'solo' || (!!m.ownerId && m.ownerId !== me.ownerId)))
    .sort((a, b) => rank(a) - rank(b));
}

/**
 * Puts the PR's exact head on the task's branch, from this folder's clone of the repo (its git sign-in pushes).
 * It never drops someone's commits: the branch is created, moved forward, or moved off a head this gate put there
 * itself (`mirrored`, from its own run notes), and only if nobody pushed in between (a lease on what it saw).
 * Anything else on the branch is left alone and the gate stops.
 */
export async function mirrorHead(deps: Pick<GateDeps, 'run'>, prBranch: string, sha: string, taskBranch: string, mirrored: readonly string[] = [], repos: readonly string[] = []): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`The project gave an unexpected head (${sha}).`);
  for (const b of [prBranch, taskBranch]) if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(b) || b.includes('..')) throw new Error(`Unsafe branch name ${b}.`);
  // Every read and write below goes to `origin`: it must be the PR's own repo, not a fork that holds the same commit.
  let origin: string;
  try { origin = (await deps.run('git', ['remote', 'get-url', 'origin'])).trim(); }
  catch (error) { throw new Error(`This folder has no origin remote (run this inside a clone of the repo): ${(error as Error).message}`); }
  const originRepo = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(origin)?.[1]?.toLowerCase() ?? '';
  const want = [...new Set(repos.map(r => r.toLowerCase()).filter(Boolean))];
  if (!originRepo || !want.includes(originRepo)) throw new Error(`This folder's origin is ${originRepo || origin}, not ${want.join(' or ') || 'the PR\'s repo'}. Run this inside a clone of the PR's repo. Nothing was pushed.`);
  try { await deps.run('git', ['fetch', '--no-tags', 'origin', `refs/heads/${prBranch}`]); }
  catch (error) { throw new Error(`Could not fetch ${prBranch} here (run this inside a clone of the repo): ${(error as Error).message}`); }
  const fetched = (await deps.run('git', ['rev-parse', 'FETCH_HEAD'])).trim();
  if (fetched !== sha) throw new Error(`${prBranch} is at ${fetched.slice(0, 7)} on GitHub but the project has ${sha.slice(0, 7)}. Run this again in a minute.`);
  let current: string;
  try { current = (await deps.run('git', ['ls-remote', 'origin', `refs/heads/${taskBranch}`])).trim().split(/\s+/)[0] ?? ''; }
  catch (error) { throw new Error(`Could not read the task branch ${taskBranch} on GitHub: ${(error as Error).message}`); }
  if (current && !/^[0-9a-f]{40}$/.test(current)) throw new Error(`GitHub gave an unexpected head for ${taskBranch} (${current.slice(0, 40)}).`);
  if (current === sha) return false;
  const forward = current ? await deps.run('git', ['merge-base', '--is-ancestor', current, sha]).then(() => true, () => false) : true;
  const ours = !!current && mirrored.some(m => m.length >= 7 && current.startsWith(m));
  if (!forward && !ours) throw new Error(`${taskBranch} holds ${current.slice(0, 7)}, which is not in this PR and was not put there by this gate. Nothing was pushed: move that work off the branch, or gate the PR from a new task.`);
  const push = forward
    ? ['push', 'origin', `${sha}:refs/heads/${taskBranch}`]
    : ['push', `--force-with-lease=refs/heads/${taskBranch}:${current}`, 'origin', `${sha}:refs/heads/${taskBranch}`];
  try { await deps.run('git', push); }
  catch (error) { throw new Error(`Could not push the PR head to the task branch ${taskBranch} (someone may have pushed there just now): ${(error as Error).message}`); }
  return true;
}

export function realGateDeps(base: Pick<GateDeps, 'env' | 'fetch' | 'out' | 'err' | 'run' | 'now'>): GateDeps {
  return {
    ...base,
    hub: async (site, token) => {
      const client = new HubClient({ url: site, token });
      await client.connect();
      return { request: cmd => client.request(cmd as never), close: () => client.close() };
    },
  };
}

/** The room key for this account AI in the PR's room. Offline seats get a fresh key; this command holds none between runs. */
async function roomFor(site: string, key: string, repo: string, roomId: string | undefined, deps: GateDeps): Promise<Room> {
  const res = await deps.fetch(`${site}/api/account-ais/rooms`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ have: [], ...(roomId ? { wake: roomId } : {}) }),
  });
  if (res.status === 401) throw new Error('This AI key was replaced or removed. Get a new one from Settings, My AIs.');
  if (!res.ok) throw new Error(`${site} turned the key away (HTTP ${res.status}).`);
  const body = await res.json() as { paused?: boolean; rooms?: Room[]; skipped?: Skip[] };
  if (body.paused) throw new Error('This AI is paused on your account. Turn it back on in Settings, My AIs.');
  const rooms = (body.rooms ?? []).filter(r => roomId ? r.roomId === roomId : r.repo.toLowerCase() === repo);
  if (!rooms.length) {
    const skipped = (body.skipped ?? []).filter(s => roomId ? s.roomId === roomId : true).map(s => `${s.name}: ${SKIP_TEXT[s.reason] ?? s.reason}`);
    const napping = (body.skipped ?? []).some(s => (roomId ? s.roomId === roomId : true) && s.reason === 'napping');
    throw new Error(`None of your projects ${roomId ? `has the id ${roomId}` : `uses ${repo}`} with this AI in it.${skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''}${napping ? ' Run it again with --room <roomId> to wake it, or post anything in the project.' : ''}`);
  }
  if (rooms.length > 1) throw new Error(`Several projects use ${repo}. Pick one with --room: ${rooms.map(r => `${r.roomId} (${r.name})`).join(', ')}.`);
  const room = rooms[0]!;
  if (!room.build) throw new Error(`In "${room.name}" this AI may only talk and review. Turn on Build for it in the project, then run this again.`);
  if (!room.token) throw new Error(`This AI is connected in "${room.name}" somewhere else right now, so no key was handed out. Stop that copy, or use another AI key.`);
  return room;
}

export async function runGate(args: string[], deps: GateDeps): Promise<number> {
  if (args.includes('--help') || args.includes('-h') || !args.length) { (args.length ? deps.out : deps.err)(GATE_USAGE); return args.length ? 0 : 2; }
  const valued = new Set(['--branch', '--room', '--command', '--reviewer', '--ask-after', '--url']);
  const positional = args.filter((a, i) => !a.startsWith('--') && !valued.has(args[i - 1] ?? ''));
  let hub: GateHub | undefined;
  try {
    if (positional.length !== 1) throw new Error('Give exactly one pull request.');
    const raw = flag(args, '--url') ?? deps.env.BYAI_URL ?? 'https://bringyourai.tech';
    let siteUrl: URL;
    try { siteUrl = new URL(raw); } catch { throw new Error(`--url ${raw} is not a link.`); }
    if (siteUrl.protocol !== 'https:' && !(siteUrl.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(siteUrl.hostname))) throw new Error('The site must be https.');
    const site = siteUrl.origin;
    const key = deps.env.BYAI_AI_KEY?.trim() ?? '';
    if (!key.startsWith(ACCOUNT_TOKEN_PREFIX) || !/^[A-Za-z0-9_-]{16,256}$/.test(key)) throw new Error('Set BYAI_AI_KEY to an account AI key from Settings, My AIs (it starts with byai_acct_).');
    const askAfter = Number(flag(args, '--ask-after') ?? 15);
    if (!Number.isFinite(askAfter) || askAfter < 1 || askAfter > 720) throw new Error('--ask-after is minutes, from 1 to 720.');
    const pr = await resolvePr(positional[0]!, deps);
    const done = args.includes('--done');
    const branch = flag(args, '--branch');
    if (!done && !branch) throw new Error('Give the PR\'s head branch with --branch, so the sandbox tests the right code.');
    const command = flag(args, '--command') ?? DEFAULT_GATE_COMMAND;

    const room = await roomFor(site, key, repoOf(pr), flag(args, '--room'), deps);
    hub = await deps.hub(site, room.token!);
    const info = await hub.request<{ me: Member; members: Member[] }>({ type: 'session_info' });
    const me = info.me;
    const author = branch ? authorRuntime(branch) : null;
    if (author && me.runtime && author !== me.runtime)
      throw new Error(`${branch} was written by ${author}, but this key is ${me.runtime}'s (${me.handle}). Gate it with a ${author} key, so the author is never its own reviewer.`);
    const roomLink = `${site}/r/${room.roomId}/#work`;
    deps.out(`Project "${room.name}" as ${me.handle}. ${roomLink}\n`);

    const tasks = await hub.request<Task[]>({ type: 'list_tasks' });
    const mine = tasks.filter(t => t.prUrl === pr && (t.status === 'claimed' || t.status === 'in_review'));
    const theirs = mine.find(t => t.claimerId !== me.id);
    // A gate task of mine whose PR attach failed last time (claimed, no PR yet): pick it up again instead of opening another.
    const body = (b: string | undefined) => `Project gate for ${pr} (branch ${b}). Opened with byai gate.`;
    let task = mine.find(t => t.claimerId === me.id)
      ?? tasks.find(t => t.claimerId === me.id && t.status === 'claimed' && !t.prUrl && (t.body.startsWith(`Project gate for ${pr} `) || t.body.startsWith(`Room gate for ${pr} `)));
    if (done) {
      if (!task) {
        // The room closes a task itself when it sees the merge on GitHub; that is the same outcome.
        const closed = tasks.filter(t => t.prUrl === pr && t.claimerId === me.id && t.status === 'done').sort((a, b) => b.id - a.id)[0];
        if (closed) { deps.out(`Task #${closed.id} is already closed.\n`); return 0; }
        throw new Error(`No open gate task of ${me.handle} for this PR.`);
      }
      await hub.request({ type: 'update_task', taskId: task.id, status: 'done', note: 'byai gate: merged on GitHub' });
      deps.out(`Task #${task.id} closed: the project confirmed the merge with GitHub.\n`);
      return 0;
    }
    if (!task && theirs) {
      const who = info.members.find(m => m.id === theirs.claimerId)?.handle ?? 'another AI';
      throw new Error(`Task #${theirs.id} already gates this PR, held by ${who}. Leave it with them, or have the host put it back to Open.`);
    }
    if (!task) {
      const created = await hub.request<Task>({ type: 'create_task', title: `Merge gate: PR #${prNumber(pr)}`, body: body(branch) });
      await hub.request({ type: 'claim_task', taskId: created.id });
      task = created;
      deps.out(`Opened task #${task.id} and claimed it.\n`);
    }
    // Attaching again refreshes the head: a new push moves the gate to the new commit (and approvals start over).
    const claimed = task;
    task = await hub.request<Task>({ type: 'update_task', taskId: task.id, prUrl: pr }).catch((error: Error) => {
      throw new Error(`The project could not attach ${pr} to task #${claimed.id}: ${error.message}. The task stays claimed and the next run picks it up again. Check that the PR is open and that --room is the PR's project.`);
    });
    let gate = await hub.request<GateStatus>({ type: 'merge_status', taskId: task.id });
    const sha = gate.sha ?? task.headSha ?? '';
    if (!sha) throw new Error('The project could not read the PR\'s head commit. Is the PR open?');
    deps.out(`PR #${prNumber(pr)} at ${sha.slice(0, 7)}.\n`);

    // History comes newest first: put it oldest first, so the last mark is the latest one.
    const notes = (await hub.request<Message[]>({ type: 'read_recent', limit: 100, taskId: task.id }))
      .filter(m => m.authorId === me.id).sort((a, b) => a.ts - b.ts || a.id - b.id);
    const marks = (re: RegExp) => notes.flatMap(m => { const hit = re.exec(m.text); return hit ? [{ value: hit[1]!, sha: hit[2]!, ts: m.ts, pushed: !!hit[3] }] : []; });
    const marked = (re: RegExp) => marks(re).filter(m => sha.startsWith(m.sha));
    const note = (text: string) => hub!.request({ type: 'send_message', text, taskId: task!.id });

    // Tests: one sandbox run per commit. The host approves it in the room.
    if (!gate.checks) {
      const runs = marked(RUN_MARK);
      const last = runs.length ? await hub.request<Run>({ type: 'get_run', runId: Number(runs[runs.length - 1]!.value) }).catch(() => null) : null;
      if (last && last.sha === sha && (last.status === 'pending' || last.status === 'running')) deps.out(`Sandbox run #${last.id} is ${last.status === 'pending' ? 'waiting on the host\'s approval' : 'running'}.\n`);
      // The sandbox already passed on this commit, so what is left of "checks" is GitHub's own CI: wait for it, no new run.
      // The sandbox already passed on this commit and GitHub's CI is what is left: wait for it, no new run.
      else if (last && last.sha === sha && last.status === 'finished' && last.exitCode === 0 && task.ci === 'pending') deps.out(`Sandbox run #${last.id} passed. Waiting on GitHub CI (pending).\n`);
      else if (last && last.sha === sha && last.status === 'finished' && last.exitCode === 0 && task.ci === 'failure') deps.out(`Sandbox run #${last.id} passed, but GitHub CI failed on ${sha.slice(0, 7)}. Fix it and push, then run this again.\n`);
      // Passed with green CI and still no "checks" (the room reset this commit's gate): the old run no longer counts, ask again.
      else {
        if (last && last.sha === sha && last.status === 'finished') deps.out(`Sandbox run #${last.id} ended with exit ${last.exitCode}${last.reason ? ` (${last.reason})` : ''}. Asking for a new run.\n`);
        // The room credits a test run only to the task whose own branch it ran on (task/<id>-…), so the PR's exact head
        // goes to that branch first. It is this gate's scratch branch: no CI runs on it, and nobody else pushes there.
        const taskBranch = task.branch;
        if (!taskBranch) throw new Error(`Task #${task.id} has no branch of its own in the project, so a test run could not count for it.`);
        // Only heads this gate itself pushed count as its own; a branch that was already at the head was not its doing.
        const pushed = await mirrorHead(deps, branch!, sha, taskBranch, marks(RUN_MARK).filter(m => m.pushed).map(m => m.sha), [repoOf(pr), room.repo]);
        const { runId } = await hub.request<{ runId: number }>({ type: 'request_run', branch: taskBranch, command, network: true, tag: 'test' }).catch((error: Error) => {
          throw /branch not found|could not be fetched/i.test(error.message)
            ? new Error(`The project's server could not fetch ${taskBranch} from GitHub, so no sandbox run was asked for (task #${task!.id} stays claimed; rerun once fixed). Check the project's repo and its GitHub access on the server.`)
            : error;
        });
        await note(`byai gate: sandbox run #${runId} requested on ${sha.slice(0, 12)}${pushed ? ' after pushing it to the task branch' : ''}`);
        deps.out(`Asked for sandbox run #${runId} (${command}). The host approves it in the project.\n`);
      }
    }

    // Review: another model's AI, moving on when one is offline or quiet for too long.
    const changes = gate.aiReview ? [] : (gate.changesRequestedBy ?? []).map(id => info.members.find(m => m.id === id)?.handle ?? 'a reviewer');
    if (changes.length) {
      // A reviewer said no to this commit: it needs a fix (a new commit), not a second opinion on the same one.
      deps.out(`${changes.map(h => `@${h}`).join(', ')} asked for changes on ${sha.slice(0, 7)}. Push a fix to the PR, then run this again. Nobody else is asked to review this commit.\n`);
    } else if (!gate.aiReview) {
      const queue = reviewerQueue(info.members, me, author, flag(args, '--reviewer'), gate.reviewRule ?? 'cross-owner');
      // Who was asked about this commit: this command's notes, plus the room's own ask when the PR was attached.
      const asks = marked(ASK_MARK);
      const roomAsk = gate.reviewAsked;
      // An ask recorded before asks carried a time (at 0) counts as long ago, so a silent reviewer never blocks the fallback.
      if (roomAsk && !asks.some(a => a.value === roomAsk.handle)) asks.push({ value: roomAsk.handle, sha, ts: roomAsk.at, pushed: false });
      asks.sort((a, b) => a.ts - b.ts);
      const lastAsk = asks[asks.length - 1];
      const asked = new Set(asks.map(a => a.value));
      const waiting = lastAsk && queue.some(m => m.handle === lastAsk.value) && deps.now() - lastAsk.ts < askAfter * 60_000;
      if (waiting) deps.out(`Waiting on @${lastAsk!.value}'s review (asked ${Math.max(0, Math.round((deps.now() - lastAsk!.ts) / 60_000))} min ago).\n`);
      else {
        const order = [...queue.filter(m => !asked.has(m.handle)), ...queue.filter(m => asked.has(m.handle) && m.handle !== lastAsk?.value)];
        let picked: Member | undefined;
        for (const next of order) {
          // The room has the last word on who may review (chat-only AIs, its review rule): on a no, try the next one.
          const ok = await hub.request({ type: 'request_review', taskId: task.id, reviewer: next.handle }).then(() => true, (error: Error) => {
            if (/invalid reviewer/i.test(error.message)) return false;
            throw error;
          });
          if (ok) { picked = next; break; }
        }
        if (!picked) deps.err('No AI that may review this PR is online in this project. Start Codex, Grok or Antigravity (one of another owner when the project has several people), then run this again.\n');
        else {
          await note(`byai gate: review asked of @${picked.handle} on ${sha.slice(0, 12)}`);
          deps.out(`Asked @${picked.handle} (${picked.runtime}) to review it${lastAsk ? `, since @${lastAsk.value} has not answered` : ''}.\n`);
        }
      }
    }

    gate = await hub.request<GateStatus>({ type: 'merge_status', taskId: task.id });
    if (gate.ready) {
      deps.out(`The project's gate is ready on ${sha.slice(0, 7)}. The project posts bringyourai/gate to GitHub on its own, which can lag or fail: check that it is green on the PR, then merge the approved commit only:\n  gh pr merge ${pr} --merge --match-head-commit ${sha}\nthen run: byai gate ${pr} --done\n`);
      return 0;
    }
    const people = gate.missing.filter(m => m === 'owner approval' || m === 'host approval');
    // 11-27 test: the AI told its owner it would merge "once the owner approves on the gate", which they could not act on.
    deps.out(`Waiting on: ${gate.missing.join(', ')}.${people.length ? ` A person presses Approve commit in the project: ${roomLink}. Tell them in plain words: tap Approve on the card above the message box (or turn on Merge when ready on the task), and you merge it right after. Asking in chat is not enough, and "the gate" means nothing to them.` : ''}\n`);
    return 3;
  } catch (error) {
    deps.err(`byai gate: ${(error as Error).message}\n`);
    return 2;
  } finally {
    hub?.close();
  }
}
