import { ActionBarStyle, BlurStrategy } from '@kit.UIDesignKit';
import { LengthMetrics } from '@ohos.arkui.node';
import { ButtonModifier } from '@ohos.arkui.modifier';
import { clampFabGlassRadius, FAB_GLASS_RADIUS_DEFAULT } from './FabGlassPrefs';

class ImmersiveFloatingActionButtonModifier extends ButtonModifier {
  private readonly blurEnabled: boolean;
  private readonly blurRadius: number;

  constructor(blurEnabled: boolean, blurRadius: number) {
    super();
    this.blurEnabled = blurEnabled;
    this.blurRadius = clampFabGlassRadius(blurRadius);
  }

  applyNormalAttribute(instance: ButtonAttribute): void {
    instance.shadow({ radius: 10, color: $r('app.color.fab_shadow'), offsetX: 0, offsetY: 3 });
    if (this.blurEnabled) {
      // 磨砂玻璃态:大半径模糊 + 适中不透明度蒙版色 + 自适应半透明高光边,压在文字/图片上也清晰通透。
      const glassEffect: BackgroundEffectOptions = {
        radius: this.blurRadius,
        color: $r('app.color.hds_floating_action_bg'),
        saturation: 1.2
      };
      instance
        .backgroundColor(Color.Transparent)
        .borderWidth(0.5)
        .borderColor($r('app.color.hds_floating_action_highlight'))
        .backgroundEffect(glassEffect);
    } else {
      // 实色卡片兜底态:用户手动关闭磨砂时,使用独立卡片实底 + 边框承托图标,避免纯透明悬浮撞字。
      const resetEffect: BackgroundEffectOptions = { radius: 0 };
      instance
        .backgroundEffect(resetEffect)
        .backgroundColor($r('app.color.card_bg'))
        .borderWidth(0.5)
        .borderColor($r('app.color.border'));
    }
  }
}

// HdsActionBar 不提供 HdsNavigation 的 systemMaterialEffect 参数。外层 ActionBar 只承载位置/阴影/交互,
// 真正可见的磨砂做在 primaryButton 的 modifier 上,两处统一维护,避免首页与详情页逐渐出现视觉差异。
export const IMMERSIVE_ACTION_BAR_BLUR_STRATEGY: BlurStrategy = BlurStrategy.ENABLE;

// FAB 用这个:外层恒不加背景模糊(磨砂交给按钮层的 modifier),避免与按钮材质叠成双层。
// 开/关两态共用同一个 HdsActionBar 调用点、只切 blurStrategy,而不是写 if/else 两个实例——
// 后者会产生重复 id。
export const IMMERSIVE_ACTION_BAR_BLUR_DISABLED: BlurStrategy = BlurStrategy.DISABLE;

// radius 缺省仍是 28:调用点只有两个 FAB,都会显式传设置页的值,这个默认只兜住漏传的情况。
export function buildImmersiveFloatingActionButtonModifier(
  enabled: boolean,
  radius: number = FAB_GLASS_RADIUS_DEFAULT
): ButtonModifier {
  return new ImmersiveFloatingActionButtonModifier(enabled, radius);
}

export function buildImmersiveFloatingActionStyle(size: number = 52): ActionBarStyle {
  return new ActionBarStyle({
    height: LengthMetrics.vp(size),
    backgroundBlurStyle: BlurStyle.COMPONENT_REGULAR,
    innerSpace: LengthMetrics.vp(0),
    startSpace: LengthMetrics.vp(0),
    endSpace: LengthMetrics.vp(0),
    isHorizontal: true
  });
}
