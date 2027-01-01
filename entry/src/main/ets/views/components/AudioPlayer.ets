import { Log } from '../../services/logging/Log';
import { media } from '@kit.MediaKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { MediaPlaybackCoordinator } from '../../services/content/MediaPlaybackCoordinator';
import { MediaSource } from '../../services/content/MediaSource';
import { WebAddress } from '../../services/content/WebAddress';
import { BRAND_BLUE, ON_DARK_FG } from '../../common/theme/Palette';

const LOG_TAG: string = '[ArkDO][AudioPlayer]';

// 帖子内联音频播放条。首次点播放时才惰性创建 AVPlayer(一个长帖可能有很多条音频,不提前占资源)。
// 所有源均经受控原生下载器处理，再用 fdSrc 播放本地文件；不支持的源由用户手动打开应用内网页。
// 组件销毁时释放 player 并关闭文件句柄。
@Component
export struct AudioPlayer {
  src: string = '';
  // 把媒体 URL 交给页面的受控原生下载器，返回已提交的本地文件路径。
  onResolveMedia: (url: string) => Promise<string> = () => Promise.reject(new Error('媒体下载未接入'));
  onOpenSource: (url: string) => void = () => {};
  private player?: media.AVPlayer;
  // 播本地文件用的文件句柄(fdSrc),释放时须一并 close。
  private mediaFile?: fs.File;
  // idle=未开始 / loading=创建+准备中 / playing / paused / error。
  @State private status: string = 'idle';
  @State private failureHint: string = '';
  @State private currentMs: number = 0;
  @State private durationMs: number = 0;
  // 拖动进度条期间暂停 timeUpdate 回写,避免滑块与播放头打架。
  @State private seeking: boolean = false;
  private beforeSeekMs: number = 0;
  // 全局播放协调器分配的 id:开始播放时通知其它播放器停止;收到他人开始则自己停。
  private coordinatorId: number = 0;

  aboutToAppear(): void {
    this.status = 'idle';
    this.coordinatorId = MediaPlaybackCoordinator.register(() => {
      this.stopForCoordinator();
    });
  }

  aboutToDisappear(): void {
    MediaPlaybackCoordinator.unregister(this.coordinatorId);
    this.coordinatorId = 0;
    this.releasePlayer();
  }

  // 被其它播放器抢占:正在播则暂停(UI 回到「播放」态)。
  private stopForCoordinator(): void {
    if (this.status === 'playing') {
      this.pause();
    }
  }

  build() {
    Row() {
      // 播放/暂停/重试按钮:loading 显示转圈,error 显示感叹号(点一下重试)。
      Stack() {
        if (this.status === 'loading') {
          // 原生转圈,自动动画(静态 SVG 不会自转)。
          LoadingProgress()
            .width(22)
            .height(22)
            .color(ON_DARK_FG)
        } else if (this.status === 'error') {
          Image($rawfile('fa_icons/circle-exclamation.svg'))
            .width(18)
            .height(18)
            .objectFit(ImageFit.Contain)
            .renderMode(ImageRenderMode.Template)
            .fillColor(ON_DARK_FG)
            .draggable(false)
        } else {
          Image(this.status === 'playing' ? $rawfile('fa_icons/pause.svg') : $rawfile('fa_icons/play.svg'))
            .width(16)
            .height(16)
            .objectFit(ImageFit.Contain)
            .renderMode(ImageRenderMode.Template)
            .fillColor(ON_DARK_FG)
            .draggable(false)
        }
      }
      .width(40)
      .height(40)
      .borderRadius(20)
      .backgroundColor(this.status === 'error' ? '#DC2626' : BRAND_BLUE)
      .accessibilityText(this.status === 'error' ? '重试播放' : this.status === 'playing' ? '暂停音频' :
        this.status === 'loading' ? '音频加载中' : '播放音频')
      .onClick(() => {
        this.onPrimaryTap();
      })

      Column() {
        Slider({
          value: this.progressPercent(),
          min: 0,
          max: 100,
          step: 0.1
        })
          .width('100%')
          .trackColor($r('app.color.border'))
          .selectedColor(BRAND_BLUE)
          .blockColor(BRAND_BLUE)
          .trackThickness(3)
          .enabled(this.durationMs > 0)
          .onChange((value: number, mode: SliderChangeMode) => {
            this.onSliderChange(value, mode);
          })

        Row() {
          Text(this.formatTime(this.currentMs))
            .fontSize(11)
            .fontColor($r('app.color.text_secondary'))
          Blank()
          Text(this.durationMs > 0 ? this.formatTime(this.durationMs) : '--:--')
            .fontSize(11)
            .fontColor($r('app.color.text_secondary'))
        }
        .width('100%')

        if (this.status === 'error') {
          Text(this.failureHint)
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
            .margin({ top: 4 })
          Button('在应用内查看')
            .fontSize(12)
            .height(28)
            .margin({ top: 4 })
            .onClick(() => {
              this.openSource();
            })
        }
      }
      .layoutWeight(1)
      .margin({ left: 12 })
    }
    .width('100%')
    .padding({ left: 10, right: 14, top: 8, bottom: 8 })
    .backgroundColor($r('app.color.page_bg_gray'))
    .border({ width: 1, color: $r('app.color.border') })
    .borderRadius(8)
    .alignItems(VerticalAlign.Center)
  }

