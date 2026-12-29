import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { PushRelayConfig } from './PushRelayConfig';
import { PushSecretStore } from './PushSecretStore';
import { PushRelayRegistration, PushRelayUser } from './PushSubscriptionService';

// 来源固定在登记时，清理绝不能重新解析当前中继或拿当前账号替代旧账号。
export interface PushRegistrationSource {
  config: PushRelayConfig;
  siteHost: string;
  user: PushRelayUser;
}

export interface PushCleanupRecord {
  source: PushRegistrationSource;
  registration: PushRelayRegistration;
  active: boolean;
}

const STORE_NAME: string = 'app_settings';
const RECORDS_KEY: string = 'push_registration_journal_v1';

/**
 * 中继返回后、站点 subscribe 前写入待清理记录，开启确认后标记 active。
 * active 记录保留原来源，便于换号／退出／改中继清理；待清理记录可在游客冷启动重试。
 * 不保存 device token，其他凭据由系统资产库保管，偏好只存引用。
 */
export class PushCleanupStore {
  private static queue: Promise<void> = Promise.resolve();

  static list(context: common.Context): PushCleanupRecord[] {
    try {
      const raw: string = PushCleanupStore.store(context).getSync(RECORDS_KEY, '') as string;
      if (raw.length === 0) { return []; }
      const records: PushCleanupRecord[] = JSON.parse(PushSecretStore.read(RECORDS_KEY, raw)) as PushCleanupRecord[];
      if (Array.isArray(records) && !records.some((record: PushCleanupRecord) => !PushCleanupStore.valid(record))) {
        return records;
      }
    } catch (_) {
      throw new Error('推送清理记录读取失败，请保留数据，解锁设备后重试');
    }
    throw new Error('推送清理记录损坏，请保留数据并检查原中继订阅');
  }

  static migrate(context: common.Context): Promise<void> {
    return PushCleanupStore.enqueue(async (): Promise<void> => {
      const store: preferences.Preferences = PushCleanupStore.store(context);
      const raw: string = store.getSync(RECORDS_KEY, '') as string;
      if (!raw || raw === '[]' || PushSecretStore.isReference(raw)) { return; }
      PushCleanupStore.list(context); // 校验旧结构，异常时保留唯一来源。
      await PushSecretStore.replace(store, RECORDS_KEY, raw);
    });
  }

  static remember(context: common.Context, source: PushRegistrationSource,
    registration: PushRelayRegistration, active: boolean = false): Promise<void> {
    const record: PushCleanupRecord = { source: source, registration: registration, active: active };
    return PushCleanupStore.update(context, record, false);
  }

  static remove(context: common.Context, record: PushCleanupRecord): Promise<void> {
    return PushCleanupStore.update(context, record, true);
  }

  static sameRegistration(left: PushCleanupRecord, right: PushCleanupRecord): boolean {
    return left.source.config.baseUrl === right.source.config.baseUrl &&
      left.source.siteHost === right.source.siteHost && left.source.user.userId === right.source.user.userId &&
      left.registration.endpoint === right.registration.endpoint;
  }

  private static update(context: common.Context, record: PushCleanupRecord, remove: boolean): Promise<void> {
    return PushCleanupStore.enqueue(async (): Promise<void> => {
      if (!PushCleanupStore.valid(record)) { throw new Error('推送清理记录无效'); }
      const records: PushCleanupRecord[] = PushCleanupStore.list(context)
        .filter((entry: PushCleanupRecord) => !PushCleanupStore.sameRegistration(entry, record));
      if (!remove) { records.push(record); }
      const store: preferences.Preferences = PushCleanupStore.store(context);
      try {
        await PushSecretStore.replace(store, RECORDS_KEY, JSON.stringify(records), records.length > 0);
      } catch (_) {
        throw new Error('推送清理记录未能保存，请勿清除应用数据，联网后重试关闭');
      }
    });
  }

  private static enqueue(task: () => Promise<void>): Promise<void> {
    const operation: Promise<void> = PushCleanupStore.queue.then(task);
    PushCleanupStore.queue = operation.then(() => {}, () => {});
    return operation;
  }

  private static valid(record: PushCleanupRecord): boolean {
    return record !== null && record !== undefined && typeof record.active === 'boolean' &&
      record.source !== null && record.source !== undefined &&
      typeof record.source.siteHost === 'string' && record.source.siteHost.length > 0 &&
      record.source.config !== null && record.source.config !== undefined &&
      typeof record.source.config.baseUrl === 'string' && record.source.config.baseUrl.startsWith('https://') &&
      typeof record.source.config.apiKey === 'string' &&
      record.source.user !== null && record.source.user !== undefined &&
      Number.isInteger(record.source.user.userId) && record.source.user.userId > 0 &&
      typeof record.source.user.username === 'string' && record.source.user.username.length > 0 &&
      record.registration !== null && record.registration !== undefined &&
      typeof record.registration.endpoint === 'string' && record.registration.endpoint.startsWith('https://') &&
      typeof record.registration.p256dh === 'string' && record.registration.p256dh.length > 0 &&
      typeof record.registration.auth === 'string' && record.registration.auth.length > 0;
  }

  private static store(context: common.Context): preferences.Preferences {
    try { return preferences.getPreferencesSync(context, { name: STORE_NAME }); }
    catch (_) { throw new Error('推送清理存储不可用，请保留应用数据后重试'); }
  }
}
