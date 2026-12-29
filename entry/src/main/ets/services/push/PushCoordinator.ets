import { common } from '@kit.AbilityKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { Log } from '../logging/Log';
import { User } from '../../models/User';
import { JsonNetworkClient } from '../network/NetworkTypes';
import { PushNotificationPermissionResult, PushNotificationPermissionService } from './PushNotificationPermissionService';
import {
  PushRegistrationGuard, PushRegistrationResult, PushRelayClient, PushRelayRegistration, PushRelayUser,
  PushStatusResult, PushSubscriptionService
} from './PushSubscriptionService';
import { HarmonyPushTokenProvider } from './HarmonyPushTokenProvider';
import { HttpPushRelayClient } from './PushRelayClient';
import { needsRelayConsent, PushRelayConfig, resolvePushRelayConfig } from './PushRelayConfig';
import { PushSubscriptionStore, StoredPushSubscription } from './PushSubscriptionStore';
import { PushCleanupRecord, PushCleanupStore, PushRegistrationSource } from './PushCleanupStore';
import { SiteScope } from '../site/SiteScope';
import { CurrentSite } from '../site/CurrentSite';
import { SessionEventBus } from '../session/SessionEventBus';

const LOG_TAG: string = '[ArkDO][PushCoordinator]';
const PUSH_RECONCILE_MAX_ATTEMPTS: number = 3;
export type ContextFn = () => common.UIAbilityContext | undefined;
export type CurrentUserFn = () => User | undefined;
export type BridgeFn = () => JsonNetworkClient;

interface PushOperation {
  epoch: number;
  siteEpoch: number;
  sessionVersion: number;
  source: PushRegistrationSource;
}

interface PushCheckpoint {
  record?: PushCleanupRecord;
}

// Token await 后、真正外发前再核对。退订不受同意门限制，撤回后仍可清理。
class ConsentCheckedRelayClient implements PushRelayClient {
  private relay: PushRelayClient;
  private checkAccess: () => void;
  constructor(relay: PushRelayClient, checkAccess: () => void) {
    this.relay = relay;
    this.checkAccess = checkAccess;
  }
  ensure(token: string, user: PushRelayUser, subId?: string): Promise<PushRelayRegistration> {
    this.checkAccess();
    return this.relay.ensure(token, user, subId);
  }
  disable(registration: PushRelayRegistration, user?: PushRelayUser): Promise<void> {
    return this.relay.disable(registration, user);
  }
  sendTest(registration: PushRelayRegistration, user: PushRelayUser, token: string): Promise<void> {
    this.checkAccess();
    return this.relay.sendTest(registration, user, token);
  }
}

/** 依赖仍按闭包惰性取值；所有登记／清理串行，关闭在入队前同步作废旧操作。 */
export class PushCoordinator {
  private getContext: ContextFn;
  private getUser: CurrentUserFn;
  private getBridge: BridgeFn;
  private permissionService: PushNotificationPermissionService = new PushNotificationPermissionService();
  private operationEpoch: number = 0;
  private queue: Promise<void> = Promise.resolve();
  private reconcileInFlight: boolean = false;
  private reconcileGeneration: number = 0;
  private reconcileAccountKey: string = '';
  private reconcileAttempts: number = 0;
  // 仅在磁盘同时不可写、远端同时离线时兜底；不能将这种情况报告为安全关闭。
  private emergencyCleanup: PushCleanupRecord[] = [];

  constructor(getContext: ContextFn, getUser: CurrentUserFn, getBridge: BridgeFn) {
    this.getContext = getContext;
    this.getUser = getUser;
    this.getBridge = getBridge;
  }

  async enable(): Promise<PushRegistrationResult> { return this.ensure(true); }

