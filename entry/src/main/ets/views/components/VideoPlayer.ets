import { Log } from '../../services/logging/Log';
import { fileUri } from '@kit.CoreFileKit';
import { MediaPlaybackCoordinator } from '../../services/content/MediaPlaybackCoordinator';
import { MediaSource } from '../../services/content/MediaSource';
import { WebAddress } from '../../services/content/WebAddress';
import { ON_DARK_FG } from '../../common/theme/Palette';

const LOG_TAG: string = '[ArkDO][VideoPlayer]';

// 帖子内联视频。所有源先经受控原生下载器提交到沙箱，Video 只接收本地文件 URI。
// 首帧显示黑底 + 播放按钮；不支持的源仅允许用户手动在应用内网页查看。
@Component
export struct VideoPlayer {
  src: string = '';
  videoAspectRatio: number = 1.78;
  onResolveMedia: (url: string) => Promise<string> = () => Promise.reject(new Error('媒体下载未接入'));
  onOpenSource: (url: string) => void = () => {};
  // 本地文件 uri(下载完成后填);为空时显示占位。
  @State private localUri: string = '';
  // idle=未开始 / loading=下载中 / ready=已就绪(交给 Video) / error。
  @State private status: string = 'idle';
  @State private failureHint: string = '';
  // 下载完成时是否自动播放:仅当仍是活跃者(未被其它播放器抢占)才自动播,否则停在首帧等用户点。
  @State private autoPlay: boolean = true;
  private controller: VideoController = new VideoController();
  private coordinatorId: number = 0;

  aboutToAppear(): void {
    this.status = 'idle';
    this.localUri = '';
    this.coordinatorId = MediaPlaybackCoordinator.register(() => {
      this.stopForCoordinator();
    });
  }

  aboutToDisappear(): void {
    MediaPlaybackCoordinator.unregister(this.coordinatorId);
    this.coordinatorId = 0;
  }

  private stopForCoordinator(): void {
    try {
      this.controller.pause();
    } catch (error) {
      Log.e(`${LOG_TAG} pause on coordinator failed`);
    }
  }

  build() {
    Stack() {
      if (this.localUri.length > 0) {
        Video({ src: this.localUri, controller: this.controller })
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Contain)
          .controls(true)
          .autoPlay(this.autoPlay)
          .onStart(() => {
            // 视频真正开始播放:让其它播放器停下。
            if (this.coordinatorId !== 0) {
              MediaPlaybackCoordinator.notifyStarted(this.coordinatorId);
            }
          })
          .onError(() => {
            this.failureHint = '视频播放失败';
            this.status = 'error';
            this.localUri = '';
          })
      } else {
        Column() {
          if (this.status === 'loading') {
            LoadingProgress()
              .width(48)
              .height(48)
              .color(ON_DARK_FG)
          } else if (this.status === 'error') {
            Image($rawfile('fa_icons/circle-exclamation.svg'))
              .width(40)
              .height(40)
              .objectFit(ImageFit.Contain)
              .renderMode(ImageRenderMode.Template)
              .fillColor(ON_DARK_FG)
              .draggable(false)
            Text(this.failureHint)
              .fontSize(13)
              .fontColor(ON_DARK_FG)
              .margin({ top: 10 })
            Button('重试加载')
              .fontSize(13)
              .height(32)
              .margin({ top: 10 })
              .onClick(() => {
                this.start();
              })
            Button('在应用内查看')
              .fontSize(13)
              .height(32)
              .margin({ top: 10 })
              .onClick(() => {
                this.openSource();
              })
          } else {
            Image($rawfile('fa_icons/play.svg'))
              .width(30)
              .height(30)
              .objectFit(ImageFit.Contain)
              .renderMode(ImageRenderMode.Template)
              .fillColor(ON_DARK_FG)
              .draggable(false)
          }
        }
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .width('100%')
        .height('100%')
        .onClick(() => {
          // 错误态使用两个独立按钮；祖先点击不能把「查看网页」解释为原生重试。
          if (this.status !== 'error') this.start();
        })
      }
    }
    .width('100%')
    .aspectRatio(this.videoAspectRatio)
    .constraintSize({ maxHeight: 520 })
    .backgroundColor('#000000')
    .borderRadius(8)
    .clip(true)
  }

  private openSource(): void {
    if (this.coordinatorId === 0) return;
    const address: string | undefined = WebAddress.resolve(this.src);
    if (address) this.onOpenSource(address);
  }

  private async start(): Promise<void> {
    const owner: number = this.coordinatorId;
    if (owner === 0 || this.status === 'loading') {
      return;
    }
    this.status = 'loading';
    this.failureHint = '';
    // 点击加载即抢占播放:先让其它播放器停下。
    MediaPlaybackCoordinator.notifyStarted(this.coordinatorId);
    try {
      const path: string = await this.onResolveMedia(this.src);
      if (owner !== this.coordinatorId) {
        return;
      }
      if (!MediaSource.isLocalFile(path)) {
        throw new Error('invalid local media file');
      }
      // 下载竞态:加载期间若已被别的播放器抢占,则不自动播,停在首帧等用户点。
      this.autoPlay = MediaPlaybackCoordinator.isActive(this.coordinatorId);
      this.localUri = fileUri.getUriFromPath(path);
      this.status = 'ready';
    } catch (error) {
      if (owner !== this.coordinatorId) {
        return;
      }
      Log.e(`${LOG_TAG} resolve media failed`);
      this.failureHint = MediaSource.failureHint(error, '视频加载失败');
      this.status = 'error';
    }
  }
}
