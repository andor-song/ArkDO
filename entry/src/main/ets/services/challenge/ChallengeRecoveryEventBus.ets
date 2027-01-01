import { Log } from '../logging/Log';

const LOG_TAG: string = '[ArkDO][ChallengeRecovery]';

// 挑战恢复协调器的状态机。定义在 bus 而非协调器,避免协调器 <-> bus 循环依赖。
export enum ChallengeRecoveryState {
  IDLE = 0,
  // 用户仍在可见页操作，尚未发起原生确认。
  AWAITING_SHEET = 2,
  COOLDOWN = 3,
  // 验证未完成，等待下一次用户操作。
  DISMISSED = 4,
  CONFIRMING = 5
}

export type ChallengeRecoveryStateListener = (state: ChallengeRecoveryState) => void;
export type ManualChallengeListener = () => void;

// 协调器广播状态。只有用户点击手动验证按钮才通知 RootTabPage 打开可见页。
export class ChallengeRecoveryEventBus {
  private static stateListeners: Map<number, ChallengeRecoveryStateListener> = new Map();
  private static manualListeners: Map<number, ManualChallengeListener> = new Map();
  private static nextStateListenerId: number = 0;
  private static nextManualListenerId: number = 0;
  private static currentState: ChallengeRecoveryState = ChallengeRecoveryState.IDLE;

  static subscribeState(listener: ChallengeRecoveryStateListener): () => void {
    const listenerId: number = ChallengeRecoveryEventBus.nextStateListenerId;
    ChallengeRecoveryEventBus.nextStateListenerId++;
    ChallengeRecoveryEventBus.stateListeners.set(listenerId, listener);

    return () => {
      ChallengeRecoveryEventBus.stateListeners.delete(listenerId);
    };
  }

  static notifyState(state: ChallengeRecoveryState): void {
    ChallengeRecoveryEventBus.currentState = state;
    const listeners: ChallengeRecoveryStateListener[] = [];
    ChallengeRecoveryEventBus.stateListeners.forEach((listener: ChallengeRecoveryStateListener) => {
      listeners.push(listener);
    });

    Log.i(`${LOG_TAG} state=${state} listenerCount=${listeners.length}`);
    for (let index: number = 0; index < listeners.length; index++) {
      try {
        listeners[index](state);
      } catch (error) {
        Log.i(`${LOG_TAG} state listener failed error=${JSON.stringify(error)}`);
      }
    }
  }

  static getCurrentState(): ChallengeRecoveryState {
    return ChallengeRecoveryEventBus.currentState;
  }

  static subscribeManual(listener: ManualChallengeListener): () => void {
    const listenerId: number = ChallengeRecoveryEventBus.nextManualListenerId;
    ChallengeRecoveryEventBus.nextManualListenerId++;
    ChallengeRecoveryEventBus.manualListeners.set(listenerId, listener);

    return () => {
      ChallengeRecoveryEventBus.manualListeners.delete(listenerId);
    };
  }

  static requestManual(): void {
    const listeners: ManualChallengeListener[] = [];
    ChallengeRecoveryEventBus.manualListeners.forEach((listener: ManualChallengeListener) => {
      listeners.push(listener);
    });

    Log.i(`${LOG_TAG} manual challenge requested listenerCount=${listeners.length}`);
    for (let index: number = 0; index < listeners.length; index++) {
      try {
        listeners[index]();
      } catch (error) {
        Log.i(`${LOG_TAG} manual listener failed error=${JSON.stringify(error)}`);
      }
    }
  }
}