  async refreshStatus(): Promise<PushStatusResult> {
    const context: common.UIAbilityContext | undefined = this.getContext();
    const user: User | undefined = this.getUser();
    if (!context || !user || user.id <= 0 || !user.username) {
      return { enabled: false, message: '请先登录论坛账号' };
    }
    try {
      if (PushCleanupStore.list(context).some((record: PushCleanupRecord) =>
        !record.active && record.source.siteHost === AppConstants.HOST && record.source.user.userId === user.id)) {
        return { enabled: false, message: '关闭待完成，联网后将重试清理原中继' };
      }
      const stored: StoredPushSubscription = PushSubscriptionStore.get(context, user.id);
      if (!stored.desiredEnabled || !PushSubscriptionStore.toRegistration(stored)) {
        return { enabled: false, message: '未开启' };
      }
      const operation: PushOperation = this.capture(user, resolvePushRelayConfig(context));
      const permission: PushNotificationPermissionResult = await this.permissionService.checkEnabled();
      if (!this.identityCurrent(operation)) { return { enabled: false, message: '账号或推送操作已变更，请重试' }; }
      return { enabled: true, message: permission.enabled ? '已开启' : permission.message };
    } catch (_) {
      return { enabled: false, message: '推送状态读取失败，请检查清理记录' };
    }
  }

  async ensure(requestPermission: boolean): Promise<PushRegistrationResult> {
    const context: common.UIAbilityContext | undefined = this.getContext();
    const user: User | undefined = this.getUser();
    if (!context) { return { success: false, message: '通知权限申请失败：缺少 AbilityContext' }; }
    if (!user || user.id <= 0 || !user.username) { return { success: false, message: '请先登录论坛账号' }; }
    const config: PushRelayConfig = resolvePushRelayConfig(context);
    if (!config.baseUrl) { return { success: false, message: '未配置推送中继，请在设置中填写中继地址' }; }
    const accessError: string = this.relayAccessError(context, config);
    if (accessError) { return { success: false, message: accessError }; }
    const operation: PushOperation = this.capture(user, config);
    return this.enqueue(async (): Promise<PushRegistrationResult> => {
      const checkpoint: PushCheckpoint = {};
      let committed: boolean = false;
      try {
        this.checkOperation(context, operation);
        const permission: PushNotificationPermissionResult = requestPermission
          ? await this.permissionService.ensureEnabled(context) : await this.permissionService.checkEnabled();
        this.checkOperation(context, operation);
        if (!permission.enabled) { return { success: false, message: permission.message }; }
        if (!await this.retryRecords(context, operation.source)) {
          return { success: false, message: '原推送订阅尚未清理，请联网后重试关闭' };
        }
        this.checkOperation(context, operation);
        const stored: StoredPushSubscription = PushSubscriptionStore.get(context, operation.source.user.userId, operation.source.siteHost);
        const known: PushCleanupRecord | undefined = this.findRecord(context, operation.source, stored.endpoint);
        if (PushSubscriptionStore.toRegistration(stored) && !known) {
          return { success: false, message: '旧版订阅缺少中继来源，请先核对原中继并清理，未发送旧凭据' };
        }
        const guard: PushRegistrationGuard = {
          check: (): void => this.checkOperation(context, operation),
          registered: async (registration: PushRelayRegistration): Promise<void> => {
            const reusedActive: boolean = stored.desiredEnabled && known?.active === true &&
              this.sameCredentials(known.registration, registration);
            checkpoint.record = { source: operation.source, registration: registration, active: reusedActive };
            await PushCleanupStore.remember(context, operation.source, registration, reusedActive);
          }
        };
        const result: PushRegistrationResult = await this.serviceRef(context, config,
          (): void => this.checkOperation(context, operation), guard, operation.source.siteHost)
          .enable(operation.source.user, known?.registration.subId);
        if (!result.success) {
          if (checkpoint.record && !this.canRetainActive(context, operation, checkpoint.record)) {
            await this.compensate(context, checkpoint.record);
          }
          return result;
        }
        this.checkOperation(context, operation);
        const record: PushCleanupRecord | undefined = checkpoint.record;
        if (!record) { throw new Error('推送登记未取得确认'); }
        await PushSubscriptionStore.saveEnabled(context, operation.source.user.userId, record.registration, operation.source.siteHost);
        committed = true;
        this.checkOperation(context, operation);
        await PushCleanupStore.remember(context, operation.source, record.registration, true);
        this.checkOperation(context, operation);
        return result;
      } catch (error) {
        const retainActive: boolean = checkpoint.record !== undefined && this.canRetainActive(context, operation, checkpoint.record);
        if (checkpoint.record && !retainActive) { await this.compensate(context, checkpoint.record); }
        if (committed && !retainActive) {
          try { await PushSubscriptionStore.saveDisabled(context, operation.source.user.userId, operation.source.siteHost); } catch (_) {}
        }
        return { success: false, message: (error as Error).message || '推送操作失败，请重试' };
      }
    });
  }

