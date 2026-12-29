import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { SessionEventBus } from '../../services/session/SessionEventBus';
import { CurrentSite } from '../../services/site/CurrentSite';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { ProfileEditableData, UserProfileDetail } from '../../models/UserProfile';
import { UserProfileService } from '../../services/user/UserProfileService';
import { UserProfileCache } from '../../services/user/UserProfileCache';
import { ComposerClient } from '../../services/network/MediaTransferClient';
import { UploadOutcome, UploadService } from '../../services/upload/UploadService';
import { NetworkResult } from '../../services/network/NetworkTypes';
import { friendlyFailure } from '../../services/network/UserFacingError';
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

/**
 * 个人资料编辑页:登录本人专用。字段 = Discourse 资料设置(姓名/头衔/网站/所在地/简介)。
 * 预填来自 user 顶层字段；资料和头像分别确认成功，回包只归属发起它的页面和会话。
 */
@Component
export struct ProfileEditPage {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  // 窗口常驻全屏布局:内容层自行避让状态栏(背景层已天然铺满整屏,含状态栏条)。
  @StorageProp(SYS_TOP_INSET_KEY) private sysTopInset: number = 0;
  bridge?: ComposerClient;
  username: string = '';
  onBack: () => void = () => {};
  // 保存成功后由 RootTabPage 接住:刷新会话/缓存,再 pop。
  onSaved: () => void = () => {};
  isRouteActive: () => boolean = () => true;

  @State private name: string = '';
  @State private title: string = '';
  @State private website: string = '';
  @State private location: string = '';
  @State private bioRaw: string = '';
  @State private loading: boolean = true;
  @State private loadFailed: boolean = false;
  @State private saving: boolean = false;
  // 当前头像模板({size} 占位),预填自 /u/{u}.json;换头像成功后改为真实直链。
  @State private avatarTemplate: string = '';
  // 本次会话新上传的头像 upload id；保存资料后独立 pick，0=未换头像。
  @State private avatarUploadId: number = 0;
  // 选图上传中(防重复点击 + 显示「上传中…」)。
  @State private avatarUploading: boolean = false;
  private scroller: Scroller = new Scroller();

  @State private editorExpired: boolean = false;
  private unsubscribeEditorSession?: () => void = undefined;
  private pageActive: boolean = false;
  private pageEpoch: number = 0;
  private sessionVersion: number = -1;
  private siteEpoch: number = -1;

  aboutToAppear(): void {
    this.pageActive = true;
    this.pageEpoch++;
    this.sessionVersion = SessionEventBus.getCurrentVersion();
    this.siteEpoch = CurrentSite.epoch;
    this.editorExpired = false;
    this.unsubscribeEditorSession?.();
    this.unsubscribeEditorSession = SessionEventBus.subscribe(() => {
      if (!this.pageActive) return;
      // 版本变化未必已确认同一账号，不自动重新绑定旧表单或重发未知结果。
      this.editorExpired = true;
      this.pageEpoch++;
    });
    this.loadEditable();
  }

  aboutToDisappear(): void {
    this.unsubscribeEditorSession?.();
    this.unsubscribeEditorSession = undefined;
    this.pageActive = false;
    this.pageEpoch++;
  }

  private isPageCurrent(epoch: number): boolean {
    return this.pageActive && !this.editorExpired && epoch === this.pageEpoch &&
      this.sessionVersion === SessionEventBus.getCurrentVersion() && CurrentSite.isCurrentEpoch(this.siteEpoch);
  }

  private isEditorCurrent(epoch: number): boolean {
    return this.isPageCurrent(epoch) && this.isRouteActive();
  }

  private goBack(): void {
    this.aboutToDisappear();
    this.onBack();
  }

  private canSave(): boolean {
    return this.isEditorCurrent(this.pageEpoch) && !this.loading && !this.loadFailed &&
      !this.saving && !this.avatarUploading;
  }

  private async loadEditable(): Promise<void> {
    if (!this.bridge) {
      this.loading = false;
      this.loadFailed = true;
      return;
    }
    if (!this.isEditorCurrent(this.pageEpoch) || this.saving || this.avatarUploading) {
      return;
    }
    const epoch: number = ++this.pageEpoch;
    this.loading = true;
    this.loadFailed = false;
    try {
      const result: NetworkResult<ProfileEditableData> =
        await new UserProfileService(this.bridge).getProfileEditable(this.username);
      if (!this.isEditorCurrent(epoch)) {
        return;
      }
      if (result.success && result.data) {
        const data: ProfileEditableData = result.data;
        this.name = data.name;
        this.title = data.title;
        this.website = data.website;
        this.location = data.location;
        this.bioRaw = data.bioRaw;
        this.avatarTemplate = data.avatarTemplate ? data.avatarTemplate : '';
        this.avatarUploadId = 0;
      } else {
        this.loadFailed = true;
        promptToast(this.getUIContext(), friendlyFailure(result, { subject: '资料', action: '加载' }), 2500);
      }
    } catch (_) {
      if (this.isEditorCurrent(epoch)) {
        this.loadFailed = true;
        promptToast(this.getUIContext(), '资料加载失败，请重试', 2500);
      }
    } finally {
      if (this.isPageCurrent(epoch)) {
        // 覆盖期间不接收表单数据；返回后必须明确重试，不能提交未预填的空值。
        if (!this.isRouteActive()) {
          this.loadFailed = true;
        }
        this.loading = false;
      }
    }
  }

