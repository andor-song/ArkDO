import { nativeRelativePath } from './NativeRcpTransport';

// Keep the Stage 4B entry point's name while migrating explicit method/path pairs.
// Routing still requires the Bridge's independently verified account binding.
const TOPIC_DETAIL: RegExp = /^\/t\/(?:[^/]+\/)?[1-9]\d*(?:\/[1-9]\d*)?\.json$/;
const TOPIC_POSTS: RegExp = /^\/t\/[1-9]\d*\/posts\.json$/;
const POST_DETAIL: RegExp = /^\/posts\/(?:[1-9]\d*(?:\.json|\/replies)|by_number\/[1-9]\d*\/[1-9]\d*)$/;
const PROFILE: RegExp = /^\/u\/[^/]+(?:\/(?:summary|card))?\.json$/;
const BOOKMARK_LIST: RegExp = /^\/u\/[^/]+\/bookmarks\.json$/;
const REACTION_USERS: RegExp = /^\/discourse-reactions\/posts\/[1-9]\d*\/reactions-users-list\.json$/;
const BOOKMARK_UPDATE: RegExp = /^\/bookmarks\/[1-9]\d*(?:\/toggle_pin)?$/;
const BOOKMARK_DELETE: RegExp = /^\/bookmarks\/[1-9]\d*(?:\.json)?$/;
const REACTION_TOGGLE: RegExp = /^\/discourse-reactions\/posts\/[1-9]\d*\/custom-reactions\/[^/]+\/toggle\.json$/;
const BOOST_CREATE: RegExp = /^\/discourse-boosts\/posts\/[1-9]\d*\/boosts$/;
const BOOST_DELETE: RegExp = /^\/discourse-boosts\/boosts\/[1-9]\d*$/;
const DRAFT_DETAIL: RegExp = /^\/drafts\/[^/]+\.json$/;
const POST_MUTATION: RegExp = /^\/posts\/[1-9]\d*$/;
const TOPIC_UPDATE: RegExp = /^\/t\/[1-9]\d*\.json$/;

// Dynamic names stay one raw segment; nativeRelativePath rejects encoded separators
// and traversal before any matching. Only the six filters used by TopicListQuery.
const FEED: RegExp = /^\/(?:latest|hot|top|unread|new|read)\.json$/;
const CATEGORY_FEED: RegExp = /^\/c\/(?:[^/]+\/)?[1-9]\d*\/l\/(?:latest|hot|top|unread|new|read)\.json$/;
const TAG_FEED: RegExp = /^\/tag\/[^/]+(?:\/[1-9]\d*)?\/l\/(?:latest|hot|top|unread|new|read)\.json$/;
const CATEGORY_TAG_FEED: RegExp = /^\/tags\/c\/(?:[^/]+\/)?[1-9]\d*\/[^/]+(?:\/[1-9]\d*)?\/l\/(?:latest|hot|top|unread|new|read)\.json$/;
const PRIVATE_MESSAGES: RegExp = /^\/topics\/private-messages\/[^/]+\.json$/;
const CHAT_MESSAGES: RegExp = /^\/chat\/api\/channels\/[1-9]\d*\/messages$/;
const CHAT_SEND: RegExp = /^\/chat\/[1-9]\d*$/;
const CHAT_READ: RegExp = /^\/chat\/api\/channels\/[1-9]\d*\/read$/;
const PROFILE_UPDATE: RegExp = /^\/u\/[^/]+\.json$/;
const AVATAR_PICK: RegExp = /^\/u\/[^/]+\/preferences\/avatar\/pick\.json$/;
const USER_NOTIFICATION: RegExp = /^\/u\/[^/]+\/notification_level\.json$/;
const USER_FOLLOW_LIST: RegExp = /^\/u\/[^/]+\/follow\/(?:followers|following)\.json$/;
const USER_BADGES: RegExp = /^\/user-badges\/[^/]+\.json$/;
const USER_BOOSTS: RegExp = /^\/discourse-boosts\/users\/[^/]+\/boosts-given\.json$/;
const USER_VOTES: RegExp = /^\/topics\/voted-by\/[^/]+\.json$/;
// UserCardService uses the bare name; UserRelationService appends .json.
const FOLLOW_MUTATION: RegExp = /^\/follow\/[^/]+$/;
const FOLLOW_POSTS: RegExp = /^\/follow\/posts\/[^/]+$/;
const ENDORSABLE_CATEGORIES: RegExp = /^\/category-experts\/endorsable-categories\/[^/]+\.json$/;
const ENDORSE: RegExp = /^\/category-experts\/endorse\/[^/]+\.json$/;
const CATEGORY_NOTIFICATION: RegExp = /^\/category\/[1-9]\d*\/notifications$/;
const TAG_NOTIFICATION: RegExp = /^\/tag\/[^/]+\/notifications\.json$/;
const TOPIC_NOTIFICATION: RegExp = /^\/t\/[1-9]\d*\/notifications$/;
const REVIEW_DELETE: RegExp = /^\/review\/[1-9]\d*$/;
const SESSION_LOGOUT: RegExp = /^\/session\/[^/]+$/;

