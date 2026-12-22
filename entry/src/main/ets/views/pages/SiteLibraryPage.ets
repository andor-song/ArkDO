import { SiteAccountPageKind, SiteAccountPagePolicy, SiteAccountRoute } from '../../services/site/reader/SiteAccountPagePolicy';
import { ForumProvider } from '../../services/site/ForumProvider';
import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { TOPIC_LIST_TITLE_FONT_SIZE_KEY, TOPIC_LIST_TITLE_FONT_WEIGHT_KEY, TOPIC_LIST_LINE_HEIGHT_RATIO_KEY,
  TOPIC_LIST_ROW_PADDING_KEY, TITLE_FONT_SIZE_DEFAULT, TITLE_FONT_WEIGHT_DEFAULT, LINE_HEIGHT_RATIO_DEFAULT,
  ROW_PADDING_DEFAULT, clampTitleFontSize, normalizeTitleFontWeight, titleLineHeight, secondaryFontSize,
  clampRowPadding } from '../../common/theme/TopicListStylePrefs';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import { ImmersiveLightArea, requiresHdsComponentSafeArea, requiresHdsLayoutSafeAreaAvoidance } from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { SiteLibraryEntry, SiteLibraryPrefs } from '../../services/site/reader/SiteLibraryPrefs';
import { showToast as promptToast } from '../../common/utils/Toast';
import { SiteAccountSnapshot, SiteAccountStore } from '../../services/site/reader/SiteAccountStore';

