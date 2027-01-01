import { HdsNavigation, HdsNavigationTitleMode } from '@kit.UIDesignKit';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS, PAGE_MARGIN } from '../../common/theme/Metrics';
import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import {
  READING_BODY_FONT_SIZE_KEY, READING_FONT_SIZE_DEFAULT, READING_LINE_HEIGHT_RATIO_DEFAULT,
  READING_LINE_HEIGHT_RATIO_KEY, readingBodyLineHeight, readingHeadingFontSize, readingInlineCodeFontSize
} from '../../common/theme/ReadingFontSizePrefs';
import {
  ImmersiveLightArea, requiresHdsComponentSafeArea, requiresHdsLayoutSafeAreaAvoidance
} from '../../common/ui/ImmersiveLightMaterial';
import { buildImmersiveTitleBarStyle } from '../../common/ui/ImmersiveTitleBarStyle';
import {
  blurbGap, clampRowPadding, clampTitleFontSize, LINE_HEIGHT_RATIO_DEFAULT, normalizeTitleFontWeight,
  ROW_PADDING_DEFAULT, secondaryFontSize, TITLE_FONT_SIZE_DEFAULT, TITLE_FONT_WEIGHT_DEFAULT, titleLineHeight,
  TOPIC_LIST_LINE_HEIGHT_RATIO_KEY, TOPIC_LIST_ROW_PADDING_KEY, TOPIC_LIST_TITLE_FONT_SIZE_KEY,
  TOPIC_LIST_TITLE_FONT_WEIGHT_KEY, unreadBadgeFontSize
} from '../../common/theme/TopicListStylePrefs';
import { PublicBlock, publicBlocks, PublicRun } from '../../services/topic/PublicPostText';
import { PublicPicture } from '../components/PublicPicture';
import { PublicImageLoader } from '../../services/topic/PublicImageLoader';
import { DohProfiles } from '../../services/network/DohProfiles';
import { PublicDnsPolicy } from '../../services/network/PublicDnsPolicy';
import { NetworkResult } from '../../services/network/NetworkTypes';
import {
  PUBLIC_POST_BATCH, PUBLIC_QUERY_LIMIT, PublicDetail, PublicList, PublicPost, PublicTopic, PublicTopicReader
} from '../../services/topic/PublicTopicReader';

