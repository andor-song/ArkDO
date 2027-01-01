import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { PublicJsonRequest } from '../network/PublicJsonRequest';
import { ChallengeState, JsonNetworkClient, NetworkResult } from '../network/NetworkTypes';

interface LatestProbePayload {
  topic_list?: LatestProbeTopicList;
}

interface LatestProbeTopicList {
  topics?: Object[];
}

export class ChallengeResolutionProbe {
  private client: JsonNetworkClient;

  constructor(client: JsonNetworkClient) {
    this.client = client;
  }

  private publicCheck?: PublicJsonRequest;
  private lastStatus: number = 0;
  private lastChallenge: boolean = false;
  private lastCfMitigated: boolean = false;

  diagnostic(): string {
    const status = this.lastStatus > 0 ? `HTTP ${this.lastStatus}` : '连接失败';
    if (this.lastChallenge || this.lastStatus === 403) {
      return `已读取验证信息，但原生复核仍返回 ${status}${this.lastCfMitigated ? '（cf-mitigated: challenge）' : ''}。请保持同一网络；仍可能存在原生连接差异，需真机排查。`;
    }
    return `已读取验证信息，但原生复核${status}，尚未取得有效公开话题，请检查网络后重试。`;
  }

  cancel(): void {
    this.publicCheck?.cancel();
    this.publicCheck = undefined;
  }

  async canAccessLatestJson(publicDns?: () => PublicDnsPolicy): Promise<boolean> {
    // 已暂停的账号通道仅检查公开列表。允许本次同源人工验证信息，绝不读取账号或复用 ETag。
    this.lastStatus = 0;
    this.lastChallenge = false;
    this.lastCfMitigated = false;
    const request = publicDns ? new PublicJsonRequest(publicDns) : undefined;
    this.publicCheck = request;
    try {
      const result: NetworkResult<string> = request ? await request.read<string>('/latest.json', (raw: string): string => raw) :
        await this.client.getJson('/latest.json', { notifyChallenge: false });
      this.lastStatus = result.statusCode;
      this.lastChallenge = result.challengeState !== ChallengeState.NONE || result.error?.requiresChallenge === true;
      this.lastCfMitigated = result.error?.cfMitigated === 'challenge';
      if (!result.success || result.statusCode !== 200 || result.challengeState !== ChallengeState.NONE || !result.data) {
        return false;
      }
      const payload: LatestProbePayload = JSON.parse(result.data) as LatestProbePayload;
      return Array.isArray(payload.topic_list?.topics);
    } catch (error) {
      return false;
    } finally {
      request?.cancel();
      if (this.publicCheck === request) this.publicCheck = undefined;
    }
  }
}
