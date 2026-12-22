import webview from '@ohos.web.webview';
import { common } from '@kit.AbilityKit';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { WebSessionManager } from '../../services/web/WebSessionManager';
import { createSiteComposerInspectScript, createSiteComposerSubmitScript, createSiteComposerResultScript, SiteComposerChoice, SiteComposerSelection, SiteComposerOption } from '../../services/site/reader/SiteComposerScript';
import { SiteDraftPrefs, SiteDraft } from '../../services/site/reader/SiteDraftPrefs';

interface ComposerStatus {
  state: string;
  url?: string;
  reason?: string;
  titleRequired?: boolean;
  subjectMaxLength?: number;
  messageMaxLength?: number;
  submitted?: boolean;
  choices?: SiteComposerChoice[];
  formRevision?: number;
}

@Component
export struct SiteComposerPage {
  url: string = '';
  title: string = '回复主题';
  onBack: () => void = () => {};
  onBackReady: (handler: () => boolean) => void = () => {};
  onPublished: () => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private top: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottom: number = 0;
  @State private phase: string = 'loading';
  @State private hint: string = '正在检查发帖权限';
  @State private subject: string = '';
  @State private message: string = '';
  @State private titleRequired: boolean = false;
  @State private choices: SiteComposerChoice[] = [];
  @State private selections: SiteComposerSelection[] = [];
  private formRevision: number = 0;
  @State private subjectLimit: number = 120;
  @State private messageLimit: number = 20000;
  @State private showWeb: boolean = false;
  @State private draftHint: string = '草稿保存在本机';
  @State private draftFailed: boolean = false;
  @State private draftReadFailed: boolean = false;
  private controller: webview.WebviewController = new webview.WebviewController();
  private active: boolean = false;
  private generation: number = 0;
  private inspectSerial: number = 0;
  private expectedUrl: string = '';
  @State private submittedIntent: boolean = false;
  private timeout: number = -1;
  private saveTimer: number = -1;
  private resultTimer: number = -1;
  private probeTimer: number = -1;
  private saveSerial: number = 0;
  private progressStage: number = 0;
  private pendingUrl: string = '';
  private terminalDocumentError: boolean = false;
  private restoredSubmission: boolean = false;
  @State private closing: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.closing = false;
    this.onBackReady(() => {
      if (!this.active) return false;
      this.requestBack();
      return true;
    });
    this.generation++;
    this.inspectSerial++;
    this.terminalDocumentError = false;
    this.progressStage = 0;
    this.expectedUrl = '';
    this.phase = 'loading';
    this.hint = '正在检查发帖权限';
    WebSessionManager.configureCookieAccess('SiteComposer');
    if (this.restoreDraft() && !this.restoredSubmission) { this.armTimeout(); this.scheduleProbe(); }
  }

  aboutToDisappear(): void {
    this.active = false;
    this.generation++;
    clearTimeout(this.timeout);
    clearTimeout(this.saveTimer);
    clearTimeout(this.resultTimer);
    clearTimeout(this.probeTimer);
    if (this.phase !== 'success') this.saveDraft();
  }

  build() {
    Column() {
      Row() {
        Button('取消').height(44).fontSize(15).fontColor($r('app.color.text_secondary')).backgroundColor(Color.Transparent)
          .onClick(() => this.requestBack())
        Text(this.title).fontSize(18).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).layoutWeight(1)
        if (this.showWeb) {
          Button('返回编辑').height(44).fontSize(14).backgroundColor(Color.Transparent).fontColor($r('app.color.ld_accent'))
            .onClick(() => this.reloadEditor())
        } else {
          Button(this.phase === 'submitting' ? '发送中' : '发布').height(36).fontSize(14)
            .padding({ left: 20, right: 20 }).backgroundColor($r('app.color.ld_accent')).fontColor(Color.White)
            .enabled(!this.closing && this.phase === 'ready' && this.choicesComplete() && !this.submittedIntent && this.message.trim().length > 0 &&
              this.message.length <= this.messageLimit && (!this.titleRequired ||
              (this.subject.trim().length > 0 && this.subject.length <= this.subjectLimit)))
            .onClick(() => this.submit())
        }
      }.width('100%').height(56).padding({ left: 4, right: PAGE_MARGIN })
      Stack() {
        Web({ src: this.url, controller: this.controller })
          .javaScriptAccess(true).domStorageAccess(true).onlineImageAccess(true)
          .onControllerAttached(() => WebSessionManager.applyUserAgent(this.controller, 'SiteComposer'))
          .onLoadIntercept((event: OnLoadInterceptEvent) => {
            if (!this.active) return true;
            if (!event || !event.data || !event.data.isMainFrame()) return false;
            const target: string = event.data.getRequestUrl();
            const origin: string = this.url.split('/').slice(0, 3).join('/');
            return !target.startsWith(origin + '/');
          })
          .onPageBegin((event: OnPageBeginEvent) => {
            if (!this.active || this.draftReadFailed || this.restoredSubmission || this.terminalDocumentError ||
              (event && !this.matchesDocument(event.url))) return;
            this.generation++;
            this.inspectSerial++;
            this.progressStage = 0;
            if (!this.submittedIntent) { this.phase = 'loading'; this.hint = '正在检查发帖权限'; }
            this.armTimeout();
            this.scheduleProbe();
          })
          .onProgressChange((event: OnProgressChangeEvent) => {
            if (!event || this.phase !== 'loading' || this.showWeb) return;
            const stage: number = event.newProgress >= 70 ? 2 : (event.newProgress >= 35 ? 1 : 0);
            if (stage > this.progressStage) { this.progressStage = stage; this.inspectDocument(false); }
          })
          .onPageVisible((event: OnPageVisibleEvent) => {
            if (event && this.phase === 'loading' && this.matchesDocument(event.url)) this.inspectDocument(false);
          })
          .onPageEnd((event: OnPageEndEvent) => {
            if (!event || !this.matchesDocument(event.url)) return;
            WebSessionManager.saveCookies('SiteComposer');
            this.inspectDocument();
          })
          .onErrorReceive((event: OnErrorReceiveEvent) => {
            if (event && this.isCurrentRequest(event.request)) this.failLoading('连接失败，请检查网络后重新检查');
          })
          .onHttpErrorReceive((event: OnHttpErrorReceiveEvent) => {
            if (!event || !this.isCurrentRequest(event.request) || !event.response) return;
            let status: number = 0;
            try { status = event.response.getResponseCode(); } catch (_) { return; }
            if (status >= 400 && status <= 599) {
              this.failLoading(`页面加载失败（HTTP ${status}），请稍后重新检查`);
              if (!this.submittedIntent && (status === 401 || status === 403)) this.inspectDocument(true, true);
            }
          })
          .width('100%').height('100%').opacity(this.showWeb ? 1 : 0.01)
          .hitTestBehavior(this.showWeb ? HitTestMode.Default : HitTestMode.None)
        if (!this.showWeb) {
          Column({ space: CARD_GAP }) {
            Row({ space: 8 }) {
              if (this.phase === 'loading' || this.phase === 'submitting') {
                LoadingProgress().width(18).height(18).color($r('app.color.ld_accent'))
              }
              Text(this.hint).fontSize(13).lineHeight(20).fontColor($r('app.color.text_secondary')).layoutWeight(1)
            }.width('100%')
            if (this.draftReadFailed) {
              Button('重试读取草稿').height(38).fontSize(14).backgroundColor($r('app.color.ld_accent'))
                .onClick(() => this.retryDraftRead())
            }
            if (!this.submittedIntent && (this.phase === 'login' || this.phase === 'challenge')) {
              Button(this.phase === 'login' ? '登录后继续' : '完成验证').height(38).fontSize(14)
                .backgroundColor($r('app.color.ld_accent')).onClick(() => this.openVerification())
            }
            if ((this.phase === 'error' || this.phase === 'unsupported') && !this.submittedIntent) {
              Button('重新检查').height(38).fontSize(14).backgroundColor($r('app.color.ld_accent')).onClick(() => this.reloadEditor())
            }
            if (this.submittedIntent && ['unknown', 'error', 'login', 'challenge'].includes(this.phase)) {
              Button('返回主题检查').height(44).onClick(() => this.onPublished())
              Button('确认未发布，继续编辑').height(38).fontSize(13).backgroundColor(Color.Transparent)
                .fontColor($r('app.color.text_secondary')).onClick(() => this.confirmResume())
            }
            if (this.phase === 'success') {
              Button('返回查看').height(44).onClick(() => this.onPublished())
            } else if (!this.draftReadFailed) {
              if (this.titleRequired) {
                TextInput({ text: this.subject, placeholder: '主题标题' }).height(48).maxLength(this.subjectLimit)
                  .fontSize(17).fontWeight(FontWeight.Medium).backgroundColor($r('app.color.surface_card'))
                  .borderRadius(CARD_RADIUS).enabled(!this.submittedIntent)
                  .onChange((text: string) => { this.subject = text; this.scheduleSave(); })
              }
              ForEach(this.choices, (choice: SiteComposerChoice) => {
                Column({ space: 6 }) {
                  Text(choice.title + (choice.required ? ' · 必选' : '')).fontSize(13).fontColor($r('app.color.text_secondary'))
                    .width('100%')
                  Select(choice.options.map((option: SiteComposerOption): SelectOption => ({ value: option.label })))
                    .selected(choice.options.findIndex((option: SiteComposerOption) => option.value === this.selectionValue(choice.name)))
                    .value(this.choiceLabel(choice)).width('100%').enabled(!this.submittedIntent)
                    .onSelect((index: number) => {
                      if (index >= 0 && index < choice.options.length) this.selectChoice(choice.name, choice.options[index].value);
                    })
                }.width('100%').padding(CARD_PADDING).backgroundColor($r('app.color.surface_card')).borderRadius(CARD_RADIUS)
              }, (choice: SiteComposerChoice) => choice.name + JSON.stringify(choice.options))
              TextArea({ text: this.message, placeholder: '输入正文…' }).layoutWeight(1).width('100%')
                .fontSize(16).maxLength(this.messageLimit).backgroundColor($r('app.color.surface_card'))
                .borderRadius(CARD_RADIUS).padding(CARD_PADDING).enabled(!this.submittedIntent)
                .onChange((text: string) => { this.message = text; this.scheduleSave(); })
              Row() {
                Text(this.draftHint).fontSize(12)
                  .fontColor(this.draftFailed ? $r('app.color.warning') : $r('app.color.text_faint')).layoutWeight(1)
                if (this.draftFailed) {
                  Button('重试保存').fontSize(12).height(32).backgroundColor(Color.Transparent)
                    .fontColor($r('app.color.ld_accent')).onClick(() => this.saveDraft())
                }
                Text(`${this.message.length} / ${this.messageLimit}`).fontSize(12).fontColor($r('app.color.text_faint'))
              }.width('100%')
            }
          }.width('100%').height('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN, top: CARD_GAP, bottom: CARD_PADDING })
            .backgroundColor($r('app.color.page_bg_gray'))
        }
      }.width('100%').layoutWeight(1)
    }.width('100%').height('100%').padding({ top: this.top, bottom: this.bottom })
      .backgroundColor($r('app.color.page_bg_gray'))
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  private context(): common.Context { return this.getUIContext().getHostContext() as common.Context; }

  private restoreDraft(): boolean {
    try {
      const draft: SiteDraft = SiteDraftPrefs.read(this.context(), this.url);
      this.subject = draft.subject;
      this.message = draft.message;
      this.selections = draft.choices ?? [];
      this.choices = [];
      this.formRevision = 0;
      this.titleRequired = /[?&]action=(?:newtopic|newthread)(?:&|$)/.test(this.url);
      this.pendingUrl = this.url;
      this.submittedIntent = draft.submissionPending === true;
      this.restoredSubmission = this.submittedIntent;
      this.draftReadFailed = false;
      this.draftHint = draft.subject || draft.message || draft.choices?.length ? '已恢复本机草稿' : '草稿保存在本机';
      this.phase = this.restoredSubmission ? 'unknown' : 'loading';
      this.hint = this.restoredSubmission ? '上次发送结果未确认，请先返回主题检查，避免重复发布' : '正在检查发帖权限';
      return true;
    } catch (_) {
      this.draftReadFailed = true;
      this.phase = 'draft-error';
      this.hint = '本机草稿暂时无法读取，已保留原稿。请重试读取或返回。';
      return false;
    }
  }

  private retryDraftRead(): void {
    if (!this.active || !this.draftReadFailed) return;
    if (this.restoreDraft() && !this.restoredSubmission) this.reloadEditor();
  }

  private selectionValue(name: string): string {
    return this.selections.find((selection: SiteComposerSelection) => selection.name === name)?.value ?? '';
  }

  private choiceLabel(choice: SiteComposerChoice): string {
    return choice.options.find((option: SiteComposerOption) => option.value === this.selectionValue(choice.name))?.label ?? '请选择';
  }

  private choicesComplete(): boolean {
    return this.choices.every((choice: SiteComposerChoice) => !choice.required ||
      choice.options.some((option: SiteComposerOption) => option.value === this.selectionValue(choice.name)));
  }

  private selectChoice(name: string, value: string): void {
    if (this.draftReadFailed || this.submittedIntent) return;
    const choice: SiteComposerChoice | undefined = this.choices.find((item: SiteComposerChoice) => item.name === name);
    if (!choice || !choice.options.some((option: SiteComposerOption) => option.value === value)) return;
    this.selections = [...this.selections.filter((item: SiteComposerSelection) => item.name !== name), { name, value }];
    this.scheduleSave();
  }

  private applyChoices(choices: SiteComposerChoice[], revision: number): void {
    if (!Array.isArray(choices) || choices.length > 1 || choices.some((choice: SiteComposerChoice) =>
      !choice || choice.name !== 'typeid' || choice.title !== '主题分类' || choice.required !== true ||
      !Array.isArray(choice.options) || !choice.options.length || choice.options.length > 100 ||
      choice.options.some((option: SiteComposerOption) => !option || typeof option.value !== 'string' ||
        !/^[1-9]\d{0,9}$/.test(option.value) || typeof option.label !== 'string' || !option.label || option.label.length > 80))) {
      throw new Error('Invalid category contract');
    }
    this.choices = choices;
    this.formRevision = Number.isInteger(revision) && revision > 0 ? revision : 0;
    this.selections = this.selections.filter((selection: SiteComposerSelection) => this.choices.some((choice: SiteComposerChoice) =>
      choice.name === selection.name && choice.options.some((option: SiteComposerOption) => option.value === selection.value)));
  }

  private parse(raw: string): ComposerStatus {
    let value: Object = JSON.parse(raw) as Object;
    if (typeof value === 'string') value = JSON.parse(value as string) as Object;
    return value as ComposerStatus;
  }

  private inspectDocument(final: boolean = true, inspectAccessGate: boolean = false): void {
    if (!this.active || this.draftReadFailed || (this.terminalDocumentError && !inspectAccessGate) || this.restoredSubmission) return;
    let documentUrl: string = '';
    try { documentUrl = this.controller.getUrl(); } catch (_) { this.scheduleProbe(); return; }
    if (!this.matchesDocument(documentUrl)) return;
    clearTimeout(this.probeTimer);
    const token: number = this.generation;
    const serial: number = ++this.inspectSerial;
    const sent: boolean = this.submittedIntent;
    this.controller.runJavaScript(sent ? createSiteComposerResultScript() : createSiteComposerInspectScript())
      .then((raw: string) => {
        if (!this.active || this.draftReadFailed || (this.terminalDocumentError && !inspectAccessGate) || token !== this.generation || serial !== this.inspectSerial ||
          sent !== this.submittedIntent || documentUrl !== this.controller.getUrl()) return;
        const status: ComposerStatus = this.parse(raw);
        if (this.terminalDocumentError) {
          if (!inspectAccessGate || sent || !['login', 'challenge'].includes(status.state)) return;
          this.terminalDocumentError = false;
        }
        if (sent) {
          if (status.state === 'unknown') {
            if (this.phase === 'submitting') this.scheduleResultCheck();
            return;
          }
          clearTimeout(this.timeout);
          clearTimeout(this.resultTimer);
          this.phase = ['success', 'error', 'login', 'challenge'].includes(status.state) ? status.state : 'unknown';
          this.hint = status.state === 'success' ? '站点已确认发布成功' :
            (status.reason || '请求已发送，尚未确认发布结果。请返回主题检查，避免重复发布。');
          if (this.phase === 'success') {
            clearTimeout(this.saveTimer);
            this.saveSerial++;
            this.clearPublishedDraft();
          }
          return;
        }
        if (status.state === 'loading' || (!final && status.state === 'unsupported')) {
          this.scheduleProbe();
          return;
        }
        clearTimeout(this.timeout);
        this.phase = ['ready', 'login', 'challenge', 'unsupported'].includes(status.state) ? status.state : 'unsupported';
        this.hint = status.reason || (this.phase === 'ready' ? '编辑完成后点发布' : '此页面暂不能使用原生编辑');
        this.expectedUrl = status.url || '';
        if (this.phase === 'ready') {
          this.applyChoices(status.choices ?? [], status.formRevision ?? 0);
          this.titleRequired = status.titleRequired === true;
          this.subjectLimit = Math.min(500, Math.max(1, status.subjectMaxLength || 120));
          this.messageLimit = Math.min(100000, Math.max(1, status.messageMaxLength || 20000));
        }
      }).catch(() => {
        if (!this.active || token !== this.generation || serial !== this.inspectSerial || sent !== this.submittedIntent) return;
        if (inspectAccessGate) return;
        if (!final && !sent) this.scheduleProbe();
        else this.failLoading('无法读取编辑器，请重新检查');
      });
  }

  private async submit(): Promise<void> {
    if (this.closing || this.draftReadFailed || this.phase !== 'ready' || !this.choicesComplete() || this.submittedIntent || !this.message.trim() ||
      (this.titleRequired && !this.subject.trim()) || this.message.length > this.messageLimit ||
      (this.titleRequired && this.subject.length > this.subjectLimit)) return;
    clearTimeout(this.saveTimer);
    clearTimeout(this.probeTimer);
    this.inspectSerial++;
    this.submittedIntent = true;
    this.phase = 'submitting';
    this.hint = '正在保存草稿并准备发送';
    const token: number = this.generation;
    const saved: boolean = await this.saveDraft();
    if (!this.active || token !== this.generation) return;
    if (!saved) {
      this.submittedIntent = false;
      this.phase = 'ready';
      this.hint = '草稿未能保存，尚未发送。请重试保存后发布。';
      return;
    }
    this.hint = '正在发送，请勿重复操作';
    this.armTimeout();
    this.controller.runJavaScript(createSiteComposerSubmitScript(this.expectedUrl, this.subject, this.message, this.selections, this.choices, this.formRevision))
      .then((raw: string) => {
        if (!this.active || token !== this.generation) return;
        const status: ComposerStatus = this.parse(raw);
        if (status.state === 'unknown') {
          this.hint = '请求发送状态未确认，正在检查站点反馈，请勿重复发布';
          this.scheduleResultCheck();
          return;
        }
        if (status.submitted !== true) {
          this.submittedIntent = false;
          this.phase = status.state === 'error' ? 'ready' :
            (['login', 'challenge'].includes(status.state) ? status.state : 'unsupported');
          this.hint = status.reason || '未提交，请检查站点的发帖要求';
          clearTimeout(this.timeout);
          this.saveDraft();
        } else {
          this.scheduleResultCheck();
        }
      }).catch(() => { if (this.active && token === this.generation) this.failLoading(); });
  }

  private failLoading(reason: string = '加载失败，请重新检查'): void {
    if (!this.active || this.draftReadFailed || this.phase === 'success' || this.restoredSubmission) return;
    clearTimeout(this.timeout);
    clearTimeout(this.resultTimer);
    clearTimeout(this.probeTimer);
    this.inspectSerial++;
    this.terminalDocumentError = true;
    this.phase = this.submittedIntent ? 'unknown' : 'error';
    this.hint = this.submittedIntent ? '发送结果未确认，请返回主题检查，请勿重复发布。' : reason;
  }

  private armTimeout(): void {
    clearTimeout(this.timeout);
    const token: number = this.generation;
    this.timeout = setTimeout(() => {
      if (!this.active || token !== this.generation) return;
      if (this.submittedIntent) { this.failLoading(); return; }
      // Slow images must not prevent a complete form from becoming usable.
      this.inspectDocument();
      this.timeout = setTimeout(() => {
        if (this.active && token === this.generation && this.phase === 'loading') {
          this.failLoading('检查超时，暂未取得可用的发帖表单，请重新检查');
        }
      }, 1500);
    }, 20000);
  }

  private reloadEditor(): void {
    if (this.draftReadFailed || this.submittedIntent) return;
    this.showWeb = false;
    this.phase = 'loading';
    this.hint = '正在检查发帖权限';
    this.generation++;
    this.inspectSerial++;
    this.progressStage = 0;
    this.terminalDocumentError = false;
    this.pendingUrl = this.url;
    clearTimeout(this.resultTimer);
    clearTimeout(this.probeTimer);
    this.armTimeout();
    this.scheduleProbe();
    try { this.controller.loadUrl(this.url); } catch (_) { this.failLoading(); }
  }

  private async saveDraft(): Promise<boolean> {
    if (this.draftReadFailed) return false;
    if (this.phase === 'success') return true;
    const serial: number = ++this.saveSerial;
    this.draftHint = '正在保存草稿…';
    this.draftFailed = false;
    try {
      const draft: SiteDraft = { subject: this.subject, message: this.message };
      if (this.selections.length) draft.choices = this.selections.map((choice: SiteComposerSelection): SiteComposerSelection => ({ name: choice.name, value: choice.value }));
      if (this.submittedIntent) draft.submissionPending = true;
      await SiteDraftPrefs.save(this.context(), this.url, draft);
      if (serial === this.saveSerial && this.phase !== 'success') this.draftHint = '草稿已保存到本机';
      return true;
    } catch (_) {
      if (serial === this.saveSerial && this.phase !== 'success') {
        this.draftHint = '草稿保存失败，请重试'; this.draftFailed = true;
      }
      return false;
    }
  }

  private scheduleSave(): void {
    if (this.draftReadFailed) return;
    clearTimeout(this.saveTimer);
    this.saveSerial++;
    this.draftHint = '草稿待保存';
    this.saveTimer = setTimeout(() => { this.saveTimer = -1; this.saveDraft(); }, 600);
  }

  private scheduleResultCheck(): void {
    clearTimeout(this.resultTimer);
    const token: number = this.generation;
    this.resultTimer = setTimeout(() => {
      if (!this.active || token !== this.generation) return;
      this.resultTimer = -1;
      if (this.active && this.submittedIntent && this.phase === 'submitting') this.inspectDocument();
    }, 2000);
  }

  private openVerification(): void {
    if (this.draftReadFailed || this.submittedIntent) return;
    this.showWeb = true;
    if (this.phase === 'login') {
      const origin: string = this.url.split('/').slice(0, 3).join('/');
      this.pendingUrl = origin + (origin.includes('52pojie.cn') ? '/member.php?mod=logging&action=login' : '/login.php');
      this.terminalDocumentError = false;
      try { this.controller.loadUrl(this.pendingUrl); }
      catch (_) { this.failLoading(); }
    }
  }

  private matchesDocument(url: string): boolean {
    if (!url || url === 'about:blank') return false;
    const origin: string = this.url.split('/').slice(0, 3).join('/');
    if (!url.startsWith(origin + '/')) return false;
    if (this.submittedIntent || !this.pendingUrl || url === this.pendingUrl) return true;
    try { return url === this.controller.getUrl() && this.controller.getOriginalUrl() === this.pendingUrl; }
    catch (_) { return false; }
  }

  private isCurrentRequest(request: WebResourceRequest): boolean {
    if (!this.active || !request || this.terminalDocumentError || this.restoredSubmission) return false;
    try { return request.isMainFrame() && this.matchesDocument(request.getRequestUrl()); }
    catch (_) { return false; }
  }

  private scheduleProbe(): void {
    clearTimeout(this.probeTimer);
    if (!this.active || this.submittedIntent || this.terminalDocumentError || this.phase !== 'loading') return;
    const token: number = this.generation;
    this.probeTimer = setTimeout(() => {
      if (!this.active || token !== this.generation) return;
      this.probeTimer = -1;
      if (this.phase === 'loading') this.inspectDocument(false);
    }, 1500);
  }

  private async clearPublishedDraft(): Promise<void> {
    if (this.draftReadFailed) return;
    try { await SiteDraftPrefs.save(this.context(), this.url, { subject: '', message: '' }); }
    catch (_) { if (this.phase === 'success') this.hint = '站点已确认发布成功，本机旧草稿暂未清除'; }
  }

  private async requestBack(): Promise<void> {
    if (!this.active || this.closing) return;
    this.closing = true;
    while (this.active) {
      clearTimeout(this.saveTimer);
      if (this.draftReadFailed || this.phase === 'success') { this.onBack(); return; }
      const pending: Promise<boolean> = this.saveDraft();
      const serial: number = this.saveSerial;
      const saved: boolean = await pending;
      if (!this.active) return;
      if (!saved) { this.closing = false; return; }
      // Input can change while flush is pending. Keep the editor until its newest snapshot is durable.
      if (serial === this.saveSerial) { this.onBack(); return; }
    }
  }

  private confirmResume(): void {
    this.getUIContext().showAlertDialog({
      title: '确认这条内容尚未发布',
      message: '请先到主题检查。如果上次已发布，再次发送会产生重复内容。继续编辑会解除本次发送保护。',
      primaryButton: { value: '先去检查', action: () => this.onPublished() },
      secondaryButton: { value: '确认未发布', action: () => this.resumeEditing() }
    });
  }

  private async resumeEditing(): Promise<void> {
    if (!this.active || this.draftReadFailed || this.phase === 'submitting') return;
    this.submittedIntent = false;
    if (!await this.saveDraft()) { this.submittedIntent = true; return; }
    this.restoredSubmission = false;
    this.reloadEditor();
  }
}
