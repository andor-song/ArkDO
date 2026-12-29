import { common } from '@kit.AbilityKit';
import { AppSettingsStore } from '../../common/prefs/AppSettingsStore';
import { CATEGORY_FAVORITES_TICK_KEY, bumpTick } from '../../common/constants/StorageKeys';
import { Log } from '../logging/Log';

const LOG_TAG: string = '[ArkDO][CategoryFav]';
const PREF_KEY_FAVORITES: string = 'category_favorite_ids_v1';

/**
 * 本机「常用版块」收藏存储。
 *
 * 与账号侧栏(sidebar_category_ids)互补:
 *  · 游客态也有自己的常用版块置顶
 *  · 登录用户可把高频子版块(如「积分乐园」)单独钉到常用栏,无需改网页版侧栏设置
 */
export class CategoryFavoritePrefs {
  private static cachedIds: number[] = [];
  private static loaded: boolean = false;

  static getIds(context?: common.Context): number[] {
    if (!CategoryFavoritePrefs.loaded && context !== undefined) {
      CategoryFavoritePrefs.load(context);
    }
    return CategoryFavoritePrefs.cachedIds.slice();
  }

  static isFavorite(categoryId: number, context?: common.Context): boolean {
    if (!CategoryFavoritePrefs.loaded && context !== undefined) {
      CategoryFavoritePrefs.load(context);
    }
    return CategoryFavoritePrefs.cachedIds.indexOf(categoryId) >= 0;
  }

  static load(context: common.Context): number[] {
    const raw: string | undefined = AppSettingsStore.getString(context, PREF_KEY_FAVORITES);
    if (raw === undefined) {
      // 未存过或读失败:若能拿到实例则记为已加载空列表
      if (AppSettingsStore.acquire(context) !== undefined) {
        CategoryFavoritePrefs.cachedIds = [];
        CategoryFavoritePrefs.loaded = true;
      }
      return CategoryFavoritePrefs.cachedIds.slice();
    }
    CategoryFavoritePrefs.cachedIds = CategoryFavoritePrefs.parseIds(raw);
    CategoryFavoritePrefs.loaded = true;
    return CategoryFavoritePrefs.cachedIds.slice();
  }

  static toggle(context: common.Context, categoryId: number): boolean {
    if (!CategoryFavoritePrefs.loaded) {
      CategoryFavoritePrefs.load(context);
    }
    const next: number[] = CategoryFavoritePrefs.cachedIds.slice();
    const index: number = next.indexOf(categoryId);
    let added: boolean = false;
    if (index >= 0) {
      next.splice(index, 1);
      added = false;
    } else {
      next.unshift(categoryId);
      added = true;
    }
    CategoryFavoritePrefs.cachedIds = next;
    CategoryFavoritePrefs.loaded = true;
    AppSettingsStore.putString(context, PREF_KEY_FAVORITES, JSON.stringify(next));
    bumpTick(CATEGORY_FAVORITES_TICK_KEY);
    Log.i(`${LOG_TAG} toggle id=${categoryId} added=${added} count=${next.length}`);
    return added;
  }

  static parseIds(raw: string): number[] {
    try {
      const parsed: Object = JSON.parse(raw) as Object;
      if (!Array.isArray(parsed)) {
        return [];
      }
      const seen: Set<number> = new Set<number>();
      const out: number[] = [];
      for (let i: number = 0; i < parsed.length; i++) {
        const item: number = Number(parsed[i]);
        if (Number.isInteger(item) && item > 0 && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
      return out;
    } catch (_) {
      return [];
    }
  }

  static resetForTest(): void {
    CategoryFavoritePrefs.cachedIds = [];
    CategoryFavoritePrefs.loaded = false;
  }
}
