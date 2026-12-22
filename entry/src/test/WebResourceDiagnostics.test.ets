import { describe, it, expect } from '@ohos/hypium';
import { WebResourceDiagnostics, safeWebResourceHost } from '../main/ets/services/web/WebResourceDiagnostics';

export default function webResourceDiagnosticsTest() {
  describe('webResourceDiagnosticsTest', () => {
    it('onlyRecordsHostWithoutCredentialsPathQueryOrFragment', 0, () => {
      expect(safeWebResourceHost('https://user:secret@PING.example.test/private/token?key=secret#token'))
        .assertEqual('ping.example.test');
      expect(safeWebResourceHost('https://[2001:db8::1]:8443/private'))
        .assertEqual('[2001:db8::1]:8443');
    });

    it('doesNotLogLocalContentOrMalformedAuthorities', 0, () => {
      expect(safeWebResourceHost('data:text/plain,secret')).assertEqual('');
      expect(safeWebResourceHost('file:///private/token')).assertEqual('');
      expect(safeWebResourceHost('https://example.test%0asecret/path')).assertEqual('');
      expect(safeWebResourceHost('https://example.test\\@secret.invalid/path')).assertEqual('');
    });

    it('DeduplicatesResourceHostsButKeepsFirstFailureAndMainFrameIdentity', 0, () => {
      const diagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('test');
      const resource: string = diagnostics.resource('https://ping.example.test/a');
      expect(resource).assertContain('host=ping.example.test');
      expect(diagnostics.resource('https://ping.example.test/b')).assertEqual('');
      const failure: string = diagnostics.failure('https://ping.example.test/private?token=secret', false, -118);
      expect(failure).assertContain('mainFrame=false code=-118');
      expect(failure.includes('secret')).assertFalse();
      expect(diagnostics.failure('https://ping.example.test/a', false, -118)).assertEqual('');
      expect(diagnostics.failure('https://ping.example.test/a', true, -118)).assertContain('mainFrame=true');
    });

    it('BoundsResourceNoiseSeparatelyFromFailuresAndResetsForNavigation', 0, () => {
      const diagnostics: WebResourceDiagnostics = new WebResourceDiagnostics('test');
      let resourceCount: number = 0;
      let failureCount: number = 0;
      for (let index: number = 0; index < 100; index++) {
        if (diagnostics.resource(`https://host${index}.example.test/a`).length > 0) resourceCount++;
        if (diagnostics.failure(`https://host${index}.example.test/a`, false, -118).length > 0) failureCount++;
      }
      expect(resourceCount).assertEqual(16);
      expect(failureCount).assertEqual(32);
      diagnostics.beginNavigation();
      expect(diagnostics.failure('https://host0.example.test/a', false, -118)).assertContain('navigation=1');
    });
  });
}
