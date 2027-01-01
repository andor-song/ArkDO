import { NativeAccountContext, NativeAccountGrant } from '../session/NativeAccountContext';
import { NativeConnectSession, NativeConnectSessionResult } from '../session/NativeConnectSession';
import { NativeInvalidationSubscription } from '../network/NativeRcpTransport';
import { PublicDnsPolicy } from '../network/PublicDnsPolicy';

/** 等级页独享；没有隐藏登录、轮询、自动恢复或跨页面数据缓存。 */
export class NativeConnectAccess {
  private readonly dns: () => PublicDnsPolicy;
  private readonly readable: () => boolean;
  private readonly onRevoked: () => void;
  private readonly invalidation?: NativeInvalidationSubscription;
  private unsubscribe?: () => void;
  private session?: NativeConnectSession;
  private account?: NativeAccountGrant;
  private generation: number = 0;
  private closed: boolean = false;

  constructor(dns: () => PublicDnsPolicy, readable: () => boolean, onRevoked: () => void = (): void => {},
    invalidation?: NativeInvalidationSubscription) {
    this.dns = dns;
    this.readable = readable;
    this.onRevoked = onRevoked;
    this.invalidation = invalidation;
    this.unsubscribe = NativeAccountContext.subscribe((): void => {
      this.pause();
      this.onRevoked();
    });
  }

  hasAccount(): boolean { return !this.closed && NativeAccountContext.get() !== undefined; }

  // 只用于呈现；实际操作仍须调用 hasAccount 处理已失效的授权。
  hasAccountForDisplay(): boolean { return !this.closed && NativeAccountContext.hasCurrent(); }

  isReady(): boolean {
    return !this.closed && this.readable() && !!this.account?.owns();
  }

  pause(): void {
    this.generation++;
    this.account = undefined;
    this.session?.dispose();
    this.session = undefined;
  }

  dispose(): void {
    this.closed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.pause();
  }

  restore(): Promise<NativeConnectSessionResult> { return this.activate(); }

  adoptVisibleLogin(header: string | undefined): Promise<NativeConnectSessionResult> {
    return this.activate(header, true);
  }

  private async activate(header?: string, visible: boolean = false): Promise<NativeConnectSessionResult> {
    this.pause();
    const account: NativeAccountGrant | undefined = NativeAccountContext.get();
    if (this.closed || !this.readable() || !account) return { state: 'unavailable' };
    const generation: number = this.generation;
    const owns = (): boolean => !this.closed && generation === this.generation && this.readable() && account.owns();
    const session: NativeConnectSession = new NativeConnectSession(this.dns, owns, this.invalidation);
    this.session = session;
    const result: NativeConnectSessionResult = visible ?
      await session.adoptVisibleLogin(account.accountId, account.username, header) :
      await session.restore(account.accountId, account.username);
    if (!owns()) return { state: 'cancelled' };
    if (result.state === 'ready') this.account = account;
    return result;
  }
}
