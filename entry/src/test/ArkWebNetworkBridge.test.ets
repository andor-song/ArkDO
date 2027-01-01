import { describe, it, expect } from '@ohos/hypium';
import { rcp } from '@kit.RemoteCommunicationKit';
import { AppConstants } from '../main/ets/common/constants/AppConstants';
import { ChallengeEventBus } from '../main/ets/services/challenge/ChallengeEventBus';
import { ArkWebNetworkBridge } from '../main/ets/services/network/ArkWebNetworkBridge';
import { NativeCreditClient } from '../main/ets/services/network/NativeCreditClient';
import { NativeForumClient } from '../main/ets/services/network/NativeForumClient';
import { NativeRcpClient } from '../main/ets/services/network/NativeRcpClient';
import { ChallengeState, JsonRequestOptions, NetworkErrorCode, NetworkFailureKind,
  NetworkResult } from '../main/ets/services/network/NetworkTypes';
import { PublicDnsPolicy } from '../main/ets/services/network/PublicDnsPolicy';
import { SessionEventBus } from '../main/ets/services/session/SessionEventBus';
import { CurrentSite } from '../main/ets/services/site/CurrentSite';
import { FixtureRequest, NativeRcpFixture } from '../mock/NativeRcpFixture';

const CHALLENGE_HTML = '<html><title>Just a moment...</title><body>cf-chl</body></html>';

// Hypium 1.0.25 skips afterEach when a spec throws. Own the fixture for the whole spec.
function isolated(body: () => Promise<void>): () => Promise<void> {
  return async (): Promise<void> => {
    NativeRcpFixture.reset();
    try {
      await body();
    } finally {
      NativeRcpFixture.reset();
    }
  };
}

function requestOwner(): () => boolean {
  // Construct only, never open a session unless the kit resolved to our Local Test fixture.
  if (!(new rcp.Request('https://fixture.invalid/', 'GET', {}) instanceof FixtureRequest)) {
    throw new Error('Local Test RCP mock is not bound');
  }
  const epoch = CurrentSite.epoch;
  const version = SessionEventBus.getCurrentVersion();
  return (): boolean => CurrentSite.isCurrentEpoch(epoch) && SessionEventBus.getCurrentVersion() === version;
}

function onlyRequest(method: string, url: string): FixtureRequest {
  expect(NativeRcpFixture.requests.length).assertEqual(1);
  const request = NativeRcpFixture.requests[0];
  expect(request.method).assertEqual(method);
  expect(request.url).assertEqual(url);
  return request;
}

async function readLatest(onChallenge?: (status: number, state: ChallengeState) => void,
  options?: JsonRequestOptions): Promise<NetworkResult<string>> {
  const client = new NativeRcpClient({ mode: 'cookie', authToken: 'synthetic-forum' },
    (): string => '', requestOwner(), onChallenge);
  try {
    const result = await client.getJson('/latest.json', options);
    const request = onlyRequest('GET', 'https://linux.do/latest.json');
    expect(request.headers['Cookie']).assertEqual('_t=synthetic-forum');
    return result;
  } finally {
    client.dispose();
  }
}

function expectChallenge(result: NetworkResult<string>): void {
  expect(result.success).assertFalse();
  expect(result.statusCode).assertEqual(403);
  expect(result.challengeState).assertEqual(ChallengeState.REQUIRED);
  expect(result.error?.code).assertEqual(NetworkErrorCode.CHALLENGE_REQUIRED);
  expect(result.error?.requiresChallenge).assertTrue();
  expect(result.error?.failureKind).assertUndefined();
}

function creditClient(sessionId: string = 'synthetic-credit'): NativeCreditClient {
  return new NativeCreditClient({ sessionId: sessionId }, (): string => '', requestOwner());
}

function expectCreditHeaders(request: FixtureRequest, referer: string): void {
  const headers = request.headers;
  expect(headers['Cookie']).assertEqual('linux_do_credit_session_id=synthetic-credit');
  expect(headers['X-Requested-With']).assertEqual('XMLHttpRequest');
  expect(headers['Accept']).assertEqual('application/json');
  expect(headers['Content-Type']).assertEqual('application/json');
  expect(headers['Referer']).assertEqual(referer);
  const names = Object.keys(headers).map((name: string): string => name.toLowerCase());
  expect(names.includes('x-csrf-token')).assertFalse();
  expect(names.includes('discourse-logged-in')).assertFalse();
  expect(names.includes('user-api-key')).assertFalse();
}

