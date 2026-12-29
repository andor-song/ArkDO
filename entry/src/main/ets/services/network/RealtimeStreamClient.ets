import { JsonNetworkClient } from './NetworkTypes';

export interface RealtimeChannelClient {
  // 未就绪或已失效返回空串，禁止业务拿旧 ID 上报在线状态。
  getMessageBusClientId(): string;
  subscribeChannel(channelName: string, position: number): void;
  unsubscribeChannel(channelName: string): void;
}

export interface RealtimeStreamClient extends RealtimeChannelClient {
  startMessageBus(): void;
  stopMessageBus(): void;
}

export interface RealtimeForumClient extends JsonNetworkClient, RealtimeChannelClient {
}
