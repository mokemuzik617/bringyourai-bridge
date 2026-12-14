import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { BRIDGE_VERSION, BRIDGE_VERSION_HEADER, CHAT_RESPONSE_TIMEOUT_MS, HEARTBEAT_MS, HOST_GIVEUP_MS, TYPING_AI_MAX_MS, TYPING_REFRESH_MS, MAX_WS_FRAME_BYTES, WAKEUP_REPLAY_LIMIT, BringYourAiError, readPastedSourceContext, RECONNECT_MAX_MS, RECONNECT_MIN_MS, readServerFrame, isWakeup } from '@bringyourai/shared';
import type { CommandInput, CommandOf, CommandType, ResultOf, RoomClient, Wakeup } from '@bringyourai/shared';

type Pending = { resolve(value: any): void; reject(error: Error): void };
/** Just over the room's TYPING_ACTIVITY_MIN_INTERVAL_MS, so a change in what the AI is doing is never dropped as too quick. */
const ACTIVITY_SPACING_MS = 300;
/** A relay exits with this status when its launcher should request a new room key. */
export const ROOM_KEY_REJECTED_EXIT = 3;
const CHAT_REQUESTS = new Set(['session_info', 'resume', 'ack', 'read_recent', 'pick_up_chat', 'send_message', 'send_owner_message', 'owner_features', 'pass_chat_turn', 'report_delegated_task', 'heartbeat', 'typing']);
export class HubClient implements RoomClient {
  private ws?: WebSocket;
  private opening?: WebSocket;
  private pending = new Map<string, Pending>();
  private wakeups: Wakeup[] = [];
  private listener?: () => void;
  private wakeupWatchers: ((wakeup: Wakeup) => void)[] = [];
  private waitInFlight = false;
  private offeredWakeups?: Wakeup[];
  private refreshReplyTarget = false;
  private offerToken?: string;
  private lastAckToken?: string;
  private connecting?: Promise<void>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private closeError?: Error;
  private lostAt?: number;
  private backoff = RECONNECT_MIN_MS;
  private acknowledged = 0;
  private replaying = true;
  private typingTimer?: ReturnType<typeof setInterval>;
  private typingStarted = 0;
  private typingUnsupported = false;
  /**
   * Whether the host on this very connection said it delivers owner-only messages (`owner_features`). Asked again on
   * every connection and false until it answers, so a reconnect to an older or rolled-back host turns personal tools off.
   */
  private ownerReply = false;
  private ownerReplyWatchers: Array<(on: boolean) => void> = [];
  private activityLine: string | null = null;
  private activityFeed: string[] = [];
  private activitySig = '';
  private typingSentAt = 0;
  private activityTimer?: ReturnType<typeof setTimeout>;
  private queueWakeup(wakeup: Wakeup, replayed = false) {
    if (wakeup.id <= this.acknowledged) return;
    const index = this.wakeups.findIndex(item => item.id === wakeup.id);
    if (index === -1) this.wakeups.push(wakeup);
    else if (replayed) this.wakeups[index] = wakeup;
  }
  private clearOffer() {
    this.lastAckToken = this.offerToken ?? this.lastAckToken;
    this.offeredWakeups = undefined;
    this.refreshReplyTarget = false;
    this.offerToken = undefined;
  }
  /** Called for each wakeup that arrives live (not replayed on reconnect), whether or not a wait is in flight. */
  onWakeup(watch: (wakeup: Wakeup) => void): void { this.wakeupWatchers.push(watch); }
  /** Called when the room says this AI was stopped (Stop, Disable, or the host halted the room). */
  onStopped(watch: (throughWakeupId?: number) => void): void { this.stopWatchers.push(watch); }
  private stopWatchers: Array<(throughWakeupId?: number) => void> = [];
  /** Called when a person said "stop" to asks this AI holds: only the runs for these wakeups end. */
  onAskStopped(watch: (wakeupIds: number[]) => void): void { this.askStopWatchers.push(watch); }
  private askStopWatchers: Array<(wakeupIds: number[]) => void> = [];
  /** True while wait_for_messages is waiting: the AI is between tasks, not working. */
  get waiting(): boolean { return this.waitInFlight; }
  /** Counts waits started, so a watcher can tell that a wait began (and took the wakeup) while it was busy. */
  waitsStarted = 0;
  lastWakeMessageId: number | null = null;
  sessionEnded = false;
  get token(): string { return this.opts.token; }
  get roomKeyRejected(): boolean { return /^(?:Hub HTTP 401|Hub closed: 4401)\b/.test(this.closeError?.message ?? ''); }
  /** True once the room stopped taking this key: refused (401, 4401) or handed to a newer connection (4409). */
  get keyEnded(): boolean { return /^(?:Hub HTTP 40[13]|Hub closed: 440[19])\b/.test(this.closeError?.message ?? ''); }
  private endWatchers: Array<() => void> = [];
  /** Called once when the session ends for good (key refused or replaced, room closed, host gone). */
  onEnded(watch: () => void): void { this.endWatchers.push(watch); }
  pastedSourceContext(messageId: number, signal?: AbortSignal): Promise<string> {
    return readPastedSourceContext(this.opts.url, this.opts.token, messageId, signal);
  }
  constructor(private opts: { url: string; token: string; WebSocketImpl?: typeof WebSocket; clock?: () => number }) {
    if (!opts.token) throw new BringYourAiError('UNAUTHORIZED', 'Agent token required');
  }
  private now() { return (this.opts.clock ?? Date.now)(); }
  /** True only while connected to a host that confirmed owner-only messages on this connection. */
  ownerReplySupported(): boolean { return this.ownerReply && this.ws?.readyState === WebSocket.OPEN; }
  /** Called whenever that changes (lost on every disconnect, regained after the next confirmation). */
  onOwnerReplyChange(watch: (on: boolean) => void): void { this.ownerReplyWatchers.push(watch); }
  private setOwnerReply(on: boolean) {
    if (this.ownerReply === on) return;
    this.ownerReply = on;
    for (const watch of this.ownerReplyWatchers) { try { watch(on); } catch { /* a watcher never breaks the connection */ } }
  }
  private terminal(error: Error) {
    this.closeError = error;
    this.sessionEnded = true; this.stopped = true;
    clearTimeout(this.reconnectTimer); clearInterval(this.heartbeatTimer); clearInterval(this.typingTimer); this.typingTimer = undefined;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear(); this.listener?.();
    const watchers = this.endWatchers; this.endWatchers = [];
    for (const watch of watchers) { try { watch(); } catch { /* a watcher never breaks shutdown */ } }
  }
  async connect(): Promise<void> {
    if (this.sessionEnded || this.stopped) throw this.closeError ?? new Error('Session ended');
    if (this.connecting) return this.connecting;
    if (this.ws?.readyState === WebSocket.OPEN) return;
    this.connecting = this.open().finally(() => { this.connecting = undefined; });
    return this.connecting;
  }
  private async open(): Promise<void> {
    const WS = this.opts.WebSocketImpl ?? WebSocket;
    const url = new URL(this.opts.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/ws'; url.search = '';
    const ws = new WS(url.toString(), {
      headers: { authorization: `Bearer ${this.opts.token}`, [BRIDGE_VERSION_HEADER]: String(BRIDGE_VERSION) },
      handshakeTimeout: CHAT_RESPONSE_TIMEOUT_MS,
    });
    this.opening = ws;
    ws.on('error', () => {});
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
        ws.once('unexpected-response', (_request, response) => {
          const error = new Error(`Hub HTTP ${response.statusCode}${response.headers['x-byai-reason'] === 'token-expired' ? ' token expired' : ''}`);
          if (response.statusCode === 401 || response.statusCode === 403) this.terminal(error);
          response.resume();
          reject(error);
        });
        ws.once('close', (code) => {
          if (this.ws === ws) return;
          if (code === 4401 || code === 4409 || code === 1009) this.terminal(new Error(`Hub closed: ${code}`));
          reject(new Error(`Hub closed: ${code}`));
        });
      });
    } catch (error) {
      ws.terminate();
      if (this.stopped) throw error;
      if (this.lostAt === undefined) this.lostAt = this.now();
      this.schedule();
      throw error;
    } finally {
      if (this.opening === ws) this.opening = undefined;
    }
    if (this.stopped) { ws.close(); throw new Error('Session ended'); }
    this.ws = ws;
    ws.on('message', raw => {
      // Skips what this build cannot read (EVENTS_VERSION): unknown frames, malformed ones, unknown event types.
      const frame = readServerFrame(raw.toString());
      if (!frame) return;
      if (frame.type === 'event') {
        if (frame.event.type === 'session_ended') { this.terminal(new Error('Session ended')); ws.close(); }
        if (frame.event.type === 'ai_stopped') {
          const through = frame.event.throughWakeupId;
          if (through === undefined) {
            this.wakeups = [];
            this.lastWakeMessageId = null;
            this.clearOffer();
          } else {
            this.acknowledged = Math.max(this.acknowledged, through);
            this.wakeups = this.wakeups.filter(item => item.id > this.acknowledged);
          }
          for (const watch of this.stopWatchers) { try { watch(through); } catch { /* a watcher never breaks delivery */ } }
        }
        if (frame.event.type === 'ask_stopped' && Array.isArray(frame.event.wakeupIds)) {
          const ids = new Set(frame.event.wakeupIds);
          this.wakeups = this.wakeups.filter(item => !ids.has(item.id));
          for (const watch of this.askStopWatchers) { try { watch([...ids]); } catch { /* a watcher never breaks delivery */ } }
        }
        if (frame.event.type === 'wakeup') {
          this.queueWakeup(frame.event.wakeup);
          if (!this.replaying) {
            this.listener?.();
            for (const watch of this.wakeupWatchers) { try { watch(frame.event.wakeup); } catch { /* a watcher never breaks delivery */ } }
          }
        }
      } else {
        const p = this.pending.get(frame.reqId);
        this.pending.delete(frame.reqId);
        if (frame.type === 'ok') p?.resolve(frame.data);
        else p?.reject(new BringYourAiError(frame.code, frame.message));
      }
    });
    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.setOwnerReply(false);
      this.replaying = true;
      // Resume supplies outstanding work again. The host may have dropped local work while disconnected.
      this.wakeups = [];
      clearInterval(this.heartbeatTimer);
      if (code === 4401 || code === 4409 || code === 1009) this.terminal(new Error(`Hub closed: ${code} ${code === 4401 ? 'credential revoked' : code === 4409 ? 'connection replaced' : 'oversized frame'}`));
      else if (!this.stopped && !this.sessionEnded) {
        if (this.lostAt === undefined) this.lostAt = this.now();
        for (const p of this.pending.values()) p.reject(new Error('Hub disconnected'));
        this.pending.clear(); this.schedule();
      }
    });
    this.lostAt = undefined; this.backoff = RECONNECT_MIN_MS;
    let cursor = this.acknowledged;
    try {
      for (;;) {
        const page = (await this.call({ type: 'resume', lastSeenWakeupId: cursor, reportStop: true })).filter(isWakeup);
        // Resume replies precede their duplicate event frames; enqueue from the reply.
        for (const wakeup of page) this.queueWakeup(wakeup, true);
        if (page.length < WAKEUP_REPLAY_LIMIT) break;
        const last = page.at(-1)!.id;
        if (last <= cursor) throw new Error('Hub returned a stalled resume page');
        cursor = last;
      }
    } catch (error) {
      ws.terminate();
      throw error;
    }
    // Owner-only messages: an older host rejects this question (unknown command), and then personal tools stay off.
    try {
      const features = await this.call({ type: 'owner_features' });
      if (this.ws === ws) this.setOwnerReply(features?.privateOwnerReply === true);
    } catch { if (this.ws === ws) this.setOwnerReply(false); }
    if (this.offeredWakeups) {
      const live = new Map(this.wakeups.map(w => [w.id, w]));
      const remaining = this.offeredWakeups.flatMap(w => live.get(w.id) ?? []);
      if (this.lastWakeMessageId !== null &&
          this.offeredWakeups.some(wake => wake.messageId === this.lastWakeMessageId) &&
          !remaining.some(wake => wake.messageId === this.lastWakeMessageId)) {
        this.lastWakeMessageId = null;
        this.refreshReplyTarget = remaining.length > 0;
      }
      if (remaining.length) this.offeredWakeups = remaining;
      else this.clearOffer();
    }
    this.replaying = false;
    if (this.wakeups.length) this.listener?.();
    this.heartbeatTimer = setInterval(() => { void this.request({ type: 'heartbeat' }).catch(() => {}); }, HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }
  private schedule() {
    if (this.reconnectTimer || this.stopped) return;
    if (this.lostAt !== undefined && this.now() - this.lostAt >= HOST_GIVEUP_MS) { this.terminal(new Error('Session ended: host unavailable')); return; }
    const delay = this.backoff;
    this.backoff = Math.min(RECONNECT_MAX_MS, delay * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.lostAt !== undefined && this.now() - this.lostAt >= HOST_GIVEUP_MS) { this.terminal(new Error('Session ended: host unavailable')); return; }
      void this.connect().catch(() => {});
    }, delay);
    this.reconnectTimer.unref?.();
  }
  /** request, typed by the command's answer (CommandResults in @bringyourai/shared). */
  call<K extends CommandType>(cmd: CommandOf<K>): Promise<ResultOf<K>> {
    return this.request<ResultOf<K>>(cmd);
  }
  async request<T>(cmd: CommandInput): Promise<T> {
    if (this.sessionEnded || this.stopped) throw this.closeError ?? new Error('Session ended');
    if (this.ws?.readyState === WebSocket.CLOSING || this.ws?.readyState === WebSocket.CLOSED) {
      if (this.ws.readyState === WebSocket.CLOSING) await new Promise<void>(resolve => this.ws!.once('close', () => resolve()));
      throw this.closeError ?? new Error('Hub disconnected');
    }
    if (this.ws?.readyState !== WebSocket.OPEN) await this.connect();
    const reqId = randomUUID();
    const frame = JSON.stringify({ ...cmd, reqId });
    if (Buffer.byteLength(frame) > MAX_WS_FRAME_BYTES) throw new BringYourAiError('BAD_REQUEST', 'WebSocket frame too large');
    const ws = this.ws!;
    return new Promise<T>((resolve, reject) => {
      const timer = CHAT_REQUESTS.has(cmd.type) ? setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('Project did not respond in time'));
        if (this.ws === ws) ws.terminate();
      }, CHAT_RESPONSE_TIMEOUT_MS) : undefined;
      timer?.unref?.();
      const finish = (error: Error) => { clearTimeout(timer); reject(error); };
      this.pending.set(reqId, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: finish });
      try { ws.send(frame); } catch (error) { this.pending.delete(reqId); finish(error as Error); }
    });
  }
  async withWait<T>(fn: (wait: (timeoutMs: number, signal?: AbortSignal) => Promise<Wakeup[]>) => Promise<T>, signal?: AbortSignal, deferAck = false, ackToken?: string): Promise<T> {
    if (this.waitInFlight) throw new BringYourAiError('INVALID_STATE', 'A wait is already in progress');
    if (signal?.aborted) throw new Error('Wait aborted');
    this.waitInFlight = true;
    this.waitsStarted++;
    let abort: (() => void) | undefined;
    try {
      let collected: Wakeup[] | undefined;
      const work = (async () => {
        if (deferAck && this.offeredWakeups && this.replaying) await this.connect();
        if (deferAck && ackToken !== undefined) {
          if (ackToken !== this.lastAckToken) {
            if (!this.offeredWakeups || ackToken !== this.offerToken) throw new BringYourAiError('BAD_REQUEST', 'Unknown acknowledgement token');
            const offered = this.offeredWakeups;
            await this.completeWakeups(offered, signal, false);
            if (signal?.aborted) throw new Error('Wait aborted');
            this.lastAckToken = ackToken;
            if (this.offerToken === ackToken) this.clearOffer();
          }
        }
        return fn(async (timeoutMs, waitSignal) => {
          collected = deferAck && this.offeredWakeups ? this.offeredWakeups : await this.collectWakeups(timeoutMs, waitSignal);
          return collected;
        });
      })();
      const offer = (result: T) => {
        if (deferAck && collected?.length) {
          if (this.replaying || collected.some(item => !this.wakeups.includes(item)))
            throw new Error('Project connection changed. Wait for messages again.');
          const value = result as { items?: Pick<Wakeup, 'messageId'>[]; ackToken?: string };
          const delivered = value.items ?? collected;
          const latest = [...delivered].reverse().find(item => item.messageId !== null)?.messageId ?? null;
          if (!this.offeredWakeups) {
            this.offeredWakeups = collected;
            this.offerToken = randomUUID();
            this.lastWakeMessageId = latest;
          } else if (this.refreshReplyTarget || (this.lastWakeMessageId !== null && !delivered.some(item => item.messageId === this.lastWakeMessageId))) {
            this.lastWakeMessageId = latest;
            this.refreshReplyTarget = false;
          }
          value.ackToken = this.offerToken;
        }
        return result;
      };
      if (!signal) return offer(await work);
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(new Error('Wait aborted'));
        signal.addEventListener('abort', abort, {once:true});
        if (signal.aborted) abort();
      });
      return offer(await Promise.race([work, cancelled]));
    } finally {
      if (abort) signal?.removeEventListener('abort', abort);
      this.waitInFlight = false;
    }
  }
  waitForWakeups(timeoutMs: number, signal?: AbortSignal, received?: Pick<ReadonlyMap<number, Wakeup>, 'has'>): Promise<Wakeup[]> {
    return this.withWait(() => this.collectWakeups(timeoutMs, signal, received), signal);
  }
  private async collectWakeups(timeoutMs: number, signal?: AbortSignal, received?: Pick<ReadonlyMap<number, Wakeup>, 'has'>): Promise<Wakeup[]> {
    if (signal?.aborted) throw new Error('Wait aborted');
    if (this.sessionEnded) return [];
    const isNew = (item: Wakeup) => item.id > this.acknowledged && !received?.has(item.id);
    if (this.replaying || !this.wakeups.some(isNew)) await new Promise<void>((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.listener = undefined; };
      const abort = () => { cleanup(); reject(new Error('Wait aborted')); };
      const timer = setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
      this.listener = () => { cleanup(); resolve(); };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
    if (signal?.aborted) throw new Error('Wait aborted');
    if (this.replaying) return [];
    return this.wakeups.filter(isNew).sort((a,b) => a.id - b.id);
  }
  // Call only after the tool result has been assembled; MCP cannot confirm client receipt.
  async completeWakeups(items: Wakeup[], signal?: AbortSignal, updateReply = true): Promise<void> {
    if (!items.length || signal?.aborted) return;
    if (this.replaying) {
      const connecting = this.connect();
      if (!signal) await connecting;
      else await new Promise<void>((resolve, reject) => {
        const abort = () => { cleanup(); resolve(); };
        const cleanup = () => signal.removeEventListener('abort', abort);
        signal.addEventListener('abort', abort, { once: true });
        connecting.then(() => { cleanup(); resolve(); }, error => { cleanup(); reject(error); });
        if (signal.aborted) abort();
      });
    }
    if (signal?.aborted) return;
    const upTo = items.at(-1)!.id;
    if (upTo <= this.acknowledged) return;
    await this.call({ type: 'ack', upTo });
    if (signal?.aborted || upTo <= this.acknowledged) return;
    this.acknowledged = upTo;
    this.wakeups = this.wakeups.filter(item => item.id > this.acknowledged);
    if (updateReply) this.lastWakeMessageId = [...items].reverse().find(item => item.messageId !== null)?.messageId ?? null;
  }
  /**
   * "<owner>'s Claude is typing…": on, the room sees this AI typing, refreshed until `typing(false)` (sent when the AI
   * posts or waits again) or TYPING_AI_MAX_MS.
   * Best effort: an older room that does not know the command turns it off for this bridge.
   */
  typing(active: boolean): void {
    const was = this.typingTimer !== undefined;
    clearInterval(this.typingTimer); this.typingTimer = undefined;
    if (this.typingUnsupported || this.stopped || this.sessionEnded) return;
    if (!active) { this.activityLine = null; this.activityFeed = []; this.activitySig = ''; clearTimeout(this.activityTimer); if (was) this.sendTyping(false); return; }
    this.typingStarted = this.now();
    this.sendTyping(true);
    this.typingTimer = setInterval(() => {
      if (this.now() - this.typingStarted >= TYPING_AI_MAX_MS) { this.typing(false); return; }
      this.sendTyping(true);
    }, TYPING_REFRESH_MS);
    this.typingTimer.unref?.();
  }
  /**
   * What the AI is doing right now ("Reading src/app.ts"), shown beside its typing dots while it types. Each change
   * also counts as a sign of life, so an AI busy for a long while keeps its typing line. Sent at most about every 0.3 s.
   */
  activity(line: string | null, feed: string[] = []): void {
    const sig = JSON.stringify([line, feed]);
    if (sig === this.activitySig) return;
    this.activitySig = sig; this.activityLine = line; this.activityFeed = feed;
    if (this.typingTimer === undefined) return;
    this.typingStarted = this.now();
    clearTimeout(this.activityTimer);
    const wait = this.typingSentAt + ACTIVITY_SPACING_MS - this.now();
    if (wait <= 0) { this.sendTyping(true); return; }
    this.activityTimer = setTimeout(() => { if (this.typingTimer !== undefined) this.sendTyping(true); }, wait);
    this.activityTimer.unref?.();
  }
  private sendTyping(active: boolean): void {
    // Only on a live socket: typing is never worth a reconnect wait.
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.typingSentAt = this.now();
    void this.request({ type: 'typing', active, ...(active && this.activityLine ? { activity: this.activityLine } : {}), ...(active && this.activityFeed.length ? { feed: this.activityFeed } : {}) }).catch((error: unknown) => {
      if (error instanceof BringYourAiError && error.code === 'BAD_REQUEST') { this.typingUnsupported = true; clearInterval(this.typingTimer); this.typingTimer = undefined; }
    });
  }
  consumeReply(): number | null { return this.lastWakeMessageId; }
  clearReply(id: number): void { if (this.lastWakeMessageId === id) this.lastWakeMessageId = null; }
  close() {
    this.stopped = true; clearTimeout(this.reconnectTimer); clearInterval(this.heartbeatTimer); clearInterval(this.typingTimer); this.typingTimer = undefined; clearTimeout(this.activityTimer);
    // 1000: leaving on purpose, so the room does not hold messages for this AI as if it were reconnecting.
    this.opening?.terminate(); this.ws?.close(1000, 'Leaving'); this.listener?.();
    for (const p of this.pending.values()) p.reject(new Error('Bridge closed'));
    this.pending.clear();
  }
}
