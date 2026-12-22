import { Log } from '../../services/logging/Log';
import { common } from '@kit.AbilityKit';
import { PublicSiteImageCache } from '../../services/site/reader/PublicSiteImageCache';

// 各站海报和正文图独立于 Discourse 图片缓存，避免混用两个站点的会话。
@Component
export struct NexusImage {
  @Prop @Watch('resetImage') url: string = '';
  label: string = '';
  imageWidth: number = 0;
  imageHeight: number = 0;
  poster: boolean = false;
  onOpen: () => void = () => {};
  onOpenWeb: () => void = () => {};
  @State private ratio: number = 1.5;
  @State private failed: boolean = false;
  @State private loaded: boolean = false;
  @State private attempt: number = 0;
  @State private publicFile: string = '';
  private publicLoading: boolean = false;
  private active: boolean = false;
  private visible: boolean = false;
  private loadTimer: number = -1;
  private timerSerial: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.visible = false;
    this.resetImage();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.visible = false;
    this.attempt++;
    this.clearLoadTimer();
  }

  private resetImage(): void {
    this.clearLoadTimer();
    this.attempt++;
    this.failed = false;
    this.loaded = false;
    this.publicFile = '';
    this.publicLoading = false;
    if (this.active && PublicSiteImageCache.supports(this.url)) {
      this.publicFile = PublicSiteImageCache.getCached(this.getUIContext().getHostContext() as common.Context, this.url);
    }
    this.ratio = this.imageWidth > 0 && this.imageHeight > 0 ? this.imageWidth / this.imageHeight : 1.5;
    this.startLoadTimer();
    this.startPublicDownload();
  }

  private visibilityChanged(visible: boolean): void {
    if (!this.active) return;
    this.visible = visible;
    if (visible) { this.startLoadTimer(); this.startPublicDownload(); }
    else this.clearLoadTimer();
  }

  private retryImage(): void {
    if (this.publicFile && PublicSiteImageCache.supports(this.url)) PublicSiteImageCache.discard(this.url);
    this.resetImage();
  }

  private startPublicDownload(): void {
    if (!this.active || !this.visible || this.failed || this.loaded || this.publicLoading || this.publicFile ||
      !PublicSiteImageCache.supports(this.url)) return;
    const attempt: number = this.attempt;
    this.publicLoading = true;
    PublicSiteImageCache.load(this.getUIContext().getHostContext() as common.Context, this.url).then((path: string) => {
      if (!this.active || attempt !== this.attempt) return;
      this.publicLoading = false;
      if (this.failed || this.loaded) return;
      if (path) this.publicFile = path;
      else this.failImage(attempt, 'public-download');
    }).catch(() => {
      if (!this.active || attempt !== this.attempt) return;
      this.publicLoading = false;
      this.failImage(attempt, 'public-download');
    });
  }

  private startLoadTimer(): void {
    if (!this.active || !this.visible || this.failed || this.loaded || this.loadTimer !== -1) return;
    const attempt: number = this.attempt;
    const serial: number = ++this.timerSerial;
    this.loadTimer = setTimeout(() => {
      if (serial === this.timerSerial && this.visible) this.failImage(attempt, 'timeout');
    }, 20000);
  }

  private completeImage(attempt: number, width: number, height: number, status: number): void {
    if (!this.active || attempt !== this.attempt || this.failed || this.loaded) return;
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) this.ratio = width / height;
    // ArkUI 先报告数据就绪(0),解码完成(1)后才可视为成功,否则会吞掉后续解码错误。
    if (status !== 1) return;
    this.clearLoadTimer();
    this.loaded = true;
    Log.i(`[ArkDO][NexusImage] decoded attempt=${attempt} visible=${this.visible} poster=${this.poster}`);
  }

  private failImage(attempt: number, reason: string = 'native', event?: ImageError): void {
    if (!this.active || attempt !== this.attempt || this.loaded || this.failed) return;
    this.clearLoadTimer();
    this.failed = true;
    const rawCode: number = event?.error?.code ?? -1;
    const code: number = Number.isSafeInteger(rawCode) && Math.abs(rawCode) <= 2147483647 ? rawCode : -1;
    // 原始 message/downloadInfo 可能带完整 URL、查询参数或认证字段,仅记录固定分类与数值错误码。
    const category: string = reason === 'timeout' ? 'timeout' : this.errorCategory(event?.error?.message || event?.message || '');
    const statusMatch: RegExpMatchArray | null = (event?.error?.message || event?.message || '').slice(0, 2000)
      .match(/(?:http(?:\/\d(?:\.\d)?)?(?:\s+status(?:\s+code)?|\s+code)?|status(?:\s+code)?)\s*[:=]?\s*([1-5]\d{2})(?:\D|$)/i);
    const status: number = statusMatch ? Number(statusMatch[1]) : 0;
    const phase: string = reason === 'timeout' ? 'timeout' : reason === 'public-download' ? 'public-download' : 'native';
    Log.w(`[ArkDO][NexusImage] failed reason=${phase} code=${code} category=${category} status=${status} attempt=${attempt} visible=${this.visible} poster=${this.poster}`);
  }

  private errorCategory(message: string): string {
    const value: string = message.slice(0, 2000).toLowerCase();
    if (/resolve|dns|name_not_resolved/.test(value)) return 'dns';
    if (/certificate|\bssl\b|\btls\b/.test(value)) return 'tls';
    if (/timeout|timed out/.test(value)) return 'timeout';
    if (/decode|codec|unsupported.*format|image format/.test(value)) return 'decode';
    if (/\bhttp\b|status code/.test(value)) return 'http';
    if (/connect|network|socket|download/.test(value)) return 'network';
    if (/memory|allocation/.test(value)) return 'memory';
    return 'unknown';
  }

  private clearLoadTimer(): void {
    this.timerSerial++;
    clearTimeout(this.loadTimer);
    this.loadTimer = -1;
  }

  build() {
    Column() {
      if (this.failed) {
        Column({ space: 8 }) {
          Text('图片暂未加载')
            .fontSize(13).fontColor($r('app.color.text_secondary'))
          Button('重试')
            .fontSize(13).height(36).backgroundColor(Color.Transparent)
            .fontColor($r('app.color.brand'))
            .onClick(() => this.retryImage())
          if (!this.poster) {
            Text('在网页中查看')
              .fontSize(13).fontColor($r('app.color.brand'))
              .padding(8).onClick(() => this.onOpenWeb())
          }
        }
        .width('100%').aspectRatio(this.poster ? 2 / 3 : 1.5)
        .justifyContent(FlexAlign.Center)
      } else {
        Stack() {
          if (!this.loaded) {
            LoadingProgress().width(24).height(24).color($r('app.color.text_faint'))
          }
          // A retry gets a new Image node even when the URL is unchanged.
          if (!PublicSiteImageCache.supports(this.url) || this.publicFile.length > 0) {
          ForEach([this.attempt], (attempt: number) => {
            Image(this.publicFile ? `file://${this.publicFile}` : this.url)
              .width('100%')
              .aspectRatio(this.poster ? 2 / 3 : this.ratio)
              .objectFit(this.poster ? ImageFit.Cover : ImageFit.Contain)
              .draggable(false)
              .accessibilityText(this.label || '图片')
              .onComplete((event) => this.completeImage(attempt, event?.width || 0, event?.height || 0, event?.loadingStatus ?? 1))
              .onError((event: ImageError) => this.failImage(attempt, 'native', event))
              .onClick(() => this.onOpen())
          }, (attempt: number) => attempt.toString())
          }
        }
        .width('100%').aspectRatio(this.poster ? 2 / 3 : this.ratio)
      }
    }
    .width('100%')
    .backgroundColor($r('app.color.surface_muted'))
    .borderRadius(8)
    .clip(true)
    .onVisibleAreaChange([0.0], (isVisible: boolean, visibleRatio: number) => {
      this.visibilityChanged(isVisible && visibleRatio > 0);
    })
  }
}