  async disable(): Promise<PushRegistrationResult> {
    return this.beginDisable(false);
  }

  async disableForLogout(): Promise<void> {
    const result: PushRegistrationResult = await this.beginDisable(true);
    if (!result.success) { Log.i(`${LOG_TAG} logout cleanup pending; retry record retained`); }
  }

  private beginDisable(logout: boolean): Promise<PushRegistrationResult> {
    this.operationEpoch++;
    const context: common.UIAbilityContext | undefined = this.getContext();
    const user: User | undefined = this.getUser();
    if (!context || !user || user.id <= 0 || !user.username) {
      return Promise.resolve<PushRegistrationResult>({ success: false, message: '请先登录论坛账号' });
    }
    const operation: PushOperation = this.capture(user, resolvePushRelayConfig(context));
    return this.enqueue(async (): Promise<PushRegistrationResult> => {
      try {
        await this.persistEmergency(context);
        const stored: StoredPushSubscription = PushSubscriptionStore.get(context, operation.source.user.userId, operation.source.siteHost);
        const records: PushCleanupRecord[] = PushCleanupStore.list(context).filter((record: PushCleanupRecord) =>
          record.source.user.userId === operation.source.user.userId && record.source.siteHost === operation.source.siteHost);
        if (PushSubscriptionStore.toRegistration(stored) && !records.some((record: PushCleanupRecord) =>
          record.registration.endpoint === stored.endpoint)) {
          return { success: false, message: '旧版订阅缺少中继来源，已保留记录，请核对原中继后清理' };
        }
        // 先保存关闭意向；只有 journal 已知来源的登记才允许清除旧 Store 凭据。
        for (const record of records) {
          await PushCleanupStore.remember(context, record.source, record.registration);
        }
        await PushSubscriptionStore.saveDisabled(context, operation.source.user.userId, operation.source.siteHost);
        let complete: boolean = true;
        for (const record of records) {
          if (!await this.cleanRecord(context, record, logout ? 'logout' : 'normal', operation)) { complete = false; }
        }
        return { success: complete, message: complete ? '推送订阅已关闭' : '关闭待完成，已保留原中继记录，联网后重试' };
      } catch (error) {
        return { success: false, message: (error as Error).message || '关闭未完成，已保留清理记录' };
      }
    });
  }

  /** 冷启动／前台包括游客都可重试，只访问原中继，不携带当前论坛 Cookie。 */
  async retryPendingCleanup(): Promise<void> {
    const context: common.UIAbilityContext | undefined = this.getContext();
    if (!context) { return; }
    await this.enqueue(async (): Promise<void> => {
      try { await this.retryRecords(context); } catch (_) { Log.i(`${LOG_TAG} cleanup retry pending`); }
    });
  }

  private async retryRecords(context: common.Context, desired?: PushRegistrationSource): Promise<boolean> {
    try {
      await this.persistEmergency(context);
      await PushCleanupStore.migrate(context);
      await PushSubscriptionStore.migrate(context);
    } catch (_) { throw new Error('推送记录保存失败，请保留数据，解锁设备后重试'); }
    let complete: boolean = true;
    const user: User | undefined = this.getUser();
    const config: PushRelayConfig = desired?.config ?? resolvePushRelayConfig(context);
    for (const record of PushCleanupStore.list(context)) {
      const stored: StoredPushSubscription = PushSubscriptionStore.get(context, record.source.user.userId, record.source.siteHost);
      const sameOwner: boolean = user !== undefined && user.id === record.source.user.userId &&
        user.username === record.source.user.username && record.source.siteHost === AppConstants.HOST;
      const sameRelay: boolean = config.baseUrl === record.source.config.baseUrl && config.apiKey === record.source.config.apiKey;
      if (record.active && sameOwner && sameRelay && stored.desiredEnabled) { continue; }
      if (!await this.cleanRecord(context, record)) { complete = false; }
    }
    return complete;
  }

