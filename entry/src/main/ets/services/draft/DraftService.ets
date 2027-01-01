import { Draft, DraftAction, DraftPage, DraftTagRef } from '../../models/Draft';
import { normalizeMessageRecipients } from '../../models/User';
import { AppConstants } from '../../common/constants/AppConstants';
import { ChallengeState, JsonNetworkClient, NetworkResult } from '../network/NetworkTypes';
import { forwardFailure, unexpectedResponse } from '../network/NetworkResults';

// 保存新主题草稿的入参。tags 用 {id,name} 对象(与官方 composer 存的结构一致)。
export interface SaveTopicDraftInput {
  draftKey: string;
  sequence: number;
  title: string;
  categoryId: number;
  tags: DraftTagRef[];
  reply: string;
  composerTimeMs: number;
  typingTimeMs: number;
}

/**
 * 保存编辑草稿的入参。
 *
 * draftKey 与回帖草稿**同为 topic_<主题id>** —— 这是官方的行为(controllers/topic.js 里
 * editPost 传的就是 topic.draft_key),不是我们偷懒。代价是同一主题下编辑草稿会顶掉回帖草稿,
 * 好处是与网页版互通:手机上改一半,网页版打开同一帖能接着改。
 */
export interface SaveEditDraftInput {
  draftKey: string;
  sequence: number;
  categoryId: number;
  reply: string;
  postId: number;
  originalText: string;
  composerTimeMs: number;
  typingTimeMs: number;
}

// 保存回帖草稿的入参。draftKey 形如 topic_<主题id>;categoryId 是主题所属分类。
export interface SaveReplyDraftInput {
  draftKey: string;
  sequence: number;
  categoryId: number;
  reply: string;
  composerTimeMs: number;
  typingTimeMs: number;
  // 定向回复某楼时带上楼号,回复整个话题为空。
  replyToPostNumber?: number;
}

// 服务端对某条草稿 key 的现状。来自 GET /drafts/{key}.json(DraftsController#show)。
export interface DraftState {
  // 服务端**到底有没有**这条草稿的行。这是客户端唯一拿得到的权威判据:本地记的
  // 「保存成功过没有」在一种情况下必然失真——某次保存被我们自己的 15s 超时判死、
  // 而服务端其实已经写成了(真机日志 10-29 00:17 那一串 409 就是这么来的)。
  exists: boolean;
  // 下一次保存/删除该带的序号(上游 DraftSequence.current)。没有行时为 0。
  sequence: number;
}

// 回帖草稿的 data 内层结构:比新主题少 title/tags,多主题所属 categoryId(对齐官方抓包)。
interface ReplyDraftData {
  reply: string;
  action: string;
  categoryId: number | null;
  tags: string[];
  archetypeId: string;
  metaData: object | null;
  composerTime: number;
  typingTime: number;
  locale: string;
  reply_to_post_number: number | null;
  reply_to_user: object | null;
}

// 编辑草稿的 data 内层结构。相对回帖草稿多 postId 与 original_text,action 为 'edit'
// (对齐官方 composer 的 _draft_serializer)。恢复时正是靠这三样把它认出来并开成编辑态。
interface EditDraftData {
  reply: string;
  action: string;
  categoryId: number | null;
  tags: string[];
  archetypeId: string;
  metaData: object | null;
  composerTime: number;
  typingTime: number;
  locale: string;
  postId: number;
  original_text: string;
}

// data 字段内层结构(POST 时序列化成 JSON 串再 URL 编码)。
interface TopicDraftData {
  reply: string;
  action: string;
  title: string;
  categoryId: number | null;
  tags: DraftTagRef[];
  archetypeId: string;
  metaData: object | null;
  composerTime: number;
  typingTime: number;
  original_text: string;
  locale: string;
  reply_to_post_number: number | null;
  reply_to_user: object | null;
}

interface DiscourseDraftSaveResponse {
  success?: string;
  draft_sequence?: number;
}