  private onPrimaryTap(): void {
    if (this.coordinatorId === 0 || this.status === 'loading') {
      return;
    }
    if (this.status === 'playing') {
      this.pause();
      return;
    }
    if (!canIUse('SystemCapability.Multimedia.Media.Core') || !canIUse('SystemCapability.Multimedia.Media.AVPlayer')) {
      this.failureHint = '此设备不支持音频播放';
      this.status = 'error';
      return;
    }
    // 本播放器开始/恢复播放前,先让其它播放器停下。
    MediaPlaybackCoordinator.notifyStarted(this.coordinatorId);
    if (this.status === 'paused' && this.player) {
      this.play();
      return;
    }
    this.startPlayback();
  }

  private openSource(): void {
    if (this.coordinatorId === 0) return;
    const address: string | undefined = WebAddress.resolve(this.src);
    if (address) this.onOpenSource(address);
  }

  // 先完成受控原生下载，校验本地路径后才分配播放器与文件句柄。
  private async startPlayback(): Promise<void> {
    if (this.src.length === 0) {
      return;
    }
    // 注册号只在本次挂载有效。正在下载或创建时可能已经离帖，不能再占用文件和播放器。
    const owner: number = this.coordinatorId;
    this.status = 'loading';
    this.failureHint = '';
    this.currentMs = 0;
    this.durationMs = 0;
    this.seeking = false;
    try {
      const source: string = await this.onResolveMedia(this.src);
      if (owner !== this.coordinatorId) {
        return;
      }
      if (!MediaSource.isLocalFile(source)) {
        throw new Error('invalid local media file');
      }
      const avPlayer: media.AVPlayer = await this.createPlayer();
      if (owner !== this.coordinatorId) {
        this.disposePlayer(avPlayer);
        return;
      }
      this.player = avPlayer;
      this.bindEvents(avPlayer);
      const file: fs.File = fs.openSync(source, fs.OpenMode.READ_ONLY);
      this.mediaFile = file;
      avPlayer.fdSrc = { fd: file.fd };
    } catch (error) {
      if (owner === this.coordinatorId) {
        this.handleError('start playback failed', error);
      }
    }
  }

  private async createPlayer(): Promise<media.AVPlayer> {
    if (canIUse('SystemCapability.Multimedia.Media.Core') && canIUse('SystemCapability.Multimedia.Media.AVPlayer')) {
      return media.createAVPlayer();
    }
    throw new Error('此设备不支持音频播放');
  }

