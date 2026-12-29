import { BusinessError } from '@kit.BasicServicesKit';
import { http } from '@kit.NetworkKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { PUBLIC_ORIGIN, publicAvatar, validPublicDns } from './PublicMedia';
import { decodeHtmlEntities, htmlToPlainText } from '../content/HtmlContentUtils';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from '../network/NetworkTypes';
import { publicPostText, PublicRun } from './PublicPostText';
import { headerValue, PublicPageValidator } from './PublicPageValidator';
import { unexpectedResponse } from '../network/NetworkResults';
import {
  DiscourseLatestResponse, DiscoursePost, DiscourseSearchPost, DiscourseSearchResponse, DiscourseTopic,
  DiscourseTopicDetail
} from './TopicApiTypes';

export interface PublicTopic {
  id: number;
  title: string;
  count: number;
  blurb?: string;
}

export interface PublicList {
  topics: PublicTopic[];
  hasMore: boolean;
}

export interface PublicPost {
  id: number;
  floor: number;
  username: string;
  avatar?: string;
  text: string;
  runs: PublicRun[];
}

export interface PublicDetail {
  title: string;
  posts: PublicPost[];
  remaining: number[];
}

export const PUBLIC_QUERY_LIMIT: number = 120;
const MAX_SEARCH_PAGE: number = 10;
export const PUBLIC_POST_BATCH: number = 20;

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
  return headerValue(headers, 'content-type').split(';')[0].trim().toLowerCase() === 'application/json';
}

function mapTopics(source?: DiscourseTopic[]): PublicTopic[] | undefined {
  if (!Array.isArray(source)) {
    return undefined;
  }
  const topics: PublicTopic[] = [];
  const seen: Set<number> = new Set<number>();
  for (const topic of source) {
    const id: number = topic.id ?? 0;
    if (!validId(id) || typeof topic.title !== 'string' || !topic.title.trim()) {
      return undefined;
    }
    if (!seen.has(id)) {
      seen.add(id);
      topics.push({ id, title: decodeHtmlEntities(topic.title), count: validId(topic.posts_count) ? topic.posts_count! : 0 });
    }
  }
  return topics;
}

// 只把公开主题与命中楼层的文字摘要交给界面。未提供楼层排序时，沿用服务端的标题顺序。
function searchTopics(data: DiscourseSearchResponse, page: number): PublicList | undefined {
  const topics = mapTopics(data.topics);
  const posts = data.posts ?? [];
  const ids = data.grouped_search_result?.post_ids ?? [];
  if (!topics || !Array.isArray(posts) || !Array.isArray(ids) || !ids.every(validId)) {
    return undefined;
  }
  const byPost = new Map<number, DiscourseSearchPost>();
  const byTopic = new Map<number, PublicTopic>();
  for (const post of posts) {
    if (validId(post.id) && validId(post.topic_id)) {
      byPost.set(post.id!, post);
    }
  }
  for (const topic of topics) {
    byTopic.set(topic.id, topic);
  }
  const ordered: PublicTopic[] = [];
  for (const id of ids) {
    const post = byPost.get(id);
    const topic = byTopic.get(post?.topic_id ?? 0);
    if (topic && post) {
      if (typeof post.blurb === 'string') {
        topic.blurb = htmlToPlainText(post.blurb);
      }
      ordered.push(topic);
      byTopic.delete(topic.id);
    }
  }
  return { topics: ordered.length > 0 ? ordered : topics, hasMore: topics.length > 0 && page < MAX_SEARCH_PAGE &&
    data.grouped_search_result?.more_full_page_results === true };
}

// 仅映射阅读字段和已校验的图片地址。解析响应不会触发取图。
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
      const body = publicPostText(item.cooked, topicId);
      posts.push({ id, floor, username: typeof item.username === 'string' ? item.username : '',
        avatar: publicAvatar(item.avatar_template), text: body.text, runs: body.runs });
    }
  }
  return posts.sort((a: PublicPost, b: PublicPost): number => a.floor - b.floor);
}

// 每个页面独立持有一个实例，不实现可写的 JsonNetworkClient，也不接受外部 URL。
export class PublicTopicReader {
  private active?: http.HttpRequest;
  private listHead = new PublicPageValidator<PublicList>();
  private detailHead = new PublicPageValidator<PublicDetail>();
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
      const topics = mapTopics(list?.topics);
      if (!list || !topics) {
        return undefined;
      }
      // more_topics_url 只表示是否还有下一页，绝不作为请求地址。
      return { topics, hasMore: topics.length > 0 && typeof list.more_topics_url === 'string' && !!list.more_topics_url };
    }, page === 0 ? this.listHead : undefined);
  }

  async search(term: string, page: number): Promise<NetworkResult<PublicList>> {
    const query: string = term.trim();
    if (!query || query.length > PUBLIC_QUERY_LIMIT || /[\u0000-\u001f\u007f]/.test(query) ||
      !validId(page) || page > MAX_SEARCH_PAGE) {
      return stopped<PublicList>('请输入有效的搜索词。');
    }
    let encoded: string;
    try {
      encoded = encodeURIComponent(query);
    } catch (_) {
      return stopped<PublicList>('搜索词包含无效字符。');
    }
    const suffix: string = page === 1 ? '' : `&page=${page}`;
    return this.read<PublicList>(`/search.json?q=${encoded}${suffix}`, (raw: string): PublicList | undefined => {
      return searchTopics(JSON.parse(raw) as DiscourseSearchResponse, page);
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
    }, this.detailHead);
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

  private async read<T>(path: string, parse: (raw: string) => T | undefined,
    validator?: PublicPageValidator<T>): Promise<NetworkResult<T>> {
    const dns: string | undefined = this.dns();
    if (dns === undefined || !validPublicDns(dns)) {
      return stopped<T>('当前 DNS 配置不支持公开阅读。为避免降级，未发起请求。');
    }
    if (AppConstants.BASE_URL !== PUBLIC_ORIGIN || this.active) {
      return stopped<T>('公开阅读暂不可用。');
    }
    let request: http.HttpRequest | undefined = undefined;
    try {
      request = http.createHttp();
      this.active = request;
      request.enableAutoCookie(false);
      const header: Record<string, string> = { 'Accept': 'application/json' };
      const previous = validator?.take(path, dns);
      if (previous) {
        header['If-None-Match'] = previous.etag;
      }
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET, header,
        connectTimeout: 8000, readTimeout: 15000, usingCache: false, reuseConnections: true,
        maxRedirects: 0, maxLimit: 5 * 1024 * 1024, expectDataType: http.HttpDataType.STRING
      };
      if (dns.length > 0) {
        options.dnsOverHttps = dns;
      }
      const response: http.HttpResponse = await request.request(`${PUBLIC_ORIGIN}${path}`, options);
      if (this.active !== request || AppConstants.BASE_URL !== PUBLIC_ORIGIN || this.dns() !== dns) {
        return stopped<T>('连接配置已变更，请重新加载。');
      }
      if (response.responseCode === 304 && previous && validator && validator.confirm(previous, response.header)) {
        return { success: true, statusCode: 304, challengeState: ChallengeState.NONE, data: previous.data };
      }
      if (response.responseCode !== 200 || typeof response.result !== 'string' || !isJson(response.header)) {
        return denied<T>(response.responseCode);
      }
      try {
        const data: T | undefined = parse(response.result);
        if (data === undefined) {
          return denied<T>(200);
        }
        validator?.remember(path, dns, response.header, response.result.length, data);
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
