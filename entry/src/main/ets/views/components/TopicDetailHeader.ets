import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { TopicCategory, TopicTag } from '../../models/Topic';
import { NOTIFICATION_LEVEL_MUTED, NOTIFICATION_LEVEL_REGULAR } from '../../services/topic/TopicNotificationLevels';
import { TopicMetadataBadges } from './TopicBadges';
import { FaIconView, getFaIcon } from './FaIcon';

// 详情页 HDS 标题栏的自定义内容。返回键由 HdsNavigation 原生区域绘制。
// 摘要仍在视口内时显示「帖子详情」,滑出后切换为帖子标题与分类标签行。
// 只挂载当前标题,避免滚动时两个动画标题图层重叠,也避免暴露重复的无障碍标题。
@Component
export struct TopicDetailHeader {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @Prop summaryVisible: boolean = true;
  // 标题与分类/标签随详情、站点元数据异步到达而变化 → 用 @Prop 保持与父组件同步刷新。
  @Prop title: string = '';
  @Prop showBadges: boolean = false;
  @Prop category: TopicCategory | undefined = undefined;
  @Prop parentCategory: TopicCategory | undefined = undefined;
  @Prop tags: TopicTag[] = [];
  // 已解决(有采纳答案):滚动后的帖子标题行首内联绿色 far-square-check 标记,与顶部摘要卡一致。
  @Prop solved: boolean = false;
  // 已收藏:帖子标题最前内联灰色书签标记,排在已解决勾选框之前。
  @Prop bookmarked: boolean = false;
  // 点顶栏帖子标题回一楼。摘要在视口内时仅挂载「帖子详情」静态标题,不提供此点击动作。
  onTitleClick: () => void = () => {};
  // 整主题书签请求进行中:右侧书签按钮转圈,防连点。
  @Prop bookmarkLoading: boolean = false;
  // 点右侧书签按钮:上抛页面 toggle 整主题书签(对 1 楼 addBookmark/removeBookmark)。
  onToggleBookmark: () => void = () => {};
  // 通知等级入口(关注 / 跟踪 / 正常 / 静默)。
  // notificationLevelKnown 为假 = 服务端没给 details.notification_level(旧站点或被插件裁剪),
  // 此时**不挂这枚按钮**：摆一个点开只会失败的入口,不如不给入口。
  @Prop notificationLevelKnown: boolean = false;
  @Prop notificationLevel: number = NOTIFICATION_LEVEL_REGULAR;
  // 请求进行中:铃铛转圈、防连点。用 @Prop 而非普通字段 —— 普通字段不随父组件 @State 重绘,
  // 会表现为「转圈不出现」(同文件里 bookmarkLoading 用 @Prop 是同一个理由)。
  @Prop notificationLoading: boolean = false;
  onNotificationTap: () => void = () => {};
  // 顶栏「更多」:帖内搜索 / 只看某人 / 图片墙 / 编辑主题信息 / 手动验证 这一组动作的入口。
  //
  // 为什么不继续用 HdsNavigation.menu 的原生按钮(真机实测 1.0.14,PLU-AL10 1316px 宽):
  // 原生菜单项与 stackBuilder 的标题内容**抢同一条标题栏的右侧空间**,挤不下就直接不渲染,
  // 而且不给你任何「还有 N 项被收起来」的痕迹 —— 实测「成人礼」那帖 3 项只出 1 项(放大镜),
  // 「Chatgpt」那帖 2 项一项都不出。等于四个已开发完的功能在手机上根本没有入口。
  // 自绘按钮走 Row 的固定 40vp,与标题的 layoutWeight(1) 各拿各的,不受宽度竞争影响。
  onMoreTap: () => void = () => {};

