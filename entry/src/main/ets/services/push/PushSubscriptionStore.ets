import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { PushSecretStore } from './PushSecretStore';
import { PushRelayRegistration } from './PushSubscriptionService';
import { SiteScope } from '../site/SiteScope';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';

const PREF_STORE_NAME: string = 'app_settings';
const PREF_KEY_PREFIX: string = 'push_subscription_user_';

/** 带站点后缀的订阅记录键(当前形态)。 */
export function pushSubscriptionKey(userId: number): string {
  return SiteScope.key(`${PREF_KEY_PREFIX}${userId}`);
}

/**
 * 多站改造之前的订阅记录键(不带站点后缀)。
 * 仅 Linux.DO 可只读回退。缺少来源的旧记录保留，不能在同步读取中清空唯一引用。
 */
export function legacyPushSubscriptionKey(userId: number): string {
  return `${PREF_KEY_PREFIX}${userId}`;
}

/**
 * 当前站点能不能认领遗留的旧订阅记录。
 *
 * **只有 linux.do 可以**。旧键是在多站改造之前写下的,那时 AppConstants.BASE_URL 还是
 * 写死的 https://linux.do —— 所以那条记录必然属于 linux.do。若改成"迁给当前站",
 * 一个现在停在自建论坛上的用户会凭空继承一条 linux.do 的订阅记录,
 * 于是拿着别人站的 subId/endpoint 去退订、去自愈,只会把事情搞得更乱。
 */
export function canAdoptLegacySubscription(host: string): boolean {
  return host === LINUX_DO_HOST;
}

export interface StoredPushSubscription {
  desiredEnabled: boolean;
  subId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  updatedAt: number;
}

interface StoredPushSubscriptionPayload {
  desiredEnabled?: boolean;
  subId?: string;
  endpoint?: string;
  p256dh?: string;
  auth?: string;
  updatedAt?: number;
}

export class PushSubscriptionStore {
  private static migrated: boolean = false;

  // 旧键原地保护，不改变归属。同步读取不触发迁移，失败由下一次前台重试。
  static async migrate(context: common.Context): Promise<void> {
    if (PushSubscriptionStore.migrated) { return; }
    const store: preferences.Preferences = PushSubscriptionStore.store(context);
    try {
      const keys: string[] = Object.keys(store.getAllSync());
      for (const key of keys) {
        if (!key.startsWith(PREF_KEY_PREFIX)) { continue; }
        const raw: string = store.getSync(key, '') as string;
        if (raw && !PushSecretStore.isReference(raw)) {
          const payload: StoredPushSubscriptionPayload = JSON.parse(raw) as StoredPushSubscriptionPayload;
          if (payload.desiredEnabled || payload.subId || payload.endpoint || payload.p256dh || payload.auth) {
            await PushSecretStore.replace(store, key, raw);
          }
        }
      }
    } catch (_) { throw new Error('推送订阅迁移未完成'); }
    PushSubscriptionStore.migrated = true;
  }

  static get(context: common.Context, userId: number, host: string = AppConstants.HOST): StoredPushSubscription {
    try {
      const store: preferences.Preferences = PushSubscriptionStore.store(context);
      let key: string = SiteScope.keyFor(`${PREF_KEY_PREFIX}${userId}`, host);
      let raw: string = store.getSync(key, '') as string;
      if (raw.length === 0 && host === AppConstants.HOST && canAdoptLegacySubscription(host)) {
        key = legacyPushSubscriptionKey(userId);
        raw = store.getSync(key, '') as string;
      }
      if (raw.length === 0) {
        return PushSubscriptionStore.empty();
      }
      const payload: StoredPushSubscriptionPayload = JSON.parse(PushSecretStore.read(key, raw)) as StoredPushSubscriptionPayload;
      if (typeof payload.desiredEnabled !== 'boolean' || (payload.desiredEnabled &&
        (!payload.endpoint || !payload.p256dh || !payload.auth || typeof payload.endpoint !== 'string' ||
          typeof payload.p256dh !== 'string' || typeof payload.auth !== 'string'))) {
        throw new Error('推送订阅记录不完整');
      }
      return {
        desiredEnabled: payload.desiredEnabled === true,
        subId: typeof payload.subId === 'string' ? payload.subId : '',
        endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : '',
        p256dh: typeof payload.p256dh === 'string' ? payload.p256dh : '',
        auth: typeof payload.auth === 'string' ? payload.auth : '',
        updatedAt: typeof payload.updatedAt === 'number' ? payload.updatedAt : 0
      };
    } catch (_) {
      throw new Error('推送订阅读取失败，请保留数据，解锁设备后重试');
    }
  }

  static saveEnabled(context: common.Context, userId: number, registration: PushRelayRegistration,
    host: string = AppConstants.HOST): Promise<void> {
    return PushSubscriptionStore.save(context, userId, {
      desiredEnabled: true,
      subId: registration.subId ?? '',
      endpoint: registration.endpoint,
      p256dh: registration.p256dh,
      auth: registration.auth,
      updatedAt: Date.now()
    }, host);
  }

  static saveDisabled(context: common.Context, userId: number, host: string = AppConstants.HOST): Promise<void> {
    return PushSubscriptionStore.save(context, userId, {
      desiredEnabled: false,
      subId: '',
      endpoint: '',
      p256dh: '',
      auth: '',
      updatedAt: Date.now()
    }, host);
  }

  static toRegistration(stored: StoredPushSubscription): PushRelayRegistration | undefined {
    if (stored.endpoint.length === 0 || stored.p256dh.length === 0 || stored.auth.length === 0) {
      return undefined;
    }
    return {
      subId: stored.subId,
      endpoint: stored.endpoint,
      p256dh: stored.p256dh,
      auth: stored.auth
    };
  }

  private static async save(context: common.Context, userId: number, value: StoredPushSubscription, host: string): Promise<void> {
    const store: preferences.Preferences = PushSubscriptionStore.store(context);
    const key: string = SiteScope.keyFor(`${PREF_KEY_PREFIX}${userId}`, host);
    try {
      await PushSecretStore.replace(store, key, JSON.stringify(value), value.desiredEnabled);
    } catch (_) {
      throw new Error('推送开关未能保存，请重试');
    }
  }

  private static empty(): StoredPushSubscription {
    return {
      desiredEnabled: false,
      subId: '',
      endpoint: '',
      p256dh: '',
      auth: '',
      updatedAt: 0
    };
  }

  private static store(context: common.Context): preferences.Preferences {
    try { return preferences.getPreferencesSync(context, { name: PREF_STORE_NAME }); }
    catch (_) { throw new Error('推送开关存储不可用，请保留应用数据后重试'); }
  }
}
