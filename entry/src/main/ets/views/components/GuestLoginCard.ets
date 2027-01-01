import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { CARD_GAP, CARD_PADDING, CARD_RADIUS } from '../../common/theme/Metrics';

@Component
export struct GuestLoginCard {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  icon: Resource = $r('sys.symbol.person');
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop actionLabel: string = '';
  @Prop checking: boolean = false;
  showBenefits: boolean = false;
  onLogin: () => void = () => {};

  build() {
    Column() {
      Column() {
        if (this.checking) {
          LoadingProgress()
            .width(32)
            .height(32)
            .color(this.accent.color)
        } else {
          SymbolGlyph(this.icon)
            .fontSize(32)
            .fontColor([this.accent.color])
        }
      }
      .width(68)
      .height(68)
      .justifyContent(FlexAlign.Center)
      .borderRadius(34)
      .backgroundColor(this.accent.surface)

      Text(this.title)
        .fontSize(19)
        .fontWeight(FontWeight.Bold)
        .fontColor($r('app.color.text_primary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ top: 16 })
        .padding({ left: CARD_PADDING, right: CARD_PADDING })

      Text(this.subtitle)
        .width('100%')
        .fontSize(13)
        .lineHeight(20)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 6 })
        .padding({ left: CARD_PADDING, right: CARD_PADDING })

      if (!this.checking) {
        Button(this.actionLabel || '立即登录')
          .fontSize(15)
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White)
          .backgroundColor(this.accent.fill)
          .height(44)
          .padding({ left: 44, right: 44 })
          .borderRadius(22)
          .margin({ top: 22 })
          .onClick(() => {
            this.onLogin();
          })

        if (this.showBenefits) {
          Column({ space: 10 }) {
            ForEach(['参与回帖、点赞与投票', '私信与实时通知提醒', '跨设备同步阅读进度'], (benefit: string) => {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(14)
                  .fontColor([this.accent.color])
                Text(benefit)
                  .fontSize(13)
                  .fontColor($r('app.color.text_secondary'))
              }
            })
          }
          .alignItems(HorizontalAlign.Start)
          .margin({ top: 22 })
        }
      }
    }
    .alignItems(HorizontalAlign.Center)
    .padding({ top: 32, bottom: 26 })
    .width('100%')
    .backgroundColor($r('app.color.surface_card'))
    .borderRadius(CARD_RADIUS)
    .margin({ top: CARD_GAP })
  }
}
