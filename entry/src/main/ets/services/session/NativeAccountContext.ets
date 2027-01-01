/** 仅由已验证原生论坛会话发布；不含凭据、客户端或缓存登录标记。 */
export interface NativeAccountGrant {
  readonly accountId: string;
  readonly username: string;
  readonly owns: () => boolean;
}

export class NativeAccountContext {
  private static grant?: NativeAccountGrant;
  private static listeners: Set<() => void> = new Set<() => void>();

  static publish(id: number, username: string, owns: () => boolean): () => void {
    NativeAccountContext.grant = undefined;
    if (!Number.isSafeInteger(id) || id <= 0 || typeof username !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,60}$/.test(username) || !owns()) {
      NativeAccountContext.notify();
      return (): void => {};
    }
    const grant: NativeAccountGrant = {
      accountId: String(id), username: username,
      owns: (): boolean => NativeAccountContext.grant === grant && owns()
    };
    NativeAccountContext.grant = grant;
    NativeAccountContext.notify();
    return (): void => {
      if (NativeAccountContext.grant !== grant) return;
      NativeAccountContext.grant = undefined;
      NativeAccountContext.notify();
    };
  }

  // ArkUI 在 build 中仅判断是否显示入口，不能在渲染期间通知订阅者并修改页面状态。
  static hasCurrent(): boolean {
    return NativeAccountContext.grant?.owns() === true;
  }

  static matches(id: number, username: string): boolean {
    const grant = NativeAccountContext.grant;
    return grant !== undefined && grant.accountId === String(id) && grant.username === username && grant.owns();
  }

  static get(): NativeAccountGrant | undefined {
    const grant = NativeAccountContext.grant;
    if (grant && !grant.owns()) {
      NativeAccountContext.grant = undefined;
      NativeAccountContext.notify();
      return undefined;
    }
    return grant;
  }

  static subscribe(listener: () => void): () => void {
    NativeAccountContext.listeners.add(listener);
    return (): void => { NativeAccountContext.listeners.delete(listener); };
  }

  private static notify(): void {
    for (const listener of Array.from(NativeAccountContext.listeners)) {
      try { listener(); } catch (_) { /* 页面销毁不能阻断其他账号隔离订阅。 */ }
    }
  }
}
