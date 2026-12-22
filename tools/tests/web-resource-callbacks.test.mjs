// Verify that optional diagnostics cannot interrupt the existing error handling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

for (const page of ['WebViewPage', 'LoginPage', 'CfChallengePage']) {
  test(`${page} continues its error handling if a diagnostic getter throws`, () => {
    const source = readFileSync(new URL(`../../entry/src/main/ets/views/pages/${page}.ets`, import.meta.url), 'utf8');
    const declaration = source.match(/^(\s*)\.onErrorReceive\(\(event: OnErrorReceiveEvent\) => \{/m);
    assert.ok(declaration);
    const start = declaration.index + declaration[0].length;
    const end = source.indexOf(`\n${declaration[1]}})`, start);
    assert.ok(end > start);
    const body = source.slice(start, end).replace(/\bconst (\w+): (string|number|boolean)\b/g, 'const $1');
    const handled = [];
    const receiver = {
      resourceDiagnostics: { failure() { return ''; } },
      handleErrorReceive() { handled.push('page-error'); },
      safeRequestUrl() { return 'https://example.test/'; },
      safeErrorCode() { return -118; },
      safeErrorInfo() { return ''; },
      safeUrlLabel() { return 'other'; },
      maybeRetryAfterMainFrameRst() { handled.push('login-retry-check'); },
      logDiagnostic() {},
      countChallengeResourceFailure() { handled.push('challenge-failure-count'); },
      retryOnChallengeResourceFailure() { handled.push('challenge-retry-check'); }
    };
    const event = {
      request: {
        getRequestUrl() {
          if (page === 'WebViewPage') throw new Error('native URL getter failed');
          return 'https://example.test/';
        },
        isMainFrame() { throw new Error('native main-frame getter failed'); }
      },
      error: { getErrorCode() { return -118; } }
    };
    vm.runInNewContext(`(function(event) { ${body} }).call(receiver, event)`, {
      receiver, event, LOG_TAG: '', Log: { i() {} }
    });
    assert.deepEqual(handled, page === 'WebViewPage' ? ['page-error'] : page === 'LoginPage' ?
      ['login-retry-check'] : ['challenge-failure-count', 'challenge-retry-check']);
  });
}
