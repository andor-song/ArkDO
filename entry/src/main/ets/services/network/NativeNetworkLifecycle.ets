import connection from '@ohos.net.connection';
import commonEventManager from '@ohos.commonEventManager';
import { BusinessError } from '@kit.BasicServicesKit';
import { SessionChangeReason, SessionEventBus } from '../session/SessionEventBus';
import { DohResolver } from './DohResolver';
import { RcpSessionPool } from './RcpSessionPool';
import { CurrentSite } from '../site/CurrentSite';
import { NativeClearanceContext } from './NativeClearanceContext';

/** One process watcher shared by the main and public-reader abilities. */
export class NativeNetworkLifecycle {
  private static users: number = 0;
  private static watchGeneration: number = 0;
  private static netConnection?: connection.NetConnection;
  private static unsubscribeSession?: () => void;
  private static unsubscribeSite?: () => void;
  private static proxySubscriber?: commonEventManager.CommonEventSubscriber;
  private static netId: number = -1;
  private static linkKey?: string;
  private static proxyKey?: string;
  private static proxyRead: number = 0;

  static acquire(): () => void {
    NativeNetworkLifecycle.users++;
    if (NativeNetworkLifecycle.users === 1) NativeNetworkLifecycle.start();
    let released: boolean = false;
    return (): void => {
      if (released) return;
      released = true;
      NativeNetworkLifecycle.users--;
      if (NativeNetworkLifecycle.users === 0) NativeNetworkLifecycle.stop();
    };
  }

  private static invalidateRoutes(settingsOnly: boolean = false): void {
    DohResolver.invalidateConfiguration(settingsOnly);
    RcpSessionPool.invalidateAll();
  }

  private static start(): void {
    const watch: number = ++NativeNetworkLifecycle.watchGeneration;
    NativeClearanceContext.networkChanged();
    NativeNetworkLifecycle.unsubscribeSite = CurrentSite.subscribe((): void => {
      NativeClearanceContext.clear();
      NativeNetworkLifecycle.invalidateRoutes();
    });
    NativeNetworkLifecycle.unsubscribeSession = SessionEventBus.subscribe((_version: number, reason: SessionChangeReason): void => {
      NativeNetworkLifecycle.invalidateRoutes(reason === 'doh-settings');
    });
    NativeNetworkLifecycle.startProxyWatch(watch);
    try {
      const handle: connection.NetHandle = connection.getDefaultNetSync();
      NativeNetworkLifecycle.netId = handle.netId;
      if (handle.netId > 0) NativeNetworkLifecycle.readLink(handle);
    } catch (_) {
      NativeNetworkLifecycle.netId = -1;
    }
    try {
      const net: connection.NetConnection = connection.createNetConnection();
      NativeNetworkLifecycle.netConnection = net;
      net.on('netAvailable', (handle: connection.NetHandle): void => {
        if (!NativeNetworkLifecycle.owns(watch)) return;
        NativeNetworkLifecycle.observeNet(handle);
      });
      net.on('netLost', (handle: connection.NetHandle): void => {
        if (!NativeNetworkLifecycle.owns(watch) || handle.netId !== NativeNetworkLifecycle.netId) return;
        NativeNetworkLifecycle.observeNet(undefined);
      });
      net.on('netUnavailable', (): void => {
        if (!NativeNetworkLifecycle.owns(watch) || NativeNetworkLifecycle.netId === 0) return;
        NativeNetworkLifecycle.observeNet(undefined);
      });
      net.on('netCapabilitiesChange', (_info: connection.NetCapabilityInfo): void => {
        if (!NativeNetworkLifecycle.owns(watch)) return;
        try { NativeNetworkLifecycle.observeNet(connection.getDefaultNetSync()); } catch (_) {}
      });
      net.on('netConnectionPropertiesChange', (info: connection.NetConnectionPropertyInfo): void => {
        if (!NativeNetworkLifecycle.owns(watch) || info.netHandle.netId !== NativeNetworkLifecycle.netId) return;
        NativeNetworkLifecycle.observeLink(info.connectionProperties);
        NativeNetworkLifecycle.readProxy(watch);
      });
      net.register((error: BusinessError): void => {
        if (error && NativeNetworkLifecycle.owns(watch)) NativeClearanceContext.networkChanged();
      });
      NativeNetworkLifecycle.readProxy(watch);
    } catch (_) {
      // Network observation is best-effort; a failed setup must invalidate previous proof.
      NativeClearanceContext.networkChanged();
    }
  }

