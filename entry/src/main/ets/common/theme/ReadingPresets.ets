import { defaultReadingFontSizeStyle, ReadingFontSizeStyle } from './ReadingFontSizePrefs';
import { defaultTopicListStyle, TopicListStyle } from './TopicListStylePrefs';

export interface ReadingPreset {
  label: string;
  body: ReadingFontSizeStyle;
  list: TopicListStyle;
}

// 两个页面各自应用本页的数值，不额外保存档位，手调或旧版自定义值不会被覆盖。
export const READING_PRESETS: ReadingPreset[] = [
  {
    label: '紧凑', body: { bodyFontSize: 14, lineHeightRatio: 1.4 },
    list: { titleFontSize: 15, titleFontWeight: 400, lineHeightRatio: 1.3, rowPadding: 4, avatarSize: 32 }
  },
  { label: '默认', body: defaultReadingFontSizeStyle(), list: defaultTopicListStyle() },
  {
    label: '舒展', body: { bodyFontSize: 16, lineHeightRatio: 1.65 },
    list: { titleFontSize: 17, titleFontWeight: 500, lineHeightRatio: 1.5, rowPadding: 10, avatarSize: 40 }
  },
  {
    label: '大字', body: { bodyFontSize: 19, lineHeightRatio: 1.6 },
    list: { titleFontSize: 20, titleFontWeight: 500, lineHeightRatio: 1.45, rowPadding: 10, avatarSize: 44 }
  }
];

export function bodyPresetIndex(style: ReadingFontSizeStyle): number {
  return READING_PRESETS.findIndex((p: ReadingPreset) =>
    p.body.bodyFontSize === style.bodyFontSize && p.body.lineHeightRatio === style.lineHeightRatio);
}

export function listPresetIndex(style: TopicListStyle): number {
  return READING_PRESETS.findIndex((p: ReadingPreset) =>
    p.list.titleFontSize === style.titleFontSize && p.list.titleFontWeight === style.titleFontWeight &&
    p.list.lineHeightRatio === style.lineHeightRatio && p.list.rowPadding === style.rowPadding &&
    p.list.avatarSize === style.avatarSize);
}
