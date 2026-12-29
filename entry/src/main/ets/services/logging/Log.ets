import { FileLogger } from './FileLogger';

// 两个输出共用白名单。业务字符串可能含网址、用户内容或多行异常，不能只替换已知关键词。
const SAFE_EVENT: RegExp = /^\[ArkDO\]\[(?:Network|Login|ChallengePage)\] (?:(?:GET|POST|PUT|DELETE|PATCH|UPLOAD) response status=[1-5][0-9]{2}|http error status=[1-5][0-9]{2}|load error code=-?[0-9]{1,5}|page begin|page end|request failed|request timeout|challenge required)$/;
const COMPONENT: RegExp = /^\[ArkDO\]\[(Network|Login|ChallengePage|Crash|Startup|EntryAbility|Doh|Diag|Session|WebSession|Push|Image|Audio|Video|Upload|Download|Chat|Draft|Settings)\]/;

export class Log {
  static i(message: string): void {
    Log.write('I', message);
  }

  static w(message: string): void {
    Log.write('W', message);
  }

  static e(message: string): void {
    Log.write('E', message);
  }

  private static write(level: string, message: string): void {
    let summary: string = '';
    if (message.length <= 96 && SAFE_EVENT.test(message)) {
      summary = message;
    } else {
      // 不复制自由文本。未知的普通事件直接忽略；异常只标记模块和类别。
      const prefix: string = message.substring(0, 120);
      const component: RegExpMatchArray | null = prefix.match(COMPONENT);
      const tag: string = component ? component[0] : '[ArkDO][App]';
      if (/timeout|timed out/i.test(prefix)) {
        summary = `${tag} timeout`;
      } else if (level === 'E' || /failed|failure|error|reject/i.test(prefix)) {
        summary = `${tag} error`;
      } else if (level === 'W') {
        summary = `${tag} warning`;
      } else {
        return;
      }
    }
    if (level === 'I') {
      console.info(summary);
    } else if (level === 'W') {
      console.warn(summary);
    } else {
      console.error(summary);
    }
    FileLogger.append(level, summary);
  }
}
