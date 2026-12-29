import { image } from '@kit.ImageKit';
import { PublicImageSource } from '../../services/network/MediaTransferClient';

// Image 只接收已解码的本地像素，不让 ArkUI 另行联网。离屏只保留固定大小的占位。
@Component
export struct PublicPicture {
  loader?: PublicImageSource;
  loaderProvider?: () => PublicImageSource | undefined;
  url: string = '';
  label: string = '';
  avatar: boolean = false;
  onPreview?: () => void;
  @State private pixels?: image.PixelMap = undefined;
  @State private failed: boolean = false;
  @State private preview: boolean = false;
  private visible: boolean = false;
  private epoch: number = 0;

  aboutToDisappear(): void {
    this.setVisible(false);
  }

  private setVisible(show: boolean): void {
    if (this.visible === show) return;
    this.visible = show;
    if (show) {
      if (this.url && !this.failed && !this.pixels) this.load();
    } else {
      this.epoch++;
      if (!this.preview) this.pixels = undefined;
    }
  }

  private async load(): Promise<void> {
    if (!this.visible || !this.url) return;
    // 主窗口切换 DNS 会替换加载器，不能继续使用已释放的旧实例。
    const loader = this.loaderProvider ? this.loaderProvider() : this.loader;
    const epoch = ++this.epoch;
    this.failed = false;
    const result = await loader?.load(this.url);
    if (epoch !== this.epoch) return;
    this.pixels = this.loaderProvider && loader !== this.loaderProvider() ? undefined : result;
    this.failed = !this.pixels;
  }

  @Builder
  private Preview() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.pixels) {
        Image(this.pixels).width('100%').height('100%').objectFit(ImageFit.Contain)
          .accessibilityText(this.label)
      }
      Button('关闭').fontSize(15).fontColor(Color.White).backgroundColor('#80444444')
        .margin({ bottom: 48 })
        .onClick(() => { this.preview = false; })
    }.width('100%').height('100%').backgroundColor(Color.Black)
    .onClick(() => { this.preview = false; })
  }

  build() {
    Stack() {
      if (this.pixels) {
        Image(this.pixels).width('100%').height('100%').objectFit(this.avatar ? ImageFit.Cover : ImageFit.Contain)
          .accessibilityText(this.label)
      } else if (this.avatar) {
        Text(this.label.slice(0, 1).toUpperCase() || '?').fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_secondary'))
      } else if (this.failed) {
        Column({ space: 6 }) {
          Text(this.label || '图片').fontSize(13).fontColor($r('app.color.text_secondary')).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Button('图片加载失败，点此重试').height(44).fontSize(14).onClick(() => { this.load(); })
        }.padding(12)
      } else {
        LoadingProgress().width(24).height(24)
      }
    }.width(this.avatar ? 32 : '100%').height(this.avatar ? 32 : 184)
    .backgroundColor($r('app.color.page_bg_gray')).borderRadius(this.avatar ? 16 : 10).clip(true)
    .onVisibleAreaChange([0], (visible: boolean) => { this.setVisible(visible); })
    .onClick(() => {
      if (this.avatar && this.failed) this.load();
      else if (!this.avatar && this.pixels) {
        if (this.onPreview) this.onPreview();
        else this.preview = true;
      }
    })
    .bindContentCover($$this.preview, this.Preview())
  }
}