  private async persistEmergency(context: common.Context): Promise<void> {
    const emergency: PushCleanupRecord[] = this.emergencyCleanup.slice();
    for (const record of emergency) {
      await PushCleanupStore.remember(context, record.source, record.registration);
    }
    this.emergencyCleanup = [];
  }

  private async cleanRecord(context: common.Context, record: PushCleanupRecord, mode: string = 'relay',
    operation?: PushOperation): Promise<boolean> {
    try {
      await PushCleanupStore.remember(context, record.source, record.registration);
      const stored: StoredPushSubscription = PushSubscriptionStore.get(context, record.source.user.userId, record.source.siteHost);
      if (stored.endpoint === record.registration.endpoint) {
        await PushSubscriptionStore.saveDisabled(context, record.source.user.userId, record.source.siteHost);
      }
      const relay: HttpPushRelayClient = this.relayFor(record.source);
      if (mode === 'relay') { await relay.disable(record.registration, record.source.user); }
      else {
        const service: PushSubscriptionService = new PushSubscriptionService(this.getBridge(), new HarmonyPushTokenProvider(), relay);
        const canUnsubscribe: () => boolean = (): boolean => operation !== undefined && this.identityCurrent(operation);
        const result: PushRegistrationResult = mode === 'logout'
          ? await service.disableForLogout(record.registration, record.source.user, canUnsubscribe)
          : await service.disable(record.registration, record.source.user, canUnsubscribe);
        if (!result.success) { return false; }
      }
      await PushCleanupStore.remove(context, record);
      return true;
    } catch (_) {
      return false;
    }
  }

  private async compensate(context: common.Context, record: PushCleanupRecord): Promise<void> {
    if (await this.cleanRecord(context, record)) { return; }
    // checkpoint 自身落盘失败时仍立即补偿；再次失败则留进程内重试，明确不报开启／关闭成功。
    try {
      await this.relayFor(record.source).disable(record.registration, record.source.user);
      try { await PushCleanupStore.remove(context, record); } catch (_) {}
    } catch (_) {
      if (!this.emergencyCleanup.some((entry: PushCleanupRecord) => PushCleanupStore.sameRegistration(entry, record))) {
        this.emergencyCleanup.push(record);
      }
    }
  }

  async reconcile(force: boolean): Promise<void> {
    const context: common.UIAbilityContext | undefined = this.getContext();
    const user: User | undefined = this.getUser();
    if (!context || !user || user.id <= 0 || !user.username || this.reconcileInFlight) { return; }
    const accountKey: string = SiteScope.key(`${user.id}`);
    if (accountKey !== this.reconcileAccountKey) { this.reconcileAttempts = 0; }
    else if (!force && this.reconcileAttempts >= PUSH_RECONCILE_MAX_ATTEMPTS) { return; }
    try {
      if (!PushSubscriptionStore.get(context, user.id).desiredEnabled) { this.reconcileAccountKey = accountKey; return; }
    } catch (_) { return; }
    if (!force && accountKey === this.reconcileAccountKey && this.reconcileAttempts === 0) { return; }
    this.reconcileInFlight = true;
    this.reconcileAccountKey = accountKey;
    const generation: number = this.reconcileGeneration;
    try {
      const result: PushRegistrationResult = await this.ensure(false);
      if (generation !== this.reconcileGeneration) { return; }
      this.reconcileAttempts = result.success ? 0 : this.reconcileAttempts + 1;
      Log.i(`${LOG_TAG} reconcile success=${result.success} attempts=${this.reconcileAttempts}`);
    } catch (_) {
      if (generation === this.reconcileGeneration) { this.reconcileAttempts++; }
    } finally {
      if (generation === this.reconcileGeneration) { this.reconcileInFlight = false; }
    }
  }

  serviceRef(context: common.Context, config: PushRelayConfig = resolvePushRelayConfig(context),
    check?: () => void, guard?: PushRegistrationGuard, siteHost: string = AppConstants.HOST): PushSubscriptionService {
    return new PushSubscriptionService(this.getBridge(), new HarmonyPushTokenProvider(),
      new ConsentCheckedRelayClient(new HttpPushRelayClient(config.baseUrl, config.apiKey, siteHost), (): void => {
        const accessError: string = this.relayAccessError(context, config);
        if (accessError) { throw new Error(accessError); }
        if (check) { check(); }
      }), guard);
  }

