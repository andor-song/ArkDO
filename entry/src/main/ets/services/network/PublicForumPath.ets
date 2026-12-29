// 只识别业务层生成的相对路径。不能把任意链接、more_topics_url 或重定向转为原生请求。
const GUEST_FEED: RegExp = /^\/(?:latest|hot|top)\.json$/;
const GUEST_CATEGORY: RegExp = /^\/c\/(?:[^/]+\/)?[1-9]\d*\/l\/(?:latest|hot|top)\.json$/;
const GUEST_TAG: RegExp = /^\/(?:tag|tags\/c\/(?:[^/]+\/)?[1-9]\d*)\/[^/]+(?:\/[1-9]\d*)?\/l\/(?:latest|hot|top)\.json$/;
const GUEST_POSTS: RegExp = /^post_ids%5B%5D=[1-9]\d*(?:&post_ids%5B%5D=[1-9]\d*){0,99}&include_suggested=false$/;

function feedQuery(route: string, params: string): boolean {
  if (!params || /^page=\d+$/.test(params)) return true;
  if (route === '/latest.json' && /^topic_ids=[1-9]\d*(?:,[1-9]\d*){0,99}(?:&order=created)?$/.test(params)) return true;
  if (route.endsWith('/latest.json')) return /^order=created(?:&page=\d+)?$/.test(params);
  return route.endsWith('/top.json') && /^period=(?:daily|weekly|monthly|quarterly|yearly|all)(?:&page=\d+)?$/.test(params);
}

function profileQuery(route: string, params: string): boolean {
  if (!params && /^\/u\/[\w.-]+(?:\/(?:summary|card|follow\/(?:followers|following)))?\.json$/.test(route)) return true;
  if (/^\/user-badges\/[\w.-]+\.json$/.test(route)) return params === 'grouped=true';
  if (/^\/topics\/voted-by\/[\w.-]+\.json$/.test(route)) return /^page=\d+$/.test(params);
  if (/^\/discourse-boosts\/users\/[\w.-]+\/boosts-given\.json$/.test(route)) return !params || /^before_boost_id=\d+$/.test(params);
  switch (route) {
    case '/user_actions.json': return /^offset=\d+&username=[\w.-]+&filter=(?:1|4|5|4,5)$/.test(params);
    case '/solution/by_user.json': return /^username=[\w.-]+&offset=\d+&limit=\d+$/.test(params);
    case '/discourse-reactions/posts/reactions.json': return /^username=[\w.-]+(?:&before_reaction_user_id=\d+)?$/.test(params);
    case '/u/search/users': return /^term=[^&]+&limit=\d+$/.test(params);
    default: return false;
  }
}

export function isPublicForumPath(path: string): boolean {
  if (path.length > 4096 || !path.startsWith('/') || /[\s#\\]/.test(path)) return false;
  const parts = path.split('?');
  if (parts.length > 2 || parts[1] === '' || parts[0].includes('//')) return false;
  const route = parts[0];
  const params = parts[1] ?? '';
  try {
    if (/[\x00-\x1f\x7f]/.test(decodeURIComponent(path))) return false;
    for (const segment of route.substring(1).split('/')) {
      const value = decodeURIComponent(segment);
      if (!value || value === '.' || value === '..' || /[\\/%?#;]/.test(value)) return false;
    }
  } catch (_) {
    return false;
  }
  if (GUEST_FEED.test(route) || GUEST_CATEGORY.test(route) || GUEST_TAG.test(route)) return feedQuery(route, params);
  if (route === '/site.json' || route === '/site/settings.json' || route === '/emojis.json') return !params;
  if (route === '/search.json') return /^q=[^&]+(?:&page=\d+)?$/.test(params);
  if (route === '/tags/filter/search') {
    return /^q=[^&]*&limit=\d+(?:&categoryId=\d+)?(?:&selected_tag_ids%5B%5D=\d+){0,20}&filterForInput=true$/.test(params);
  }
  if (/^\/t\/[1-9]\d*\/posts\.json$/.test(route)) return GUEST_POSTS.test(params);
  // 无 slug 的「话题号/楼层号」不能把无效话题号误作 slug。
  if (/^\/t\/(?:0\d*|-\d+)\/[1-9]\d*\.json$/.test(route)) return false;
  if (/^\/t\/(?:[^/]+\/)?[1-9]\d*(?:\/[1-9]\d*)?\.json$/.test(route)) {
    return !params || /^username_filters=[\w.-]+(?:&include_suggested=false)?$/.test(params);
  }
  if (/^\/posts\/[1-9]\d*\/replies$/.test(route)) return params === 'after=1';
  if (/^\/posts\/by_number\/[1-9]\d*\/[1-9]\d*$/.test(route)) return !params;
  if (/^\/discourse-reactions\/posts\/[1-9]\d*\/reactions-users-list\.json$/.test(route)) {
    return /^page=\d+&limit=30$/.test(params);
  }
  return profileQuery(route, params);
}
