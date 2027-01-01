import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { common } from '@kit.AbilityKit';
import { DohProfiles } from '../../services/network/DohProfiles';
import { NativeCreditAccess } from '../../services/credit/NativeCreditAccess';
import { LoginGate } from '../../services/session/LoginGate';
import { NativeCreditSessionResult } from '../../services/session/NativeCreditSession';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { IMAGE_VIEWER_VISIBLE_KEY, SEARCH_OVERLAY_VISIBLE_KEY } from '../../common/constants/StorageKeys';
import { RedEnvelopeClaim, RedEnvelopeDetail } from '../../models/RedEnvelope';
import { CreditReadLifecycle } from '../../services/credit/CreditReadLifecycle';
import { RedEnvelopeController, RedEnvelopePhase } from '../../services/credit/RedEnvelopeController';
import { RedEnvelopeLink } from '../../services/credit/RedEnvelopeLink';
import { RedEnvelopeService } from '../../services/credit/RedEnvelopeService';
import { LdcCreditSession } from '../../services/credit/LdcCreditSession';
import { LdcCreditEventBus } from '../../services/credit/LdcCreditEventBus';
import { CreditLoginView } from '../components/CreditLoginView';

@Component
export struct RedEnvelopePage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  envelopeId: string = '';
  // 由搜索独立 Navigation 创建时，只有搜索浮层可见才读取；不依赖导航子树中的动态 Prop。
  searchHost: boolean = false;
  onConsumeOverlayBack: () => boolean = () => false;
  onBack: () => void = () => {};
  onOpenWeb: (url: string) => void = () => {};
  onOpenDoh: () => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private topInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottomInset: number = 0;
  @StorageProp(SEARCH_OVERLAY_VISIBLE_KEY) @Watch('onOverlayChanged') private searchOverlayVisible: boolean = false;
  @StorageProp(IMAGE_VIEWER_VISIBLE_KEY) @Watch('onOverlayChanged') private imageViewerVisible: boolean = false;
  @State private phase: RedEnvelopePhase = RedEnvelopePhase.LOADING;
  @State private detail?: RedEnvelopeDetail = undefined;
  @State private amount: string = '';
  @State private status: string = 'unknown';
  @State private message: string = '';
  @State private loading: boolean = false;
  @State private claiming: boolean = false;
  @State private needsVerification: boolean = false;
  @State private dnsError: boolean = false;
  @State private recordsStale: boolean = false;
  @State private interactive: boolean = false;
  @State private checking: boolean = false;
  @State private hasForumAccount: boolean = false;
  @State private readGeneration: number = 0;
  @State private claimSequence: number = 0;
  @State private accessError: string = '';
  @State private visibleClaims: number = 20;
  private access?: NativeCreditAccess;
  private lifecycle: CreditReadLifecycle = new CreditReadLifecycle();
  private flow?: RedEnvelopeController;
  private active: boolean = false;
  private statusTimer: number = -1;

  aboutToAppear(): void {
    this.active = true;
    const context = this.getUIContext().getHostContext() as common.Context;
    this.access = new NativeCreditAccess(() => DohProfiles.publicReadDns(context),
      () => this.lifecycle.canRead(), () => this.resetAccountState());
    const generation: number = this.readGeneration;
    const granted: boolean = this.access.hasAccount();
    if (generation === this.readGeneration) this.hasForumAccount = granted;
    this.flow = new RedEnvelopeController(this.envelopeId, new RedEnvelopeService(this.access));
    this.onOverlayChanged();
    this.lifecycle.start(() => this.onResume(), () => this.onPause());
  }

  aboutToDisappear(): void {
    this.active = false;
    this.lifecycle.destroy();
    this.onPause();
    this.flow?.dispose();
    this.access?.dispose();
    this.access = undefined;
  }

  private onPause(): void {
    this.readGeneration++;
    this.checking = false;
    this.interactive = false;
    this.access?.pause();
    if (this.statusTimer >= 0) { clearInterval(this.statusTimer); this.statusTimer = -1; }
    // 撤销读资格并取消原生 I/O；派发后结果不明的领取锁跨页面/重启保留。
    this.flow?.invalidateRead();
    this.sync();
  }

  private resetAccountState(): void {
    if (!this.active) return;
    const generation: number = ++this.readGeneration;
    this.visibleClaims = 20;
    this.checking = false;
    this.interactive = false;
    this.flow?.invalidateRead();
    this.sync();
    const granted: boolean = this.access?.hasAccount() === true;
    if (generation !== this.readGeneration) return;
    this.hasForumAccount = granted;
    this.phase = this.hasForumAccount ? RedEnvelopePhase.ERROR : RedEnvelopePhase.LOGIN;
    this.needsVerification = this.hasForumAccount;
    this.accessError = this.hasForumAccount ? '论坛账号已变化，请刷新并验证当前 Credit 账号' : '';
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.interactive && this.lifecycle.canRead()) {
        ForEach([this.readGeneration], (generation: number) => {
          CreditLoginView({
            active: this.active && this.lifecycle.canRead(),
            verifying: this.checking,
            verificationMessage: this.accessError || this.message,
            verificationDnsError: this.dnsError,
            onVerify: async (header: string | undefined): Promise<void> => {
              if (this.interactive && this.isCurrent(generation)) await this.checkLogin(header, true);
            },
            onCancel: () => { if (this.interactive && this.canAct(generation)) this.returnFromLogin(); },
            onOpenDoh: () => { if (this.interactive && this.canAct(generation)) this.onOpenDoh(); }
          })
        }, (generation: number) => generation.toString())
      } else {
        Column() {
          ForEach([this.readGeneration], (generation: number) => {
            this.TitleBar(generation)
          }, (generation: number) => generation.toString())
          Scroll() {
            Column({ space: 16 }) {
              if (this.detail) {
                // 分支不变时 Builder 的值参数不会更新；卡片直接观察当前详情。
                this.EnvelopeCard()
                this.ClaimsCard()
              } else {
                this.EmptyState()
              }
              if (this.hasForumAccount && (this.accessError.length > 0 ||
                (this.message.length > 0 && !(this.detail && this.recordsStale)))) {
                Text(this.accessError || this.message)
                  .fontSize(14)
                  .fontColor($r('app.color.text_secondary'))
                  .lineHeight(21)
                  .textAlign(TextAlign.Center)
                  .width('100%')
                  .accessibilityText(this.accessError || this.message)
              }
              ForEach([this.readGeneration], (generation: number) => {
                if (this.hasForumAccount && this.dnsError) {
                  Button('DoH 设置', { type: ButtonType.Normal })
                    .fontSize(14).fontColor(this.accent.color).backgroundColor(Color.Transparent)
                    .height(44).onClick(() => {
                      if (this.canAct(generation) && this.dnsError && !this.loading && !this.claiming && !this.checking) {
                        this.onOpenDoh();
                      }
                    })
                } else if (this.hasForumAccount && !this.access?.isReady() && !this.checking &&
                  this.phase !== RedEnvelopePhase.LOGIN && !this.needsVerification) {
                  Button('登录 Credit', { type: ButtonType.Normal })
                    .fontSize(14).fontColor(this.accent.color).backgroundColor(Color.Transparent)
                    .height(44).onClick(() => this.beginLogin(generation))
                }
                Button('在应用内查看网页', { type: ButtonType.Normal })
                  .fontSize(14)
                  .fontColor(this.accent.color)
                  .backgroundColor(Color.Transparent)
                  .height(44)
                  .enabled(!this.claiming)
                  .onClick(() => {
                    if (!this.claiming && this.canAct(generation, this.hasForumAccount)) {
                      this.onOpenWeb(RedEnvelopeLink.url(this.envelopeId));
                    }
                  })
              }, (generation: number) => generation.toString())
            }
            .constraintSize({ maxWidth: 600 })
            .width('100%')
            .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 16, bottom: 20 })
          }
          .layoutWeight(1)
          .width('100%')
          .scrollBar(BarState.Off)
          .backgroundColor($r('app.color.page_bg_gray'))
          this.ActionBar()
        }
        .width('100%').height('100%').padding({ top: this.topInset })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .hideTitleBar(true)
    .backgroundColor($r('app.color.page_bg'))
    .onShown(() => this.lifecycle.setShown(true))
    .onHidden(() => this.lifecycle.setShown(false))
  }

  @Builder
  private TitleBar(generation: number) {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.chevron_left'))
          .fontSize(20)
          .fontColor([$r('app.color.text_primary')])
      }
      .width(44).height(44)
      .backgroundColor(Color.Transparent)
      .accessibilityText('返回')
      .onClick(() => {
        if (!this.isCurrent(generation) || this.onConsumeOverlayBack()) return;
        this.lifecycle.setShown(false);
        this.onBack();
      })
      Column({ space: 2 }) {
        Text('LDC 红包')
          .fontSize(17).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
        Text('LINUX DO Credit')
          .fontSize(12).fontColor($r('app.color.text_secondary'))
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Button(this.loading || this.checking ? '刷新中' : '刷新', { type: ButtonType.Normal })
        .fontSize(14)
        .fontColor(this.accent.color)
        .backgroundColor(Color.Transparent)
        .height(44)
        .enabled(this.hasForumAccount && !this.claiming && !this.loading && !this.checking)
        .onClick(() => this.refresh(generation))
    }
    .width('100%').height(56)
    .padding({ left: 8, right: 12 })
    .backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private EnvelopeCard() {
    Column({ space: 12 }) {
      Text(this.detail?.envelope.type === 'random' ? '拼手气红包' : '普通红包')
        .fontSize(13).fontColor('#FFE3BD')
      Text(this.detail?.envelope.creatorUsername ? `${this.detail?.envelope.creatorUsername} 的红包` : 'LDC 红包')
        .fontSize(16).fontColor(Color.White)
        .textAlign(TextAlign.Center).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(this.detail?.envelope.greeting || '祝你好运')
        .fontSize(24).fontWeight(FontWeight.Bold).fontColor(Color.White)
        .textAlign(TextAlign.Center).width('100%')
      if (this.amount.length > 0) {
        Text(`${this.amount} LDC`)
          .fontSize(32).fontWeight(FontWeight.Bold).fontColor('#FFE3BD')
          .textAlign(TextAlign.Center).width('100%')
        Text('已存入你的 Credit 余额')
          .fontSize(14).fontColor('#FFE3BD')
      } else {
        Text(this.statusLabel())
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor('#FFE3BD')
          .textAlign(TextAlign.Center)
      }
      Text(`剩余 ${this.detail?.envelope.remainingCount} / ${this.detail?.envelope.totalCount} 个 · 共 ${this.detail?.envelope.totalAmount} LDC`)
        .fontSize(13).fontColor('#FFE3BD').textAlign(TextAlign.Center)
      Text(`有效期至 ${this.dateLabel(this.detail?.envelope.expiresAt ?? '')}`)
        .fontSize(12).fontColor('#FFE3BD').textAlign(TextAlign.Center)
    }
    .width('100%')
    .padding({ left: 24, right: 24, top: 28, bottom: 28 })
    .backgroundColor('#A93330')
    .borderRadius(CARD_RADIUS + 4)
  }

  @Builder
  private ClaimsCard() {
    Column({ space: 14 }) {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
        Text(`领取记录 · ${this.detail?.claims.length}`)
          .fontSize(16).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary'))
        if (this.recordsStale) {
          ForEach([this.readGeneration], (generation: number) => {
            Button('重试记录（仅查询）', { type: ButtonType.Normal })
              .fontSize(14).height(44).fontColor(this.accent.fill).backgroundColor(Color.Transparent)
              .enabled(!this.loading && !this.claiming).onClick(() => {
                if (this.recordsStale && this.canAct(generation)) this.flow?.load();
              })
          }, (generation: number) => generation.toString())
        }
      }.width('100%')
      if (this.recordsStale) {
        Text(this.message || '到账已确认，正在更新领取记录')
          .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
      }
      if (this.detail?.claims.length === 0 && !this.recordsStale) {
        Text('还没有领取记录')
          .fontSize(14).fontColor($r('app.color.text_secondary')).width('100%')
      }
      ForEach(this.detail?.claims.slice(0, this.visibleClaims) ?? new Array<RedEnvelopeClaim>(), (claim: RedEnvelopeClaim) => {
        Row({ space: 12 }) {
          Column({ space: 4 }) {
            Text(claim.username || '社区用户')
              .fontSize(14).fontColor($r('app.color.text_primary'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(this.dateLabel(claim.claimedAt))
              .fontSize(12).fontColor($r('app.color.text_secondary'))
          }
          .layoutWeight(1).alignItems(HorizontalAlign.Start)
          Text(`${claim.amount} LDC`)
            .fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.ldc_income'))
        }
        .width('100%')
      }, (claim: RedEnvelopeClaim) => JSON.stringify([claim.id, claim.username, claim.claimedAt, claim.amount]))
      if ((this.detail?.claims.length ?? 0) > this.visibleClaims) {
        ForEach([this.readGeneration], (generation: number) => {
          Button('查看更多记录', { type: ButtonType.Normal })
            .fontSize(14).fontColor(this.accent.color)
            .backgroundColor(Color.Transparent).height(44)
            .onClick(() => { if (this.canAct(generation)) this.visibleClaims += 20; })
        }, (generation: number) => generation.toString())
      }
    }
    .width('100%').padding(20)
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private EmptyState() {
    Column({ space: 16 }) {
      if (this.checking || this.loading) {
        LoadingProgress().width(36).height(36).color(this.accent.color)
      } else {
        Text('福').fontSize(40).fontWeight(FontWeight.Bold).fontColor('#A93330')
      }
      if (this.amount.length > 0) {
        Text(`${this.amount} LDC`)
          .fontSize(32).fontWeight(FontWeight.Bold).fontColor($r('app.color.ldc_income'))
          .textAlign(TextAlign.Center).width('100%')
      }
      Text(this.emptyLabel())
        .fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)
      if (this.hasForumAccount && this.phase === RedEnvelopePhase.LOGIN) {
        Text('使用 LINUX DO 账号登录 Credit，完成后会回到这里')
          .fontSize(14).fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center).lineHeight(22)
      }
    }
    .width('100%').padding({ left: 24, right: 24, top: 56, bottom: 40 })
  }

  @Builder
  private ActionBar() {
    Column({ space: 8 }) {
      // 领取按钮与只读按钮分开绑定，每次提交后作废旧点击，包括明确拒绝后允许重新领取的情况。
      ForEach([this.actionKey()], (key: string) => {
        Button(this.actionLabel())
          .width('100%').height(48)
          .fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor(Color.White).backgroundColor('#A93330')
          .enabled(this.actionEnabled())
          .onClick(() => this.performAction(key))
      }, (key: string) => key)
      if (this.canShowClaim()) {
        Text('点击领取后查看到账金额')
          .fontSize(12).fontColor($r('app.color.text_secondary'))
      }
    }
    .width('100%')
    .padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: 12, bottom: Math.max(12, this.bottomInset) })
    .backgroundColor($r('app.color.page_bg'))
  }

  private statusLabel(): string {
    if (this.status === 'expired') { return '红包已过期'; }
    if (this.status === 'finished') { return '红包已领完'; }
    if (this.status === 'uncertain') { return '领取结果待确认'; }
    return '打开红包，看看你的手气';
  }

  private emptyLabel(): string {
    if (!this.hasForumAccount) { return '登录论坛账号后，请刷新此页'; }
    if (this.amount.length > 0) { return '已存入你的 Credit 余额'; }
    if (this.status === 'uncertain') { return '领取结果待确认'; }
    if (this.checking || this.loading) { return '正在打开红包'; }
    return this.phase === RedEnvelopePhase.LOGIN ? '登录后查看这个红包' : '暂时无法打开红包';
  }

  private actionLabel(): string {
    if (!this.hasForumAccount) { return '登录论坛账号'; }
    if (this.claiming) { return this.amount.length > 0 ? '已领取，正在更新记录' : '正在领取…'; }
    if (this.loading || this.checking) { return '正在加载…'; }
    if (this.needsVerification) { return '完成访问验证'; }
    if (this.phase === RedEnvelopePhase.LOGIN) { return '登录 Credit'; }
    if (this.accessError.length > 0) { return '重新加载'; }
    if (!this.detail && this.recordsStale) { return '重试记录（仅查询）'; }
    if (this.status === 'uncertain') { return '查询领取结果'; }
    if (this.phase === RedEnvelopePhase.ERROR) { return '重新加载'; }
    if (this.status === 'claimed') { return '已领取'; }
    if (this.status === 'expired') { return '已过期'; }
    if (this.status === 'finished') { return '已领完'; }
    if (!this.flow?.canClaim()) { return '仅查看红包'; }
    return '领取红包';
  }

  private actionEnabled(): boolean {
    return !this.checking && !this.loading && !this.claiming &&
      (this.phase !== RedEnvelopePhase.READY || this.needsVerification || this.accessError.length > 0 ||
        (this.status === 'active' && this.flow?.canClaim() === true) || this.status === 'uncertain');
  }

  private canShowClaim(): boolean {
    return this.hasForumAccount && !this.needsVerification && !this.accessError &&
      this.phase === RedEnvelopePhase.READY && this.status === 'active' && this.actionEnabled();
  }

  private actionKey(): string {
    return `${this.readGeneration}/${this.canShowClaim() ? this.claimSequence : -1}`;
  }

  private isCurrent(generation: number): boolean {
    return this.lifecycle.canRead() && generation === this.readGeneration;
  }

  private canAct(generation: number, granted: boolean = true): boolean {
    // 旧回调不能探测新授权；hasAccount 可能同步撤权或换号，返回后再核对代次。
    return this.isCurrent(generation) && this.access?.hasAccount() === granted && this.isCurrent(generation);
  }

  private performAction(key: string): void {
    const generation: number = this.readGeneration;
    if (this.interactive || key !== this.actionKey() || !this.canAct(generation, this.hasForumAccount) ||
      !this.actionEnabled()) return;
    if (!this.hasForumAccount) {
      LoginGate.requestLogin();
    } else if (this.needsVerification || this.phase === RedEnvelopePhase.LOGIN) {
      this.beginLogin(generation);
    } else if (!this.detail && this.recordsStale && !this.accessError) {
      this.flow?.load();
    } else if (this.accessError.length > 0 || this.phase === RedEnvelopePhase.ERROR || this.status === 'uncertain') {
      this.refresh(generation);
    } else if (this.canShowClaim()) {
      this.claimSequence++;
      this.flow?.claim();
    }
  }

  private sync(): void {
    if (!this.flow) { return; }
    this.phase = this.flow.phase;
    this.detail = this.flow.detail;
    this.amount = this.flow.amount();
    this.status = this.flow.status();
    this.message = this.flow.message;
    this.loading = this.flow.loading;
    this.claiming = this.flow.claiming;
    this.needsVerification = this.flow.needsVerification;
    this.dnsError = this.flow.dnsError;
    this.recordsStale = this.flow.recordsStale;
  }

  private refresh(generation: number): void {
    if (!this.isCurrent(generation) || !this.hasForumAccount || this.claiming || this.loading || this.checking) return;
    this.checkLogin();
  }

  private beginLogin(generation: number = this.readGeneration): void {
    if (!this.access || this.claiming || this.loading || this.checking || !this.canAct(generation)) return;
    this.readGeneration++;
    this.access.pause();
    this.flow?.invalidateRead();
    this.sync();
    this.checking = false;
    this.accessError = '';
    this.interactive = true;
  }

  private returnFromLogin(): void {
    this.readGeneration++;
    this.access?.pause();
    this.checking = false;
    this.interactive = false;
    this.dnsError = false;
    this.phase = RedEnvelopePhase.ERROR;
    this.accessError = '已取消登录，请刷新或重新登录 Credit';
  }

  private async checkLogin(header?: string, visibleLogin: boolean = false): Promise<void> {
    if (!this.lifecycle.canRead() || !this.access || this.checking) return;
    // 手动验证沿用本次登录的代次，失败后可在同一个可见网页重试。
    const generation: number = visibleLogin ? this.readGeneration : ++this.readGeneration;
    if (!this.hasForumAccount) { this.phase = RedEnvelopePhase.LOGIN; return; }
    if (!this.canAct(generation)) return;
    const previous = visibleLogin ? undefined : this.flow?.snapshotForRefresh();
    if (!visibleLogin) {
      this.flow?.invalidateRead();
      this.sync();
    }
    const version: number = LdcCreditSession.getVersion();
    const revision: number = LdcCreditSession.getRevision();
    this.checking = true;
    this.accessError = '';
    this.dnsError = false;
    if (visibleLogin) this.message = '';
    this.needsVerification = false;
    const result: NativeCreditSessionResult = visibleLogin ? await this.access.adoptVisibleLogin(header) :
      await this.access.restore();
    if (!this.canAct(generation)) return;
    this.checking = false;
    if (version !== LdcCreditSession.getVersion() || revision !== LdcCreditSession.getRevision()) {
      this.access.pause();
      this.phase = RedEnvelopePhase.ERROR;
      this.accessError = 'Credit 状态已变化，请刷新后继续';
      return;
    }
    if (result.state === 'ready' && result.info && this.access.isReady() &&
      LdcCreditSession.setCachedInfo(result.info, version, revision)) {
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.canAct(generation) || !this.flow) return;
      this.interactive = false;
      // 详情、领取和只读对账共用本次验证；失败或取消也先核对论坛授权。
      this.flow.onChange = () => {
        if (this.canAct(generation)) this.sync();
      };
      this.flow.setOwner(result.info.username, LdcCreditSession.getVersion(), previous);
      if (this.isCurrent(generation)) await this.flow.load();
      return;
    }
    if (result.state === 'cancelled') return;
    if (result.state === 'expired' || result.state === 'identity-mismatch') {
      LdcCreditSession.clearCache();
      LdcCreditEventBus.notifyCreditChanged();
      if (!this.canAct(generation)) return;
    }
    this.flow?.invalidateRead();
    this.needsVerification = result.state === 'challenge' || result.state === 'identity-mismatch';
    this.dnsError = result.state === 'dns-error';
    this.phase = result.state === 'expired' ? RedEnvelopePhase.LOGIN : RedEnvelopePhase.ERROR;
    this.message = this.dnsError ? 'Credit 域名解析失败，请检查 DoH 设置后重试' :
      result.state === 'challenge' ? '请手动完成 Credit 访问验证，然后验证账号' :
      result.state === 'identity-mismatch' ? 'Credit 账号与当前论坛账号不一致，请重新登录' :
        result.state === 'expired' ? 'Credit 登录已失效，请重新登录' :
          result.state === 'storage-error' ? '安全会话暂时不可用，请重试' :
            '尚未建立 Credit 会话或连接未完成，请重试或登录 Credit';
    this.accessError = this.message;
  }

  private onResume(): void {
    // 仅本地有效期时钟；恢复只验证和查询，绝不调用 claim 或重开登录网页。
    if (this.statusTimer < 0) {
      const timer: number = setInterval(() => {
        if (this.statusTimer !== timer || !this.hasForumAccount) return;
        const generation: number = this.readGeneration;
        if (this.canAct(generation) && this.phase === RedEnvelopePhase.READY &&
          this.access?.isReady() && this.isCurrent(generation) && this.flow) {
          this.status = this.flow.status();
        }
      }, 1000);
      this.statusTimer = timer;
    }
    this.checkLogin();
  }

  private onOverlayChanged(): void {
    this.lifecycle.setAvailable(!this.imageViewerVisible &&
      (this.searchHost ? this.searchOverlayVisible : !this.searchOverlayVisible));
  }

  private dateLabel(value: string): string {
    const date: Date = new Date(value);
    const minute: string = `${date.getMinutes()}`.padStart(2, '0');
    return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${minute}`;
  }
}
