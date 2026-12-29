import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { DohManager } from '../../services/network/DohManager';
import { DohProfiles, DohResolveMode, DohServer } from '../../services/network/DohProfiles';
import { DohSpeedTester, DohTestResult } from '../../services/network/DohSpeedTester';
import { NativeConnectionProbe } from '../../services/diagnostics/NativeConnectionProbe';
import { PublicTopicReader } from '../../services/topic/PublicTopicReader';
import BuildProfile from 'BuildProfile';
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

const LOG_TAG: string = '[ArkDO][DohPage]';

// 地址中的路径、查询参数和用户信息可能含私密信息，默认名称和副标题只显示主机。
function dohHostLabel(url: string): string {
  const authority: string = url.replace(/^https:\/\//, '').split(/[\/?#]/)[0];
  return authority.substring(authority.lastIndexOf('@') + 1);
}

// 与设置页同款鸿蒙卡片分组:灰底 + 无描边圆角卡片。

// 测速状态机:每行独立驱动显示(用自身 @State 数组重建而非依赖深层字段变更)。
enum RowTestState {
  IDLE = 0,
  TESTING = 1,
  OK = 2,
  FAIL = 3
}

interface DohRow {
  server: DohServer;
  state: RowTestState;
  latencyMs: number;
  message: string;
}

// 添加自定义 DoH 弹窗:名称可留空(留空用域名兜底),URL 必须 https。
@CustomDialog
struct AddDohDialog {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  controller: CustomDialogController = new CustomDialogController({ builder: AddDohDialog({}) });
  onConfirm: (name: string, url: string) => void = () => {};
  onInvalid: (reason: string) => void = () => {};
  @State private name: string = '';
  @State private url: string = '';


  build() {
    // 原生鸿蒙 AlertDialog 风格:大圆角卡片、标题居中、内容区、底部两枚文字按钮由发丝线分隔。
    Column() {
      Text('添加 DoH')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .width('100%')
        .textAlign(TextAlign.Center)
        .margin({ top: 22, bottom: 18 })

      Column() {
        TextInput({ placeholder: '名称(可留空,默认取域名)', text: this.name })
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.surface_muted'))
          .borderRadius(12)
          .onChange((value: string) => {
            this.name = value;
          })
        TextInput({ placeholder: 'https://.../dns-query', text: this.url })
          .fontSize(15)
          .height(44)
          .backgroundColor($r('app.color.surface_muted'))
          .borderRadius(12)
          .margin({ top: 12 })
          .onChange((value: string) => {
            this.url = value;
          })
      }
      .width('100%')
      .padding({ left: 24, right: 24 })
      .margin({ bottom: 20 })

      Divider()
        .strokeWidth(0.5)
        .color($r('app.color.border'))

      Row() {
        Button('取消')
          .type(ButtonType.Normal)
          .layoutWeight(1)
          .height(52)
          .backgroundColor(Color.Transparent)
          .fontSize(17)
          .fontColor($r('app.color.text_secondary'))
          .onClick(() => {
            this.controller.close();
          })

        Divider()
          .vertical(true)
          .strokeWidth(0.5)
          .height(24)
          .color($r('app.color.border'))

        Button('添加')
          .type(ButtonType.Normal)
          .layoutWeight(1)
          .height(52)
          .backgroundColor(Color.Transparent)
          .fontSize(17)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.accent.color)
          .onClick(() => {
            const trimmedUrl: string = this.url.trim();
            if (!/^https:\/\/[^\s\/?#@]+([\/?#][^\s]*)?$/.test(trimmedUrl)) {
              this.onInvalid('请填写有效的 https DoH 地址');
              return;
            }
            const finalName: string = this.name.trim().length > 0 ? this.name.trim() : dohHostLabel(trimmedUrl);
            this.onConfirm(finalName, trimmedUrl);
            this.controller.close();
          })
      }
      .width('100%')
    }
    .width('86%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius($r('sys.float.ohos_id_corner_radius_dialog'))
    .clip(true)
  }

}

/**
 * DoH 配置页:总开关、服务器列表(单选生效 + 逐条/一键测速 + 删除)、解析模式。
 * 右上角「＋」添加自定义 DoH。生效变更经 onDohApplied 通知当前网络客户端重载。
 */
@Component
export struct DohSettingsPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  onBack: () => void = () => {};
  // 切换/开关/删除导致生效变更后回调。
  onDohApplied: () => void = () => {};

  @State private rows: DohRow[] = [];
  @State private dohEnabled: boolean = false;
  @State private activeId: string = '';
  @State private mode: DohResolveMode = DohResolveMode.AUTO;
  @State private siteScoped: boolean = false;
  @State private activeServerName: string = '';
  @State private forumChecking: boolean = false;
  @State private forumResult: string = '';
  @State private probing: boolean = false;
  @State private probeResult: string = '';
  private forumReader?: PublicTopicReader;
  private probe?: NativeConnectionProbe;
  private scroller: Scroller = new Scroller();

  private addDialog: CustomDialogController = new CustomDialogController({
    builder: AddDohDialog({
      onConfirm: (name: string, url: string): void => {
        this.handleAdd(name, url);
      },
      onInvalid: (reason: string): void => {
        this.showToast(reason);
      }
    }),
    customStyle: true,
    alignment: DialogAlignment.Center,
    autoCancel: true
  });

  aboutToAppear(): void {
    this.reload();
  }

  aboutToDisappear(): void {
    this.resetForumCheck();
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      this.DohScrollableContent()
      this.DohTitleBarOverlay()
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  // ==================== Builder ====================

  @Builder
  private DohScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        this.EnableCard()
        this.ForumCheck()
        if (BuildProfile.DEBUG) {
          this.NativeProbeCard()
        }
        this.ServerListCard()

        Button('一键测速全部')
          .width('100%')
          .height(44)
          .margin({ top: CARD_GAP })
          .backgroundColor($r('app.color.surface_card'))
          .fontColor(this.accent.color)
          .fontSize(15)
          .onClick(() => {
            this.testAll();
          })

        this.ModeCard()

        Text('DoH 设置用于访客阅读和登录网页。开启后，所选解析服务可接收查询的域名和网络地址。')
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14 })
        Text('「论坛优选」和「论坛备用」是第三方服务。手动测速会访问对应服务器，不会改变当前选择。')
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8 })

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
  private DohTitleBarOverlay() {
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
          mainTitle: 'DoH 配置'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.onBack();
          }
        },
        menu: {
          value: [{
            content: {
              icon: $r('sys.symbol.plus'),
              label: '添加 DoH',
              isEnabled: true,
              action: () => {
                this.addDialog.open();
              }
            }
          }]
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
  private EnableCard() {
    Column() {
      Row() {
        Column() {
          Text('启用 DoH')
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .width('100%')
          Text(!this.dohEnabled ? '使用系统 DNS，开启后才使用所选服务' :
            this.siteScoped ? '当前站点使用系统 DNS' : `正在使用：${this.activeServerName}`)
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .margin({ top: 2 })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        Toggle({ type: ToggleType.Switch, isOn: this.dohEnabled })
          .selectedColor(this.accent.fill)
          .accessibilityText('启用 DoH')
          .onChange((isOn: boolean) => {
            this.toggleEnabled(isOn);
          })
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
      if (this.dohEnabled && this.siteScoped) {
        Text(`已保留「${this.activeServerName}」配置，当前使用系统 DNS。`)
          .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 12 })
      }
    }
    .cardStyle()
  }

  @Builder
  private ForumCheck() {
    Column() {
      Button(this.forumChecking ? '正在检测…' : '检测论坛连接')
        .width('100%').height(44).fontSize(15)
        .fontColor(this.accent.color).backgroundColor($r('app.color.surface_card'))
        .enabled(!this.forumChecking)
        .onClick(() => { this.checkForum(); })
      Text(this.forumResult || '用当前设置匿名读取公开话题。下方测速只测域名解析，不代表论坛可访问。')
        .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8 })
    }
    .width('100%').margin({ top: CARD_GAP })
  }

  @Builder
  private NativeProbeCard() {
    Column() {
      Button(this.probing ? '正在诊断…' : '诊断原生网络（调试）')
        .width('100%').height(44).fontSize(15)
        .fontColor(this.accent.color).backgroundColor($r('app.color.surface_card'))
        .enabled(!this.probing)
        .onClick(() => { this.runNativeProbe(); })
      Text(this.probeResult || '用当前 DNS 设置匿名检查论坛、图片 CDN、Credit 和 Connect。')
        .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8 })
    }
    .width('100%').margin({ top: CARD_GAP })
  }

  @Builder
  private ServerListCard() {
    Column() {
      ForEach(this.rows, (row: DohRow, index: number) => {
        if (index > 0) {
          this.HairlineInset()
        }
        this.ServerRow(row)
        // key 必须包含会变的字段(测速状态/延迟/是否选中),否则 ForEach 认为条目未变而不重建,
        // 导致点击测速后 TESTING/转圈渲染不出来。
      }, (row: DohRow) => `${row.server.id}|${row.state}|${row.latencyMs}|${row.server.id === this.activeId ? 1 : 0}`)
    }
    .cardStyle()
  }

  @Builder
  private ServerRow(row: DohRow) {
    Row() {
      // 左侧:选中圆点 + 名称 + 地址,点击即选为当前生效。
      Row() {
        Circle({ width: 18, height: 18 })
          .fill(row.server.id === this.activeId ? this.accent.color : Color.Transparent)
          .stroke(row.server.id === this.activeId ? this.accent.color : $r('app.color.text_faint'))
          .strokeWidth(1.5)
        Column() {
          Text(row.server.name)
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .width('100%')
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(dohHostLabel(row.server.url))
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .margin({ top: 2 })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .margin({ left: 12 })
      }
      .layoutWeight(1)
      .onClick(() => {
        this.selectServer(row.server.id);
      })

      // 右侧:测速状态 / 触发测速。
      this.LatencyBadge(row)

      // 删除(仅自定义项)。
      if (!row.server.builtin) {
        Button({ type: ButtonType.Circle, stateEffect: true }) {
          SymbolGlyph($r('sys.symbol.trash'))
            .fontSize(18)
            .fontColor([$r('app.color.ld_danger')])
        }
        .width(32)
        .height(32)
        .backgroundColor(Color.Transparent)
        .margin({ left: 4 })
        .onClick(() => {
          this.confirmDelete(row.server);
        })
      }
    }
    .width('100%')
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
  }

  @Builder
  private LatencyBadge(row: DohRow) {
    if (row.state === RowTestState.TESTING) {
      LoadingProgress()
        .width(22)
        .height(22)
        .color(this.accent.color)
        .margin({ right: 4 })
    } else {
      // 实体药丸按钮:点击热区足够大,不再是裸文字的小热区。
      Button({ type: ButtonType.Normal }) {
        Text(this.badgeLabel(row))
          .fontSize(13)
          .fontColor(this.badgeColor(row))
      }
      .height(30)
      .padding({ left: 12, right: 12 })
      .backgroundColor($r('app.color.surface_muted'))
      .borderRadius(8)
      .onClick(() => {
        this.testOne(row.server.id);
      })
    }
  }

  private badgeLabel(row: DohRow): string {
    if (row.state === RowTestState.OK) {
      return `${row.latencyMs}ms`;
    }
    if (row.state === RowTestState.FAIL) {
      return row.message.length > 0 ? row.message : '重试';
    }
    return '测速';
  }

  private badgeColor(row: DohRow): ResourceColor {
    if (row.state === RowTestState.OK) {
      return this.latencyColor(row.latencyMs);
    }
    if (row.state === RowTestState.FAIL) {
      return $r('app.color.text_faint');
    }
    return this.accent.color;
  }

  @Builder
  private ModeCard() {
    this.GroupLabel('解析模式')
    Column() {
      Row() {
        Column() {
          Text('DNS 解析模式')
            .fontSize(15)
            .fontColor($r('app.color.text_primary'))
            .width('100%')
          Text(this.modeHint())
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .margin({ top: 2 })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        Text(this.modeLabel())
          .fontSize(13)
          .fontColor($r('app.color.text_faint'))
          .margin({ right: 6 })
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([$r('app.color.text_faint')])
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14, bottom: 14 })
      .bindMenu([
        {
          value: '自动(推荐)',
          action: (): void => {
            this.setMode(DohResolveMode.AUTO);
          }
        },
        {
          value: '仅 DoH',
          action: (): void => {
            this.setMode(DohResolveMode.SECURE_ONLY);
          }
        }
      ])
    }
    .cardStyle()
    .margin({ top: 0 })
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
      .fontSize(13)
      .fontColor($r('app.color.text_faint'))
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 18, bottom: 8 })
  }

  @Styles
  cardStyle() {
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
  }

  // ==================== 数据与交互 ====================

  // 宿主 Context 收口。getContext(this) 已废弃,统一从 UIContext 取,免得每个调用点各写一遍 cast。
  private hostContext(): common.Context {
    return this.getUIContext().getHostContext() as common.Context;
  }

  private reload(): void {
    const context: common.Context = this.hostContext();
    const servers: DohServer[] = DohManager.getServers(context);
    // 保留已有测速结果:按 id 归并旧行状态,新增项为 IDLE。
    const previous: Map<string, DohRow> = new Map<string, DohRow>();
    for (const row of this.rows) {
      previous.set(row.server.id, row);
    }
    const nextRows: DohRow[] = servers.map((server: DohServer) => {
      const old: DohRow | undefined = previous.get(server.id);
      return {
        server: server,
        state: old !== undefined ? old.state : RowTestState.IDLE,
        latencyMs: old !== undefined ? old.latencyMs : -1,
        message: old !== undefined ? old.message : ''
      } as DohRow;
    });
    this.rows = nextRows;
    this.dohEnabled = DohManager.isEnabled(context);
    this.activeId = DohManager.getActiveId(context);
    this.mode = DohManager.getMode(context);
    this.refreshSiteScope();
  }

  private refreshSiteScope(): void {
    const context: common.Context = this.hostContext();
    this.siteScoped = !DohManager.isActiveServerAvailableForCurrentSite(context);
    this.activeServerName = DohManager.getActiveServer(context).name;
  }

  private toggleEnabled(isOn: boolean): void {
    this.resetForumCheck();
    this.dohEnabled = isOn;
    DohManager.setEnabled(this.hostContext(), isOn);
    this.refreshSiteScope();
    this.onDohApplied();
    this.showToast(isOn ? (this.siteScoped ? '设置已保留，当前站点使用系统 DNS' : 'DoH 已启用') : 'DoH 已关闭');
  }

  private selectServer(id: string): void {
    if (this.activeId === id) {
      return;
    }
    this.resetForumCheck();
    this.activeId = id;
    // 换新数组引用,促使 ForEach 按新 key(含选中位)重新比对,选中圆点才会更新。
    this.rows = this.rows.slice();
    DohManager.setActive(this.hostContext(), id);
    this.refreshSiteScope();
    // DoH 未启用时仅记录选择(下次开启才生效),不重载宿主也不提示重载,避免误导。
    if (this.dohEnabled) {
      this.onDohApplied();
      this.showToast(this.siteScoped ? '设置已保留，当前站点使用系统 DNS' : '已切换 DoH,正在重载');
    } else {
      this.showToast('已保存选择，开启 DoH 后生效');
    }
  }

  private setMode(mode: DohResolveMode): void {
    if (this.mode === mode) return;
    this.resetForumCheck();
    this.mode = mode;
    DohManager.setMode(this.hostContext(), mode);
    // 同上:关闭态改模式不生效,不触发重载。
    if (this.dohEnabled) {
      this.onDohApplied();
    }
  }

  private handleAdd(name: string, url: string): void {
    const created: DohServer | undefined = DohManager.addServer(this.hostContext(), name, url);
    if (created === undefined) {
      this.showToast('添加失败');
      return;
    }
    this.reload();
    this.showToast('已添加');
  }

  private confirmDelete(server: DohServer): void {
    this.getUIContext().showAlertDialog({
      title: '删除 DoH',
      message: `确定删除「${server.name}」吗?`,
      autoCancel: true,
      alignment: DialogAlignment.Center,
      primaryButton: {
        value: '取消',
        action: () => {
        }
      },
      secondaryButton: {
        value: '删除',
        fontColor: $r('app.color.ld_danger'),
        action: () => {
          const wasActive: boolean = this.activeId === server.id;
          if (wasActive) this.resetForumCheck();
          DohManager.removeServer(this.hostContext(), server.id);
          this.reload();
          if (wasActive && this.dohEnabled) {
            // 删的是当前项,已回退内置默认并重新下发,需重载宿主(仅启用态)。
            this.onDohApplied();
          }
          this.showToast('已删除');
        }
      }
    });
  }

  private resetForumCheck(): void {
    const reader = this.forumReader;
    this.forumReader = undefined;
    this.forumChecking = false;
    this.forumResult = '';
    reader?.cancel();
    const probe = this.probe;
    this.probe = undefined;
    this.probing = false;
    this.probeResult = '';
    probe?.cancel();
  }

  private async runNativeProbe(): Promise<void> {
    if (this.probing) return;
    const probe = new NativeConnectionProbe();
    this.probe = probe;
    this.probing = true;
    this.probeResult = '';
    let report: string = '无法完成原生网络诊断。';
    try {
      report = await probe.run(DohProfiles.publicReadDns(this.hostContext()));
    } catch (_) {
      // 诊断只展示预定义信息。
    } finally {
      probe.cancel();
      if (this.probe === probe) {
        this.probe = undefined;
        this.probing = false;
        this.probeResult = report;
      }
    }
  }

  private async checkForum(): Promise<void> {
    if (this.forumChecking) return;
    const context = this.hostContext();
    const reader = new PublicTopicReader(() => DohProfiles.publicReadDns(context));
    this.forumReader = reader;
    this.forumChecking = true;
    this.forumResult = '';
    let message: string = '未能读取公开话题，请稍后再试。';
    try {
      const result = await reader.latest(0);
      message = result.success ? 'Linux.DO 公开话题可访问。' : (result.error?.userReason ?? message);
    } catch (_) {
      // 不展示底层错误中的地址或响应内容。
    } finally {
      if (this.forumReader === reader) {
        this.forumReader = undefined;
        this.forumChecking = false;
        this.forumResult = message;
      }
    }
  }

  private testOne(id: string): void {
    let target: DohRow | undefined = undefined;
    for (const row of this.rows) {
      if (row.server.id === id) {
        target = row;
        break;
      }
    }
    if (target === undefined || target.state === RowTestState.TESTING) {
      return;
    }
    Log.i(`${LOG_TAG} test start`);
    this.updateRow(id, RowTestState.TESTING, -1, '');
    const url: string = target.server.url;
    DohSpeedTester.test(url).then((result: DohTestResult) => {
      if (result.ok) {
        this.updateRow(id, RowTestState.OK, result.latencyMs, result.message);
      } else {
        this.updateRow(id, RowTestState.FAIL, -1, result.message);
      }
    }).catch((err: Object) => {
      Log.i(`${LOG_TAG} test error`);
      this.updateRow(id, RowTestState.FAIL, -1, '失败');
    });
  }

  private testAll(): void {
    for (const row of this.rows) {
      this.testOne(row.server.id);
    }
  }

  // 重建整个数组以驱动 ForEach 重渲染(深层字段就地改在 ArkUI 下不可靠)。
  private updateRow(id: string, state: RowTestState, latencyMs: number, message: string): void {
    this.rows = this.rows.map((row: DohRow) => {
      if (row.server.id !== id) {
        return row;
      }
      return {
        server: row.server,
        state: state,
        latencyMs: latencyMs,
        message: message
      } as DohRow;
    });
  }

  // ==================== 辅助 ====================

  private latencyColor(ms: number): ResourceColor {
    if (ms < 150) {
      return '#22a06b';
    }
    if (ms < 400) {
      return '#d99400';
    }
    return '#d1622b';
  }

  private modeLabel(): string {
    return this.mode === DohResolveMode.SECURE_ONLY ? '仅 DoH' : '自动';
  }

  private modeHint(): string {
    if (!this.dohEnabled) return '启用 DoH 后应用此模式';
    if (this.siteScoped) return '此模式用于 Linux.DO，当前站点使用系统 DNS';
    return this.mode === DohResolveMode.SECURE_ONLY
      ? '访客阅读和登录网页使用所选 DoH。解析失败时会提示检查配置。'
      : '优先使用 DoH，失败时可能使用系统 DNS';
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }
}
