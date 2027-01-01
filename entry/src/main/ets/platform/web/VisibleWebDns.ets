import { webview } from '@kit.ArkWeb';
import { WebDnsPort } from '../../services/network/DohManager';
import { DOH_ALI_URL, DohResolveMode } from '../../services/network/DohProfiles';

// 无页面引用；由显式浏览、可见登录或验证页在首个请求前装配。
export class VisibleWebDns implements WebDnsPort {
  initialize(): void {
    webview.WebviewController.initializeWebEngine();
  }

  disable(): void {
    // 即使 OFF 也必须传合法的 HTTPS 配置，否则 SDK 会保留上一次模式。
    webview.WebviewController.setHttpDns(webview.SecureDnsMode.OFF, DOH_ALI_URL);
  }

  apply(mode: DohResolveMode, endpoint: string): void {
    const secureMode = mode === DohResolveMode.AUTO ? webview.SecureDnsMode.AUTO : webview.SecureDnsMode.SECURE_ONLY;
    webview.WebviewController.setHttpDns(secureMode, endpoint);
  }
}
