import { AppConstants } from '../../common/constants/AppConstants';

export interface ChallengeCompletionResponse {
  url: string;
  statusCode: number;
  isMainFrame: boolean;
  cfMitigatedHeader: string;
}

export function isChallengeCompletionResponse(response: ChallengeCompletionResponse): boolean {
  if (!response.isMainFrame || response.statusCode !== 404) {
    return false;
  }

  if (!isBareChallengeUrl(response.url)) {
    return false;
  }

  return response.cfMitigatedHeader.toLowerCase().indexOf('challenge') < 0;
}

function isBareChallengeUrl(url: string): boolean {
  // 回跳可携带查询参数或片段。相同前缀的其他路径及子路径不属于验证页。
  const expected = AppConstants.CHALLENGE_URL;
  return url === expected || url.startsWith(`${expected}?`) || url.startsWith(`${expected}#`);
}
