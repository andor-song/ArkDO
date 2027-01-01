import { ConnectLevelData } from '../../models/ConnectLevel';
import { ConnectHtmlTask } from '../connect/ConnectHtmlTask';
import { connectCredentialFromHeader, NativeConnectClient, NativeConnectCredential,
  nativeConnectCredentialValid } from '../network/NativeConnectClient';
import { NativeInvalidationSubscription } from '../network/NativeRcpTransport';
import { PublicDnsPolicy, publicDnsKey } from '../network/PublicDnsPolicy';
import { NativeCredentialVault } from './NativeCredentialVault';

export type NativeConnectSessionState = 'ready' | 'unavailable' | 'challenge' | 'expired' |
  'identity-mismatch' | 'storage-error' | 'cancelled';

export interface NativeConnectSessionResult {
  state: NativeConnectSessionState;
  dnsError?: boolean;
  data?: ConnectLevelData;
}

/** 一次原生读取贯穿凭据恢复、SSR 身份核验和安全持久化，不保留后台请求。 */
export class NativeConnectSession {
  private readonly dns: () => PublicDnsPolicy;
  private readonly owns: () => boolean;
  private readonly invalidation?: NativeInvalidationSubscription;
  private generation: number = 0;
  private candidate?: NativeConnectClient;
  private unsubscribe?: () => void;

  constructor(dns: () => PublicDnsPolicy, owns: () => boolean, invalidation?: NativeInvalidationSubscription) {
    this.dns = dns;
    this.owns = owns;
    this.invalidation = invalidation;
  }

  dispose(): void {
    this.generation++;
    this.candidate?.dispose();
    this.candidate = undefined;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  restore(accountId: string, expectedUsername: string): Promise<NativeConnectSessionResult> {
    return this.activate(accountId, expectedUsername, undefined, true);
  }

  adoptVisibleLogin(accountId: string, expectedUsername: string, header: string | undefined): Promise<NativeConnectSessionResult> {
    return this.activate(accountId, expectedUsername, connectCredentialFromHeader(header), false);
  }

  private async activate(accountId: string, username: string, credential: NativeConnectCredential | undefined,
    restore: boolean): Promise<NativeConnectSessionResult> {
    this.dispose();
    if (!this.owns()) return { state: 'cancelled' };
    if (!/^[1-9]\d{0,19}$/.test(accountId) || typeof username !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,60}$/.test(username) || (!restore && !nativeConnectCredentialValid(credential))) {
      return { state: 'unavailable' };
    }
    const generation: number = this.generation;
    const dnsKey: string | undefined = publicDnsKey(this.dns());
    const current = (): boolean => generation === this.generation && this.owns() && dnsKey === publicDnsKey(this.dns());
    this.unsubscribe = this.invalidation?.((): void => { this.dispose(); });
    const vault: NativeCredentialVault = new NativeCredentialVault('connect', accountId);
    let client: NativeConnectClient | undefined;
    try {
      if (restore) {
        const raw: string | undefined = await vault.load();
        if (!current()) return { state: 'cancelled' };
        if (!raw) return { state: 'unavailable' };
        credential = JSON.parse(raw) as NativeConnectCredential;
      }
      if (!nativeConnectCredentialValid(credential)) return { state: 'unavailable' };
      if (!current()) return { state: 'cancelled' };
      client = new NativeConnectClient(credential!, this.dns, current);
      this.candidate = client;
      const result = await client.readPage();
      if (!current()) return { state: 'cancelled' };
      if (result.error?.requiresChallenge) return { state: 'challenge' };
      if (result.error?.suggestNetworkSettings) return { state: 'unavailable', dnsError: true };
      if (result.notLoggedIn) {
        if (restore) await vault.clear(current);
        return { state: current() ? 'expired' : 'cancelled' };
      }
      if (!result.success || result.data === undefined) return { state: 'unavailable' };
      const document = await ConnectHtmlTask.parseDocument(result.data);
      if (!current()) return { state: 'cancelled' };
      if (!document) return { state: 'unavailable' };
      if (document.username.toLowerCase() !== username.toLowerCase()) {
        if (restore) await vault.clear(current);
        return { state: current() ? 'identity-mismatch' : 'cancelled' };
      }
      const next: NativeConnectCredential | undefined = client.credentialSnapshot();
      if (!nativeConnectCredentialValid(next)) return { state: 'expired' };
      if (!restore || next!.sessionToken !== credential!.sessionToken) await vault.save(JSON.stringify(next), current);
      if (!current()) return { state: 'cancelled' };
      return { state: 'ready', data: document.data };
    } catch (_) {
      return { state: current() ? 'storage-error' : 'cancelled' };
    } finally {
      client?.dispose();
      // A stale finally must not cancel the replacement activation/subscription.
      if (generation === this.generation) {
        this.candidate = undefined;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
      }
    }
  }
}
