import { User } from '../../models/User';
import { AuthService } from '../auth/AuthService';
import { ChallengeState } from '../network/NetworkTypes';
import { NativeClearanceContext, NativeClearanceTicket } from '../network/NativeClearanceContext';
import { NativeForumAuthority, NativeForumCredential, nativeForumCredentialValid, NativeRcpClient } from '../network/NativeRcpClient';
import { NativeInvalidationSubscription } from '../network/NativeRcpTransport';
import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { NativeCredentialVault } from './NativeCredentialVault';

export type NativeForumSessionState = 'ready' | 'unavailable' | 'challenge' | 'expired' |
  'identity-mismatch' | 'storage-error' | 'cancelled';

export interface NativeForumSessionResult {
  state: NativeForumSessionState;
  client?: NativeRcpClient;
  user?: User;
  pendingLogin?: PendingForumLogin;
}

const LOGIN_CONFIRMATION_MS: number = 5 * 60 * 1000;

// 首次登录尚无已验证的账号分区。仅暂存过滤后的同源身份项，不能据此发布权限。
export class PendingForumLogin {
  private credential?: NativeForumCredential;
  private readonly ticket: NativeClearanceTicket;
  private readonly issuedAt: number = Date.now();
  private readonly generation: number = NativeClearanceContext.generation();
  private timer: number = -1;
  private unsubscribe?: () => void;

  constructor(credential: NativeForumCredential, ticket: NativeClearanceTicket) {
    this.credential = credential;
    this.ticket = ticket;
  }

  expireAfterWait(onExpired: () => void): void {
    if (this.unsubscribe || !this.credential) return;
    const expire = (): void => {
      if (!this.credential) return;
      this.dispose();
      onExpired();
    };
    const remaining = this.remainingMs();
    if (remaining <= 0) {
      expire();
      return;
    }
    this.unsubscribe = NativeClearanceContext.onTicketInvalidated(expire);
    this.timer = setTimeout(expire, remaining);
  }

  dispose(): void {
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = -1;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.credential = undefined;
  }

  private remainingMs(): number {
    const current = NativeClearanceContext.ticket();
    const age = Date.now() - this.issuedAt;
    if (age < 0 || age >= LOGIN_CONFIRMATION_MS || current.siteEpoch !== this.ticket.siteEpoch ||
      current.networkEpoch !== this.ticket.networkEpoch) return 0;
    return LOGIN_CONFIRMATION_MS - age;
  }

  consume(): NativeForumCredential | undefined {
    const credential = this.credential;
    this.dispose();
    if (this.remainingMs() <= 0 || this.generation === NativeClearanceContext.generation()) return undefined;
    return credential;
  }
}

// 输入必须来自用户可见登录页完成后、对 https://linux.do/ 读取的同源 Cookie 头。
// 绝不复制第三方信息或访问验证凭据；同名值歧义时拒绝整次交接。
export function forumCredentialFromHeader(header: string | undefined): NativeForumCredential | undefined {
  if (!header || header.length > 32768 || /[\u0000-\u001f\u007f]/.test(header)) return undefined;
  const auth: NativeForumCredential = { mode: 'cookie' };
  for (const entry of header.split(';')) {
    const pair = entry.trim();
    const split = pair.indexOf('=');
    if (split < 0) continue;
    const key = pair.substring(0, split);
    const value = pair.substring(split + 1);
    if (key === '_t') {
      if (auth.authToken !== undefined) return undefined;
      auth.authToken = value;
    } else if (key === '_forum_session') {
      if (auth.sessionCookie !== undefined) return undefined;
      auth.sessionCookie = value;
    }
  }
  return nativeForumCredentialValid(auth) ? auth : undefined;
}

export class NativeForumSession {
  private readonly dns: () => PublicDnsPolicy;
  private readonly owns: () => boolean;
  private readonly challenge?: (status: number, state: ChallengeState) => void;
  private readonly storageError?: () => void;
  private readonly subscribeInvalidation?: NativeInvalidationSubscription;
  private generation: number = 0;
  private candidate?: NativeRcpClient;
  private active?: NativeRcpClient;