// DraftsController#show 的响应:{"draft": drafts.data 那个 JSON **字符串**, "draft_sequence": N}。
// 无行(或序不符)时 draft 为 null。兼容个别版本可能直接回对象:只要非 null 就算「有行」。
interface DiscourseDraftStateResponse {
  draft?: string | object | null;
  draft_sequence?: number;
}

interface DiscourseDraftDeleteResponse {
  success?: string;
}

// 一页拉多少条草稿。/drafts.json 支持 ?offset=&limit=,无游标,靠本页条数判是否到底。
const DRAFTS_PAGE_LIMIT: number = 30;

interface DiscourseDraftListResponse {
  drafts?: DiscourseDraft[];
}

interface DiscourseDraft {
  draft_key?: string;
  sequence?: number;
  excerpt?: string;
  created_at?: string;
  // 顶层 topic_id:回帖草稿指向所回主题;新主题/私信为 null。
  topic_id?: number | null;
  // 顶层 title:回帖草稿为所回主题的标题;新主题/私信为 null(真标题在 data.title)。
  title?: string | null;
  category_id?: number;
  // data 是内嵌 JSON 字符串,须二次 JSON.parse。
  data?: string;
}

// data 二次解析后的结构(只取展示/续写要用的字段)。
interface DiscourseDraftData {
  reply?: string;
  reply_to_post_number?: number | null;
  action?: string;
  title?: string;
  categoryId?: number | null;
  // 编辑草稿专属(action==='edit'):被编辑楼 id 与开始编辑时的服务端原文。
  postId?: number;
  original_text?: string;
  // 新主题草稿里 tags 是对象数组 {id,name};其余类型多为空数组。兼容字符串数组。
  tags?: (DiscourseDraftTag | string)[];
  // Discourse composer 的 recipients 是逗号分隔的名称，兼容旧版 to 数组。
  recipients?: string;
  to?: (DiscourseDraftTo | string)[];
}

// 私信草稿 data.to 数组里的一人(对象形态常见字段是 username)。
interface DiscourseDraftTo {
  username?: string;
  type?: string;
}

interface DiscourseDraftTag {
  id?: number;
  name?: string;
}

// 草稿数据服务:解析 /drafts.json。分页用 offset 累加(接口无 more_url)。
export class DraftService {
  private bridge: JsonNetworkClient;

  constructor(bridge: JsonNetworkClient) {
    this.bridge = bridge;
  }

  async getPage(offset: number): Promise<NetworkResult<DraftPage>> {
    // 整页都是坏行时列表没有可触发 onReachEnd 的行，跳过至多两页，避免持续拉取异常数据。
    let result = await this.fetchPage(offset);
    for (let skipped = 0; result.success && result.data && result.data.hasMore && result.data.drafts.length === 0; skipped++) {
      if (skipped >= 2) {
        return unexpectedResponse<DraftPage>(result.statusCode, result.challengeState, '连续多页草稿无法识别。');
      }
      result = await this.fetchPage(result.data.nextOffset);
    }
    return result;
  }

  // 保存回帖草稿:draft_key 固定为 topic_<主题id>,故同一主题只会有一条草稿(不像新主题每开一次新建一条)。
  // data 比新主题少 title/tags(回帖没有这两样),多带主题所属 categoryId(对齐官方抓包)。
  async saveReplyDraft(input: SaveReplyDraftInput): Promise<NetworkResult<number>> {
    const data: ReplyDraftData = {
      reply: input.reply,
      action: 'reply',
      categoryId: input.categoryId >= 0 ? input.categoryId : null,
      tags: [],
      archetypeId: 'regular',
      metaData: null,
      composerTime: Math.max(0, Math.round(input.composerTimeMs)),
      typingTime: Math.max(0, Math.round(input.typingTimeMs)),
      locale: '',
      reply_to_post_number: input.replyToPostNumber !== undefined ? input.replyToPostNumber : null,
      reply_to_user: null
    };
    return this.postDraft(input.draftKey, input.sequence, JSON.stringify(data));
  }

