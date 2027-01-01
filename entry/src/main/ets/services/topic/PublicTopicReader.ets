import { PublicJsonRequest, stopped } from '../network/PublicJsonRequest';
import { PublicDnsPolicy } from '../network/PublicDnsPolicy';
import { publicAvatar } from './PublicMedia';
import { decodeHtmlEntities, htmlToPlainText } from '../content/HtmlContentUtils';
import { NetworkResult } from '../network/NetworkTypes';
import { publicPostText, PublicRun } from './PublicPostText';
import { PublicPageValidator } from './PublicPageValidator';
import {
  DiscourseLatestResponse, DiscoursePost, DiscourseSearchPost, DiscourseSearchResponse, DiscourseTopic,
  DiscourseTopicDetail
} from './TopicApiTypes';

export interface PublicTopic {
  id: number;
  title: string;
  count: number;
  blurb?: string;
  hitFloor?: number;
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
      if (validId(post.post_number)) {
        topic.hitFloor = post.post_number;
      }
      ordered.push(topic);
      byTopic.delete(topic.id);
    }
  }
  // 同一页可能既有正文命中，也有未附楼层的标题命中。后者沿用服务端顺序。
  byTopic.forEach((topic: PublicTopic) => { ordered.push(topic); });
  return { topics: ordered, hasMore: topics.length > 0 && page < MAX_SEARCH_PAGE &&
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
  private listHead = new PublicPageValidator<PublicList>();
  private detailHead = new PublicPageValidator<PublicDetail>();
  private request: PublicJsonRequest;

  constructor(dns: () => PublicDnsPolicy) {
    this.request = new PublicJsonRequest(dns);
  }

  cancel(): void {
    this.request.cancel();
  }

  async latest(page: number): Promise<NetworkResult<PublicList>> {
    if (!Number.isSafeInteger(page) || page < 0) {
      return stopped<PublicList>('无效的页码。');
    }
    const path: string = page === 0 ? '/latest.json' : `/latest.json?page=${page}`;
    return this.request.read<PublicList>(path, (raw: string): PublicList | undefined => {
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
    return this.request.read<PublicList>(`/search.json?q=${encoded}${suffix}`, (raw: string): PublicList | undefined => {
      return searchTopics(JSON.parse(raw) as DiscourseSearchResponse, page);
    });
  }

  async detail(topicId: number): Promise<NetworkResult<PublicDetail>> {
    if (!validId(topicId)) {
      return stopped<PublicDetail>('无效的话题。');
    }
    return this.request.read<PublicDetail>(`/t/${topicId}.json`, (raw: string): PublicDetail | undefined => {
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

  // 楼号与 stream 内的顺序可能因删楼而不同，不按下标猜测，也不为远处的楼层逐页请求。
  async floor(topicId: number, floor: number): Promise<NetworkResult<PublicPost>> {
    if (!validId(topicId) || !validId(floor)) {
      return stopped<PublicPost>('无效的楼层。');
    }
    return this.request.read<PublicPost>(`/posts/by_number/${topicId}/${floor}`, (raw: string): PublicPost | undefined => {
      const post = JSON.parse(raw) as DiscoursePost;
      if (post.topic_id !== topicId || post.post_number !== floor) return undefined;
      const posts = mapPosts(topicId, [post]);
      return posts?.[0];
    });
  }

  async replies(topicId: number, ids: number[]): Promise<NetworkResult<PublicPost[]>> {
    if (!validId(topicId) || !ids.length || ids.length > PUBLIC_POST_BATCH || !ids.every(validId)) {
      return stopped<PublicPost[]>('无效的楼层。');
    }
    const batch: number[] = ids.slice();
    const params: string = batch.map((id: number): string => `post_ids%5B%5D=${id}`).join('&');
    return this.request.read<PublicPost[]>(`/t/${topicId}/posts.json?${params}&include_suggested=false`,
      (raw: string): PublicPost[] | undefined => {
        const page: DiscourseTopicDetail = JSON.parse(raw) as DiscourseTopicDetail;
        if (page.id !== undefined && page.id !== topicId) {
          return undefined;
        }
        return mapPosts(topicId, page.post_stream?.posts, batch);
      });
  }
}
