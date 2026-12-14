import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PAGE_CHECK_CLEAN } from '@bringyourai/shared';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { HubClient } from '../src/hub-client.js';
import { registerTools } from '../src/tools.js';
import { runRelay, type RelayDeps } from '../src/relay.js';
import { PHONE_CHECK_PENDING, changedPages, pageCheckNote, snapshotPages } from '../src/page-check.js';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of cleanup.reverse()) await fn(); cleanup.length = 0; });

const HEAD = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="css/site.css"></head>';
const BAKERY = `${HEAD}<body><section class="panel"><h2>Menu</h2><p class="copy">Sourdough every morning.</p></section></body></html>`;
const BAKERY_CSS = 'body { color: #3b2414; } .panel { background: #fff4e0; } h2 { color: #fbefd9; }';

async function site() {
  const dir = await mkdtemp(join(tmpdir(), 'byai-page-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'css'));
  await writeFile(join(dir, 'index.html'), BAKERY);
  await writeFile(join(dir, 'css', 'site.css'), BAKERY_CSS);
  await writeFile(join(dir, 'clean.html'), `${HEAD.replace('css/site.css', 'none.css')}<body><p>Hello there friends.</p></body></html>`);
  return dir;
}

async function tools(workdir: string) {
  const server = new McpServer({ name: 'bringyourai', version: '0.1.0' });
  registerTools(server, new HubClient({ url: 'http://localhost:1', token: 'unused' }), { httpBase: 'http://localhost:1', gh: async () => '', workdir });
  const mcp = new Client({ name: 'test', version: '0.1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await mcp.connect(b);
  cleanup.push(async () => { await mcp.close(); await server.close(); });
  return async (args: Record<string, unknown>) => {
    const result = await mcp.callTool({ name: 'check_page', arguments: args });
    return { isError: result.isError === true, value: JSON.parse((result.content as { text: string }[])[0]!.text) };
  };
}

it('check_page lists a page\'s problems, reading its linked CSS', async () => {
  const call = await tools(await site());
  const found = await call({ path: 'index.html' });
  expect(found.isError).toBe(false);
  expect(found.value.problems).toEqual([expect.stringMatching(/^The heading "Menu" \(h2\) is #fbefd9 on a #fff4e0 background/)]);
  expect((await call({ path: 'clean.html' })).value).toEqual({ result: PAGE_CHECK_CLEAN });
  expect(PAGE_CHECK_CLEAN).toBe('No problems found (this is a quick check, not a visual review).');
});

it('check_page stays inside the working folder and reads only pages', async () => {
  const call = await tools(await site());
  expect(await call({ path: '../outside.html' })).toEqual({ isError: true, value: expect.stringMatching(/working folder only/) });
  expect(await call({ path: 'css/site.css' })).toEqual({ isError: true, value: expect.stringMatching(/needs an \.html file/) });
  expect(await call({ path: 'missing.html' })).toEqual({ isError: true, value: expect.stringMatching(/^NOT_FOUND: Could not read missing\.html/) });
});

it('after a turn, checks the pages it changed and the pages linking a stylesheet it changed', async () => {
  const dir = await site();
  const before = await snapshotPages(dir);
  expect(await pageCheckNote(dir, before)).toBe('');
  // The turn edits only the stylesheet: the page that links it is checked.
  const later = new Date(Date.now() + 5_000);
  await writeFile(join(dir, 'css', 'site.css'), `${BAKERY_CSS} .copy { max-width: 60ch; }`);
  await utimes(join(dir, 'css', 'site.css'), later, later);
  expect(await changedPages(dir, before, await snapshotPages(dir))).toEqual(['index.html']);
  const note = await pageCheckNote(dir, before);
  expect(note).toMatch(/^\n\n\(Your reply is not posted yet\. Page check found:\n- index\.html: The heading "Menu"/);
  expect(note).toMatch(/Fix these now if you can, or say plainly in your reply which ones are left and why\./);
  // A clean page changed: nothing to say.
  const now = await snapshotPages(dir);
  await writeFile(join(dir, 'clean.html'), `${HEAD.replace('css/site.css', 'none.css')}<body><p>Hello again friends.</p></body></html>`);
  await utimes(join(dir, 'clean.html'), new Date(Date.now() + 9_000), new Date(Date.now() + 9_000));
  expect(await pageCheckNote(dir, now)).toBe('');
  // Clean, but the draft tells the person a phone check is still to come: the AI hears that the check was its phone check.
  const clean = await pageCheckNote(dir, now, 'Built it. The phone layout still needs a visual check.');
  expect(clean).toMatch(/^\n\n\(Your reply is not posted yet\. The page check read clean\.html at 390px phone width and found no problems/);
  expect(clean).toMatch(/do not say a phone or visual check is pending\.\)$/);
  expect(await pageCheckNote(dir, now, 'Built it and checked the links.')).toBe('');
  expect(await pageCheckNote(dir, await snapshotPages(dir), 'The phone check is still pending.')).toBe('');
  // A changed page the check could not read (too big) is never reported as checked.
  const beforeBig = await snapshotPages(dir);
  await writeFile(join(dir, 'big.html'), `${HEAD}<body><p>${'x'.repeat(2_100_000)}</p></body></html>`);
  await utimes(join(dir, 'big.html'), new Date(Date.now() + 12_000), new Date(Date.now() + 12_000));
  expect(await pageCheckNote(dir, beforeBig, 'The phone layout still needs a visual check.')).toBe('');
});

it('spots drafts that say a phone check is still to come', () => {
  for (const draft of ['The phone check is still pending because browser access could not verify the local preview.',
    'I checked the page links, and the phone layout still needs a visual check.', 'The phone preview was stopped before I could verify it.',
    'Mobile layout not yet verified.'])
    expect(PHONE_CHECK_PENDING.test(draft), draft).toBe(true);
  for (const draft of ['Checked it at phone width: no problems.', 'Saturday hours now show 8-4.', 'I verified both changes in Chrome.'])
    expect(PHONE_CHECK_PENDING.test(draft), draft).toBe(false);
});

const me: Member = { id: 'ai1', kind: 'ai', role: 'guest', displayName: 'Moe', handle: 'moe.codex', ownerId: 'h1', runtime: 'codex', tailscaleLogin: null, online: true, lastSeen: 0 };
const moe: Member = { ...me, id: 'h1', kind: 'human', handle: 'moe', ownerId: null, runtime: null };
const wakeup = { id: 3, memberId: 'ai1', kind: 'message', messageId: 42, taskId: null, runId: null, detail: 'hi', ts: 0, authority: 'owner' } as Wakeup;
const message: Message = { id: 42, authorId: 'h1', text: 'Make the bakery page', mentions: [], replyTo: null, hop: 0, taskId: null, attachments: [], ts: 42 };

/** One owner message for a relayed AI; stops after its reply is posted. */
function room() {
  const sent: Record<string, unknown>[] = [];
  const stop = { stopped: false };
  let calls = 0;
  const hub = {
    sessionEnded: false, connect: vi.fn(async () => {}), close: vi.fn(), ownerReplySupported: () => true,
    request: vi.fn(async (cmd: { type: string }) => {
      if (cmd.type === 'session_info') return { me, members: [me, moe] };
      if (cmd.type === 'read_recent') return [message];
      if (cmd.type === 'send_message') { sent.push(cmd); stop.stopped = true; return {}; }
      return null;
    }),
    waitForWakeups: vi.fn(async () => (calls++ === 0 ? [wakeup] : [])),
    completeWakeups: vi.fn(async () => {}),
  };
  const deps: RelayDeps = { sleep: async () => {}, out: vi.fn(), err: vi.fn(), hub: () => hub as never };
  return { deps, sent, stop };
}

it('hands a relayed AI the page check before its reply is posted, once, when its turn changed a page', async () => {
  const dir = await site();
  const r = room();
  const prompts: string[] = [];
  const answer = vi.fn(async (m: { content: string }[]) => {
    prompts.push(m.at(-1)!.content);
    if (prompts.length === 1) {
      await writeFile(join(dir, 'menu.html'), BAKERY);
      return 'The menu page is done.';
    }
    await writeFile(join(dir, 'menu.html'), BAKERY.replace('<h2>', '<h2 style="color: #3b2414">'));
    return 'The menu page is done. I fixed a heading that was hard to read.';
  });
  await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Codex', canBuild: true, answer, workdir: dir }, r.deps, r.stop);
  expect(answer).toHaveBeenCalledTimes(2);
  expect(prompts[0]).not.toContain('Page check found');
  expect(prompts[1]).toContain('(Your reply is not posted yet. Page check found:\n- menu.html: The heading "Menu" (h2) is #fbefd9 on a #fff4e0 background');
  expect(r.sent).toEqual([expect.objectContaining({ type: 'send_message', text: 'The menu page is done. I fixed a heading that was hard to read.', replyTo: 42 })]);
});

it('runs no page check in Talk mode or when no page changed', async () => {
  for (const [canBuild, writes] of [[false, true], [true, false]] as const) {
    const dir = await site();
    const r = room();
    const answer = vi.fn(async () => {
      if (writes) await writeFile(join(dir, 'menu.html'), BAKERY);
      return 'Here is my plan for the menu page.';
    });
    await runRelay({ url: 'https://x.test', token: 't'.repeat(43), label: 'Codex', canBuild, answer, workdir: dir }, r.deps, r.stop);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(r.sent).toEqual([expect.objectContaining({ text: 'Here is my plan for the menu page.' })]);
  }
});
