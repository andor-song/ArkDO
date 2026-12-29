import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
// 随握姿切换左右边缘的楼层 scrubber(Discourse timeline 风):竖向 Slider 直接拖动跳楼。
import { ON_DARK_FG, SCRIM } from '../../common/theme/Palette';
import {
  SMART_REACH_ANIMATION_DURATION,
  SMART_REACH_LEFT_HAND_STORAGE_KEY,
  smartReachCenterAlignRules
} from '../../common/ui/SmartReachLayout';
// 用原生 Slider 而非手写手势——拖动→值映射框架托管,已填充段天然表达阅读进度。
// 顶=1 楼(最早),拖动时气泡显示在轨道内侧并实时显示目标楼号,松手上抛跳楼。

// 轨道盒宽度:远宽于滑块本身,给气泡留足单行空间(气泡是盒内 position 子节点,宽度受父盒约束)。
// 空白区靠 hitTestBehavior(Transparent) 放行触摸,只有右缘 Slider 拦截拖动。
const SCRUBBER_STACK_WIDTH: number = 200;

@Component
export struct TopicScrubber {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SMART_REACH_LEFT_HAND_STORAGE_KEY) @Watch('onSmartReachSideChanged')
  private smartReachLeftHanded: boolean = false;
  @State private trackAlignRules: AlignRuleOption = smartReachCenterAlignRules(false);
  // 当前视口楼号(父组件 onScrollIndex 持续下发)。非拖动态时经 @Watch 同步进 sliderValue,
  // 让滑块跟随阅读位置;拖动/跳楼加载期间不跟随,避免把滑块拽走。
  @Prop @Watch('syncFromCurrent') currentPostNumber: number = 1;
  // 话题最高楼号 = Slider 上限;<= 1 时无从拖动,父组件不应挂载本组件。变更时重新钳位。
  @Prop @Watch('syncFromCurrent') highestPostNumber: number = 1;
  // 拖动结束(松手/点击轨道)上抛目标楼号,由父组件走 jumpToPostNumber 定位。
  // 返回 Promise:已加载楼瞬间 resolve,未加载楼 await 完 rewindow 才 resolve——
  // scrubber 据此决定 loading 何时消失,不再靠猜视口楼号(那会在目标已在屏时空等超时)。
  onJump: (postNumber: number) => Promise<void> = () => Promise.resolve();

  // 拖动态:轨道随手指走。
  @State private dragging: boolean = false;
  // 跳转态:松手后到 onJump 的 Promise resolve 前的加载窗口。未加载楼要走后台重开窗口
  // (rewindow),可能耗时一两秒且加载胶囊被产品关掉——期间保持滑块高亮 + 气泡"跳转到 N 楼",
  // 否则用户会以为松手没反应。已加载楼 Promise 立即 resolve,几乎不显示 loading。
  @State private jumping: boolean = false;
  @State private jumpTarget: number = 0;
  private jumpEpoch: number = 0;
  private jumpTimerId: number = -1;
  // Slider 当前值(唯一受控源)。拖动时随手指走;松手后停在目标楼——绝不立即弹回当前楼号,
  // 否则跳到未加载楼时后台还在异步拉取,滑块却已弹回 1 楼,看起来"松手没反应"。
  // 待内容真正加载完、父组件推高 currentPostNumber,syncFromCurrent 才把它平移到落点。
  @State private sliderValue: number = 1;
  // 轨道盒实测像素高(onAreaChange 写入):气泡贴手柄要按它把 sliderValue 换算成纵坐标。
  @State private trackHeightPx: number = 0;

  aboutToAppear(): void {
    this.sliderValue = this.clamp(this.currentPostNumber);
    this.trackAlignRules = smartReachCenterAlignRules(this.smartReachLeftHanded);
  }

  private onSmartReachSideChanged(): void {
    this.getUIContext().animateTo({
      duration: SMART_REACH_ANIMATION_DURATION,
      curve: Curve.EaseInOut
    }, () => {
      this.trackAlignRules = smartReachCenterAlignRules(this.smartReachLeftHanded);
    });
  }

  aboutToDisappear(): void {
    this.jumpEpoch++;
    this.clearJumpTimer();
    this.dragging = false;
    this.jumping = false;
  }

  // currentPostNumber / highestPostNumber 变更回调:仅非拖动/非跳转态才把滑块同步到当前楼号。
  // 跳转态由 onJump 的 Promise 收尾(见 onChange),这里不掺和,避免中途视口楼号把滑块拽走。
  private syncFromCurrent(): void {
    if (this.dragging || this.jumping) {
      return;
    }
    this.sliderValue = this.clamp(this.currentPostNumber);
  }

  build() {
    // 满屏透明覆盖层(满高):只在右缘 Slider 处拦截触摸,其余放行给 List 滚动。
    // 满高 + alignItems Center 让滑块在屏幕垂直居中(根节点若只有 55% 高,会被父 Stack
    // 的 BottomEnd 对齐贴到底部——这是之前"滑块靠下"的根因)。
    RelativeContainer() {
      // 轨道盒:Slider 与气泡同处一个 Stack,气泡按手柄 Y 绝对定位,才能贴着手柄上下走。
      // 盒子加宽(SCRUBBER_STACK_WIDTH)给气泡留单行空间；Slider 靠 alignContent 贴向持握侧。
      // onAreaChange 量到轨道实际像素高,供 thumbCenterY 换算手柄纵坐标。
      Stack({ alignContent: this.smartReachLeftHanded ? Alignment.Start : Alignment.End }) {
        Slider({
          value: this.sliderValue,
          min: 1,
          max: Math.max(2, this.highestPostNumber),
          step: 1,
          direction: Axis.Vertical,
          // 顶部=1 楼(最早),底部=最高楼:往上滑趋近 1 楼,与阅读顺序一致。
          reverse: false
        })
          .width(this.isActive() ? 32 : 24)
          .height('100%')
          // 阅读时只留细轨道。隐藏手柄颜色，保持拖动热区和楼号映射不变。
          .blockStyle({ type: SliderBlockType.SHAPE, shape: new Rect({ width: 6, height: 28, radius: 3 }) })
          .blockSize({ width: 6, height: 28 })
          .blockColor(this.isActive() ? this.accent.color : Color.Transparent)
          .trackColor($r('app.color.border'))
          .selectedColor(this.isActive() ? this.accent.color : $r('app.color.border'))
          .trackThickness(this.isActive() ? 5 : 1.5)
          .showTips(false)
          .opacity(this.isActive() ? 1 : 0.55)
          .accessibilityText(`跳转楼层，第 ${this.sliderValue} 楼，最高 ${this.highestPostNumber} 楼`)
          .onChange((value: number, mode: SliderChangeMode) => {
            const v: number = Math.round(value);
            // 受控值始终跟手,避免中途重渲染把滑块拽离手指(拖动断触的常见根因)。
            this.sliderValue = v;
            if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
              // 松手:保持 sliderValue 停在 v(不弹回),进入跳转态并上抛。
              // loading 何时消失完全跟随 onJump 的 Promise:已加载楼立即 resolve→几乎不闪 loading;
              // 未加载楼拉完 rewindow 才 resolve→loading 恰好覆盖等待期。resolve/reject 都收尾。
              this.dragging = false;
              const epoch: number = this.beginJump(v);
              this.onJump(v).then(() => this.endJump(epoch), () => this.endJump(epoch));
            } else {
              this.dragging = true;
              if (this.jumping) {
                this.endJump(this.jumpEpoch);
              }
            }
          })

        // 拖动/跳转中的气泡贴在轨道内侧、纵坐标对齐手柄中心。跳转态内联 loading。
        if (this.dragging || this.jumping) {
          Row() {
            if (this.jumping) {
              LoadingProgress()
                .width(14)
                .height(14)
                .color(ON_DARK_FG)
                .margin({ right: 6 })
            }
            Text(this.jumping ? `跳转到 ${this.jumpTarget} 楼` : `${this.sliderValue} 楼`)
              .fontSize(15)
              .fontWeight(FontWeight.Medium)
              .fontColor(ON_DARK_FG)
          }
          // 盒子已够宽,气泡按内容自然撑开、单行不换行(不再估算宽度)。
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .backgroundColor(this.accent.fill)
          .borderRadius(16)
          .shadow({ radius: 8, color: SCRIM, offsetX: 0, offsetY: 2 })
          // 右手时用气泡右锚点，左手时用左锚点，使气泡始终朝屏幕内侧展开。
          .markAnchor({ x: this.smartReachLeftHanded ? 0 : '100%', y: '50%' })
          .position({ x: this.bubbleAnchorX(), y: this.thumbCenterY() })
        }
      }
      .width(SCRUBBER_STACK_WIDTH)
      .height('55%')
      .id('smartReachTopicScrubberTrack')
      .alignRules(this.trackAlignRules)
      // Slider 在盒内靠持握侧；额外向屏幕边缘推出 8vp，保持改造前贴边距离。
      .offset({ x: this.smartReachLeftHanded ? -8 : 8 })
      // 加宽后空白区不该挡列表滚动:整盒放行触摸,只有 Slider 子节点在右缘拦截拖动。
      .hitTestBehavior(HitTestMode.Transparent)
      .onAreaChange((_o: Area, area: Area) => {
        this.trackHeightPx = area.height as number;
      })
    }
    .width('100%')
    .height('100%')
    // 覆盖层本身不吃触摸,滚动照常穿透;只有 Slider 子节点在右缘拦截拖动。
    .hitTestBehavior(HitTestMode.Transparent)
  }

  // 气泡内侧锚点的横坐标(相对轨道盒左上角,vp)，与 Slider 保持 10vp 间隙。
  private bubbleAnchorX(): number {
    const sliderW: number = this.isActive() ? 32 : 24;
    if (this.smartReachLeftHanded) {
      return sliderW + 10;
    }
    return SCRUBBER_STACK_WIDTH - sliderW - 10;
  }

  // 手柄中心相对轨道盒顶部的纵坐标(vp)。reverse:false 下 value=1 在顶、=max 在底;
  // 手柄中心行程约 [block/2, H-block/2],据填充比例 f 线性插值。
  private thumbCenterY(): number {
    const block: number = 28;
    const H: number = this.trackHeightPx;
    if (H <= block) {
      return H / 2;
    }
    const max: number = Math.max(2, this.highestPostNumber);
    let f: number = (this.clamp(this.sliderValue) - 1) / (max - 1);
    if (f < 0) {
      f = 0;
    }
    if (f > 1) {
      f = 1;
    }
    return block / 2 + f * (H - block);
  }

  private isActive(): boolean {
    return this.dragging || this.jumping;
  }

  // 进入跳转态:记目标楼,武装超时兜底(跳转失败/落地事件没来时也能复位,避免卡在高亮)。
  private beginJump(target: number): number {
    const epoch: number = ++this.jumpEpoch;
    this.jumpTarget = target;
    this.jumping = true;
    this.clearJumpTimer();
    this.jumpTimerId = setTimeout(() => {
      this.endJump(epoch);
    }, 5000);
    return epoch;
  }

  private endJump(epoch: number): void {
    if (epoch !== this.jumpEpoch || !this.jumping) {
      return;
    }
    this.jumping = false;
    this.clearJumpTimer();
    // 加载期间被跳过的视口变更在此补齐，失败时也能回到实际所在楼层。
    this.syncFromCurrent();
  }

  private clearJumpTimer(): void {
    if (this.jumpTimerId >= 0) {
      clearTimeout(this.jumpTimerId);
      this.jumpTimerId = -1;
    }
  }

  // 楼号钳进 [1, max],避免刚进页/越界时 Slider 越限。
  private clamp(postNumber: number): number {
    const max: number = Math.max(2, this.highestPostNumber);
    if (postNumber < 1) {
      return 1;
    }
    if (postNumber > max) {
      return max;
    }
    return postNumber;
  }
}
