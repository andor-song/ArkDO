import { Log } from '../../services/logging/Log';
import { WebResourceDiagnostics } from '../../services/web/WebResourceDiagnostics';
import webview from '@ohos.web.webview';
import { common } from '@kit.AbilityKit';
import { VisibleWebDns } from '../../platform/web/VisibleWebDns';
import { DohManager, WebEngineResult } from '../../services/network/DohManager';
import { DohResolveMode } from '../../services/network/DohProfiles';
import { friendlyWebLoadFailure } from '../../services/network/UserFacingError';
import { NativeClearanceContext, NativeClearanceEvidence, NativeClearanceTicket } from '../../services/network/NativeClearanceContext';
import { AppConstants } from '../../common/constants/AppConstants';
import { isChallengeCompletionResponse } from '../../services/challenge/ChallengeCompletionDetector';
import { ArkWebNetworkBridge } from '../../services/network/ArkWebNetworkBridge';
import { CookiePresenceSnapshot, WebSessionManager } from '../../platform/web/WebSessionManager';

const LOG_TAG: string = '[ArkDO][ChallengePage]';
const DIAG_TAG: string = '[ARKDO_CF_DIAG]';
const CHALLENGE_POLL_INTERVAL_MS: number = 1000;
const MAX_CHALLENGE_POLL_COUNT: number = 90;
// 挑战脚本资源(challenges.cloudflare.com)加载失败后的重载:该域在部分网络下时通时不通,
// 失败即隔 2s 重载挑战页赌下一次能通,最多 3 次,避免用户对着加载页干等。
const CHALLENGE_RELOAD_DELAY_MS: number = 2000;
const MAX_CHALLENGE_RELOADS: number = 3;
// 连续多少次挑战资源加载失败后,提示用户"验证服务连不上"。计数在该域回来任何 HTTP 响应时清零
// (哪怕是 401——那也证明域可达,只是时通时不通,盾照样能过)。实测三份日志:52s 过掉那次失败 6 次
// 但拿到过 401,5 分钟过掉那次失败 12 次也拿到过 401,均不该提示;卡死 18 分钟那次失败 53 次且
// 全程零响应,才是真连不上。阈值 8 能把这两类干净分开。
const CHALLENGE_RESOURCE_FAIL_HINT_THRESHOLD: number = 8;

@Component
export struct CfChallengePage {
  bridge: ArkWebNetworkBridge = new ArkWebNetworkBridge();
  onClose: () => void = () => {};
  onOpenDoh: () => void = () => {};
  onChallengeResolved: (evidence: NativeClearanceEvidence) => Promise<string> | void = () => {};
  private controller: webview.WebviewController = new webview.WebviewController();
  private resourceDiagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('CfChallengePage');
  private challengePollTimer: number = -1;
  private challengePollCount: number = 0;
  private hasResolved: boolean = false;
  private pagePassed: boolean = false;
  @State private confirming: boolean = false;
  // 弹层打开时的 cf_clearance 值快照:失效旧 cookie 仍残留,只有值变化才是 CF 真发了新通行证。
  private initialCfClearance: string | undefined;
  // 挑战资源(challenges.cloudflare.com)加载失败时的自动重载次数,赌网络下一次能通。
  private challengeReloadCount: number = 0;
  // 【测量】是否观察到 CF 人机验证控件资源(challenges.cloudflare.com)被加载——CF 真发起挑战的铁证。
  private sawChallengeWidget: boolean = false;
  // 触摸和键盘事件可能早于子资源回调。它们只用于保护输入，不能当作验证完成依据。
  private interacted: boolean = false;
  // 控件出现前累计资源失败次数;出现后不再自动刷新，直接显示网络提示。
  private challengeResourceFailCount: number = 0;
  // 提示与手动刷新入口;仅用户主动刷新才会清零控件进度。
  @State private showConnectivityHint: boolean = false;
  @State private navigationHint: string = '';
  private alive: boolean = false;
  @State private webMountSequence: number = 0;
  private cookiesRestricted: boolean = false;
  private readonly dnsOwner: Object = new Object();
  private temporaryDns: boolean = false;
  private clearanceTicket: NativeClearanceTicket | undefined;
  @State private completionHint: string = '';
  private challengeReloadTimer: number = -1;
  @State private webReady: boolean = false;
  @State private errorMessage: string = '';

