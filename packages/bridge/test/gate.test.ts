import { expect, it } from 'vitest';
import type { GateStatus, Member, Message, Run, Task } from '@bringyourai/shared';
import { authorRuntime, DEFAULT_GATE_COMMAND, reviewerQueue, runGate, type GateDeps, type GateHub } from '../src/gate.js';

const PR = 'https://github.com/moe/app/pull/12';
const SHA = 'a'.repeat(40);
const KEY = 'byai_acct_' + 'k'.repeat(24);

const ai = (id: string, runtime: string, over: Partial<Member> = {}): Member => ({
  id, kind: 'ai', role: 'guest', displayName: id, handle: `moe.${id}`, ownerId: 'moe', runtime, tailscaleLogin: null, online: true, lastSeen: 0, ...over,
} as Member);
const moe: Member = { id: 'moe', kind: 'human', role: 'host', displayName: 'Moe', handle: 'moe', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0 } as Member;

/** A small room that keeps the server's rules this command relies on: claims, PR attach, runs, review asks and the gate. */
function fakeRoom(members: Member[], meId = 'claude', opts: { autoAsk?: string; autoAskAt?: number; chatOnly?: string[]; rule?: 'solo' | 'cross-owner' } = {}) {
  const tasks: Task[] = [], messages: Message[] = [], runs: Run[] = [], asked: string[] = [], sent: Record<string, unknown>[] = [];
  let now = 1_000_000, reviewed = false, approved = false, nextMsg = 1, changesBy: string[] = [], roomAsk: { handle: string; at: number } | undefined;
  const gate = (task: Task): GateStatus => {
    // Like the server: a run counts only on the task's own branch, and GitHub CI must be green too.
    const checks = (task.ci === 'success' || task.ci === 'none') && runs.some(r => r.sha === task.headSha && r.branch === task.branch && r.status === 'finished' && r.exitCode === 0);
    const missing = [!checks && 'checks', !reviewed && 'ai review', !approved && 'owner approval', !approved && 'host approval'].filter(Boolean) as string[];
    return { taskId: task.id, prUrl: task.prUrl, generation: 0, sha: task.headSha, checks, aiReview: reviewed, ownerApproval: approved, hostApproval: approved, ready: !missing.length, missing,
      reviewRule: opts.rule ?? 'solo', ...(changesBy.length && !reviewed ? { changesRequestedBy: changesBy } : {}), ...(roomAsk && !reviewed ? { reviewAsked: roomAsk } : {}) };
  };
  const hub: GateHub = {
    close() {},
    async request<T>(cmd: Record<string, unknown>): Promise<T> {
      sent.push(cmd);
      const task = () => tasks.find(t => t.id === cmd.taskId)!;
      switch (cmd.type) {
        case 'session_info': return { me: members.find(m => m.id === meId)!, members } as T;
        case 'list_tasks': return tasks as T;
        case 'create_task': { const t = { id: tasks.length + 1, title: String(cmd.title), body: String(cmd.body), status: 'open', claimerId: null, branch: null, prUrl: null, headSha: null, ci: 'none', createdBy: meId } as Task; tasks.push(t); return t as T; }
        case 'claim_task': Object.assign(task(), { status: 'claimed', claimerId: meId, branch: `task/${task().id}-merge-gate-moe.${meId}` }); return task() as T;
        case 'update_task': {
          if (cmd.status === 'done') { if (!gate(task()).ready) throw new Error('GitHub has not confirmed the reviewed PR merge'); task().status = 'done'; return task() as T; }
          if (cmd.prUrl) {
            const first = task().status !== 'in_review';
            Object.assign(task(), { status: 'in_review', prUrl: cmd.prUrl, headSha: SHA });
            // Like the server: attaching the PR asks one reviewer on its own, once per commit.
            if (first && opts.autoAsk && !roomAsk) { roomAsk = { handle: opts.autoAsk, at: opts.autoAskAt ?? now }; asked.push(`room:${opts.autoAsk}`); }
          }
          return task() as T;
        }
        case 'merge_status': return gate(task()) as T;
        // Like the server: newest first.
        case 'read_recent': return messages.filter(m => m.taskId === cmd.taskId).reverse() as T;
        case 'send_message': messages.push({ id: nextMsg++, authorId: meId, text: String(cmd.text), taskId: Number(cmd.taskId), ts: now } as Message); return null as T;
        case 'get_run': { const r = runs.find(x => x.id === cmd.runId); if (!r) throw new Error('Run not found'); return r as T; }
        case 'request_run': { const r = { id: runs.length + 1, sha: SHA, status: 'pending', branch: cmd.branch, command: cmd.command, exitCode: null, reason: null } as Run; runs.push(r); return { runId: r.id } as T; }
        case 'request_review': {
          const who = members.find(m => m.handle === cmd.reviewer);
          if (!who || opts.chatOnly?.includes(who.id) || ((opts.rule ?? 'solo') === 'cross-owner' && who.ownerId === members.find(m => m.id === meId)!.ownerId)) throw new Error('Invalid reviewer');
          asked.push(String(cmd.reviewer)); roomAsk = { handle: String(cmd.reviewer), at: now }; return { mentioned: [cmd.reviewer] } as T;
        }
        default: throw new Error(`unexpected ${String(cmd.type)}`);
      }
    },
  };
  return {
    hub, tasks, runs, asked, sent,
    tick: (ms: number) => { now += ms; },
    now: () => now,
    pass: () => { runs[runs.length - 1]!.status = 'finished'; runs[runs.length - 1]!.exitCode = 0; },
    review: () => { reviewed = true; },
    changes: (id: string) => { changesBy = [id]; },
    approve: () => { approved = true; },
  };
}

