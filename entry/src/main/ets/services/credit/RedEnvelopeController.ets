import { RedEnvelopeClaimResult, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { friendlyFailure } from '../network/UserFacingError';
import { RedEnvelopeService } from './RedEnvelopeService';

export enum RedEnvelopePhase {
  LOADING = 'loading',
  LOGIN = 'login',
  READY = 'ready',
  ERROR = 'error'
}

/** 单页领取流程：浏览/刷新只读，领取只能显式调用；离开后忽略晚到的响应。 */
export class RedEnvelopeController {
  phase: RedEnvelopePhase = RedEnvelopePhase.LOADING;
  detail?: RedEnvelopeDetail;
  claiming: boolean = false;
  loading: boolean = false;
  uncertain: boolean = false;
  message: string = '';
  needsVerification: boolean = false;
  onChange: () => void = () => {};
  onClaimed: () => void = () => {};
  private confirmedAmount: string = '';
  private disposed: boolean = false;
  private readGeneration: number = 0;
  private id: string;
  private service: RedEnvelopeService;

  constructor(id: string, service: RedEnvelopeService) {
    this.id = id;
    this.service = service;
  }

  amount(): string {
    return this.confirmedAmount || this.detail?.userClaimed?.amount || '';
  }

  status(now: number = Date.now()): string {
    if (this.amount().length > 0) {
      return 'claimed';
    }
    if (this.uncertain) {
      return 'uncertain';
    }
    if (!this.detail) {
      return 'unknown';
    }
    const envelope = this.detail.envelope;
    if (envelope.status === 'expired' || Date.parse(envelope.expiresAt) <= now) {
      return 'expired';
    }
    return envelope.status === 'finished' || envelope.remainingCount === 0 ? 'finished' : 'active';
  }

  canClaim(): boolean {
    return !this.disposed && this.phase === RedEnvelopePhase.READY && !this.loading && !this.claiming &&
      !this.needsVerification && this.status() === 'active';
  }

  async load(): Promise<void> {
    if (this.disposed || this.loading || this.claiming) {
      return;
    }
    this.loading = true;
    this.onChange();
    const generation: number = this.readGeneration;
    await this.readDetail(false, generation);
    if (!this.disposed && generation === this.readGeneration) {
      this.loading = false;
      this.onChange();
    }
  }

  // Web 文档跳转或从网页返回后，旧请求不能覆盖新会话的数据；仅失效只读请求，不重发领取。
  invalidateRead(): void {
    this.readGeneration++;
    this.loading = false;
    this.onChange();
  }

  async claim(): Promise<void> {
    if (!this.canClaim()) {
      return;
    }
    this.claiming = true;
    this.message = '';
    this.onChange();
    const result: NetworkResult<RedEnvelopeClaimResult> = await this.service.claim(this.id);
    if (this.disposed) {
      return;
    }
    if (result.success && result.data) {
      this.confirmedAmount = result.data.amount;
      if (this.detail) {
        this.detail = { envelope: result.data.envelope, claims: this.detail.claims, userClaimed: this.detail.userClaimed };
      }
      this.uncertain = false;
      this.onClaimed();
      this.onChange();
    } else {
      // 服务可能已提交事务后才断连/返回 500。此时只查详情，不能把重试当成另一笔领取。
      const notSent: boolean = result.error?.failureKind === NetworkFailureKind.LOCAL_ABORT ||
        result.error?.failureKind === NetworkFailureKind.HOST_NOT_READY;
      // 官方的 NOWAIT 锁冲突在事务写入前返回这条业务错误，允许用户稍后手动再试。
      const busyRejected: boolean = result.error?.userReason === '太火爆啦，稍后再试试吧~';
      this.uncertain = !notSent && !busyRejected && (result.statusCode === 0 || result.statusCode >= 500 ||
        (result.statusCode >= 200 && result.statusCode < 300));
      this.message = this.uncertain ? '领取结果还未确认，请查询结果后再操作' : this.failureMessage(result, '领取');
      this.needsVerification = result.error?.requiresChallenge === true;
      if (result.notLoggedIn) {
        this.requireLogin();
      }
    }
    // 失败与成功均只读复查：接住别人抢完、事务提交后响应丢失、已领取等竞态。
    if (!result.notLoggedIn && !this.needsVerification) {
      await this.readDetail(true);
    }
    if (!this.disposed) {
      this.claiming = false;
      this.onChange();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.onChange = () => {};
    this.onClaimed = () => {};
  }

  private async readDetail(preserveMessage: boolean = false, generation: number = this.readGeneration): Promise<void> {
    const result: NetworkResult<RedEnvelopeDetail> = await this.service.getDetail(this.id);
    if (this.disposed || generation !== this.readGeneration) {
      return;
    }
    this.needsVerification = result.error?.requiresChallenge === true;
    if (result.success && result.data) {
      this.detail = result.data;
      this.phase = RedEnvelopePhase.READY;
      if (result.data.userClaimed) {
        const newlyConfirmed: boolean = this.confirmedAmount.length === 0 && this.uncertain;
        this.confirmedAmount = result.data.userClaimed.amount;
        this.uncertain = false;
        if (newlyConfirmed) {
          this.onClaimed();
        }
      } else if (!preserveMessage) {
        // 正常刷新按当前会话覆盖；POST 后的首次复查则保留刚被服务器确认的金额。
        this.confirmedAmount = '';
      }
      if (this.amount().length > 0 || (!preserveMessage && !this.uncertain)) {
        this.message = '';
      }
    } else if (result.notLoggedIn) {
      this.requireLogin();
      this.message = '登录 LINUX DO Credit 后继续查看这个红包';
    } else {
      this.phase = this.detail ? RedEnvelopePhase.READY : RedEnvelopePhase.ERROR;
      if (this.uncertain) {
        this.message = '暂时查不到领取结果，请稍后再查询';
      } else if (this.amount().length === 0) {
        this.message = this.failureMessage(result, '加载');
      }
    }
  }

  private requireLogin(): void {
    this.phase = RedEnvelopePhase.LOGIN;
    this.detail = undefined;
    this.confirmedAmount = '';
    this.uncertain = false;
  }

  private failureMessage<T>(result: NetworkResult<T>, action: string): string {
    if (!result.error?.userReason && result.statusCode === 403 && !result.error?.requiresChallenge) {
      return 'Credit 暂不允许此操作，请在网页中查看详情';
    }
    if (!result.error?.userReason && result.statusCode >= 500) {
      return 'Credit 暂时繁忙，请稍后重试';
    }
    return friendlyFailure(result, { subject: '红包', action: action });
  }
}
