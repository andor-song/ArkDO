import { ColorMetrics } from '@ohos.arkui.node';

/** 资源不可用时保留可见的操作图标；正常时仍实时解析浅色/深色主题资源。 */
export function safeResourceColor(color: ResourceColor, fallback: ColorMetrics): ColorMetrics {
  try {
    return ColorMetrics.resourceColor(color);
  } catch (_) {
    return fallback;
  }
}