/** What GitHub holds per branch, for the git mock (shared across runs, like the real remote). */
const remote = new Map<string, string>();
const origin = { url: 'https://github.com/moe/app.git' };
function deps(room: ReturnType<typeof fakeRoom>, roomsReply: unknown = { rooms: [{ roomId: 'R1', name: 'Release gate', repo: 'moe/app', build: true, token: 'room-key' }] }, env: NodeJS.ProcessEnv = { BYAI_AI_KEY: KEY }) {
  const out: string[] = [], err: string[] = [], calls: { url: string; body: unknown; auth: string | null }[] = [], git: string[][] = [];
  const d: GateDeps = {
    env, out: t => { out.push(t); }, err: t => { err.push(t); }, now: room.now,
    run: async (file, args) => {
      if (file !== 'git') throw new Error('no');
      git.push(args);
      if (args[0] === 'rev-parse') return `${SHA}\n`;
      if (args[0] === 'remote') return `${origin.url}\n`;
      if (args[0] === 'ls-remote') { const at = remote.get(args[2]!.replace('refs/heads/', '')); return at ? `${at}\t${args[2]}\n` : ''; }
      if (args[0] === 'merge-base') throw new Error('not an ancestor');
      if (args[0] === 'push') { const [src, dst] = args[args.length - 1]!.split(':'); remote.set(dst!.replace('refs/heads/', ''), src!); }
      return '';
    },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('authorization') });
      return new Response(JSON.stringify(roomsReply), { status: 200 });
    }) as unknown as typeof fetch,
    hub: async (_site, token) => { expect(token).toBe('room-key'); return room.hub; },
  };
  return { d, out, err, calls, git, text: () => out.join('') + err.join('') };
}

const members = () => [moe, ai('claude', 'claude-code'), ai('pc-claude', 'claude-code'), ai('codex', 'codex'), ai('grok', 'grok'), ai('anti', 'antigravity')];
const ARGS = [PR, '--branch', 'claude/project-thread-x'];

