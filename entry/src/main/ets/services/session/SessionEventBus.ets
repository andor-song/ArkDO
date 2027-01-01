import { Log } from '../logging/Log';
import { CurrentSite } from '../site/CurrentSite';
const LOG_TAG: string = '[ArkDO][Session]';

export type SessionChangeReason = 'refresh' | 'doh-settings';
export type SessionChangedListener = (version: number, reason: SessionChangeReason) => void;

// 与 sessionChanged 分开:拒签证据不能触发宿主重载,否则会在再次检查前被洗掉。
export interface SessionRejectionEvidence {
  source: string;
  statusCode: number;
  siteEpoch: number;
  sessionVersion: number;
  anonymousConfirmed: boolean;
  tokenDeclaredDead: boolean;
  loggedOutByServer?: boolean;
}

export interface SessionRejectedEvent extends SessionRejectionEvidence {
  version: number;
}

export type SessionRejectedListener = (event: SessionRejectedEvent) => void;

export class SessionEventBus {
  private static listeners: Map<number, SessionChangedListener> = new Map();
  private static rejectedListeners: Map<number, SessionRejectedListener> = new Map();
  private static nextListenerId: number = 0;
  private static currentVersion: number = 0;
  private static rejectedVersion: number = 0;

  static subscribe(listener: SessionChangedListener): () => void {
    const listenerId: number = SessionEventBus.nextListenerId;
    SessionEventBus.nextListenerId++;
    SessionEventBus.listeners.set(listenerId, listener);
    return () => {
      SessionEventBus.listeners.delete(listenerId);
    };
  }

  static notifySessionChanged(reason: SessionChangeReason = 'refresh'): number {
    SessionEventBus.currentVersion++;
    const version: number = SessionEventBus.currentVersion;
    const listeners: SessionChangedListener[] = [];
    SessionEventBus.listeners.forEach((listener: SessionChangedListener) => {
      listeners.push(listener);
    });
    Log.i(`${LOG_TAG} session changed version=${version} listenerCount=${listeners.length}`);
    for (let index: number = 0; index < listeners.length; index++) {
      try {
        listeners[index](version, reason);
      } catch (error) {
        Log.i(`${LOG_TAG} listener failed version=${version} error=${JSON.stringify(error)}`);
      }
    }
    return version;
  }

  static getCurrentVersion(): number {
    return SessionEventBus.currentVersion;
  }

  static subscribeRejected(listener: SessionRejectedListener): () => void {
    const listenerId: number = SessionEventBus.nextListenerId;
    SessionEventBus.nextListenerId++;
    SessionEventBus.rejectedListeners.set(listenerId, listener);
    return () => {
      SessionEventBus.rejectedListeners.delete(listenerId);
    };
  }

  static notifySessionRejected(evidence: SessionRejectionEvidence): number {
    if (!CurrentSite.isCurrentEpoch(evidence.siteEpoch) ||
      evidence.sessionVersion !== SessionEventBus.currentVersion) {
      return SessionEventBus.rejectedVersion;
    }
    const event: SessionRejectedEvent = {
      source: evidence.source,
      statusCode: evidence.statusCode,
      siteEpoch: evidence.siteEpoch,
      sessionVersion: evidence.sessionVersion,
      anonymousConfirmed: evidence.anonymousConfirmed,
      tokenDeclaredDead: evidence.tokenDeclaredDead,
      loggedOutByServer: evidence.loggedOutByServer,
      version: ++SessionEventBus.rejectedVersion
    };
    const listeners: SessionRejectedListener[] = [];
    SessionEventBus.rejectedListeners.forEach((listener: SessionRejectedListener) => listeners.push(listener));
    Log.i(`${LOG_TAG} rejected source=${event.source} status=${event.statusCode} ` +
      `confirmed=${event.anonymousConfirmed} dead=${event.tokenDeclaredDead} version=${event.version}`);
    for (let index: number = 0; index < listeners.length; index++) {
      try {
        listeners[index](event);
      } catch (_) {
        Log.i(`${LOG_TAG} rejection listener failed version=${event.version}`);
      }
    }
    return event.version;
  }

  static getRejectedVersion(): number {
    return SessionEventBus.rejectedVersion;
  }
}
