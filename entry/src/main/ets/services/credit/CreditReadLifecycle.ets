import { AppStateEventBus } from '../session/AppStateEventBus';

/** 每个 destination 独享：挂载、可见、无覆盖且在前台才允许读取。事件顺序和重复广播不产生重复恢复。 */
export class CreditReadLifecycle {
  private active: boolean = false;
  private shown: boolean = false;
  private available: boolean = true;
  private foreground: boolean = false;
  private readable: boolean = false;
  private unsubscribe?: () => void;
  private onResume: () => void = () => {};
  private onPause: () => void = () => {};

  start(onResume: () => void, onPause: () => void): void {
    this.onResume = onResume;
    this.onPause = onPause;
    this.active = true;
    // subscribe 不重放当前值，后台挂载时也必须从暂停状态开始。
    this.foreground = AppStateEventBus.isForeground();
    this.unsubscribe = AppStateEventBus.subscribe((foreground: boolean) => {
      this.foreground = foreground;
      this.reconcile();
    });
    this.reconcile();
  }

  setShown(shown: boolean): void {
    if (!this.active) { return; }
    this.shown = shown;
    this.reconcile();
  }

  setAvailable(available: boolean): void {
    this.available = available;
    this.reconcile();
  }

  canRead(): boolean { return this.readable; }

  destroy(): void {
    this.active = false;
    this.shown = false;
    this.reconcile();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.onResume = () => {};
    this.onPause = () => {};
  }

  private reconcile(): void {
    const readable: boolean = this.active && this.shown && this.available && this.foreground;
    if (readable === this.readable) { return; }
    this.readable = readable;
    if (readable) { this.onResume(); } else { this.onPause(); }
  }
}
