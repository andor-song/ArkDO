import { showToast as promptToast } from '../../common/utils/Toast';
import { Log } from '../../services/logging/Log';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { bundleManager, common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { THEME_MODE_STORAGE_KEY, ThemeManager, ThemeMode } from '../../common/theme/ThemeManager';
import {
  FAB_GLASS_ENABLED_DEFAULT,
  FAB_GLASS_ENABLED_STORAGE_KEY,
  FAB_GLASS_RADIUS_DEFAULT,
  FAB_GLASS_RADIUS_MAX,
  FAB_GLASS_RADIUS_MIN,
  FAB_GLASS_RADIUS_STORAGE_KEY,
  FabGlassPrefs
} from '../../common/ui/FabGlassPrefs';
import { SYS_BOTTOM_INSET_KEY, SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { ACCENT_OPTIONS, AccentOption, DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { TITLE_FONT_SIZE_DEFAULT, TOPIC_LIST_TITLE_FONT_SIZE_KEY } from '../../common/theme/TopicListStylePrefs';
import { READING_BODY_FONT_SIZE_KEY, READING_FONT_SIZE_DEFAULT } from '../../common/theme/ReadingFontSizePrefs';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { SiteCapabilities } from '../../services/site/SiteCapabilities';
import { RealtimeTopicsPrefs, REALTIME_TOPICS_ENABLED_STORAGE_KEY } from '../../services/realtime/RealtimeTopicsPrefs';
import { RealtimePostsPrefs, REALTIME_POSTS_ENABLED_STORAGE_KEY } from '../../services/realtime/RealtimePostsPrefs';
import { AnimatedAvatarPrefs, ANIMATED_AVATAR_ENABLED_STORAGE_KEY } from '../../services/avatar/AnimatedAvatarPrefs';
import { BadgeFilterPrefs, BADGE_FILTER_ENABLED_STORAGE_KEY } from '../../services/home/BadgeFilterPrefs';
import { LotteryTipPrefs, LOTTERY_TIP_ENABLED_STORAGE_KEY } from '../../services/topic/LotteryTipPrefs';
import { HoldingHandManager } from '../../common/utils/HoldingHandManager';
import { SMART_REACH_STATUS_STORAGE_KEY, SmartReachStatus } from '../../common/ui/SmartReachLayout';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';

const LOG_TAG: string = '[ArkDO][Settings]';

// 单对象字面量让 @Builder 按引用接收状态，返回设置时也能即时刷新字号和开关。
interface SwitchRowParams {
  icon: Resource;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

interface SettingRowParams {
  icon: Resource;
  label: string;
  value?: string;
  open: () => void;
}

@Component
export struct SettingsPage {
  siteReader: boolean = false;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private titleSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(READING_BODY_FONT_SIZE_KEY) private bodySize: number = READING_FONT_SIZE_DEFAULT;
  onBack: () => void = () => {};
  // 四个分类子页入口:本页不持有 navPathStack,push 均由 RootTabPage 注入。
  onOpenPush: () => void = () => {};
  // 静音的版块与标签:与「通知」同组,但改的是版块/标签维度的通知档位。
  onOpenMutes: () => void = () => {};
  onOpenNetwork: () => void = () => {};
  // 存储与缓存:图片缓存与已下载附件的清理。与「网络与连接」同组(都是设备侧资源)。
  onOpenStorage: () => void = () => {};
  // 帖子列表样式子页(字号/字重/行高/行间距/头像)。
  onOpenTopicListStyle: () => void = () => {};
  // 阅读字号子页(正文基准字号/行高)。
  onOpenReadingFontSize: () => void = () => {};
  onOpenDiagnostics: () => void = () => {};
  @StorageProp(THEME_MODE_STORAGE_KEY) themeMode: ThemeMode = ThemeMode.SYSTEM;
  // 「悬浮按钮玻璃效果」开关:镜像 AppStorage,onChange 落盘后两处 FAB 即时响应。默认关。
  @StorageProp(FAB_GLASS_ENABLED_STORAGE_KEY) private fabGlassEnabled: boolean = FAB_GLASS_ENABLED_DEFAULT;
  // 磨砂半径:滑块拖动时每帧回写 AppStorage(两处 FAB 跟手),松手才落盘。
  @StorageProp(FAB_GLASS_RADIUS_STORAGE_KEY) private fabGlassRadius: number = FAB_GLASS_RADIUS_DEFAULT;

  // ---- 原「实验性功能」页并入的 6 个开关(2026-10-14:两个功能补完后实验室页整体撤销) ----
  // 5 个布尔开关走 AppStorage 镜像(BooleanPref 在冷启动与 setEnabled 时都会镜像),页面即时跟随;
  // 智感握姿没有 enabled 的镜像键(它的状态是能力判定的一部分),单独用 @State + 进页读取。
  @StorageProp(REALTIME_TOPICS_ENABLED_STORAGE_KEY) private realtimeTopicsEnabled: boolean = false;
  @StorageProp(REALTIME_POSTS_ENABLED_STORAGE_KEY) private realtimePostsEnabled: boolean = false;
  @StorageProp(ANIMATED_AVATAR_ENABLED_STORAGE_KEY) private animatedAvatarEnabled: boolean = true;
  @StorageProp(BADGE_FILTER_ENABLED_STORAGE_KEY) private badgeFilterEnabled: boolean = false;
  @StorageProp(LOTTERY_TIP_ENABLED_STORAGE_KEY) private lotteryTipEnabled: boolean = true;
  @StorageProp(SMART_REACH_STATUS_STORAGE_KEY) private smartReachStatus: SmartReachStatus = 'disabled';
  @State private smartReachEnabled: boolean = false;
  @State private infoVisible: boolean = false;
  @State private showLicenses: boolean = false;
  @State private licenseName: string = '';
  @State private licenseText: string = '';
  @State private appVersion: string = '';
  private scroller: Scroller = new Scroller();
  private disclaimerDialogController: CustomDialogController = new CustomDialogController({
    builder: DisclaimerDialog(),
    alignment: DialogAlignment.Center,
    customStyle: true,
    autoCancel: true
  });
  private aboutDialogController: CustomDialogController = new CustomDialogController({
    builder: AboutDialog(),
    alignment: DialogAlignment.Center,
    customStyle: true,
    autoCancel: true
  });

  aboutToAppear(): void {
    this.readAppVersion();
    this.smartReachEnabled = HoldingHandManager.isEnabled();
  }

  @Builder
  private SwitchRow(params: SwitchRowParams) {
    Row({ space: 12 }) {
      SymbolGlyph(params.icon)
        .fontSize(20)
        .fontColor([params.disabled ? $r('app.color.text_secondary') : this.accent.color])
      Column({ space: 3 }) {
        Text(params.label)
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
        if (params.hint) {
          Text(params.hint)
            .fontSize(12)
            .fontColor($r('app.color.text_secondary'))
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Toggle({ type: ToggleType.Switch, isOn: params.checked })
        .selectedColor(this.accent.fill)
        .enabled(!params.disabled)
        .accessibilityText(params.label)
        .accessibilityDescription(params.hint ?? '')
        .onChange((checked: boolean) => {
          if (!params.disabled) {
            params.onChange(checked);
          }
        })
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: 10 })
  }

  // 卡片分组容器:无描边,靠灰底衬托。
  @Styles
  cardStyle() {
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.SettingsScrollableContent()
      this.SettingsTitleBarOverlay()
    }
    .bindSheet($$this.infoVisible, this.InfoSheet, {
      height: SheetSize.LARGE, dragBar: true, showClose: true
    })
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  // ==================== Builder ====================

  @Builder
  private SettingsScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))
        this.SettingsContent()
      }
      .width('100%')
      .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .align(Alignment.Top)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private SettingsTitleBarOverlay() {
    HdsNavigation() {
      Column()
        .width('100%')
        .height('100%')
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle(),
      content: {
        title: {
          mainTitle: '设置'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.onBack();
          }
        }
      }
    })
    .bindToScrollable([this.scroller])
    .titleMode(HdsNavigationTitleMode.MINI)
    // 只当标题栏容器用,不参与分栏(分栏由 RootTabPage 根 Navigation 负责)。默认 Auto 会在
    // 宽度 ≥600vp 时自切 Split——平板横屏右详情栏就会多出一条可拖的分割线,菜单也被挤到线左边。
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private SettingsContent() {
    Column() {
      this.GroupLabel('外观与显示')
      Column() {
        this.AppearanceCell()
        if (!this.siteReader) {
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.background_blurred'), label: '悬浮按钮玻璃效果', checked: this.fabGlassEnabled,
            onChange: (on: boolean) => FabGlassPrefs.setEnabled(this.hostContext(), on)
          })
          if (this.fabGlassEnabled) {
            this.FabGlassRadiusRow()
          }
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.person'), label: '动态头像', checked: this.animatedAvatarEnabled,
            onChange: (on: boolean) => AnimatedAvatarPrefs.setEnabled(this.hostContext(), on)
          })
        }
      }
      .cardStyle()

      this.GroupLabel('阅读与浏览')
      Column() {
        this.SettingCell({ icon: $r('sys.symbol.doc_text'), label: '帖子列表样式', value: `标题 ${this.titleSize}`,
          open: () => this.onOpenTopicListStyle() })
        this.HairlineInset()
        this.SettingCell({ icon: $r('sys.symbol.textformat'), label: '阅读字号', value: `正文 ${this.bodySize}`,
          open: () => this.onOpenReadingFontSize() })
        if (!this.siteReader) {
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.funnel'), label: '快速筛选', hint: '点首页的分类或标签筛选帖子',
            checked: this.badgeFilterEnabled,
            onChange: (on: boolean) => BadgeFilterPrefs.setEnabled(this.hostContext(), on)
          })
        }
      }
      .cardStyle()

      if (!this.siteReader) {
        this.GroupLabel('消息与通知')
        Column() {
          this.SettingCell({ icon: $r('sys.symbol.bell'), label: '通知', open: () => this.onOpenPush() })
          this.HairlineInset()
          this.SettingCell({ icon: $r('sys.symbol.eye_slash'), label: '静音的版块与标签', open: () => this.onOpenMutes() })
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.dot_radiowaves_left_and_right'), label: '首页新话题提醒', hint: '点顶部提示加载新话题',
            checked: this.realtimeTopicsEnabled,
            onChange: (on: boolean) => RealtimeTopicsPrefs.setEnabled(this.hostContext(), on)
          })
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.message'), label: '帖子内新回复提醒', hint: '阅读时自动接收新回复',
            checked: this.realtimePostsEnabled,
            onChange: (on: boolean) => RealtimePostsPrefs.setEnabled(this.hostContext(), on)
          })
          if (SiteCapabilities.lotteryTopics) {
            this.HairlineInset()
            this.SwitchRow({
              icon: $r('sys.symbol.exclamationmark_circle'), label: '抽奖帖提醒', hint: '进入抽奖帖时提示回复规则',
              checked: this.lotteryTipEnabled,
              onChange: (on: boolean) => LotteryTipPrefs.setEnabled(this.hostContext(), on)
            })
          }
        }
        .cardStyle()
      }

      this.GroupLabel('网络与存储')
      Column() {
        if (!this.siteReader) {
          Row() {
            SymbolGlyph($r('sys.symbol.house')).fontSize(20).fontColor([this.accent.color])
            Text('论坛地址')
              .fontSize(15).fontColor($r('app.color.text_primary'))
              .layoutWeight(1).margin({ left: 12 })
            Text(LINUX_DO_HOST).fontSize(13).fontColor($r('app.color.text_secondary'))
          }
          .width('100%')
          .constraintSize({ minHeight: 52 })
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
          .accessibilityGroup(true)
          .accessibilityText(`论坛地址，${LINUX_DO_HOST}`)
          this.HairlineInset()
        }
        this.SettingCell({ icon: $r('sys.symbol.wifi'), label: '网络与连接', open: () => this.onOpenNetwork() })
        this.HairlineInset()
        this.SettingCell({ icon: $r('sys.symbol.doc_text'), label: '存储与缓存', open: () => this.onOpenStorage() })
      }
      .cardStyle()

      if (!this.siteReader) {
        this.GroupLabel('隐私与权限')
        Column() {
          this.SettingCell({ icon: $r('sys.symbol.info_circle'), label: '权限与数据说明',
            open: (): void => { this.openInfo(false); } })
          this.HairlineInset()
          this.SwitchRow({
            icon: $r('sys.symbol.arrow_up_left_and_arrow_down_right'), label: '智感握姿',
            hint: this.smartReachStatus === 'unsupported' ? '当前设备不支持单手识别' : '悬浮按钮跟随握持方向移动',
            disabled: this.smartReachStatus === 'unsupported', checked: this.smartReachEnabled,
            onChange: (on: boolean) => {
              this.smartReachEnabled = on;
              HoldingHandManager.setEnabled(this.hostContext(), on);
            }
          })
          this.HairlineInset()
          this.SettingCell({ icon: $r('sys.symbol.stethoscope'), label: '诊断日志', open: () => this.onOpenDiagnostics() })
        }
        .cardStyle()
        this.AboutGroup()
      }
    }
    .width('100%')
    .padding({ bottom: this.sysBottomInset + 24 })
  }

  @Builder
  private AppearanceCell() {
    Row({ space: 12 }) {
      this.ModePreview(ThemeMode.SYSTEM, '跟随系统')
      this.ModePreview(ThemeMode.LIGHT, '浅色')
      this.ModePreview(ThemeMode.DARK, '深色')
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 16, bottom: 14 })
    this.HairlineInset()
    Row() {
      Text('主题色')
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
      Text(this.accent.label)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.accent.color)
    }
    .width('100%')
    .justifyContent(FlexAlign.SpaceBetween)
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12 })
    Row() {
      ForEach(ACCENT_OPTIONS, (option: AccentOption) => {
        Stack() {
          Circle().width(30).height(30).fill(option.light)
          if (this.accent.id === option.id) {
            Circle().width(38).height(38).fill(Color.Transparent).stroke(this.accent.color).strokeWidth(2)
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(17)
              .fontWeight(FontWeight.Bold)
              .fontColor([Color.White])
          }
        }
        .layoutWeight(1)
        .height(48)
        .accessibilityGroup(true)
        .accessibilityText(option.label)
        .accessibilitySelected(this.accent.id === option.id)
        .onClick(() => ThemeManager.setAccent(this.hostContext(), option.id))
      }, (option: AccentOption) => option.id)
    }
    .width('100%')
    .padding({ left: 8, right: 8, top: 4, bottom: 6 })
  }

  // 缩略图独立展示明暗，不随当前模式翻转。跟随系统用左右两半表示。
  @Builder
  private ModePreview(mode: ThemeMode, label: string) {
    Column({ space: 7 }) {
      Stack() {
        Row() {
          if (mode !== ThemeMode.DARK) {
            Row().layoutWeight(1).height('100%').backgroundColor('#F1F3F7')
          }
          if (mode !== ThemeMode.LIGHT) {
            Row().layoutWeight(1).height('100%').backgroundColor('#282B33')
          }
        }
        .width('100%')
        .height('100%')
        Column({ space: 7 }) {
          Row({ space: 6 }) {
            Circle().width(13).height(13).fill(this.accent.fill)
            Row().height(5).layoutWeight(1).borderRadius(3)
              .backgroundColor(mode === ThemeMode.DARK ? '#CED3DB' : '#828C9E')
          }
          .width('100%')
          Row().height(4).width('100%').borderRadius(2).backgroundColor('#929CAD')
          Row().height(4).width('65%').borderRadius(2).backgroundColor('#929CAD')
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 12, right: 12 })
      }
      .width('100%')
      .height(62)
      .borderRadius(11)
      .border({ width: 2, color: this.themeMode === mode ? this.accent.color : Color.Transparent })
      .clip(true)
      Text(label)
        .fontSize(13)
        .textAlign(TextAlign.Center)
        .fontWeight(this.themeMode === mode ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.themeMode === mode ? this.accent.color : $r('app.color.text_secondary'))
    }
    .layoutWeight(1)
    .accessibilityGroup(true)
    .accessibilityText(label)
    .accessibilitySelected(this.themeMode === mode)
    .onClick(() => ThemeManager.setMode(this.hostContext(), mode))
  }

  // 磨砂强度滑块。两端标出极值,让人一眼知道还能调多少;拖动时首页/详情页的 FAB 已经在跟着变,
  // 本页看不到它们,所以当前值也直接标在右上角,不至于全靠盲拖。
  @Builder
  private FabGlassRadiusRow() {
    Column() {
      Row() {
        Text('磨砂强度')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        Text(`${this.fabGlassRadius}`)
          .fontSize(13)
          .fontColor($r('app.color.text_faint'))
      }
      .width('100%')

      Row() {
        Text(`${FAB_GLASS_RADIUS_MIN}`)
          .fontSize(11)
          .fontColor($r('app.color.text_faint'))
        Slider({
          value: this.fabGlassRadius,
          min: FAB_GLASS_RADIUS_MIN,
          max: FAB_GLASS_RADIUS_MAX,
          step: 1,
          style: SliderStyle.OutSet
        })
          .layoutWeight(1)
          .selectedColor(this.accent.color)
          .trackThickness(4)
          .onChange((value: number, mode: SliderChangeMode) => {
            this.setFabGlassRadius(value,
              mode === SliderChangeMode.End || mode === SliderChangeMode.Click);
          })
        Text(`${FAB_GLASS_RADIUS_MAX}`)
          .fontSize(11)
          .fontColor($r('app.color.text_faint'))
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SettingCell(params: SettingRowParams) {
    Row() {
      SymbolGlyph(params.icon)
        .fontSize(20)
        .fontColor([this.accent.color])
      Text(params.label)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .layoutWeight(1)
        .margin({ left: 12 })
      if (params.value) {
        Text(params.value)
          .fontSize(13)
          .fontColor($r('app.color.text_secondary'))
          .constraintSize({ maxWidth: '46%' })
          .textAlign(TextAlign.End)
          .margin({ left: 10, right: 6 })
      }
      this.ChevronIcon()
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
    .accessibilityGroup(true)
    .accessibilityText(params.value ? `${params.label}，${params.value}` : params.label)
    .onClick(() => params.open())
  }

  @Builder
  private PrivacyItem(title: string, detail: string) {
    Column({ space: 6 }) {
      Text(title)
        .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      Text(detail)
        .fontSize(14).lineHeight(23).fontColor($r('app.color.text_secondary'))
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ top: 14, bottom: 14 })
  }

  @Builder
  private InfoSheet() {
    if (this.showLicenses) {
      this.LicensesSheet()
    } else {
      this.PrivacySheet()
    }
  }

  private openInfo(licenses: boolean): void {
    this.showLicenses = licenses;
    this.licenseName = '';
    this.licenseText = '';
    this.infoVisible = true;
  }

  private readLicense(name: string, file: string): void {
    try {
      const bytes: Uint8Array = this.hostContext().resourceManager.getRawFileContentSync(`licenses/${file}.txt`);
      this.licenseText = util.TextDecoder.create('utf-8').decodeToString(bytes).trim();
      this.licenseName = name;
    } catch (_) {
      promptToast(this.getUIContext(), '暂时无法打开许可文本，请重试');
    }
  }

  @Builder
  private LicenseRow(name: string, detail: string, file: string) {
    Row({ space: 12 }) {
      Column({ space: 5 }) {
        Text(name).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
        Text(detail).fontSize(13).fontColor($r('app.color.text_secondary'))
      }
      .alignItems(HorizontalAlign.Start).layoutWeight(1)
      this.ChevronIcon()
    }
    .width('100%').padding({ top: 16, bottom: 16 })
    .accessibilityGroup(true).accessibilityText(`${name}，${detail}，查看许可原文`)
    .onClick(() => this.readLicense(name, file))
  }

  @Builder
  private LicensesSheet() {
    Column() {
      if (this.licenseName) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.chevron_left')).fontSize(15).fontColor([this.accent.color])
          Text('许可列表').fontSize(15).fontColor(this.accent.color)
        }
        .height(48).alignSelf(ItemAlign.Start).accessibilityGroup(true).accessibilityText('返回许可列表')
        .onClick(() => { this.licenseName = ''; this.licenseText = ''; })
        Text(this.licenseName).fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
          .width('100%').padding({ bottom: 12 })
        Scroll() {
          Text(this.licenseText).fontSize(14).lineHeight(22).fontColor($r('app.color.text_secondary'))
            .copyOption(CopyOptions.InApp).width('100%').padding({ bottom: this.sysBottomInset + 24 })
        }
        .layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
      } else {
        Text('开源许可').fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
          .width('100%').padding({ top: 20, right: 44, bottom: 12 })
        Scroll() {
          Column() {
            this.LicenseRow('ArkDO', '应用源码 · MIT', 'arkdo')
            this.HairlineInset()
            this.LicenseRow('@rv/image-preview', '图片预览 · 2.1.3 · MIT', 'preview')
            this.HairlineInset()
            this.LicenseRow('markdown-it', '正文排版 · 14.3.0 · MIT 及依赖许可', 'markdown')
            this.HairlineInset()
            this.LicenseRow('MathJax', '公式渲染 · 3.2.2 · Apache 2.0', 'mathjax')
            this.HairlineInset()
            this.LicenseRow('Font Awesome Free', '界面图标 · 6.7.2 · CC BY 4.0', 'icons')
          }
          .width('100%').padding({ bottom: this.sysBottomInset + 24 })
        }
        .layoutWeight(1).width('100%').align(Alignment.Top)
      }
    }
    .width('100%').height('100%').padding({ left: 22, right: 22 })
    .backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private PrivacySheet() {
    Column() {
      Text('权限与数据说明')
        .fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        .width('100%').padding({ top: 20, right: 44, bottom: 12 })
      Scroll() {
        Column() {
          this.PrivacyItem('网络访问与网络状态',
            '浏览和搜索会访问 Linux.DO，也可能加载站外图片或验证服务。应用会读取网络连接状态，用来判断能否加载页面。')
          this.HairlineInset()
          this.PrivacyItem('域名解析',
            '开启 DoH 后，所选服务会接收查询的域名。你可以在「网络与连接 → DoH 配置」中关闭它，改用系统 DNS。')
          this.HairlineInset()
          this.PrivacyItem('登录与社区数据',
            '登录由 Linux.DO 处理，设备会保存会话信息。帖子、私信和书签由社区服务管理。退出登录或清理本机缓存不会删除社区账号及其内容。')
          this.HairlineInset()
          this.PrivacyItem('智感握姿',
            '打开后，应用会读取系统提供的左右手握持状态，调整悬浮按钮的位置。关闭后停止监听，仍可正常阅读。')
          this.HairlineInset()
          this.PrivacyItem('消息通知',
            '启用系统推送需要通知授权，中继会处理推送标识和订阅信息。订阅凭据保存在本机安全存储中，退订失败时会保留凭据以便重试。')
          this.HairlineInset()
          this.PrivacyItem('换机与备份',
            '本机草稿和设置不随系统备份恢复。换机或卸载前，请另行保存重要草稿。正常覆盖升级不受此设置影响，社区内容仍由 Linux.DO 管理。')
          this.HairlineInset()
          this.PrivacyItem('本机诊断',
            '诊断摘要默认不记录，可在「诊断日志」中开启、导出或清空。网络快照会测试连接并显示登录状态，复制前请先检查内容。')
        }
        .width('100%').padding({ bottom: this.sysBottomInset + 24 })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Off)
    }
    .width('100%').height('100%').padding({ left: 22, right: 22 })
    .backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private AboutGroup() {
    this.GroupLabel(`关于${AppConstants.APP_NAME}`)
    Column() {
      this.SettingCell({ icon: $r('sys.symbol.info_circle'), label: '版本信息', value: this.appVersion,
        open: (): void => { this.aboutDialogController.open(); } })
      this.HairlineInset()
      this.SettingCell({ icon: $r('sys.symbol.doc_text'), label: '免责声明',
        open: (): void => { this.disclaimerDialogController.open(); } })
      this.HairlineInset()
      this.SettingCell({ icon: $r('sys.symbol.doc_text'), label: '开源许可',
        open: (): void => { this.openInfo(true); } })
    }
    .cardStyle()
  }

  @Builder
  private HairlineInset() {
    Divider()
      .strokeWidth(0.5)
      .color($r('app.color.border'))
      .margin({ left: CARD_PADDING, right: CARD_PADDING })
  }

  @Builder
  private GroupLabel(label: string) {
    Text(label)
      .fontSize(14)
      .fontWeight(FontWeight.Bold)
      .fontColor($r('app.color.text_primary'))
      .width('100%')
      .padding({ left: 6, right: 6, top: 18, bottom: 8 })
  }

  @Builder
  private ChevronIcon() {
    SymbolGlyph($r('sys.symbol.chevron_right'))
      .fontSize(18)
      .fontColor([$r('app.color.text_faint')])
  }

  // ==================== 外观 ====================

  private hostContext(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  // 磨砂强度:每帧只更新内存 + AppStorage 镜像(两处 FAB 即时跟手),松手/点按才落盘,
  // 避免拖动过程中每帧 store.flush() 卡顿。
  private setFabGlassRadius(value: number, done: boolean): void {
    FabGlassPrefs.setRadius(value);
    if (done) {
      FabGlassPrefs.flushRadius(this.getUIContext().getHostContext() as common.Context);
    }
  }

  // ==================== 辅助 ====================

  private readAppVersion(): void {
    try {
      const info: bundleManager.BundleInfo =
        bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.appVersion = this.formatAppVersion(info);
    } catch (err) {
      Log.i(`${LOG_TAG} read app version failed`);
    }
  }

  private formatAppVersion(info: bundleManager.BundleInfo): string {
    return `v${info.versionName} (Build ${info.versionCode})`;
  }
}

// 产品来源说明,不是隐私政策或用户协议,也不替代发布前的品牌与内容合规核对。
@CustomDialog
struct DisclaimerDialog {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  controller?: CustomDialogController;

  build() {
    Column() {
      Text('免责声明')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Center)
        .margin({ top: 22, bottom: 16 })

      Scroll() {
        Text('本应用是 Linux.DO 的非官方第三方客户端，与 Linux.DO 官方无隶属关系，也不代表社区立场。\n\n' +
          '应用展示的社区内容来自 Linux.DO，内容权利归相关权利人所有。请遵守社区规则及适用法律，' +
          '内容问题可通过社区提供的举报或反馈渠道处理。\n\n' +
          'Credit、Connect 及帖子中的外部链接由对应网站提供服务，相关登录和操作遵循该网站规则。')
          .fontSize(14)
          .lineHeight(22)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
      }
      .width('100%')
      .constraintSize({ maxHeight: 320 })
      .scrollBar(BarState.Off)
      .padding({ left: 24, right: 24 })
      .margin({ bottom: 20 })

      Divider()
        .strokeWidth(0.5)
        .color($r('app.color.border'))

      Button('知道了')
        .type(ButtonType.Normal)
        .backgroundColor(Color.Transparent)
        .fontColor(this.accent.color)
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .width('100%')
        .height(48)
        .onClick(() => {
          this.controller?.close();
        })
    }
    // 与本页 AboutDialog 同款:customStyle 下宽度自己给,并 clip 掉按钮按压高亮的直角溢出。
    .width('86%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(20)
    .clip(true)
  }
}

// 关于本应用：图标、应用名、简介和版本。
// 版本自读而非由父按值传入,规避 CustomDialogController 字段初始化按值捕获空版本号。
@CustomDialog
struct AboutDialog {
  controller?: CustomDialogController;
  @State private version: string = '';

  aboutToAppear(): void {
    try {
      const info: bundleManager.BundleInfo =
        bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.version = `v${info.versionName} (Build ${info.versionCode})`;
    } catch (err) {
      Log.i(`${LOG_TAG} about dialog read version failed`);
    }
  }

  build() {
    Column() {
      Row({ space: 10 }) {
        Image($r('app.media.app_logo'))
          .width(40)
          .height(40)
          .accessibilityLevel('no')
        Text(AppConstants.APP_NAME)
          .fontSize(22)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
      }
      .alignItems(VerticalAlign.Center)

      // 直接说明实际产品范围,不以通用客户端措辞掩盖社区来源。
      Text('Linux.DO 非官方第三方原生客户端')
        .fontSize(13)
        .lineHeight(19)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 8 })

      Text(this.version.length > 0 ? `版本 ${this.version}` : '版本 —')
        .fontSize(13)
        .fontColor($r('app.color.text_faint'))
        .margin({ top: 14 })

      Button('关闭')
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .backgroundColor($r('app.color.surface_muted'))
        .width('100%')
        .height(44)
        .borderRadius(22)
        .margin({ top: 24 })
        .onClick(() => {
          this.controller?.close();
        })
    }
    .width('82%')
    .padding({ left: 24, right: 24, top: 28, bottom: 20 })
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(20)
    .alignItems(HorizontalAlign.Center)
  }
}
