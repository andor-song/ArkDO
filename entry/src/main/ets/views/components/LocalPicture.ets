import { AnimatedDrawableDescriptor } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { LocalAnimation } from '../../services/network/BridgeImageLoader';
import { ContentImageCache } from '../../services/network/ContentImageCache';

// 每个 Image 独立持有播放状态，缓存只共享已经过限额检查的像素。
export function localFrame(first: image.PixelMap,
  animation?: LocalAnimation): image.PixelMap | AnimatedDrawableDescriptor {
  if (animation && animation.frames[0] === first) {
    try {
      return new AnimatedDrawableDescriptor(animation.frames, { duration: animation.duration, iterations: -1 });
    } catch (_) {
      return first;
    }
  }
  return first;
}

// 账号图片：布局由父组件决定。离屏、换图时撤销自己的等待，不取消其他组件共用的请求。
@Component
export struct LocalPicture {
  @Prop @Watch('onUrlChanged') url: string = '';
  label: string = '';
  compact: boolean = false;
  onPreview?: () => void;
  @State private picture?: image.PixelMap | AnimatedDrawableDescriptor = undefined;
  @State private failed: boolean = false;
  private visible: boolean = false;
  private loading: boolean = false;
  private epoch: number = 0;

  aboutToDisappear(): void {
    this.setVisible(false);
  }

  private onUrlChanged(): void {
    this.epoch++;
    this.picture = undefined;
    this.failed = false;
    this.loading = false;
    if (this.visible) this.load();
  }

  private setVisible(show: boolean): void {
    if (this.visible === show) return;
    this.visible = show;
    if (!show) {
      this.epoch++;
      this.picture = undefined;
      this.loading = false;
    } else if (!this.failed) {
      this.load();
    }
  }

  private async load(): Promise<void> {
    if (!this.visible || !this.url || this.loading || this.picture) return;
    const cache = ContentImageCache.getInstance();
    const owns = cache.captureOwner();
    const epoch = ++this.epoch;
    this.failed = false;
    this.loading = true;
    try {
      if (!owns() || cache.publicImages()) return;
      const first = await cache.load(this.url);
      if (epoch !== this.epoch || !owns() || !first) return;
      this.picture = localFrame(first, cache.getAnimation(this.url));
    } catch (_) {
      // 由本页展示失败，不能回退到系统网络。
    } finally {
      if (epoch === this.epoch) {
        this.loading = false;
        this.failed = !this.picture;
      }
    }
  }

  build() {
    Stack() {
      if (this.picture) {
        Image(this.picture).width('100%').height('100%').objectFit(ImageFit.Contain)
          .draggable(false).accessibilityText(this.label)
      } else if (this.failed && !this.compact) {
        Button('图片加载失败，点此重试').height(44).fontSize(14)
          .onClick(() => { this.load(); })
      } else if (!this.compact) {
        LoadingProgress().width(24).height(24)
      } else if (this.failed && this.label) {
        Text(this.label).maxLines(1).fontSize(11).textOverflow({ overflow: TextOverflow.Ellipsis })
      }
    }.width('100%').height('100%').clip(true)
    .onVisibleAreaChange([0], (shown: boolean) => { this.setVisible(shown); })
    .onClick(() => {
      if (this.failed && this.compact) this.load();
      else if (this.picture) this.onPreview?.();
    })
  }
}