  async sendTest(): Promise<PushStatusResult> {
    const context: common.UIAbilityContext | undefined = this.getContext();
    const user: User | undefined = this.getUser();
    if (!context || !user || user.id <= 0 || !user.username) { return { enabled: false, message: '请先登录论坛账号' }; }
    const operation: PushOperation = this.capture(user, resolvePushRelayConfig(context));
    const result: PushRegistrationResult = await this.ensure(false);
    if (!result.success) { return { enabled: false, message: result.message }; }
    return this.enqueue(async (): Promise<PushStatusResult> => {
      try {
        this.checkOperation(context, operation);
        const stored: StoredPushSubscription = PushSubscriptionStore.get(context, operation.source.user.userId, operation.source.siteHost);
        const registration: PushRelayRegistration | undefined = PushSubscriptionStore.toRegistration(stored);
        if (!stored.desiredEnabled || !registration) { return { enabled: false, message: '推送订阅已关闭' }; }
        return await this.serviceRef(context, operation.source.config,
          (): void => this.checkOperation(context, operation), undefined, operation.source.siteHost)
          .sendTest(registration, operation.source.user);
      } catch (error) {
        return { enabled: false, message: (error as Error).message || '测试推送已取消' };
      }
    });
  }

  resetReconcileState(): void {
    this.operationEpoch++;
    this.reconcileGeneration++;
    this.reconcileInFlight = false;
    this.reconcileAccountKey = '';
    this.reconcileAttempts = 0;
  }

  private capture(user: User, config: PushRelayConfig): PushOperation {
    return { epoch: this.operationEpoch, siteEpoch: CurrentSite.epoch, sessionVersion: SessionEventBus.getCurrentVersion(),
      source: { config: { baseUrl: config.baseUrl, apiKey: config.apiKey }, siteHost: AppConstants.HOST,
        user: { userId: user.id, username: user.username } } };
  }

  private identityCurrent(operation: PushOperation): boolean {
    const user: User | undefined = this.getUser();
    return operation.epoch === this.operationEpoch && CurrentSite.isCurrentEpoch(operation.siteEpoch) &&
      operation.sessionVersion === SessionEventBus.getCurrentVersion() && operation.source.siteHost === AppConstants.HOST &&
      user !== undefined && user.id === operation.source.user.userId && user.username === operation.source.user.username;
  }

  private checkOperation(context: common.Context, operation: PushOperation): void {
    const error: string = this.relayAccessError(context, operation.source.config);
    if (error) { throw new Error(error); }
    if (!this.identityCurrent(operation)) { throw new Error('账号或推送操作已变更，旧操作已取消'); }
  }

  private relayAccessError(context: common.Context, expected: PushRelayConfig): string {
    if (needsRelayConsent(context)) { return '请先在设置中阅读并同意推送中继说明'; }
    const current: PushRelayConfig = resolvePushRelayConfig(context);
    return current.baseUrl === expected.baseUrl && current.apiKey === expected.apiKey ? '' : '推送中继配置已变更，请重试';
  }

  private findRecord(context: common.Context, source: PushRegistrationSource, endpoint: string): PushCleanupRecord | undefined {
    return PushCleanupStore.list(context).find((record: PushCleanupRecord) => record.source.user.userId === source.user.userId &&
      record.source.siteHost === source.siteHost && record.source.config.baseUrl === source.config.baseUrl &&
      record.registration.endpoint === endpoint);
  }

  private relayFor(source: PushRegistrationSource): HttpPushRelayClient {
    return new HttpPushRelayClient(source.config.baseUrl, source.config.apiKey, source.siteHost);
  }

  private sameCredentials(left: PushRelayRegistration, right: PushRelayRegistration): boolean {
    return left.endpoint === right.endpoint && left.subId === right.subId &&
      left.p256dh === right.p256dh && left.auth === right.auth;
  }

  private canRetainActive(context: common.Context, operation: PushOperation, record: PushCleanupRecord): boolean {
    if (!record.active) { return false; }
    try {
      this.checkOperation(context, operation);
      // 已在登记前确认原订阅开启且凭据未变。关闭会同步作废 epoch，存储暂时不可读不代表用户撤回。
      return true;
    } catch (_) { return false; }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result: Promise<T> = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }
}
