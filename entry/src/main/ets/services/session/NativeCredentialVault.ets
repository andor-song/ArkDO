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

interface UnresolvedPublication {
  previous?: CredentialRevision;
  candidate: CredentialRevision;
}

// 索引和内容仅由 Asset Store 持久化。先写完整新版本，最后一次原子更新索引。
// 同进程的不同页面可能同时结束登录或注销，按调用顺序串行读写，避免回收仍在读的块。
export class NativeCredentialVault {
  private static queue: Promise<void> = Promise.resolve();
  // 补偿失败时只保留版本元数据；同一队列中的所有实例都不能激活已取消的候选版本。
  private static unresolved: Map<string, UnresolvedPublication> = new Map();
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
      const pending = NativeCredentialVault.unresolved.get(this.alias);
      const info = pending ? pending.previous : await this.revision();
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

  save(value: string, current?: () => boolean): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      if (current && !current()) throw new Error('凭据所属会话已变化');
      const data = new util.TextEncoder().encodeInto(`${this.alias}\n${value}`);
      if (!value.length || data.length > MAX_BYTES) throw new Error('凭据大小无效');
      const stored = await this.revision();
      const pending = NativeCredentialVault.unresolved.get(this.alias);
      const old = pending ? pending.previous : stored;
      const next: CredentialRevision = { id: util.generateRandomUUID(), size: data.length };
      let count = 0;
      let published = false;
      try {
        for (let start = 0; start < data.length; start += CHUNK_BYTES) {
          await this.add(this.chunkAlias(next.id, count), data.slice(start, start + CHUNK_BYTES));
          count++;
        }
        const index = new util.TextEncoder().encodeInto(JSON.stringify(next));
        if (current && !current()) throw new Error('凭据所属会话已变化');
        if (stored) {
          const update: asset.AssetMap = new Map();
          update.set(asset.Tag.SECRET, index);
          await asset.update(this.query(this.alias), update);
        } else {
          await this.add(this.alias, index);
        }
        published = true;
        if (current && !current()) {
          // 先隔离候选；即使撤回索引失败，后续读取仍使用之前提交的版本。
          NativeCredentialVault.unresolved.set(this.alias, { previous: old, candidate: next });
          if (old) {
            const rollback: asset.AssetMap = new Map();
            rollback.set(asset.Tag.SECRET, new util.TextEncoder().encodeInto(JSON.stringify(old)));
            await asset.update(this.query(this.alias), rollback);
          } else {
            await asset.remove(this.query(this.alias));
          }
          NativeCredentialVault.unresolved.delete(this.alias);
          throw new Error('凭据所属会话已变化');
        }
        NativeCredentialVault.unresolved.delete(this.alias);
      } catch (_) {
        // 未解决的索引仍可能引用 next，不能删除其分块。
        if (NativeCredentialVault.unresolved.get(this.alias)?.candidate.id !== next.id) {
          await this.discard(next.id, count);
        }
        throw new Error('未能保存凭据');
      } finally {
        // 新索引写入成功后，先前隔离的候选才不可能再被索引引用。
        if (published && pending) await this.discard(pending.candidate.id, Math.ceil(pending.candidate.size / CHUNK_BYTES));
      }
      if (old) await this.discard(old.id, Math.ceil(old.size / CHUNK_BYTES));
    });
  }

  clear(current?: () => boolean): Promise<void> {
    return this.enqueue(async (): Promise<void> => {
      if (current && !current()) return;
      const stored = await this.revision();
      const pending = NativeCredentialVault.unresolved.get(this.alias);
      if ((!stored && !pending) || (current && !current())) return;
      if (stored) {
        try { await asset.remove(this.query(this.alias)); } catch (_) { throw new Error('未能注销本机凭据'); }
      }
      NativeCredentialVault.unresolved.delete(this.alias);
      const old = pending ? pending.previous : stored;
      if (old) await this.discard(old.id, Math.ceil(old.size / CHUNK_BYTES));
      if (pending) await this.discard(pending.candidate.id, Math.ceil(pending.candidate.size / CHUNK_BYTES));
    });
  }
}