  build() {
    Row({ space: 4 }) {
      // stackBuilder 覆盖整条标题栏，需为 HDS 原生返回按钮留出不可点击的布局空间。
      Blank()
        .width(40)
        .height(40)
        .margin({ right: 4 })

      Stack({ alignContent: Alignment.Start }) {
        if (this.summaryVisible) {
          Text('帖子详情')
            .fontSize(20)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('sys.color.font_primary'))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        } else {
          Column({ space: 2 }) {
            // 已解决时行首内联绿色勾选框标记(同摘要卡:烘 #090 的专用 SVG,ImageSpan 内联随文字排)。
            Text() {
              // 书签排在已解决之前:烘 #919191 专用 SVG,ImageSpan 内联随文字排。
              if (this.bookmarked) {
                ImageSpan($rawfile('fa_icons/bookmark-gray.svg'))
                  .width(15)
                  .height(15)
                  .margin({ right: 5 })
                  .verticalAlign(ImageSpanAlignment.CENTER)
              }
              if (this.solved) {
                ImageSpan($rawfile('fa_icons/far-square-check-green.svg'))
                  .width(15)
                  .height(15)
                  .margin({ right: 5 })
                  .verticalAlign(ImageSpanAlignment.CENTER)
              }
              Span(this.title)
            }
              .fontSize(16)
              .fontWeight(FontWeight.Bold)
              .fontColor($r('sys.color.font_primary'))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')

            if (this.showBadges) {
              TopicMetadataBadges({
                category: this.category,
                parentCategory: this.parentCategory,
                tags: this.tags
              })
              .width('100%')
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .justifyContent(FlexAlign.Center)
          .accessibilityGroup(true)
          .accessibilityText(this.title)
          .accessibilityDescription('回到首帖')
          // 整行(标题 + 徽章)都是回一楼的热区。
          .onClick(() => {
            this.onTitleClick();
          })
        }
      }
      .layoutWeight(1)
      .alignContent(Alignment.Start)

      // 通知等级入口(与书签按钮同规格)。静默档用斜杠铃铛并置灰,一眼看出"这帖被我不提醒了"。
      if (this.notificationLevelKnown) {
        Button({ type: ButtonType.Normal, stateEffect: true }) {
          if (this.notificationLoading) {
            LoadingProgress()
              .width(16)
              .height(16)
              .color($r('app.color.icon_muted'))
          } else {
            FaIconView({
              icon: getFaIcon(this.notificationLevel === NOTIFICATION_LEVEL_MUTED ? 'far-bell-slash' : 'far-bell'),
              color: this.notificationLevel === NOTIFICATION_LEVEL_MUTED
                ? $r('app.color.text_secondary') : this.accent.color,
              iconSize: 18
            })
          }
        }
        .width(40)
        .height(40)
        .accessibilityText(this.notificationLevel === NOTIFICATION_LEVEL_MUTED ? '帖子通知，已静音' : '帖子通知')
        .enabled(!this.notificationLoading)
        .padding(0)
        .backgroundColor(Color.Transparent)
        .borderRadius(10)
        .onClick(() => {
          this.onNotificationTap();
        })
      }

      // 整主题书签:可点按钮(标题行首的内联书签标记保留为纯展示)。请求中转圈;已收藏实心蓝、未收藏空心灰。
      Button({ type: ButtonType.Normal, stateEffect: true }) {
        if (this.bookmarkLoading) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color($r('app.color.icon_muted'))
        } else if (this.bookmarked) {
          FaIconView({ icon: getFaIcon('bookmark'), color: this.accent.color, iconSize: 18 })
        } else {
          FaIconView({ icon: getFaIcon('far-bookmark'), color: $r('app.color.icon_secondary'), iconSize: 18 })
        }
      }
      .width(40)
      .height(40)
      .enabled(!this.bookmarkLoading)
      .accessibilityText(this.bookmarked ? '取消首帖书签' : '添加首帖书签')
      .padding(0)
      .backgroundColor(Color.Transparent)
      .borderRadius(10)
      .onClick(() => {
        this.onToggleBookmark();
      })

      // 「更多」动作入口(帖内搜索 / 只看某人 / 图片墙 / 编辑主题 / 手动验证)。
      // 常驻:里面至少有一项(帖内搜索)对任何人都可用,不像铃铛那样依赖服务端字段。
      Button({ type: ButtonType.Normal, stateEffect: true }) {
        FaIconView({ icon: getFaIcon('ellipsis-vertical'), color: $r('app.color.icon_secondary'), iconSize: 18 })
      }
      .width(40)
      .height(40)
      .accessibilityText('更多帖子操作')
      .padding(0)
      .backgroundColor(Color.Transparent)
      .borderRadius(10)
      .onClick(() => {
        this.onMoreTap();
      })
    }
    .width('100%')
    .justifyContent(FlexAlign.Start)
    .height(56)
    .padding({ left: 16, right: 16 })
  }
}