  private bindEvents(avPlayer: media.AVPlayer): void {
    avPlayer.on('stateChange', (state: string) => {
      if (avPlayer !== this.player) {
        return;
      }
      Log.i(`${LOG_TAG} stateChange ${state}`);
      switch (state) {
        case 'initialized':
          avPlayer.prepare().catch((error: BusinessError) => {
            this.handleError('prepare failed', error, avPlayer);
          });
          break;
        case 'prepared':
          this.durationMs = avPlayer.duration > 0 ? avPlayer.duration : 0;
          // 下载竞态:加载期间若已被别的播放器抢占,则不自动开播,停在暂停态等用户再点。
          if (MediaPlaybackCoordinator.isActive(this.coordinatorId)) {
            this.play();
          } else {
            this.status = 'paused';
          }
          break;
        case 'playing':
          if (!MediaPlaybackCoordinator.isActive(this.coordinatorId)) {
            this.pause();
            break;
          }
          this.status = 'playing';
          break;
        case 'paused':
          this.status = 'paused';
          break;
        case 'completed':
          this.status = 'paused';
          this.currentMs = this.durationMs;
          break;
        default:
          break;
      }
    });
    avPlayer.on('timeUpdate', (time: number) => {
      if (avPlayer === this.player && !this.seeking) {
        this.currentMs = time;
      }
    });
    avPlayer.on('durationUpdate', (duration: number) => {
      if (avPlayer === this.player && duration > 0) {
        this.durationMs = duration;
      }
    });
    avPlayer.on('error', (error: BusinessError) => {
      this.handleError('avplayer error', error, avPlayer);
    });
  }

  private play(): void {
    const player: media.AVPlayer | undefined = this.player;
    player?.play().catch((error: BusinessError) => {
      this.handleError('play failed', error, player);
    });
  }

  private pause(): void {
    const player: media.AVPlayer | undefined = this.player;
    player?.pause().catch((error: BusinessError) => {
      this.handleError('pause failed', error, player);
    });
  }

  private onSliderChange(value: number, mode: SliderChangeMode): void {
    if (this.durationMs <= 0 || !Number.isFinite(value)) {
      return;
    }
    const target: number = Math.round((Math.max(0, Math.min(100, value)) / 100) * this.durationMs);
    if (mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving) {
      if (!this.seeking) this.beforeSeekMs = this.currentMs;
      this.seeking = true;
      this.currentMs = target;
    } else {
      if (this.seeking) this.currentMs = this.beforeSeekMs;
      this.seeking = false;
      if (this.player && (this.status === 'playing' || this.status === 'paused') &&
        canIUse('SystemCapability.Multimedia.Media.Core') && canIUse('SystemCapability.Multimedia.Media.AVPlayer')) {
        try {
          this.player.seek(target, media.SeekMode.SEEK_CLOSEST);
          this.currentMs = target;
        } catch (_) {
          Log.e(`${LOG_TAG} seek failed`);
        }
      }
    }
  }

  private handleError(context: string, error: Object, source?: media.AVPlayer): void {
    if (source && source !== this.player) {
      return;
    }
    const err: BusinessError = error as BusinessError;
    const code: number | undefined = err ? err.code : undefined;
    Log.e(`${LOG_TAG} ${context}: code=${Number.isInteger(code) ? code : 'unknown'}`);
    this.releasePlayer();
    this.failureHint = MediaSource.failureHint(error, '播放失败，点左侧按钮重试');
    this.status = 'error';
  }

  private async disposePlayer(player: media.AVPlayer): Promise<void> {
    try {
      await player.release();
    } catch (error) {
      Log.e(`${LOG_TAG} release failed`);
    }
  }

  private releasePlayer(): void {
    const avPlayer: media.AVPlayer | undefined = this.player;
    this.player = undefined;
    if (avPlayer) {
      this.disposePlayer(avPlayer);
    }
    const file: fs.File | undefined = this.mediaFile;
    this.mediaFile = undefined;
    if (file) {
      try {
        fs.closeSync(file);
      } catch (error) {
        Log.e(`${LOG_TAG} close media file failed`);
      }
    }
  }

  private progressPercent(): number {
    if (this.durationMs <= 0) {
      return 0;
    }
    const percent: number = (this.currentMs / this.durationMs) * 100;
    if (percent < 0) {
      return 0;
    }
    if (percent > 100) {
      return 100;
    }
    return percent;
  }

  private formatTime(ms: number): string {
    const totalSeconds: number = Math.floor(ms / 1000);
    const minutes: number = Math.floor(totalSeconds / 60);
    const seconds: number = totalSeconds % 60;
    const paddedSeconds: string = seconds < 10 ? `0${seconds}` : `${seconds}`;
    return `${minutes}:${paddedSeconds}`;
  }
}
