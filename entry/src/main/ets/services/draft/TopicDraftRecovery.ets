import { DraftPublishRaceGuard } from './DraftPublishRaceGuard';

// 所有者在开始编辑时固定，切站/换号后的异步回调不能重新解释旧正文归属。
export interface TopicDraftOwner {
  recoveryKey: string;
  draftKey: string;
  baseUrl: string;
  userId: number;
  sessionVersion: number;
  siteEpoch: number;
}

// 同一个站点/账号/主题的多次页面实例共用队列与发布代次。
export class TopicDraftState {
  guard: DraftPublishRaceGuard = new DraftPublishRaceGuard();
  inFlight: Promise<boolean> | null = null;
  publishPending: boolean = false;
  sequence: number;

  constructor(sequence: number) {
    this.sequence = sequence;
  }
}

// 完整退出快照：异步保存不得再读取可能已切换/清空的输入模式。
export interface TopicDraftSnapshot {
  owner: TopicDraftOwner;
  recoveryKey: string;
  draftKey: string;
  sequence: number;
  categoryId: number;
  reply: string;
  postId: number;
  originalText: string;
  replyToPostNumber: number;
  generation: number;
}

// 页面离开后仍保留失败草稿，重进同站点/账号/主题可恢复；不写日志或跨账号展示。
// 这是进程内兜底，服务端成功保存后即释放，不替代服务端草稿。
export class TopicDraftRecovery {
  private static states: Map<string, TopicDraftState> = new Map();
  private static snapshots: Map<string, TopicDraftSnapshot> = new Map();

  static state(key: string, sequence: number): TopicDraftState {
    let state: TopicDraftState | undefined = TopicDraftRecovery.states.get(key);
    if (state === undefined) {
      state = new TopicDraftState(sequence);
      TopicDraftRecovery.states.set(key, state);
    }
    return state;
  }

  static keep(snapshot: TopicDraftSnapshot): void {
    TopicDraftRecovery.snapshots.set(snapshot.recoveryKey, snapshot);
  }

  static get(key: string): TopicDraftSnapshot | undefined {
    // 提交结果尚未确定时保留快照，但不让另一页面把它重新打开并重复提交。
    if (TopicDraftRecovery.states.get(key)?.publishPending) {
      return undefined;
    }
    return TopicDraftRecovery.snapshots.get(key);
  }

  static release(snapshot: TopicDraftSnapshot): void {
    if (TopicDraftRecovery.snapshots.get(snapshot.recoveryKey) === snapshot) {
      TopicDraftRecovery.snapshots.delete(snapshot.recoveryKey);
    }
  }

  // 离页补存可能重新拍了一份同内容的快照。只清理已发表的正文和目标，不清理后续输入。
  static releasePublished(snapshot: TopicDraftSnapshot): void {
    const latest: TopicDraftSnapshot | undefined = TopicDraftRecovery.snapshots.get(snapshot.recoveryKey);
    if (latest && latest.generation === snapshot.generation && latest.postId === snapshot.postId &&
      latest.replyToPostNumber === snapshot.replyToPostNumber && latest.reply.trim() === snapshot.reply.trim()) {
      TopicDraftRecovery.release(latest);
    }
  }
}
