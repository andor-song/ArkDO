import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
// 前摄挖孔处的未读消息胶囊:登录且有未读时,在挖孔正下方浮一条磨砂小胶囊,
// 点按直达通知页。数据源 = NotificationEventBus(轮询/实时通道/会话检查都会发)。
//
// 优先对齐顶部挖孔，在状态栏下方显示。没有顶部挖孔或会遮住两侧导航按钮时居中。
import { NotificationEventBus, NotificationSnapshot } from '../../services/notification/NotificationEventBus';
import {
  CUTOUT_HEIGHT_INSET_KEY,
  CUTOUT_LEFT_INSET_KEY,
  CUTOUT_TOP_INSET_KEY,
  CUTOUT_WIDTH_INSET_KEY,
  SYS_TOP_INSET_KEY
} from '../../common/utils/ImmersiveWindow';
import { SHADOW_SOFT } from '../../common/theme/Palette';
import { Log } from '../../services/logging/Log';

const LOG_TAG: string = '[ArkDO][CutoutCapsule]';
// 胶囊顶边到挖孔下缘的空当(vp)。太小会贴住镜头,太大不像是挖孔处的提醒。
const CUTOUT_GAP_VP: number = 3;
// 无挖孔时的退化位置:状态栏下缘再往下让一点。
const NO_CUTOUT_FALLBACK_GAP_VP: number = 4;
// 两侧分别留出标题栏返回键、操作菜单的点击区域。
const TITLE_ACTION_WIDTH_VP: number = 48;

@Component
export struct MessageCutoutCapsule {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 点胶囊跳通知页(由宿主 RootTabPage 注入,复用铃铛那条导航)。
  onOpen: () => void = () => {};
  // 仅约束首页的提示文字，搜索框本身仍可整行点击。0 表示没有占位。
  onLeadingEdgeChange: (leftVp: number) => void = () => {};
  @StorageProp(CUTOUT_LEFT_INSET_KEY) private cutoutLeftVp: number = 0;
  @StorageProp(CUTOUT_TOP_INSET_KEY) private cutoutTopVp: number = 0;
  @StorageProp(CUTOUT_WIDTH_INSET_KEY) private cutoutWidthVp: number = 0;
  @StorageProp(CUTOUT_HEIGHT_INSET_KEY) private cutoutHeightVp: number = 0;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @State private unread: number = 0;
  private unsubscribeNotifications?: () => void = undefined;
  // Area.width 已是 vp；响应式保存，让首次测量、旋转和分屏更新居中位置。
  @State private containerWidthVp: number = 0;
  @State private capsuleWidthVp: number = 0;

  aboutToAppear(): void {
    this.unread = NotificationEventBus.current().unread;
    this.unsubscribeNotifications = NotificationEventBus.subscribe((snapshot: NotificationSnapshot) => {
      this.unread = snapshot.unread;
      if (snapshot.unread <= 0) this.onLeadingEdgeChange(0);
    });
    Log.i(`${LOG_TAG} appear unread=${this.unread}`);
  }

  aboutToDisappear(): void {
    if (this.unsubscribeNotifications) {
      this.unsubscribeNotifications();
      this.unsubscribeNotifications = undefined;
      this.onLeadingEdgeChange(0);
    }
  }

  private hasCutout(): boolean {
    return this.cutoutWidthVp > 0 && this.cutoutHeightVp > 0 && this.cutoutTopVp >= 0 &&
      this.cutoutTopVp <= Math.max(this.sysTopInset, this.cutoutHeightVp) && this.cutoutLeftVp >= 0 &&
      this.cutoutLeftVp + this.cutoutWidthVp <= this.containerWidthVp;
  }

  // 胶囊左缘锚点(经 markAnchor x:'50%' 后即「胶囊中心」落点)。
  private capsuleCenterX(): number {
    if (this.hasCutout()) {
      const center = this.cutoutLeftVp + this.cutoutWidthVp / 2;
      const margin = TITLE_ACTION_WIDTH_VP + this.capsuleWidthVp / 2;
      if (center >= margin && center <= this.containerWidthVp - margin) return center;
    }
    return this.containerWidthVp / 2;
  }

  private capsuleTop(): number {
    const safeTop = this.sysTopInset + NO_CUTOUT_FALLBACK_GAP_VP;
    return this.hasCutout() ? Math.max(safeTop, this.cutoutTopVp + this.cutoutHeightVp + CUTOUT_GAP_VP) : safeTop;
  }

  build() {
    // 本组件的「外壳」在根 Stack(RootTabPage)里是顶层兄弟,那里通过调用点
    // .hitTestBehavior(HitTestMode.None) 让外壳不参与命中、不阻挡下层 Navigation(见
    // RootTabPage 挂载处注释)。这里内部 Stack 保持 Transparent 即可:自身不拦兄弟、
    // 子节点(胶囊)照常命中,胶囊仍然可点。
    Stack() {
      if (this.unread > 0) {
        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.bell_fill'))
            .fontSize(13)
            .fontColor([this.accent.color])
          Text(this.formatCount())
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary'))
        }
        .padding({ left: 11, right: 11, top: 5, bottom: 5 })
        // 与详情页「N 条新回复」/悬浮回复按钮同一套磨砂:强磨砂 + 通透。
        .backgroundEffect({
          radius: 18,
          color: $r('app.color.hds_floating_action_bg'),
          saturation: 1.2
        })
        .borderRadius(15)
        .shadow({ radius: 8, color: SHADOW_SOFT, offsetX: 0, offsetY: 2 })
        .position({ x: this.capsuleCenterX(), y: this.capsuleTop() })
        // 定位参考点取自身中心:position 的 x 直接就是「挖孔中心横坐标」,不必预知胶囊宽度。
        .markAnchor({ x: '50%', y: 0 })
        .onAreaChange((_previous: Area, area: Area) => {
          // 字体缩放或未读数从 9 变为 99+ 时，按胶囊实际宽度重新避让。
          const width = area.width as number;
          if (!this.unsubscribeNotifications || this.unread <= 0 || width <= 0) return;
          if (width !== this.capsuleWidthVp) this.capsuleWidthVp = width;
          if (this.containerWidthVp > 0) this.onLeadingEdgeChange(this.capsuleCenterX() - width / 2);
        })
        .accessibilityGroup(true)
        .accessibilityText(`${this.unread} 条未读消息，打开消息中心`)
        .onClick(() => {
          // 退场动画的最后一帧仍可能收到之前排队的点击。
          if (this.unread <= 0 || !this.unsubscribeNotifications) return;
          Log.i(`${LOG_TAG} open notifications unread=${this.unread}`);
          this.onOpen();
        })
        .transition(TransitionEffect.OPACITY.animation({ duration: 150, curve: Curve.EaseOut }))
      }
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.Transparent)
    .onAreaChange((_oldValue: Area, newValue: Area) => {
      const widthVp: number = newValue.width as number;
      if (widthVp > 0) {
        this.containerWidthVp = widthVp;
      }
    })
  }

  private formatCount(): string {
    // 与底部消息栏共用同一个总数；其中已经包含私信。
    return this.unread > 99 ? '99+' : `${this.unread}`;
  }
}
