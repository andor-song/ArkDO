import { CreditHistoryTab } from '../../models/CreditHistory';
import { NativeAccountContext, NativeAccountGrant } from '../session/NativeAccountContext';
import { NativeCreditSession, NativeCreditSessionResult } from '../session/NativeCreditSession';
import { NativeCreditClient } from '../network/NativeCreditClient';
import { NativeInvalidationSubscription } from '../network/NativeRcpTransport';
import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { ChallengeState, HttpHeaderEntry, JsonRequestOptions, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { unexpectedResponse } from '../network/NetworkResults';
import { CreditAccountClient } from './LdcCreditService';
import { CreditHistoryClient } from './CreditHistoryService';
import { RedEnvelopeNetworkClient } from './RedEnvelopeService';
import { LdcCreditParser } from './LdcCreditParser';
import { LdcCreditSession } from './LdcCreditSession';

/** 每页独享，暂停即取消 I/O。请求方法从不隐式登录、恢复或重发。 */
export class NativeCreditAccess implements CreditAccountClient, CreditHistoryClient, RedEnvelopeNetworkClient {
  private readonly dns: () => PublicDnsPolicy;
  private readonly readable: () => boolean;
  private readonly onRevoked: () => void;
  private readonly invalidation?: NativeInvalidationSubscription;
  private unsubscribe?: () => void;
  private session?: NativeCreditSession;
  private client?: NativeCreditClient;
  private account?: NativeAccountGrant;
  private generation: number = 0;
  private closed: boolean = false;

  constructor(dns: () => PublicDnsPolicy, readable: () => boolean, onRevoked: () => void = (): void => {},
    invalidation?: NativeInvalidationSubscription) {
    this.dns = dns;
    this.readable = readable;
    this.onRevoked = onRevoked;
    this.invalidation = invalidation;
    LdcCreditSession.bindAccount(NativeAccountContext.get()?.accountId ?? '');
    this.unsubscribe = NativeAccountContext.subscribe((): void => {
      this.pause();
      LdcCreditSession.bindAccount(NativeAccountContext.get()?.accountId ?? '');
      this.onRevoked();
    });
  }

  hasAccount(): boolean { return NativeAccountContext.get() !== undefined; }

  isReady(): boolean {
    return !this.closed && this.readable() && !!this.client && !!this.account?.owns();
  }

  pause(): void {
    this.generation++;
    this.client = undefined;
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

  restore(): Promise<NativeCreditSessionResult> { return this.activate(); }

  adoptVisibleLogin(header: string | undefined): Promise<NativeCreditSessionResult> {
    return this.activate(header, true);
  }

  private async activate(header?: string, visible: boolean = false): Promise<NativeCreditSessionResult> {
    this.pause();
    const account = NativeAccountContext.get();
    if (this.closed || !this.readable() || !account) return { state: 'unavailable' };
    LdcCreditSession.bindAccount(account.accountId);
    const generation = this.generation;
    const owns = (): boolean => !this.closed && generation === this.generation && this.readable() && account.owns();
    const session = new NativeCreditSession(this.dns, owns, undefined, this.invalidation);
    this.session = session;
    const result = visible ? await session.adoptVisibleLogin(account.accountId, account.username, header) :
      await session.restore(account.accountId, account.username);
    if (!owns()) return { state: 'cancelled' };
    if (result.state === 'ready' && result.client) {
      this.client = result.client;
      this.account = account;
    }
    return result;
  }

  private unavailable(): Promise<NetworkResult<string>> {
    return Promise.resolve(unexpectedResponse<string>(0, ChallengeState.NONE,
      '请先验证当前 Credit 账号。', 'Credit native account unavailable', NetworkFailureKind.LOCAL_ABORT));
  }

  async getCreditSession(): Promise<NetworkResult<string>> {
    if (!this.isReady()) return this.unavailable();
    const client = this.client!;
    const account = this.account!;
    const result = await client.getCreditSession();
    if (result.success && result.data !== undefined) {
      const info = LdcCreditParser.parseUserInfo(result.data);
      if (info && info.username.toLowerCase() !== account.username.toLowerCase()) {
        if (this.client === client) { this.pause(); LdcCreditSession.clearCache(); }
        return this.unavailable();
      }
    }
    return result;
  }

  getJsonWithHeaders(path: string, headers: HttpHeaderEntry[], referrer: string,
    options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    return this.isReady() ? this.client!.getJsonWithHeaders(path, headers, referrer, options) : this.unavailable();
  }

  requestCreditHistory(tab: CreditHistoryTab, page: number): Promise<NetworkResult<string>> {
    return this.isReady() ? this.client!.requestCreditHistory(tab, page) : this.unavailable();
  }

  requestRedEnvelope(id: string, claim: boolean, canDispatch?: () => boolean): Promise<NetworkResult<string>> {
    // 派发后原样保留 NativeCreditClient 的失败分类，绝不能把不明领取降格为本地未发送。
    return this.isReady() ? this.client!.requestRedEnvelope(id, claim, canDispatch) : this.unavailable();
  }
}