  constructor(dns: () => PublicDnsPolicy, owns: () => boolean,
    challenge?: (status: number, state: ChallengeState) => void, storageError?: () => void,
    subscribeInvalidation?: NativeInvalidationSubscription) {
    this.dns = dns;
    this.owns = owns;
    this.challenge = challenge;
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

  verifiedAuthority(client: NativeRcpClient): NativeForumAuthority | undefined {
    if (!this.active || this.active !== client) return undefined;
    const authority = client.captureAuthority();
    const generation = this.generation;
    const owns = (): boolean => this.generation === generation && this.active === client && this.owns() &&
      authority.owns();
    if (!owns()) return undefined;
    return { owns: owns, subscribeRevoked: authority.subscribeRevoked };
  }

  async logout(accountId: string): Promise<void> {
    this.dispose();
    await new NativeCredentialVault('forum', accountId).clear();
  }

  adoptVisibleLogin(accountId: string, cookieHeader: string | undefined): Promise<NativeForumSessionResult> {
    return this.activate(accountId, forumCredentialFromHeader(cookieHeader), false);
  }

  // 首次可见登录没有可信的账号快照，由原生只读探测确认身份后才选择凭据分区。
  signIn(cookieHeader: string | undefined): Promise<NativeForumSessionResult> {
    return this.activate(undefined, forumCredentialFromHeader(cookieHeader), false, NativeClearanceContext.ticket());
  }

  resumeSignIn(login: PendingForumLogin): Promise<NativeForumSessionResult> {
    // 不传首次登录票据，第二次挑战不会再次保留候选。
    return this.activate(undefined, login.consume(), false);
  }

  adoptApiKey(accountId: string, key: string, clientId: string): Promise<NativeForumSessionResult> {
    const credential: NativeForumCredential = { mode: 'user-api-key', key, clientId };
    return this.activate(accountId, credential, false);
  }

  restore(accountId: string): Promise<NativeForumSessionResult> {
    return this.activate(accountId, undefined, true);
  }

  private async activate(accountId: string | undefined, credential: NativeForumCredential | undefined,
    restore: boolean, loginTicket?: NativeClearanceTicket): Promise<NativeForumSessionResult> {
    if (!this.owns()) return { state: 'cancelled' };
    if ((accountId !== undefined && !/^[1-9]\d{0,19}$/.test(accountId)) || (restore && !accountId) ||
      (!restore && (!credential || !nativeForumCredentialValid(credential)))) {
      return { state: 'unavailable' };
    }
    this.dispose();
    const attempt = this.generation;
    const proof = NativeClearanceContext.generation();
    let installed = false;
    const current = (): boolean => this.generation === attempt && this.owns() &&
      (installed || proof === NativeClearanceContext.generation());
    let vault = accountId !== undefined ? new NativeCredentialVault('forum', accountId) : undefined;
    let client: NativeRcpClient | undefined;
    try {
      if (restore) {
        const raw = await vault?.load();
        if (!current()) return { state: 'cancelled' };
        if (!raw) return { state: 'unavailable' };
        credential = JSON.parse(raw) as NativeForumCredential;
      }
      if (!credential || !nativeForumCredentialValid(credential)) return { state: 'unavailable' };
      let latest: NativeForumCredential = credential;
      let changed = false;
      client = new NativeRcpClient(credential, this.dns, current,
        (status: number, state: ChallengeState): void => {
          if (installed && current()) this.challenge?.(status, state);
        }, (next: NativeForumCredential): void => {
          if (!current()) return;
          changed = true;
          latest = next;
          if (installed && vault) {
            const write = nativeForumCredentialValid(next) ? vault.save(JSON.stringify(next), current) : vault.clear(current);
            write.catch((): void => { if (current()) this.storageError?.(); });
          }
        }, this.subscribeInvalidation);
      this.candidate = client;
      const probe = await new AuthService(client).probeSession({ notifyChallenge: false });
      if (!current()) return { state: 'cancelled' };
      if (probe.error?.requiresChallenge) {
        if (loginTicket && credential.mode === 'cookie') {
          return { state: 'challenge', pendingLogin: new PendingForumLogin(credential, loginTicket) };
        }
        return { state: 'challenge' };
      }
      if (AuthService.confirmedLoss(probe)) {
        if (restore) await vault?.clear(current);
        return { state: current() ? 'expired' : 'cancelled' };
      }
      if (!probe.success) return { state: 'unavailable' };
      const user = probe.data?.verdict === 'logged-in' ? probe.data.user : undefined;
      if (!user) return { state: 'unavailable' };
      const id = String(user.id);
      if (accountId !== undefined && id !== accountId) {
        if (restore) await vault?.clear(current);
        return { state: current() ? 'identity-mismatch' : 'cancelled' };
      }
      if (!nativeForumCredentialValid(latest)) return { state: 'expired' };
      if (!vault) vault = new NativeCredentialVault('forum', id);
      if (!restore || changed) await vault.save(JSON.stringify(latest), current);
      if (!current()) return { state: 'cancelled' };
      installed = true;
      this.active = client;
      this.candidate = undefined;
      return { state: 'ready', client, user };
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
