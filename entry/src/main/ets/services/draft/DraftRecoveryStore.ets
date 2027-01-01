import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { SaveTopicDraftInput } from './DraftService';

export interface DraftRecoveryOwner {
  baseUrl: string;
  userId: number;
  draftKey: string;
}

export interface DraftRecoveryMetadata {
  postId?: number;
  originalText?: string;
  replyToPostNumber?: number;
}

export interface StoredDraftRecovery extends DraftRecoveryMetadata {
  version: number;
  owner: DraftRecoveryOwner;
  input: SaveTopicDraftInput;
}

export interface DraftRecoveryReadResult {
  status: 'missing' | 'ready' | 'unavailable';
  record?: StoredDraftRecovery;
}

interface RecoverySnapshot extends DraftRecoveryReadResult {
  raw?: string;
}

interface PendingRollback {
  key: string;
  previous?: string;
}

const STORE_NAME: string = 'draft_recovery_v1';
const KEY_PREFIX: string = 'draft:';
const MAX_DRAFT_LENGTH: number = 900000;

/** Only unsaved, owner-scoped composer content lives here. Never log draft text or identity. */
export class DraftRecoveryStore {
  private static store?: preferences.Preferences;
  // Saving/cleanup must not implicitly acknowledge a failed consumer read.
  private static unreadableKeys: Set<string> = new Set();
  // Preferences flushes the whole shared cache. Do not flush a second owner's
  // edits until a failed mutation has been undone, even after another init().
  private static pendingRollback?: PendingRollback;

  static init(context: common.Context): void {
    try { DraftRecoveryStore.store = preferences.getPreferencesSync(context, { name: STORE_NAME }); }
    catch (_) { DraftRecoveryStore.store = undefined; }
  }

  static save(owner: DraftRecoveryOwner, input: SaveTopicDraftInput, metadata?: DraftRecoveryMetadata): boolean {
    try {
      if (!DraftRecoveryStore.validOwner(owner) || !DraftRecoveryStore.validInput(input)) return false;
      const key: string = DraftRecoveryStore.key(owner);
      if (DraftRecoveryStore.unreadableKeys.has(key)) return false;
      const record: StoredDraftRecovery = { version: 1, owner, input, postId: metadata?.postId,
        originalText: metadata?.originalText, replyToPostNumber: metadata?.replyToPostNumber };
      if (!DraftRecoveryStore.validTopicTarget(owner, record)) return false;
      const raw: string = JSON.stringify(record);
      if (raw.length > MAX_DRAFT_LENGTH) return false;
      const before: RecoverySnapshot = DraftRecoveryStore.readSnapshot(owner);
      if (before.status === 'unavailable') return false;
      return DraftRecoveryStore.commit(key, before.raw, raw);
    } catch (_) { return false; }
  }

  static read(owner: DraftRecoveryOwner): SaveTopicDraftInput | undefined {
    return DraftRecoveryStore.readStored(owner)?.input;
  }

  static readStored(owner: DraftRecoveryOwner): StoredDraftRecovery | undefined {
    return DraftRecoveryStore.readStatus(owner).record;
  }

  static readStatus(owner: DraftRecoveryOwner): DraftRecoveryReadResult {
    const snapshot = DraftRecoveryStore.readSnapshot(owner);
    return { status: snapshot.status, record: snapshot.record };
  }

