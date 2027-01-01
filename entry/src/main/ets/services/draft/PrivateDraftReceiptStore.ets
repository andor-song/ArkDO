import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { Draft } from '../../models/Draft';

type PrivateDraftReceipt = 'checking' | 'sent' | 'pending';
export type PrivateDraftStatus = PrivateDraftReceipt | 'ready' | 'busy' | 'unavailable';

// 单站、同一 ArkUI 进程内共享。仅保存草稿身份和回执，不保存收件人、标题或正文。
// checking 必须先于 POST 落盘；只有当前进程能分辨仍在发送和需要人工核对的请求。
export class PrivateDraftReceiptStore {
  private static store?: preferences.Preferences;
  private static overrides: Map<string, PrivateDraftStatus> = new Map();
  private static reviews: Map<string, number> = new Map();
  private static nextReview: number = 0;
  private static cacheInvalid: boolean = false;

  static init(context: common.Context): void {
    if (PrivateDraftReceiptStore.store) return;
    try {
      PrivateDraftReceiptStore.store = preferences.getPreferencesSync(context, { name: 'private_draft_receipts_v1' });
    } catch (_) {
      // 读取失败与无记录不同；后者才可以发送。
      PrivateDraftReceiptStore.store = undefined;
    }
  }

  static key(userId: number, draft: Draft): string {
    // 删除再首存可能复用 key 和 sequence，以创建时间区分。旧版缺此字段时保守按同版处理。
    const created = draft.createdAt ?? '';
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(draft.sequence) || draft.sequence < 0 ||
      !/^[A-Za-z0-9_.-]{1,128}$/.test(draft.draftKey) || !/^[0-9T:.+Z-]{0,40}$/.test(created)) return '';
    return `${userId}:${draft.draftKey}:${draft.sequence}:${created}`;
  }

  static read(key: string): PrivateDraftStatus {
    const local = PrivateDraftReceiptStore.overrides.get(key);
    if (local) return local;
    const store = PrivateDraftReceiptStore.store;
    if (!key || !store || PrivateDraftReceiptStore.cacheInvalid) return 'unavailable';
    try {
      if (!store.hasSync(key)) return 'ready';
      const value = store.getSync(key, '');
      if (value === 'checking' || value === 'sent' || value === 'pending') return value;
    } catch (_) { /* 不用空值覆盖损坏或暂时不可读的记录。 */ }
    return 'unavailable';
  }

  static begin(key: string): boolean {
    if (PrivateDraftReceiptStore.read(key) !== 'ready' ||
      !PrivateDraftReceiptStore.commit(key, undefined, 'checking')) return false;
    PrivateDraftReceiptStore.overrides.set(key, 'busy');
    return true;
  }

  static rejected(statusCode: number): boolean {
    return [400, 401, 403, 404, 409, 413, 422, 429].includes(statusCode);
  }

  static finish(key: string, result: PrivateDraftReceipt | 'rejected'): void {
    if (PrivateDraftReceiptStore.overrides.get(key) !== 'busy') return;
    PrivateDraftReceiptStore.overrides.delete(key);
    if (result === 'checking') return;
    const next = result === 'rejected' ? undefined : result;
    if (!PrivateDraftReceiptStore.commit(key, 'checking', next) && next) {
      // 服务端已确认就不能变成失败。磁盘上仍为 checking，重启也不会直接重发。
      PrivateDraftReceiptStore.overrides.set(key, next);
    }
  }

  static review(key: string): number {
    const ticket = ++PrivateDraftReceiptStore.nextReview;
    PrivateDraftReceiptStore.reviews.set(key, ticket);
    return ticket;
  }

  static canReview(key: string, ticket: number): boolean {
    return PrivateDraftReceiptStore.reviews.get(key) === ticket && PrivateDraftReceiptStore.read(key) === 'checking';
  }

  static confirmNotSent(key: string, ticket: number): boolean {
    if (!PrivateDraftReceiptStore.canReview(key, ticket)) return false;
    PrivateDraftReceiptStore.reviews.delete(key);
    return PrivateDraftReceiptStore.commit(key, 'checking', undefined);
  }

  // 只有本机新建稿已按修订号删除后才能回收。论坛稿重现时仍需保留原回执。
  static forgetRemovedLocal(key: string): void {
    if (!key.startsWith('local:')) return;
    const previous = PrivateDraftReceiptStore.read(key);
    if (previous !== 'sent' && previous !== 'pending' && previous !== 'checking') return;
    PrivateDraftReceiptStore.reviews.delete(key);
    PrivateDraftReceiptStore.overrides.delete(key);
    PrivateDraftReceiptStore.commit(key, previous, undefined);
  }

  private static commit(key: string, previous?: PrivateDraftReceipt, next?: PrivateDraftReceipt): boolean {
    const store = PrivateDraftReceiptStore.store;
    if (!store || PrivateDraftReceiptStore.cacheInvalid) return false;
    try {
      if (next) store.putSync(key, next);
      else store.deleteSync(key);
      store.flushSync();
      return true;
    } catch (_) {
      // Preferences 会整表刷盘。恢复写回缓存，防止另一份草稿把失败的解锁操作一同提交。
      try {
        if (previous) store.putSync(key, previous);
        else store.deleteSync(key);
      } catch (_) {
        PrivateDraftReceiptStore.cacheInvalid = true;
      }
      return false;
    }
  }
}
