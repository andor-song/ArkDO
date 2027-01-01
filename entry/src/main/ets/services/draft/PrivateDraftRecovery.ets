import { common } from '@kit.AbilityKit';
import { relationalStore } from '@kit.ArkData';
import { util } from '@kit.ArkTS';
import { AppConstants } from '../../common/constants/AppConstants';
import { Draft, DraftAction } from '../../models/Draft';
import { normalizeMessageRecipients } from '../../models/User';
import { PrivateDraftReceiptStore } from './PrivateDraftReceiptStore';

interface PrivateDraftBase {
  version: string;
  recipients: string;
  title: string;
  reply: string;
}

interface PrivateDraftEdit {
  owner: string;
  base: PrivateDraftBase;
  title: string;
  reply: string;
}

// 留出 ResultSet 单行及 UTF-8 编码的余量，过大时提示未保存，绝不截断正文。
const MAX_EDIT_LENGTH: number = 500000;

/** 续写和新建共用加密表。编辑器只能改动自己最后读到的修订，不能覆盖另一窗口。 */
export class PrivateEditRow {
  private static db?: relationalStore.RdbStore;
  private static opening?: Promise<void>;
  readonly owner: string;
  readonly key: string;
  private revision: string = '';
  private payload: string = '';

  private constructor(owner: string, key: string) {
    this.owner = owner;
    this.key = key;
  }

  get value(): string { return this.payload; }
  get version(): string { return this.revision; }

  static init(context: common.Context): Promise<void> {
    if (PrivateEditRow.db) return Promise.resolve();
    if (!PrivateEditRow.opening) PrivateEditRow.opening = PrivateEditRow.connect(context);
    return PrivateEditRow.opening;
  }

  private static async connect(context: common.Context): Promise<void> {
    try {
      const db = await relationalStore.getRdbStore(context, {
        name: 'private_draft_edits_v1.db', securityLevel: relationalStore.SecurityLevel.S3, encrypt: true
      });
      await db.executeSql('CREATE TABLE IF NOT EXISTS edits (owner TEXT NOT NULL, draft_key TEXT NOT NULL, ' +
        'revision TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (owner, draft_key))');
      PrivateEditRow.db = db;
    } catch (_) {
      // 不允许降级到明文存储。下次进入草稿页时可重试。
      PrivateEditRow.db = undefined;
    } finally {
      PrivateEditRow.opening = undefined;
    }
  }

  static scope(userId: number): string {
    return `${AppConstants.BASE_URL}|${userId}`;
  }

  // 列表只取当前账号的标记；不在渲染循环中查询，也不预取私信内容。
  static keys(userId: number): Set<string> {
    const keys = new Set<string>();
    const db = PrivateEditRow.db;
    if (!db) return keys;
    try {
      const rows = db.querySqlSync('SELECT draft_key FROM edits WHERE owner = ?', [PrivateEditRow.scope(userId)]);
      try {
        while (rows.goToNextRow()) keys.add(rows.getString(0));
      } finally { rows.close(); }
    } catch (_) { /* 打开条目时仍会独立校验，不按此标记决定能否写入。 */ }
    return keys;
  }

  static open(userId: number, key: string, composing: boolean): PrivateEditRow | undefined {
    const db = PrivateEditRow.db;
    if (!db || !AppConstants.BASE_URL || !Number.isSafeInteger(userId) || userId <= 0 || !key) return undefined;
    const owner = PrivateEditRow.scope(userId) + (composing ? '|compose' : '');
    const local = new PrivateEditRow(owner, key);
    try {
      const rows = db.querySqlSync('SELECT revision, payload FROM edits WHERE owner = ? AND draft_key = ?',
        [owner, key]);
      try {
        if (rows.rowCount === 0) return local;
        if (rows.rowCount !== 1 || !rows.goToFirstRow()) return undefined;
        const revision = rows.getString(0);
        const raw = rows.getString(1);
        if (!revision || !raw || raw.length > MAX_EDIT_LENGTH) return undefined;
        local.revision = revision;
        local.payload = raw;
        return local;
      } finally { rows.close(); }
    } catch (_) { return undefined; }
  }

  current(): boolean {
    const db = PrivateEditRow.db;
    if (!db) return false;
    try {
      const rows = db.querySqlSync('SELECT revision FROM edits WHERE owner = ? AND draft_key = ?', [this.owner, this.key]);
      try {
        if (rows.rowCount === 0) return !this.revision;
        return rows.rowCount === 1 && rows.goToFirstRow() && rows.getString(0) === this.revision && !!this.revision;
      } finally { rows.close(); }
    } catch (_) { return false; }
  }

  private expected(): relationalStore.RdbPredicates {
    return new relationalStore.RdbPredicates('edits').equalTo('owner', this.owner)
      .equalTo('draft_key', this.key).equalTo('revision', this.revision);
  }

