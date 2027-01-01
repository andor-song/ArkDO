import { describe, it, expect } from '@ohos/hypium';
import { LinkRouter, LinkTargetKind } from '../main/ets/services/content/LinkRouter';
import { WebAddress } from '../main/ets/services/content/WebAddress';
import { chatLinks } from '../main/ets/services/chat/ChatLinks';
import { SiteFixture } from './SiteFixture';

export default function linkRouterTest() {
  describe('linkRouterTest', () => {
    it('chatUsesRealAnchorAndKeepsFloor', 0, () => {
      SiteFixture.pinLinuxDo();
      try {
        const links = chatLinks('https://fake.example/', '<a title="a > b" href="/t/42/7">打开</a>');
        expect(links.length).assertEqual(1);
        expect(links[0].url).assertEqual('https://linux.do/t/42/7');
        expect(LinkRouter.resolve(links[0].url).postNumber).assertEqual(7);
      } finally {
        SiteFixture.restore();
      }
    });

    it('chatKeepsOfficialEnvelopeIdAndOnlyLabelsTheRealHost', 0, () => {
      const url = 'https://credit.linux.do/redenvelope/18446744073709551615';
      const links = chatLinks(`[分享](${url}) ${url} https://example.org/?secret=1`);
      expect(links.length).assertEqual(2);
      expect(links[0].url).assertEqual(url);
      expect(links[0].label.includes('查看红包')).assertTrue();
      expect(links[1].label.includes('example.org')).assertTrue();
      expect(links[1].label.includes('secret')).assertFalse();
    });

    it('chatDoesNotActivateExamplesOrCredentials', 0, () => {
      expect(chatLinks('`https://example.org/` https://username@example.org/').length).assertEqual(0);
      expect(chatLinks('https://example.org/', '<pre><a href="https://example.org/">x</a></pre>').length).assertEqual(0);
    });

    it('keepsExternalHttpAsWeb', 0, () => {
      const target = LinkRouter.resolve('https://example.com/page');
      expect(target.kind).assertEqual(LinkTargetKind.WEB);
      expect(target.url).assertEqual('https://example.com/page');

      const query = 'https://example.com/a?b=1#c';
      const other = 'http://Docs.example.org:8080/t/42?next=user@other.test#part';
      expect(LinkRouter.resolve(query).url === query).assertTrue();
      const otherTarget = LinkRouter.resolve(other);
      expect(otherTarget.url === other).assertTrue();
      expect(otherTarget.kind === LinkTargetKind.WEB).assertTrue();
      expect(WebAddress.host(query) === 'example.com').assertTrue();
      expect(WebAddress.host(other) === 'docs.example.org').assertTrue();
    });

    it('rejectsJavascriptSchemeWithEmptyUrl', 0, () => {
      const target = LinkRouter.resolve('javascript:alert(1)');
      expect(target.kind).assertEqual(LinkTargetKind.WEB);
      expect(target.url).assertEqual('');
    });

    it('rejectsDataScheme', 0, () => {
      const target = LinkRouter.resolve('data:text/html,<script>x</script>');
      expect(target.url).assertEqual('');
    });

    it('keepsEmptyUrlAsWebWithEmptyUrl', 0, () => {
      const target = LinkRouter.resolve('');
      expect(target.kind).assertEqual(LinkTargetKind.WEB);
      expect(target.url).assertEqual('');

      const invalid: string[] = ['https://user:pass@example.com/page', 'https://example.com@other.test/page',
        'https://:443/page', 'https://[broken/page', 'https://example.com:abc/page', 'https://example.com:65536/blocked'];
      invalid.forEach((address: string) => expect(LinkRouter.resolve(address).url === '').assertTrue());
    });
  });
}
