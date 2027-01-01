import { Log } from '../logging/Log';
import { LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

const PREF_STORE_NAME: string = 'app_settings';
const PREF_KEY_FORUMS: string = 'native_forums';
const PREF_KEY_ACTIVE_ID: string = 'active_forum_id';

export interface ForumDef {
  id: string;
  name: string;
  baseUrl: string;
}

/** 只迁移 Linux.DO 身份。旧版分区留在本机，不向 UI 暴露列表或写入任意地址的接口。 */
export class ForumPrefs {
  static linuxForum(context: common.Context): ForumDef {
    const picked: ForumDef = { id: 'linux.do', name: 'Linux.DO', baseUrl: `https://${LINUX_DO_HOST}` };
    try {
      const store = preferences.getPreferencesSync(context, { name: PREF_STORE_NAME });
      const raw = store.getSync(PREF_KEY_FORUMS, '');
      if (typeof raw !== 'string') return picked;
      const parsed: Object = JSON.parse(raw === '' ? '[]' : raw) as Object;
      if (!Array.isArray(parsed)) return picked;
      const records = parsed as ForumDef[];
      const active = store.getSync(PREF_KEY_ACTIVE_ID, '');
      // 旧版本可重复保存同一论坛。优先沿用正在使用的 Linux.DO 记录，
      // 无匹配时才用第一条；其余条目的顺序、地址及扩展字段保持原样。
      let index = -1;
      for (let i = 0; i < records.length; i++) {
        const record = records[i];
        if (!record || typeof record.id !== 'string' || !record.id.trim() || typeof record.baseUrl !== 'string' ||
          !/^(?:https?:\/\/)?linux\.do(?::(?:80|443))?(?:[/?#]|$)/i.test(record.baseUrl.trim())) continue;
        if (index === -1) index = i;
        if (record.id === active) {
          index = i;
          break;
        }
      }
      let changed = false;
      if (index >= 0) {
        const old = records[index];
        picked.id = old.id;
        if (old.name !== picked.name || old.baseUrl !== picked.baseUrl) {
          old.name = picked.name;
          old.baseUrl = picked.baseUrl;
          changed = true;
        }
      } else {
        picked.id = `f${Date.now()}${Math.floor(Math.random() * 100000)}`;
        records.push(picked);
        changed = true;
      }
      if (changed) store.putSync(PREF_KEY_FORUMS, JSON.stringify(records));
      if (active !== picked.id) store.putSync(PREF_KEY_ACTIVE_ID, picked.id);
      if (changed || active !== picked.id) {
        store.flush().catch(() => Log.e('[ArkDO][Forum] Linux.DO preferences not persisted'));
      }
    } catch (_) {
      // 存储不可读时只使用内存默认值，不用空列表覆盖原始数据。
      Log.e('[ArkDO][Forum] Linux.DO preferences unavailable');
    }
    return picked;
  }
}
