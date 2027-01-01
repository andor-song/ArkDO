import { util } from '@kit.ArkTS';
import { ChallengeState, NetworkResult } from '../network/NetworkTypes';
import { RealtimeStreamClient } from '../network/RealtimeStreamClient';
import { MessageBusData, MessageBusEvent } from './MessageBusEventBus';

export interface NativeBusConfiguration {
  userId: number;
}

export interface NativeBusChannel {
  name: string;
  position: number;
}

// This boundary exposes subscription reads only, never forum business writes.
export interface NativeMessageBusPort {
  readConfig(): Promise<NetworkResult<NativeBusConfiguration>>;
  poll(clientId: string, sequence: number, channels: NativeBusChannel[]): Promise<NetworkResult<string>>;
  // Both operations permanently close this per-start port; recovery needs a new factory result.
  cancel(): void;
  dispose(): void;
}

interface NativeBusCursor {
  position: number;
  initialized: boolean;
}

interface NativeBusRun {
  port: NativeMessageBusPort;
  portClosed: boolean;
  clientId: string;
  sequence: number;
  retryDelayMs: number;
  channels: Map<string, NativeBusCursor>;
  readyChannels: Set<string>;
  ownerTimer?: number;
  requestTimer?: number;
  delayTimer?: number;
  finishRead?: () => void;
  finishDelay?: () => void;
}

interface NativeBusPacketEntry {
  channel?: string;
  message_id?: number;
  data?: Object;
}

const NATIVE_BUS_MAX_CHANNELS: number = 64;
const NATIVE_BUS_MAX_PACKET_LENGTH: number = 1024 * 1024;
const NATIVE_BUS_MAX_ENTRIES: number = 1024;
const RATE_LIMIT_DEFAULT_MS: number = 30000;

export class NativeMessageBus implements RealtimeStreamClient {
  private readonly createPort: () => NativeMessageBusPort;
  private readonly owns: () => boolean;
  private readonly emit: (event: MessageBusEvent) => void;
  private readonly siteEpoch: number;
  private readonly sessionVersion: number;
  private readonly dynamicChannels = new Map<string, NativeBusCursor>();
  private active?: NativeBusRun;
  // 同一账号的前后台切换会重建 port，不能借此提前结束服务端的限流窗口。
  private rateLimitUntil: number = 0;
  private disposed: boolean = false;
  private terminal: boolean = false;

  constructor(createPort: () => NativeMessageBusPort, owns: () => boolean,
    emit: (event: MessageBusEvent) => void, siteEpoch: number, sessionVersion: number) {
    this.createPort = createPort;
    this.owns = owns;
    this.emit = emit;
    this.siteEpoch = siteEpoch;
    this.sessionVersion = sessionVersion;
  }

  startMessageBus(): void {
    this.startRun(1000);
  }

  private startRun(retryDelayMs: number): void {
    if (this.disposed || this.terminal) return;
    if (this.active && this.current(this.active)) return;
    if (!this.owns()) return;
    const run: NativeBusRun = {
      port: this.createPort(), portClosed: false, clientId: '', sequence: 0, retryDelayMs: retryDelayMs,
      channels: new Map<string, NativeBusCursor>(), readyChannels: new Set<string>()
    };
    this.active = run;
    this.watchOwner(run);
    this.publish(run, { type: 'status', stage: 'started', message: 'message bus loop started' });
    this.loop(run);
  }

  stopMessageBus(): void {
    if (this.active) this.retire(this.active);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopMessageBus();
    this.dynamicChannels.clear();
  }

  getMessageBusClientId(): string {
    const run = this.active;
    return run && this.current(run) ? run.clientId : '';
  }

  subscribeChannel(channelName: string, position: number): void {
    if (this.disposed || this.terminal || !this.validChannel(channelName) || !this.validCursor(position) ||
      this.dynamicChannels.has(channelName) || this.dynamicChannels.size >= NATIVE_BUS_MAX_CHANNELS) return;
    const cursor: NativeBusCursor = { position: position, initialized: position >= 0 };
    this.dynamicChannels.set(channelName, cursor);
    const run = this.active;
    if (run && this.current(run) && run.clientId !== '') run.channels.set(channelName, cursor);
  }

  unsubscribeChannel(channelName: string): void {
    if (!this.dynamicChannels.delete(channelName)) return;
    const run = this.active;
    if (run) {
      run.channels.delete(channelName);
      run.readyChannels.delete(channelName);
    }
  }

  private validCursor(value: number): boolean {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= -1;
  }

