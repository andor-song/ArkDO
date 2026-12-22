import { RedEnvelopeClaimResult, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { ChallengeState, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { friendlyFailure } from '../network/UserFacingError';
import { LdcCreditEventBus } from './LdcCreditEventBus';
import { LdcCreditSession } from './LdcCreditSession';
import { RedEnvelopeAttempt, RedEnvelopeAttemptStore } from './RedEnvelopeAttemptStore';
import { RedEnvelopeService } from './RedEnvelopeService';

export enum RedEnvelopePhase {
  LOADING = 'loading',
  LOGIN = 'login',
  READY = 'ready',
  ERROR = 'error'
}

/** 浏览/刷新只读；已验证账号 + 持久化意图先于显式领取。未知结果跨页面和进程保持只读。 */
export class RedEnvelopeController {
  phase: RedEnvelopePhase = RedEnvelopePhase.LOADING;
  detail?: RedEnvelopeDetail;
  claiming: boolean = false;
  loading: boolean = false;
  uncertain: boolean = false;
  recordsStale: boolean = false;
  message: string = '';
  needsVerification: boolean = false;
  onChange: () => void = () => {};
  private confirmedAmount: string = '';
  private storageFailed: boolean = false;
  private disposed: boolean = false;
  private readGeneration: number = 0;
  private owner: string = '';
  private ownerVersion: number = -1;
  private id: string;
  private service: RedEnvelopeService;

  constructor(id: string, service: RedEnvelopeService) {
    this.id = id;
    this.service = service;
  }

  setOwner(username: string, version: number): void {
    if (this.disposed) { return; }
    const owner: string = username.toLowerCase();
    if (owner === this.owner && version === this.ownerVersion) { return; }
    this.readGeneration++;
    this.owner = owner;
    this.ownerVersion = version;
    this.loading = false;
    this.claiming = false;
    this.detail = undefined;
    this.confirmedAmount = '';
    this.uncertain = false;
    this.recordsStale = false;
    this.storageFailed = false;
    this.needsVerification = false;
    this.message = '';
    this.phase = RedEnvelopePhase.LOADING;
    if (owner.length > 0) { this.restoreAttempt(); }
    this.onChange();
  }

  amount(): string { return this.confirmedAmount; }

  status(now: number = Date.now()): string {
    if (this.amount().length > 0) { return 'claimed'; }
    if (this.uncertain) { return 'uncertain'; }
    if (!this.detail) { return 'unknown'; }
    const envelope = this.detail.envelope;
    if (envelope.status === 'expired' || Date.parse(envelope.expiresAt) <= now) { return 'expired'; }
    return envelope.status === 'finished' || envelope.remainingCount === 0 ? 'finished' : 'active';
  }

  canClaim(): boolean {
    return this.isCurrent(this.readGeneration) && !this.storageFailed && this.phase === RedEnvelopePhase.READY &&
      !this.loading && !this.claiming && !this.needsVerification && this.status() === 'active';
  }

  async load(): Promise<void> {
    if (!this.isCurrent(this.readGeneration) || this.loading || this.claiming) { return; }
    const generation: number = this.readGeneration;
    this.loading = true;
    this.onChange();
    await this.readDetail(generation);
    if (this.isCurrent(generation)) {
      this.loading = false;
      this.onChange();
    }
  }

  // 文档变化会撤销领取资格；必须重新用 user-info 验证账号才能继续。
  invalidateRead(): void { this.setOwner('', -1); }

  async claim(): Promise<void> {
    if (!this.canClaim()) { return; }
    const owner: string = this.owner;
    const generation: number = this.readGeneration;
    this.claiming = true;
    this.message = '';
    this.onChange();
    let acquired: boolean = false;
    try {
      acquired = await RedEnvelopeAttemptStore.acquire(owner, this.id);
    } catch (_) {
      if (this.isCurrent(generation)) {
        this.storageFailed = true;
        this.claiming = false;
        this.message = '无法保存领取状态，暂时只能查看红包；请检查设备存储后重新打开';
        this.onChange();
      }
      return;
    }
    if (!this.isCurrent(generation)) {
      // 此时尚未调用领取接口，允许安全撤销；落盘失败仍保留锁。
      if (acquired) { try { await RedEnvelopeAttemptStore.release(owner, this.id); } catch (_) {} }
      return;
    }
    if (!acquired) {
      this.restoreAttempt();
      this.claiming = false;
      this.onChange();
      return;
    }

    // 即将提交，所有之前启动的余额查询都已陈旧；身份保持不变。
    this.invalidateBalance();
    let result: NetworkResult<RedEnvelopeClaimResult>;
    try {
      result = await this.service.claim(this.id);
    } catch (_) {
      // 抛错不能证明没有提交。持久锁已存在，只允许后续 GET 查询。
      result = { success: false, statusCode: 0, challengeState: ChallengeState.NONE };
    }
    const success: boolean = result.success && result.data !== undefined;
    const notSent: boolean = result.error?.failureKind === NetworkFailureKind.LOCAL_ABORT ||
      result.error?.failureKind === NetworkFailureKind.HOST_NOT_READY;
    const rejected: boolean = notSent || result.error?.userReason === '太火爆啦，稍后再试试吧~' ||
      (result.statusCode >= 400 && result.statusCode < 500);
    let persistenceFailed: boolean = false;
    // 必须先处理全局结果，再检查页面生命周期。离开页面不是丢弃真实到账的理由。
    try {
      if (success && result.data) { await RedEnvelopeAttemptStore.confirm(owner, this.id, result.data.amount); }
      else if (rejected) { await RedEnvelopeAttemptStore.release(owner, this.id); }
    } catch (_) { persistenceFailed = true; }
    if (success || !rejected) { this.invalidateBalance(); }
    if (!this.isCurrent(generation)) { return; }

    if (success && result.data) {
      this.confirmedAmount = result.data.amount;
      this.uncertain = false;
      this.recordsStale = true;
      if (this.detail) {
        this.detail = { envelope: result.data.envelope, claims: this.detail.claims, userClaimed: this.detail.userClaimed };
      }
    } else {
      this.uncertain = !rejected || persistenceFailed;
      this.message = this.uncertain ? '领取结果还未确认，请查询结果；不会再次提交领取' : this.failureMessage(result, '领取');
      this.needsVerification = result.error?.requiresChallenge === true;
      if (result.notLoggedIn) { this.requireLogin(); return; }
    }
    this.onChange();
    if (!this.needsVerification) { await this.readDetail(generation, !success && rejected); }
    if (this.isCurrent(generation)) {
      this.claiming = false;
      this.onChange();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.readGeneration++;
    this.onChange = () => {};
  }

  private isCurrent(generation: number): boolean {
    return !this.disposed && generation === this.readGeneration && this.owner.length > 0 &&
      this.ownerVersion === LdcCreditSession.getVersion() &&
      this.owner === LdcCreditSession.getVerifiedUsername().toLowerCase();
  }

  private restoreAttempt(): void {
    try {
      const attempt: RedEnvelopeAttempt | undefined = RedEnvelopeAttemptStore.read(this.owner, this.id);
      this.uncertain = attempt?.state === 'pending';
      this.confirmedAmount = attempt?.state === 'confirmed' ? attempt.amount : '';
      this.recordsStale = this.confirmedAmount.length > 0;
      if (this.uncertain) { this.message = '有一笔领取结果待确认，仅查询结果，不会再次提交领取'; }
    } catch (_) {
      this.storageFailed = true;
      this.message = '无法读取本地领取状态，暂时只能查看红包；请勿清除应用数据重试领取';
    }
  }

  private async readDetail(generation: number, preserveMessage: boolean = false): Promise<void> {
    const result: NetworkResult<RedEnvelopeDetail> = await this.service.getDetail(this.id);
    if (!this.isCurrent(generation)) { return; }
    this.needsVerification = result.error?.requiresChallenge === true;
    if (result.success && result.data) {
      const mine = result.data.userClaimed;
      // Cookie 在验证后发生变化时，不能把另一个账号的到账金额写进当前账号。
      if (mine && mine.username.toLowerCase() !== this.owner) {
        this.setOwner('', -1);
        this.phase = RedEnvelopePhase.LOGIN;
        this.message = 'Credit 账号状态已变化，请重新验证账号';
        this.onChange();
        return;
      }
      this.detail = result.data;
      this.phase = RedEnvelopePhase.READY;
      if (mine) {
        const newlyConfirmed: boolean = this.uncertain;
        this.confirmedAmount = mine.amount;
        this.uncertain = false;
        this.recordsStale = false;
        const owner: string = this.owner;
        try { await RedEnvelopeAttemptStore.confirm(owner, this.id, mine.amount); } catch (_) {}
        if (newlyConfirmed) { this.invalidateBalance(); }
        if (!this.isCurrent(generation)) { return; }
      } else {
        // 未见个人记录并不能证明 POST 没有提交，更不能抹掉已确认到账的金额。
        this.recordsStale = this.confirmedAmount.length > 0;
      }
      if (this.recordsStale) { this.message = '已确认到账，领取记录暂未更新，可单独刷新记录'; }
      else if (!this.uncertain && !this.storageFailed && !preserveMessage) { this.message = ''; }
    } else if (result.notLoggedIn) {
      this.requireLogin();
    } else {
      this.phase = this.detail ? RedEnvelopePhase.READY : RedEnvelopePhase.ERROR;
      this.recordsStale = this.confirmedAmount.length > 0;
      if (this.recordsStale) { this.message = '到账金额已确认，领取记录加载失败，可单独重试记录'; }
      else if (this.uncertain) { this.message = '暂时查不到领取结果，请稍后再查询；不会再次提交领取'; }
      else { this.message = this.failureMessage(result, '加载'); }
    }
  }

  private requireLogin(): void {
    LdcCreditSession.clearCache();
    this.setOwner('', -1);
    this.phase = RedEnvelopePhase.LOGIN;
    this.message = '登录 LINUX DO Credit 后继续查看这个红包';
    LdcCreditEventBus.notifyCreditChanged();
    this.onChange();
  }

  private invalidateBalance(): void {
    LdcCreditSession.invalidate();
    LdcCreditEventBus.notifyCreditChanged();
  }

  private failureMessage<T>(result: NetworkResult<T>, action: string): string {
    if (!result.error?.userReason && result.statusCode === 403 && !result.error?.requiresChallenge) {
      return 'Credit 暂不允许此操作，请在网页中查看详情';
    }
    if (!result.error?.userReason && result.statusCode >= 500) { return 'Credit 暂时繁忙，请稍后重试'; }
    return friendlyFailure(result, { subject: '红包', action: action });
  }
}