  // 从打开系统选图开始即占用忙态，离页/换号后不得继续上传或改变预览。
  private async pickAvatar(): Promise<void> {
    if (!this.bridge || !this.canSave()) {
      return;
    }
    const epoch: number = this.pageEpoch;
    this.avatarUploading = true;
    try {
      const uploadService: UploadService = new UploadService(this.bridge);
      const uris: string[] = await uploadService.pickImages(1);
      if (!this.isEditorCurrent(epoch) || uris.length === 0) {
        return;
      }
      const outcome: UploadOutcome = await uploadService.uploadImageUri(uris[0]);
      if (!this.isEditorCurrent(epoch)) {
        return;
      }
      if (outcome.file && outcome.file.id > 0) {
        this.avatarUploadId = outcome.file.id;
        this.avatarTemplate = outcome.file.url;
      } else {
        promptToast(this.getUIContext(), outcome.error ? outcome.error : '图片上传失败', 2500);
      }
    } catch (_) {
      if (this.isEditorCurrent(epoch)) {
        promptToast(this.getUIContext(), '头像上传失败，请重试', 2500);
      }
    } finally {
      if (this.isPageCurrent(epoch)) {
        this.avatarUploading = false;
      }
    }
  }

  private async save(): Promise<void> {
    if (!this.bridge || !this.canSave()) {
      return;
    }
    const epoch: number = this.pageEpoch;
    const username: string = this.username;
    const avatarUploadId: number = this.avatarUploadId;
    this.saving = true;
    let profileSaved: boolean = false;
    let avatarSaved: boolean = avatarUploadId <= 0;
    try {
      const fields: ProfileEditableData = {
        name: this.name.trim(), title: this.title.trim(), website: this.website.trim(),
        location: this.location.trim(), bioRaw: this.bioRaw.trim(), username: username
      };
      const service: UserProfileService = new UserProfileService(this.bridge);
      const result: NetworkResult<boolean> = await service.updateProfile(username, fields);
      if (!this.isEditorCurrent(epoch)) {
        return;
      }
      if (!result.success || !result.data) {
        promptToast(this.getUIContext(), friendlyFailure(result, { subject: '资料', action: '保存' }), 2500);
        return;
      }
      profileSaved = true;
      if (avatarUploadId > 0) {
        const avatar: NetworkResult<boolean> = await service.pickUploadedAvatar(username, avatarUploadId);
        if (!this.isEditorCurrent(epoch)) {
          return;
        }
        avatarSaved = avatar.success && avatar.data === true;
        if (avatarSaved) {
          this.avatarUploadId = 0;
        }
      }
      // 保存忙态覆盖刷新，失败不把一次成功写入变成可重入的发送窗口。
      const fresh: NetworkResult<UserProfileDetail> = await service.getProfileDetail(username);
      if (!this.isEditorCurrent(epoch)) {
        return;
      }
      if (fresh.success && fresh.data) {
        UserProfileCache.setDetail(username, fresh.data);
      }
      if (!avatarSaved) {
        promptToast(this.getUIContext(), '资料已保存，但头像未能确认更新，请重试保存', 2500);
        return;
      }
      promptToast(this.getUIContext(), '资料已保存', 1500);
      // 同步失效，避免回调触发路由转场前再次保存/返回。
      this.aboutToDisappear();
      this.onSaved();
    } catch (_) {
      if (this.isEditorCurrent(epoch)) {
        promptToast(this.getUIContext(), profileSaved
          ? (avatarSaved ? '资料已保存，刷新失败，请重新打开查看' : '资料已保存，但头像未能确认更新，请重试保存')
          : '资料保存未能确认，请重新加载核对后再试', 2500);
      }
    } finally {
      if (this.isPageCurrent(epoch)) {
        this.saving = false;
      }
    }
  }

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
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_bg_gray'))
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private ScrollableContent() {
    Scroll(this.scroller) {
      Column() {
        Blank()
          .height(immersiveTitleBarContentTopSpacer(this.sysTopInset))

        if (this.editorExpired) {
          Column() {
            Text('会话已更新，请返回后重新打开资料编辑；如已保存，请先核对资料。')
              .fontSize(14)
              .fontColor($r('app.color.text_secondary'))
            Button('返回')
              .margin({ top: 12 })
              .onClick(() => { this.goBack(); })
          }
          .width('100%')
          .padding({ top: 60, bottom: 60 })
        } else if (this.loading) {
          Row() {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(this.accent.color)
            Text('正在加载资料…')
              .fontSize(13)
              .fontColor($r('app.color.text_secondary'))
              .margin({ left: 8 })
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 60, bottom: 60 })
        } else if (this.loadFailed) {
          Column() {
            Text('资料加载失败')
              .fontSize(15)
              .fontColor($r('app.color.text_primary'))
            Button('重试', { type: ButtonType.Normal })
              .fontSize(14)
              .fontColor(this.accent.color)
              .backgroundColor($r('app.color.surface_muted'))
              .borderRadius(18)
              .margin({ top: 12 })
              .onClick(() => {
                this.loadEditable();
              })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center)
          .padding({ top: 60, bottom: 60 })
        } else {
          this.FieldGroup()
          this.ActionRow()
        }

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

  // 字段卡片:每行 label + 输入框,行间发丝线。
  @Builder
  private AvatarRow() {
    Row() {
      Text('头像')
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .width(64)
      Row() {
        if (this.avatarTemplate.length > 0) {
          Image(this.avatarTemplate.includes('{size}') ? this.avatarTemplate.replace('{size}', '96') : this.avatarTemplate)
            .width(56)
            .height(56)
            .borderRadius(28)
            .backgroundColor($r('app.color.surface_muted'))
            .objectFit(ImageFit.Cover)
        } else {
          Circle()
            .width(56)
            .height(56)
            .fill($r('app.color.surface_muted'))
        }
        Text(this.avatarUploading ? '上传中…' : '更换头像')
          .fontSize(13)
          .fontColor(this.accent.color)
          .margin({ left: 12 })
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
      .onClick(() => {
        this.pickAvatar();
      })
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
  }

  @Builder
  private FieldGroup() {
    Column() {
      this.AvatarRow()
      this.HairlineInset()
      this.FieldRow('姓名', '昵称/显示名', this.name, (value: string) => { this.name = value; })
      this.HairlineInset()
      this.FieldRow('头衔', '如「活跃用户」', this.title, (value: string) => { this.title = value; })
      this.HairlineInset()
      this.FieldRow('网站', 'https://…', this.website, (value: string) => { this.website = value; })
      this.HairlineInset()
      this.FieldRow('所在地', '城市/地区', this.location, (value: string) => { this.location = value; })
      this.HairlineInset()

      // 简介:多行文本域。
      Row() {
        Text('简介')
          .fontSize(15)
          .fontColor($r('app.color.text_primary'))
          .width(64)
        TextArea({ text: $$this.bioRaw, placeholder: '一句话介绍自己(支持 Markdown)…' })
          .width('100%')
          .height(120)
          .backgroundColor($r('app.color.surface_muted'))
          .borderRadius(10)
          .fontSize(14)
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_tertiary'))
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 })
    }
    .cardStyle()
  }

  @Builder
  private FieldRow(label: string, placeholder: string, value: string, onChange: (value: string) => void) {
    Row() {
      Text(label)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .width(64)
      TextInput({ text: value, placeholder: placeholder })
        .layoutWeight(1)
        .backgroundColor(Color.Transparent)
        .fontSize(15)
        .fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_tertiary'))
        .padding({ left: 0, right: 8, top: 10, bottom: 10 })
        .onChange((newValue: string) => {
          onChange(newValue);
        })
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 6, bottom: 6 })
  }

  @Builder
  private ActionRow() {
    Button(this.saving ? '保存中…' : '保存资料', { type: ButtonType.Normal })
      .width('100%')
      .height(48)
      .fontSize(16)
      .fontWeight(FontWeight.Medium)
      .fontColor(Color.White)
      .backgroundColor(this.accent.fill)
      .borderRadius(24)
      .margin({ top: CARD_GAP + 4 })
      .enabled(this.canSave())
      .onClick(() => {
        this.save();
      })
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
          mainTitle: '编辑资料'
        },
        backIcon: {
          icon: $r('sys.symbol.chevron_left'),
          label: '返回',
          action: () => {
            this.goBack();
          }
        },
        menu: {
          value: [{
            content: {
              icon: $r('sys.symbol.checkmark'),
              label: '保存',
              isEnabled: this.canSave(),
              action: () => {
                this.save();
              }
            }
          }]
        }
      }
    })
    .bindToScrollable([this.scroller])
    .titleMode(HdsNavigationTitleMode.MINI)
    .mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%')
    .height('100%')
    .backgroundColor(Color.Transparent)
    .hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private HairlineInset() {
    Divider()
      .strokeWidth(0.5)
      .color($r('app.color.border'))
      .padding({ left: CARD_PADDING, right: CARD_PADDING })
  }
}
