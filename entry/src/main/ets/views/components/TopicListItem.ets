import { Topic, TopicCategory, TopicTag } from '../../models/Topic';
import { RelativeTime } from '../../common/utils/RelativeTime';
import {
  avatarGap,
  AVATAR_SIZE_DEFAULT,
  blurbGap,
  clampAvatarSize,
  inlineIconGap,
  inlineIconSize,
  LINE_HEIGHT_RATIO_DEFAULT,
  metaRowGap,
  ROW_PADDING_DEFAULT,
  secondaryFontSize,
  TITLE_FONT_SIZE_DEFAULT,
  TITLE_FONT_WEIGHT_DEFAULT,
  titleLineHeight,
  TOPIC_LIST_AVATAR_SIZE_KEY,
  TOPIC_LIST_LINE_HEIGHT_RATIO_KEY,
  TOPIC_LIST_ROW_PADDING_KEY,
  TOPIC_LIST_TITLE_FONT_SIZE_KEY,
  TOPIC_LIST_TITLE_FONT_WEIGHT_KEY,
  unreadBadgeFontSize,
  unreadBadgeRadius,
  unseenDotFontSize
} from '../../common/theme/TopicListStylePrefs';
import { TopicMetadataBadges } from './TopicBadges';
import { UserAvatar } from './UserAvatar';
import {
  incomingHighlightRemainingMs,
  incomingInsertOpacity,
  incomingInsertTranslateY,
  incomingTopicHighlightBackground
} from './HomeIncomingTopicsPrompt';
import { APP_IS_DARK_STORAGE_KEY } from '../../common/theme/ThemeManager';
// 卡片模式本地紧凑圆角:卡片瘦身后视觉收敛,仅本文件生效,不动全局 Metrics.CARD_RADIUS。
const CARD_RADIUS_COMPACT: number = 12;

const INCOMING_HIGHLIGHT_FADE_MS: number = 600;

// 长按菜单出现后,给整行 click 兜闸的窗口(见 onClick 里的注释)。
const ROW_MENU_CLICK_GUARD_MS: number = 600;

// 摘要高亮分段:hit 为命中词(染品牌色),否则普通文本。
interface BlurbSegment {
  text: string;
  hit: boolean;
}

