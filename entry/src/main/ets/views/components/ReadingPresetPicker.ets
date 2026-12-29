import { DEFAULT_ACCENT, THEME_ACCENT_KEY, ThemeAccent } from '../../common/theme/ThemeAccent';
import { ReadingPreset, READING_PRESETS } from '../../common/theme/ReadingPresets';
import { CARD_GAP, CARD_RADIUS } from '../../common/theme/Metrics';

@Component
export struct ReadingPresetPicker {
  @StorageProp(THEME_ACCENT_KEY) private accent: ThemeAccent = DEFAULT_ACCENT;
  @Prop selectedIndex: number = -1;
  onPick: (preset: ReadingPreset) => void = () => {};

  build() {
    Row({ space: 4 }) {
      ForEach(READING_PRESETS, (preset: ReadingPreset, index: number) => {
        Button(preset.label, { type: ButtonType.Normal })
          .layoutWeight(1)
          .height(42)
          .padding({ left: 2, right: 2 })
          .borderRadius(12)
          .fontSize(14)
          .fontWeight(this.selectedIndex === index ? FontWeight.Medium : FontWeight.Regular)
          .backgroundColor(this.selectedIndex === index ? this.accent.fill : Color.Transparent)
          .fontColor(this.selectedIndex === index ? Color.White : $r('app.color.text_body'))
          .accessibilitySelected(this.selectedIndex === index)
          .onClick(() => { this.onPick(preset); })
      }, (preset: ReadingPreset) => preset.label)
    }
    .width('100%')
    .padding(4)
    .borderRadius(CARD_RADIUS)
    .backgroundColor($r('app.color.surface_card'))
    .margin({ top: CARD_GAP })
  }
}
