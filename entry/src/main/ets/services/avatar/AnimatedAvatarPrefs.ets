import { common } from '@kit.AbilityKit';
import { BooleanPref } from '../../common/prefs/AppSettingsStore';

/** AppStorage 中「动态头像」开关的 key，供 UserAvatar 通过 @StorageProp 响应式绑定。 */
export const ANIMATED_AVATAR_ENABLED_STORAGE_KEY: string = 'animatedAvatarEnabled';

// 默认开：动图头像是更贴近网页端的观感。只有用户显式关过(存 false)才为关。
const PREF: BooleanPref =
  new BooleanPref('[ArkDO][AnimatedAvatar]', 'animated_avatar_enabled', ANIMATED_AVATAR_ENABLED_STORAGE_KEY, true);

/**
 * 「动态头像」开关：控制头像与 flair 角标是否播放动图。
 *
 * 关：头像与图片型 flair 只解码一帧，不请求单独的动画候选。
 * 开：优先 animated_avatar；可安全解码的动图使用本地帧，其余回退首帧。
 * 两种模式均通过原生图片服务加载，不允许组件直接访问远端 URL。
 *
 * 持久化 + AppStorage 响应式镜像的通用实现见 BooleanPref;本类只是保留静态门面。
 */
export class AnimatedAvatarPrefs {
  static isEnabled(): boolean {
    return PREF.isEnabled();
  }

  static load(context: common.UIAbilityContext | common.Context): boolean {
    return PREF.load(context);
  }

  static setEnabled(context: common.UIAbilityContext | common.Context, enabled: boolean): void {
    PREF.setEnabled(context, enabled);
  }
}
