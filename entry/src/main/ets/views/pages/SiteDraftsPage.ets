import { common } from '@kit.AbilityKit';
import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { SYS_TOP_INSET_KEY, SYS_BOTTOM_INSET_KEY } from '../../common/utils/ImmersiveWindow';
import { immersiveTitleBarContentTopSpacer } from '../../common/ui/ImmersiveTitleBarLayout';
import { ImmersiveLightArea, requiresHdsComponentSafeArea, requiresHdsLayoutSafeAreaAvoidance } from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import { SiteDraftEntry, SiteDraftPrefs } from '../../services/site/reader/SiteDraftPrefs';
import { showToast as promptToast } from '../../common/utils/Toast';

@Component
export struct SiteDraftsPage {
  baseUrl: string = '';
  @Prop siteName: string = '';
  onBack: () => void = () => {};
  onResume: (url: string, title: string, returnUrl: string) => void = () => {};
  onReloadReady: (handler: () => void) => void = () => {};
  @StorageProp(SYS_TOP_INSET_KEY) private top: number = 0;
  @StorageProp(SYS_BOTTOM_INSET_KEY) private bottom: number = 0;
  @State private entries: SiteDraftEntry[] = [];
  @State private loading: boolean = true;
  @State private loadFailed: boolean = false;
  @State private deletingUrl: string = '';
  private active: boolean = false;
  private generation: number = 0;
  private loadSerial: number = 0;
  private unsubscribe?: () => void = undefined;
  private scroller: Scroller = new Scroller();

