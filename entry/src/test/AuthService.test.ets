import { describe, it, expect } from '@ohos/hypium';
import { User } from '../main/ets/models/User';
import { AuthService } from '../main/ets/services/auth/AuthService';
import { ChallengeState, JsonNetworkClient, NetworkErrorCode, NetworkResult } from '../main/ets/services/network/NetworkTypes';
import { CookiePresence } from '../main/ets/services/web/CookieProbe';
import { SessionProbe } from '../main/ets/services/auth/AuthService';

class FakeBridge implements JsonNetworkClient {
  private result: NetworkResult<string>;
  requestedPath: string = '';

  constructor(result: NetworkResult<string>) {
    this.result = result;
  }

  getJson(path: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  postForm(path: string, body: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  putJson(path: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  postJson(path: string, body: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  putForm(path: string, body: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  deleteForm(path: string, body: string): Promise<NetworkResult<string>> {
    this.requestedPath = path;
    return Promise.resolve(this.result);
  }

  // 接口占位:本套测试不触及图片上传,只为满足 JsonNetworkClient 而实现。
  uploadImage(base64: string, fileName: string, mimeType: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.result);
  }
}

// 手动放行的 bridge:用来观察「两次 probeSession 并发时到底发了几次请求」。
class DeferredBridge implements JsonNetworkClient {
  calls: number = 0;
  private resolvers: Array<(result: NetworkResult<string>) => void> = [];

  getJson(path: string): Promise<NetworkResult<string>> {
    this.calls++;
    return new Promise<NetworkResult<string>>((resolve: (result: NetworkResult<string>) => void) => {
      this.resolvers.push(resolve);
    });
  }

  complete(result: NetworkResult<string>): void {
    const pending: Array<(result: NetworkResult<string>) => void> = this.resolvers;
    this.resolvers = [];
    for (let index: number = 0; index < pending.length; index++) {
      pending[index](result);
    }
  }

  postForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  putJson(path: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  postJson(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  putForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  deleteForm(path: string, body: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  uploadImage(base64: string, fileName: string, mimeType: string): Promise<NetworkResult<string>> {
    return Promise.resolve(this.empty());
  }

  private empty(): NetworkResult<string> {
    return { success: false, statusCode: 0, challengeState: ChallengeState.NONE };
  }
}

export default function authServiceTest() {
  describe('authServiceTest', () => {
    it('loadsCurrentUserFromDiscourseSessionPayload', 0, async () => {
      const payload: string = '{"current_user":{"id":7,"username":"linuxdo_user","name":"Linux.do User","avatar_template":"/user_avatar/linux.do/linuxdo_user/{size}/1_2.png"}}';
      const bridge: FakeBridge = new FakeBridge({
        success: true,
        statusCode: 200,
        challengeState: ChallengeState.NONE,
        data: payload
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(bridge.requestedPath).assertEqual('/session/current.json');
      expect(result.success).assertTrue();
      expect(result.data?.id).assertEqual(7);
      expect(result.data?.username).assertEqual('linuxdo_user');
      expect(result.data?.displayName).assertEqual('Linux.do User');
      expect(result.data?.avatarTemplate).assertEqual('/user_avatar/linux.do/linuxdo_user/{size}/1_2.png');
    });

    // 匿名会话的真实响应:Discourse 回 404 + 空 body(SessionController#current 的
    // render body: nil, status: 404),桥层据此判 success=false。
    // 「确认登出」需要**服务端正面证据 + cookie 明确不在**:这里显式注入 ABSENT。
    // (探测不确定/失败时不再判登出——见 SessionVerdict 与 probeKeepsLogin* 用例。)
    // 只有服务端正面证据（2xx 且没有 current_user）才确认登出；
    // 404 一律按失败上抛，由上层两振定夺（真机日志见 SessionVerdict 注释）。
    it('keepsFailureFor404EvenWithCookieAbsentUntilSecondStrike', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.NONE,
        error: {
          code: NetworkErrorCode.UNEXPECTED_RESPONSE,
          message: 'Linux.do 返回 HTTP 404。',
          requiresChallenge: false
        }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.ABSENT);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(bridge.requestedPath).assertEqual('/session/current.json');
      expect(result.success).assertFalse();
    });

    // 确认登出的唯一正面证据：2xx 且 current_user 缺失。
    it('returnsUndefinedWhenServerExplicitlyReportsNoUser', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: true,
        statusCode: 200,
        challengeState: ChallengeState.NONE,
        data: '{"current_user":null}'
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertTrue();
      expect(result.data).assertEqual(undefined);
    });

    // 带挑战态的 404 不是登出:CF 若用 404 壳子返回挑战页,必须继续走过盾链路而不是清登录态。
    it('keepsFailureWhenNotFoundCarriesChallenge', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.REQUIRED,
        error: {
          code: NetworkErrorCode.CHALLENGE_REQUIRED,
          message: 'Cloudflare challenge required.',
          requiresChallenge: true
        }
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertFalse();
      expect(result.challengeState).assertEqual(ChallengeState.REQUIRED);
    });

    // 纯网络失败(status=0)同样不是登出:上层据此保留上一次登录态,不能被误判成会话失效。
    it('keepsFailureForNetworkError', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 0,
        challengeState: ChallengeState.NONE,
        error: {
          code: NetworkErrorCode.NETWORK_FAILURE,
          message: 'ArkWeb 请求失败。',
          requiresChallenge: false
        }
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertFalse();
      expect(result.error?.code).assertEqual(NetworkErrorCode.NETWORK_FAILURE);
    });

    it('preservesChallengeRequiredResult', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 403,
        challengeState: ChallengeState.REQUIRED,
        error: {
          code: NetworkErrorCode.CHALLENGE_REQUIRED,
          message: 'Cloudflare challenge required.',
          requiresChallenge: true
        }
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertFalse();
      expect(result.statusCode).assertEqual(403);
      expect(result.challengeState).assertEqual(ChallengeState.REQUIRED);
      expect(result.error?.requiresChallenge).assertTrue();
    });

    it('returnsUnexpectedResponseForInvalidCurrentUserPayload', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: true,
        statusCode: 200,
        challengeState: ChallengeState.NONE,
        data: '{"current_user":{"id":"7","username":"linuxdo_user"}}'
      });
      const service: AuthService = new AuthService(bridge);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertFalse();
      expect(result.error?.code).assertEqual(NetworkErrorCode.UNEXPECTED_RESPONSE);
    });

    // ---- probeSession：cookie 三态 + 四态判定 ----

    // 404 不再等于「确认登出」（真机日志证明 `_t` 探测不可信），只降级为待第二振。
    it('probeReportsUnconfirmedAnonymousWhen404EvenWithCookieAbsent', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'HTTP 404', requiresChallenge: false }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.ABSENT);

      const result: NetworkResult<SessionProbe> = await service.probeSession();

      expect(result.success).assertTrue();
      expect(result.data?.verdict).assertEqual('anonymous-unconfirmed');
    });

    it('probeKeepsLoginWhen404ButCookieProbeUnknown', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'HTTP 404', requiresChallenge: false }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.UNKNOWN);

      const result: NetworkResult<SessionProbe> = await service.probeSession();

      expect(result.success).assertTrue();
      expect(result.data?.verdict).assertEqual('anonymous-unconfirmed');
    });

    it('probeKeepsLoginWhen404ButCookieStillPresent', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'HTTP 404', requiresChallenge: false }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.PRESENT);

      const result: NetworkResult<SessionProbe> = await service.probeSession();

      expect(result.success).assertTrue();
      expect(result.data?.verdict).assertEqual('anonymous-unconfirmed');
      expect(result.statusCode).assertEqual(404);
    });

    it('probeReportsLoggedInWhenUserPayloadPresent', 0, async () => {
      const payload: string = '{"current_user":{"id":7,"username":"linuxdo_user"}}';
      const bridge: FakeBridge = new FakeBridge({
        success: true, statusCode: 200, challengeState: ChallengeState.NONE, data: payload
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.PRESENT);

      const result: NetworkResult<SessionProbe> = await service.probeSession();

      expect(result.success).assertTrue();
      expect(result.data?.verdict).assertEqual('logged-in');
      expect(result.data?.user?.username).assertEqual('linuxdo_user');
    });

    it('probeTreatsChallengeAsFailure', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.REQUIRED,
        error: { code: NetworkErrorCode.CHALLENGE_REQUIRED, message: 'CF', requiresChallenge: true }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.ABSENT);

      const result: NetworkResult<SessionProbe> = await service.probeSession();

      expect(result.success).assertFalse();
      expect(result.challengeState).assertEqual(ChallengeState.REQUIRED);
    });

    it('getCurrentUserNeverReportsUnconfirmedAnonymousAsLoggedOut', 0, async () => {
      const bridge: FakeBridge = new FakeBridge({
        success: false,
        statusCode: 404,
        challengeState: ChallengeState.NONE,
        error: { code: NetworkErrorCode.NETWORK_FAILURE, message: 'HTTP 404', requiresChallenge: false }
      });
      const service: AuthService = new AuthService(bridge, () => CookiePresence.UNKNOWN);

      const result: NetworkResult<User | undefined> = await service.getCurrentUser();

      expect(result.success).assertFalse();
    });

    it('preservesDecisiveRejectionThroughProbeAndCurrentUserWrapper', 0, async () => {
      const service: AuthService = new AuthService(new FakeBridge({
        success: false, statusCode: 404, challengeState: ChallengeState.NONE, loggedOutByServer: true
      }));
      const probe: NetworkResult<SessionProbe> = await service.probeSession();
      expect(probe.data?.verdict).assertEqual('anonymous-confirmed');
      expect(probe.data?.tokenDeclaredDead).assertTrue();
      expect(probe.loggedOutByServer).assertTrue();
      const current: NetworkResult<User | undefined> = await service.getCurrentUser();
      expect(current.success).assertTrue();
      expect(current.data).assertUndefined();
      expect(current.loggedOutByServer).assertTrue();
    });

    it('keeps403RejectionAsUnknownWithoutDeclaringTokenDeath', 0, async () => {
      const service: AuthService = new AuthService(new FakeBridge({
        success: false, statusCode: 403, challengeState: ChallengeState.NONE, loggedOutByServer: true
      }));
      const result: NetworkResult<SessionProbe> = await service.probeSession();
      expect(result.success).assertFalse();
      expect(result.loggedOutByServer).assertTrue();
      expect(result.data?.tokenDeclaredDead).assertUndefined();
    });

    it('doesNotAcceptAUserPayloadWithContradictoryRejectionHeader', 0, async () => {
      const service: AuthService = new AuthService(new FakeBridge({
        success: true, statusCode: 200, challengeState: ChallengeState.NONE, loggedOutByServer: true,
        data: '{"current_user":{"id":7,"username":"example"}}'
      }));
      const result: NetworkResult<SessionProbe> = await service.probeSession();
      expect(result.success).assertFalse();
      expect(result.loggedOutByServer).assertTrue();
      expect(result.data?.verdict).assertUndefined();
    });

    it('retainsRejectionEvidenceWhenSuccessfulBodyCannotBeParsed', 0, async () => {
      const service: AuthService = new AuthService(new FakeBridge({
        success: true, statusCode: 200, challengeState: ChallengeState.NONE, loggedOutByServer: true,
        data: '{bad json'
      }));
      const result: NetworkResult<SessionProbe> = await service.probeSession();
      expect(result.success).assertFalse();
      expect(result.loggedOutByServer).assertTrue();
    });

    it('retainsAnonymous200RejectionWithoutDeclaringTokenDeath', 0, async () => {
      const service: AuthService = new AuthService(new FakeBridge({
        success: true, statusCode: 200, challengeState: ChallengeState.NONE, loggedOutByServer: true,
        data: '{"current_user":null}'
      }));
      const result: NetworkResult<SessionProbe> = await service.probeSession();
      expect(result.data?.verdict).assertEqual('anonymous-confirmed');
      expect(result.loggedOutByServer).assertTrue();
      expect(result.data?.tokenDeclaredDead).assertFalse();
    });

    it('coalescesConcurrentSessionProbesIntoOneRequest', 0, async () => {
      const bridge: DeferredBridge = new DeferredBridge();
      const service: AuthService = new AuthService(bridge, () => CookiePresence.PRESENT);

      // 真机 10:07:22.316 同一毫秒发出两次 /session/current.json。并发调用必须合并。
      const first: Promise<NetworkResult<SessionProbe>> = service.probeSession();
      const second: Promise<NetworkResult<SessionProbe>> = service.probeSession();
      expect(bridge.calls).assertEqual(1);

      bridge.complete({
        success: true,
        statusCode: 200,
        challengeState: ChallengeState.NONE,
        data: '{"current_user":{"id":7,"username":"linuxdo_user"}}'
      });
      const results: NetworkResult<SessionProbe>[] = await Promise.all([first, second]);
      expect(results[0].success).assertTrue();
      expect(results[1].success).assertTrue();
      expect(results[0].data?.verdict).assertEqual('logged-in');
      expect(results[1].data?.verdict).assertEqual('logged-in');

      // 落地后必须放开:下一次调用是一次新的探测,而不是永远复用旧结果。
      const third: Promise<NetworkResult<SessionProbe>> = service.probeSession();
      expect(bridge.calls).assertEqual(2);
      bridge.complete({ success: true, statusCode: 200, challengeState: ChallengeState.NONE, data: '{"current_user":null}' });
      const thirdResult: NetworkResult<SessionProbe> = await third;
      expect(thirdResult.data?.verdict).assertEqual('anonymous-confirmed');
    });
  });
}
