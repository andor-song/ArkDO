import { common } from '@kit.AbilityKit';
import { normalizeMessageRecipients } from '../../models/User';
import { NativeAccountGrant } from '../session/NativeAccountContext';
import { PrivateDraftReceiptStore, PrivateDraftStatus } from './PrivateDraftReceiptStore';
import { PrivateEditRow } from './PrivateDraftRecovery';

export interface PrivateMessageInput {
  recipients: string[];
  input: string;
  title: string;
  body: string;
}

interface StoredMessage {
  owner: string;
  slot: string;
  form: PrivateMessageInput;
}

// 消息中心、个人资料各有独立的加密槽位。输入框永远不算已确认的收件人。
export class NewPrivateDraft {
  private row: PrivateEditRow;
  private grant: NativeAccountGrant;
  private seed: string;
  private fixed: boolean;
  private sendingKey: string = '';
  private form: PrivateMessageInput;

  private constructor(row: PrivateEditRow, grant: NativeAccountGrant, seed: string, fixed: boolean) {
    this.row = row;
    this.grant = grant;
    this.seed = seed;
    this.fixed = fixed;
    this.form = { recipients: seed ? [seed] : [], input: '', title: '', body: '' };
  }

  static async open(context: common.Context, grant: NativeAccountGrant, seed: string,
    fixedId: number): Promise<NewPrivateDraft | undefined> {
    if (!grant.owns() || !Number.isSafeInteger(fixedId) || fixedId < 0 || (fixedId > 0 && !seed) ||
      (seed && normalizeMessageRecipients([seed])[0] !== seed)) return undefined;
    PrivateDraftReceiptStore.init(context);
    await PrivateEditRow.init(context);
    if (!grant.owns()) return undefined;
    const slot = (fixedId > 0 ? `profile:${fixedId}:` : 'multi:') + seed.toLowerCase();
    const row = PrivateEditRow.open(Number(grant.accountId), slot, true);
    if (!row) return undefined;
    const draft = new NewPrivateDraft(row, grant, seed, fixedId > 0);
    if (!row.value) return draft;
    try {
      const saved = JSON.parse(row.value) as StoredMessage;
      if (saved.owner !== row.owner || saved.slot !== slot || !draft.valid(saved.form)) return undefined;
      draft.form = saved.form;
      return draft;
    } catch (_) { return undefined; }
  }

  private valid(form: PrivateMessageInput): boolean {
    if (!form || !Array.isArray(form.recipients) || typeof form.input !== 'string' ||
      typeof form.title !== 'string' || typeof form.body !== 'string') return false;
    const names = normalizeMessageRecipients(form.recipients);
    return names.length === form.recipients.length && names.join(',') === form.recipients.join(',') &&
      (!this.fixed || (!form.input && names.length === 1 && names[0].toLowerCase() === this.seed.toLowerCase()));
  }

  get changed(): boolean { return !!this.row.version; }

  snapshot(): PrivateMessageInput {
    return { recipients: this.form.recipients.slice(), input: this.form.input, title: this.form.title, body: this.form.body };
  }

  private key(): string { return `local:${this.grant.accountId}:${this.row.version}`; }

  status(): PrivateDraftStatus {
    if (!this.grant.owns() || !this.row.current()) return 'unavailable';
    return this.changed ? PrivateDraftReceiptStore.read(this.key()) : 'ready';
  }

  save(form: PrivateMessageInput): boolean {
    if (!this.valid(form) || this.status() !== 'ready') return false;
    const clear = !form.title && !form.body && !form.input && form.recipients.join(',') === this.seed;
    const saved: StoredMessage = { owner: this.row.owner, slot: this.row.key, form };
    if (!(clear ? this.row.discard() : this.row.write(JSON.stringify(saved)))) return false;
    this.form = form;
    return true;
  }

  discard(): boolean {
    return this.status() === 'ready' && this.row.discard();
  }

  begin(): boolean {
    if (!this.changed || !this.form.body.trim() || !this.form.recipients.length || this.form.input.trim() ||
      this.status() !== 'ready' || !PrivateDraftReceiptStore.begin(this.key())) return false;
    this.sendingKey = this.key();
    return true;
  }

  // 即便已离页或换号，也只结算派发前锁住的那一版；绝不在新账号下再次请求。
  finish(result: 'sent' | 'pending' | 'rejected' | 'checking'): void {
    const key = this.sendingKey;
    if (!key) return;
    this.sendingKey = '';
    PrivateDraftReceiptStore.finish(key, result);
    if ((result === 'sent' || result === 'pending') && this.key() === key) this.removeDelivered();
  }

  private removeDelivered(): boolean {
    const key = this.key();
    if (!this.row.discard()) return false;
    PrivateDraftReceiptStore.forgetRemovedLocal(key);
    return true;
  }

  cleanup(): boolean {
    const status = this.status();
    return (status === 'sent' || status === 'pending') && this.removeDelivered();
  }

  review(): number {
    return this.status() === 'checking' ? PrivateDraftReceiptStore.review(this.key()) : 0;
  }

  confirm(ticket: number, sent: boolean): boolean {
    if (!ticket || this.status() !== 'checking') return false;
    if (!sent) return PrivateDraftReceiptStore.confirmNotSent(this.key(), ticket);
    return PrivateDraftReceiptStore.canReview(this.key(), ticket) && this.removeDelivered();
  }
}
