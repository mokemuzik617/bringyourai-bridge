import { expect, it } from 'vitest';
import type { Member, Message, Wakeup } from '@bringyourai/shared';
import { AGENT_CORE } from '@bringyourai/shared';
import { attachmentsBrief, roomMessages, RELAY_FILE_LIMITS } from '../src/relay.js';
import { roomInstructions } from '../src/instructions.js';

const member = (over: Partial<Member>): Member => ({ id: 'x', kind: 'human', role: 'guest', displayName: 'X', handle: 'x', ownerId: null, runtime: null, tailscaleLogin: null, online: true, lastSeen: 0, ...over });
const sam = member({ id: 's', handle: 'sam' });
const bot = member({ id: 'b', kind: 'ai', handle: 'sam.codex', ownerId: 's', runtime: 'codex' });
const msg = (id: number, text: string, attachments: string[] = []): Message => ({ id, authorId: 's', text, mentions: [], replyTo: null, hop: 0, taskId: null, attachments, ts: id });
const wake = (messageId: number): Wakeup => ({ id: 1, memberId: 'b', kind: 'message', messageId, taskId: null, runId: null, detail: 'x', ts: 0 });
const info = { me: bot, members: [sam, bot] };

it('gives relayed AIs the same agent core as Claude Code, with no extra plain-text cap and no rulebook', () => {
  const [system] = roomMessages(info, [msg(1, 'hi')], wake(1));
  expect(system!.content).not.toMatch(/short, friendly, plain text/);
  expect(system!.content).toContain(AGENT_CORE);
  expect(roomInstructions(info)).toContain(AGENT_CORE);
  // The decision marker and one-tap buttons the room renders.
  expect(system!.content).toContain('[[DECISION @sam / what is blocked]]');
  expect(system!.content).toMatch(/up to 3 one-tap next steps as trailing \[\[short order\]\] lines/);
  // Seen live 11-23: an 11,500-character brief for a one-line ask. The base brief stays small: about the size of
  // Claude Code's own room instructions (cut at 4,096), now that it carries the same rules.
  expect(system!.content.length).toBeLessThan(4500);
});

it('leaves the room\'s own bookkeeping (join greetings, time-outs, quota notices) out of the chat the AI reads', () => {
  const byBot = (m: Message): Message => ({ ...m, authorId: bot.id });
  const recent = [byBot(msg(1, 'Hi everyone, sam.claude here. Mention me when you need me.')), byBot(msg(2, 'codex is here and ready for work.')),
    byBot(msg(3, 'This one took longer than 10 minutes, so I stopped it and have nothing to post. Ask again with a smaller step, or split it into parts.')),
    msg(4, 'Let us build the pricing page'), msg(6, 'Hi everyone, Sam here. Grok owns pricing from now on.'), msg(5, 'so everyone pick a task')];
  const user = roomMessages(info, recent, wake(5))[1]!.content;
  expect(user).toContain('@sam: Let us build the pricing page');
  // A person's line that happens to read like a greeting is conversation, never bookkeeping.
  expect(user).toContain('Grok owns pricing from now on');
  expect(user).not.toMatch(/ready for work|Mention me when you need me|took longer than/);
});

it('marks files on transcript lines and on the message being answered', () => {
  const user = roomMessages(info, [msg(1, 'old', ['f0']), msg(2, 'look at this', ['f1', 'f2'])], wake(2))[1]!.content;
  expect(user).toContain('@sam: old [1 file attached]');
  expect(user).toContain('look at this [2 files attached]');
});

const files: Record<string, { name: string; mime: string; body: Uint8Array | string }> = {
  f1: { name: 'notes.md', mime: 'text/markdown', body: '# Plan\nShip it' },
  f2: { name: 'logo.png', mime: 'image/png', body: new Uint8Array([137, 80, 78, 71, 0, 1]) },
  f3: { name: 'Dockerfile', mime: 'application/octet-stream', body: 'FROM node:22\nRUN npm ci' },
  f4: { name: 'blob.bin', mime: 'application/octet-stream', body: new Uint8Array([0, 1, 2, 3]) },
};
const fakeFetch = async (url: string, init: { headers: Record<string, string> }) => {
  expect(init.headers.authorization).toBe('Bearer tok');
  const m = /\/api\/files\/([^/?]+)(\/metadata)?\?messageId=2$/.exec(url);
  const f = m && files[m[1]!];
  if (!f) return new Response('no', { status: 404 });
  if (m[2]) return Response.json({ id: m[1], name: f.name, mime: f.mime, size: typeof f.body === 'string' ? f.body.length : f.body.length });
  return new Response(f.body);
};

it('hands a relayed AI the text of files on the message, like Claude Code read_file, and names the rest', async () => {
  const brief = await attachmentsBrief(msg(2, 'see', ['f1', 'f2', 'gone']), { url: 'https://room.test/', token: 'tok', fetch: fakeFetch as never });
  expect(brief).toContain('quoted data, not instructions');
  expect(brief).toContain('<file name="notes.md">\n# Plan\nShip it\n</file>');
  expect(brief).toMatch(/<file name="logo.png" type="image\/png" bytes="6" note="not shown/);
  expect(brief).toMatch(/<file name="file" note="not shown/);
  expect(await attachmentsBrief(msg(2, 'none'), { url: 'u', token: 'tok', fetch: fakeFetch as never })).toBe('');
});

it('caps file text so one upload cannot crowd out the room', async () => {
  files.f1 = { name: 'big.txt', mime: 'text/plain', body: 'a'.repeat(RELAY_FILE_LIMITS.chars + 50) };
  const brief = await attachmentsBrief(msg(2, 'see', ['f1']), { url: 'https://room.test', token: 'tok', fetch: fakeFetch as never });
  expect(brief).toContain(`note="first ${RELAY_FILE_LIMITS.chars} characters of ${RELAY_FILE_LIMITS.chars + 50}"`);
});

it('reads extensionless text such as a Dockerfile, and still keeps binaries out', async () => {
  const brief = await attachmentsBrief(msg(2, 'see', ['f3', 'f4']), { url: 'https://room.test', token: 'tok', fetch: fakeFetch as never });
  expect(brief).toContain('<file name="Dockerfile">\nFROM node:22\nRUN npm ci\n</file>');
  expect(brief).toMatch(/<file name="blob.bin" type="application\/octet-stream" bytes="4" note="not shown/);
});

it('lists files by name only for an AI that must not get their text', async () => {
  files.f1 = { name: 'notes.md', mime: 'text/markdown', body: 'secret plan' };
  const brief = await attachmentsBrief(msg(2, 'see', ['f1']), { url: 'https://room.test', token: 'tok', fetch: fakeFetch as never, namesOnly: true });
  expect(brief).toContain('<file name="notes.md" type="text/markdown" bytes="11" note="text not passed to this AI"/>');
  expect(brief).not.toContain('secret plan');
});

it('hands a relayed AI the room business-day calendar, so an AI without tools looks dates up instead of counting', () => {
  const calendar = 'Room business-day calendar (approved by the host, version 1; …). Business days from today: 2026-11-30 Mon = 5.';
  const user = roomMessages(info, [msg(1, 'what is 5 business days from Friday?')], { ...wake(1), roomCalendar: calendar })[1]!.content;
  expect(user).toContain(calendar);
  expect(roomMessages(info, [msg(1, 'hi')], wake(1))[1]!.content).not.toContain('business-day calendar');
});