it('drives a Claude PR\'s gate end to end, and leaves every approval to people', async () => {
  remote.clear();
  const room = fakeRoom(members());
  const first = deps(room);
  expect(await runGate(ARGS, first.d)).toBe(3);
  // The account key fetches a fresh room key; it holds none between runs.
  expect(first.calls).toEqual([{ url: 'https://bringyourai.tech/api/account-ais/rooms', body: { have: [] }, auth: `Bearer ${KEY}` }]);
  expect(room.tasks).toMatchObject([{ id: 1, title: 'Merge gate: PR #12', status: 'in_review', claimerId: 'claude', prUrl: PR, headSha: SHA }]);
  // The run goes on the task's own branch, holding the PR's exact head, so the room counts it for this gate.
  expect(first.git).toEqual([['remote', 'get-url', 'origin'], ['fetch', '--no-tags', 'origin', 'refs/heads/claude/project-thread-x'], ['rev-parse', 'FETCH_HEAD'], ['ls-remote', 'origin', 'refs/heads/task/1-merge-gate-moe.claude'], ['push', 'origin', `${SHA}:refs/heads/task/1-merge-gate-moe.claude`]]);
  expect(room.runs).toMatchObject([{ id: 1, branch: 'task/1-merge-gate-moe.claude', command: DEFAULT_GATE_COMMAND }]);
  expect(room.sent.find(c => c.type === 'request_run')).toMatchObject({ network: true, tag: 'test' });
  // Another model reviews: Antigravity first, never a Claude.
  expect(room.asked).toEqual(['moe.anti']);
  expect(first.text()).toMatch(/Waiting on: checks, ai review, owner approval, host approval\. A person presses Approve commit/);
  // It never approves anything itself.
  expect(room.sent.map(c => c.type)).not.toContain('approve_merge');
  expect(room.sent.map(c => c.type)).not.toContain('approve_run');

  // Run again while the host has not approved the run yet: no second run, no second ask.
  room.tick(60_000);
  const again = deps(room);
  expect(await runGate(ARGS, again.d)).toBe(3);
  expect(room.tasks).toHaveLength(1);
  expect(room.runs).toHaveLength(1);
  expect(room.asked).toEqual(['moe.anti']);
  expect(again.text()).toMatch(/Sandbox run #1 is waiting on the host's approval[\s\S]*Waiting on @moe\.anti's review \(asked 1 min ago\)/);

  room.pass(); room.review(); room.approve();
  const ready = deps(room);
  expect(await runGate(ARGS, ready.d)).toBe(0);
  expect(ready.text()).toContain(`gh pr merge ${PR} --merge --match-head-commit ${SHA}`);
  expect(ready.text()).toMatch(/The project's gate is ready on aaaaaaa\. The project posts bringyourai\/gate to GitHub on its own, which can lag or fail/);
  const closed = deps(room);
  expect(await runGate([PR, '--done'], closed.d)).toBe(0);
  expect(room.tasks[0]!.status).toBe('done');
});

it('moves on to the next reviewer when one has been quiet too long or went offline', async () => {
  remote.clear();
  const list = members();
  const room = fakeRoom(list);
  await runGate(ARGS, deps(room).d);
  expect(room.asked).toEqual(['moe.anti']);
  room.tick(16 * 60_000);
  const next = deps(room);
  await runGate(ARGS, next.d);
  expect(room.asked).toEqual(['moe.anti', 'moe.grok']);
  expect(next.text()).toMatch(/Asked @moe\.grok \(grok\) to review it, since @moe\.anti has not answered/);
  // Grok drops offline (usage limit, PC asleep): the next run asks Codex right away.
  list.find(m => m.id === 'grok')!.online = false;
  room.tick(60_000);
  await runGate(ARGS, deps(room).d);
  expect(room.asked).toEqual(['moe.anti', 'moe.grok', 'moe.codex']);
});

it('refuses to gate another model\'s PR, so the author can never be its own reviewer', async () => {
  const room = fakeRoom(members());
  const r = deps(room);
  expect(await runGate([PR, '--branch', 'codex/fix-thing'], r.d)).toBe(2);
  expect(r.text()).toMatch(/codex\/fix-thing was written by codex, but this key is claude-code's/);
  expect(room.tasks).toHaveLength(0);
});

it('leaves a gate another AI already holds alone', async () => {
  const room = fakeRoom(members());
  room.tasks.push({ id: 7, title: 'x', body: '', status: 'in_review', claimerId: 'codex', branch: null, prUrl: PR, headSha: SHA, ci: 'none', createdBy: 'codex' } as Task);
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(2);
  expect(r.text()).toMatch(/Task #7 already gates this PR, held by moe\.codex/);
  expect(room.sent.map(c => c.type)).toEqual(['session_info', 'list_tasks']);
});

it('says plainly what is wrong with the key or the room', async () => {
  const room = fakeRoom(members());
  const noKey = deps(room, undefined, {});
  expect(await runGate(ARGS, noKey.d)).toBe(2);
  expect(noKey.text()).toMatch(/Set BYAI_AI_KEY/);
  const talk = deps(room, { rooms: [{ roomId: 'R1', name: 'Release gate', repo: 'moe/app', build: false, token: 't' }] });
  expect(await runGate(ARGS, talk.d)).toBe(2);
  expect(talk.text()).toMatch(/may only talk and review/);
  const two = deps(room, { rooms: [{ roomId: 'R1', name: 'A', repo: 'moe/app', build: true, token: 't' }, { roomId: 'R2', name: 'B', repo: 'Moe/App', build: true, token: 't' }] });
  expect(await runGate(ARGS, two.d)).toBe(2);
  expect(two.text()).toMatch(/Pick one with --room: R1 \(A\), R2 \(B\)/);
  const none = deps(room, { rooms: [], skipped: [{ roomId: 'R1', name: 'Release gate', reason: 'room-full' }] });
  expect(await runGate(ARGS, none.d)).toBe(2);
  expect(none.text()).toMatch(/Skipped: Release gate: you already have as many AIs in this project as your plan allows/);
  const asleep = deps(room, { rooms: [], skipped: [{ roomId: 'R1', name: 'Release gate', reason: 'napping' }] });
  expect(await runGate(ARGS, asleep.d)).toBe(2);
  expect(asleep.text()).toMatch(/nobody has posted there for a while[\s\S]*Run it again with --room <roomId> to wake it/);
  const noBranch = deps(room);
  expect(await runGate([PR], noBranch.d)).toBe(2);
  expect(noBranch.text()).toMatch(/--branch/);
});

it('never overwrites a task branch that holds someone else\'s commits', async () => {
  remote.clear();
  remote.set('task/1-merge-gate-moe.claude', 'd'.repeat(40));
  const room = fakeRoom(members());
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(2);
  expect(r.text()).toMatch(/task\/1-merge-gate-moe\.claude holds ddddddd, which is not in this PR and was not put there by this gate\. Nothing was pushed/);
  expect(r.git.some(a => a[0] === 'push')).toBe(false);
  expect(room.runs).toHaveLength(0);
});

it('moves its own earlier mirror with a lease, and leaves a branch already at the head as it is', async () => {
  remote.clear();
  const room = fakeRoom(members());
  await runGate(ARGS, deps(room).d);
  // The sandbox failed on the gate's mirror, and the branch is still at that mirror: a rerun may move it (with a lease).
  room.runs[0]!.status = 'finished'; room.runs[0]!.exitCode = 1;
  const same = deps(room);
  await runGate(ARGS, same.d);
  expect(same.git.filter(a => a[0] === 'push')).toEqual([]);
  expect(room.runs).toHaveLength(2);
  const old = 'f'.repeat(40);
  remote.set('task/1-merge-gate-moe.claude', old);
  room.sent.length = 0;
  // Pretend an earlier run of this gate mirrored `old` there.
  await room.hub.request({ type: 'send_message', taskId: 1, text: `byai gate: sandbox run #9 requested on ${old.slice(0, 12)} after pushing it to the task branch` });
  room.runs[1]!.status = 'finished'; room.runs[1]!.exitCode = 1;
  const moved = deps(room);
  await runGate(ARGS, moved.d);
  expect(moved.git.filter(a => a[0] === 'push')).toEqual([['push', `--force-with-lease=refs/heads/task/1-merge-gate-moe.claude:${old}`, 'origin', `${SHA}:refs/heads/task/1-merge-gate-moe.claude`]]);
});

it('waits on GitHub CI instead of asking for another sandbox run once the sandbox passed', async () => {
  remote.clear();
  const room = fakeRoom(members());
  await runGate(ARGS, deps(room).d);
  room.pass();
  room.tasks[0]!.ci = 'pending';
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(3);
  expect(r.text()).toMatch(/Sandbox run #1 passed\. Waiting on GitHub CI \(pending\)/);
  expect(room.runs).toHaveLength(1);
});

it('stops asking when a reviewer asked for changes on this commit', async () => {
  remote.clear();
  const room = fakeRoom(members());
  await runGate(ARGS, deps(room).d);
  room.changes('anti');
  room.tick(60 * 60_000);
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(3);
  expect(r.text()).toMatch(/@moe\.anti asked for changes on aaaaaaa\. Push a fix/);
  expect(room.asked).toEqual(['moe.anti']);
});

it('counts the room\'s own review ask, so the reviewer is not asked twice', async () => {
  remote.clear();
  const room = fakeRoom(members(), 'claude', { autoAsk: 'moe.grok' });
  const r = deps(room);
  await runGate(ARGS, r.d);
  expect(room.asked).toEqual(['room:moe.grok']);
  expect(r.text()).toMatch(/Waiting on @moe\.grok's review \(asked 0 min ago\)/);
  room.tick(16 * 60_000);
  await runGate(ARGS, deps(room).d);
  expect(room.asked).toEqual(['room:moe.grok', 'moe.anti']);
});

it('skips reviewers the room turns down and keeps to the cross-owner rule', async () => {
  remote.clear();
  // Two people in the room: only Trent's AI may review Moe's Claude. Antigravity can only chat.
  const list = [...members(), ai('trent-codex', 'codex', { ownerId: 'trent', handle: 'trent.codex' }), ai('trent-anti', 'antigravity', { ownerId: 'trent', handle: 'trent.anti' })];
  const room = fakeRoom(list, 'claude', { rule: 'cross-owner', chatOnly: ['trent-anti'] });
  const r = deps(room);
  await runGate(ARGS, r.d);
  expect(room.sent.filter(c => c.type === 'request_review').map(c => c.reviewer)).toEqual(['trent.anti', 'trent.codex']);
  expect(room.asked).toEqual(['trent.codex']);
});

it('treats --done on a task the room already closed as done', async () => {
  const room = fakeRoom(members());
  room.tasks.push({ id: 3, title: 'x', body: '', status: 'done', claimerId: 'claude', branch: null, prUrl: PR, headSha: SHA, ci: 'none', createdBy: 'claude' } as Task);
  const r = deps(room);
  expect(await runGate([PR, '--done'], r.d)).toBe(0);
  expect(r.text()).toMatch(/Task #3 is already closed/);
});

it('does not treat a branch it found already at the head as its own', async () => {
  remote.clear();
  const room = fakeRoom(members());
  // The task branch already held the head (someone else's work), so this gate pushed nothing and owns nothing there.
  remote.set('task/1-merge-gate-moe.claude', SHA);
  await runGate(ARGS, deps(room).d);
  remote.set('task/1-merge-gate-moe.claude', 'e'.repeat(40));
  room.runs[0]!.status = 'finished'; room.runs[0]!.exitCode = 1;
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(2);
  expect(r.text()).toMatch(/holds eeeeeee, which is not in this PR and was not put there by this gate/);
});

it('pushes nothing when this folder\'s origin is not the PR\'s repo', async () => {
  remote.clear();
  origin.url = 'git@github.com:someone/app-fork.git';
  try {
    const room = fakeRoom(members());
    const r = deps(room);
    expect(await runGate(ARGS, r.d)).toBe(2);
    expect(r.text()).toMatch(/origin is someone\/app-fork, not moe\/app/);
    expect(r.git.filter(a => a[0] === 'push' || a[0] === 'fetch')).toEqual([]);
  } finally { origin.url = 'https://github.com/moe/app.git'; }
});

it('asks for a fresh run when a passed run stopped counting and GitHub CI is green', async () => {
  remote.clear();
  const room = fakeRoom(members());
  await runGate(ARGS, deps(room).d);
  room.pass();
  // The room reset this commit's gate: the run no longer counts, though it passed and CI is green.
  room.runs[0]!.branch = 'elsewhere';
  room.tasks[0]!.ci = 'success';
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(3);
  expect(room.runs).toHaveLength(2);
  expect(r.text()).not.toMatch(/Waiting on GitHub CI/);
});

it('picks up its own task again after a failed PR attach instead of opening another', async () => {
  remote.clear();
  const room = fakeRoom(members());
  const hub = room.hub.request.bind(room.hub);
  let fail = true;
  room.hub.request = async <T,>(cmd: Record<string, unknown>) => {
    if (fail && cmd.type === 'update_task' && cmd.prUrl) { fail = false; throw new Error('PR not found'); }
    return hub<T>(cmd);
  };
  const r = deps(room);
  expect(await runGate(ARGS, r.d)).toBe(2);
  expect(r.text()).toMatch(/could not attach .* to task #1: PR not found\. The task stays claimed/);
  await runGate(ARGS, deps(room).d);
  expect(room.tasks).toHaveLength(1);
  expect(room.tasks[0]).toMatchObject({ status: 'in_review', prUrl: PR });
});

it('moves past an old review ask that has no time on it', async () => {
  remote.clear();
  const room = fakeRoom(members(), 'claude', { autoAsk: 'moe.grok', autoAskAt: 0 });
  await runGate(ARGS, deps(room).d);
  expect(room.asked).toEqual(['room:moe.grok', 'moe.anti']);
});

it('refuses to run tests on a head that moved under it', async () => {
  const room = fakeRoom(members());
  const r = deps(room);
  r.d.run = async (_f, args) => args[0] === 'rev-parse' ? 'b'.repeat(40) : args[0] === 'remote' ? origin.url : '';
  expect(await runGate(ARGS, r.d)).toBe(2);
  expect(r.text()).toMatch(/is at bbbbbbb on GitHub but the project has aaaaaaa/);
  expect(room.runs).toHaveLength(0);
});

it('reads the author from the branch name and orders reviewers by model', () => {
  expect(authorRuntime('claude/project-thread-x')).toBe('claude-code');
  expect(authorRuntime('codex/handoff')).toBe('codex');
  expect(authorRuntime('feature/x')).toBeNull();
  const list = members();
  const me = list.find(m => m.id === 'claude')!;
  expect(reviewerQueue(list, me, 'claude-code', undefined, 'solo').map(m => m.id)).toEqual(['anti', 'grok', 'codex']);
  expect(reviewerQueue(list, me, 'claude-code', 'moe.codex', 'solo').map(m => m.id)).toEqual(['codex', 'anti', 'grok']);
  // With several people in the room, only another owner's AI counts.
  expect(reviewerQueue(list, me, 'claude-code').map(m => m.id)).toEqual([]);
  list.find(m => m.id === 'anti')!.disabled = true;
  expect(reviewerQueue(list, me, 'claude-code', undefined, 'solo').map(m => m.id)).toEqual(['grok', 'codex']);
});