  private static stop(): void {
    NativeNetworkLifecycle.watchGeneration++;
    NativeNetworkLifecycle.unsubscribeSession?.();
    NativeNetworkLifecycle.unsubscribeSession = undefined;
    NativeNetworkLifecycle.invalidateRoutes();
    NativeNetworkLifecycle.unsubscribeSite?.();
    NativeNetworkLifecycle.unsubscribeSite = undefined;
    const proxySubscriber: commonEventManager.CommonEventSubscriber | undefined = NativeNetworkLifecycle.proxySubscriber;
    NativeNetworkLifecycle.proxySubscriber = undefined;
    try {
      if (proxySubscriber) commonEventManager.unsubscribe(proxySubscriber, (_error: BusinessError): void => {});
    } catch (_) {}
    const net: connection.NetConnection | undefined = NativeNetworkLifecycle.netConnection;
    NativeNetworkLifecycle.netConnection = undefined;
    NativeNetworkLifecycle.netId = -1;
    NativeNetworkLifecycle.linkKey = undefined;
    NativeNetworkLifecycle.proxyKey = undefined;
    NativeNetworkLifecycle.proxyRead++;
    NativeClearanceContext.networkChanged();
    try { net?.unregister((_error: BusinessError): void => {}); } catch (_) {}
  }

  private static startProxyWatch(watch: number): void {
    try {
      const subscriber: commonEventManager.CommonEventSubscriber = commonEventManager.createSubscriberSync({
        events: [commonEventManager.Support.COMMON_EVENT_HTTP_PROXY_CHANGE]
      });
      NativeNetworkLifecycle.proxySubscriber = subscriber;
      commonEventManager.subscribe(subscriber, (error: BusinessError): void => {
        if (error || !NativeNetworkLifecycle.owns(watch)) return;
        // The SDK emits this event for actual system/global or network HTTP proxy edits.
        // Invalidate synchronously so an outstanding visible capture cannot cross this boundary.
        NativeClearanceContext.networkChanged();
        NativeNetworkLifecycle.proxyKey = undefined;
        NativeNetworkLifecycle.readProxy(watch);
      });
    } catch (_) {}
  }

  private static owns(watch: number): boolean {
    return NativeNetworkLifecycle.users > 0 && watch === NativeNetworkLifecycle.watchGeneration;
  }

  private static observeNet(handle: connection.NetHandle | undefined): void {
    const netId = handle?.netId ?? 0;
    if (netId !== NativeNetworkLifecycle.netId) {
      // 启动时读取默认网络失败也可能已有在途请求，首次确认网络时一并撤销未知线路上的状态。
      NativeClearanceContext.networkChanged();
      NativeNetworkLifecycle.invalidateRoutes();
      NativeNetworkLifecycle.netId = netId;
      NativeNetworkLifecycle.linkKey = undefined;
      NativeNetworkLifecycle.proxyKey = undefined;
      NativeNetworkLifecycle.proxyRead++;
    }
    if (handle && netId > 0) NativeNetworkLifecycle.readLink(handle);
    NativeNetworkLifecycle.readProxy(NativeNetworkLifecycle.watchGeneration);
  }

  private static readLink(handle: connection.NetHandle): void {
    try { NativeNetworkLifecycle.observeLink(connection.getConnectionPropertiesSync(handle)); } catch (_) {}
  }

  private static observeLink(properties: connection.ConnectionProperties): void {
    const addresses: string[] = properties.linkAddresses.map((link: connection.LinkAddress): string =>
      `${link.address.address}/${link.prefixLength}`);
    const routes: string[] = properties.routes.map((route: connection.RouteInfo): string =>
      `${route.interface}:${route.destination.address.address}/${route.destination.prefixLength}:` +
      `${route.gateway.address}:${route.hasGateway}:${route.isDefaultRoute}`);
    const key: string = `${properties.interfaceName}|${addresses.sort().join(',')}|${routes.sort().join(',')}`;
    if (NativeNetworkLifecycle.linkKey !== undefined && key !== NativeNetworkLifecycle.linkKey) {
      NativeClearanceContext.networkChanged();
      NativeNetworkLifecycle.invalidateRoutes();
    }
    NativeNetworkLifecycle.linkKey = key;
  }

  private static readProxy(watch: number): void {
    const read: number = ++NativeNetworkLifecycle.proxyRead;
    try {
      connection.getDefaultHttpProxy().then((proxy: connection.HttpProxy): void => {
        if (!NativeNetworkLifecycle.owns(watch) || read !== NativeNetworkLifecycle.proxyRead) return;
        const key: string = `${proxy.host}:${proxy.port}|${proxy.exclusionList.slice().sort().join(',')}`;
        if (NativeNetworkLifecycle.proxyKey !== undefined && key !== NativeNetworkLifecycle.proxyKey) {
          NativeClearanceContext.networkChanged();
        }
        NativeNetworkLifecycle.proxyKey = key;
      }).catch((): void => {});
    } catch (_) {}
  }
}
