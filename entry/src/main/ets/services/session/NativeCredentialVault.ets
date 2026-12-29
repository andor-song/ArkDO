import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';

const CHUNK_BYTES: number = 1024;
const MAX_BYTES: number = 64 * CHUNK_BYTES;
const ASSET_NOT_FOUND: number = 24000002;

export type CredentialDomain = 'forum' | 'credit' | 'connect';

interface CredentialRevision {
  id: string;
  size: number;
}

// 索引和内容都只存在 Asset Store。先写完整新版本，最后一次原子更新索引。
// 同进程的不同页面可能同时结束登录或注销，按调用顺序串行读写，避免回收仍在读的块。
export class NativeCredentialVault {
  private static queue: Promise<void> = Promise.resolve();
  private readonly alias: string;

  constructor(domain: CredentialDomain, accountId: string) {
    if ((domain !== 'forum' && domain !== 'credit' && domain !== 'connect') || !/^[1-9]\d{0,19}$/.test(accountId)) {
      throw new Error('凭据所属账号或服务无效');
    }
    this.alias = `arkdo.native.1.${domain}.${accountId}`;
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const job = NativeCredentialVault.queue.then(action);
    NativeCredentialVault.queue = job.then((): void => {}, (): void => {});
    return job;
  }

  private query(alias: string): asset.AssetMap {
    const attrs: asset.AssetMap = new Map();
    attrs.set(asset.Tag.ALIAS, new util.TextEncoder().encodeInto(alias));
    return attrs;
  }

  private async read(alias: string): Promise<Uint8Array | undefined> {
    const attrs = this.query(alias);
    attrs.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    let rows: asset.AssetMap[];
    try {
      rows = await asset.query(attrs);
    } catch (err) {
      if ((err as BusinessError).code === ASSET_NOT_FOUND) return undefined;
      throw new Error('安全存储暂不可用');
    }
    if (!rows.length) return undefined;
    const bytes: asset.Value | undefined = rows[0].get(asset.Tag.SECRET);
    if (!(bytes instanceof Uint8Array)) throw new Error('凭据不可读');
    return bytes;
  }

  private async add(alias: string, bytes: Uint8Array): Promise<void> {
    const attrs = this.query(alias);
    attrs.set(asset.Tag.SECRET, bytes);
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER);
    await asset.add(attrs);
  }

  private async revision(): Promise<CredentialRevision | undefined> {
    const bytes = await this.read(this.alias);
    if (!bytes) return undefined;
    try {
      const info = JSON.parse(util.TextDecoder.create('utf-8').decodeToString(bytes)) as CredentialRevision;
      if (typeof info.id === 'string' && /^[0-9a-f-]{36}$/i.test(info.id) &&
        Number.isInteger(info.size) && info.size > 0 && info.size <= MAX_BYTES) return info;
    } catch (_) {
      // 不把解析器错误或原文透传到诊断日志。
    }
    throw new Error('凭据索引损坏');
  }

  private chunkAlias(id: string, index: number): string {
    return `${this.alias}.${id}.${index}`;
  }

  load(): Promise<string | undefined> {
    return this.enqueue(async (): Promise<string | undefined> => {
      const info = await this.revision();
      if (!info) return undefined;
      const data = new Uint8Array(info.size);
      for (let offset = 0; offset < info.size; offset += CHUNK_BYTES) {
        const bytes = await this.read(this.chunkAlias(info.id, offset / CHUNK_BYTES));
        if (!bytes || bytes.length !== Math.min(CHUNK_BYTES, info.size - offset)) throw new Error('凭据分块不完整');
        data.set(bytes, offset);
      }
      const text = util.TextDecoder.create('utf-8').decodeToString(data);
      if (!text.startsWith(`${this.alias}\n`)) throw new Error('凭据来源不匹配');
      return text.substring(this.alias.length + 1);
    });
  }

  private async discard(id: string, count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      // 仅回收未发布或已撤下索引的版本，回收失败也不能把旧索引重新激活。
      try { await asset.remove(this.query(this.chunkAlias(id, i))); } catch (_) {}
    }
  }

  save(value: string): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      const data = new util.TextEncoder().encodeInto(`${this.alias}\n${value}`);
      if (!value.length || data.length > MAX_BYTES) throw new Error('凭据大小无效');
      const old = await this.revision();
      const next: CredentialRevision = { id: util.generateRandomUUID(), size: data.length };
      let count = 0;
      try {
        for (let start = 0; start < data.length; start += CHUNK_BYTES) {
          await this.add(this.chunkAlias(next.id, count), data.slice(start, start + CHUNK_BYTES));
          count++;
        }
        const index = new util.TextEncoder().encodeInto(JSON.stringify(next));
        if (old) {
          const update: asset.AssetMap = new Map();
          update.set(asset.Tag.SECRET, index);
          await asset.update(this.query(this.alias), update);
        } else {
          await this.add(this.alias, index);
        }
      } catch (_) {
        await this.discard(next.id, count);
        throw new Error('未能保存凭据');
      }
      if (old) await this.discard(old.id, Math.ceil(old.size / CHUNK_BYTES));
    });
  }

  clear(): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      const old = await this.revision();
      if (!old) return;
      try { await asset.remove(this.query(this.alias)); } catch (_) { throw new Error('未能注销本机凭据'); }
      await this.discard(old.id, Math.ceil(old.size / CHUNK_BYTES));
    });
  }
}
