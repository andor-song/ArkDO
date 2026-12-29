import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { HOME_FILTER_ACTIVE_KEY } from '../../common/constants/StorageKeys';
import { NotificationEventBus, NotificationSnapshot } from '../../services/notification/NotificationEventBus';
import { SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { BOTTOM_TAB_BAR_HEIGHT } from '../../common/theme/Metrics';

// ===== 飞书/微信式底部导航栏 =====
// 4 个一级 tab 等分:话题 / 筛选 / 消息 / 我的。选中主题色高亮、未选中灰色,
// 顶部 1vp 分隔线、底部跟随 HOME 指示条安全区。消息 tab 订阅提醒未读事件显示红点角标。
// 筛选 tab 用 2×2 四格方块(square_grid_2x2)图标。
// 悬浮在 RootTabPage 根 Stack 底部,选中态由宿主单向驱动(@Prop current),
// 仅四个一级 tab 在栈顶时由宿主挂载。

const TAB_ICON_SIZE: number = 24;
const TAB_LABEL_SIZE: number = 11;

export enum BottomTabId {
  HOME = 0,
  CATEGORIES = 1,
  NOTIFICATIONS = 2,
  PROFILE = 3
}

const TAB_LABELS: string[] = ['话题', '版块', '消息', '我的'];

@Component
export struct BottomTabBar {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(HOME_FILTER_ACTIVE_KEY) private homeFilterActive: boolean = false;
  // 选中 tab:父组件驱动。点击通过 onSelect 上抛,由父组件改状态回灌。
  @Prop current: number = BottomTabId.HOME;
  onSelect: (tab: BottomTabId) => void = () => {};
  onHomeReselect: () => void = () => {};
  onTabReselect: (tab: BottomTabId) => void = () => {};
  @State private unread: number = 0;
  private unsubscribe?: () => void = undefined;

  aboutToAppear(): void {
    this.unread = NotificationEventBus.current().unread;
    this.unsubscribe = NotificationEventBus.subscribe((snapshot: NotificationSnapshot) => {
      this.unread = snapshot.unread;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = undefined;
    }
  }

  // 选中/未选中图标:方法内 switch 返回字面量资源,规避顶层 $r 在 ArkTS strict 下的限制。
  private onSymbol(index: number): Resource {
    switch (index) {
      case BottomTabId.HOME: return $r('sys.symbol.house_fill');
      case BottomTabId.CATEGORIES: return $r('sys.symbol.square_grid_2x2');
      case BottomTabId.NOTIFICATIONS: return $r('sys.symbol.message_fill');
      case BottomTabId.PROFILE: return $r('sys.symbol.person_fill');
      default: return $r('sys.symbol.house_fill');
    }
  }

  private offSymbol(index: number): Resource {
    switch (index) {
      case BottomTabId.HOME: return $r('sys.symbol.house');
      case BottomTabId.CATEGORIES: return $r('sys.symbol.square_grid_2x2');
      case BottomTabId.NOTIFICATIONS: return $r('sys.symbol.message');
      case BottomTabId.PROFILE: return $r('sys.symbol.person');
      default: return $r('sys.symbol.house');
    }
  }

  build() {
    Column() {
      Row() {
        ForEach(TAB_LABELS, (label: string, index: number) => {
          this.TabItem(label, index)
        }, (label: string, index: number) => `${label}_${index}`)
      }
      .width('100%')
      .height(BOTTOM_TAB_BAR_HEIGHT)
      .alignItems(VerticalAlign.Center)

      // 底部 HOME 指示条安全区(手势条高低由系统安全区决定)。
      Row() {}
        .width('100%')
        .height(this.sysBottomInset)
    }
    .width('100%')
    .border({ width: { top: 0.5 }, color: $r('app.color.tab_bar_sep') })
    .backgroundColor($r('app.color.tab_bar_bg'))
  }

  @Builder
  private TabItem(label: string, index: number) {
    Column({ space: 2 }) {
      Stack({ alignContent: Alignment.Center }) {
        SymbolGlyph(index === this.current ? this.onSymbol(index) : this.offSymbol(index))
          .fontSize(TAB_ICON_SIZE)
          .fontColor([index === this.current ? this.accent.color : $r('app.color.tab_fg_off')])
          .renderingStrategy(SymbolRenderingStrategy.SINGLE)
        // 未读红点目前代表站内提醒,不把私信或聊天数量混算到提醒数量里。
        if (index === BottomTabId.NOTIFICATIONS && this.unread > 0) {
          Circle()
            .width(7)
            .height(7)
            .fill($r('app.color.tab_badge'))
            .position({ x: 33, y: 2 })
        } else if (index === BottomTabId.CATEGORIES && this.homeFilterActive) {
          Circle()
            .width(6)
            .height(6)
            .fill(this.accent.color)
            .position({ x: 33, y: 3 })
        }
      }
      .width(48)
      .height(28)
      .borderRadius(14)
      .backgroundColor(index === this.current ? this.accent.surface : Color.Transparent)

      Text(label)
        .fontSize(TAB_LABEL_SIZE)
        .maxFontScale(1.3)
        .maxLines(1)
        .fontColor(index === this.current ? this.accent.color : $r('app.color.tab_fg_off'))
        .fontWeight(index === this.current ? FontWeight.Medium : FontWeight.Regular)
    }
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .height('100%')
    .accessibilityGroup(true)
    .accessibilitySelected(index === this.current)
    .accessibilityText(index === BottomTabId.NOTIFICATIONS && this.unread > 0 ? `消息，${this.unread} 条未读提醒` : label)
    .accessibilityDescription(index === BottomTabId.HOME && index === this.current ? '再次点击回到顶部' : '')
    .onClick(() => {
      if (index === this.current) {
        if (index === BottomTabId.HOME) {
          this.onHomeReselect();
        } else {
          this.onTabReselect(index as BottomTabId);
        }
        return;
      }
      this.onSelect(index as BottomTabId);
    })
  }
}