@Component
export struct SiteLibraryPage {
  primaryRoot: boolean = false;
  baseUrl: string = '';
  siteName: string = '';
  onBack: () => void = () => {};
  onOpenSettings: () => void = () => {};
  onOpenDrafts: () => void = () => {};
  onOpenAccount: () => void = () => {};
  onOpenAccountSection: (route: SiteAccountRoute) => void = () => {};
  onRefreshAccount: () => void = () => {};
  onOpenPage: (url: string) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private top: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottom: number = 0;
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private listTitleSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_WEIGHT_KEY) private listTitleWeight: number = TITLE_FONT_WEIGHT_DEFAULT;
  @StorageProp(TOPIC_LIST_LINE_HEIGHT_RATIO_KEY) private listLineRatio: number = LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_ROW_PADDING_KEY) private listRowPadding: number = ROW_PADDING_DEFAULT;
  @State private saved: boolean = true;
  @State private entries: SiteLibraryEntry[] = [];
  @State private libraryQuery: string = '';
  @State private account: SiteAccountSnapshot = { state: 'unknown', name: '' };
  @State private savingLibrary: boolean = false;
  private active: boolean = false;
  private appearance: number = 0;
  private unsubscribeAccount?: () => void = undefined;
  private unsubscribeLibrary?: () => void = undefined;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.active = true;
    this.appearance++;
    this.savingLibrary = false;
    this.reload();
    this.unsubscribeLibrary?.();
    const appearance: number = this.appearance;
    this.unsubscribeLibrary = SiteLibraryPrefs.subscribe(this.baseUrl, () => {
      if (this.active && appearance === this.appearance) this.reload();
    });
    this.unsubscribeAccount = SiteAccountStore.subscribe(this.baseUrl, (snapshot: SiteAccountSnapshot) => { this.account = snapshot; });
  }

  aboutToDisappear(): void {
    this.active = false;
    this.appearance++;
    this.unsubscribeLibrary?.();
    this.unsubscribeLibrary = undefined;
    this.unsubscribeAccount?.();
  }

  build() {
    Stack() {
      Scroll(this.scroller) {
        Column({ space: CARD_GAP }) {
          this.AccountCard()
          this.AccountSections()
          Column({ space: CARD_GAP }) {
            Row({ space: 4 }) {
              this.LibraryTab('本机收藏', true)
              this.LibraryTab('最近浏览', false)
            }.width('100%').padding(4).borderRadius(12).backgroundColor($r('app.color.surface_muted'))
            if (this.entries.length > 0 || this.libraryQuery.length > 0) this.LibrarySearch()
            if (this.entries.length === 0 && this.libraryQuery.trim().length === 0) {
              this.EmptyLibrary()
            } else {
              Row() {
                Text(this.libraryQuery.trim().length > 0 ? '搜索结果' : (this.saved ? '已收藏的内容' : '最近阅读的内容'))
                  .fontSize(13).fontColor($r('app.color.text_secondary')).layoutWeight(1)
                Text(this.libraryQuery.trim().length > 0 ? `${this.visibleEntries().length} / ${this.entries.length} 条` : `${this.entries.length} 条`)
                  .fontSize(12).fontColor($r('app.color.text_faint'))
              }.width('100%').padding({ left: 4, right: 4 })
              if (this.visibleEntries().length === 0) {
                this.EmptySearch()
              } else {
                Column() {
                  ForEach(this.visibleEntries(), (entry: SiteLibraryEntry, index: number) => {
                    if (index > 0) { Divider().color($r('app.color.border')).padding({ left: CARD_PADDING, right: CARD_PADDING }) }
                    this.LibraryEntry(entry)
                  }, (entry: SiteLibraryEntry, index: number) => `${this.saved}_${index}_${entry.url}_${entry.time}_${entry.title}`)
                }.width('100%').borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card')).clip(true)
              }
              if (!this.saved && this.entries.length > 0 && this.libraryQuery.trim().length === 0) {
                Button('清空浏览记录').height(40).fontSize(13).backgroundColor(Color.Transparent)
                  .fontColor($r('app.color.text_secondary')).enabled(!this.savingLibrary).onClick(() => this.confirmClearHistory())
              }
            }
          }.width('100%').margin({ top: 4 })
        }.width('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN,
          top: immersiveTitleBarContentTopSpacer(this.top), bottom: this.bottom + 24 + (this.primaryRoot ? 64 : 0) })
      }.height('100%').width('100%').scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring).align(Alignment.Top)
      this.TitleBar()
    }.width('100%').height('100%').backgroundColor($r('app.color.page_bg_gray'))
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }

  @Builder
  private TitleBar() {
    HdsNavigation() { Column().width('100%').height('100%') }
      .titleBar({
        avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
        enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
        style: buildImmersiveTitleBarStyle(),
        content: {
          title: { mainTitle: '我的' },
          backIcon: { icon: $r('sys.symbol.chevron_left'), label: '返回', action: () => this.onBack() },
          menu: { value: [{ content: {
            icon: $r('sys.symbol.gearshape'), label: '设置', isEnabled: true, action: () => this.onOpenSettings()
          } }] }
        }
      })
      .bindToScrollable([this.scroller]).titleMode(HdsNavigationTitleMode.MINI).mode(NavigationMode.Stack)
      .hideBackButton(this.primaryRoot)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
      .width('100%').height('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private AccountCard() {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 14 }) {
        Column() {
          SymbolGlyph($r('sys.symbol.person')).fontSize(25).fontColor([$r('app.color.text_secondary')])
        }.width(50).height(50).justifyContent(FlexAlign.Center).borderRadius(25).backgroundColor($r('app.color.surface_muted'))
        Column({ space: 5 }) {
          Text(this.account.state === 'signedIn' ? this.account.name : this.siteName).fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
          Text(this.account.state === 'signedIn' ? `${this.siteName} · 已登录` :
            (this.account.state === 'guest' ? '尚未登录，点此登录本站' : '点此登录或确认本站账号'))
            .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        SymbolGlyph(this.account.state === 'signedIn' ? $r('sys.symbol.arrow_clockwise') : $r('sys.symbol.chevron_right'))
          .fontSize(16).fontColor([$r('app.color.text_faint')])
      }.width('100%')
    }.width('100%').padding(CARD_PADDING).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
      .accessibilityText(this.account.state === 'signedIn' ? `${this.account.name}，刷新账号状态` : `${this.siteName}，登录本站`)
      .onClick(() => { if (this.account.state === 'signedIn') this.onRefreshAccount(); else this.onOpenAccount(); })
  }

  @Builder
  private AccountSections() {
    Column() {
      this.AccountSection('profile', '账号资料', this.account.uid ? '查看本站账号的公开资料' : '请先刷新并确认账号身份')
      Row() {
        if (ForumProvider.kind(this.baseUrl) === 'discuz') {
          this.AccountSection('topics', '我的主题', '查看本站已发表的主题', $r('sys.symbol.doc_text'))
          this.AccountSection('replies', '我的回复', '查看本站回复记录', $r('sys.symbol.message'))
        }
        this.AccountSection('favorites', '账号收藏', '保存在本站账号中的收藏', $r('sys.symbol.bookmark'))
        Button({ type: ButtonType.Normal }) {
          Column({ space: 7 }) {
            SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(24).fontColor([$r('app.color.text_primary')])
            Text('本机草稿').fontSize(12).fontColor($r('app.color.text_primary'))
          }.width('100%')
        }.layoutWeight(1).padding({ left: 2, right: 2, top: 14, bottom: 14 })
          .backgroundColor(Color.Transparent).borderRadius(12)
          .accessibilityText('本机草稿，继续编辑保存在本机的主题和回复').onClick(() => this.onOpenDrafts())
      }.width('100%').padding({ left: 8, right: 8 })
      if (ForumProvider.kind(this.baseUrl) === 'discuz') {
        this.AccountSection('notifications', '通知', this.account.notificationCount === undefined ?
          '打开后站点可能清除未读提醒' : `${this.account.notificationCount} 条提醒 · 打开后可能标为已读`)
      }
      this.AccountSection('messages', ForumProvider.kind(this.baseUrl) === 'tangpt' ? '站内消息' : '私信',
        ForumProvider.kind(this.baseUrl) === 'tangpt' ? '只读收件箱 · 打开详情可能标为已读' :
          (this.account.hasUnreadMessages ? '有新私信 · 打开后站点可能清除提醒' : '打开后站点可能清除私信提醒'))
    }.width('100%').padding({ bottom: 4 }).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card')).clip(true)
  }

  @Builder
  private AccountSection(kind: SiteAccountPageKind, title: string, description: string, icon: Resource | undefined = undefined) {
    if (icon) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 7 }) {
          SymbolGlyph(icon).fontSize(24).fontColor([$r('app.color.text_primary')])
          Text(title).fontSize(12).fontColor($r('app.color.text_primary'))
        }.width('100%')
      }.layoutWeight(1).padding({ left: 2, right: 2, top: 14, bottom: 14 })
        .backgroundColor(Color.Transparent).borderRadius(12)
        .enabled(this.accountSectionSupported(kind)).accessibilityText(`${title}，${description}`)
        .onClick(() => this.openAccountSection(kind))
    } else {
      Button({ type: ButtonType.Normal }) {
        Row({ space: 12 }) {
          SymbolGlyph(kind === 'profile' ? $r('sys.symbol.person') :
            (kind === 'notifications' ? $r('sys.symbol.bell') : $r('sys.symbol.envelope')))
            .fontSize(20).fontColor([$r('app.color.text_secondary')])
          if (kind === 'profile') {
            Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).layoutWeight(1)
            Text(this.account.uid ? '公开资料' : '待确认').fontSize(12).fontColor($r('app.color.text_faint'))
          } else {
            Column({ space: 3 }) {
              Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
              Text(description).fontSize(11).lineHeight(16).fontColor($r('app.color.text_secondary')).width('100%')
            }.alignItems(HorizontalAlign.Start).layoutWeight(1)
          }
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(13).fontColor([$r('app.color.text_faint')])
        }.width('100%')
      }.width('100%').padding({ left: CARD_PADDING, right: CARD_PADDING, top: 12, bottom: 12 }).backgroundColor(Color.Transparent)
        .enabled(this.accountSectionSupported(kind)).accessibilityText(`${title}，${description}`)
        .onClick(() => this.openAccountSection(kind))
    }
  }

  @Builder
  private LibraryTab(label: string, saved: boolean) {
    Button(label, { type: ButtonType.Normal }).layoutWeight(1).height(36).fontSize(14)
      .fontWeight(this.saved === saved ? FontWeight.Medium : FontWeight.Regular)
      .backgroundColor(this.saved === saved ? $r('app.color.surface_card') : Color.Transparent)
      .fontColor(this.saved === saved ? $r('app.color.ld_accent') : $r('app.color.text_secondary')).borderRadius(10)
      .onClick(() => { this.saved = saved; this.reload(); })
  }

  @Builder
  private LibrarySearch() {
    Row({ space: 8 }) {
      TextInput({ text: this.libraryQuery, placeholder: this.saved ? '搜索收藏标题或链接' : '搜索浏览标题或链接' })
        .layoutWeight(1).height(44).fontSize(14).maxLength(120)
        .backgroundColor($r('app.color.surface_card')).fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_faint')).borderRadius(12)
        .accessibilityText(this.saved ? '搜索本机收藏' : '搜索最近浏览')
        .onChange((value: string) => { this.libraryQuery = value; })
      if (this.libraryQuery.length > 0) {
        Button('清除').height(44).fontSize(13).backgroundColor(Color.Transparent)
          .fontColor($r('app.color.ld_accent')).accessibilityText('清除搜索条件')
          .onClick(() => { this.libraryQuery = ''; })
      }
    }.width('100%')
  }

  @Builder
  private EmptySearch() {
    Column({ space: 10 }) {
      Text('没有找到匹配内容').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      Text('试试标题中的其他词，也可以输入链接中的编号')
        .fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
      Button('查看全部').height(40).fontSize(13).backgroundColor(Color.Transparent)
        .fontColor($r('app.color.ld_accent')).onClick(() => { this.libraryQuery = ''; })
    }.width('100%').padding({ left: 24, right: 24, top: 24, bottom: 24 })
      .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private EmptyLibrary() {
    Column({ space: 10 }) {
      SymbolGlyph(this.saved ? $r('sys.symbol.bookmark') : $r('sys.symbol.clock'))
        .fontSize(30).fontColor([$r('app.color.text_faint')]).margin({ bottom: 4 })
      Text(this.saved ? '还没有收藏' : '还没有浏览记录').fontSize(16).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text(this.saved ? '阅读时点右上角更多，即可收藏当前内容' : '打开感兴趣的内容，下次可以在这里继续阅读')
        .fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
    }.width('100%').padding({ left: 24, right: 24, top: 24, bottom: 24 })
      .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  @Builder
  private LibraryEntry(entry: SiteLibraryEntry) {
    Row({ space: 8 }) {
      Column({ space: 6 }) {
        Text(entry.title).fontSize(clampTitleFontSize(this.listTitleSize))
          .lineHeight(titleLineHeight(this.listTitleSize, this.listLineRatio))
          .fontWeight(normalizeTitleFontWeight(this.listTitleWeight))
          .fontColor($r('app.color.text_primary')).width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(new Date(entry.time).toLocaleDateString()).fontSize(secondaryFontSize(this.listTitleSize))
          .fontColor($r('app.color.text_faint'))
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        .padding({ top: clampRowPadding(this.listRowPadding) + 7, bottom: clampRowPadding(this.listRowPadding) + 7 })
        .onClick(() => this.onOpenPage(entry.url))
      if (this.saved) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.bookmark_fill')).fontSize(18).fontColor([$r('app.color.ld_accent')])
        }.width(40).height(44).backgroundColor(Color.Transparent).accessibilityText('取消收藏')
          .enabled(!this.savingLibrary).onClick(() => this.removeSaved(entry))
      } else {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([$r('app.color.text_faint')])
        }.width(40).height(44).backgroundColor(Color.Transparent).accessibilityText(`删除浏览记录：${entry.title}`)
          .enabled(!this.savingLibrary).onClick(() => this.removeHistory(entry))
      }
    }.width('100%').padding({ left: CARD_PADDING, right: 10 })
  }

  private context(): common.Context { return this.getUIContext().getHostContext() as common.Context; }
  private accountSectionSupported(kind: SiteAccountPageKind): boolean {
    return ['profile','messages','favorites'].includes(kind) ||
      ForumProvider.kind(this.baseUrl) === 'discuz' && ['topics','replies','notifications'].includes(kind);
  }

  private accountRoute(kind: SiteAccountPageKind): SiteAccountRoute | undefined {
    if (this.account.state !== 'signedIn' || !this.account.uid || !/^[1-9]\d{0,9}$/.test(this.account.uid)) return undefined;
    const base: string = ForumProvider.normalize(this.baseUrl);
    const discuz: boolean = ForumProvider.kind(base) === 'discuz';
    let url: string = '';
    if (kind === 'profile') url = this.account.profileUrl ?? '';
    else if (kind === 'favorites') url = discuz ? `${base}/home.php?mod=space&do=favorite&type=thread` : `${base}/torrents.php?inclbookmarked=1&allsec=1&incldead=0`;
    else if (kind === 'messages') url = discuz ? `${base}/home.php?mod=space&do=pm` : `${base}/messages.php`;
    else if (kind === 'notifications' && discuz) url = `${base}/home.php?mod=space&do=notice`;
    else if ((kind === 'topics' || kind === 'replies') && discuz)
      url = `${base}/home.php?mod=space&uid=${this.account.uid}&do=thread&view=me&type=${kind === 'topics' ? 'thread' : 'reply'}&from=space`;
    return SiteAccountPagePolicy.classify(url)?.kind === kind ? { kind, url, explicit: true } : undefined;
  }

  private openAccountSection(kind: SiteAccountPageKind): void {
    if (!this.active) return;
    const route: SiteAccountRoute | undefined = this.accountRoute(kind);
    if (route) this.onOpenAccountSection(route);
    else if (this.accountSectionSupported(kind)) this.onOpenAccount();
  }

  private reload(): void { this.entries = SiteLibraryPrefs.read(this.context(), this.baseUrl, this.saved); }
  private visibleEntries(): SiteLibraryEntry[] { return SiteLibraryPrefs.search(this.entries, this.libraryQuery); }

  private async removeSaved(entry: SiteLibraryEntry): Promise<void> {
    if (!this.active || this.savingLibrary) return;
    this.savingLibrary = true;
    const appearance: number = this.appearance;
    try {
      await SiteLibraryPrefs.removeSaved(this.context(), this.baseUrl, entry.url);
      if (!this.active || appearance !== this.appearance) return;
      this.reload();
      promptToast(this.getUIContext(), '已取消收藏');
    } catch (_) {
      if (this.active && appearance === this.appearance) promptToast(this.getUIContext(), '收藏保存失败，请重试');
    } finally {
      if (this.active && appearance === this.appearance) this.savingLibrary = false;
    }
  }

  private async clearHistory(): Promise<void> {
    if (!this.active || this.savingLibrary) return;
    this.savingLibrary = true;
    const appearance: number = this.appearance;
    try {
      await SiteLibraryPrefs.clearHistory(this.context(), this.baseUrl);
      if (!this.active || appearance !== this.appearance) return;
      this.reload();
      promptToast(this.getUIContext(), '浏览记录已清空');
    } catch (_) {
      if (this.active && appearance === this.appearance) promptToast(this.getUIContext(), '浏览记录暂未清除，请重试');
    } finally {
      if (this.active && appearance === this.appearance) this.savingLibrary = false;
    }
  }

  private async removeHistory(entry: SiteLibraryEntry): Promise<void> {
    if (!this.active || this.savingLibrary) return;
    const appearance: number = this.appearance;
    this.savingLibrary = true;
    try {
      await SiteLibraryPrefs.removeHistory(this.context(), this.baseUrl, entry.url);
      if (!this.active || appearance !== this.appearance) return;
      this.reload();
      promptToast(this.getUIContext(), '已删除浏览记录');
    } catch (_) {
      if (this.active && appearance === this.appearance) promptToast(this.getUIContext(), '浏览记录暂未删除，请重试');
    } finally {
      if (this.active && appearance === this.appearance) this.savingLibrary = false;
    }
  }

  private confirmClearHistory(): void {
    if (!this.active || this.savingLibrary) return;
    this.getUIContext().showAlertDialog({ title: '清空最近浏览？', message: `仅清空${this.siteName}的本机浏览记录，收藏会保留。`,
      primaryButton: { value: '取消', action: () => {} },
      secondaryButton: { value: '清空', action: () => this.clearHistory() } });
  }
}
