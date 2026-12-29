import BuildProfile from 'BuildProfile';

// 日志会落盘,且设置页有「导出日志」入口。推送 Token 是可投递凭据,日志只保留长度。

export function maskPushToken(token: string): string {
  return `<len=${token.length}>`;
}

export function buildPushTokenDebugLogLine(logTag: string, token: string, enabled: boolean): string {
  if (!enabled) {
    return '';
  }
  return `${logTag} token=${maskPushToken(token)}`;
}

export function isDebugBuildInfo(buildModeName: string, debug: boolean): boolean {
  return debug || buildModeName === 'debug';
}

export function shouldLogPushTokenDiagnostics(): boolean {
  return isDebugBuildInfo(BuildProfile.BUILD_MODE_NAME, BuildProfile.DEBUG);
}
