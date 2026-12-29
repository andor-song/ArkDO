import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { AppConstants, LINUX_DO_HOST } from '../../common/constants/AppConstants';
import { decodeHtmlEntities, htmlToPlainText } from '../content/HtmlContentUtils';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { unexpectedResponse } from '../network/NetworkResults';
import { DiscourseLatestResponse, DiscoursePost, DiscourseTopicDetail } from './TopicApiTypes';

export interface PublicTopic {
  id: number;
  title: string;
  count: number;
}

export interface PublicList {
  topics: PublicTopic[];
  hasMore: boolean;
}

export interface PublicPost {
  id: number;
  floor: number;
  username: string;
  text: string;
}

export interface PublicDetail {
  title: string;
  posts: PublicPost[];
  remaining: number[];
}

export const PUBLIC_POST_BATCH: number = 20;
const ORIGIN: string = `https://${LINUX_DO_HOST}`;

function validId(id: number | undefined): boolean {
  return id !== undefined && Number.isSafeInteger(id) && id > 0;
}

function stopped<T>(reason: string): NetworkResult<T> {
  return unexpectedResponse<T>(0, ChallengeState.NONE, reason, reason, NetworkFailureKind.LOCAL_ABORT);
}

function connectionReason(code: number): string {
  switch (code) {
    case 2300005:
    case 2300006: return '域名解析失败，请检查网络与 DNS 设置。';
    case 2300007: return '无法连接 Linux.DO，请检查网络。';
    case 2300028: return '连接 Linux.DO 超时，请稍后重试。';
    case 2300047: return '站点要求跳转，访客阅读已停止请求。';
    case 2300060: return '站点证书验证失败，已停止连接。';
    case 2300063: return '内容过大，无法在访客模式下显示。';
    default: return '暂时无法连接 Linux.DO，请稍后重试。';
  }
}

function denied<T>(code: number): NetworkResult<T> {
  let reason: string = '站点未返回可读的公开内容。';
  if (code === 401 || code === 403) {
    reason = '站点未允许访客访问此内容。';
  } else if (code === 429) {
    reason = '访问过于频繁，请稍后再试。';
  } else if (code === 404) {
    reason = '话题不存在或未公开。';
  } else if (code >= 500) {
    reason = '站点暂时无法提供服务，请稍后再试。';
  }
  return unexpectedResponse<T>(code, ChallengeState.NONE, reason, reason);
}

function isJson(headers: Object): boolean {
  const values: Record<string, string> = headers as Record<string, string>;
  for (const key of Object.keys(values)) {
    if (key.toLowerCase() === 'content-type') {
      const value: string = values[key];
      return typeof value === 'string' && value.split(';')[0].trim().toLowerCase() === 'application/json';
    }
  }
  return false;
}

// 访客模型只保留阅读所需字段。纯文本不加载远程图片、嵌入页或有登录态的资源。
function mapPosts(topicId: number, source?: DiscoursePost[], requested?: number[]): PublicPost[] | undefined {
  if (!Array.isArray(source)) {
    return undefined;
  }
  const posts: PublicPost[] = [];
  const seen: Set<number> = new Set<number>();
  for (const item of source) {
    const id: number = item.id ?? 0;
    const floor: number = item.post_number ?? 0;
    if (!validId(id) || !validId(floor) || typeof item.cooked !== 'string' ||
      (item.topic_id !== undefined && item.topic_id !== topicId) || (requested && !requested.includes(id))) {
      return undefined;
    }
    if (!seen.has(id)) {
      seen.add(id);
      posts.push({ id, floor, username: typeof item.username === 'string' ? item.username : '',
        text: htmlToPlainText(item.cooked) });
    }
  }
  return posts.sort((a: PublicPost, b: PublicPost): number => a.floor - b.floor);
}

// 每个页面独立持有一个实例，不实现可写的 JsonNetworkClient，也不接受外部 URL。
export class PublicTopicReader {
  private active?: http.HttpRequest;
  private dns: () => string | undefined;

  constructor(dns: () => string | undefined) {
    this.dns = dns;
  }

  cancel(): void {
    const request: http.HttpRequest | undefined = this.active;
    this.active = undefined;
    request?.destroy();
  }