@Component
export struct TopicListItem {
  // @ObjectLink 绑定 @Observed 的 Topic:点击已读 / 返回同步未读数时精准触发本行重渲染。
  // 由父组件 ForEach 传入,不能有默认值。
  @ObjectLink topic: Topic;
  category?: TopicCategory;
  parentCategory?: TopicCategory;
  onTopicClick: (topic: Topic) => void = () => {};
  // 分类/标签徽章可点=点它按该条件筛选,由首页的「点分类/标签快速筛选」开关驱动。
  // 其它列表页不接这两条线,徽章照旧是纯展示,点哪儿都是打开帖子。
  @Prop badgesTappable: boolean = false;
  onTagClick?: (tag: TopicTag) => void = undefined;
  onCategoryClick?: (category: TopicCategory) => void = undefined;
  // 有未读回复时整行点击走这里:直跳详情页第一条未读楼(无未读则走 onTopicClick 从头打开)。
  onUnreadBadgeClick: (topic: Topic) => void = () => {};
  // 长按整行的菜单项。三项都由父组件按需注入:没注入的那项不进菜单,三项都没注入
  // (样式设置页的预览行)时长按什么都不弹 —— 「哪些列表能长按」这件事留在列表页决定,
  // 本组件不知道也不该知道站点、剪贴板与网络。动作本体在 services/topic/TopicRowActions。
  onCopyLink?: (topic: Topic) => void = undefined;
  onShareTopic?: (topic: Topic) => void = undefined;
  onMarkRead?: (topic: Topic) => void = undefined;
  // 搜索场景高亮词(空格拆分的普通关键词):在 searchBlurb 摘要里把命中词染色。普通 feed 传空。
  searchHighlights: string[] = [];
  // 首页取消 List 外层留白后由内容层补回；其他列表仍沿用各自的外层 padding。
  contentHorizontalPadding: number = 0;
  // 卡片模式(飞书/微信式浅灰底+白卡):true 时本行渲染成白色圆角卡片、卡间留缝、去分割线。
  // 首页/已读页/搜索传 true;设置页预览不传(=false,保持它在自己的 cardStyle 卡片里的平面渲染)。
  cardMode: boolean = false;
  // 首页增量置顶高亮使用统一截止时间。懒加载条目晚创建时只播放剩余时长，过期后不重播。
  @Prop @Watch('onIncomingHighlightChanged') incomingHighlightUntil: number = 0;
  @Prop incomingInsertProgress: number = 1;
  @Prop incomingInsertDistance: number = 0;
  @Prop incomingInsertFadeIn: boolean = false;
  // 仅新增行回传自身实测高度，父组件累加得到插入块总高，用作旧行整块下滑的距离。
  onIncomingInsertMeasured: (topicId: number, height: number) => void = () => {};
  // 无条件回传本行实测高度。样式设置页据此把预览容器高度贴合内容(行高随设置项变,估不准);
  // 各真实列表不传,零影响。
  onMeasured?: (height: number) => void = undefined;
  @StorageProp(APP_IS_DARK_STORAGE_KEY) private appIsDark: boolean = false;
  // 「帖子列表样式」设置的五个可调值。设置页拖动滑块 → AppStorage 变更 → 三处列表同步重排。
  // 次要文字、未读药丸、内联图标、内部间距均由这五个值派生,不单独持久化。
  @StorageProp(TOPIC_LIST_TITLE_FONT_SIZE_KEY) private titleFontSize: number = TITLE_FONT_SIZE_DEFAULT;
  @StorageProp(TOPIC_LIST_TITLE_FONT_WEIGHT_KEY) private titleFontWeight: number = TITLE_FONT_WEIGHT_DEFAULT;
  @StorageProp(TOPIC_LIST_LINE_HEIGHT_RATIO_KEY) private lineHeightRatio: number = LINE_HEIGHT_RATIO_DEFAULT;
  @StorageProp(TOPIC_LIST_ROW_PADDING_KEY) private rowPadding: number = ROW_PADDING_DEFAULT;
  @StorageProp(TOPIC_LIST_AVATAR_SIZE_KEY) private avatarSize: number = AVATAR_SIZE_DEFAULT;
  @State private incomingHighlightActive: boolean = false;
  private incomingHighlightTimerId: number = -1;
  // 按下反馈。列表行是最高频的点击目标,没有按下态时手感发虚 ——
  // 手指落下到页面转场之间有几十毫秒的空窗,什么都不变会让人以为没点上而重复点。
  // 沿用 ChoiceChip 的既有范式(opacity 0.7,不做动画:瞬时反馈比渐变更跟手)。
  @State private pressed: boolean = false;
  // 长按菜单出现的那一刻。用于给整行 click 兜闸:菜单弹出后手指在原处抬起时,
  // ArkUI 不保证把这一下点击吃掉,不拦就会「弹了菜单顺手把帖子开到菜单背后」。
  private rowMenuAppearedAt: number = 0;

  aboutToAppear(): void {
    this.playIncomingHighlight();
  }

  private onIncomingHighlightChanged(): void {
    this.playIncomingHighlight();
  }

  private playIncomingHighlight(): void {
    const remainingMs: number = incomingHighlightRemainingMs(this.incomingHighlightUntil, Date.now());
    if (this.incomingHighlightTimerId >= 0) {
      clearTimeout(this.incomingHighlightTimerId);
      this.incomingHighlightTimerId = -1;
    }
    if (remainingMs <= 0) {
      this.incomingHighlightActive = false;
      return;
    }
    this.incomingHighlightActive = true;
    const holdMs: number = Math.max(0, remainingMs - INCOMING_HIGHLIGHT_FADE_MS);
    this.incomingHighlightTimerId = setTimeout(() => {
      this.incomingHighlightActive = false;
      this.incomingHighlightTimerId = -1;
    }, holdMs);
  }

  aboutToDisappear(): void {
    if (this.incomingHighlightTimerId >= 0) {
      clearTimeout(this.incomingHighlightTimerId);
      this.incomingHighlightTimerId = -1;
    }
  }