  aboutToAppear(): void {
    this.unsubscribe?.();
    this.active = true;
    this.deletingUrl = '';
    const generation: number = ++this.generation;
    this.onReloadReady(() => { if (this.active && generation === this.generation) this.reload(); });
    this.unsubscribe = SiteDraftPrefs.subscribe(this.baseUrl, () => {
      if (this.active && generation === this.generation) this.reload();
    });
    this.reload();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.generation++;
    this.loadSerial++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  build() {
    Stack() {
      Scroll(this.scroller) {
        Column({ space: CARD_GAP }) {
          Text(`${this.siteName} · 仅保存在本机`).fontSize(13).fontColor($r('app.color.text_secondary'))
            .width('100%').padding({ left: 4, right: 4 })
          if (this.loading && this.entries.length === 0) {
            Column({ space: 12 }) {
              LoadingProgress().width(28).height(28).color($r('app.color.ld_accent'))
              Text('正在读取草稿…').fontSize(14).fontColor($r('app.color.text_secondary'))
            }.width('100%').padding(36).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
          } else if (this.loadFailed) {
            Column({ space: 12 }) {
              Text('草稿暂时无法读取').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
              Button('重试').height(38).fontSize(14).backgroundColor($r('app.color.ld_accent'))
                .onClick(() => this.reload())
            }.width('100%').padding(28).borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
          } else if (this.entries.length === 0) {
            Column({ space: 10 }) {
              SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(30).fontColor([$r('app.color.text_faint')])
                .margin({ bottom: 4 })
              Text('还没有草稿').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
              Text('没写完的主题和回复会保存在这里，随时可以继续编辑')
                .fontSize(13).lineHeight(21).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
            }.width('100%').padding({ left: 24, right: 24, top: 36, bottom: 36 })
              .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
          }
          ForEach(this.entries, (entry: SiteDraftEntry) => {
            this.DraftCard(entry)
          }, (entry: SiteDraftEntry) => `${entry.url}_${entry.version}`)
        }.width('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN,
          top: immersiveTitleBarContentTopSpacer(this.top), bottom: this.bottom + 24 })
      }.width('100%').height('100%').scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring).align(Alignment.Top)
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
          title: { mainTitle: this.entries.length > 0 ? `本机草稿 · ${this.entries.length}` : '本机草稿' },
          backIcon: { icon: $r('sys.symbol.chevron_left'), label: '返回', action: () => this.onBack() }
        }
      })
      .bindToScrollable([this.scroller]).titleMode(HdsNavigationTitleMode.MINI).mode(NavigationMode.Stack)
      .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
      .width('100%').height('100%').backgroundColor(Color.Transparent).hitTestBehavior(HitTestMode.Transparent)
  }

  @Builder
  private DraftCard(entry: SiteDraftEntry) {
    Column({ space: 10 }) {
      Column({ space: 8 }) {
        Text(entry.title).fontSize(16).lineHeight(24).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (entry.message.trim().length > 0) {
          Text(entry.message.replace(/\s+/g, ' ').slice(0, 240)).fontSize(14).lineHeight(22)
            .fontColor($r('app.color.text_secondary')).width('100%').maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        if (entry.submissionPending) {
          Text('发送结果待确认 · 请先检查主题').fontSize(12).lineHeight(20).fontColor($r('app.color.warning')).width('100%')
        }
      }.width('100%').alignItems(HorizontalAlign.Start).onClick(() => this.resume(entry))
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(entry.targetLabel).fontSize(12).fontColor($r('app.color.text_faint'))
          Text(entry.updatedAt > 0 ? new Date(entry.updatedAt).toLocaleString() : '较早保存的草稿')
            .fontSize(12).fontColor($r('app.color.text_faint'))
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        Button(entry.submissionPending ? '查看草稿' : '继续编辑').height(36).fontSize(13)
          .backgroundColor(Color.Transparent).fontColor($r('app.color.ld_accent')).enabled(this.deletingUrl.length === 0)
          .onClick(() => this.resume(entry))
        Button({ type: ButtonType.Circle }) {
          if (this.deletingUrl === entry.url) {
            LoadingProgress().width(18).height(18).color($r('app.color.text_secondary'))
          } else {
            SymbolGlyph($r('sys.symbol.trash')).fontSize(18).fontColor([$r('app.color.text_secondary')])
          }
        }.width(40).height(44).backgroundColor(Color.Transparent).accessibilityText('删除草稿')
          .enabled(this.deletingUrl.length === 0).onClick(() => this.confirmDelete(entry))
      }.width('100%')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(CARD_PADDING)
      .borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
  }

  private context(): common.Context { return this.getUIContext().getHostContext() as common.Context; }

  private async reload(): Promise<void> {
    if (!this.active) return;
    const generation: number = this.generation;
    const serial: number = ++this.loadSerial;
    this.loading = true;
    try {
      const entries: SiteDraftEntry[] = await SiteDraftPrefs.list(this.context(), this.baseUrl);
      if (!this.active || generation !== this.generation || serial !== this.loadSerial) return;
      this.entries = entries;
      this.loadFailed = false;
    } catch (_) {
      if (this.active && generation === this.generation && serial === this.loadSerial) this.loadFailed = true;
    } finally {
      if (this.active && generation === this.generation && serial === this.loadSerial) this.loading = false;
    }
  }

  private resume(entry: SiteDraftEntry): void {
    if (!this.active || this.deletingUrl.length > 0 || !this.entries.some(item => item.url === entry.url && item.version === entry.version)) return;
    const title: string = /(?:action=viewforum|mod=forumdisplay)(?:&|$)/.test(entry.returnUrl) ? '继续主题' : '继续回复';
    this.onResume(entry.url, title, entry.returnUrl);
  }

  private confirmDelete(entry: SiteDraftEntry): void {
    if (!this.active || this.deletingUrl.length > 0) return;
    const generation: number = this.generation;
    this.getUIContext().showAlertDialog({
      title: '删除这份草稿？',
      message: entry.submissionPending ?
        '这份草稿的发送结果尚未确认。删除只清除本机内容，防重复发布标记仍会保留；请先到主题核对。' :
        '删除后无法恢复，仅影响这份本机草稿。',
      primaryButton: { value: '保留', action: () => {} },
      secondaryButton: { value: '删除', fontColor: $r('app.color.ld_danger'), action: () => {
        if (this.active && generation === this.generation) this.remove(entry);
      } }
    });
  }

  private async remove(entry: SiteDraftEntry): Promise<void> {
    if (!this.active || this.deletingUrl.length > 0) return;
    const generation: number = this.generation;
    this.deletingUrl = entry.url;
    try {
      const removed: boolean = await SiteDraftPrefs.remove(this.context(), this.baseUrl, entry.url, entry.version);
      if (!this.active || generation !== this.generation) return;
      promptToast(this.getUIContext(), removed ? '草稿已删除' : '草稿已更新，请确认最新内容后重试');
      await this.reload();
    } catch (_) {
      if (this.active && generation === this.generation) promptToast(this.getUIContext(), '草稿未删除，请重试');
    } finally {
      if (this.active && generation === this.generation) this.deletingUrl = '';
    }
  }
}