  aboutToAppear(): void {
    this.alive = true;
    this.prepareWeb();
  }

  private prepareWeb(): void {
    if (!this.alive) return;
    const context = this.getUIContext().getHostContext() as common.Context;
    const result: WebEngineResult = DohManager.ensureWebEngine(context, new VisibleWebDns());
    if (result !== 'ok') {
      this.failWeb(result === 'engineError' ? '验证网页引擎启动失败，请重试。' :
        '网络解析配置未能应用，尚未打开验证网页。');
      return;
    }
    // Cloudflare's challenge resources are outside the forum-only resolver scope.
    // The visible page owns this temporary mode; saved/native DNS preferences stay intact.
    this.temporaryDns = false;
    if (DohManager.canUseAutomaticForExternalPage(context)) {
      if (!DohManager.applyTransientMode(context, DohResolveMode.AUTO, this.dnsOwner)) {
        DohManager.applyActive(context);
        this.failWeb('验证网页临时解析设置未能应用，请重试。');
        return;
      }
      this.temporaryDns = true;
    }
    if (!this.cookiesRestricted) {
      this.cookiesRestricted = WebSessionManager.restrictThirdPartyCookies();
      if (!this.cookiesRestricted) {
        this.failWeb('验证网页隐私设置未能应用，请重试。');
        return;
      }
    }
    if (this.webReady) return;
    if (!WebSessionManager.prepareVisibleSharedSession()) {
      this.failWeb('验证网页会话准备失败，请重试。');
      return;
    }
    this.errorMessage = '';
    this.completionHint = '';
    this.clearanceTicket = NativeClearanceContext.ticket();
    this.hasResolved = false;
    this.pagePassed = false;
    this.confirming = false;
    this.challengePollCount = 0;
    this.challengeReloadCount = 0;
    this.sawChallengeWidget = false;
    this.interacted = false;
    this.challengeResourceFailCount = 0;
    this.showConnectivityHint = false;
    this.navigationHint = '';
    this.initialCfClearance = WebSessionManager.getCfClearanceValue();
    this.webMountSequence++;
    this.webReady = true;
    this.logDiagnostic('appear', 'start');
    this.startChallengeCookiePolling();
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.releaseWeb();
  }

  private failWeb(detail: string): void {
    this.releaseWeb();
    this.errorMessage = detail;
  }

  private releaseWeb(): void {
    this.webMountSequence++;
    this.clearanceTicket = undefined;
    this.confirming = false;
    this.pagePassed = false;
    this.initialCfClearance = undefined;
    this.stopChallengeCookiePolling();
    this.cancelScheduledRefresh();
    if (this.webReady) {
      this.webReady = false;
      this.showConnectivityHint = false;
      this.navigationHint = '';
      this.completionHint = '';
      try { this.controller.stop(); } catch (_) { /* Web may already be detached. */ }
    }
    if (this.temporaryDns) {
      this.temporaryDns = false;
      const context = this.getUIContext().getHostContext() as common.Context;
      DohManager.restoreTransientMode(context, this.dnsOwner);
    }
    if (this.cookiesRestricted) {
      this.cookiesRestricted = false;
      WebSessionManager.restoreCookieAccess();
    }
  }

  private ownsWeb(mount: number): boolean {
    return this.alive && this.webReady && mount === this.webMountSequence;
  }

