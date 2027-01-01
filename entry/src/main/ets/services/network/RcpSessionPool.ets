import { rcp } from '@kit.RemoteCommunicationKit';

// A route owns only reusable SDK resources. Callbacks, destinations and timeout settings
// belong to individual Requests, never to this connection cache.
export class RcpSessionLease {
  readonly session: rcp.Session;
  readonly origin: string;
  readonly key: string;
  private drained?: () => void;
  private valid: boolean = true;
  private readonly invalidations = new Set<() => void>();

  constructor(origin: string, key: string) {
    this.origin = origin;
    this.key = key;
    this.session = rcp.createSession({});
  }

  current(): boolean { return this.valid; }

  watch(cancel: () => void): void { this.invalidations.add(cancel); }
  unwatch(cancel: () => void): void {
    this.invalidations.delete(cancel);
    if (this.idle()) this.drained?.();
  }

  idle(): boolean { return this.invalidations.size === 0; }

  retire(drained: () => void): void {
    this.drained = drained;
    if (this.idle()) drained();
  }

  cancel(request: rcp.Request): void {
    try { this.session.cancel(request); } catch (_) {}
  }

  close(): void {
    if (!this.valid) return;
    this.valid = false;
    this.drained = undefined;
    for (const cancel of this.invalidations) cancel();
    this.invalidations.clear();
    try { this.session.close(); } catch (_) {}
  }
}

export class RcpSessionPool {
  private static readonly pools = new Set<RcpSessionPool>();
  private static epoch: number = 0;
  private readonly routes = new Map<string, RcpSessionLease>();
  private readonly retiring = new Set<RcpSessionLease>();
  private readonly limit: number;

  constructor(limit: number = 8) { this.limit = Math.max(1, limit); }

  static generation(): number { return RcpSessionPool.epoch; }

  static invalidateAll(): void {
    RcpSessionPool.epoch++;
    for (const pool of RcpSessionPool.pools) pool.close();
  }

  dispose(): void { this.close(); }

  acquire(origin: string, policy: string, addresses: string[]): RcpSessionLease {
    const routeKey = origin + '\n' + policy;
    const signature = addresses.slice().sort().join(',');
    const cached = this.routes.get(routeKey);
    if (cached) {
      this.routes.delete(routeKey);
      if (cached.key === signature) {
        this.routes.set(routeKey, cached);
        return cached;
      }
      this.retire(cached);
    }
    if (this.routes.size >= this.limit) {
      let victim: string | undefined;
      for (const key of this.routes.keys()) {
        if (victim === undefined) victim = key;
        if (this.routes.get(key)?.idle()) { victim = key; break; }
      }
      if (victim !== undefined) {
        const evicted = this.routes.get(victim);
        this.routes.delete(victim);
        if (evicted) this.retire(evicted);
      }
    }
    const route = new RcpSessionLease(origin, signature);
    this.routes.set(routeKey, route);
    RcpSessionPool.pools.add(this);
    return route;
  }

  // 迟到的第二地址族和缓存淘汰只改变后续选路，不能中断或重放已经发出的写请求。
  private retire(route: RcpSessionLease): void {
    this.retiring.add(route);
    route.retire((): void => {
      this.retiring.delete(route);
      route.close();
    });
  }

  discard(route: RcpSessionLease): void {
    for (const key of this.routes.keys()) {
      if (this.routes.get(key) === route) this.routes.delete(key);
    }
    this.retiring.delete(route);
    route.close();
  }

  close(): void {
    for (const route of this.routes.values()) route.close();
    for (const route of this.retiring) route.close();
    this.routes.clear();
    this.retiring.clear();
    RcpSessionPool.pools.delete(this);
  }

  static fatal(code: number): boolean {
    return code === 1007900002 || code === 1007900993 || code === 1007900999;
  }
}
