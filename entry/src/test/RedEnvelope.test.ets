import { describe, it, expect } from '@ohos/hypium';
import { RedEnvelopeLink } from '../main/ets/services/credit/RedEnvelopeLink';
import { RedEnvelopeParser } from '../main/ets/services/credit/RedEnvelopeParser';
import { LdcCreditParser } from '../main/ets/services/credit/LdcCreditParser';
import { buildRedEnvelopeRouteParam, isRedEnvelopeRouteParam } from '../main/ets/navigation/AppRoutes';
import { RedEnvelopeService, RedEnvelopeNetworkClient } from '../main/ets/services/credit/RedEnvelopeService';
import { RedEnvelopeController, RedEnvelopePhase } from '../main/ets/services/credit/RedEnvelopeController';
import { ChallengeState, NetworkErrorCode, NetworkFailureKind, NetworkResult } from '../main/ets/services/network/NetworkTypes';
import { LinkRouter, LinkTargetKind } from '../main/ets/services/content/LinkRouter';
import { CookedHtmlParser } from '../main/ets/services/content/CookedHtmlParser';
import { RichBlockType } from '../main/ets/services/content/RichContentTypes';

const ID: string = '18446744073709551615';
const URL: string = `https://credit.linux.do/redenvelope/${ID}`;
const ENVELOPE: string = `{"id":"${ID}","creator_id":"123","creator_username":"alice",` +
  '"type":"random","total_amount":"100.00","remaining_amount":"90.50",' +
  '"total_count":10,"remaining_count":9,"greeting":"祝你开心","status":"active",' +
  '"expires_at":"2099-01-01T00:00:00Z","created_at":"2026-11-04T00:00:00Z"}';
const CLAIM: string = `{"id":"555","red_envelope_id":"${ID}","user_id":"456",` +
  '"username":"bob","amount":"9.50","claimed_at":"2026-11-04T01:00:00Z"}';

function detailBody(claimed: boolean = false): string {
  return `{"error_msg":"","data":{"red_envelope":${ENVELOPE},"claims":[${CLAIM}]` +
    (claimed ? `,"user_claimed":${CLAIM}` : '') + '}}';
}

function response(body: string, status: number = 200): NetworkResult<string> {
  return { success: status === 200, statusCode: status, challengeState: ChallengeState.NONE, data: body };
}

class FakeCreditClient implements RedEnvelopeNetworkClient {
  reads: number = 0;
  writes: number = 0;
  lastId: string = '';
  detail: NetworkResult<string> = response(detailBody());
  claim: NetworkResult<string> = response(`{"error_msg":"","data":{"amount":"9.50","red_envelope":${ENVELOPE}}}`);
  pendingClaim?: Promise<NetworkResult<string>>;
  pendingDetail?: Promise<NetworkResult<string>>;

  requestRedEnvelope(id: string, claim: boolean): Promise<NetworkResult<string>> {
    this.lastId = id;
    if (claim) {
      this.writes++;
      return this.pendingClaim ? this.pendingClaim : Promise.resolve(this.claim);
    }
    this.reads++;
    return this.pendingDetail ? this.pendingDetail : Promise.resolve(this.detail);
  }
}