  build() {
    ListItem() {
      Column() {
        Row() {
          // 外套一层 clampAvatarSize:ArkTS 不允许把 @StorageProp 变量直接赋给子组件的普通属性,
          // 而这一层顺带把可能被改坏的持久化值再钳一次,不是纯粹的语法绕行。
          UserAvatar({ user: this.topic.author, avatarSize: clampAvatarSize(this.avatarSize) })
            .margin({ right: avatarGap(this.avatarSize) })

          Column() {
          // 未读徽标 / 小蓝点都作为内联 Span 追加在标题文本流末尾,始终贴在最后一行文字后面。
          // 二者互斥:有未读回复 → 蓝色数字药丸(左右加空格撑开背景);否则(全新主题)→ 小蓝点。
          // 未读标记不做 baselineOffset:ArkUI 会把偏移后的内联 Span 纳入行盒计算,
          // 多行标题会因此比没有标记的标题显得行距更松。父 Text 用 textVerticalAlign
          // 让不同字号的 Span 在单行内视觉居中。
          // 药丸内部用不换行空格( )撑背景:普通空格是可断行点,标题换行时会从药丸左边的空格处
          // 断开,导致半截蓝色背景留在上一行;换成   后药丸不可拆,断行只发生在它前面的引导空格,
          // 整个药丸连背景一起下移到新行。
          Text() {
            // 书签:已收藏时标题最前内联灰色书签标记(烘 #919191 专用 SVG,同已解决走 ImageSpan 内联)。
            // 排在已解决勾选框之前。
            if (this.topic.bookmarked === true) {
              ImageSpan($rawfile('fa_icons/bookmark-gray.svg'))
                .width(this.inlineIconSizeValue())
                .height(this.inlineIconSizeValue())
                .margin({ right: inlineIconGap(this.inlineIconSizeValue()) })
                .verticalAlign(ImageSpanAlignment.CENTER)
            }
            // 已解决:标题行首内联绿色勾选框标记(烘 #090 专用 SVG,ImageSpan 内联随标题文字换行同排)。
            if (this.topic.hasAcceptedAnswer === true) {
              ImageSpan($rawfile('fa_icons/far-square-check-green.svg'))
                .width(this.inlineIconSizeValue())
                .height(this.inlineIconSizeValue())
                .margin({ right: inlineIconGap(this.inlineIconSizeValue()) })
                .verticalAlign(ImageSpanAlignment.CENTER)
            }
            // 标题:搜索场景把命中词染品牌色(逐段拆 Span);普通 feed 保持单 Span 不变。
            if (this.searchHighlights.length > 0) {
              ForEach(this.titleSegments(), (seg: BlurbSegment, index: number) => {
                Span(seg.text)
                  .fontColor(seg.hit ? $r('app.color.brand') : $r('app.color.text_body'))
                  // 分段 Span 会盖掉父 Text 的字重,得把设置值原样落到每一段上。
                  .fontWeight(this.titleFontWeight)
              }, (seg: BlurbSegment, index: number) => `t${index}`)
            } else {
              Span(this.topic.title)
            }
            if (this.hasUnreadBadge()) {
              // 无背景的普通空格作外间距兼唯一可断点:药丸整体在此换行,不会被拆。
              Span('  ')
                .fontSize(this.unreadBadgeFontSizeValue())
              Span(` ${this.topic.unreadPosts} `)
                .fontSize(this.unreadBadgeFontSizeValue())
                .fontColor(Color.White)
                // 未读标记蓝:语义强调色,明暗底都成立,保留字面量(勿映射 ld_accent,白天会变深蓝)。
                .textBackgroundStyle({
                  color: '#66CCFF',
                  radius: unreadBadgeRadius(this.unreadBadgeFontSizeValue())
                })
            } else if (this.topic.unseen === true) {
              Span(' ●')
                .fontSize(unseenDotFontSize(this.titleFontSize))
                .fontColor('#66CCFF')
            }
          }
          .fontSize(this.titleFontSize)
          .fontWeight(this.titleFontWeight)
          .fontColor($r('app.color.text_body'))
          .lineHeight(titleLineHeight(this.titleFontSize, this.lineHeightRatio))
          .textVerticalAlign(TextVerticalAlign.CENTER)
          .width('100%')

          // 搜索命中摘要:标题下一行灰字,命中词染品牌色。仅搜索结果(topic.searchBlurb 有值)显示。
          if (this.topic.searchBlurb !== undefined && this.topic.searchBlurb.length > 0) {
            Text() {
              ForEach(this.blurbSegments(), (seg: BlurbSegment, index: number) => {
                Span(seg.text)
                  .fontColor(seg.hit ? $r('app.color.brand') : $r('app.color.text_secondary'))
                  .fontWeight(seg.hit ? FontWeight.Medium : FontWeight.Regular)
              }, (seg: BlurbSegment, index: number) => `${index}`)
            }
            .fontSize(secondaryFontSize(this.titleFontSize))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
            .margin({ top: blurbGap(this.rowPadding) })
          }

          // 分类 / 标签独占文字列宽度,避免大字号的回复数和时间把徽标视口挤到半个字。
          // 超长标签仍沿用徽标组件的横向滚动与点击筛选行为。
          if (this.hasBadges()) {
            TopicMetadataBadges({
              category: this.category,
              parentCategory: this.parentCategory,
              tags: this.topic.tags,
              badgesTappable: this.badgesTappable,
              onTagClick: this.onTagClick,
              onCategoryClick: this.onCategoryClick
            })
              .width('100%')
              .margin({ top: metaRowGap(this.rowPadding) })
          }

          // 置顶与统计另起紧凑页脚;只有回复数、没有有效时间时也保留统计。
          if (this.replyCountText().length > 0 || this.getRelativeTime().length > 0 || this.topic.pinned === true) {
            Row() {
              // 置顶标记:分区标题只在首页列表顶部出现一次,而置顶帖在滚动后仍需一眼可辨
              // (尤其分页把置顶帖带到第二屏之后时)。药丸比图标省地方,也不与书签标记抢位置。
              if (this.topic.pinned === true) {
                Text('置顶')
                  .fontSize(11)
                  .fontColor($r('app.color.brand'))
                  .backgroundColor($r('app.color.info_soft_bg'))
                  .borderRadius(4)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .margin({ right: 6 })
              }
              // 窄屏或系统大字体下,回复/日期整项换行,不压缩成截断的半个字。
              Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.End, alignItems: ItemAlign.Center }) {
                if (this.replyCountText().length > 0) {
                  Text(this.replyCountText())
                    .fontSize(secondaryFontSize(this.titleFontSize))
                    .fontColor($r('app.color.text_secondary'))
                    .margin({ left: 8 })
                    .flexShrink(0)
                }

                if (this.getRelativeTime().length > 0) {
                  Text(this.getRelativeTime())
                    .fontSize(secondaryFontSize(this.titleFontSize))
                    .fontColor($r('app.color.text_secondary'))
                    .margin({ left: 8 })
                    .flexShrink(0)
                }
              }
              .layoutWeight(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
            .margin({ top: this.hasBadges() ? 2 : metaRowGap(this.rowPadding) })
          }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .padding({
          left: this.contentHorizontalPadding,
          right: this.contentHorizontalPadding,
          top: this.rowPadding,
          bottom: this.rowPadding
        })
        // 卡片模式:平时白卡底,增量置顶高亮时仍显示浅蓝底色(冷启动把新话题顶上来的高亮不能被吃掉)。
        .backgroundColor(this.cardMode
          ? (this.incomingHighlightActive
            ? incomingTopicHighlightBackground(this.incomingHighlightActive, this.appIsDark)
            : $r('app.color.card_bg'))
          : incomingTopicHighlightBackground(this.incomingHighlightActive, this.appIsDark))
        .borderRadius(this.cardMode ? CARD_RADIUS_COMPACT : 0)
        .animation({ duration: INCOMING_HIGHLIGHT_FADE_MS, curve: Curve.EaseOut })
        // 按下态压在 backgroundColor 之后、onClick 之前:它只改透明度,不参与布局,
        // 与上面的置顶高亮底色渐变互不干扰(那个是 .animation 驱动的 backgroundColor)。
        .opacity(this.pressed ? 0.7 : 1)
        .onTouch((event: TouchEvent) => {
          if (event.type === TouchType.Down) {
            this.pressed = true;
          } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
            this.pressed = false;
          }
        })
        .alignItems(VerticalAlign.Top)

        // 卡片模式:去掉行间分割线(卡与卡靠留缝区分,飞书式);平面模式保留原分割线。
        if (!this.cardMode) {
          Divider()
            .color($r('app.color.border'))
            .strokeWidth(0.5)
            .margin({ left: this.contentHorizontalPadding, right: this.contentHorizontalPadding })
        }
      }
      .width('100%')
      .onClick(() => {
        // 兜底清按下态:手指按下后转为滚动时,ArkUI 不保证一定送 Cancel,
        // 漏一次就会让这一行永久停在 0.7 透明度上。
        this.pressed = false;
        // 长按弹菜单紧接着抬手 → 这里可能同时收到一次 click。菜单刚出现过的短窗口内
        // 直接忽略,否则还没点菜单项就已经跳进详情页了。
        if (Date.now() - this.rowMenuAppearedAt < ROW_MENU_CLICK_GUARD_MS) {
          return;
        }
        // 有未读徽标 → 整行点击直跳第一条未读楼;否则从第 1 层打开。
        if (this.hasUnreadBadge()) {
          this.onUnreadBadgeClick(this.topic);
        } else {
          this.onTopicClick(this.topic);
        }
      })
    }
    // 长按整行 → 系统上下文菜单(不像楼层侧长按表情面板那样自绘气泡:这里只是三个纯文字
    // 动作,系统 Menu/MenuItem 与列表更搭,也免掉自己算锚点与避让)。
    // 没有任何回调注入时 builder 不渲染 Menu —— 预览行长按因此弹不出空气泡。
    .bindContextMenu(this.RowMenu(), ResponseType.LongPress, {
      onAppear: (): void => {
        this.rowMenuAppearedAt = Date.now();
      }
    })
    // 卡片模式:卡与卡之间上下各留半缝隙(两个相邻行拼出整缝),让浅灰底透出来(飞书式)。
    // 3→1:卡缝再压到合计 2vp(0.9.x 级密排),配合卡内 rowPadding 默认降到 5,整屏信息量显著提升。
    .margin({ top: this.cardMode ? 1 : 0, bottom: this.cardMode ? 1 : 0 })
    .translate({ y: incomingInsertTranslateY(this.incomingInsertProgress, this.incomingInsertDistance) })
    .opacity(incomingInsertOpacity(this.incomingInsertProgress, this.incomingInsertFadeIn))
    .onAreaChange((_oldValue: Area, newValue: Area) => {
      // translate/opacity 不改 area，仅布局时触发一次；只有新增行需要把高度回传给父组件。
      if (this.incomingInsertFadeIn) {
        this.onIncomingInsertMeasured(this.topic.id, Number(newValue.height));
      }
      if (this.onMeasured !== undefined) {
        this.onMeasured(Number(newValue.height));
      }
    })
  }

  // 未读药丸与内联图标的尺寸都从标题字号派生,build 里多处引用,收成方法免得散着算。
  private unreadBadgeFontSizeValue(): number {
    return unreadBadgeFontSize(this.titleFontSize);
  }

  private inlineIconSizeValue(): number {
    return inlineIconSize(this.titleFontSize);
  }

  private hasUnreadBadge(): boolean {
    return this.topic.unreadPosts !== undefined && this.topic.unreadPosts > 0;
  }

  // 本行会不会真的渲染出至少一个菜单项。三项回调都由父组件按需注入,一个都没注入、
  // 或者只剩一个「已读完的帖子的标为已读」时(样式设置页的预览行走前者),长按什么都不弹。
  // 判据必须与上面 builder 里的三个 if 一致,否则会出现「弹了个空气泡」。
  private hasRowMenu(): boolean {
    return this.onCopyLink !== undefined || this.onShareTopic !== undefined || this.canMarkRead();
  }

  // 「标为已读」只对还没读完的帖子有意义:已经读到顶的帖子摆这一项,点了什么都不变,
  // 那是噪音。判据与标题后的蓝点/未读药丸完全同一套字段。
  private canMarkRead(): boolean {
    return this.onMarkRead !== undefined && (this.topic.unseen === true || this.hasUnreadBadge());
  }

  // 菜单项交给父组件注入的回调。回调是可选属性,ArkTS 里不能边判空边调用,
  // 所以每条先收成局部常量再触发;顺手把本行 topic 交给页面,菜单本身不带业务。
  private fireCopyLink(): void {
    const handler: ((topic: Topic) => void) | undefined = this.onCopyLink;
    if (handler !== undefined) {
      handler(this.topic);
    }
  }

  private fireShareTopic(): void {
    const handler: ((topic: Topic) => void) | undefined = this.onShareTopic;
    if (handler !== undefined) {
      handler(this.topic);
    }
  }

  private fireMarkRead(): void {
    const handler: ((topic: Topic) => void) | undefined = this.onMarkRead;
    if (handler !== undefined) {
      handler(this.topic);
    }
  }

  @Builder
  private RowMenu() {
    if (this.hasRowMenu()) {
      Menu() {
        if (this.onCopyLink !== undefined) {
          MenuItem({ content: '复制链接' })
            .onClick(() => {
              this.fireCopyLink();
            })
        }
        if (this.onShareTopic !== undefined) {
          MenuItem({ content: '分享' })
            .onClick(() => {
              this.fireShareTopic();
            })
        }
        if (this.canMarkRead()) {
          MenuItem({ content: '标为已读' })
            .onClick(() => {
              this.fireMarkRead();
            })
        }
      }
    }
  }

  private blurbSegments(): BlurbSegment[] {
    return this.segmentsOf(this.topic.searchBlurb ?? '');
  }

  private titleSegments(): BlurbSegment[] {
    return this.segmentsOf(this.topic.title);
  }

  // 把文本按高亮词切成 [普通/命中] 分段:大小写不敏感,逐字符找最早出现的任一命中词。标题/摘要共用。
  private segmentsOf(text: string): BlurbSegment[] {
    if (text.length === 0) {
      return [];
    }
    const terms: string[] = [];
    for (let i: number = 0; i < this.searchHighlights.length; i++) {
      const term: string = this.searchHighlights[i];
      if (term.length > 0) {
        terms.push(term.toLowerCase());
      }
    }
    if (terms.length === 0) {
      return [{ text: text, hit: false }];
    }

    const lower: string = text.toLowerCase();
    const segments: BlurbSegment[] = [];
    let cursor: number = 0;
    while (cursor < text.length) {
      let bestPos: number = -1;
      let bestLen: number = 0;
      for (let i: number = 0; i < terms.length; i++) {
        const pos: number = lower.indexOf(terms[i], cursor);
        if (pos >= 0 && (bestPos < 0 || pos < bestPos)) {
          bestPos = pos;
          bestLen = terms[i].length;
        }
      }
      if (bestPos < 0) {
        segments.push({ text: text.slice(cursor), hit: false });
        break;
      }
      if (bestPos > cursor) {
        segments.push({ text: text.slice(cursor, bestPos), hit: false });
      }
      segments.push({ text: text.slice(bestPos, bestPos + bestLen), hit: true });
      cursor = bestPos + bestLen;
    }
    return segments;
  }

  // 回复数字符串:优先 postsCount(帖子总数即楼层数),缺省回退 replyCount;都无或为 0 返回空串。
  private replyCountText(): string {
    const n: number | undefined = this.topic.postsCount ?? this.topic.replyCount;
    return (n !== undefined && n > 0) ? `${n} 回复` : '';
  }

  private getRelativeTime(): string {
    return RelativeTime.fromNow(this.topic.lastPostedAt);
  }

  private hasBadges(): boolean {
    return !!this.category || this.getTags().length > 0;
  }

  private getTags(): TopicTag[] {
    return this.topic.tags ? this.topic.tags : [];
  }
}
