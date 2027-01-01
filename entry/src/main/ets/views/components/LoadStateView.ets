import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { ChallengeRecoveryEventBus, ChallengeRecoveryState } from '../../services/challenge/ChallengeRecoveryEventBus';

// 验证页仅由用户主动打开。可见页面结束后，等待原生接口确认再恢复操作。
@Component
export struct LoadStateView {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @Prop isLoading: boolean = false;
  // 失败态文案(也作加载/无数据态的兜底文案)。加载态优先用 loadingText。
  @Prop message: string = '';
  // 加载中文案(可选)。列表页"加载中…"与失败文案不同,用它区分;缺省回退 message。
  @Prop loadingText: string = '';
  @Prop requiresChallenge: boolean = false;
  // 访客可以单独选择验证、重试或查看网页，不改变其他失败页的选项。
  @Prop offerManualVerification: boolean = false;
  @Prop manualVerificationLabel: string = '手动验证';
  canVerify?: () => boolean;
  // 是否显示重试按钮(由父页面判定,如加载失败且网络环境就绪)。仅非挑战态生效;挑战态由恢复状态自行决定按钮。
  @Prop showRetry: boolean = false;
  // 无数据态:可选圆环图标(sys.symbol 资源)+ 主标题 + 可选副标题。
  @Prop emptyIcon?: Resource = undefined;
  @Prop emptyTitle: string = '';
  @Prop emptySubtitle: string = '';
  onRetry: () => void = () => {};
  @Prop secondaryLabel: string = '';
  onSecondary: () => void = () => {};

  @State private recoveryState: ChallengeRecoveryState = ChallengeRecoveryEventBus.getCurrentState();
  private unsubscribeRecoveryState?: () => void = undefined;

  aboutToAppear(): void {
    if (!this.unsubscribeRecoveryState) {
      this.unsubscribeRecoveryState = ChallengeRecoveryEventBus.subscribeState((state: ChallengeRecoveryState) => {
        this.recoveryState = state;
      });
    }
    this.recoveryState = ChallengeRecoveryEventBus.getCurrentState();
  }

  aboutToDisappear(): void {
    if (this.unsubscribeRecoveryState) {
      this.unsubscribeRecoveryState();
      this.unsubscribeRecoveryState = undefined;
    }
  }

  private onManualVerify(): void {
    if (this.recoveryState === ChallengeRecoveryState.AWAITING_SHEET ||
      this.recoveryState === ChallengeRecoveryState.CONFIRMING || (this.canVerify && !this.canVerify())) return;
    ChallengeRecoveryEventBus.requestManual();
  }

  @Builder
  ManualVerifyButton() {
    Button(this.manualVerificationLabel)
      .fontSize(15)
      .fontColor(Color.White)
      .backgroundColor(this.accent.fill)
      .height(44)
      .padding({ left: 18, right: 18 })
      .borderRadius(22)
      .margin({ top: 16 })
      .onClick(() => {
        this.onManualVerify();
      })
  }

  // 无数据态:圆环图标(可选)+ 主标题 + 副标题(可选);无主标题时回退显示 message。
  @Builder
  EmptyContent() {
    if (this.emptyIcon) {
      Column() {
        SymbolGlyph(this.emptyIcon)
          .fontSize(30)
          .fontColor([$r('app.color.text_faint')])
      }
      .width(66)
      .height(66)
      .borderRadius(33)
      .border({ width: 1, color: $r('app.color.border') })
      .justifyContent(FlexAlign.Center)
      .margin({ bottom: 16 })
    }

    if (this.emptyTitle.length > 0) {
      Text(this.emptyTitle)
        .fontSize(16)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .textAlign(TextAlign.Center)

      if (this.emptySubtitle.length > 0) {
        Text(this.emptySubtitle)
          .fontSize(14)
          .lineHeight(22)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
          .margin({ top: 8 })
          .constraintSize({ maxWidth: 360 })
      }
    } else {
      Text(this.message)
        .fontSize(15)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
    }
  }

  build() {
    Column() {
      if ((this.requiresChallenge || this.offerManualVerification) &&
        this.recoveryState === ChallengeRecoveryState.AWAITING_SHEET) {
        Text('等待手动验证')
          .fontSize(15)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
      } else if ((this.requiresChallenge || this.offerManualVerification) &&
        this.recoveryState === ChallengeRecoveryState.CONFIRMING) {
        LoadingProgress()
          .width(30)
          .height(30)
          .color(this.accent.color)
          .margin({ bottom: 12 })

        Text('正在确认原生访问…')
          .fontSize(15)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
      } else if (this.requiresChallenge) {
        Text('访问验证未完成')
          .fontSize(15)
          .fontColor($r('app.color.warning'))
          .textAlign(TextAlign.Center)

        this.ManualVerifyButton()

        if (this.secondaryLabel) {
          Button(this.secondaryLabel)
            .fontSize(15)
            .fontColor(this.accent.color)
            .backgroundColor(Color.Transparent)
            .height(44)
            .padding({ left: 12, right: 12 })
            .onClick(() => {
              this.onSecondary();
            })
        }
      } else if (this.isLoading) {
        LoadingProgress()
          .width(30)
          .height(30)
          .color(this.accent.color)
          .margin({ bottom: 12 })

        Text(this.loadingText.length > 0 ? this.loadingText : this.message)
          .fontSize(15)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)
      } else if (this.showRetry) {
        Text(this.message)
          .fontSize(15)
          .fontColor($r('app.color.text_secondary'))
          .textAlign(TextAlign.Center)

        if (this.offerManualVerification) {
          this.ManualVerifyButton()
        }

        Row({ space: 12 }) {
          Button('重试')
            .fontSize(15)
            .fontColor(this.accent.color)
            .backgroundColor($r('app.color.fill_subtle'))
            .height(44)
            .padding({ left: 18, right: 18 })
            .borderRadius(22)
            .onClick(() => {
              this.onRetry();
            })
          if (this.secondaryLabel) {
            Button(this.secondaryLabel)
              .fontSize(15)
              .fontColor(this.accent.color)
              .backgroundColor(Color.Transparent)
              .height(44)
              .padding({ left: 12, right: 12 })
              .onClick(() => {
                this.onSecondary();
              })
          }
        }
        .margin({ top: this.offerManualVerification ? 6 : 16 })
      } else {
        this.EmptyContent()
      }
    }
    .width('100%')
    .layoutWeight(1)
    .justifyContent(FlexAlign.Center)
    .padding({ left: 24, right: 24 })
  }
}
