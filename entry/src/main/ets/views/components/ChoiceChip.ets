import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { FaIconDefinition, FaIconView, getFaIcon } from './FaIcon';

/**
 * 单选胶囊(chip)。首页筛选抽屉的过滤器区、已选标签区,以及搜索高级筛选面板共用同一套规格,
 * 免得两处各写一遍慢慢漂移。
 *
 * 规格(标准档 / compact 档):
 *  · 字号 14 / 13,行高 32 / 30,左右内边距 14 / 12,圆角 = 高度一半(正圆胶囊)
 *  · 选中主题色文字 + 同色系浅底 + Medium;未选 text_body + surface_muted + Regular
 *  · 禁用 chip_disabled_text + surface_muted(不压 opacity),且不响应点击
 *
 * 各主题色的选中文字与背景须在深浅模式下均满足 4.5:1 对比度。
 * 禁用态别再用「text_tertiary + 整体 opacity 0.6」那套:opacity 会把文字和底色一起往页面底色上拉,
 * 亮色下实测只剩 1.5:1(应用市场上架的无障碍检测就是卡在这两枚未登录 chip 上)。改成不压透明度、
 * 单靠一个本身就达标的灰(亮 4.9:1 / 暗 4.9:1,均相对 surface_muted 底)来表达「不可选」。
 */
@Component
export struct ChoiceChip {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 这几个一律 @Prop:普通成员变量只在组件创建时被父组件赋值一次,之后父组件再更新也不会同步进来
  // ——选中态、禁用态都是点一下就变的东西,写成普通变量的话 chip 会点了不变色。
  @Prop label: string = '';
  @Prop selected: boolean = false;
  // 命名避开 ArkUI 的通用属性 .enabled(),免得读起来像在设置组件可用性。
  @Prop chipDisabled: boolean = false;
  // 紧凑档:密集的次级筛选(搜索面板)用,比标准档小一号。
  @Prop compact: boolean = false;
  // 消息分栏共享一行，各项等宽；筛选标签仍按内容宽度排布。
  @Prop segment: boolean = false;
  // 尾部带 ✕ 的可移除形态(已选标签)。视觉上恒为选中态。
  @Prop removable: boolean = false;
  // 可选的前导图标:传 FaIcon 名(空 = 不画)。标签 chip 靠它把自己的专属图标带上,
  // 与帖子卡片上的标签徽章保持同一套视觉。
  @Prop iconId: string = '';
  // 图标色(十六进制)。空 = 跟随文字色。
  @Prop iconColor: string = '';
  onTap: () => void = () => {};
  // 禁用态被点时的出口。置灰本身只说明「现在不能选」,说不出为什么;
  // 未登录和「多标签只支持最新」两种限制都需要当场给一句话,否则用户只会觉得点不动。
  onBlockedTap: () => void = () => {};

  // 按下反馈。chips 的热区比整行小,没有按下态手感会发虚。
  @State private pressed: boolean = false;

  build() {
    Row({ space: this.removable ? 4 : 0 }) {
      if (this.iconId.length > 0) {
        FaIconView({
          icon: this.leadingIcon(),
          color: this.leadingIconColor(),
          iconSize: this.compact ? 10 : 11
        })
          .margin({ right: 5 })
      }

      Text(this.label)
        .fontSize(this.compact ? 13 : 14)
        .fontColor(this.chipForeground())
        .fontWeight(this.isHighlighted() ? FontWeight.Medium : FontWeight.Regular)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })

      if (this.removable) {
        Text('✕')
          .fontSize(this.compact ? 10 : 11)
          .fontColor(this.chipForeground())
      }
    }
    // layoutWeight 分配的是外层组件的空间，内部点击行也要铺满这一格。
    .width(this.segment ? '100%' : 'auto')
    .height(this.segment ? 36 : (this.compact ? 30 : 32))
    // 带 ✕ 时右侧内边距收一点:✕ 本身已经贡献了视觉留白,照常给会显得右边空一块。
    .padding({
      left: this.segment ? 2 : (this.compact ? 12 : 14),
      right: this.segment ? 2 : (this.removable ? (this.compact ? 9 : 10) : (this.compact ? 12 : 14))
    })
    .margin({ right: this.segment ? 0 : 8, bottom: this.segment ? 0 : 8 })
    .justifyContent(FlexAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(this.removable ? `移除${this.label}` : this.label)
    .accessibilitySelected(this.selected)
    .backgroundColor(this.chipBackground())
    .borderRadius(this.segment ? 11 : (this.compact ? 15 : 16))
    .animation({ duration: 160, curve: Curve.EaseOut })
    // 禁用态不再整体压暗:压暗的是「文字 + 底色」一起,对比度反而掉到 1.5:1。不可选由文字色表达。
    .opacity(this.pressed ? 0.7 : 1)
    .alignItems(VerticalAlign.Center)
    .onTouch((event: TouchEvent) => {
      if (this.chipDisabled) {
        return;
      }
      if (event.type === TouchType.Down) {
        this.pressed = true;
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.pressed = false;
      } else if (event.type === TouchType.Move) {
        // 手指按下后改为横向滑动(首页筛选 chips 现在是可横滑的 List)时,
        // ArkUI 不保证一定送 Cancel。收到 Move 就当作"不再是点击",立刻撤掉按下态 ——
        // 否则这一枚会一直停在 0.7 透明度上,看起来像坏了。
        this.pressed = false;
      }
    })
    .onClick(() => {
      if (this.chipDisabled) {
        this.onBlockedTap();
        return;
      }
      this.onTap();
    })
  }

  // FaIcon 取不到时给个同名兜底(FaIconView 自己会处理缺资源,不会崩)。
  private leadingIcon(): FaIconDefinition {
    const def: FaIconDefinition | undefined = getFaIcon(this.iconId);
    return def !== undefined ? def : { id: this.iconId, rawfilePath: `fa_icons/${this.iconId}.svg` };
  }

  private leadingIconColor(): ResourceColor {
    return this.iconColor.length > 0 ? this.iconColor : this.chipForeground();
  }

  private isHighlighted(): boolean {
    return (this.selected || this.removable) && !this.chipDisabled;
  }

  private chipForeground(): ResourceColor {
    if (this.chipDisabled) {
      // 专用灰:比正文浅到一眼看出「不可选」,又满足正文 4.5:1(在 surface_muted 底上亮 4.9 / 暗 4.9)。
      return $r('app.color.chip_disabled_text');
    }
    return this.isHighlighted() ? this.accent.color : $r('app.color.text_body');
  }

  private chipBackground(): ResourceColor {
    if (this.segment && !this.isHighlighted()) {
      return Color.Transparent;
    }
    return this.isHighlighted() ? this.accent.surface : $r('app.color.surface_muted');
  }
}