  // 单条原子比较更新。首写遇到唯一键冲突也不能覆盖另一窗口刚写入的内容。
  write(payload: string): boolean {
    const db = PrivateEditRow.db;
    if (!db || !payload || payload.length > MAX_EDIT_LENGTH) return false;
    if (payload === this.payload) return this.current();
    try {
      const revision = util.generateRandomUUID();
      if (this.revision) {
        if (db.updateSync({ revision, payload }, this.expected()) !== 1) return false;
      } else if (db.insertSync('edits', { owner: this.owner, draft_key: this.key, revision, payload }) <= 0) return false;
      this.revision = revision;
      this.payload = payload;
      return true;
    } catch (_) { return false; }
  }

  discard(): boolean {
    if (!this.revision) return this.current();
    try {
      if (PrivateEditRow.db?.deleteSync(this.expected()) !== 1) return false;
      this.revision = '';
      this.payload = '';
      return true;
    } catch (_) { return false; }
  }
}

/** 一个实例只属于一次续写。私信不进入公开主题恢复队列、回执偏好或日志。 */
export class PrivateDraftRecovery {
  private row: PrivateEditRow;
  private base: PrivateDraftBase;
  private edit?: PrivateDraftEdit;

  private constructor(row: PrivateEditRow, base: PrivateDraftBase) {
    this.row = row;
    this.base = base;
  }

  static init(context: common.Context): Promise<void> { return PrivateEditRow.init(context); }
  static keys(userId: number): Set<string> { return PrivateEditRow.keys(userId); }

  static open(userId: number, draft: Draft): PrivateDraftRecovery | undefined {
    const version = PrivateDraftReceiptStore.key(userId, draft);
    if (!version || draft.action !== DraftAction.PRIVATE_MESSAGE) return undefined;
    const row = PrivateEditRow.open(userId, draft.draftKey, false);
    if (!row) return undefined;
    const base: PrivateDraftBase = { version, recipients: (draft.recipientUsernames ?? []).join(',').toLowerCase(),
      title: draft.title, reply: draft.reply };
    const local = new PrivateDraftRecovery(row, base);
    if (!row.value) return local;
    try {
      const saved = JSON.parse(row.value) as PrivateDraftEdit;
      const original = saved.base;
      const prefix = `${userId}:${draft.draftKey}:`;
      if (saved.owner !== row.owner || !original || !original.version.startsWith(prefix) ||
        !/^\d{1,16}:[0-9T:.+Z-]{0,40}$/.test(original.version.substring(prefix.length)) ||
        !original.recipients || normalizeMessageRecipients(original.recipients.split(',')).join(',') !== original.recipients ||
        typeof original.title !== 'string' || typeof original.reply !== 'string' ||
        typeof saved.title !== 'string' || typeof saved.reply !== 'string') return undefined;
      local.edit = saved;
      return local;
    } catch (_) { return undefined; }
  }

  get hasEdit(): boolean { return this.edit !== undefined; }
  get title(): string { return this.edit?.title ?? this.base.title; }
  get reply(): string { return this.edit?.reply ?? this.base.reply; }
  get recipients(): string { return this.edit?.base.recipients ?? this.base.recipients; }

  get conflict(): boolean {
    const old = this.edit?.base;
    return !!old && (old.version !== this.base.version || old.recipients !== this.base.recipients ||
      old.title !== this.base.title || old.reply !== this.base.reply);
  }

  get canRebase(): boolean {
    const old = this.edit?.base;
    if (!old || old.recipients !== this.base.recipients) return false;
    if (old.version === this.base.version) return true;
    // 版本键为 user:key:sequence:createdAt。不能把旧稿带给重建的草稿，也不能换序号解除待核对保护。
    const created = old.version.split(':').slice(3).join(':');
    return created.length > 0 && created === this.base.version.split(':').slice(3).join(':') &&
      PrivateDraftReceiptStore.read(old.version) === 'ready';
  }

  matches(userId: number, item: Draft): boolean {
    return item.action === DraftAction.PRIVATE_MESSAGE && this.row.owner === PrivateEditRow.scope(userId) &&
      this.base.version === PrivateDraftReceiptStore.key(userId, item) && this.base.title === item.title &&
      this.base.reply === item.reply && this.base.recipients === (item.recipientUsernames ?? []).join(',').toLowerCase();
  }

  current(): boolean { return this.row.current(); }

  save(title: string, reply: string): boolean {
    if (!this.base.recipients || (this.conflict && !this.canRebase)) return false;
    if (title === this.base.title && reply === this.base.reply) return this.discard();
    if (!this.conflict && title === this.title && reply === this.reply) return this.current();
    try {
      const edit: PrivateDraftEdit = { owner: this.row.owner, base: this.base, title, reply };
      if (!this.row.write(JSON.stringify(edit))) return false;
      this.edit = edit;
      return true;
    } catch (_) { return false; }
  }

  discard(): boolean {
    if (!this.row.discard()) return false;
    this.edit = undefined;
    return true;
  }
}
