import { common } from '@kit.AbilityKit';
import { http } from '@kit.NetworkKit';
import { AppConstants } from '../../common/constants/AppConstants';
import { DohProfiles, DohResolveMode, DohSelection, DohServer } from '../network/DohProfiles';
import { DohResolver } from '../network/DohResolver';
import { NativeAccountContext } from '../session/NativeAccountContext';
import { FileLogger } from '../logging/FileLogger';
import { Log } from '../logging/Log';

const LOG_TAG: string = '[ArkDO][NetSnapshot]';
const PROBE_TIMEOUT_MS: number = 6000;
// 只摘录本机的诊断摘要，不递归包含上次快照。
const TAIL_LINE_LIMIT: number = 25;

/**
 * 手动网络快照：按持久设置测试所选 DoH，仅在关闭或自动模式下允许匿名直连。
 * 配置不可用时不发请求。报告保留原生会话验证状态和最近的诊断摘要，
 * 不读取网页 Cookie，不把报告内容写回日志。
 */
export class NetworkSnapshotService {
  static async collect(context: common.Context): Promise<string> {
    const lines: string[] = [];
    lines.push(`[网络快照] ${new Date().toISOString()}`);
    lines.push(`站点 ${AppConstants.BASE_URL}`);

    await NetworkSnapshotService.collectProbes(context, lines);

    lines.push(`原生会话 ${NativeAccountContext.get() ? '已验证' : '未验证'}`);
    lines.push('网页 Cookie 未读取（原生诊断不访问网页会话仓）');

    lines.push('--- 最近关键日志 ---');
    const tail: string[] = FileLogger.tailLines(800);
    const kept: string[] = [];
    for (let index: number = 0; index < tail.length; index++) {
      const line: string = tail[index];
      if (line.indexOf('[ArkDO]') < 0 || line.indexOf('[Body]') >= 0 || line.indexOf('[MessageBus]') >= 0 ||
        line.indexOf(LOG_TAG) >= 0) {
        continue;
      }
      kept.push(line);
    }
    const recent: string[] = kept.length <= TAIL_LINE_LIMIT ? kept : kept.slice(kept.length - TAIL_LINE_LIMIT);
    for (let index: number = 0; index < recent.length; index++) {
      lines.push(recent[index]);
    }

    Log.i(`${LOG_TAG} collected`);
    return lines.join('\n');
  }

  private static async collectProbes(context: common.Context, lines: string[]): Promise<void> {
    const selected: DohSelection | undefined = DohProfiles.readSelection(context);
    if (!selected) {
      lines.push('DoH 配置不可用，请检查 DoH 设置');
      lines.push('直连实测 已跳过');
      return;
    }
    const active: DohServer | undefined = selected.server;
    if (!active) {
      lines.push('DoH 已关闭，跳过解析服务测试');
    } else {
      const host: string = NetworkSnapshotService.safeDohHost(active.url);
      lines.push(`DoH 配置 enabled=true mode=${selected.mode} host=${host}`);
      if (host === '无效地址') {
        lines.push('直连实测 已跳过（DoH 配置不可用，请检查 DoH 设置）');
        return;
      }
      lines.push(`DoH 实测 ${await NetworkSnapshotService.probeDoh(active.url)}`);
      if (selected.mode !== DohResolveMode.AUTO) {
        lines.push('直连实测 已跳过（严格 DoH 模式不回退系统 DNS）');
        return;
      }
    }

    // 直连前再次确认仍是同一选择；不借用新配置重试本次诊断。
    const current: DohSelection | undefined = DohProfiles.readSelection(context);
    if (!current) {
      lines.push('直连实测 已跳过（DoH 配置不可用，请检查 DoH 设置）');
    } else if (current.mode !== selected.mode || current.server?.id !== active?.id || current.server?.url !== active?.url) {
      lines.push('直连实测 已跳过（DoH 配置已变更）');
    } else {
      lines.push(`直连实测 ${await NetworkSnapshotService.probeDirect()}`);
    }
  }