  /** 保存编辑草稿。与回帖草稿同 key,靠 data 里的 action='edit' + postId 区分。 */
  async saveEditDraft(input: SaveEditDraftInput): Promise<NetworkResult<number>> {
    const data: EditDraftData = {
      reply: input.reply,
      action: DraftAction.EDIT,
      categoryId: input.categoryId >= 0 ? input.categoryId : null,
      tags: [],
      archetypeId: 'regular',
      metaData: null,
      composerTime: Math.max(0, Math.round(input.composerTimeMs)),
      typingTime: Math.max(0, Math.round(input.typingTimeMs)),
      locale: '',
      postId: input.postId,
      original_text: input.originalText
    };
    return this.postDraft(input.draftKey, input.sequence, JSON.stringify(data));
  }

  // 保存草稿:POST /drafts.json,**表单编码**(不是 JSON body)。
  // 字段对齐官方抓包:draft_key / sequence / data(URL 编码的 JSON 串) / owner / force_save。
  // 响应 {"success":"OK","draft_sequence":N},N 是下一次该带的序号,调用方需存回。
  async saveTopicDraft(input: SaveTopicDraftInput): Promise<NetworkResult<number>> {
    // data 内层 JSON 结构照官方 composer 原样构造(字段少一个都可能被服务端忽略)。
    const data: TopicDraftData = {
      reply: input.reply,
      action: 'createTopic',
      title: input.title,
      categoryId: input.categoryId >= 0 ? input.categoryId : null,
      tags: input.tags,
      archetypeId: 'regular',
      metaData: null,
      composerTime: Math.max(0, Math.round(input.composerTimeMs)),
      typingTime: Math.max(0, Math.round(input.typingTimeMs)),
      original_text: '',
      locale: '',
      reply_to_post_number: null,
      reply_to_user: null
    };
    return this.postDraft(input.draftKey, input.sequence, JSON.stringify(data));
  }