  async latest(page: number): Promise<NetworkResult<PublicList>> {
    if (!Number.isSafeInteger(page) || page < 0) {
      return stopped<PublicList>('无效的页码。');
    }
    const path: string = page === 0 ? '/latest.json' : `/latest.json?page=${page}`;
    return this.read<PublicList>(path, (raw: string): PublicList | undefined => {
      const list = (JSON.parse(raw) as DiscourseLatestResponse).topic_list;
      if (!list || !Array.isArray(list.topics)) {
        return undefined;
      }
      const topics: PublicTopic[] = [];
      const seen: Set<number> = new Set<number>();
      for (const topic of list.topics) {
        const id: number = topic.id ?? 0;
        if (!validId(id) || typeof topic.title !== 'string' || !topic.title.trim()) {
          return undefined;
        }
        if (!seen.has(id)) {
          seen.add(id);
          topics.push({ id, title: decodeHtmlEntities(topic.title), count: validId(topic.posts_count) ? topic.posts_count! : 0 });
        }
      }
      // more_topics_url 只表示是否还有下一页，绝不作为请求地址。
      return { topics, hasMore: topics.length > 0 && typeof list.more_topics_url === 'string' && !!list.more_topics_url };
    });
  }

  async detail(topicId: number): Promise<NetworkResult<PublicDetail>> {
    if (!validId(topicId)) {
      return stopped<PublicDetail>('无效的话题。');
    }
    return this.read<PublicDetail>(`/t/${topicId}.json`, (raw: string): PublicDetail | undefined => {
      const topic: DiscourseTopicDetail = JSON.parse(raw) as DiscourseTopicDetail;
      const posts: PublicPost[] | undefined = mapPosts(topicId, topic.post_stream?.posts);
      const stream: number[] = topic.post_stream?.stream ?? [];
      if (topic.id !== topicId || typeof topic.title !== 'string' || !topic.title.trim() || !posts?.length ||
        !Array.isArray(stream) || !stream.every(validId)) {
        return undefined;
      }
      const known: Set<number> = new Set<number>(posts.map((post: PublicPost): number => post.id));
      const remaining: number[] = [];
      for (const id of stream) {
        if (!known.has(id)) {
          known.add(id);
          remaining.push(id);
        }
      }
      return { title: decodeHtmlEntities(topic.title), posts, remaining };
    });
  }

  async replies(topicId: number, ids: number[]): Promise<NetworkResult<PublicPost[]>> {
    if (!validId(topicId) || !ids.length || ids.length > PUBLIC_POST_BATCH || !ids.every(validId)) {
      return stopped<PublicPost[]>('无效的楼层。');
    }
    const batch: number[] = ids.slice();
    const params: string = batch.map((id: number): string => `post_ids%5B%5D=${id}`).join('&');
    return this.read<PublicPost[]>(`/t/${topicId}/posts.json?${params}&include_suggested=false`,
      (raw: string): PublicPost[] | undefined => {
        const page: DiscourseTopicDetail = JSON.parse(raw) as DiscourseTopicDetail;
        if (page.id !== undefined && page.id !== topicId) {
          return undefined;
        }
        return mapPosts(topicId, page.post_stream?.posts, batch);
      });
  }

  private async read<T>(path: string, parse: (raw: string) => T | undefined): Promise<NetworkResult<T>> {
    const dns: string | undefined = this.dns();
    if (dns === undefined || (dns !== '' && !/^https:\/\/[^/\s@?#]+(?:\/[^\s#]*)?$/.test(dns))) {
      return stopped<T>('当前 DNS 配置不支持公开阅读。为避免降级，未发起请求。');
    }
    if (AppConstants.BASE_URL !== ORIGIN || this.active) {
      return stopped<T>('公开阅读暂不可用。');
    }
    let request: http.HttpRequest | undefined = undefined;
    try {
      request = http.createHttp();
      this.active = request;
      request.enableAutoCookie(false);
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET, header: { 'Accept': 'application/json' },
        connectTimeout: 8000, readTimeout: 15000, usingCache: false, reuseConnections: true,
        maxRedirects: 0, maxLimit: 5 * 1024 * 1024, expectDataType: http.HttpDataType.STRING
      };
      if (dns.length > 0) {
        options.dnsOverHttps = dns;
      }
      const response: http.HttpResponse = await request.request(`${ORIGIN}${path}`, options);
      if (this.active !== request || AppConstants.BASE_URL !== ORIGIN || this.dns() !== dns) {
        return stopped<T>('连接配置已变更，请重新加载。');
      }
      if (response.responseCode !== 200 || typeof response.result !== 'string' || !isJson(response.header)) {
        return denied<T>(response.responseCode);
      }
      try {
        const data: T | undefined = parse(response.result);
        if (data === undefined) {
          return denied<T>(200);
        }
        return { success: true, statusCode: 200, challengeState: ChallengeState.NONE, data };
      } catch (_) {
        return denied<T>(200);
      }
    } catch (err) {
      const code: number = (err as BusinessError)?.code ?? 0;
      return { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE,
          failureKind: code === 2300028 ? NetworkFailureKind.TIMEOUT : NetworkFailureKind.TRANSPORT,
          requiresChallenge: false, message: '公开阅读请求失败', userReason: connectionReason(code) } };
    } finally {
      if (request && this.active === request) {
        this.cancel();
      }
    }
  }
}