  // 仅展示端点主机，不把鉴权查询参数或完整地址写进报告。
  private static safeDohHost(rawUrl: string): string {
    const prefix: string = 'https://';
    if (!rawUrl.startsWith(prefix)) {
      return '无效地址';
    }
    const remainder: string = rawUrl.substring(prefix.length);
    let authorityEnd: number = remainder.length;
    for (const delimiter of ['/', '?', '#']) {
      const index: number = remainder.indexOf(delimiter);
      if (index >= 0 && index < authorityEnd) {
        authorityEnd = index;
      }
    }
    const authority: string = remainder.substring(0, authorityEnd);
    if (authority.length === 0 || authority.indexOf('@') >= 0) {
      return '无效地址';
    }

    let hostname: string = authority;
    if (authority.startsWith('[')) {
      const closingBracket: number = authority.indexOf(']');
      if (closingBracket <= 1) {
        return '无效地址';
      }
      const suffix: string = authority.substring(closingBracket + 1);
      if (suffix.length > 0 && !/^:\d+$/.test(suffix)) {
        return '无效地址';
      }
      hostname = authority.substring(1, closingBracket);
      if (!/^[A-Fa-f0-9:.]+$/.test(hostname)) {
        return '无效地址';
      }
    } else {
      const portSeparator: number = authority.lastIndexOf(':');
      if (portSeparator >= 0) {
        const port: string = authority.substring(portSeparator + 1);
        if (!/^\d+$/.test(port)) {
          return '无效地址';
        }
        hostname = authority.substring(0, portSeparator);
      }
      if (!/^[A-Za-z0-9.-]+$/.test(hostname)) {
        return '无效地址';
      }
    }
    return hostname.length > 0 ? hostname : '无效地址';
  }

  private static async probeDoh(baseUrl: string): Promise<string> {
    const resolver = new DohResolver();
    const start: number = Date.now();
    const failure: string = '无解析结果，请检查 DoH 设置';
    try {
      // 复用应用真实 RFC8484 解析与响应校验，不以 JSON 关键字猜测成功。
      const addresses: string[] = await resolver.resolve(baseUrl, 'linux.do');
      return `耗时=${Date.now() - start}ms ${addresses.length > 0 ? `有效地址=${addresses.length}` : failure}`;
    } catch (_) {
      return `耗时=${Date.now() - start}ms ${failure}`;
    } finally {
      resolver.dispose();
    }
  }

  // 仅关闭/自动模式下手动诊断，无身份凭据、不保存正文、不跟随重定向。
  private static async probeDirect(): Promise<string> {
    return NetworkSnapshotService.probe(`${AppConstants.BASE_URL}/session/csrf.json`, 'application/json');
  }

  private static async probe(url: string, accept: string): Promise<string> {
    const request: http.HttpRequest = http.createHttp();
    const start: number = Date.now();
    try {
      request.enableAutoCookie(false);
      const response: http.HttpResponse = await request.request(url, {
        method: http.RequestMethod.GET,
        header: { 'Accept': accept },
        usingCache: false, usingProxy: false, maxRedirects: 0, maxLimit: 65536,
        connectTimeout: PROBE_TIMEOUT_MS,
        readTimeout: PROBE_TIMEOUT_MS,
        expectDataType: http.HttpDataType.STRING
      });
      const elapsed: number = Date.now() - start;
      const body: string = typeof response.result === 'string' ? response.result as string : '';
      return `status=${response.responseCode} 耗时=${elapsed}ms bodyLength=${body.length}`;
    } catch (error) {
      // 平台异常文本可能回显完整请求 URL 或其查询参数,诊断报告只保留可执行的状态信息。
      return `异常 耗时=${Date.now() - start}ms`;
    } finally {
      request.destroy();
    }
  }
}
