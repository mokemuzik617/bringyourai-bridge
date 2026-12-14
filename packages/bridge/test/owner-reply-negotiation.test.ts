import { afterEach, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { ClientCommandSchema } from '@bringyourai/shared';
import { HubClient } from '../src/hub-client.js';

/**
 * Owner-only messages are negotiated per connection. A host that does not answer `owner_features` (every host before
 * this protocol, such as production d560ca47, rejects an unknown command with BAD_REQUEST) leaves them off, and so does
 * any reconnect that lands on such a host, such as a rollback.
 */
type Mode = 'new' | 'old' | 'silent';
const cleanup: (() => unknown)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });

async function fakeHost() {
  const state = { mode: 'new' as Mode, sockets: new Set<WebSocket>() };
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  cleanup.push(() => wss.close());
  wss.on('connection', ws => {
    state.sockets.add(ws);
    ws.on('close', () => state.sockets.delete(ws));
    ws.on('message', raw => {
      const cmd = JSON.parse(raw.toString()) as { type: string; reqId: string };
      const reply = (data: unknown) => ws.send(JSON.stringify({ type: 'ok', reqId: cmd.reqId, data }));
      const reject = () => ws.send(JSON.stringify({ type: 'error', reqId: cmd.reqId, code: 'BAD_REQUEST', message: 'Invalid frame' }));
      if (cmd.type === 'resume') return reply([]);
      if (cmd.type === 'heartbeat') return reply(null);
      if (cmd.type === 'owner_features') {
        if (state.mode === 'new') return reply({ privateOwnerReply: true });
        if (state.mode === 'old') return reject();
        return reply({});
      }
      return reject();
    });
  });
  await new Promise<void>(resolve => wss.once('listening', () => resolve()));
  const url = `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  return { state, url, drop: () => { for (const ws of state.sockets) ws.terminate(); } };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 25)); return ok(); };
const connected = (c: HubClient) => (c as unknown as { ws?: { readyState: number } }).ws?.readyState === 1;

it('is on only after the host confirms it on this connection', async () => {
  const host = await fakeHost();
  const client = new HubClient({ url: host.url, token: 't'.repeat(43) }); cleanup.push(() => client.close());
  expect(client.ownerReplySupported()).toBe(false);
  await client.connect();
  expect(client.ownerReplySupported()).toBe(true);
});

it('stays off on an older host (BAD_REQUEST) or one that answers without the feature', async () => {
  for (const mode of ['old', 'silent'] as const) {
    const host = await fakeHost(); host.state.mode = mode;
    const client = new HubClient({ url: host.url, token: 't'.repeat(43) }); cleanup.push(() => client.close());
    await client.connect();
    expect(client.ownerReplySupported()).toBe(false);
  }
});

it('goes off the moment the connection drops, stays off after a reconnect to an older host, and returns on a newer one', async () => {
  const host = await fakeHost();
  const client = new HubClient({ url: host.url, token: 't'.repeat(43) }); cleanup.push(() => client.close());
  const changes: boolean[] = [];
  client.onOwnerReplyChange(on => changes.push(on));
  await client.connect();
  expect(client.ownerReplySupported()).toBe(true);
  host.state.mode = 'old';
  host.drop();
  expect(await until(() => !client.ownerReplySupported())).toBe(true);
  expect(await until(() => connected(client))).toBe(true);
  await new Promise(r => setTimeout(r, 100));
  expect(client.ownerReplySupported()).toBe(false);
  host.state.mode = 'new';
  host.drop();
  expect(await until(() => client.ownerReplySupported())).toBe(true);
  expect(changes).toEqual([true, false, true]);
});

it('the private answer is a strict command of its own, and send_message carries no owner-only field', () => {
  const owner = ClientCommandSchema.safeParse({ type: 'send_owner_message', reqId: 'r', text: 'Dentist on Thursday.' });
  expect(owner.success).toBe(true);
  expect(ClientCommandSchema.safeParse({ type: 'send_owner_message', reqId: 'r', text: 'x', replyTo: 4 }).success).toBe(false);
  expect(ClientCommandSchema.safeParse({ type: 'send_owner_message', reqId: 'r', text: '  ' }).success).toBe(false);
  expect(ClientCommandSchema.safeParse({ type: 'owner_features', reqId: 'r', extra: 1 }).success).toBe(false);
  const legacy = ClientCommandSchema.parse({ type: 'send_message', reqId: 'r', text: 'x', toOwner: true });
  expect('toOwner' in legacy).toBe(false);
});
