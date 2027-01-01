import { describe, it, expect, beforeAll, afterAll } from '@ohos/hypium';
import { SiteFixture } from './SiteFixture';
import { DraftService } from '../main/ets/services/draft/DraftService';
import { DraftState, SaveReplyDraftInput } from '../main/ets/services/draft/DraftService';
import { DraftEventBus } from '../main/ets/services/draft/DraftEventBus';
import {
  ChallengeState,
  JsonNetworkClient,
  JsonRequestOptions,
  NetworkResult
} from '../main/ets/services/network/NetworkTypes';

class FakeBridge implements JsonNetworkClient {
  private result: NetworkResult<string>;
  requestedPath: string = '';
  requestedBody: string = '';
  requestedReferrer: string = '';

  constructor(result: NetworkResult<string>) {
    this.result = result;
  }

  getJson(path: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }

  postForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }

  postJson(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }

  putJson(path: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }

  putForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }

  deleteForm(path: string, body: string, options?: JsonRequestOptions): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    this.requestedBody = body;
    this.requestedReferrer = options?.referrer ? options.referrer : '';
    return Promise.resolve(this.result);
  }

  uploadImage(base64: string, fileName: string, mimeType: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }
}

function ok(payload: string): NetworkResult<string> {
  return { success: true, statusCode: 200, challengeState: ChallengeState.NONE, data: payload };
}

function fail(statusCode: number, payload: string): NetworkResult<string> {
  return { success: false, statusCode: statusCode, challengeState: ChallengeState.NONE, data: payload };
}

/**
 * 按动词排队回包的假桥:保存草稿要验「撞 409 之后没有自动强制覆盖」,
 * 删除要验「发没发、带的序号是谁的」——这些都取决于**同一次调用里的第几跳**,
 * 原来那个 FakeBridge 只会对每个请求回同一份结果,记不了次序。
 */
class ScriptedBridge implements JsonNetworkClient {
  postBodies: string[] = [];
  deleteBodies: string[] = [];
  getPaths: string[] = [];
  private postResults: NetworkResult<string>[];
  private getResults: NetworkResult<string>[];
  private deleteResults: NetworkResult<string>[];
  private postIndex: number = 0;
  private getIndex: number = 0;
  private deleteIndex: number = 0;

  constructor(postResults: NetworkResult<string>[], getResults: NetworkResult<string>[],
    deleteResults: NetworkResult<string>[]) {
    this.postResults = postResults;
    this.getResults = getResults;
    this.deleteResults = deleteResults;
  }

  private next(queue: NetworkResult<string>[], index: number): NetworkResult<string> {
    // 队列走完就回一个无害的成功,免得测试因为多问一跳而莫名其妙地红。
    if (index >= queue.length) {
      return ok('{"success":"OK"}');
    }
    return queue[index];
  }

  getJson(path: string): Promise<NetworkResult<string>> {
    this.getPaths.push(path);
    const result: NetworkResult<string> = this.next(this.getResults, this.getIndex);
    this.getIndex += 1;
    return Promise.resolve(result);
  }

  postForm(path: string, body: string): Promise<NetworkResult<string>> {
    this.postBodies.push(`${path} ${body}`);
    const result: NetworkResult<string> = this.next(this.postResults, this.postIndex);
    this.postIndex += 1;
    return Promise.resolve(result);
  }

  postJson(path: string, body: string): Promise<NetworkResult<string>> {
    return this.postForm(path, body);
  }

  putJson(path: string): Promise<NetworkResult<string>> {
    return Promise.resolve(ok('{}'));
  }

  putForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(ok('{}'));
  }

  deleteForm(path: string, body: string): Promise<NetworkResult<string>> {
    this.deleteBodies.push(`${path} ${body}`);
    const result: NetworkResult<string> = this.next(this.deleteResults, this.deleteIndex);
    this.deleteIndex += 1;
    return Promise.resolve(result);
  }

  uploadImage(base64: string, fileName: string, mimeType: string): Promise<NetworkResult<string>> {
    return Promise.resolve(ok('{}'));
  }
}

function replyInput(sequence: number): SaveReplyDraftInput {
  const input: SaveReplyDraftInput = {
    draftKey: 'topic_42',
    sequence: sequence,
    categoryId: 5,
    reply: '那段已经发出去的回复',
    composerTimeMs: 0,
    typingTimeMs: 0
  };
  return input;
}

