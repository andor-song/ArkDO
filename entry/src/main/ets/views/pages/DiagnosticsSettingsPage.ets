import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { DownloadService } from '../../services/content/DownloadService';
import { FileLogger } from '../../services/logging/FileLogger';
import { Log } from '../../services/logging/Log';
import { NetworkSnapshotService } from '../../services/diagnostics/NetworkSnapshotService';
import { SYS_TOP_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { showToast as promptToast } from '../../common/utils/Toast';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';

const LOG_TAG: string = '[ArkDO][Diag]';

// 记录开关只在当前进程生效；本机摘要另行导出或清除。
@Component
export struct DiagnosticsSettingsPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  onBack: () => void = () => {};
  @State private logSizeLabel: string = '';
  @State private recording: boolean = false;
  @State private isExportingLog: boolean = false;
  // 网络快照(一键诊断):采集 DoH/直连/登录态 + 最近关键日志,弹层展示并可复制。
  @State private snapshotText: string = '';
  @State private snapshotVisible: boolean = false;
  @State private snapshotCollecting: boolean = false;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.recording = FileLogger.isEnabled();
    this.refreshLogSize();
  }

  // 卡片分组容器:无描边,靠灰底衬托。
  @Styles
  cardStyle() {
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.ScrollableContent()
      this.TitleBarOverlay()
    }
    .bindSheet($$this.snapshotVisible, this.SnapshotSheet, {
      height: SheetSize.LARGE,
      dragBar: true,
      showClose: true
    })
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  // ==================== Builder ====================

  @Builder
  private ScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        this.LogGroup()

        Row()
          .width('100%')
          .height(40)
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
  private TitleBarOverlay() {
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
          mainTitle: '诊断日志'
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
  private LogGroup() {
    Column() {
      Row({ space: 14 }) {
        SymbolGlyph($r('sys.symbol.stethoscope'))
          .fontSize(20)
          .fontColor([this.accent.color])
        Column({ space: 4 }) {
          Text('记录诊断摘要')
            .fontSize(15).fontColor($r('app.color.text_primary'))
          Text(this.recording ? '正在本机记录，重启应用后自动关闭' : '仅在排查问题时开启，重启后自动关闭')
            .fontSize(12).fontColor($r('app.color.text_secondary'))
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.recording })
          .selectedColor(this.accent.fill)
          .accessibilityText('记录诊断摘要')
          .onChange((on: boolean) => {
            FileLogger.setEnabled(on);
            this.recording = FileLogger.isEnabled();
            if (on && !this.recording) this.showToast('暂时无法记录日志');
            this.refreshLogSize();
          })
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
      this.HairlineInset()

      Row() {
        SymbolGlyph($r('sys.symbol.envelope'))
          .fontSize(20)
          .fontColor([$r('app.color.text_secondary')])
        Text('导出日志')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
          .margin({ left: 14 })
        if (this.isExportingLog) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.accent.color)
            .margin({ right: 6 })
        } else if (this.logSizeLabel.length > 0) {
          Text(this.logSizeLabel)
            .fontSize(13)
            .fontColor($r('app.color.text_faint'))
            .margin({ right: 6 })
        }
        this.ChevronIcon()
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
      .onClick(() => {
        this.confirmExportLog();
      })

      this.HairlineInset()

      // 一键网络快照:网络类问题(刷不出来/掉登录/过不了盾)第一手证据。
      Row() {
        SymbolGlyph($r('sys.symbol.wifi'))
          .fontSize(20)
          .fontColor([$r('app.color.text_secondary')])
        Column() {
          Text('网络快照')
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .width('100%')
          Text('测试连接，查看登录状态和最近的诊断摘要')
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .margin({ top: 2 })
        }
        .layoutWeight(1)
        .margin({ left: 14 })
        .alignItems(HorizontalAlign.Start)
        if (this.snapshotCollecting) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.accent.color)
            .margin({ right: 6 })
        }
        this.ChevronIcon()
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
      .onClick(() => {
        this.collectNetworkSnapshot();
      })

      this.HairlineInset()

      Row() {
        SymbolGlyph($r('sys.symbol.trash'))
          .fontSize(20)
          .fontColor([$r('app.color.ld_danger')])
        Text('清空日志')
          .fontSize(15)
          .fontColor($r('app.color.ld_danger'))
          .layoutWeight(1)
          .margin({ left: 14 })
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
      .onClick(() => {
        this.confirmClearLog();
      })
    }
    .cardStyle()
    Text('摘要只保存时间、模块、事件类型和状态码，不含网址和消息正文。关闭记录后，已有日志仍保留在本机，可随时清空。')
      .fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary'))
      .width('100%').padding({ left: 6, right: 6, top: 12 })
  }

  // 「网络快照」弹层:现场太大,给整屏滚动 + 一键复制。
  @Builder
  private SnapshotSheet() {
    Column() {
      Row() {
        Text('网络快照')
          .fontSize(17)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
        Text('复制')
          .fontSize(15)
          .fontColor(this.accent.color)
          .padding({ left: 12, right: 4, top: 4, bottom: 4 })
          .onClick(() => {
            this.copySnapshot();
          })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 4, bottom: 8 })

      Scroll() {
        Text(this.snapshotText)
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .textAlign(TextAlign.Start)
          .copyOption(CopyOptions.LocalDevice)
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.TopStart)
      .padding({ left: 16, right: 16, bottom: 16 })
      .scrollBar(BarState.Auto)
    }
    .width('100%')
    .height('100%')
  }

  private async collectNetworkSnapshot(): Promise<void> {
    if (this.snapshotCollecting) {
      return;
    }
    this.snapshotCollecting = true;
    try {
      const context: common.Context = this.getUIContext().getHostContext() as common.Context;
      this.snapshotText = await NetworkSnapshotService.collect(context);
      this.snapshotVisible = true;
    } catch (error) {
      Log.i(`${LOG_TAG} network snapshot failed`);
      this.showToast('网络快照采集失败');
    } finally {
      this.snapshotCollecting = false;
    }
  }

  private copySnapshot(): void {
    try {
      const data: pasteboard.PasteData = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.snapshotText);
      pasteboard.getSystemPasteboard().setDataSync(data);
      this.showToast('网络快照已复制');
    } catch (error) {
      this.showToast('复制失败');
    }
  }

  @Builder
  private HairlineInset() {
    Divider()
      .strokeWidth(0.5)
      .color($r('app.color.border'))
      .margin({ left: CARD_PADDING, right: CARD_PADDING })
  }

  @Builder
  private ChevronIcon() {
    SymbolGlyph($r('sys.symbol.chevron_right'))
      .fontSize(18)
      .fontColor([$r('app.color.text_faint')])
  }

  // ==================== 诊断日志 ====================

  private refreshLogSize(): void {
    this.logSizeLabel = this.formatBytes(FileLogger.getTotalSizeBytes());
  }

  private formatBytes(bytes: number): string {
    if (bytes <= 0) {
      return '空';
    }
    if (bytes < 1024) {
      return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
      return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  private confirmExportLog(): void {
    if (this.isExportingLog) return;
    if (FileLogger.getTotalSizeBytes() === 0) {
      this.refreshLogSize();
      this.showToast('暂无日志，请先开启记录并复现问题');
      return;
    }
    this.getUIContext().showAlertDialog({
      title: '导出诊断摘要？',
      message: '文件包含记录时间、模块、事件类型和状态码。请在系统面板中选择可信的接收方。',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '继续导出', action: () => { this.exportLog(); } }
    });
  }

  private exportLog(): void {
    if (this.isExportingLog) {
      return;
    }
    this.isExportingLog = true;
    // 合并落盘 + 拉起系统分享面板(复用附件分享链路),用户可选邮件/IM 发出。
    const exportPath: string = FileLogger.exportToFile();
    this.isExportingLog = false;
    this.refreshLogSize();
    if (exportPath.length === 0) {
      this.showToast('日志导出失败,请稍后重试');
      return;
    }
    DownloadService.openWithSystem(this.getUIContext().getHostContext() as common.UIAbilityContext, exportPath);
  }

  private confirmClearLog(): void {
    this.getUIContext().showAlertDialog({
      title: '清空日志',
      message: '将删除本机诊断摘要、旧版日志和导出副本，无法恢复。',
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: '取消',
        action: () => {
        }
      },
      secondaryButton: {
        value: '清空',
        fontColor: $r('app.color.ld_danger'),
        action: () => {
          const cleared: boolean = FileLogger.clear();
          this.refreshLogSize();
          this.showToast(cleared ? '日志已清空' : '部分日志未清除，请重试');
        }
      }
    });
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }
}