export default function redEnvelopeTest() {
  describe('redEnvelopeTest', () => {
    it('recognizesOnlyOfficialHttpsLinksWithoutLosingUint64Precision', 0, () => {
      expect(RedEnvelopeLink.idFromUrl(URL)).assertEqual(ID);
      expect(RedEnvelopeLink.idFromUrl(`//credit.linux.do/redenvelope/${ID}/?from=share#open`)).assertEqual(ID);
      expect(RedEnvelopeLink.idFromUrl('https://CREDIT.LINUX.DO:443/redenvelope/123')).assertEqual('123');
      const invalid: string[] = ['http://credit.linux.do/redenvelope/1',
        'https://credit.linux.do.evil.test/redenvelope/1', 'https://credit.linux.do@evil.test/redenvelope/1',
        'https://credit.linux.do:444/redenvelope/1', 'https://credit.linux.do/redenvelope/1/claim',
        'https://credit.linux.do/redenvelope/18446744073709551616',
        'https://credit.linux.do/redenvelope/0', 'https://credit.linux.do/redenvelope/1e3',
        'https://credit.linux.do/redenvelope/12%2f3', '/redenvelope/123'];
      invalid.forEach((url: string) => expect(RedEnvelopeLink.idFromUrl(url)).assertEqual(''));
      expect(LinkRouter.resolve(URL).kind).assertEqual(LinkTargetKind.RED_ENVELOPE);
      expect(LinkRouter.resolve(URL).redEnvelopeId).assertEqual(ID);
      expect(buildRedEnvelopeRouteParam(ID).id).assertEqual(ID);
      expect(isRedEnvelopeRouteParam(buildRedEnvelopeRouteParam(ID))).assertTrue();
      expect(isRedEnvelopeRouteParam(buildRedEnvelopeRouteParam('12/claim'))).assertFalse();
    });

    it('rendersStandaloneLinksAndOneboxesAsCardsButKeepsSurroundingText', 0, () => {
      expect(CookedHtmlParser.parse(`<p><a href="${URL}">领取红包</a></p>`)[0].type)
        .assertEqual(RichBlockType.RED_ENVELOPE);
      expect(CookedHtmlParser.parse(`<a href="${URL}">领取红包</a>`)[0].type)
        .assertEqual(RichBlockType.RED_ENVELOPE);
      const box = CookedHtmlParser.parse(`<aside class="onebox"><header class="source"><a href="${URL}">Credit</a></header>` +
        `<article class="onebox-body"><h3><a href="${URL}">你收到一个LDC红包</a></h3></article></aside>`)[0];
      expect(box.type).assertEqual(RichBlockType.RED_ENVELOPE);
      expect(box.href).assertEqual(URL);
      const text = CookedHtmlParser.parse(`<p>谢谢，<a href="${URL}">红包在这里</a>，祝好运</p>`)[0];
      expect(text.type).assertEqual(RichBlockType.PARAGRAPH);
      expect(text.inlines?.length).assertEqual(3);
      expect(CookedHtmlParser.parse('<p><a href="https://credit.linux.do.evil.test/redenvelope/1">红包</a></p>')[0].type)
        .assertEqual(RichBlockType.PARAGRAPH);
    });

    it('opensLinkedRedEnvelopeCoversAsEnvelopesInsteadOfImageViewer', 0, () => {
      const card = CookedHtmlParser.parse(`<p><a href="${URL}"><img src="https://credit.linux.do/red-envelope.svg"></a></p>`)[0];
      expect(card.type).assertEqual(RichBlockType.RED_ENVELOPE);
      expect(card.href).assertEqual(URL);
      const normal = CookedHtmlParser.parse('<p><a href="https://example.com/photo.png"><img src="https://example.com/thumb.png"></a></p>')[0];
      expect(normal.type).assertEqual(RichBlockType.IMAGE);
    });

    it('parsesOfficialDetailsAndKeepsMoneyAndIdsAsStrings', 0, () => {
      const detail = RedEnvelopeParser.detail(detailBody(true));
      expect(detail?.envelope.id).assertEqual(ID);
      expect(detail?.envelope.remainingAmount).assertEqual('90.50');
      expect(detail?.userClaimed?.amount).assertEqual('9.50');
      expect(detail?.claims[0].username).assertEqual('bob');
      expect(RedEnvelopeParser.detail(detailBody().replace('"remaining_count":9', '"remaining_count":"9"'))).assertNull();
      expect(RedEnvelopeParser.detail(detailBody().replace('"total_amount":"100.00"', '"total_amount":100'))).assertNull();
      expect(RedEnvelopeParser.detail(detailBody().replace('"error_msg":""', '"error_msg":"红包已过期"'))).assertNull();
      expect(RedEnvelopeParser.detail('{"data":null}')).assertNull();
      expect(RedEnvelopeParser.detail('null')).assertNull();
      expect(RedEnvelopeParser.detail('<html>login</html>')).assertNull();
    });

    it('requiresAValidCreditUserBeforeCompletingLogin', 0, () => {
      expect(LdcCreditParser.parseUserInfo('{"error_msg":"","data":{"username":"alice"}}')?.username).assertEqual('alice');
      expect(LdcCreditParser.parseUserInfo('{"error_msg":"未登录","data":{"username":"alice"}}')).assertNull();
      expect(LdcCreditParser.parseUserInfo('{"error_msg":"","data":{}}')).assertNull();
    });

    it('refusesInvalidIdsAndMismatchedServerIdsBeforeEnablingClaim', 0, async () => {
      const client = new FakeCreditClient();
      const service = new RedEnvelopeService(client);
      expect((await service.claim('1/../../transfer')).success).assertFalse();
      expect(client.writes).assertEqual(0);
      expect((await service.getDetail('123')).success).assertFalse();
      expect((await service.getDetail(ID)).data?.envelope.id).assertEqual(ID);
    });

    it('preservesCreditBusinessErrorsAndIndependentLogin', 0, async () => {
      const client = new FakeCreditClient();
      const service = new RedEnvelopeService(client);
      client.claim = response('{"error_msg":"红包已领完","data":null}', 400);
      expect((await service.claim(ID)).error?.userReason).assertEqual('红包已领完');
      client.detail = response('{"error_msg":"未登录","data":null}', 401);
      expect((await service.getDetail(ID)).notLoggedIn).assertTrue();
      const controller = new RedEnvelopeController(ID, service);
      await controller.load();
      expect(controller.phase).assertEqual(RedEnvelopePhase.LOGIN);
      expect(client.writes).assertEqual(1);
    });

    it('doesNotClaimOnLoadAndOnlySendsOneRequestForDoubleTap', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      expect(client.writes).assertEqual(0);
      let finish: (value: NetworkResult<string>) => void = () => {};
      client.pendingClaim = new Promise<NetworkResult<string>>((resolve) => { finish = resolve; });
      const first = controller.claim();
      await controller.claim();
      expect(client.writes).assertEqual(1);
      expect(controller.claiming).assertTrue();
      finish(client.claim);
      await first;
      expect(controller.amount()).assertEqual('9.50');
      expect(controller.canClaim()).assertFalse();
    });

    it('reconcilesTimeoutWithReadOnlyRequestsAndNeverAutomaticallyReposts', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      client.claim = { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'timeout', requiresChallenge: false } };
      await controller.claim();
      expect(client.writes).assertEqual(1);
      expect(client.reads).assertEqual(2);
      expect(controller.uncertain).assertTrue();
      expect(controller.canClaim()).assertFalse();
      await controller.claim();
      await controller.load();
      expect(client.writes).assertEqual(1);
      client.detail = response(detailBody(true));
      await controller.load();
      expect(controller.amount()).assertEqual('9.50');
      expect(controller.uncertain).assertFalse();
    });

    it('blocksExpiredFinishedAndPreviouslyClaimedEnvelopes', 0, async () => {
      const variants: string[] = [detailBody().replace('2099-01-01', '2020-01-01'),
        detailBody().replace('"remaining_count":9', '"remaining_count":0'), detailBody(true)];
      for (let index: number = 0; index < variants.length; index++) {
        const client = new FakeCreditClient();
        client.detail = response(variants[index]);
        const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
        await controller.load();
        expect(controller.canClaim()).assertFalse();
        await controller.claim();
        expect(client.writes).assertEqual(0);
      }
    });

    it('allowsAnotherManualAttemptAfterKnownUncommittedBusyResponse', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      client.claim = response('{"error_msg":"太火爆啦，稍后再试试吧~","data":null}', 500);
      await controller.claim();
      expect(client.writes).assertEqual(1);
      expect(controller.uncertain).assertFalse();
      expect(controller.canClaim()).assertTrue();
      expect(controller.message).assertEqual('太火爆啦，稍后再试试吧~');
      await controller.claim();
      expect(client.writes).assertEqual(2);
    });

    it('doesNotLockAnAttemptThatWasNeverSent', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      client.claim = { success: false, statusCode: 0, challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'origin unavailable', requiresChallenge: false,
          failureKind: NetworkFailureKind.LOCAL_ABORT } };
      await controller.claim();
      expect(controller.uncertain).assertFalse();
      expect(controller.canClaim()).assertTrue();
      expect(client.writes).assertEqual(1);
    });

    it('clearsPreviousAccountsAmountAfterCreditSessionExpires', 0, async () => {
      const client = new FakeCreditClient();
      client.detail = response(detailBody(true));
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      expect(controller.amount()).assertEqual('9.50');
      client.detail = response('{"error_msg":"未登录","data":null}', 401);
      await controller.load();
      expect(controller.amount()).assertEqual('');
      client.detail = response(detailBody());
      await controller.load();
      expect(controller.amount()).assertEqual('');
      expect(controller.canClaim()).assertTrue();
    });

    it('ignoresLateCompletionAfterLeavingPage', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      let finish: (value: NetworkResult<string>) => void = () => {};
      client.pendingClaim = new Promise<NetworkResult<string>>((resolve) => { finish = resolve; });
      const request = controller.claim();
      controller.dispose();
      finish(client.claim);
      await request;
      expect(controller.amount()).assertEqual('');
      expect(client.reads).assertEqual(1);
    });

    it('discardsOldDocumentReadsAndLoadsImmediatelyAfterLoginNavigation', 0, async () => {
      const client = new FakeCreditClient();
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      let finish: (value: NetworkResult<string>) => void = () => {};
      client.pendingDetail = new Promise<NetworkResult<string>>((resolve) => { finish = resolve; });
      const oldRead = controller.load();
      controller.invalidateRead();
      client.pendingDetail = undefined;
      await controller.load();
      expect(controller.phase).assertEqual(RedEnvelopePhase.READY);
      finish(response('{"error_msg":"未登录","data":null}', 401));
      await oldRead;
      expect(controller.phase).assertEqual(RedEnvelopePhase.READY);
      expect(controller.loading).assertFalse();
      expect(client.writes).assertEqual(0);
    });

    it('usesLatestAccountDetailsAfterReturningFromWeb', 0, async () => {
      const client = new FakeCreditClient();
      client.detail = response(detailBody(true));
      const controller = new RedEnvelopeController(ID, new RedEnvelopeService(client));
      await controller.load();
      client.detail = response(detailBody());
      await controller.load();
      expect(controller.amount()).assertEqual('');
      expect(controller.canClaim()).assertTrue();
    });
  });
}