export default function draftServiceTest() {
  describe('draftServiceTest', () => {
    beforeAll(() => SiteFixture.pinLinuxDo());

    afterAll(() => SiteFixture.restore());

    it('keepsAllPrivateRecipientsAndFirstSaveSequence', 0, async () => {
      const data = '{"action":"privateMessage","recipients":"Alice, bob,alice","title":"原题","reply":"原文"}';
      const bridge = new FakeBridge(ok(`{"drafts":[null,{"draft_key":"new_private_message_1","sequence":0,"data":${JSON.stringify(data)}}]}`));
      const result = await new DraftService(bridge).getPage(0);
      expect(result.data?.drafts.length).assertEqual(1);
      expect(result.data?.nextOffset).assertEqual(2);
      expect(result.data?.drafts[0].sequence).assertEqual(0);
      expect(result.data?.drafts[0].title).assertEqual('原题');
      expect(result.data?.drafts[0].recipientUsernames?.join(',')).assertEqual('Alice,bob');
    });

    it('preservesLiteralPrivateTitleForRecoveryAndTrimsOnlyForDisplay', 0, async () => {
      const data = '{"action":"privateMessage","recipients":"alice","title":" 私信  ","reply":" 正文  "}';
      const bridge = new FakeBridge(ok(`{"drafts":[{"draft_key":"pm","sequence":0,"data":${JSON.stringify(data)}}]}`));
      const result = await new DraftService(bridge).getPage(0);
      expect(result.data?.drafts[0].title).assertEqual(' 私信  ');
      expect(result.data?.drafts[0].displayTitle).assertEqual('私信');
      expect(result.data?.drafts[0].reply).assertEqual(' 正文  ');
    });

    it('invalidDraftListIsNotAnEmptyInbox', 0, async () => {
      const result = await new DraftService(new FakeBridge(ok('{"drafts":"invalid"}'))).getPage(30);
      expect(result.success).assertFalse();
      expect(result.data === undefined).assertTrue();
    });

    it('legacyRecipientsRequireTheCompleteListToAgree', 0, async () => {
      const legacy = '{"action":"privateMessage","to":[{"username":"alice"},"bob"]}';
      const conflict = '{"action":"privateMessage","to":["alice"],"recipients":"alice,bob","reply":"保留原文"}';
      const bridge = new FakeBridge(ok(`{"drafts":[{"draft_key":"a","sequence":7,"data":${JSON.stringify(legacy)}},` +
        `{"draft_key":"b","sequence":3,"data":${JSON.stringify(conflict)}}]}`));
      const result = await new DraftService(bridge).getPage(0);
      expect(result.data?.drafts[0].recipientUsernames?.join(',')).assertEqual('alice,bob');
      expect(result.data?.drafts[1].recipientUsernames?.length).assertEqual(0);
      expect(result.data?.drafts[1].reply).assertEqual('保留原文');
    });

    it('sequenceConflictDoesNotForceOverwriteAnotherWindow', 0, async () => {
      // 序号过期不能证明是本端超时,也可能是其他设备已经更新。未经确认不得强制覆盖。
      const bridge: ScriptedBridge = new ScriptedBridge(
        [fail(409, '{"errors":["草稿错误"]}'), ok('{"success":"OK","draft_sequence":6}')],
        [],
        []
      );
      const result: NetworkResult<number> = await new DraftService(bridge).saveReplyDraft(replyInput(5));

      expect(bridge.postBodies.length).assertEqual(1);
      expect(bridge.postBodies[0].indexOf('force_save=false') >= 0).assertTrue();
      expect(result.success).assertFalse();
      expect(result.statusCode).assertEqual(409);
      expect(result.data === undefined).assertTrue();
    });

    it('otherFailuresAreNotRetried', 0, async () => {
      // 限流/过大/未登录也不自动补发写入。
      const bridge: ScriptedBridge = new ScriptedBridge(
        [fail(403, '{"errors":["草稿过多"]}'), ok('{"success":"OK","draft_sequence":7}')],
        [],
        []
      );
      const result: NetworkResult<number> = await new DraftService(bridge).saveReplyDraft(replyInput(5));

      expect(bridge.postBodies.length).assertEqual(1);
      expect(result.success).assertFalse();
      expect(result.statusCode).assertEqual(403);
    });

    it('stateReadTellsWhetherARowExists', 0, async () => {
      const empty: ScriptedBridge = new ScriptedBridge([], [ok('{"draft":null,"draft_sequence":0}')], []);
      const none: NetworkResult<DraftState> = await new DraftService(empty).getDraftState('topic_42');
      expect(empty.getPaths[0]).assertEqual('/drafts/topic_42.json');
      expect(none.success).assertTrue();
      expect(none.data?.exists).assertFalse();

      const present: ScriptedBridge = new ScriptedBridge([], [ok('{"draft":"x","draft_sequence":9}')], []);
      const some: NetworkResult<DraftState> = await new DraftService(present).getDraftState('topic_42');
      expect(some.data?.exists).assertTrue();
      expect(some.data?.sequence).assertEqual(9);
    });

    it('deleteUsesTheServersSequenceNotLocals', 0, async () => {
      // 本地攥着一个过期序号(5),服务端现状是 9 → 必须按 9 删。按 5 删会静默落空却回 OK。
      const bridge: ScriptedBridge = new ScriptedBridge(
        [],
        [ok('{"draft":"x","draft_sequence":9}')],
        [ok('{"success":"OK"}')]
      );
      const result: NetworkResult<boolean> = await new DraftService(bridge).deleteDraftByServerState('topic_42');

      expect(bridge.deleteBodies.length).assertEqual(1);
      expect(bridge.deleteBodies[0]).assertEqual(
        '/drafts/topic_42.json draft_key=topic_42&sequence=9');
      expect(result.success).assertTrue();
      expect(result.data).assertTrue();
    });

    it('firstSaveWithSequenceZeroIsStillDeleted', 0, async () => {
      // 这条锁死一个真实踩过的坑:新 key 的**首次**保存走 INSERT 分支,回的序号就是 0
      // (draft_sequences 还没行,DraftSequence.current 也是 0)。曾经按「序号 > 0 才值得删」
      // 拦过一道,于是「只自动存过一次就点发送」这个最常见的情形漏删,草稿箱留下已发出的内容。
      const bridge: ScriptedBridge = new ScriptedBridge(
        [],
        [ok('{"draft":"x","draft_sequence":0}')],
        [ok('{"success":"OK"}')]
      );
      const result: NetworkResult<boolean> = await new DraftService(bridge).deleteDraftByServerState('topic_42');

      expect(bridge.deleteBodies.length).assertEqual(1);
      expect(bridge.deleteBodies[0].indexOf('sequence=0') >= 0).assertTrue();
      expect(result.data).assertTrue();
    });

    it('nothingIsDeletedWhenServerHasNoRow', 0, async () => {
      const bridge: ScriptedBridge = new ScriptedBridge([], [ok('{"draft":null,"draft_sequence":0}')], []);
      const result: NetworkResult<boolean> = await new DraftService(bridge).deleteDraftByServerState('topic_42');

      // 没行就别发 DELETE:上游对不匹配序号也回 OK,那条请求只会留下一句误导性的「删除成功」。
      expect(bridge.deleteBodies.length).assertEqual(0);
      expect(result.success).assertTrue();
      expect(result.data).assertFalse();
    });

    it('deletesDraftWithKeyAndSequence', 0, async () => {
      const bridge: FakeBridge = new FakeBridge(ok('{"success":"OK"}'));
      const service: DraftService = new DraftService(bridge);

      const result: NetworkResult<boolean> =
        await service.deleteDraft('new_private_message_1781604136983', 0);

      expect(bridge.requestedPath).assertEqual('/drafts/new_private_message_1781604136983.json');
      expect(bridge.requestedBody).assertEqual('draft_key=new_private_message_1781604136983&sequence=0');
      expect(bridge.requestedReferrer).assertEqual('https://linux.do/my/activity/drafts');
      expect(result.success).assertTrue();
      expect(result.data).assertTrue();
    });

    it('rejectsDeleteResponseWithoutSuccessConfirmation', 0, async () => {
      const bridge: FakeBridge = new FakeBridge(ok('{}'));
      const result: NetworkResult<boolean> = await new DraftService(bridge).deleteDraft('topic_42', 3);

      expect(result.success).assertFalse();
      expect(result.error?.message).assertEqual('站点未确认草稿已删除。');
    });

    it('publishesDraftDeletionToCurrentSubscribersOnly', 0, () => {
      let receivedKey: string = '';
      const unsubscribe: () => void = DraftEventBus.subscribeDeleted((draftKey: string) => {
        receivedKey = draftKey;
      });

      DraftEventBus.notifyDeleted('topic_42');
      expect(receivedKey).assertEqual('topic_42');

      unsubscribe();
      DraftEventBus.notifyDeleted('topic_43');
      expect(receivedKey).assertEqual('topic_42');
    });
  });
}