  private validChannel(name: string): boolean {
    if (typeof name !== 'string' || name.length < 2 || name.length > 256 ||
      !name.startsWith('/') || name.startsWith('//')) return false;
    try {
      const decoded = decodeURIComponent(name);
      if (decoded.startsWith('//') || /[\s?#\\\u0000-\u001f\u007f-\u009f]/.test(decoded)) return false;
      // Core subscriptions derive exclusively from fresh configuration, never a caller's cached identity.
      return decoded !== '/latest' && decoded !== '/new' && decoded !== '/__status' &&
        decoded !== '/notification' && !decoded.startsWith('/notification/');
    } catch (_) {
      return false;
    }
  }

  private current(run: NativeBusRun): boolean {
    if (this.active !== run) return false;
    if (!this.owns()) {
      this.retire(run);
      return false;
    }
    return true;
  }

  private watchOwner(run: NativeBusRun): void {
    // A quiet SDK read must be cancelled even when no response arrives to recheck ownership.
    run.ownerTimer = setTimeout((): void => {
      run.ownerTimer = undefined;
      if (this.current(run)) this.watchOwner(run);
    }, 250);
  }

  private retire(run: NativeBusRun): void {
    if (this.active !== run) return;
    this.active = undefined;
    run.clientId = '';
    if (run.ownerTimer !== undefined) clearTimeout(run.ownerTimer);
    if (run.requestTimer !== undefined) clearTimeout(run.requestTimer);
    if (run.delayTimer !== undefined) clearTimeout(run.delayTimer);
    run.ownerTimer = undefined;
    run.requestTimer = undefined;
    run.delayTimer = undefined;
    // SDK cancellation need not settle its Promise. Release both engine waits ourselves.
    const finishRead = run.finishRead;
    const finishDelay = run.finishDelay;
    run.finishRead = undefined;
    run.finishDelay = undefined;
    if (finishRead) finishRead();
    if (finishDelay) finishDelay();
    this.closePort(run);
  }

  private closePort(run: NativeBusRun): void {
    run.clientId = '';
    if (run.portClosed) return;
    run.portClosed = true;
    try { run.port.cancel(); } catch (_) {}
    try { run.port.dispose(); } catch (_) {}
  }

  private deliver(event: MessageBusEvent): void {
    event.siteEpoch = this.siteEpoch;
    event.sessionVersion = this.sessionVersion;
    try { this.emit(event); } catch (_) {}
  }

  private publish(run: NativeBusRun, event: MessageBusEvent): void {
    if (this.current(run)) this.deliver(event);
  }

  private stopForResult<T>(run: NativeBusRun, result: NetworkResult<T>, stage: string): boolean {
    let type = '';
    if (result.statusCode === 401 || result.notLoggedIn === true || result.loggedOutByServer === true) {
      type = 'session-rejected';
    } else if (result.challengeState === ChallengeState.REQUIRED || result.error?.requiresChallenge === true) {
      type = 'challenge';
    }
    if (type === '') return false;
    if (!this.current(run)) return true;
    // Recovery is user-confirmed and belongs to a new session/engine; start cannot undo this latch.
    this.terminal = true;
    this.retire(run);
    if (!this.disposed && this.owns()) this.deliver({ type: type, stage: stage, statusCode: result.statusCode });
    return true;
  }

  private async read<T>(run: NativeBusRun, operation: () => Promise<NetworkResult<T>>,
    timeoutMs: number): Promise<NetworkResult<T> | undefined> {
    try {
      return await new Promise<NetworkResult<T> | undefined>((resolve, reject): void => {
        run.finishRead = (): void => resolve(undefined);
        run.requestTimer = setTimeout((): void => {
          run.requestTimer = undefined;
          if (!this.current(run)) { resolve(undefined); return; }
          // Cancellation is terminal for the per-start port. Keep only the
          // owned backoff wait alive; no readiness or later I/O may reuse it.
          this.closePort(run);
          reject(new Error('message bus read timeout'));
        }, timeoutMs);
        // Attach both handlers even if cancellation wins: late SDK rejects must be consumed.
        try { operation().then(resolve, reject); } catch (_) { reject(new Error('message bus read failed')); }
      });
    } finally {
      if (run.requestTimer !== undefined) clearTimeout(run.requestTimer);
      run.requestTimer = undefined;
      run.finishRead = undefined;
    }
  }

  private async delay(run: NativeBusRun, ms: number): Promise<void> {
    if (!this.current(run)) return;
    await new Promise<void>((resolve): void => {
      run.finishDelay = resolve;
      run.delayTimer = setTimeout((): void => {
        run.delayTimer = undefined;
        run.finishDelay = undefined;
        resolve();
      }, ms);
    });
  }

  private async backoff(run: NativeBusRun, stage: string, status: number, retryAfterMs?: number): Promise<void> {
    const ms = run.retryDelayMs;
    run.retryDelayMs = Math.min(ms * 2, 30000);
    if (status === 429) {
      const wait = retryAfterMs !== undefined && Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0 ?
        retryAfterMs : RATE_LIMIT_DEFAULT_MS;
      this.rateLimitUntil = Date.now() + Math.max(ms, wait);
    }
    this.error(run, stage, status);
    if (status === 429) return; // 下一轮按截止时间等待，保留 clientId、频道和游标。
    await this.delay(run, ms);
  }

  private error(run: NativeBusRun, stage: string, statusCode: number): void {
    // No exception text, response body, URL, account ID, or shared key enters diagnostics.
    this.publish(run, { type: 'error', stage: stage, statusCode: statusCode, message: 'message bus read failed' });
  }

  private acceptPacket(run: NativeBusRun, raw: string | undefined,
    requested: Map<string, NativeBusCursor>): boolean {
    if (typeof raw !== 'string' || raw.length > NATIVE_BUS_MAX_PACKET_LENGTH) return false;
    let entries: NativeBusPacketEntry[];
    try {
      const parsed: Object = JSON.parse(raw) as Object;
      if (!Array.isArray(parsed) || parsed.length > NATIVE_BUS_MAX_ENTRIES) return false;
      entries = parsed as NativeBusPacketEntry[];
    } catch (_) {
      return false;
    }
    for (const entry of entries) {
      if (!this.current(run)) break;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.channel !== 'string' ||
        !entry.data || typeof entry.data !== 'object' || Array.isArray(entry.data)) continue;
      if (entry.channel === '/__status') {
        const status = entry.data as Record<string, number>;
        for (const name of requested.keys()) {
          if (!this.current(run)) break;
          const cursor = requested.get(name);
          const position = status[name];
          if (!cursor || run.channels.get(name) !== cursor || !this.validCursor(position) ||
            (cursor.initialized && position < cursor.position)) continue;
          cursor.position = position;
          cursor.initialized = true;
          if (!run.readyChannels.has(name)) {
            run.readyChannels.add(name);
            this.publish(run, { type: 'status', stage: 'cursor-ready', channel: name, messageId: position,
              message: 'message bus cursor initialized' });
          }
        }
        continue;
      }
      const cursor = requested.get(entry.channel);
      const id = entry.message_id;
      if (!cursor || run.channels.get(entry.channel) !== cursor || typeof id !== 'number' ||
        !this.validCursor(id) || id < 0 || (cursor.initialized && id <= cursor.position)) continue;
      cursor.position = id;
      cursor.initialized = true;
      this.publish(run, { type: 'message', channel: entry.channel, messageId: id, data: entry.data as MessageBusData });
    }
    return true;
  }

  private async loop(run: NativeBusRun): Promise<void> {
    let configured = false;
    try {
      while (this.current(run)) {
        const remaining = this.rateLimitUntil - Date.now();
        if (remaining > 0) {
          // 分段等待，防止超长 Retry-After 溢出平台的有符号 32 位定时器。
          await this.delay(run, Math.min(remaining, 2147483647));
          continue;
        }
        this.rateLimitUntil = 0;
        const stage = configured ? 'poll-request' : 'config-request';
        try {
          if (!configured) {
            const result = await this.read(run, (): Promise<NetworkResult<NativeBusConfiguration>> =>
              run.port.readConfig(), 15000);
            if (!this.current(run) || !result) return;
            if (this.stopForResult(run, result, 'config-auth')) return;
            if (!result.success || result.statusCode < 200 || result.statusCode >= 300) {
              await this.backoff(run, stage, result.statusCode, result.error?.retryAfterMs);
              continue;
            }
            const config = result.data;
            if (!config || typeof config !== 'object' || Array.isArray(config) ||
              typeof config.userId !== 'number' || !Number.isSafeInteger(config.userId) || config.userId < 0) {
              await this.backoff(run, 'config-parse', result.statusCode);
              continue;
            }
            const clientId = util.generateRandomUUID().replace(/-/g, '').toLowerCase();
            if (!/^[a-f0-9]{32}$/.test(clientId)) throw new Error('message bus client ID unavailable');
            run.channels.set('/latest', { position: -1, initialized: false });
            run.channels.set('/new', { position: -1, initialized: false });
            if (config.userId > 0) run.channels.set(`/notification/${config.userId}`, { position: -1, initialized: false });
            this.dynamicChannels.forEach((cursor: NativeBusCursor, name: string): void => { run.channels.set(name, cursor); });
            run.clientId = clientId;
            configured = true;
            this.publish(run, { type: 'status', stage: 'config-ready', message: `clientId=${clientId}` });
            continue;
          }
          const requested = new Map<string, NativeBusCursor>();
          const channels: NativeBusChannel[] = [];
          run.channels.forEach((cursor: NativeBusCursor, name: string): void => {
            requested.set(name, cursor);
            channels.push({ name: name, position: cursor.position });
          });
          const result = await this.read(run, (): Promise<NetworkResult<string>> =>
            run.port.poll(run.clientId, ++run.sequence, channels), 65000);
          if (!this.current(run) || !result) return;
          if (this.stopForResult(run, result, 'poll-auth')) return;
          if (!result.success || result.statusCode < 200 || result.statusCode >= 300 ||
            !this.acceptPacket(run, result.data, requested)) {
            await this.backoff(run, 'poll-response', result.statusCode, result.error?.retryAfterMs);
            continue;
          }
          run.retryDelayMs = 1000;
          // Even an immediate empty SDK response must yield to the UI, not spin through microtasks.
          await this.delay(run, 100);
        } catch (_) {
          if (!this.current(run)) return;
          await this.backoff(run, stage, 0);
          if (run.portClosed && this.current(run)) {
            const retryDelayMs = run.retryDelayMs;
            this.retire(run);
            this.startRun(retryDelayMs);
            return;
          }
        }
      }
    } finally {
      if (this.active === run) this.retire(run);
    }
  }
}