// 列表和详情各有自己的页面、滚动位置和请求生命周期，不复用登录态的话题服务。
@Component
export struct PublicReaderPage {
  topicId: number = 0;
  searchTerm: string = '';
  onSearch: (term: string) => void = () => {};
  @State private draft: string = '';
  onBack: () => void = () => {};
  onTopic: (id: number) => void = () => {};
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @StorageProp(READING_BODY_FONT_SIZE_KEY) private fontSize: number = READING_FONT_SIZE_DEFAULT;
  @StorageProp(READING_LINE_HEIGHT_RATIO_KEY) private lineRatio: number = READING_LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private titleSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_WEIGHT_KEY) private titleWeight: number = TITLE_FONT_WEIGHT_DEFAULT;
  @StorageProp(TOPIC_LIST_LINE_HEIGHT_RATIO_KEY) private titleRatio: number = LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_ROW_PADDING_KEY) private rowPadding: number = ROW_PADDING_DEFAULT;
  @State private topics: PublicTopic[] = [];
  @State private posts: PublicPost[] = [];
  @State private title: string = '';
  @State private loading: boolean = false;
  @State private more: boolean = false;
  @State private message: string = '';
  @State private floorInput: string = '';
  @State private floorOpen: boolean = false;
  @State private floorBusy: boolean = false;
  @State private floorError: string = '';
  @State private floorPost?: PublicPost = undefined;
  @State private floorNumber: number = 0;
  private floorTopic: number = 0;
  private floorEpoch: number = 0;
  private floorReader?: PublicTopicReader;
  private scroller: Scroller = new Scroller();
  private reader?: PublicTopicReader;
  private pictures?: PublicImageLoader;
  private revision: number = 0;
  private nextPage: number = 0;
  private remaining: number[] = [];
  private epoch: number = 0;
  private retryReset: boolean = true;

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext();
    const dns = (): PublicDnsPolicy => context ? DohProfiles.publicReadDns(context) : undefined;
    this.reader = new PublicTopicReader(dns);
    if (this.topicId || this.searchTerm) {
      this.pictures = new PublicImageLoader(dns);
      this.floorReader = new PublicTopicReader(dns);
    }
    this.load(true);
  }

  aboutToDisappear(): void {
    this.epoch++;
    this.reader?.cancel();
    if (this.floorReader) {
      this.closeFloor();
      this.floorReader = undefined;
    }
    this.pictures?.dispose();
    this.pictures = undefined;
    this.reader = undefined;
    this.loading = false;
  }

  private async load(reset: boolean): Promise<void> {
    if (!this.reader || this.loading || (!reset && !this.more)) {
      return;
    }
    const epoch: number = ++this.epoch;
    this.loading = true;
    this.retryReset = reset;
    this.message = '';
    try {
      if (this.topicId === 0) {
        await this.loadList(this.reader, reset, epoch);
      } else {
        await this.loadDetail(this.reader, reset, epoch);
      }
    } catch (_) {
      if (epoch === this.epoch) {
        this.message = '无法加载公开内容，请稍后重试。';
      }
    } finally {
      if (epoch === this.epoch) {
        this.loading = false;
      }
    }
  }

  private async loadList(reader: PublicTopicReader, reset: boolean, epoch: number): Promise<void> {
    const page: number = reset ? 0 : this.nextPage;
    // 列表从第 0 页开始，Discourse 全文搜索从第 1 页开始。
    const result: NetworkResult<PublicList> = this.searchTerm ?
      await reader.search(this.searchTerm, page + 1) : await reader.latest(page);
    if (epoch !== this.epoch) {
      return;
    }
    if (!result.success || !result.data) {
      this.message = result.error?.userReason || '无法加载话题列表。';
      return;
    }
    // 304 仅确认首屏未变，不能把已翻页的列表和下一页游标重置为首屏。
    if (reset && result.statusCode === 304 && this.topics.length > 0) {
      return;
    }
    const previous: PublicTopic[] = reset ? [] : this.topics;
    const seen: Set<number> = new Set<number>(previous.map((row: PublicTopic): number => row.id));
    const fresh: PublicTopic[] = result.data.topics.filter((row: PublicTopic): boolean => !seen.has(row.id));
    if (reset) {
      this.revision++;
    }
    this.topics = previous.concat(fresh);
    this.nextPage = page + 1;
    this.more = result.data.hasMore;
  }

  private async loadDetail(reader: PublicTopicReader, reset: boolean, epoch: number): Promise<void> {
    if (reset) {
      const detail: NetworkResult<PublicDetail> = await reader.detail(this.topicId);
      if (epoch !== this.epoch) {
        return;
      }
      if (!detail.success || !detail.data) {
        this.message = detail.error?.userReason || '无法加载话题。';
        return;
      }
      if (detail.statusCode === 304 && this.posts.length > 0) {
        return;
      }
      this.revision++;
      this.title = detail.data.title;
      this.posts = detail.data.posts;
      this.remaining = detail.data.remaining;
    } else {
      const batch: number[] = this.remaining.slice(0, PUBLIC_POST_BATCH);
      const result: NetworkResult<PublicPost[]> = await reader.replies(this.topicId, batch);
      if (epoch !== this.epoch) {
        return;
      }
      if (!result.success || !result.data) {
        this.message = result.error?.userReason || '无法加载回复。';
        return;
      }
      this.posts = this.posts.concat(result.data).sort((a: PublicPost, b: PublicPost): number => a.floor - b.floor);
      this.remaining = this.remaining.slice(batch.length);
    }
    this.more = this.remaining.length > 0;
  }

  // 预览使用独立的请求生命周期，保留当前搜索结果、阅读位置和下一批回复游标。
  private async showFloor(topicId: number, floor: number): Promise<void> {
    if (!this.floorReader || this.floorBusy || !Number.isSafeInteger(floor) || floor < 1) return;
    if (this.floorOpen && this.floorTopic === topicId && this.floorNumber === floor) return;
    this.getUIContext().getFocusController().clearFocus();
    this.floorTopic = topicId;
    this.floorNumber = floor;
    this.floorPost = topicId === this.topicId ?
      this.posts.find((post: PublicPost): boolean => post.floor === floor) : undefined;
    this.floorError = '';
    this.floorOpen = true;
    if (!this.floorPost) await this.fetchFloor();
  }

  private async fetchFloor(): Promise<void> {
    if (!this.floorOpen || this.floorBusy || !this.floorReader) return;
    const epoch = ++this.floorEpoch;
    this.floorBusy = true;
    this.floorError = '';
    try {
      const result = await this.floorReader.floor(this.floorTopic, this.floorNumber);
      if (epoch !== this.floorEpoch) return;
      if (result.success && result.data) {
        this.floorPost = result.data;
      } else {
        this.floorError = result.statusCode === 404 ? '该楼层不存在或未公开。' :
          (result.error?.userReason || '无法加载此楼层。');
      }
    } catch (_) {
      if (epoch === this.floorEpoch) this.floorError = '无法加载此楼层。';
    } finally {
      if (epoch === this.floorEpoch) this.floorBusy = false;
    }
  }

  private closeFloor(): void {
    this.floorEpoch++;
    this.floorReader?.cancel();
    this.floorOpen = false;
    this.floorBusy = false;
    this.floorPost = undefined;
    this.floorError = '';
  }

  private submitSearch(): void {
    const term: string = this.draft.trim();
    if (term && term.length <= PUBLIC_QUERY_LIMIT) {
      this.getUIContext().getFocusController().clearFocus();
      this.onSearch(term);
    }
  }

  build() {
    HdsNavigation() {
      List({ scroller: this.scroller, space: CARD_GAP }) {
        ListItem() {
          Column({ space: 8 }) {
            Row() {
              Text('访客阅读 · 不同步阅读记录')
                .fontSize(13).fontColor($r('app.color.text_secondary')).layoutWeight(1)
              Button('刷新')
                .fontSize(14).fontColor(this.accent.color).backgroundColor(Color.Transparent)
                .height(44).enabled(!this.loading).onClick(() => { this.load(true); })
            }.width('100%')
            if (this.searchTerm) {
              Text(`“${this.searchTerm}” 的搜索结果`).fontSize(16).fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.text_primary')).width('100%').margin({ bottom: 8 })
            } else if (this.topicId === 0) {
              Row({ space: 8 }) {
                TextInput({ text: this.draft, placeholder: '搜索公开话题' })
                  .height(44).layoutWeight(1).fontSize(15).maxLength(PUBLIC_QUERY_LIMIT)
                  .enterKeyType(EnterKeyType.Search).backgroundColor($r('app.color.surface_card'))
                  .onChange((value: string) => { this.draft = value; })
                  .onSubmit(() => { this.submitSearch(); })
                Button('搜索').fontSize(15).backgroundColor(this.accent.fill).height(44)
                  .enabled(this.draft.trim().length > 0).onClick(() => { this.submitSearch(); })
              }.width('100%').margin({ bottom: 6 })
            }
            if (this.message && this.retryReset && this.topics.length + this.posts.length > 0) {
              Text(this.message).fontSize(14).fontColor($r('app.color.text_secondary')).width('100%')
            }
            if (this.title) {
              Text(this.title).fontWeight(FontWeight.Bold).fontSize(readingHeadingFontSize(this.fontSize, 1))
                .fontColor($r('app.color.text_primary')).width('100%').margin({ bottom: 10 })
              this.FloorLookup()
            }
          }.padding({ top: 8, left: 4, right: 4 })
        }
        ForEach(this.topics, (topic: PublicTopic) => {
          ListItem() {
            this.TopicRow(topic)
          }.borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
        }, (topic: PublicTopic) => `topic:${this.revision}:${topic.id}`)
        ForEach(this.posts, (post: PublicPost) => {
          ListItem() {
            this.PostCard(post)
          }.borderRadius(CARD_RADIUS).backgroundColor($r('app.color.surface_card'))
        }, (post: PublicPost) => `post:${this.revision}:${post.id}`)
        ListItem() {
          this.Footer()
        }
      }
      .width('100%').height('100%').padding({ left: PAGE_MARGIN, right: PAGE_MARGIN })
      .scrollBar(BarState.Off).edgeEffect(EdgeEffect.Spring)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .titleBar({
      avoidLayoutSafeArea: requiresHdsLayoutSafeAreaAvoidance(ImmersiveLightArea.TITLE_BAR),
      enableComponentSafeArea: requiresHdsComponentSafeArea(ImmersiveLightArea.TITLE_BAR),
      style: buildImmersiveTitleBarStyle(),
      content: {
        title: { mainTitle: this.searchTerm ? '搜索结果' : (this.topicId === 0 ? '公开话题' : '话题详情') },
        backIcon: { icon: $r('sys.symbol.chevron_left'), label: '返回', action: () => { this.onBack(); } }
      }
    })
    .bindSheet($$this.floorOpen, this.FloorSheet, {
      height: SheetSize.MEDIUM, detents: [SheetSize.MEDIUM, SheetSize.LARGE],
      dragBar: true, showClose: true,
      onDisappear: () => { this.closeFloor(); }
    })
    .bindToScrollable([this.scroller])
    .titleMode(HdsNavigationTitleMode.MINI).mode(NavigationMode.Stack)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .width('100%').height('100%').backgroundColor($r('app.color.page_bg_gray'))
  }

  @Builder
  private FloorLookup() {
    Row({ space: 8 }) {
      TextInput({ text: this.floorInput, placeholder: '输入楼层号' })
        .type(InputType.Number).enterKeyType(EnterKeyType.Done).maxLength(10)
        .height(44).layoutWeight(1).fontSize(15).backgroundColor($r('app.color.surface_card'))
        .onChange((value: string) => { this.floorInput = value; })
        .onSubmit(() => { this.showFloor(this.topicId, Number(this.floorInput)); })
      Button('查看楼层').fontSize(15).height(44).backgroundColor(this.accent.fill)
        .enabled(Number(this.floorInput) > 0)
        .onClick(() => { this.showFloor(this.topicId, Number(this.floorInput)); })
    }.width('100%').margin({ bottom: 6 })
  }

  @Builder
  private FloorSheet() {
    Column({ space: 12 }) {
      Text(`第 ${this.floorNumber} 楼`).fontSize(18).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary')).width('100%').padding({ right: 48 })
      if (this.floorBusy) {
        LoadingProgress().width(30).height(30).color(this.accent.color)
      } else if (this.floorError) {
        Text(this.floorError).fontSize(15).fontColor($r('app.color.text_secondary'))
        Button('重试').height(44).backgroundColor(this.accent.fill).onClick(() => { this.fetchFloor(); })
      } else if (this.floorPost) {
        Scroll() {
          this.PostCard(this.floorPost)
        }.width('100%').layoutWeight(1).align(Alignment.TopStart)
      }
    }.width('100%').height('100%').padding({ top: 20, bottom: 24, left: PAGE_MARGIN, right: PAGE_MARGIN })
  }

  @Builder
  private PostCard(post: PublicPost) {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        PublicPicture({ loader: this.pictures, url: post.avatar || '', label: post.username, avatar: true })
        Text(post.username || '匿名').fontSize(14).fontColor(this.accent.color).layoutWeight(1)
        Text(`#${post.floor}`).fontSize(13).fontColor($r('app.color.text_secondary'))
      }.width('100%')
      ForEach(publicBlocks(post.runs, post.text), (block: PublicBlock) => {
        if (block.photo) {
          PublicPicture({ loader: this.pictures, url: block.photo, label: block.label || '图片' })
        } else {
          Text() {
            ForEach(block.runs, (run: PublicRun) => {
              this.InlineRun(run)
            }, (_run: PublicRun, index: number) => `${index}`)
          }.fontSize(this.fontSize).lineHeight(readingBodyLineHeight(this.fontSize, this.lineRatio))
          .fontColor($r('app.color.text_primary')).copyOption(CopyOptions.InApp).width('100%')
        }
      }, (_block: PublicBlock, index: number) => `${index}`)
    }.width('100%').padding(CARD_PADDING)
  }

  @Builder
  private TopicRow(topic: PublicTopic) {
    Column() {
      Row({ space: 12 }) {
        Column({ space: blurbGap(this.rowPadding) }) {
          Text(topic.title).fontSize(clampTitleFontSize(this.titleSize)).fontWeight(normalizeTitleFontWeight(this.titleWeight))
            .lineHeight(titleLineHeight(this.titleSize, this.titleRatio))
            .fontColor($r('app.color.text_primary')).width('100%')
          if (topic.blurb) {
            Text(topic.blurb).fontSize(secondaryFontSize(this.titleSize)).fontColor($r('app.color.text_secondary'))
              .width('100%').maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1)
        Text(`${Math.max(0, topic.count - 1)} 回复`).fontSize(unreadBadgeFontSize(this.titleSize))
          .fontColor($r('app.color.text_secondary'))
      }.width('100%').padding({ top: clampRowPadding(this.rowPadding) + 7, bottom: clampRowPadding(this.rowPadding) + 7,
        left: CARD_PADDING, right: CARD_PADDING }).onClick(() => { this.onTopic(topic.id); })
      if (topic.hitFloor) {
        Button(`查看命中楼层 #${topic.hitFloor}`).height(44).fontSize(14)
          .backgroundColor(Color.Transparent).fontColor(this.accent.color)
          .onClick(() => { this.showFloor(topic.id, topic.hitFloor!); })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private InlineRun(run: PublicRun) {
    if (run.topicId) {
      Span(run.text).fontColor(this.accent.color)
        .fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(run.italic ? FontStyle.Italic : FontStyle.Normal)
        .decoration({ type: TextDecorationType.Underline })
        .onClick(() => {
          if (run.floor) {
            this.showFloor(run.topicId!, run.floor);
            return;
          }
          if (this.floorOpen) this.closeFloor();
          this.onTopic(run.topicId!);
        })
    } else if (run.code) {
      Span(run.text).fontFamily('monospace').fontSize(readingInlineCodeFontSize(this.fontSize))
        .backgroundColor($r('app.color.page_bg_gray'))
    } else {
      Span(run.text).fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
        .fontStyle(run.italic ? FontStyle.Italic : FontStyle.Normal)
    }
  }

  @Builder
  private Footer() {
    Column({ space: 12 }) {
      if (this.loading) {
        LoadingProgress().width(30).height(30).color(this.accent.color)
      } else if (this.message && (!this.retryReset || this.topics.length + this.posts.length === 0)) {
        Text(this.message).fontSize(15).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
        Button('重试').height(44).backgroundColor(this.accent.fill).onClick(() => { this.load(this.retryReset); })
      } else if (this.more) {
        Button(this.topicId === 0 ? '更多话题' : '更多回复').height(44).backgroundColor(this.accent.fill)
          .onClick(() => { this.load(false); })
      } else {
        Text(this.topics.length + this.posts.length > 0 ? '已读到最后' :
          (this.searchTerm ? '没有找到相关的公开话题' : '暂时没有公开话题'))
          .fontSize(14).fontColor($r('app.color.text_secondary'))
      }
    }.width('100%').padding({ top: this.topics.length + this.posts.length === 0 ? 100 : 12, bottom: 48 })
  }
}
