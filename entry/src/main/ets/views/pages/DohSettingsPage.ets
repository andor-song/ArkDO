import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { Log } from '../../services/logging/Log';
import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { DohManager } from '../../services/network/DohManager';
import { DOH_AUTO_LOOKUP_MS, DohResolver } from '../../services/network/DohResolver';
import { DOH_BUILTIN_URL, DohProfiles, DohResolveMode, DohSelection, DohServer, PREF_KEY_ACTIVE_ID, PREF_KEY_MODE } from '../../services/network/DohProfiles';
import { validDohEndpoint } from '../../services/network/PublicDnsPolicy';
import { DohTestControl, DohSpeedTester, DohTestResult } from '../../services/network/DohSpeedTester';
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
  if (!validDohEndpoint(url)) return '地址无效';
  const authority: string = url.replace(/^https:\/\//, '').split(/[\/?#]/)[0];
  return authority.substring(authority.lastIndexOf('@') + 1);
}

// 与设置页同款鸿蒙卡片分组:灰底 + 无描边圆角卡片。

// 测速状态机:每行独立驱动显示(用自身 @State 数组重建而非依赖深层字段变更)。
enum RowTestState {
  IDLE = 0,
  TESTING = 1,
  OK = 2,
  FAIL = 3,
  LIMITED = 4,
  CHALLENGE = 5,
  SERVER_ERROR = 6
}

interface DohSpeedJob extends DohTestControl {
  id: string;
  url: string;
  running: boolean;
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
  onConfirm: (name: string, url: string) => boolean = () => false;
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
            if (!validDohEndpoint(trimmedUrl)) {
              this.onInvalid('请检查 HTTPS DoH 地址：参数前需有路径，不能含 #、反斜杠或 dns 参数');
              return;
            }
            const finalName: string = this.name.trim().length > 0 ? this.name.trim() : dohHostLabel(trimmedUrl);
            if (this.onConfirm(finalName, trimmedUrl)) this.controller.close();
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
  @State private unavailable: boolean = false;
  @State private webApplyPending: boolean = false;
  @State private activeId: string = '';
  @State private mode: DohResolveMode | undefined = undefined;
  @State private siteScoped: boolean = false;
  @State private activeServerName: string = '';
  @State private testOnlyService: boolean = false;
  @State private forumChecking: boolean = false;
  @State private forumResult: string = '';
  @State private probing: boolean = false;
  @State private probeResult: string = '';
  private readonly speedJobs = new Map<string, DohSpeedJob>();
  private unsubscribeInvalidation?: () => void;
  private forumReader?: PublicTopicReader;
  private probe?: NativeConnectionProbe;
  private scroller: Scroller = new Scroller();

