import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { RedEnvelopeLink } from './RedEnvelopeLink';

export interface RedEnvelopeAttempt {
  state: string;
  amount: string;
}

/** 只存账号、红包 ID 与结果，不存认证信息。未落盘不提交；不确定结果永不自动解锁。 */
export class RedEnvelopeAttemptStore {
  private static store?: preferences.Preferences;
  private static queue: Promise<void> = Promise.resolve();
  private static duringRelease: Map<string, string> = new Map();

  static init(context: common.Context): void {
    try {
      RedEnvelopeAttemptStore.store = preferences.getPreferencesSync(context, { name: 'credit_envelope_attempts' });
    } catch (_) {
      RedEnvelopeAttemptStore.store = undefined;
    }
  }

  /** @throws { Error } 存储或记录异常必须向上传播，领取控制器据此禁止提交。 */
  static read(owner: string, id: string): RedEnvelopeAttempt | undefined {
    const key: string = RedEnvelopeAttemptStore.key(owner, id);
    const store: preferences.Preferences = RedEnvelopeAttemptStore.requireStore();
    const raw: preferences.ValueType = RedEnvelopeAttemptStore.duringRelease.get(key) ?? store.getSync(key, '');
    if (raw === '') { return undefined; }
    if (typeof raw !== 'string' || raw.length > 4096) { throw new Error('Invalid Credit attempt'); }
    const value: RedEnvelopeAttempt = JSON.parse(raw) as RedEnvelopeAttempt;
    if (!value || (value.state !== 'pending' && value.state !== 'confirmed') || typeof value.amount !== 'string' ||
      (value.state === 'pending' ? value.amount !== '' : !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value.amount))) {
      throw new Error('Invalid Credit attempt');
    }
    return { state: value.state, amount: value.amount };
  }

  static acquire(owner: string, id: string): Promise<boolean> {
    return RedEnvelopeAttemptStore.enqueue(async (): Promise<boolean> => {
      if (RedEnvelopeAttemptStore.read(owner, id)) { return false; }
      await RedEnvelopeAttemptStore.write(owner, id, { state: 'pending', amount: '' });
      return true;
    });
  }

  static confirm(owner: string, id: string, amount: string): Promise<void> {
    return RedEnvelopeAttemptStore.enqueue(async (): Promise<void> => {
      if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount)) { throw new Error('Invalid Credit amount'); }
      await RedEnvelopeAttemptStore.write(owner, id, { state: 'confirmed', amount: amount });
    });
  }

  // 仅给明确未提交/被拒绝的请求使用，不提供用户清空未知领取的入口。
  static release(owner: string, id: string): Promise<void> {
    return RedEnvelopeAttemptStore.enqueue(async (): Promise<void> => {
      if (RedEnvelopeAttemptStore.read(owner, id)?.state === 'pending') {
        await RedEnvelopeAttemptStore.write(owner, id);
      }
    });
  }

  private static enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result: Promise<T> = RedEnvelopeAttemptStore.queue.then(operation);
    RedEnvelopeAttemptStore.queue = result.then(() => {}, () => {});
    return result;
  }

  private static key(owner: string, id: string): string {
    if (!owner || owner.length > 200 || owner !== owner.trim() || /[\u0000-\u001f\u007f]/.test(owner) ||
      !RedEnvelopeLink.isValidId(id)) { throw new Error('Invalid Credit attempt identity'); }
    return JSON.stringify([owner.toLowerCase(), id]);
  }

  private static requireStore(): preferences.Preferences {
    if (!RedEnvelopeAttemptStore.store) { throw new Error('Credit attempt storage unavailable'); }
    return RedEnvelopeAttemptStore.store;
  }

  /** @throws { Error } 读取或持久化失败必须拒绝，调用方不得继续领取。 */
  private static async write(owner: string, id: string, value?: RedEnvelopeAttempt): Promise<void> {
    const key: string = RedEnvelopeAttemptStore.key(owner, id);
    const store: preferences.Preferences = RedEnvelopeAttemptStore.requireStore();
    const previous: string = store.getSync(key, '') as string;
    // 删除尚未 flush 时，其他页面仍必须看到旧锁，而不是临时的空缓存。
    if (!value) { RedEnvelopeAttemptStore.duringRelease.set(key, previous); }
    try {
      if (value) { store.putSync(key, JSON.stringify(value)); }
      else { store.deleteSync(key); }
      await store.flush();
    } catch (_) {
      try {
        if (previous) { store.putSync(key, previous); }
        else { store.deleteSync(key); }
      } catch (_) {
        RedEnvelopeAttemptStore.store = undefined;
      }
      throw new Error('Credit attempt persistence failed');
    } finally {
      RedEnvelopeAttemptStore.duringRelease.delete(key);
    }
  }
}