  private static readSnapshot(owner: DraftRecoveryOwner): RecoverySnapshot {
    if (!DraftRecoveryStore.validOwner(owner)) return { status: 'unavailable' };
    const key: string = DraftRecoveryStore.key(owner);
    try {
      const store: preferences.Preferences = DraftRecoveryStore.requireStore();
      if (DraftRecoveryStore.pendingRollback?.key === key && !DraftRecoveryStore.restoreCache(store)) {
        throw new Error('Unconfirmed draft recovery');
      }
      if (!store.hasSync(key)) {
        DraftRecoveryStore.unreadableKeys.delete(key);
        return { status: 'missing' };
      }
      const raw: preferences.ValueType = store.getSync(key, '');
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_DRAFT_LENGTH) {
        throw new Error('Unreadable draft recovery');
      }
      const saved: StoredDraftRecovery = JSON.parse(raw) as StoredDraftRecovery;
      if (!saved || saved.version !== 1 || !saved.owner || saved.owner.baseUrl !== owner.baseUrl ||
        saved.owner.userId !== owner.userId || saved.owner.draftKey !== owner.draftKey ||
        !DraftRecoveryStore.validInput(saved.input)) throw new Error('Invalid draft recovery');
      if (!DraftRecoveryStore.validTopicTarget(owner, saved)) {
        throw new Error('Invalid topic draft recovery');
      }
      DraftRecoveryStore.unreadableKeys.delete(key);
      return { status: 'ready', record: saved, raw };
    } catch (_) {
      DraftRecoveryStore.unreadableKeys.add(key);
      return { status: 'unavailable' };
    }
  }

  static clear(owner: DraftRecoveryOwner, expected?: SaveTopicDraftInput, metadata?: DraftRecoveryMetadata): boolean {
    try {
      if (!DraftRecoveryStore.validOwner(owner)) return false;
      const key: string = DraftRecoveryStore.key(owner);
      if (DraftRecoveryStore.unreadableKeys.has(key)) return false;
      const before: RecoverySnapshot = DraftRecoveryStore.readSnapshot(owner);
      if (before.status === 'missing') return true;
      const saved = before.record;
      if (!saved || before.raw === undefined) return false;
      if (expected !== undefined && (saved.input.draftKey !== expected.draftKey ||
        saved.input.title !== expected.title || saved.input.categoryId !== expected.categoryId ||
        saved.input.reply !== expected.reply || JSON.stringify(saved.input.tags) !== JSON.stringify(expected.tags) ||
        saved.postId !== metadata?.postId || saved.originalText !== metadata?.originalText ||
        saved.replyToPostNumber !== metadata?.replyToPostNumber)) return true;
      return DraftRecoveryStore.commit(key, before.raw, undefined);
    } catch (_) { return false; }
  }

  private static commit(key: string, previous: string | undefined, next: string | undefined): boolean {
    const store = DraftRecoveryStore.requireStore();
    if (!DraftRecoveryStore.restoreCache(store)) return false;
    try {
      if (next === undefined) store.deleteSync(key);
      else store.putSync(key, next);
      store.flushSync();
      return true;
    } catch (_) {
      DraftRecoveryStore.pendingRollback = { key, previous };
      DraftRecoveryStore.restoreCache(store);
      return false;
    }
  }

  private static restoreCache(store: preferences.Preferences): boolean {
    const undo = DraftRecoveryStore.pendingRollback;
    if (!undo) return true;
    try {
      // Restore the exact bytes including unknown fields, not a re-encoded draft.
      if (undo.previous === undefined) store.deleteSync(undo.key);
      else store.putSync(undo.key, undo.previous);
      DraftRecoveryStore.pendingRollback = undefined;
      return true;
    } catch (_) { return false; }
  }

  private static validTopicTarget(owner: DraftRecoveryOwner, saved: StoredDraftRecovery): boolean {
    if (!owner.draftKey.startsWith('topic_')) return true;
    return saved.input.draftKey === owner.draftKey && Number.isSafeInteger(saved.postId) &&
      (saved.postId ?? -1) >= 0 && typeof saved.originalText === 'string' &&
      Number.isSafeInteger(saved.replyToPostNumber) && (saved.replyToPostNumber ?? -1) >= 0;
  }

  private static key(owner: DraftRecoveryOwner): string {
    return `${KEY_PREFIX}${JSON.stringify([owner.baseUrl, owner.userId, owner.draftKey])}`;
  }

  private static validOwner(owner: DraftRecoveryOwner): boolean {
    return !!owner && /^https:\/\/[^/?#]+$/.test(owner.baseUrl) && Number.isSafeInteger(owner.userId) &&
      owner.userId > 0 && typeof owner.draftKey === 'string' && owner.draftKey.length > 0 && owner.draftKey.length <= 256 &&
      !/[\u0000-\u001f\u007f]/.test(owner.draftKey);
  }

  private static validInput(input: SaveTopicDraftInput): boolean {
    return !!input && typeof input.draftKey === 'string' && input.draftKey.length > 0 && input.draftKey.length <= 256 &&
      Number.isSafeInteger(input.sequence) && input.sequence >= 0 &&
      Number.isSafeInteger(input.categoryId) && typeof input.title === 'string' && typeof input.reply === 'string' &&
      input.title.length + input.reply.length <= MAX_DRAFT_LENGTH && Array.isArray(input.tags) && input.tags.length <= 8 &&
      input.tags.every(tag => tag && Number.isSafeInteger(tag.id) && typeof tag.name === 'string') &&
      Number.isFinite(input.composerTimeMs) && Number.isFinite(input.typingTimeMs);
  }

  private static requireStore(): preferences.Preferences {
    if (!DraftRecoveryStore.store) throw new Error('Draft recovery storage unavailable');
    return DraftRecoveryStore.store;
  }
}