  // 保存草稿的公共出口:表单拼装 + 发送 + 取回新序号。新主题/回帖只是 data 内层不同。
  // 409 表示其他窗口/设备可能有更新。没有比较远端内容和用户确认前不得 force_save,
  // 原样返回失败,由调用方保留本地编辑内容,避免静默覆盖另一端的草稿。
  private async postDraft(draftKey: string, sequence: number, dataJson: string): Promise<NetworkResult<number>> {
    const body: string = `draft_key=${encodeURIComponent(draftKey)}` +
      `&sequence=${sequence}` +
      `&data=${encodeURIComponent(dataJson)}` +
      `&owner=${encodeURIComponent(DraftService.ownerId())}` +
      '&force_save=false';

    const response: NetworkResult<string> = await this.bridge.postForm('/drafts.json', body, {
      notifyChallenge: false,
      referrer: `${AppConstants.BASE_URL}/`
    });
    if (!response.success) {
      return {
        success: false,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        error: response.error
      };
    }
    if (response.data === undefined) {
      return unexpectedResponse<number>(response.statusCode, response.challengeState, '站点草稿保存响应为空。');
    }
    try {
      const payload: DiscourseDraftSaveResponse = JSON.parse(response.data) as DiscourseDraftSaveResponse;
      // HTTP 成功不等于草稿已落地。必须有明确确认和权威序号，否则保留调用方的失败快照。
      // 首次保存合法序号为 0，不能用 truthy 检查或回退到旧 sequence。
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload) ||
        payload.success !== 'OK' || typeof payload.draft_sequence !== 'number' ||
        !Number.isSafeInteger(payload.draft_sequence) || payload.draft_sequence < 0) {
        return unexpectedResponse<number>(response.statusCode, response.challengeState, '站点未确认草稿已保存。');
      }
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: payload.draft_sequence
      };
    } catch (error) {
      return unexpectedResponse<number>(response.statusCode, response.challengeState, '站点草稿保存响应不是有效 JSON。');
    }
  }

  // 读服务端对这条草稿 key 的现状:有没有行 + 权威序号。**不带 sequence 参数**,上游于是用
  // DraftSequence.current(user, key) 作 seq,拿到的就是服务端自己的那份(见 #show)。
  async getDraftState(draftKey: string): Promise<NetworkResult<DraftState>> {
    const path: string = `/drafts/${encodeURIComponent(draftKey)}.json`;
    const response: NetworkResult<string> = await this.bridge.getJson(path, {
      referrer: `${AppConstants.BASE_URL}/my/activity/drafts`
    });
    if (!response.success) {
      return forwardFailure<DraftState>(response);
    }
    if (response.data === undefined) {
      return unexpectedResponse<DraftState>(response.statusCode, response.challengeState, '站点草稿状态响应为空。');
    }
    try {
      const payload: DiscourseDraftStateResponse = JSON.parse(response.data) as DiscourseDraftStateResponse;
      const raw: string | object | null | undefined = payload.draft;
      let exists: boolean = raw !== undefined && raw !== null;
      if (typeof raw === 'string') {
        exists = raw.trim().length > 0;
      }
      const state: DraftState = {
        exists: exists,
        sequence: typeof payload.draft_sequence === 'number' ? payload.draft_sequence : 0
      };
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: state
      };
    } catch (error) {
      return unexpectedResponse<DraftState>(response.statusCode, response.challengeState, '站点草稿状态响应不是有效 JSON。');
    }
  }

  /**
   * 先问服务端现状、再删。data=true 是「确有一行被删掉」,data=false 是「服务端本来没有」
   * (那种情况连 DELETE 都不发)。
   *
   * 为什么不能像原来那样直接拿本地序号去删:上游 Draft#clear 要求 sequence 与
   * DraftSequence.current **相等**才动手,不等就抛 OutOfSequence,而 DraftsController#destroy
   * 把这个异常 rescue 掉、照样回 {"success":"OK"}(注释原话:「回错误会让 composer 出问题」)。
   * 也就是**删掉了和没删掉在响应上一模一样**。本地序号只要经历过一次「被本地超时判死、
   * 服务端却写成了」的保存就会过期,于是删除静默落空 —— 草稿箱里就留下一条内容等于已发出
   * 回复的僵尸草稿(用户报的现象,真机日志已实证)。读一次现状,删除才既打得中、又知道值不值得打。
   */
  async deleteDraftByServerState(draftKey: string): Promise<NetworkResult<boolean>> {
    const state: NetworkResult<DraftState> = await this.getDraftState(draftKey);
    if (!state.success || state.data === undefined) {
      // 读不到现状就不删:此刻手里那个序号无法证其实,发出去大概率是一条「成功但没删」的假日志。
      return forwardFailure<boolean, DraftState>(state);
    }
    if (!state.data.exists) {
      return {
        success: true,
        statusCode: state.statusCode,
        challengeState: state.challengeState,
        data: false
      };
    }
    return this.deleteDraft(draftKey, state.data.sequence);
  }

  // 删除草稿:DELETE /drafts/<draft_key>.json,**sequence 在表单 body 里**(不是 query)。
  // 发帖成功后清理、或用户手动删都走它。
  async deleteDraft(draftKey: string, sequence: number): Promise<NetworkResult<boolean>> {
    const path: string = `/drafts/${encodeURIComponent(draftKey)}.json`;
    const body: string = `draft_key=${encodeURIComponent(draftKey)}&sequence=${sequence}`;
    const response: NetworkResult<string> = await this.bridge.deleteForm(path, body, {
      referrer: `${AppConstants.BASE_URL}/my/activity/drafts`
    });
    if (!response.success) {
      return forwardFailure<boolean>(response);
    }
    if (response.data === undefined) {
      return unexpectedResponse<boolean>(response.statusCode, response.challengeState, '站点删除草稿响应为空。');
    }
    try {
      const payload: DiscourseDraftDeleteResponse = JSON.parse(response.data) as DiscourseDraftDeleteResponse;
      if (payload.success !== 'OK') {
        return unexpectedResponse<boolean>(response.statusCode, response.challengeState, '站点未确认草稿已删除。');
      }
    } catch (error) {
      return unexpectedResponse<boolean>(response.statusCode, response.challengeState, '站点删除草稿响应不是有效 JSON。');
    }
    return {
      success: true,
      statusCode: response.statusCode,
      challengeState: response.challengeState,
      data: true
    };
  }

  // owner:官方 composer 传的客户端标识(32 位十六进制),服务端据此判断「是不是同一端在改」。
  // 全 App 一个即可,进程内生成一次复用。
  private static owner: string = '';

  private static ownerId(): string {
    if (DraftService.owner.length === 0) {
      let hex: string = '';
      while (hex.length < 32) {
        hex += Math.floor(Math.random() * 16).toString(16);
      }
      DraftService.owner = hex;
    }
    return DraftService.owner;
  }

  private async fetchPage(offset: number): Promise<NetworkResult<DraftPage>> {
    const response: NetworkResult<string> = await this.bridge.getJson(`/drafts.json?offset=${offset}&limit=${DRAFTS_PAGE_LIMIT}`);
    if (!response.success) {
      return forwardFailure<DraftPage>(response);
    }
    if (response.data === undefined) {
      return unexpectedResponse<DraftPage>(response.statusCode, response.challengeState, '站点草稿响应为空。');
    }

    try {
      const payload: DiscourseDraftListResponse = JSON.parse(response.data) as DiscourseDraftListResponse;
      if (!Array.isArray(payload.drafts)) {
        return unexpectedResponse<DraftPage>(response.statusCode, response.challengeState, '站点草稿列表格式异常。');
      }
      const source: DiscourseDraft[] = payload.drafts;
      const drafts: Draft[] = [];
      for (let index: number = 0; index < source.length; index++) {
        const mapped: Draft | undefined = this.mapDraft(source[index]);
        if (mapped) {
          drafts.push(mapped);
        }
      }
      const page: DraftPage = {
        drafts: drafts,
        nextOffset: offset + source.length,
        // 本页拿满 limit 才可能还有下一页。
        hasMore: source.length >= DRAFTS_PAGE_LIMIT
      };
      return {
        success: true,
        statusCode: response.statusCode,
        challengeState: response.challengeState,
        data: page
      };
    } catch (error) {
      return unexpectedResponse<DraftPage>(response.statusCode, response.challengeState, '站点草稿响应不是有效 JSON。');
    }
  }

  private mapDraft(source: DiscourseDraft): Draft | undefined {
    if (!source || typeof source.draft_key !== 'string' || source.draft_key.length === 0) {
      return undefined;
    }
    const data: DiscourseDraftData = this.parseData(source.data);
    const action: DraftAction = this.toAction(data.action);

    // 标题:新主题/私信取 data.title;回帖取顶层 title(所回主题标题)。
    // 真实标题允许为空(只写了正文的草稿),占位只加在 displayTitle 上——续写回填读 title,
    // 混用会把占位串写进标题输入框。
    const dataTitle: string = typeof data.title === 'string' ? data.title.trim() : '';
    const topTitle: string = typeof source.title === 'string' ? source.title.trim() : '';
    const title: string = dataTitle.length > 0 ? dataTitle : topTitle;

    const draft: Draft = {
      draftKey: source.draft_key,
      sequence: typeof source.sequence === 'number' ? source.sequence : 0,
      action: action,
      title: title,
      displayTitle: title.length > 0 ? title : '（无标题草稿）',
      excerpt: DraftService.cleanExcerpt(source.excerpt, data.reply),
      createdAt: typeof source.created_at === 'string' ? source.created_at : '',
      tags: this.mapTags(data.tags),
      reply: typeof data.reply === 'string' ? data.reply : ''
    };
    if (action === DraftAction.PRIVATE_MESSAGE) {
      // 私信冲突核对需要精确的远端基线，不能用列表标题或占位文字覆盖空标题。
      draft.title = typeof data.title === 'string' ? data.title : '';
      // 0 是真实的首存版本。缺失或异常的版本只供预览，不能拿 0 去删稿。
      if (typeof source.sequence !== 'number' || !Number.isSafeInteger(source.sequence) || source.sequence < 0) {
        draft.sequence = -1;
      }
      draft.recipientUsernames = this.messageRecipients(data);
    }
    if (typeof source.topic_id === 'number') {
      draft.topicId = source.topic_id;
    }
    if (typeof data.reply_to_post_number === 'number' && Number.isSafeInteger(data.reply_to_post_number) &&
      data.reply_to_post_number > 0) {
      draft.replyToPostNumber = data.reply_to_post_number;
    }
    // 编辑草稿:两个字段缺一不可 —— 缺 postId 不知道改哪一楼,缺 original_text 就失去了
    // 409 冲突比对的基线。任缺其一都不认作编辑草稿,宁可退化成普通草稿也不能开成半残的编辑态。
    if (typeof data.postId === 'number' && data.postId > 0 && typeof data.original_text === 'string') {
      draft.postId = data.postId;
      draft.originalText = data.original_text;
    }
    // 分类:优先 data.categoryId(续写要用),回退顶层 category_id。
    if (typeof data.categoryId === 'number') {
      draft.categoryId = data.categoryId;
    } else if (typeof source.category_id === 'number') {
      draft.categoryId = source.category_id;
    }
    return draft;
  }

  private messageRecipients(data: DiscourseDraftData): string[] {
    const current = typeof data.recipients === 'string' ? normalizeMessageRecipients(data.recipients.split(',')) : [];
    if (data.to === undefined) return current;
    if (!Array.isArray(data.to)) return [];
    const names: string[] = [];
    for (const entry of data.to) {
      if (typeof entry === 'string') {
        names.push(entry);
      } else if (entry && typeof entry.username === 'string' && (entry.type === undefined || entry.type === 'user')) {
        names.push(entry.username);
      } else {
        return [];
      }
    }
    const legacy = normalizeMessageRecipients(names);
    if (data.recipients === undefined) return legacy;
    // 两份名单同时出现时必须一致，不猜哪一份更新。
    return current.join(',').toLowerCase() === legacy.join(',').toLowerCase() ? current : [];
  }

  private parseData(raw?: string): DiscourseDraftData {
    if (typeof raw !== 'string' || raw.length === 0) {
      return {};
    }
    try {
      const data = JSON.parse(raw) as DiscourseDraftData;
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch (error) {
      return {};
    }
  }

  private toAction(action?: string): DraftAction {
    if (action === DraftAction.NEW_TOPIC) {
      return DraftAction.NEW_TOPIC;
    }
    if (action === DraftAction.REPLY) {
      return DraftAction.REPLY;
    }
    if (action === DraftAction.PRIVATE_MESSAGE) {
      return DraftAction.PRIVATE_MESSAGE;
    }
    if (action === DraftAction.EDIT) {
      return DraftAction.EDIT;
    }
    return DraftAction.OTHER;
  }

  // 草稿里的 tags 通常是 {id,name} 对象;老数据可能是纯字符串,此时 id 记 0(续写仍能按名提交)。
  private mapTags(tags?: (DiscourseDraftTag | string)[]): DraftTagRef[] {
    const result: DraftTagRef[] = [];
    if (!tags) {
      return result;
    }
    for (let index: number = 0; index < tags.length; index++) {
      const tag: DiscourseDraftTag | string = tags[index];
      if (typeof tag === 'string') {
        if (tag.length > 0) {
          result.push({ id: 0, name: tag });
        }
      } else if (tag && typeof tag.name === 'string' && tag.name.length > 0) {
        result.push({ id: typeof tag.id === 'number' ? tag.id : 0, name: tag.name });
      }
    }
    return result;
  }

  // 正文预览清洗:草稿正文是 Markdown/BBCode,列表里只做两行预览,把图片占位与引用块噪音收干净。
  static cleanExcerpt(excerpt?: string, reply?: string): string {
    let text: string = typeof excerpt === 'string' && excerpt.length > 0
      ? excerpt
      : (typeof reply === 'string' ? reply : '');
    // ![alt](upload://xxx) / ![alt](http...) 图片 → [图片]
    text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]');
    // [quote=...] ... [/quote] 引用块整段去掉(跨行)
    text = text.replace(/\[quote=[^\]]*\][\s\S]*?\[\/quote\]/g, '');
    // 折叠多余空行/空白
    text = text.replace(/\s+/g, ' ').trim();
    return text;
  }
}
