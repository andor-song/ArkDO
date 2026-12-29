export const THEME_ACCENT_KEY: string = 'themeAccent';

export interface AccentOption {
  id: string;
  label: string;
  light: string;
  dark: string;
  lightSurface: string;
  darkSurface: string;
}

// 仅保存稳定的 id。深色下提亮文字和图标，白字按钮仍需用较深的底色。
export const ACCENT_OPTIONS: AccentOption[] = [
  { id: 'blue', label: '海蓝', light: '#1264C5', dark: '#80B8FF', lightSurface: '#E8F1FE', darkSurface: '#16283C' },
  { id: 'teal', label: '松石绿', light: '#007568', dark: '#57D7BD', lightSurface: '#DFF6F1', darkSurface: '#12332E' },
  { id: 'green', label: '竹青', light: '#39732E', dark: '#99D67F', lightSurface: '#EAF5E3', darkSurface: '#23351D' },
  { id: 'orange', label: '琥珀橙', light: '#B34D08', dark: '#FFAE6B', lightSurface: '#FFF0E1', darkSurface: '#402715' },
  { id: 'rose', label: '玫瑰红', light: '#B93664', dark: '#FF94B7', lightSurface: '#FDEAF1', darkSurface: '#41202F' },
  { id: 'violet', label: '鸢尾紫', light: '#7043C5', dark: '#C2A5FF', lightSurface: '#F0EBFF', darkSurface: '#312448' }
];

export interface ThemeAccent {
  id: string;
  label: string;
  color: string;
  fill: string;
  surface: string;
}

export function resolveAccent(id: string, dark: boolean): ThemeAccent {
  const option = ACCENT_OPTIONS.find((item: AccentOption) => item.id === id) ?? ACCENT_OPTIONS[0];
  return {
    id: option.id,
    label: option.label,
    color: dark ? option.dark : option.light,
    fill: option.light,
    surface: dark ? option.darkSurface : option.lightSurface
  };
}

export const DEFAULT_ACCENT: ThemeAccent = resolveAccent('blue', false);
