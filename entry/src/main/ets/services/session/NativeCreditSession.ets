import { LdcUserInfo } from '../../models/LdcCredit';
import { LdcCreditService } from '../credit/LdcCreditService';
import { creditCredentialFromHeader, NativeCreditClient, NativeCreditCredential,
  nativeCreditCredentialValid } from '../network/NativeCreditClient';
import { NativeInvalidationSubscription } from '../network/NativeRcpTransport';
import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { NativeCredentialVault } from './NativeCredentialVault';

export type NativeCreditSessionState = 'ready' | 'unavailable' | 'challenge' | 'expired' |
  'identity-mismatch' | 'storage-error' | 'dns-error' | 'cancelled';

export interface NativeCreditSessionResult {
  state: NativeCreditSessionState;
  client?: NativeCreditClient;
  info?: LdcUserInfo;
}

// 分区使用已验证的论坛数字 ID；Credit 只返回 username，不臆造副站数字账号或转发论坛 Cookie。
export class NativeCreditSession {
  private readonly dns: () => PublicDnsPolicy;
  private readonly owns: () => boolean;
  private readonly storageError?: () => void;
  private readonly subscribeInvalidation?: NativeInvalidationSubscription;
  private generation: number = 0;
  private candidate?: NativeCreditClient;
  private active?: NativeCreditClient;

  constructor(dns: () => PublicDnsPolicy, owns: () => boolean, storageError?: () => void,
    subscribeInvalidation?: NativeInvalidationSubscription) {
    this.dns = dns;
    this.owns = owns;
    this.storageError = storageError;
    this.subscribeInvalidation = subscribeInvalidation;
  }

  dispose(): void {
    this.generation++;
    this.candidate?.dispose();
    this.active?.dispose();
    this.candidate = undefined;
    this.active = undefined;
  }

  async logout(accountId: string): Promise<void> {
    this.dispose();
    await new NativeCredentialVault('credit', accountId).clear();
  }

  adoptVisibleLogin(accountId: string, expectedUsername: string, header: string | undefined): Promise<NativeCreditSessionResult> {
    return this.activate(accountId, expectedUsername, creditCredentialFromHeader(header), false);
  }

  restore(accountId: string, expectedUsername: string): Promise<NativeCreditSessionResult> {
    return this.activate(accountId, expectedUsername, undefined, true);
  }

  private async activate(accountId: string, username: string, credential: NativeCreditCredential | undefined,
    restore: boolean): Promise<NativeCreditSessionResult> {
    if (!this.owns()) return { state: 'cancelled' };
    if (!/^[1-9]\d{0,19}$/.test(accountId) || typeof username !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,60}$/.test(username) || (!restore && !nativeCreditCredentialValid(credential))) {
      return { state: 'unavailable' };
    }
    this.dispose();
    const generation = this.generation;
    const current = (): boolean => generation === this.generation && this.owns();
    const vault = new NativeCredentialVault('credit', accountId);
    let client: NativeCreditClient | undefined;
    let installed = false;
    try {
      if (restore) {
        const raw = await vault.load();
        if (!current()) return { state: 'cancelled' };
        if (!raw) return { state: 'unavailable' };
        credential = JSON.parse(raw) as NativeCreditCredential;
      }
      if (!nativeCreditCredentialValid(credential)) return { state: 'unavailable' };
      let latest: NativeCreditCredential | undefined = credential;
      let changed = false;
      client = new NativeCreditClient(credential!, this.dns, current, (next: NativeCreditCredential | undefined): void => {
        if (!current()) return;
        latest = next;
        changed = true;
        if (installed) {
          const write = nativeCreditCredentialValid(next) ? vault.save(JSON.stringify(next), current) : vault.clear(current);
          write.catch((): void => { if (current()) this.storageError?.(); });
        }
      }, this.subscribeInvalidation);
      this.candidate = client;
      const result = await new LdcCreditService(client).getUserInfo();
      if (!current()) return { state: 'cancelled' };
      if (result.error?.requiresChallenge) return { state: 'challenge' };
      if (result.statusCode === 401 || !nativeCreditCredentialValid(latest)) {
        if (restore) await vault.clear(current);
        return { state: current() ? 'expired' : 'cancelled' };
      }
      if (result.error?.suggestNetworkSettings) return { state: 'dns-error' };
      if (!result.success || !result.data) return { state: 'unavailable' };
      if (result.data.username.toLowerCase() !== username.toLowerCase()) {
        if (restore) await vault.clear(current);
        return { state: current() ? 'identity-mismatch' : 'cancelled' };
      }
      if (!restore || changed) await vault.save(JSON.stringify(latest), current);
      if (!current()) return { state: 'cancelled' };
      installed = true;
      this.active = client;
      this.candidate = undefined;
      return { state: 'ready', client: client, info: result.data };
    } catch (_) {
      return { state: current() ? 'storage-error' : 'cancelled' };
    } finally {
      if (!installed) {
        client?.dispose();
        if (this.candidate === client) this.candidate = undefined;
      }
    }
  }
}