export function isNativeAccountRead(path: string, method: string = 'GET'): boolean {
  if (!nativeRelativePath(path)) return false;
  const end = path.indexOf('?');
  const route = end < 0 ? path : path.substring(0, end);
  if (route.indexOf('//') >= 0) return false;
  // Do not normalize ambiguous verbs or decode path segments into a different route.
  switch (method) {
    case 'GET':
      return TOPIC_DETAIL.test(route) || TOPIC_POSTS.test(route) || POST_DETAIL.test(route) ||
        PROFILE.test(route) || BOOKMARK_LIST.test(route) || REACTION_USERS.test(route) ||
        route === '/drafts.json' || DRAFT_DETAIL.test(route) || route === '/site/settings.json' ||
        route === '/tags/filter/search' || route === '/session/current.json' ||
        FEED.test(route) || CATEGORY_FEED.test(route) || TAG_FEED.test(route) || CATEGORY_TAG_FEED.test(route) ||
        route === '/search.json' || route === '/site.json' || route === '/emojis.json' ||
        route === '/notifications.json' || PRIVATE_MESSAGES.test(route) || route === '/chat/api/me/channels' ||
        CHAT_MESSAGES.test(route) || route === '/u/search/users' || route === '/user_actions.json' ||
        USER_FOLLOW_LIST.test(route) || USER_BADGES.test(route) || route === '/solution/by_user.json' ||
        USER_BOOSTS.test(route) || route === '/discourse-reactions/posts/reactions.json' || USER_VOTES.test(route) ||
        ENDORSABLE_CATEGORIES.test(route) || FOLLOW_POSTS.test(route);
    case 'POST':
      return route === '/bookmarks.json' || BOOST_CREATE.test(route) || route === '/solution/shared_issue' ||
        route === '/solution/accept' || route === '/solution/unaccept' || route === '/posts' ||
        route === '/drafts.json' || route === '/uploads/lookup-urls' || CHAT_SEND.test(route) ||
        CATEGORY_NOTIFICATION.test(route) || route === '/topics/timings' || route === '/clicks/track' ||
        TOPIC_NOTIFICATION.test(route) || route === '/post_actions' ||
        route === '/push_notifications/subscribe' || route === '/push_notifications/unsubscribe';
    case 'PUT':
      return BOOKMARK_UPDATE.test(route) || REACTION_TOGGLE.test(route) || route === '/polls/vote' ||
        POST_MUTATION.test(route) || TOPIC_UPDATE.test(route) || route === '/notifications/mark-read' ||
        CHAT_READ.test(route) || PROFILE_UPDATE.test(route) || AVATAR_PICK.test(route) || USER_NOTIFICATION.test(route) ||
        FOLLOW_MUTATION.test(route) || ENDORSE.test(route) || TAG_NOTIFICATION.test(route) || route === '/topics/bulk';
    case 'DELETE':
      return BOOKMARK_DELETE.test(route) || BOOST_DELETE.test(route) || route === '/polls/vote' ||
        POST_MUTATION.test(route) || DRAFT_DETAIL.test(route) || SESSION_LOGOUT.test(route) ||
        FOLLOW_MUTATION.test(route) || REVIEW_DELETE.test(route);
    default:
      return false;
  }
}
