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

const STORE_NAME: string = 'draft_recovery_v1';
const KEY_PREFIX: string = 'draft:';
const MAX_DRAFT_LENGTH: number = 900000;

/** Only unsaved, owner-scoped composer content lives here. Never log draft text or identity. */
export class DraftRecoveryStore {
  private static store?: preferences.Preferences;

  static init(context: common.Context): void {
    try { DraftRecoveryStore.store = preferences.getPreferencesSync(context, { name: STORE_NAME }); }
    catch (_) { DraftRecoveryStore.store = undefined; }
  }

  static save(owner: DraftRecoveryOwner, input: SaveTopicDraftInput, metadata?: DraftRecoveryMetadata): boolean {
    try {
      if (!DraftRecoveryStore.validOwner(owner) || !DraftRecoveryStore.validInput(input)) return false;
      const store: preferences.Preferences = DraftRecoveryStore.requireStore();
      const record: StoredDraftRecovery = { version: 1, owner, input, postId: metadata?.postId,
        originalText: metadata?.originalText, replyToPostNumber: metadata?.replyToPostNumber };
      const raw: string = JSON.stringify(record);
      if (raw.length > MAX_DRAFT_LENGTH) return false;
      const key: string = DraftRecoveryStore.key(owner);
      store.putSync(key, raw);
      store.flushSync();
      return true;
    } catch (_) { return false; }
  }

  static read(owner: DraftRecoveryOwner): SaveTopicDraftInput | undefined {
    return DraftRecoveryStore.readStored(owner)?.input;
  }

  static readStored(owner: DraftRecoveryOwner): StoredDraftRecovery | undefined {
    try {
      if (!DraftRecoveryStore.validOwner(owner)) return undefined;
      const raw: preferences.ValueType = DraftRecoveryStore.requireStore().getSync(DraftRecoveryStore.key(owner), '');
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_DRAFT_LENGTH) return undefined;
      const saved: StoredDraftRecovery = JSON.parse(raw) as StoredDraftRecovery;
      if (!saved || saved.version !== 1 || !saved.owner || saved.owner.baseUrl !== owner.baseUrl ||
        saved.owner.userId !== owner.userId || saved.owner.draftKey !== owner.draftKey ||
        !DraftRecoveryStore.validInput(saved.input)) return undefined;
      if (owner.draftKey.startsWith('topic_') && (saved.input.draftKey !== owner.draftKey ||
        !Number.isSafeInteger(saved.postId) || (saved.postId ?? -1) < 0 || typeof saved.originalText !== 'string' ||
        !Number.isSafeInteger(saved.replyToPostNumber) || (saved.replyToPostNumber ?? -1) < 0)) return undefined;
      return saved;
    } catch (_) { return undefined; }
  }

  static clear(owner: DraftRecoveryOwner, expected?: SaveTopicDraftInput, metadata?: DraftRecoveryMetadata): boolean {
    try {
      if (!DraftRecoveryStore.validOwner(owner)) return false;
      const store: preferences.Preferences = DraftRecoveryStore.requireStore();
      const key: string = DraftRecoveryStore.key(owner);
      if (store.hasSync(key)) {
        if (expected !== undefined) {
          const saved: StoredDraftRecovery | undefined = DraftRecoveryStore.readStored(owner);
          if (!saved || saved.input.draftKey !== expected.draftKey ||
            saved.input.title !== expected.title || saved.input.categoryId !== expected.categoryId ||
            saved.input.reply !== expected.reply || JSON.stringify(saved.input.tags) !== JSON.stringify(expected.tags) ||
            saved.postId !== metadata?.postId || saved.originalText !== metadata?.originalText ||
            saved.replyToPostNumber !== metadata?.replyToPostNumber) return true;
        }
        store.deleteSync(key);
        store.flushSync();
      }
      return true;
    } catch (_) { return false; }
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
