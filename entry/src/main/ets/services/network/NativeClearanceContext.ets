import { CurrentSite } from '../site/CurrentSite';

export interface NativeClearanceTicket {
  siteEpoch: number;
  networkEpoch: number;
}

export interface NativeClearanceEvidence extends NativeClearanceTicket {
  value: string;
  userAgent: string;
}

const CLEARANCE_ORIGIN: string = 'https://linux.do';
const CLEARANCE_LIFETIME_MS: number = 30 * 60 * 1000;

/** Process-only handoff of a visible verification's clearance and actual browser UA. */
export class NativeClearanceContext {
  private static value: string = '';
  private static userAgent: string = '';
  private static acceptedAt: number = 0;
  private static siteEpoch: number = CurrentSite.epoch;
  private static siteOrigin: string = CurrentSite.baseUrl;
  private static networkEpoch: number = 0;
  private static mutationGeneration: number = 0;
  private static invalidationListeners: Set<() => void> = new Set();

  static ticket(): NativeClearanceTicket {
    NativeClearanceContext.ensureFresh();
    return { siteEpoch: CurrentSite.epoch, networkEpoch: NativeClearanceContext.networkEpoch };
  }

  static accept(evidence: NativeClearanceEvidence): boolean {
    NativeClearanceContext.ensureFresh();
    if (!evidence || CurrentSite.baseUrl !== CLEARANCE_ORIGIN ||
      !CurrentSite.isCurrentEpoch(evidence.siteEpoch) ||
      evidence.networkEpoch !== NativeClearanceContext.networkEpoch ||
      !NativeClearanceContext.validCookieValue(evidence.value) ||
      !NativeClearanceContext.validUserAgent(evidence.userAgent)) {
      return false;
    }
    NativeClearanceContext.value = evidence.value;
    NativeClearanceContext.userAgent = evidence.userAgent;
    NativeClearanceContext.acceptedAt = Date.now();
    NativeClearanceContext.mutationGeneration++;
    return true;
  }

  static apply(origin: string, headers: Record<string, string>): Record<string, string> {
    NativeClearanceContext.ensureFresh();
    const copy: Record<string, string> = {};
    const inject: boolean = origin === CLEARANCE_ORIGIN && CurrentSite.baseUrl === CLEARANCE_ORIGIN &&
      NativeClearanceContext.value.length > 0;
    const cookieParts: string[] = [];
    const cookieNames: string[] = [];
    for (const key of Object.keys(headers)) {
      const lower: string = key.toLowerCase();
      if (inject && lower === 'cookie') {
        NativeClearanceContext.keepCookies(headers[key], cookieParts, cookieNames);
      } else if (!inject || lower !== 'user-agent') {
        copy[key] = headers[key];
      }
    }
    if (inject) {
      cookieParts.push(`cf_clearance=${NativeClearanceContext.value}`);
      copy['Cookie'] = cookieParts.join('; ');
      copy['User-Agent'] = NativeClearanceContext.userAgent;
    }
    return copy;
  }

  /** Changes on acceptance, expiry or invalidation so native session pools cannot reuse old headers. */
  static generation(): number {
    NativeClearanceContext.ensureFresh();
    return NativeClearanceContext.mutationGeneration;
  }

  /** A new proof on the same network keeps the ticket valid. A reset revokes it once. */
  static onTicketInvalidated(listener: () => void): () => void {
    const listeners = NativeClearanceContext.invalidationListeners;
    listeners.add(listener);
    return (): void => { listeners.delete(listener); };
  }

  /** Account/logout callers also invalidate captures that have not finished yet. */
  static clear(): void {
    NativeClearanceContext.value = '';
    NativeClearanceContext.userAgent = '';
    NativeClearanceContext.acceptedAt = 0;
    NativeClearanceContext.siteEpoch = CurrentSite.epoch;
    NativeClearanceContext.siteOrigin = CurrentSite.baseUrl;
    NativeClearanceContext.networkEpoch++;
    NativeClearanceContext.mutationGeneration++;
    const listeners = NativeClearanceContext.invalidationListeners;
    if (listeners.size > 0) {
      NativeClearanceContext.invalidationListeners = new Set();
      listeners.forEach((listener: () => void): void => {
        try { listener(); } catch (_) {}
      });
    }
  }

  static networkChanged(): void {
    NativeClearanceContext.clear();
  }

  private static ensureFresh(): void {
    if (!CurrentSite.isCurrentEpoch(NativeClearanceContext.siteEpoch) ||
      NativeClearanceContext.siteOrigin !== CurrentSite.baseUrl) {
      NativeClearanceContext.clear();
      return;
    }
    if (NativeClearanceContext.value.length > 0) {
      const age: number = Date.now() - NativeClearanceContext.acceptedAt;
      if (age < 0 || age >= CLEARANCE_LIFETIME_MS) {
        NativeClearanceContext.clear();
      }
    }
  }

  private static validCookieValue(value: string): boolean {
    // RFC 6265 cookie-octet: no whitespace, separators, quotes, backslash or header controls.
    return typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
      /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]+$/.test(value);
  }

  private static validUserAgent(value: string): boolean {
    return typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
      value.trim().length > 0 && /^[\x20-\x7E]+$/.test(value);
  }

  private static keepCookies(raw: string, parts: string[], names: string[]): void {
    for (const fragment of raw.split(';')) {
      const part: string = fragment.trim();
      const equals: number = part.indexOf('=');
      if (equals <= 0) continue;
      const name: string = part.substring(0, equals).trim().toLowerCase();
      if (name === 'cf_clearance' || names.indexOf(name) >= 0) continue;
      names.push(name);
      parts.push(part);
    }
  }
}
