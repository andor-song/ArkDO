import { RedEnvelope, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { ChallengeState, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { friendlyFailure } from '../network/UserFacingError';
import { LdcCreditEventBus } from './LdcCreditEventBus';
import { LdcCreditSession } from './LdcCreditSession';
import { RedEnvelopeAttempt, RedEnvelopeAttemptStore } from './RedEnvelopeAttemptStore';
import { RedEnvelopeClaimResponse, RedEnvelopeService } from './RedEnvelopeService';

export enum RedEnvelopePhase {
  LOADING = 'loading',
  LOGIN = 'login',
  READY = 'ready',
  ERROR = 'error'
}

export interface RedEnvelopeRefresh {
  owner: string;
  version: number;
  detail: RedEnvelopeDetail;
  amount: string;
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
  dnsError: boolean = false;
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

  setOwner(username: string, version: number, previous?: RedEnvelopeRefresh): void {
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
    this.dnsError = false;
    this.message = '';
    this.phase = RedEnvelopePhase.LOADING;
    if (owner.length > 0) {
      if (previous && previous.owner === owner && previous.version === version &&
        previous.detail.envelope.id === this.id && this.isVerifiedOwner(owner, version)) {
        this.detail = previous.detail;
        this.confirmedAmount = previous.amount;
      }
      this.restoreAttempt();
    }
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

  // 仅供本次手动刷新比较新旧进度。验证期间页面照常清空，换账号、离页或验证失败即丢弃。
  snapshotForRefresh(): RedEnvelopeRefresh | undefined {
    if (!this.detail || !this.isCurrent(this.readGeneration)) { return undefined; }
    return { owner: this.owner, version: this.ownerVersion, detail: this.detail, amount: this.confirmedAmount };
  }

  async claim(): Promise<void> {
    if (!this.canClaim()) { return; }
    const owner: string = this.owner;
    const ownerVersion: number = this.ownerVersion;
    const generation: number = this.readGeneration;
    this.claiming = true;
    this.dnsError = false;
    this.message = '';
    this.onChange();
    if (!this.isCurrent(generation)) { return; }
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
    // 落盘和余额广播都可能让这次点击过时。DoH 完成时在 SDK 边界再检查一次。
    const canDispatch = (): boolean => this.canDispatchClaim(generation);
    const ready: boolean = acquired && canDispatch();
    if (ready) { this.invalidateBalance(owner, ownerVersion); }
    if (!ready || !canDispatch()) {
      // 仅撤销本次获得、且尚未提交的意图。其他页面已确认的回执不会被 release 删除。
      if (acquired) { try { await RedEnvelopeAttemptStore.release(owner, this.id); } catch (_) {} }
      if (!this.isCurrent(generation)) { return; }
      this.restoreAttempt();
      this.claiming = false;
      this.onChange();
      return;
    }

    let result: RedEnvelopeClaimResponse;
    try {
      result = await this.service.claim(this.id, canDispatch);
    } catch (_) {
      // 抛错不能证明没有提交。持久锁已存在，只允许后续 GET 查询。
      result = { success: false, statusCode: 0, challengeState: ChallengeState.NONE };
    }
    const success: boolean = result.success && result.data !== undefined;
    const notSent: boolean = result.error?.failureKind === NetworkFailureKind.LOCAL_ABORT ||
      result.error?.failureKind === NetworkFailureKind.HOST_NOT_READY;
    // 网关错误、验证页或服务端已提示领过时，保留防重锁，等待详情确认到账。
    const rejected: boolean = notSent || result.rejectedByCredit === true;
    let persistenceFailed: boolean = false;
    // 必须先处理全局结果，再检查页面生命周期。离开页面不是丢弃真实到账的理由。
    try {
      if (success && result.data) { await RedEnvelopeAttemptStore.confirm(owner, this.id, result.data.amount); }
      else if (rejected) { await RedEnvelopeAttemptStore.release(owner, this.id); }
    } catch (_) { persistenceFailed = true; }
    if (success || !rejected) { this.invalidateBalance(owner, ownerVersion); }
    if (!this.isCurrent(generation)) { return; }

    if (success && result.data) {
      this.confirmedAmount = result.data.amount;
      this.uncertain = false;
      this.recordsStale = true;
      if (this.detail) {
        this.detail = { envelope: result.data.envelope, claims: this.detail.claims, userClaimed: this.detail.userClaimed };
      }
    } else {
      this.restoreAttempt();
      this.uncertain = !this.confirmedAmount && (this.uncertain || !rejected || persistenceFailed);
      if (!this.storageFailed) {
        this.message = this.uncertain ? '领取结果还未确认，请查询结果；不会再次提交领取' : this.failureMessage(result, '领取');
      }
      this.needsVerification = result.error?.requiresChallenge === true;
      this.dnsError = result.error?.suggestNetworkSettings === true;
      if (result.notLoggedIn) { this.requireLogin(); return; }
    }
    this.onChange();
    if (!this.needsVerification && !(notSent && this.dnsError)) {
      await this.readDetail(generation, !success && rejected);
    }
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
    return !this.disposed && generation === this.readGeneration && this.isVerifiedOwner(this.owner, this.ownerVersion);
  }

  private canDispatchClaim(generation: number): boolean {
    if (!this.isCurrent(generation) || !this.claiming || this.status() !== 'active') { return false; }
    try {
      return RedEnvelopeAttemptStore.read(this.owner, this.id)?.state === 'pending';
    } catch (_) {
      this.storageFailed = true;
      this.message = '无法读取领取状态，未提交领取；请检查设备存储后重新打开';
      return false;
    }
  }

  private isVerifiedOwner(owner: string, version: number): boolean {
    return owner.length > 0 && version === LdcCreditSession.getVersion() &&
      owner === LdcCreditSession.getVerifiedUsername().toLowerCase();
  }

  private restoreAttempt(): void {
    // 已取得的服务器回执优先于本地记录，写入失败时磁盘里可能仍是 pending。
    if (this.confirmedAmount.length > 0) { return; }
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
    if (!this.isCurrent(generation)) { return; }
    const owner: string = this.owner;
    const ownerVersion: number = this.ownerVersion;
    let result: NetworkResult<RedEnvelopeDetail>;
    try {
      result = await this.service.getDetail(this.id);
    } catch (_) {
      // 未预期的只读异常与普通网络失败走同一恢复路径，不丢金额、不重发领取。
      result = { success: false, statusCode: 0, challengeState: ChallengeState.NONE };
    }
    if (!this.isCurrent(generation)) { return; }
    // 另一页已派发的领取可能在这次 GET 期间完成或明确被拒绝。
    if (!result.notLoggedIn && !result.data?.userClaimed) { this.restoreAttempt(); }
    this.needsVerification = result.error?.requiresChallenge === true;
    this.dnsError = result.error?.suggestNetworkSettings === true;
    if (result.success && result.data) {
      const mine = result.data.userClaimed;
      // Cookie 在验证后发生变化时，不能把另一个账号的到账金额写进当前账号。
      if (mine && mine.username.toLowerCase() !== owner) {
        this.setOwner('', -1);
        this.phase = RedEnvelopePhase.LOGIN;
        this.message = 'Credit 账号状态已变化，请重新验证账号';
        this.onChange();
        return;
      }
      // 详情中的红包和记录分别读取。只保留各自已知的进度，不因余量滞后丢掉新的本人回执。
      const previous = this.detail;
      const current = result.data.envelope;
      const envelope = previous ? this.reconcileEnvelope(previous.envelope, current) : current;
      const olderRecords: boolean = !!previous && (result.data.claims.length < previous.claims.length ||
        (!!previous.userClaimed && !mine && result.data.claims.length === previous.claims.length));
      this.detail = {
        envelope: envelope,
        claims: previous && olderRecords ? previous.claims : result.data.claims,
        userClaimed: mine ?? previous?.userClaimed
      };
      this.phase = RedEnvelopePhase.READY;
      if (mine) {
        const newlyConfirmed: boolean = this.uncertain;
        this.confirmedAmount = mine.amount;
        this.uncertain = false;
        this.recordsStale = olderRecords || envelope !== current;
        try { await RedEnvelopeAttemptStore.confirm(owner, this.id, mine.amount); } catch (_) {}
        if (newlyConfirmed) { this.invalidateBalance(owner, ownerVersion); }
        if (!this.isCurrent(generation)) { return; }
      } else {
        // 未见个人记录并不能证明 POST 没有提交，更不能抹掉已确认到账的金额。
        this.recordsStale = this.confirmedAmount.length > 0;
      }
      if (this.recordsStale) { this.message = '到账已确认，以下记录可能尚未更新'; }
      else if (!this.uncertain && !this.storageFailed && !preserveMessage) { this.message = ''; }
    } else if (result.notLoggedIn) {
      this.requireLogin();
    } else {
      // 重新验号后恢复的旧详情只供展示，不能在新详情读取失败时重新开放领取。
      this.recordsStale = this.confirmedAmount.length > 0;
      this.phase = this.detail && (this.phase === RedEnvelopePhase.READY || this.recordsStale) ?
        RedEnvelopePhase.READY : RedEnvelopePhase.ERROR;
      if (this.recordsStale) { this.message = '到账已确认，领取记录加载失败，请重试查询'; }
      else if (this.uncertain) { this.message = '暂时查不到领取结果，请稍后再查询；不会再次提交领取'; }
      else { this.message = this.failureMessage(result, '加载'); }
    }
  }

  private reconcileEnvelope(previous: RedEnvelope, current: RedEnvelope): RedEnvelope {
    // 余量只减不增，已结束的状态独立生效。不能因为过期响应携带较早的余量就重新允许领取。
    const progress = current.remainingCount > previous.remainingCount ? previous : current;
    const status: string = current.status === 'active' ? previous.status : current.status;
    if (status === progress.status) { return progress; }
    return {
      id: progress.id, creatorUsername: progress.creatorUsername, type: progress.type,
      totalAmount: progress.totalAmount, remainingAmount: progress.remainingAmount,
      totalCount: progress.totalCount, remainingCount: progress.remainingCount,
      greeting: progress.greeting, status: status, expiresAt: progress.expiresAt
    };
  }

  private requireLogin(): void {
    LdcCreditSession.clearCache();
    this.setOwner('', -1);
    this.phase = RedEnvelopePhase.LOGIN;
    this.message = '登录 LINUX DO Credit 后继续查看这个红包';
    LdcCreditEventBus.notifyCreditChanged();
    this.onChange();
  }

  // 离页后仍须使原会话的余额失效，但迟到的结果不能打断新会话的验证。
  private invalidateBalance(owner: string, version: number): void {
    if (!this.isVerifiedOwner(owner, version)) { return; }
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