  private addDialog: CustomDialogController = new CustomDialogController({
    builder: AddDohDialog({
      onConfirm: (name: string, url: string): boolean => {
        return this.handleAdd(name, url);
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
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = DohResolver.subscribeInvalidation((settingsOnly: boolean): void => {
      this.cancelSpeedJobs(settingsOnly);
      this.resetForumCheck();
    });
    this.reload();
  }

  aboutToDisappear(): void {
    this.unsubscribeInvalidation?.();
    this.unsubscribeInvalidation = undefined;
    this.cancelSpeedJobs(false);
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
        // 模式菜单锚定在这一行。诊断和测速回填后会增高，放在菜单之后避免点击位置漂移。
        this.ModeCard()
        this.ForumCheck()
        if (BuildProfile.DEBUG) {
          this.NativeProbeCard()
        }
        this.SpeedControls()
        this.ServerListCard()

        Text('DoH 用于 Linux.DO 原生论坛请求和你主动打开的应用内网页。开启后，所选解析服务可接收查询的域名和你的网络地址。')
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 14 })
        Text('「论坛线路 A」和「论坛线路 B」是第三方服务，可能无法解析外部域名。预设名称不代表可用性。手动测速会先解析 Linux.DO，再连接该解析结果，不会改变当前选择。')
          .fontSize(12)
          .fontColor($r('app.color.text_faint'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8 })
        Text('原生论坛请求与测速均为直连，忽略系统 HTTP 代理；VPN / TUN 仍可能接管网络流量。HTTP 403 或 Cloudflare 验证只说明 HTTPS 已连通，不代表公开话题可读。')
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
          Text(this.unavailable ? 'DoH 配置不可用，请检查设置或重新选择服务' :
            !this.dohEnabled ? '使用系统 DNS，开启后才使用所选服务' :
            this.siteScoped ? '当前站点使用系统 DNS' : `正在使用：${this.activeServerName}`)
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')
            .margin({ top: 2 })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.unavailable && !this.dohEnabled) {
          // 开关值本身不明时不展示一个虚假的关闭状态，仍允许用户明确关闭。
          Button('关闭 DoH')
            .onClick(() => { this.toggleEnabled(false); })
        } else {
          Toggle({ type: ToggleType.Switch, isOn: this.dohEnabled })
            .selectedColor(this.accent.fill)
            .accessibilityText('启用 DoH')
            .onChange((isOn: boolean) => {
              this.toggleEnabled(isOn);
            })
        }
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
      if (this.testOnlyService) {
        Text(this.dohEnabled ? '服务提供方注明此线路仅供测试。' : `已选「${this.activeServerName}」，服务提供方注明此线路仅供测试。`)
          .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 12 })
      }
      if (this.dohEnabled && this.siteScoped) {
        Text(`已保留「${this.activeServerName}」配置，当前使用系统 DNS。`)
          .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 12 })
      }
      if (this.webApplyPending && !this.unavailable) {
        Button('重试应用到网页')
          .margin({ bottom: 12 })
          .onClick(() => { this.retryWebApply(); })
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
      Text(this.forumResult || '用当前设置匿名读取公开话题。下方测速检查解析与 HTTPS 连通性；话题是否可读以此处检测为准。')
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
      Text(this.probeResult || '用当前 DNS 设置检查四个社区域名及论坛授权入口。诊断不发送登录凭据。')
        .fontSize(12).fontColor($r('app.color.text_secondary')).width('100%')
        .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 8 })
    }
    .width('100%').margin({ top: CARD_GAP })
  }

  @Builder
  private SpeedControls() {
    if (this.remainingTests() > 0) {
      Row() {
        Text(`测速中 · 剩余 ${this.remainingTests()} 项`)
          .layoutWeight(1)
          .fontSize(14)
          .fontColor($r('app.color.text_secondary'))
          .margin({ left: CARD_PADDING })
        Button('停止测速')
          .height(44)
          .fontSize(15)
          .fontColor(this.accent.color)
          .backgroundColor(Color.Transparent)
          .onClick(() => { this.cancelSpeedJobs(true); })
      }
      .cardStyle()
    } else {
      Button('一键测速全部')
        .width('100%')
        .height(44)
        .margin({ top: CARD_GAP })
        .backgroundColor($r('app.color.surface_card'))
        .fontColor(this.accent.color)
        .fontSize(15)
        .onClick(() => { this.testAll(); })
    }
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
      }, (row: DohRow, index: number) => `${index}|${row.server.id}|${row.state}|${row.latencyMs}|${row.message}|${this.isSelected(row.server) ? 1 : 0}`)
    }
    .cardStyle()
  }

  @Builder
  private ServerRow(row: DohRow) {
    Column() {
      Row() {
        // 左侧:选中圆点 + 名称 + 地址,点击即选为当前生效。
        Row() {
          Circle({ width: 18, height: 18 })
            .fill(this.isSelected(row.server) ? this.accent.color : Color.Transparent)
            .stroke(this.isSelected(row.server) ? this.accent.color : $r('app.color.text_faint'))
            .strokeWidth(1.5)
          Column() {
            Text(DohManager.displayName(row.server))
              .fontSize(15)
              .fontColor($r('app.color.text_primary'))
              .width('100%')
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(!row.server.builtin && DohManager.displayName(row.server).toLowerCase() ===
              dohHostLabel(row.server.url).toLowerCase() ? '自定义 DoH' : dohHostLabel(row.server.url))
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
          .accessibilityText(`删除 ${DohManager.displayName(row.server)}`)
          .onClick(() => {
            this.confirmDelete(row.server);
          })
        }
      }
      .width('100%')
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
      if (row.message.length > 0) {
        Text(row.message)
          .fontSize(12)
          .fontColor($r('app.color.text_secondary'))
          .width('100%')
          .padding({ left: CARD_PADDING, right: CARD_PADDING, bottom: 12 })
      }
    }
    .width('100%')
  }

  @Builder
  private LatencyBadge(row: DohRow) {
    if (row.state === RowTestState.TESTING) {
      LoadingProgress()
        .width(22)
        .height(22)
        .color(this.accent.color)
        .margin({ right: 4 })
        .accessibilityText(`正在测速 ${DohManager.displayName(row.server)}`)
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
      .accessibilityText(row.state === RowTestState.IDLE ? `测速 ${DohManager.displayName(row.server)}` :
        `重新测速 ${DohManager.displayName(row.server)}，${this.badgeLabel(row)}`)
      .onClick(() => {
        this.testOne(row.server.id);
      })
    }
  }

  private badgeLabel(row: DohRow): string {
    if (row.state === RowTestState.CHALLENGE) return '需验证';
    if (row.state === RowTestState.LIMITED) return '访问受限';
    if (row.state === RowTestState.SERVER_ERROR) return '服务异常';
    if (row.state === RowTestState.OK) {
      return `可达 ${row.latencyMs}ms`;
    }
    if (row.state === RowTestState.FAIL) {
      return '重试';
    }
    return '测速';
  }

  private badgeColor(row: DohRow): ResourceColor {
    if (row.state === RowTestState.LIMITED || row.state === RowTestState.CHALLENGE ||
      row.state === RowTestState.SERVER_ERROR) return '#d99400';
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

  private reload(notify: boolean = false): void {
    const context: common.Context = this.hostContext();
    const servers: DohServer[] = DohManager.getServers(context);
    // ID 和地址均一致时才能沿用测速结果。删除的服务不能继续占用队列或回写。
    for (const job of this.speedJobs.values()) {
      if (!servers.some((server: DohServer): boolean => server.id === job.id && server.url === job.url)) {
        this.speedJobs.delete(job.id);
        job.cancel?.();
      }
    }
    const previous: Map<string, DohRow> = new Map<string, DohRow>();
    for (const row of this.rows) {
      previous.set(row.server.id, row);
    }
    const nextRows: DohRow[] = servers.map((server: DohServer) => {
      const prior = previous.get(server.id);
      const old: DohRow | undefined = prior?.server.url === server.url ? prior : undefined;
      return {
        server: server,
        state: old !== undefined ? old.state : RowTestState.IDLE,
        latencyMs: old !== undefined ? old.latencyMs : -1,
        message: old !== undefined ? old.message : ''
      } as DohRow;
    });
    this.rows = nextRows;
    this.pumpSpeedTests();
    this.refreshSiteScope(notify);
  }

  private refreshSiteScope(notify: boolean = false): void {
    const context: common.Context = this.hostContext();
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    const active = selected?.server;
    const unavailable = selected === undefined;
    const enabled = unavailable ? DohManager.isEnabled(context) : active !== undefined;
    // 失效与恢复也会改变原生请求策略。关闭时只记住预选项，不重建原生会话。
    const changed = unavailable !== this.unavailable || enabled !== this.dohEnabled ||
      (active !== undefined && (active.id !== this.activeId || selected?.mode !== this.mode));
    this.unavailable = unavailable;
    this.dohEnabled = enabled;
    this.webApplyPending = DohManager.hasPendingWebApply();
    const chosen = unavailable ? undefined : (active ?? DohManager.getActiveServer(context));
    this.activeId = chosen?.id ?? '';
    this.testOnlyService = chosen?.url === DOH_BUILTIN_URL;
    this.mode = selected && active ? selected.mode : DohManager.getMode(context);
    this.siteScoped = active !== undefined && !DohManager.serverMatchesCurrentSite(active);
    this.activeServerName = chosen ? DohManager.displayName(chosen) : '';
    if (notify && changed) this.onDohApplied();
  }

  // 仅重试已保存但未下发的设置；其他页面可能已成功恢复配置并取得新的临时模式所有权。
  private retryWebApply(): void {
    if (!DohManager.hasPendingWebApply()) {
      this.reload(true);
      return;
    }
    const applied = DohManager.applyActive(this.hostContext());
    this.reload(true);
    this.showToast(applied ? '已应用到网页' : '未能应用到网页，请检查 DoH 配置后重试');
  }

  private toggleEnabled(isOn: boolean): void {
    this.resetForumCheck();
    const applied = DohManager.setEnabled(this.hostContext(), isOn);
    this.reload(true);
    if (!applied || this.unavailable || this.dohEnabled !== isOn) {
      this.showToast(this.webApplyPending && !this.unavailable && this.dohEnabled === isOn ?
        'DoH 设置已保存，未能应用到网页，请重试' : '未能完整应用 DoH 设置，请检查配置后重试');
      return;
    }
    this.showToast(isOn ? (this.siteScoped ? '设置已保留，当前站点使用系统 DNS' : 'DoH 已启用') : 'DoH 已关闭');
  }

  private isSelected(server: DohServer): boolean {
    return this.activeId.length > 0 && this.activeId === server.id;
  }

  private selectServer(id: string): void {
    if (id.length > 0 && this.activeId === id && !DohManager.hasUnconfirmedEdits(PREF_KEY_ACTIVE_ID)) {
      this.retryWebApply();
      return;
    }
    this.resetForumCheck();
    const applied = DohManager.setActive(this.hostContext(), id);
    // 读取恢复后重建真实行，不能在新状态下沿用读取失败时的展示预设。
    this.reload(true);
    if (!applied || this.unavailable || this.activeId !== id) {
      this.showToast(this.webApplyPending && !this.unavailable && this.activeId === id ?
        '所选服务已保存，未能应用到网页，请重试' : '无法应用该服务，请检查 DoH 配置或重新选择');
      return;
    }
    if (this.dohEnabled) {
      this.showToast(this.siteScoped ? '设置已保留，当前站点使用系统 DNS' : '已切换 DoH');
    } else {
      this.showToast('已保存选择，开启 DoH 后生效');
    }
  }

  private setMode(mode: DohResolveMode): void {
    if (this.mode === mode || this.unavailable) {
      // 即使服务尚未确认或上次读取失败，也要先核对生效模式，不能把缺省严格模式写成一次新选择。
      const context = this.hostContext();
      const pendingMode = DohManager.hasUnconfirmedEdits(PREF_KEY_MODE);
      // 补交时直接核对各键，避免 readSelection 吞掉一次性读取异常后又重读并提交。
      const selected = this.unavailable && pendingMode ? undefined : DohProfiles.readSelection(context);
      if (!selected && (!this.unavailable || !DohManager.canChangeUnavailableMode(context, mode))) {
        this.reload(true);
        this.showToast('无法确认解析模式，请检查 DoH 配置后重试');
        return;
      }
      if (selected && (selected.server ? selected.mode : DohManager.getMode(context)) === mode) {
        if (!pendingMode) {
          this.retryWebApply();
          return;
        }
        if (selected.server && mode === DohResolveMode.SECURE_ONLY) {
          const present = DohManager.confirmModePresence(context);
          if (present === undefined) {
            this.reload(true);
            this.showToast('无法确认解析模式，请检查 DoH 配置后重试');
            return;
          }
          if (!present) {
            this.retryWebApply();
            return;
          }
        }
      }
    }
    this.resetForumCheck();
    const applied = DohManager.setMode(this.hostContext(), mode);
    this.reload(true);
    if (!applied || this.unavailable || this.mode !== mode) {
      this.showToast(this.webApplyPending && !this.unavailable && this.mode === mode ?
        '解析模式已保存，未能应用到网页，请重试' : '无法应用解析模式，请检查 DoH 配置后重试');
    }
  }

  private handleAdd(name: string, url: string): boolean {
    const candidate: DohServer = { id: '', name: name, url: url, builtin: false };
    const label = DohManager.displayName(candidate).toLowerCase();
    const host = dohHostLabel(url).toLowerCase();
    if (this.rows.some((row: DohRow): boolean => DohManager.displayName(row.server).toLowerCase() === label &&
      dohHostLabel(row.server.url).toLowerCase() === host)) {
      this.showToast('该域名已有同名线路，请换一个名称');
      return false;
    }
    const created: DohServer | undefined = DohManager.addServer(this.hostContext(), name, url);
    if (created === undefined) {
      this.showToast('添加失败，请检查 DoH 配置后重试');
      return false;
    }
    this.reload();
    this.showToast('已添加');
    return true;
  }

  private confirmDelete(server: DohServer): void {
    this.getUIContext().showAlertDialog({
      title: '删除 DoH',
      message: `确定删除「${DohManager.displayName(server)}」吗？` +
        (this.isSelected(server) ? '删除后将从已保存的内置项中依次预选「论坛线路 A」或「论坛线路 B」。若均无有效配置，请重新选择。' : ''),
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
          if (this.unavailable || this.isSelected(server)) this.resetForumCheck();
          const removed = DohManager.removeServer(this.hostContext(), server.id);
          this.reload(true);
          this.showToast(removed ? '已删除' : this.webApplyPending ?
            '未能完整应用删除和网页设置，请检查后重试' : '未能完成删除，请检查 DoH 配置后重试');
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
    const matches = this.rows.filter((row: DohRow) => row.server.id === id);
    if (matches.length !== 1 || matches[0].state === RowTestState.TESTING) return;
    const target = matches[0];
    if (!validDohEndpoint(target.server.url)) {
      this.updateRow(id, RowTestState.FAIL, -1, '地址无效');
      return;
    }
    const job: DohSpeedJob = { id, url: target.server.url, running: false };
    this.speedJobs.set(id, job);
    this.updateRow(id, RowTestState.TESTING, -1, '');
    this.pumpSpeedTests();
  }

  // 每个端点会并发解析两个地址族；限制同时测速的端点数，避免批量测速挤占业务请求。
  private pumpSpeedTests(): void {
    let slots = 2;
    for (const job of this.speedJobs.values()) if (job.running) slots--;
    for (const job of this.speedJobs.values()) {
      if (slots <= 0) break;
      if (job.running) continue;
      slots--;
      job.running = true;
      this.runSpeedTest(job);
    }
  }

  private async runSpeedTest(job: DohSpeedJob): Promise<void> {
    try {
      const result = await DohSpeedTester.test(job.url, job);
      if (this.speedJobs.get(job.id) !== job) return;
      let state = RowTestState.OK;
      if (!result.ok) state = RowTestState.FAIL;
      else if (result.challenge) state = RowTestState.CHALLENGE;
      else if ((result.status ?? 0) >= 500) state = RowTestState.SERVER_ERROR;
      else if ((result.status ?? 0) >= 400) state = RowTestState.LIMITED;
      this.updateRow(job.id, state, result.latencyMs, this.testMessage(result));
    } catch (_) {
      if (this.speedJobs.get(job.id) === job) this.updateRow(job.id, RowTestState.FAIL, -1, '测速失败');
    } finally {
      if (this.speedJobs.get(job.id) === job) {
        this.speedJobs.delete(job.id);
        this.pumpSpeedTests();
      }
    }
  }

  private testAll(): void {
    for (const row of this.rows) {
      this.testOne(row.server.id);
    }
  }

  private remainingTests(): number {
    return this.rows.filter((row: DohRow) => row.state === RowTestState.TESTING).length;
  }

  private cancelSpeedJobs(keepCompleted: boolean): void {
    for (const job of this.speedJobs.values()) job.cancel?.();
    this.speedJobs.clear();
    this.rows = this.rows.map((row: DohRow): DohRow => {
      return keepCompleted && row.state !== RowTestState.TESTING ? row :
        { server: row.server, state: RowTestState.IDLE, latencyMs: -1, message: '' };
    });
  }

  private testMessage(result: DohTestResult): string {
    const parts: string[] = [];
    if (result.dnsMs !== undefined) parts.push(`DNS ${Math.round(result.dnsMs)}ms`);
    if (result.connectMs !== undefined) parts.push(`连接 ${Math.round(result.connectMs)}ms`);
    if (result.totalMs !== undefined) parts.push(`总计 ${Math.round(result.totalMs)}ms`);
    return parts.length > 0 ? `${parts.join(' · ')}\n${result.message}` : result.message;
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
    if (this.unavailable || this.mode === undefined) return '选择模式';
    return this.mode === DohResolveMode.SECURE_ONLY ? '仅 DoH' : '自动';
  }

  private modeHint(): string {
    if (this.unavailable) return '请检查 DoH 服务和解析模式，配置不可用时无法连接论坛';
    if (this.mode === undefined) return '请选择启用 DoH 后使用的解析模式';
    if (!this.dohEnabled) return '启用 DoH 后应用此模式';
    if (this.siteScoped) return '此模式用于 Linux.DO，当前站点使用系统 DNS';
    return this.mode === DohResolveMode.SECURE_ONLY
      ? '原生论坛请求仅使用所选 DoH，不回退系统 DNS。解析失败时请检查 DoH 设置。'
      : `原生请求优先使用 DoH。解析失败或约 ${DOH_AUTO_LOOKUP_MS / 1000} 秒内未获得地址时，可能使用系统 DNS。`;
  }

  private showToast(message: string): void {
    promptToast(this.getUIContext(), message);
  }
}