function expectNotSent(result: NetworkResult<string>): void {
  expect(result.success).assertFalse();
  expect(result.statusCode).assertEqual(0);
  expect(result.challengeState).assertEqual(ChallengeState.NONE);
  expect(result.error?.failureKind).assertEqual(NetworkFailureKind.LOCAL_ABORT);
  expect(NativeRcpFixture.requests.length).assertEqual(0);
}

export default function arkWebNetworkBridgeTest() {
  describe('arkWebNetworkBridgeTest', () => {
    it('recordsHeadersAtDispatchRatherThanConstructionOrAssertion', 0, isolated(async () => {
      requestOwner();
      const headers: Record<string, string> = { 'X-Fixture': 'builder' };
      const first = new rcp.Request('https://fixture.invalid/first', 'GET', headers);
      const second = new rcp.Request('https://fixture.invalid/second', 'GET', headers);
      const session = rcp.createSession();
      try {
        NativeRcpFixture.enqueue(200, 'application/json', '{}');
        NativeRcpFixture.enqueue(200, 'application/json', '{}');
        headers['X-Fixture'] = 'one';
        await session.fetch(first);
        headers['X-Fixture'] = 'two';
        await session.fetch(second);
        headers['X-Fixture'] = 'later';
        const sent = NativeRcpFixture.requests;
        expect(sent.length).assertEqual(2);
        expect(sent[0].url).assertEqual('https://fixture.invalid/first');
        expect(sent[1].url).assertEqual('https://fixture.invalid/second');
        expect(sent[0].headers['X-Fixture']).assertEqual('one');
        expect(sent[1].headers['X-Fixture']).assertEqual('two');
      } finally {
        session.close();
      }
    }));

    it('returnsNoActiveSiteFailureBeforeSendingAnything', 0, isolated(async () => {
      const baseUrl = AppConstants.BASE_URL;
      const host = AppConstants.HOST;
      const bridge = new ArkWebNetworkBridge();
      let dnsReads = 0;
      try {
        AppConstants.setActiveSite('', '');
        bridge.setPublicClient(new NativeForumClient((): PublicDnsPolicy => {
          dnsReads++;
          return undefined;
        }));
        const result = await bridge.getJson('/latest.json');
        expect(result.success).assertFalse();
        expect(result.statusCode).assertEqual(0);
        expect(result.challengeState).assertEqual(ChallengeState.NONE);
        expect(result.error?.code).assertEqual(NetworkErrorCode.NETWORK_FAILURE);
        expect(result.error?.requiresChallenge).assertFalse();
        expect(result.error?.failureKind).assertEqual(NetworkFailureKind.NO_ACTIVE_SITE);
        // A userReason would take precedence over the NO_ACTIVE_SITE classification.
        expect(result.error?.userReason).assertUndefined();
        expect(dnsReads).assertEqual(0);
        expect(NativeRcpFixture.requests.length).assertEqual(0);
      } finally {
        AppConstants.setActiveSite(baseUrl, host);
        bridge.setPublicClient(undefined); // Disposes the guest client.
      }
    }));

    it('rejectsUnboundAccountReadsEvenWithPinnedConstants', 0, isolated(async () => {
      const baseUrl = AppConstants.BASE_URL;
      const host = AppConstants.HOST;
      try {
        AppConstants.setActiveSite('https://linux.do', 'linux.do');
        const bridge = new ArkWebNetworkBridge();
        expect(bridge.canFetch()).assertFalse();
        const result = await bridge.getJson('/latest.json');
        expect(result.success).assertFalse();
        expect(result.statusCode).assertEqual(0);
        expect(result.challengeState).assertEqual(ChallengeState.NONE);
        expect(result.error?.requiresChallenge).assertFalse();
        // Local Test has no Ability startup. Pinning constants alone does not initialize CurrentSite.
        if (CurrentSite.isLinuxDo) {
          expect(result.error?.code).assertEqual(NetworkErrorCode.NETWORK_FAILURE);
          expect(result.error?.failureKind).assertEqual(NetworkFailureKind.HOST_NOT_READY);
        } else {
          expect(result.error?.code).assertEqual(NetworkErrorCode.UNEXPECTED_RESPONSE);
          expect(result.error?.failureKind).assertEqual(NetworkFailureKind.LOCAL_ABORT);
        }
        expect(NativeRcpFixture.requests.length).assertEqual(0);
      } finally {
        AppConstants.setActiveSite(baseUrl, host);
      }
    }));

    it('returnsJsonBodyFromNativeLatestRead', 0, isolated(async () => {
      NativeRcpFixture.enqueue(200, 'application/json', '{"topic_list":{"topics":[]}}');
      const result = await readLatest();
      expect(result.success).assertTrue();
      expect(result.statusCode).assertEqual(200);
      expect(result.challengeState).assertEqual(ChallengeState.NONE);
      expect(result.data).assertEqual('{"topic_list":{"topics":[]}}');
    }));

    it('returnsChallengeRequiredForCloudflareHtml', 0, isolated(async () => {
      NativeRcpFixture.enqueue(403, 'text/html', CHALLENGE_HTML);
      expectChallenge(await readLatest());
    }));

    it('reportsCloudflareStatusAndStateToTheAccountOwnerOnce', 0, isolated(async () => {
      NativeRcpFixture.enqueue(403, 'text/html', CHALLENGE_HTML);
      const statuses: number[] = [];
      const states: ChallengeState[] = [];
      // Root, not this client, assigns the event source 'native-account-read'.
      const result = await readLatest((status: number, state: ChallengeState): void => {
        statuses.push(status);
        states.push(state);
      });
      expectChallenge(result);
      expect(statuses.length).assertEqual(1);
      expect(statuses[0]).assertEqual(403);
      expect(states[0]).assertEqual(ChallengeState.REQUIRED);
    }));

    it('canSuppressChallengeEventForInternalProbe', 0, isolated(async () => {
      NativeRcpFixture.enqueue(403, 'text/html', CHALLENGE_HTML);
      let notifications = 0;
      const result = await readLatest((): void => { notifications++; }, { notifyChallenge: false });
      expectChallenge(result);
      expect(notifications).assertEqual(0);
    }));

    it('usesCreditSessionAndXhrWithoutDiscourseCsrfForManualClaim', 0, isolated(async () => {
      const client = creditClient();
      try {
        NativeRcpFixture.enqueue(400, 'application/json', '{"error_msg":"红包已领完","data":null}');
        const result = await client.requestRedEnvelope('9007199254740993', true);
        const request = onlyRequest('POST', 'https://credit.linux.do/api/v1/redenvelope/claim');
        expect(request.body).assertEqual('{"id":"9007199254740993"}');
        expect(request.headers['Origin']).assertEqual('https://credit.linux.do');
        expectCreditHeaders(request, 'https://credit.linux.do/redenvelope/9007199254740993');
        expect(result.success).assertFalse();
        expect(result.statusCode).assertEqual(400);
        expect(result.challengeState).assertEqual(ChallengeState.NONE);
        expect(result.data).assertEqual('{"error_msg":"红包已领完","data":null}');
      } finally {
        client.dispose();
      }
    }));

    it('rejectsInvalidCreditIdBeforeDispatch', 0, isolated(async () => {
      const client = creditClient();
      try {
        expectNotSent(await client.requestRedEnvelope('12/claim', true));
      } finally {
        client.dispose();
      }
    }));

    it('checksCreditLoginOnItsOwnOriginWithoutDiscourseCsrf', 0, isolated(async () => {
      const client = creditClient();
      try {
        const body = '{"error_msg":"","data":{"username":"synthetic-user"}}';
        NativeRcpFixture.enqueue(200, 'application/json', body);
        const result = await client.getCreditSession();
        const request = onlyRequest('GET', 'https://credit.linux.do/api/v1/oauth/user-info');
        expectCreditHeaders(request, 'https://credit.linux.do/home');
        expect(request.body).assertUndefined();
        expect(result.success).assertTrue();
        expect(result.statusCode).assertEqual(200);
        expect(result.data).assertEqual(body);
      } finally {
        client.dispose();
      }
    }));

    it('marksInvalidCreditCredentialAsDefinitelyNotSent', 0, isolated(async () => {
      const client = creditClient('invalid;session');
      try {
        expectNotSent(await client.requestRedEnvelope('123', true));
      } finally {
        client.dispose();
      }
    }));

    it('rejectsForumOriginAsCreditReferrerBeforeDispatch', 0, isolated(async () => {
      const client = creditClient();
      try {
        expectNotSent(await client.getJsonWithHeaders('/api/v1/dashboard/stats/daily?days=7', [],
          'https://linux.do/home'));
      } finally {
        client.dispose();
      }
    }));

    it('keepsCreditChallengeInsideCreditPage', 0, isolated(async () => {
      const client = creditClient();
      let notifications = 0;
      const unsubscribe = ChallengeEventBus.subscribe((): void => { notifications++; });
      try {
        NativeRcpFixture.enqueue(403, 'text/html', CHALLENGE_HTML);
        const result = await client.requestRedEnvelope('123', false);
        const request = onlyRequest('GET', 'https://credit.linux.do/api/v1/redenvelope/123');
        expectCreditHeaders(request, 'https://credit.linux.do/redenvelope/123');
        expectChallenge(result);
        expect(notifications).assertEqual(0);
      } finally {
        unsubscribe();
        client.dispose();
      }
    }));
  });
}
