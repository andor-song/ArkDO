# Synthetic account fixtures

All are hand-built minimum DOM from the fixed public upstream source; no real logged-in page was accessed. IDs/names/content and PRIVATE_* sentinels are synthetic.

Nexus commit `31c176acae9dab3da038f72d15629d7c5bbf6eec`: messages/message → `public/messages.php`; profile → `public/userdetails.php`; favorites → `public/torrents.php` + `include/functions.php`.

Discuz commit `261aa7de1aacc6966cd9b09609ff74ca6a0e1185`: notification → `upload/template/default/home/space_notice.htm`; messages/message → `space_pm.htm` + `space_pm_node.htm`; favorites → `space_favorite.htm`; profile → `space_profile.htm` + `space_profile_body.htm`; topics/replies → `space_thread.htm` and `upload/source/include/space/space_thread.php`. All header identity → `upload/template/default/common/header_userstatus.htm`.

See docs/superpowers/specs/2026-11-26-site-account-contracts.md for original contract. Additional profile/activity files were fetched read-only from the same pinned public commit into /tmp/arkdo-account-recon. Their selectors are `.u_profile li > em`, `.tl #delform tr th a`; activity is `do=thread&view=me&type=thread|reply`, optional confirmed uid and `from=space`. Reply findpost links are normalized to native viewthread with `#pidN`. Dynamic profile labels are not trusted; only a small visible field whitelist is projected.

## Review fix 1 contracts

- `discuz-activity-default-pager.html` reproduces the default `order=dateline` pager from pinned `upload/source/include/space/space_thread.php` (`$gets` / `url_implode`), in the `space_thread.htm` content shell. `discuz-notice-default-pager.html` reproduces `view=all&type=&isread=1` from pinned `space_notice.php` / `space_notice.htm`. Tests cover both directions through policy, real generated extraction, and session acceptance; nondefault filters/categories remain rejected.
- `discuz-favorites-empty.html`, `discuz-messages-empty.html`, `discuz-notifications-empty.html`, and `discuz-activity-empty.html` use the corresponding pinned template's content context and exact Simplified Chinese values from `upload/source/language/home/lang_template.php` at the same Discuz commit. The favorites marker is `#ct > .mn > .bm > p.emp` / `您还没有添加任何收藏`; PM list/detail is direct `div.emp` / `当前没有相应的短消息`; base notice is direct `div.emp` / `暂时没有提醒内容`; activity is a `p.emp` inside the `.tl > #delform > table` data cell / `还没有相关的帖子`. These are source-synthetic, not signed-in site verification.
- `discuz-unknown-sidebar-empty.html` deliberately places unknown main content beside unrelated sidebar `暂无好友`. It represents a regression input, not a claimed upstream account template. Tests reject it for all seven page kinds, as well as unrelated text, moved markers, and hidden markers in supported empty fixtures. Profile has no generic empty contract. Other empty translations or structures remain unsupported until verified.

The pinned home language file was fetched read-only from https://raw.githubusercontent.com/ComsenzDiscuz/DiscuzX/261aa7de1aacc6966cd9b09609ff74ca6a0e1185/upload/source/language/home/lang_template.php and cached at `/tmp/arkdo-account-recon/discuz-source-language-home-lang_template.php`.
