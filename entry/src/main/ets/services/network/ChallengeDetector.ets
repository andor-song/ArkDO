import { ChallengeState } from './NetworkTypes';

export function detectChallenge(_statusCode: number, contentType: string, body: string,
  cfMitigated: string = ''): ChallengeState {
  // 先核对独立的响应头，避免把明确拦截的 200 响应当成消息或采纳其 Cookie。
  if (cfMitigated.split(',').some((value: string): boolean => value.trim().toLowerCase() === 'challenge')) {
    return ChallengeState.REQUIRED;
  }

  const text = body.trimStart();
  if (text.startsWith('{') || text.startsWith('[') ||
    (!text.startsWith('<') && contentType.toLowerCase().includes('json'))) return ChallengeState.NONE;
  return containsChallengeMarkup(text) ? ChallengeState.REQUIRED : ChallengeState.NONE;
}

// 论坛首页会内嵌帖子标题和普通的 CDN 脚本。只认验证页结构，403/429、品牌名和 jsd 均不足以暂停账号。
function containsChallengeMarkup(text: string): boolean {
  return /<(?:title|html|body)\b[^<>]*>\s*(?:just a moment[.…]*|cloudflare cf-chl)\s*(?:<|$)/i.test(text) ||
    /<(?:form|div|input)\b[^<>]*\s(?:id|name)\s*=\s*["']?(?:challenge-form|cf-challenge-running|cf-chl-[\w-]+|cf-turnstile-response)\b/i.test(text) ||
    /<div\b[^<>]*\sclass\s*=\s*["'][^"'<>]*\bcf-turnstile\b/i.test(text) ||
    /<script\b[^<>]*>[^<]*\b(?:window\.)?_cf_chl_opt\s*=/i.test(text) ||
    /<script\b[^<>]*\ssrc\s*=\s*["']?[^\s"'<>]*\/cdn-cgi\/challenge-platform\/[\w/-]*\/orchestrate\b/i.test(text);
}
