import { AppConstants } from '../../common/constants/AppConstants';

/**
 * 站点级存储的分键约定。
 *
 * 当前仅使用 Linux.DO。沿用旧版 app_settings 的站点后缀，避免升级后
 * 丢失搜索历史、推送订阅，或误读旧论坛的同名数据。
 *
 * 统一走这里分键,而不是每处各写一套:
 *
 *     store.getSync(SiteScope.key('search_history'), '')
 *     // → 'search_history@linux.do'
 *
 * ## 为什么按 host 而不是论坛 id
 * 升级时可能修复或重建历史论坛记录，按 host 分键不依赖旧记录 id。
 *
 * ## 全局 vs 站点级
 * 只有「属于某个论坛」的数据才分键。主题深浅色、字号行高、DoH 配置、日志开关这些是
 * 用户对 App 本身的偏好,必须保持全局,不要套进来。
 */
export class SiteScope {
  /**
   * 给基础键加上当前站点后缀。未选定站点时返回带 `@` 空后缀的形式而非裸键 ——
   * 宁可让那一小段时间的读写落在一个谁也不用的键上,也不要污染某个真实站点的数据。
   */
  static key(baseKey: string): string {
    return `${baseKey}@${AppConstants.HOST}`;
  }

  /** 给基础键加上指定站点后缀。用于推送这类「要按通知来源站点取数据」的场景。 */
  static keyFor(baseKey: string, host: string): string {
    return `${baseKey}@${host}`;
  }
}
