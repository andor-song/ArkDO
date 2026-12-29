import { preferences } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';

const PREFIX: string = 'push-asset:1:';
const BLOCK_SIZE: number = 1024; // Asset Store Kit 的 SECRET 上限，按 UTF-8 字节切分。
const MAX_BLOCKS: number = 128;

interface AssetPointer {
  id: string;
  count: number;
}

/** 偏好保存随机引用，资产内容同时绑定原偏好键，不能在账号、站点、清理队列之间互换。 */
export class PushSecretStore {
  static isReference(raw: string): boolean {
    return raw.startsWith(PREFIX);
  }

  private static parse(raw: string): AssetPointer {
    const parts: string[] = raw.substring(PREFIX.length).split(':');
    const count: number = Number(parts[1]);
    if (parts.length !== 2 || !/^[0-9a-fA-F-]{36}$/.test(parts[0]) ||
      !Number.isInteger(count) || count < 1 || count > MAX_BLOCKS) {
      throw new Error('推送记录引用无效');
    }
    return { id: parts[0], count: count };
  }

  private static query(id: string, index: number): asset.AssetMap {
    const map: asset.AssetMap = new Map();
    map.set(asset.Tag.ALIAS, new util.TextEncoder().encodeInto(`arkdo.push.${id}.${index}`));
    return map;
  }

  static read(key: string, raw: string): string {
    if (!PushSecretStore.isReference(raw)) { return raw; }
    const pointer: AssetPointer = PushSecretStore.parse(raw);
    const bytes: Uint8Array = new Uint8Array(pointer.count * BLOCK_SIZE);
    let size: number = 0;
    for (let i: number = 0; i < pointer.count; i++) {
      const query: asset.AssetMap = PushSecretStore.query(pointer.id, i);
      query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
      let rows: asset.AssetMap[];
      try { rows = asset.querySync(query); }
      catch (_) { throw new Error('推送安全存储暂时不可用'); }
      const block: asset.Value | undefined = rows[0]?.get(asset.Tag.SECRET);
      if (!(block instanceof Uint8Array) || block.length === 0 ||
        (i < pointer.count - 1 && block.length !== BLOCK_SIZE)) {
        throw new Error('推送记录不完整');
      }
      bytes.set(block, size);
      size += block.length;
    }
    const value: string = util.TextDecoder.create('utf-8').decodeToString(bytes.slice(0, size));
    if (!value.startsWith(`${key}\n`)) { throw new Error('推送记录来源不匹配'); }
    return value.substring(key.length + 1);
  }

  private static async discard(id: string, count: number): Promise<void> {
    for (let i: number = 0; i < count; i++) {
      // 已提交的新引用不应因旧资产回收失败而回滚。
      try { await asset.remove(PushSecretStore.query(id, i)); } catch (_) {}
    }
  }

  /** 先写完整新版本，再切换并 flush 引用，最后回收旧版本。关闭标记不含任何凭据。 */
  static async replace(store: preferences.Preferences, key: string, value: string, protect: boolean = true): Promise<void> {
    let previous: string;
    try { previous = store.getSync(key, '') as string; }
    catch (_) { throw new Error('无法读取原推送记录'); }
    const old: AssetPointer | undefined = PushSecretStore.isReference(previous) ? PushSecretStore.parse(previous) : undefined;
    if (old) { PushSecretStore.read(key, previous); }
    const id: string = util.generateRandomUUID();
    let written: number = 0;
    let changed: boolean = false;
    try {
      if (protect) {
        const bytes: Uint8Array = new util.TextEncoder().encodeInto(`${key}\n${value}`);
        if (bytes.length > MAX_BLOCKS * BLOCK_SIZE) { throw new Error('推送记录过长'); }
        for (let offset: number = 0; offset < bytes.length; offset += BLOCK_SIZE) {
          const attrs: asset.AssetMap = PushSecretStore.query(id, written);
          attrs.set(asset.Tag.SECRET, bytes.slice(offset, offset + BLOCK_SIZE));
          attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
          attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
          await asset.add(attrs);
          written++;
        }
      }
      if (store.getSync(key, '') !== previous) { throw new Error('推送记录已变更'); }
      store.putSync(key, protect ? `${PREFIX}${id}:${written}` : value);
      changed = true;
      await store.flush();
    } catch (_) {
      if (changed) {
        try { store.putSync(key, previous); } catch (_) { throw new Error('推送记录恢复失败'); }
      }
      await PushSecretStore.discard(id, written);
      throw new Error('推送记录未能保存');
    }
    if (old) { await PushSecretStore.discard(old.id, old.count); }
  }
}