  // 错误页和手动刷新同样属于当前挂载，迟到的点击不能重置下一次验证。
  private pageAction(action: () => void): () => void {
    const mount = this.webMountSequence;
    return (): void => {
      if (this.alive && mount === this.webMountSequence && !this.hasResolved) action();
    };
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.Center }) {
        Text('Cloudflare 验证')
          .fontSize(20)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))

        // 关闭键放右上角、做成圆形图标键,与 ComposerPage 的 sheet 头部一致。
        // 顶部不额外补状态栏内边距:本页由 bindSheet 承载,sheet 已把内容避开状态栏,
        // 再加一层会让头部凭空高出一截。
        Row() {
          Button({ type: ButtonType.Circle, stateEffect: true }) {
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(16)
              .fontColor([$r('app.color.text_secondary')])
              .renderingStrategy(SymbolRenderingStrategy.SINGLE)
          }
          .width(36)
          .height(36)
          .backgroundColor($r('app.color.fill_subtle'))
          .accessibilityText('关闭验证页')
          .onClick(() => {
            if (!this.alive) return;
            this.alive = false;
            this.releaseWeb();
            this.onClose();
          })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
      }
      .width('100%')
      .height(60)
      .padding({ left: 16, right: 16 })
      .backgroundColor($r('app.color.page_bg'))
      .border({
        width: { bottom: 1 },
        color: $r('app.color.border')
      })

      // 资源连接失败或验证信息不可读时保留页面，提供网络提示与明确的手动刷新入口。
      if (this.showConnectivityHint || this.navigationHint.length > 0 || this.completionHint.length > 0) {
        Column({ space: 4 }) {
          Text(this.navigationHint.length > 0 ? '验证页面加载中断' :
            (this.completionHint.length > 0 ? '验证信息尚未就绪' : '验证服务连不上'))
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.warning'))
            .width('100%')

          Text(`${this.navigationHint || this.completionHint || 'Cloudflare 验证资源无法加载，请检查网络后手动刷新'}。刷新会重置当前验证进度。`)
            .fontSize(13)
            .fontColor($r('app.color.text_secondary'))
            .width('100%')

          Button('手动刷新').onClick(this.pageAction(() => this.refreshChallenge()))
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        .backgroundColor($r('app.color.warn_soft_bg'))
        .border({
          width: { bottom: 1 },
          color: $r('app.color.border')
        })
      }

      if (this.webReady) {
        Button(this.confirming ? '正在复核原生连接…' : '确认已完成验证')
          .enabled(!this.confirming)
          .margin({ top: 8, bottom: 8 })
          .onClick(this.pageAction(() => { this.confirmVerification(); }))
        this.ChallengeWeb(this.webMountSequence)
      } else if (this.errorMessage.length > 0) {
        Column({ space: 16 }) {
          Text(this.errorMessage).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
          Row({ space: 12 }) {
            Button('重试').onClick(this.pageAction(() => this.prepareWeb()))
            Button('DoH 设置')
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.surface_muted'))
              .onClick(this.pageAction(() => {
                this.alive = false;
                this.releaseWeb();
                this.onOpenDoh();
              }))
          }
        }
        .width('100%').layoutWeight(1).justifyContent(FlexAlign.Center).padding(24)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg'))
  }

  @Builder
  private ChallengeWeb(mount: number) {
    Web({ src: AppConstants.CHALLENGE_URL, controller: this.controller })
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .databaseAccess(true)
      .onlineImageAccess(true)
      .imageAccess(true)
      .fileAccess(false)
      .mixedMode(MixedMode.Compatible)
      .cacheMode(CacheMode.Default)
      .onTouch(() => this.protectInput(mount))
      .onKeyEvent(() => {
        this.protectInput(mount);
        return false;
      })
      .onRenderExited(() => {
        if (this.ownsWeb(mount)) this.failWeb('验证网页已停止运行，请重试。');
      })
      .onPageBegin((event: OnPageBeginEvent) => {
        if (!this.ownsWeb(mount)) return;
        this.resourceDiagnostics.beginNavigation();
        Log.i(`${LOG_TAG} page begin url=${this.safeUrlLabel(event.url)}`);
        this.logDiagnostic('pageBegin', `url=${this.safeUrlLabel(event.url)}`);
        this.startChallengeCookiePolling();
      })
      .onPageEnd((event: OnPageEndEvent) => {
        if (!this.ownsWeb(mount)) return;
        Log.i(`${LOG_TAG} page end url=${this.safeUrlLabel(event.url)}`);
        WebSessionManager.saveCookies('CfChallengePage');
        this.logDiagnostic('pageEnd', `url=${this.safeUrlLabel(event.url)}`);
        this.resolveIfCfClearanceExists('pageEnd');
      })
      // 【测量】每个子资源加载都会回调:命中 challenges.cloudflare.com 即证明 CF 真的弹了人机验证控件。
      .onResourceLoad((event: OnResourceLoadEvent) => {
        if (!this.ownsWeb(mount)) return;
        const diagnostic: string = this.resourceDiagnostics.resource(event.url);
        if (diagnostic.length > 0) Log.i(diagnostic);
        const label: string = this.safeUrlLabel(event.url);
        if (label === 'cloudflare_challenge_resource') {
          if (!this.sawChallengeWidget) {
            this.sawChallengeWidget = true;
            this.cancelScheduledRefresh();
            Log.i(`${LOG_TAG} CF challenge widget resource loaded — CF IS challenging`);
          }
          this.logDiagnostic('challengeWidgetSeen', `label=${label}`);
        } else if (label === 'cloudflare_other') {
          this.logDiagnostic('cloudflareResource', `label=${label}`);
        }
      })
      .onErrorReceive((event: OnErrorReceiveEvent) => {
        if (!this.ownsWeb(mount) || this.hasResolved) return;
        try {
          const diagnostic: string = this.resourceDiagnostics.failure(
            event.request.getRequestUrl(), event.request.isMainFrame(), event.error.getErrorCode());
          if (diagnostic.length > 0) Log.i(diagnostic);
        } catch (_) {
          // 诊断读取失败不能跳过原有验证失败计数与恢复。
        }
        const url: string = this.safeRequestUrl(event.request);
        const code: number = this.safeErrorCode(event.error);
        // 页面自行跳转会取消旧请求。取消和无效错误码都不应打断验证。
        if (code === -3 || code === 0) return;
        Log.i(`${LOG_TAG} load error code=${code}`);
        this.logDiagnostic('loadError', `url=${this.safeUrlLabel(url)} code=${code}`);
        if (this.safeIsMainFrame(event.request)) {
          if (this.sawChallengeWidget || this.interacted) {
            this.cancelScheduledRefresh();
            this.navigationHint = friendlyWebLoadFailure(code);
            return;
          }
          this.failWeb(friendlyWebLoadFailure(code));
          return;
        }
        this.countChallengeResourceFailure(url);
        this.retryOnChallengeResourceFailure(url);
      })
      .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
        if (!this.ownsWeb(mount)) return;
        const url: string = this.safeRequestUrl(event.request);
        const statusCode: number = this.safeResponseCode(event.response);
        const isMainFrame: boolean = this.safeIsMainFrame(event.request);
        const cfMitigatedHeader = this.safeResponseHeader(event.response, 'cf-mitigated');
        Log.i(`${LOG_TAG} http error status=${statusCode}`);
        this.logDiagnostic('httpError', `url=${this.safeUrlLabel(url)} status=${statusCode} mainFrame=${isMainFrame} cfMitigated=${this.safeHeaderLabel(cfMitigatedHeader)}`);
        this.noteChallengeResourceReachable(url, statusCode);
        if (cfMitigatedHeader !== undefined &&
          this.resolveIfChallengeCompletionResponse(url, statusCode, isMainFrame, cfMitigatedHeader)) {
          return;
        }
        this.startChallengeCookiePolling();
      })
      .width('100%')
      .layoutWeight(1)
  }

  private startChallengeCookiePolling(): void {
    if (!this.alive || !this.webReady || this.challengePollTimer >= 0 || this.hasResolved || this.pagePassed) {
      return;
    }

    this.challengePollCount = 0;
    Log.i(`${LOG_TAG} cf_clearance polling start`);
    this.logDiagnostic('pollStart', 'start');
    const mount: number = this.webMountSequence;
    this.challengePollTimer = setInterval(() => {
      if (!this.ownsWeb(mount)) return;
      this.challengePollCount++;
      if (this.resolveIfCfClearanceExists('polling')) {
        return;
      }

      if (this.challengePollCount % 5 === 0) {
        const snapshot: CookiePresenceSnapshot = WebSessionManager.getCookiePresenceSnapshot('cf_clearance');
        Log.i(`${LOG_TAG} cf_clearance pending attempt=${this.challengePollCount}/${MAX_CHALLENGE_POLL_COUNT} cookieHeaderLength=${snapshot.headerLength}`);
        this.logDiagnostic('pollPending', `attempt=${this.challengePollCount}/${MAX_CHALLENGE_POLL_COUNT}`);
      }

      if (this.challengePollCount >= MAX_CHALLENGE_POLL_COUNT) {
        Log.i(`${LOG_TAG} cf_clearance polling timeout`);
        this.stopChallengeCookiePolling();
      }
    }, CHALLENGE_POLL_INTERVAL_MS);
  }

  private stopChallengeCookiePolling(): void {
    if (this.challengePollTimer < 0) {
      return;
    }
    clearInterval(this.challengePollTimer);
    this.challengePollTimer = -1;
  }

  private resolveIfCfClearanceExists(stage: string): boolean {
    if (!this.alive || !this.webReady) return false;
    if (this.hasResolved) {
      return true;
    }

    // "值变化"判定:仅凭存在性会被过期残留的旧 cf_clearance 误触发而秒关弹层;
    // 必须与打开弹层时的快照不同,才算 CF 真的发了新通行证。
    const current = WebSessionManager.getCfClearanceValue();
    if (current === undefined) return false;
    if (this.initialCfClearance === undefined) {
      // 首次读取失败时，恢复后看到的值仍可能来自上一次会话。
      this.initialCfClearance = current;
      return false;
    }
    if (current.length === 0 || current === this.initialCfClearance) {
      return false;
    }

    this.pagePassed = true;
    this.completionHint = '已检测到验证信息，请点击“确认已完成验证”复核原生连接';
    this.logDiagnostic('clearanceCandidate', `stage=${stage}`);
    this.stopChallengeCookiePolling();
    this.cancelScheduledRefresh();
    return true;
  }

  private async confirmVerification(): Promise<void> {
    if (!this.alive || !this.webReady || this.hasResolved || this.confirming) return;
    const mount: number = this.webMountSequence;
    this.resolveIfCfClearanceExists('manualConfirm');
    if (!this.pagePassed) {
      this.completionHint = '页面仍在验证，请先在页面中手动完成人机验证，再点击确认';
      this.logDiagnostic('confirmPending', 'pageStillChallenged');
      return;
    }
    const evidence: NativeClearanceEvidence | undefined =
      this.readClearanceEvidence(WebSessionManager.getCfClearanceValue());
    if (!evidence) return;
    this.confirming = true;
    this.completionHint = '正在使用验证信息复核原生公开接口，请保持同一网络';
    try {
      const diagnostic: string | void = await this.onChallengeResolved(evidence);
      if (!this.ownsWeb(mount)) return;
      if (diagnostic) {
        this.completionHint = diagnostic;
        this.logDiagnostic('nativeRecheckFailed', 'evidenceReadable');
      } else {
        this.hasResolved = true;
        this.logDiagnostic('nativeRecheckPassed', 'confirmedByUser');
      }
    } catch (_) {
      if (!this.ownsWeb(mount)) return;
      this.completionHint = '已读取验证信息，但原生复核连接失败，请检查网络后再次确认';
      this.logDiagnostic('nativeRecheckFailed', 'connectionFailure');
    } finally {
      if (this.ownsWeb(mount)) this.confirming = false;
    }
  }

  // 累计挑战资源的连接失败次数,到阈值就把"连不上"提示条放出来。
  // 只统计 onErrorReceive(传输层失败,压根没拿到响应);HTTP 错误码不算——那证明域是通的。
  private countChallengeResourceFailure(url: string): void {
    if (this.hasResolved || this.safeUrlLabel(url) !== 'cloudflare_challenge_resource') {
      return;
    }
    this.challengeResourceFailCount++;
    if (this.challengeResourceFailCount < CHALLENGE_RESOURCE_FAIL_HINT_THRESHOLD || this.showConnectivityHint) {
      return;
    }
    this.showConnectivityHint = true;
    Log.i(`${LOG_TAG} challenge resource unreachable — hint shown failCount=${this.challengeResourceFailCount}`);
    this.logDiagnostic('challengeResourceHint', `failCount=${this.challengeResourceFailCount}`);
  }

  private cancelScheduledRefresh(): void {
    if (this.challengeReloadTimer < 0) return;
    clearTimeout(this.challengeReloadTimer);
    this.challengeReloadTimer = -1;
  }

  private protectInput(mount: number): void {
    if (!this.ownsWeb(mount) || this.hasResolved || this.interacted) return;
    this.interacted = true;
    if (this.challengeReloadTimer >= 0) {
      this.cancelScheduledRefresh();
      this.showConnectivityHint = true;
    }
  }

  // HTTP 响应说明已连通，但限流、超时或服务端错误不代表图片恢复。
  private noteChallengeResourceReachable(url: string, status: number): void {
    if (this.safeUrlLabel(url) !== 'cloudflare_challenge_resource') return;
    this.cancelScheduledRefresh();
    if (status === 408 || status === 429 || status >= 500) {
      this.showConnectivityHint = true;
      return;
    }
    this.challengeResourceFailCount = 0;
    if (this.showConnectivityHint) {
      this.showConnectivityHint = false;
      this.logDiagnostic('challengeResourceHintCleared', 'reachable');
    }
  }

  // 挑战脚本资源加载失败时隔 2s 重载挑战页(限 3 次),赌该域下一次可达。
  // 但仅限"控件还没出现"时:控件一旦出现(用户可能正在点勾选框),Turnstile 会自行重试它的子资源/遥测,
  // 我们再整页 refresh 只会把用户的点击进度和控件状态清零,且对"该域时通时不通"毫无帮助(还是同一个域)。
  // 实测(log.txt):控件出现后那几次 refresh 对过盾零贡献,盾最终仍靠 404 过掉。故控件出现后一律不刷。
  private retryOnChallengeResourceFailure(url: string): void {
    if (!this.alive || !this.webReady || this.hasResolved || this.safeUrlLabel(url) !== 'cloudflare_challenge_resource') {
      return;
    }
    if (this.sawChallengeWidget || this.interacted) {
      this.showConnectivityHint = true;
      this.logDiagnostic('challengeResourceNoRefresh', 'progressProtected');
      return;
    }
    if (this.challengeReloadTimer >= 0) return;
    if (this.challengeReloadCount >= MAX_CHALLENGE_RELOADS) {
      this.showConnectivityHint = true;
      this.logDiagnostic('challengeResourceGaveUp', `count=${this.challengeReloadCount}`);
      return;
    }
    this.challengeReloadCount++;
    this.logDiagnostic('challengeResourceRetry', `count=${this.challengeReloadCount}`);
    const mount: number = this.webMountSequence;
    const timer: number = setTimeout(() => {
      if (timer !== this.challengeReloadTimer) return;
      this.challengeReloadTimer = -1;
      if (!this.ownsWeb(mount) || this.hasResolved) {
        return;
      }
      if (this.sawChallengeWidget || this.interacted) {
        this.showConnectivityHint = true;
        return;
      }
      try {
        this.controller.refresh();
      } catch (_) {
        this.failWeb('验证网页刷新失败，请重试。');
      }
    }, CHALLENGE_RELOAD_DELAY_MS);
    this.challengeReloadTimer = timer;
  }

  private resolveIfChallengeCompletionResponse(url: string, statusCode: number, isMainFrame: boolean, cfMitigatedHeader: string): boolean {
    if (!this.alive || !this.webReady) return false;
    if (this.hasResolved) {
      return true;
    }

    if (!isChallengeCompletionResponse({
      url,
      statusCode,
      isMainFrame,
      cfMitigatedHeader
    })) {
      return false;
    }

    // 门槛:只认"CF 真挑战过之后"的 404 为过盾成功。sawChallengeWidget=false 说明 CF 根本没挑战、
    // 直接放行到源站的假 404(不需要过盾),此时不算过盾、不关窗,避免假报"已通过"。
    if (!this.sawChallengeWidget) {
      this.logDiagnostic('source404NoChallenge', `url=${this.safeUrlLabel(url)}`);
      return false;
    }

    this.pagePassed = true;
    this.completionHint = '验证页面已放行，请点击“确认已完成验证”复核原生连接';
    this.logDiagnostic('source404Candidate', `status=${statusCode}`);
    this.stopChallengeCookiePolling();
    this.cancelScheduledRefresh();
    return true;
  }

  private readClearanceEvidence(value: string | undefined): NativeClearanceEvidence | undefined {
    const ticket: NativeClearanceTicket | undefined = this.clearanceTicket;
    let userAgent: string = '';
    try {
      userAgent = this.controller.getCustomUserAgent() || this.controller.getUserAgent();
    } catch (_) {
      // ArkWeb may not have attached a controller yet. Keep verification visible.
    }
    if (!ticket) {
      this.completionHint = '验证页面已失效，请关闭后重新打开';
      return undefined;
    }
    if (!value) {
      this.completionHint = '页面已放行，但未读取到 cf_clearance，可能受 HttpOnly 可读性限制；请手动刷新后重试';
      this.logDiagnostic('clearanceUnreadable', 'pagePassed');
      return undefined;
    }
    if (userAgent.length === 0) {
      this.completionHint = '已读取验证信息，但无法读取验证页面的 User-Agent，请稍后再次确认';
      this.logDiagnostic('userAgentUnreadable', 'clearancePresent');
      return undefined;
    }
    return { siteEpoch: ticket.siteEpoch, networkEpoch: ticket.networkEpoch, value, userAgent };
  }

  private refreshChallenge(): void {
    if (!this.alive || !this.webReady || this.hasResolved || this.confirming) return;
    if (!this.showConnectivityHint && !this.completionHint && !this.navigationHint) return;
    this.cancelScheduledRefresh();
    this.challengeResourceFailCount = 0;
    this.pagePassed = false;
    this.initialCfClearance = WebSessionManager.getCfClearanceValue();
    this.navigationHint = '';
    this.completionHint = '';
    this.showConnectivityHint = false;
    try {
      this.controller.refresh();
      this.startChallengeCookiePolling();
    } catch (_) {
      this.failWeb('验证网页刷新失败，请重试。');
    }
  }

  private logDiagnostic(stage: string, detail: string): void {
    const snapshot: CookiePresenceSnapshot = WebSessionManager.getCookiePresenceSnapshot('cf_clearance');
    // 字段名刻意写「可见」而不是「有没有」:cf_clearance 是 HttpOnly,cookie 头里看不到它
    // 不等于没拿到通行证(known-issues 问题 6)。页面候选通过仍须用户确认并完成原生公开接口复核。
    Log.i(`${DIAG_TAG} stage=${stage} cfClearanceCookieVisible=${snapshot.hasCookie} cookieHeaderLength=${snapshot.headerLength} pollCount=${this.challengePollCount} timerActive=${this.challengePollTimer >= 0} hasResolved=${this.hasResolved} sawChallengeWidget=${this.sawChallengeWidget} ${detail}`);
  }

  private safeUrlLabel(url: string): string {
    if (url.length === 0) {
      return 'empty';
    }

    if (url.startsWith(AppConstants.CHALLENGE_URL)) {
      return 'linuxdo_challenge';
    }
    if (url === AppConstants.BASE_URL || url === `${AppConstants.BASE_URL}/`) {
      return 'linuxdo_home';
    }
    if (url.startsWith(AppConstants.LOGIN_URL)) {
      return 'linuxdo_login';
    }
    if (url.startsWith(AppConstants.BASE_URL)) {
      return 'linuxdo_other';
    }
    if (/^https:\/\/challenges\.cloudflare\.com(?::443)?(?:[\/?#]|$)/i.test(url)) {
      return 'cloudflare_challenge_resource';
    }
    if (url.indexOf('cloudflare') >= 0) {
      return 'cloudflare_other';
    }
    return 'other';
  }

  private safeRequestUrl(request: WebResourceRequest): string {
    try {
      return request.getRequestUrl();
    } catch (error) {
      return '';
    }
  }

  private safeIsMainFrame(request: WebResourceRequest): boolean {
    try {
      return request.isMainFrame();
    } catch (error) {
      return false;
    }
  }

  private safeErrorCode(error: WebResourceError): number {
    try {
      return error.getErrorCode();
    } catch (err) {
      return 0;
    }
  }

  private safeResponseCode(response: WebResourceResponse): number {
    try {
      return response.getResponseCode();
    } catch (error) {
      return 0;
    }
  }

  private safeResponseHeader(response: WebResourceResponse, headerName: string): string | undefined {
    try {
      const headers: Array<Header> = response.getResponseHeader();
      const target: string = headerName.toLowerCase();
      for (let index: number = 0; index < headers.length; index++) {
        if (headers[index].headerKey.toLowerCase() === target) {
          return headers[index].headerValue;
        }
      }
      return '';
    } catch (error) {
      return undefined;
    }
  }

  private safeHeaderLabel(value: string | undefined): string {
    if (value === undefined) return 'unavailable';
    if (value.length === 0) {
      return 'empty';
    }
    if (value.toLowerCase().indexOf('challenge') >= 0) {
      return 'challenge';
    }
    return 'present';
  }
}
