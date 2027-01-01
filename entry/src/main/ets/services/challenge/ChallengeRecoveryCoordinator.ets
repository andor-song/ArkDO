import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { NativeClearanceContext } from '../network/NativeClearanceContext';
import { Log } from '../logging/Log';
import { JsonNetworkClient } from '../network/NetworkTypes';
import { ChallengeResolutionProbe } from './ChallengeResolutionProbe';
import { ChallengeRecoveryEventBus, ChallengeRecoveryState } from './ChallengeRecoveryEventBus';

export { ChallengeRecoveryState };

const COOLDOWN_MS: number = 30000;

// 可见验证页由 Root 在用户点击后打开，临时 DNS 由页面持有。这里只负责一次原生确认。
export class ChallengeRecoveryCoordinator {
  private state: ChallengeRecoveryState = ChallengeRecoveryState.IDLE;
  private probe: ChallengeResolutionProbe;
  private onRecovered: () => void;
  private cooldownTimer: number = -1;
  private recoveryRound: number = 0;

  constructor(client: JsonNetworkClient, onRecovered: () => void) {
    this.probe = new ChallengeResolutionProbe(client);
    this.onRecovered = onRecovered;
  }

  diagnostic(): string {
    return this.probe.diagnostic();
  }

  getState(): ChallengeRecoveryState {
    return this.state;
  }

  private setState(next: ChallengeRecoveryState): void {
    this.state = next;
    ChallengeRecoveryEventBus.notifyState(next);
  }

  dispose(): void {
    this.reset(ChallengeRecoveryState.IDLE);
  }

  resetForSiteSwitch(): void {
    this.reset(ChallengeRecoveryState.IDLE);
  }

  awaitManualVerification(): void {
    this.reset(ChallengeRecoveryState.DISMISSED);
  }

  // 允许用户在冷却期主动重新验证。上一次原生确认未结束时不再打开第二页。
  notifySheetOpened(): boolean {
    if (this.state === ChallengeRecoveryState.CONFIRMING) return false;
    if (this.state !== ChallengeRecoveryState.AWAITING_SHEET) {
      this.reset(ChallengeRecoveryState.AWAITING_SHEET);
    }
    return true;
  }

  // 关闭未完成的页面无需计时或重试。成功信号引起的关闭不取消已发出的原生确认。
  notifySheetDismissed(): void {
    if (this.state === ChallengeRecoveryState.AWAITING_SHEET) {
      this.awaitManualVerification();
    }
  }

  async notifySheetResolved(publicDns?: () => PublicDnsPolicy,
    ownsSession?: () => boolean): Promise<boolean | undefined> {
    if (this.state !== ChallengeRecoveryState.AWAITING_SHEET) return undefined;
    const round = this.recoveryRound;
    const generation = NativeClearanceContext.generation();
    const current = (): boolean => generation === NativeClearanceContext.generation() &&
      (!ownsSession || ownsSession());
    this.setState(ChallengeRecoveryState.CONFIRMING);
    // 状态监听器可同步换网或切换会话。请求发出前、异步返回后都要核对本次验证的归属。
    if (round !== this.recoveryRound) return undefined;
    const readable = current() && await this.probe.canAccessLatestJson(publicDns);
    if (round !== this.recoveryRound) return undefined;
    const resolved = readable && current();
    Log.i(`[ARKDO_CF_DIAG] stage=recoveryNativeConfirmed resolved=${resolved}`);
    if (!resolved) {
      this.awaitManualVerification();
      return ownsSession && !ownsSession() ? undefined : false;
    }

    this.onRecovered();
    if (round !== this.recoveryRound) return undefined;
    this.cooldownTimer = setTimeout(() => {
      if (round !== this.recoveryRound) return;
      this.cooldownTimer = -1;
      this.setState(ChallengeRecoveryState.IDLE);
    }, COOLDOWN_MS);
    this.setState(ChallengeRecoveryState.COOLDOWN);
    return true;
  }

  private reset(next: ChallengeRecoveryState): void {
    this.recoveryRound++;
    this.probe.cancel();
    if (this.cooldownTimer >= 0) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = -1;
    }
    this.setState(next);
  }
}
