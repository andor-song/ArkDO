import { LinkTarget } from '../services/content/LinkRouter';
import { AppRouteName, buildActivityRouteParam, buildBadgesRouteParam, buildFollowListRouteParam } from './AppRoutes';

// 搜索和主导航各自持有栈；只共用目的地与参数，不把用户带出当前栈。
export function buildUserSectionPath(target: LinkTarget): NavPathInfo {
  const user: string = target.username ?? '';
  if (target.section === 'badges') {
    return new NavPathInfo(AppRouteName.BADGES, buildBadgesRouteParam(user, 0));
  }
  if (target.section === 'follow/followers' || target.section === 'follow/following') {
    const followers: boolean = target.section === 'follow/followers';
    return new NavPathInfo(AppRouteName.FOLLOW_LIST, buildFollowListRouteParam(user,
      followers ? 'followers' : 'following', user + (followers ? ' 的粉丝' : ' 的关注')));
  }
  let filter: string = '4,5';
  let label: string = '动态';
  if (target.section === 'activity/topics') {
    filter = '4';
    label = '话题';
  } else if (target.section === 'activity/replies') {
    filter = '5';
    label = '回复';
  } else if (target.section === 'activity/likes-given') {
    filter = '1';
    label = '赞过';
  }
  return new NavPathInfo(AppRouteName.ACTIVITY, buildActivityRouteParam(user, filter, `${user} 的${label}`));
}
