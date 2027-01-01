import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { PM_COMPOSE_BACK_TICK_KEY } from '../../common/constants/StorageKeys';
import { NewPrivateDraft } from '../../services/draft/NewPrivateDraft';
import { PrivateDraftReceiptStore, PrivateDraftStatus } from '../../services/draft/PrivateDraftReceiptStore';
import { NativeAccountContext, NativeAccountGrant } from '../../services/session/NativeAccountContext';
import { ComposerClient } from '../../services/network/MediaTransferClient';
import { ComposerPage } from './ComposerPage';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { CurrentSite } from '../../services/site/CurrentSite';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { normalizeMessageRecipients, User } from '../../models/User';
import { JsonNetworkClient, NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure } from '../../services/network/UserFacingError';
import { UserProfileService } from '../../services/user/UserProfileService';
import { CreateTopicOutcome, TopicService } from '../../services/topic/TopicService';
import { LoginGate } from '../../services/session/LoginGate';
import { ChoiceChip } from '../components/ChoiceChip';
import { showToast, TOAST_SHORT_MS } from '../../common/utils/Toast';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import {
  ImmersiveLightArea,
  requiresHdsComponentSafeArea,
  requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';

const USER_SEARCH_LIMIT: number = 8;
const SEARCH_DEBOUNCE_MS: number = 280;

interface PrivateMessageClient extends ComposerClient {
  downloadMedia(url: string): Promise<string>;
}

/**
 * 新建私信(支持多人)。
 *
 * 与个人主页的内联私信 composer 的关系:那条链路是「已经知道发给谁」的一对一快捷入口,
 * 收件人由页面决定;这里是「收件人自己填」的通用新建,支持多人。
 * 两者最终都走同一个 TopicService.createPrivateMessage(archetype=private_message),
 * 不另造发送协议。
 *
 * 收件人联想复用 /u/search/users(与全局搜索的用户页同一接口),但**不强制**从联想里选:
 * 手输一个完整用户名也能加 —— 联想接口对隐私设置敏感的用户可能查不到,强制选人会卡住正常发送。
 */
@Component
export struct PrivateMessageComposePage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private sysBottomInset: number = 0;
  @StorageProp(PM_COMPOSE_BACK_TICK_KEY) @Watch('onComposeBackTick') private backTick: number = 0;
  bridge: PrivateMessageClient | undefined = undefined;
  isArkWebReady: boolean = false;
  // 资料页的一对一编辑器固定 id 和用户名；消息中心允许手动增删收件人。
  initialRecipient: string = '';
  fixedRecipientId: number = 0;
  matchesRecipient: () => boolean = () => true;
  registerBack: (handler: () => void) => void = () => {};
  onBack: () => void = () => {};
  isRouteActive: () => boolean = () => true;

  @State private recipients: string[] = [];
  @State private recipientInput: string = '';
  @State private suggestions: User[] = [];
  @State private title: string = '';
  @State private body: string = '';
  @State private sending: boolean = false;
  @State private sent: boolean = false;
  @State private pendingReview: boolean = false;
  @State private editorExpired: boolean = false;
  @State private loading: boolean = true;
  @State private status: PrivateDraftStatus = 'unavailable';
  @State private unsaved: boolean = false;
  private owner?: NativeAccountGrant;
  private draft?: NewPrivateDraft;
  private dialogSeq: number = 0;
  private editorSeq: number = 0;
  private unsubscribeOwner?: () => void;
  private unsubscribeEditorSession?: () => void = undefined;
  private pageActive: boolean = false;
  private pageEpoch: number = 0;
  private sessionVersion: number = -1;
  private siteEpoch: number = -1;
  private searchTimer: number = -1;
  // 联想请求序号:丢弃过期响应(边打字边搜,后发先至会把旧结果盖上来)。
  private searchSeq: number = 0;

  private unsubscribeAudience?: () => void;

  aboutToAppear(): void {
    if (this.bridge?.bindAudience) this.bridge = this.bridge.bindAudience() as PrivateMessageClient;
    this.pageActive = true;
    this.pageEpoch++;
    this.sessionVersion = SessionEventBus.getCurrentVersion();
    this.siteEpoch = CurrentSite.epoch;
    this.editorExpired = false;
    this.loading = true;
    this.owner = NativeAccountContext.get();
    this.registerBack(() => this.requestBack());
    if (!this.owner || !this.isPageCurrent(this.pageEpoch)) {
      this.expire();
      return;
    }
    this.unsubscribeOwner = NativeAccountContext.subscribe(() => this.expire());
    this.unsubscribeAudience = this.bridge?.watchAudience?.(() => this.expire());
    this.unsubscribeEditorSession = SessionEventBus.subscribe(() => this.expire());
    this.restore(this.pageEpoch, this.owner);
  }

  private async restore(epoch: number, owner: NativeAccountGrant): Promise<void> {
    const context = this.getUIContext().getHostContext();
    const draft = context ? await NewPrivateDraft.open(context, owner, this.initialRecipient.trim(), this.fixedRecipientId) : undefined;
    if (!this.pageActive || this.pageEpoch !== epoch) return;
    // 搜索可临时遮住本页；只读恢复只核验实例和身份。编辑、发送和退出仍须在前台栈顶。
    if (!this.isPageCurrent(epoch)) {
      this.expire();
      return;
    }
    this.loading = false;
    if (!draft || draft.status() === 'unavailable') return;
    this.draft = draft;
    const input = draft.snapshot();
    this.recipients = input.recipients;
    this.recipientInput = input.input;
    this.title = input.title;
    this.body = input.body;
    this.status = draft.status();
    this.editorSeq++;
  }

  private expire(): void {
    this.editorExpired = true;
    this.pageEpoch++;
    this.searchSeq++;
    this.dialogSeq++;
    this.editorSeq++;
    this.clearSearchTimer();
    this.draft = undefined;
    this.owner = undefined;
    this.recipients = [];
    this.recipientInput = '';
    this.suggestions = [];
    this.title = '';
    this.body = '';
    this.status = 'unavailable';
    this.unsaved = false;
    this.sending = false;
    this.sent = false;
    this.pendingReview = false;
  }

  private editable(): boolean {
    return this.status === 'ready' && !this.sent && !this.sending && this.isPageCurrent(this.pageEpoch) && this.isRouteActive();
  }

  private save(): boolean {
    if (!this.draft || !this.editable()) return false;
    this.dialogSeq++;
    const saved = this.draft.save({ recipients: this.recipients.slice(), input: this.recipientInput,
      title: this.title, body: this.body });
    if (!saved && !this.unsaved) {
      showToast(this.getUIContext(), '本机草稿已变化或无法保存，请先保留正文', 3000);
    }
    this.unsaved = !saved;
    return saved;
  }

  private changeText(title: string, body: string): void {
    if (!this.editable()) return;
    this.title = title;
    this.body = body;
    this.save();
  }

  aboutToDisappear(): void {
    if (!this.pageActive) return;
    this.pageActive = false;
    this.unsubscribeOwner?.();
    this.unsubscribeOwner = undefined;
    this.unsubscribeAudience?.();
    this.unsubscribeAudience = undefined;
    this.unsubscribeEditorSession?.();
    this.unsubscribeEditorSession = undefined;
    this.expire();
  }

  private isPageCurrent(epoch: number): boolean {
    return this.pageActive && !this.editorExpired && epoch === this.pageEpoch &&
      this.sessionVersion === SessionEventBus.getCurrentVersion() && CurrentSite.isCurrentEpoch(this.siteEpoch) &&
      this.owner?.owns() === true && this.bridge?.audienceCurrent?.() !== false && this.matchesRecipient();
  }

  private goBack(): void {
    if (!this.pageActive || !this.isRouteActive()) return;
    this.aboutToDisappear();
    this.onBack();
  }

  private onComposeBackTick(): void {
    if (!this.fixedRecipientId) this.requestBack();
  }

  private requestBack(): void {
    if (!this.pageActive || !this.isRouteActive()) return;
    const draft = this.draft;
    if (!draft || !this.editable() || (!draft.changed && !this.unsaved)) {
      this.goBack();
      return;
    }
    const seq = ++this.dialogSeq;
    const active = (): boolean => seq === this.dialogSeq && this.editable() && this.draft === draft;
    this.getUIContext().showAlertDialog({
      title: '退出私信编辑？',
      message: this.unsaved ? '最近修改还未保存。放弃只会丢弃未保存的输入。' : '保留后，可从同一入口继续编辑。放弃会删除这份本机草稿。',
      alignment: DialogAlignment.Center,
      buttons: [
        { value: '继续编辑', action: () => { if (active()) this.dialogSeq++; } },
        { value: '保留在本机', action: () => {
          if (!active()) return;
          if (this.save()) this.goBack();
          else showToast(this.getUIContext(), '未能保存，请先保留正文', 2500);
        } },
        { value: '放弃修改', fontColor: $r('app.color.ld_danger'), action: () => {
          if (!active()) return;
          this.dialogSeq++;
          if (this.unsaved || draft.discard()) this.goBack();
          else showToast(this.getUIContext(), '本机草稿已变化或无法删除，请重新核对', 2500);
        } }
      ]
    });
  }

  private clearSearchTimer(): void {
    if (this.searchTimer >= 0) {
      clearTimeout(this.searchTimer);
      this.searchTimer = -1;
    }
  }

  private addRecipient(username: string): void {
    if (this.fixedRecipientId || !this.editable()) return;
    this.clearSearchTimer();
    this.searchSeq++;
    this.suggestions = [];
    const name: string = username.trim().replace(/^@/, '');
    if (name.length === 0) {
      return;
    }
    const next = normalizeMessageRecipients(this.recipients.concat([name]));
    if (next.length === 0) {
      showToast(this.getUIContext(), '请逐个添加站内用户名', TOAST_SHORT_MS);
      return;
    }
    this.recipients = next;
    this.recipientInput = '';
    this.suggestions = [];
    this.save();
  }

  private removeRecipient(username: string): void {
    if (this.fixedRecipientId || !this.editable()) return;
    const next: string[] = [];
    for (let index: number = 0; index < this.recipients.length; index++) {
      if (this.recipients[index] !== username) {
        next.push(this.recipients[index]);
      }
    }
    this.recipients = next;
    this.save();
  }

  private onRecipientInputChanged(value: string): void {
    if (this.fixedRecipientId || !this.editable()) return;
    this.recipientInput = value;
    this.save();
    this.searchSeq++;
    this.suggestions = [];
    this.clearSearchTimer();
    const term: string = value.trim().replace(/^@/, '');
    if (term.length === 0 || !this.isPageCurrent(this.pageEpoch) || !this.isRouteActive()) {
      this.suggestions = [];
      return;
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = -1;
      this.searchUsers(term);
    }, SEARCH_DEBOUNCE_MS);
  }

  private async searchUsers(term: string): Promise<void> {
    const bridge: JsonNetworkClient | undefined = this.bridge;
    const epoch: number = this.pageEpoch;
    if (bridge === undefined || this.fixedRecipientId || !this.editable()) {
      return;
    }
    const seq: number = ++this.searchSeq;
    try {
      const result: NetworkResult<User[]> =
        await new UserProfileService(bridge).searchUsers(term, USER_SEARCH_LIMIT);
      if (!this.isPageCurrent(epoch) || !this.isRouteActive() || seq !== this.searchSeq) {
        return;
      }
      // 手输完整用户名仍可添加；联想失败不打断输入。
      this.suggestions = result.success && result.data !== undefined ? result.data : [];
    } catch (_) {
      if (this.isPageCurrent(epoch) && this.isRouteActive() && seq === this.searchSeq) {
        this.suggestions = [];
      }
    }
  }

  private async send(): Promise<void> {
    if (this.fixedRecipientId || !this.editable()) return;
    if (await this.submit(0, 0)) this.goBack();
  }

  private async submit(typingMs: number, composerMs: number): Promise<boolean> {
    const epoch = this.pageEpoch;
    const draft = this.draft;
    const bridge = this.bridge;
    if (!draft || !this.editable() || !LoginGate.ensureLoggedIn()) return false;
    if (!bridge) {
      showToast(this.getUIContext(), '正在准备请求环境，请稍后重试', TOAST_SHORT_MS);
      return false;
    }
    if (this.recipientInput.trim()) {
      showToast(this.getUIContext(), '请先添加输入框中的收件人，或清空输入框', TOAST_SHORT_MS);
      return false;
    }
    if (!this.recipients.length || !this.body.trim()) {
      showToast(this.getUIContext(), this.recipients.length ? '写点内容再发送' : '请先添加收件人', TOAST_SHORT_MS);
      return false;
    }
    if (!this.save() || !draft.begin()) {
      showToast(this.getUIContext(), '草稿已变化或本机保存失败，未发送，请重新核对', 2500);
      return false;
    }
    this.sending = true;
    this.clearSearchTimer();
    this.searchSeq++;
    this.suggestions = [];
    let result: NetworkResult<CreateTopicOutcome> | undefined = undefined;
    try {
      result = await new TopicService(bridge).createPrivateMessage(this.recipients.slice(), this.body.trim(),
        this.title.trim(), typingMs, composerMs);
    } catch (_) { /* 没收到回执不能推断为未发送。 */ }
    const id = result?.data?.topicId ?? 0;
    const pending = result?.success === true && result.data?.pending === true;
    const sent = pending || (result?.success === true && Number.isSafeInteger(id) && id > 0);
    const rejected = !!result && !result.success && PrivateDraftReceiptStore.rejected(result.statusCode);
    draft.finish(sent ? (pending ? 'pending' : 'sent') : (rejected ? 'rejected' : 'checking'));
    if (!this.isPageCurrent(epoch) || this.draft !== draft) return false;
    this.sending = false;
    this.sent = sent;
    this.pendingReview = pending;
    this.status = sent ? (pending ? 'pending' : 'sent') : draft.status();
    if (!this.isRouteActive()) return false;
    if (!sent) {
      const message = rejected && result && this.status === 'ready' ? friendlyFailure(result, { subject: '私信', action: '发送' }) :
        '发送结果未能确认，请先核对私信列表，勿重复发送';
      showToast(this.getUIContext(), message, 3000);
      return false;
    }
    const receipt = pending ? '私信已提交，等待审核' : '私信已发送';
    showToast(this.getUIContext(), draft.changed ? `${receipt}，本机草稿未能清理，请勿重复发送` : receipt, 2500);
    return true;
  }

  private review(): void {
    const draft = this.draft;
    if (!draft || this.status !== 'checking' || !this.isPageCurrent(this.pageEpoch) || !this.isRouteActive()) return;
    const ticket = draft.review();
    if (!ticket) {
      showToast(this.getUIContext(), '发送状态已变化，请返回后重新打开', 2500);
      return;
    }
    const seq = ++this.dialogSeq;
    const confirm = (sent: boolean): void => {
      if (this.dialogSeq !== seq || this.draft !== draft || !this.isPageCurrent(this.pageEpoch) || !this.isRouteActive()) return;
      this.dialogSeq++;
      if (!draft.confirm(ticket, sent)) {
        showToast(this.getUIContext(), '本机记录已变化或无法更新，请重新核对', 2500);
      } else if (sent) {
        this.goBack();
      } else {
        this.editorSeq++;
        this.status = 'ready';
        showToast(this.getUIContext(), '已解除保护，如需发送请再次点击发送', 2500);
      }
    };
    this.getUIContext().showAlertDialog({
      title: '核对发送结果',
      message: '请先检查私信列表。确认未发送后可继续编辑，仍需手动发送。已发送或待审核只清理本机草稿。',
      alignment: DialogAlignment.Center,
      buttons: [
        { value: '取消', action: () => { if (seq === this.dialogSeq) this.dialogSeq++; } },
        { value: '已核对，未发送', action: () => confirm(false) },
        { value: '已发送或待审核', action: () => confirm(true) }
      ]
    });
  }

  private cleanup(): void {
    if (!this.isPageCurrent(this.pageEpoch) || !this.isRouteActive()) return;
    if (this.draft?.cleanup()) this.goBack();
    else showToast(this.getUIContext(), '本机草稿已变化或无法删除，请重新核对', 2500);
  }

  private async resolveMedia(seq: number, url: string): Promise<string> {
    if (!this.bridge || seq !== this.editorSeq || !this.editable()) throw new Error('私信编辑已结束');
    const file = await this.bridge.downloadMedia(url);
    if (seq !== this.editorSeq || !this.editable()) throw new Error('私信编辑已结束');
    return file;
  }

  @Builder
  private RichEditor(seq: number) {
    ComposerPage({
      bridge: this.bridge,
      isArkWebReady: this.isArkWebReady,
      headerTitle: '私信',
      placeholder: '写下想对 TA 说的话…',
      minChars: 1,
      composePrivateMessage: true,
      initialTitle: this.title,
      initialText: this.body,
      recipientUsernames: this.recipients.slice(),
      onResolveMedia: (url: string): Promise<string> => this.resolveMedia(seq, url),
      onPrivateDraftChange: (title: string, raw: string) => {
        if (seq === this.editorSeq) this.changeText(title, raw);
      },
      onBack: () => {
        if (seq === this.editorSeq) this.requestBack();
      },
      onSubmitPrivateMessage: (raw: string, typingMs: number, composerMs: number, title: string): Promise<boolean> => {
        if (seq !== this.editorSeq || this.body.trim() !== raw || this.title.trim() !== title) return Promise.resolve(false);
        return this.submit(typingMs, composerMs);
      }
    })
  }

  build() {
    if (this.fixedRecipientId > 0 && this.status === 'ready' && !this.editorExpired) {
      this.RichEditor(this.editorSeq)
    } else {
      this.NavigationPage()
    }
  }

  @Builder
  private NavigationPage() {
    HdsNavigation() {
      if (this.editorExpired) {
        Column() {
          Text('会话已更新，请返回后重新打开私信；如已发送，请先检查私信列表，勿重复发送。')
            .fontSize(14)
            .fontColor($r('app.color.text_secondary'))
          Button('返回')
            .margin({ top: 12 })
            .onClick(() => { this.goBack(); })
        }
        .width('100%')
        .padding(24)
      } else if (this.loading) {
        LoadingProgress()
      } else if (this.status !== 'ready') {
        this.ReadOnly()
      } else {
        this.Content()
      }
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle({ enableRefreshOffsetChange: false }),
      content: {
        title: {
          mainTitle: '新建私信'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.requestBack();
          }
        },
        menu: {
          value: [{
            content: {
              icon: $r('sys.symbol.paperplane'),
              label: '发送',
              isEnabled: this.status === 'ready' && !this.editorExpired && !this.sending && !this.sent,
              action: () => {
                this.send();
              }
            }
          }]
        }
      }
    })
    .titleMode(HdsNavigationTitleMode.MINI)
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
  }

  private statusText(): string {
    if (this.status === 'checking') return '上次发送结果未确认，请先检查私信列表，避免重复发送。';
    if (this.status === 'busy') return '正在发送这份私信，请稍后重新打开。';
    if (this.status === 'pending') return '私信已提交，等待审核。';
    if (this.status === 'sent') return '私信已发送。';
    return '无法安全读取本机私信草稿，请返回后重试。';
  }

  @Builder
  private ReadOnly() {
    Scroll() {
      Column({ space: 16 }) {
        Text(this.statusText()).fontSize(16).fontColor($r('app.color.text_primary')).width('100%')
        if (this.status === 'checking') {
          Button('核对发送结果').onClick(() => this.review())
        } else if ((this.status === 'sent' || this.status === 'pending') && this.draft?.changed) {
          Button('清理本机草稿').onClick(() => this.cleanup())
        }
        Button('返回').onClick(() => this.goBack())
        if (this.status !== 'unavailable') {
          Text(`发给 @${this.recipients.join('  @')}`).fontSize(14).fontColor($r('app.color.text_secondary'))
          if (this.title) {
            Text(this.title).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
          }
          Text(this.body).fontSize(15).fontColor($r('app.color.text_primary'))
        }
      }
      .width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 20, right: 20, top: immersiveTitleBarContentTopSpacer(this.sysTopInset) + 12,
        bottom: this.sysBottomInset + 24 })
    }.width('100%').height('100%').scrollBar(BarState.Off)
  }

  @Builder
  private Content() {
    Scroll() {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        // ===== 收件人 =====
        Column() {
          Text('收件人')
            .fontSize(12)
            .fontColor($r('app.color.text_faint'))
            .width('100%')

          if (this.recipients.length > 0) {
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(this.recipients, (name: string) => {
                ChoiceChip({
                  label: name,
                  removable: true,
                  compact: true,
                  onTap: () => {
                    this.removeRecipient(name);
                  }
                })
              }, (name: string) => `r${name}`)
            }
            .width('100%')
            .margin({ top: 6 })
          }

          Row() {
            TextInput({ text: this.recipientInput, placeholder: '用户名（可多人，逐个添加）' })
              .fontSize(15)
              .fontColor($r('app.color.text_primary'))
              .backgroundColor($r('app.color.surface_muted'))
              .borderRadius(10)
              .layoutWeight(1)
              .onChange((value: string) => {
                this.onRecipientInputChanged(value);
              })
              .onSubmit(() => {
                this.addRecipient(this.recipientInput);
              })
            Button('添加')
              .height(36)
              .fontSize(14)
              .fontColor(Color.White)
              .backgroundColor(this.accent.fill)
              .borderRadius(18)
              .margin({ left: 8 })
              .enabled(this.recipientInput.trim().length > 0)
              .onClick(() => {
                this.addRecipient(this.recipientInput);
              })
          }
          .width('100%')
          .margin({ top: 6 })

          // 联想结果:点一下加入。不强制从这里选 —— 手输完整用户名同样有效。
          if (this.suggestions.length > 0) {
            Column() {
              ForEach(this.suggestions, (user: User) => {
                Row() {
                  Text(user.displayName !== undefined && user.displayName.length > 0
                    ? `${user.displayName} (@${user.username})` : `@${user.username}`)
                    .fontSize(14)
                    .fontColor($r('app.color.text_primary'))
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1)
                  Text('添加')
                    .fontSize(12)
                    .fontColor(this.accent.color)
                }
                .width('100%')
                .padding({ top: 8, bottom: 8 })
                .onClick(() => {
                  this.addRecipient(user.username);
                })
              }, (user: User) => `s${user.id}_${user.username}`)
            }
            .width('100%')
            .margin({ top: 6 })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        .backgroundColor($r('app.color.card_bg'))
        .borderRadius(12)
        .margin({ left: 12, right: 12 })

        // ===== 标题(可选) =====
        TextInput({ text: this.title, placeholder: '标题（可选）' })
          .onChange((value: string) => this.changeText(value, this.body))
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.card_bg'))
          .borderRadius(12)
          .margin({ left: 12, right: 12, top: 10 })

        // ===== 正文 =====
        TextArea({ text: this.body, placeholder: '写点什么…' })
          .onChange((value: string) => this.changeText(this.title, value))
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .backgroundColor($r('app.color.card_bg'))
          .borderRadius(12)
          .height(240)
          .margin({ left: 12, right: 12, top: 10 })

        if (this.unsaved) {
          Text('最近修改未保存，请先保留正文。').fontSize(14).fontColor($r('app.color.ld_danger'))
            .margin({ top: 8, left: 16 })
        }

        Button(this.pendingReview ? '等待审核' : (this.sent ? '已发送' : (this.sending ? '发送中…' : '发送')))
          .width('calc(100% - 24vp)')
          .height(44)
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .borderRadius(22)
          .margin({ left: 12, right: 12, top: 14 })
          .enabled(!this.sending && !this.sent)
          .onClick(() => {
            this.send();
          })

        Row()
          .height(this.sysBottomInset + 24)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .enabled(!this.sending && !this.sent)
    }
    .width('100%')
    .height('100%')
    .scrollBar(BarState.Off)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
