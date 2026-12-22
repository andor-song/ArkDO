# 原生论坛模拟器验证记录（2026-11-26）

本轮仅在 HarmonyOS API 26、720×1560、320 DPI 的模拟器 `ArkDO_Native_Test26` 验证两站原生流程，没有安装或操作物理手机。初始完成功能阶段 Node 24 全套回归 **593 项全部通过，0 失败、0 跳过**；签名 HAP 构建成功。实现、离线验证与设备验收分开记录，整体边界见 [原生主站](native-forums.md#当前验证2026-11-26)。

## 后续最新阶段

自检阶段628/628，随后视觉打磨最终641/641、签名构建与模拟器安装通过。最新包SHA256为 `b064023d239b98dd3c3fc3ade9d1e2b338e162bbf4b3f49dc8bfb77653fe8421`。详情见[自检报告](native-forums-selfcheck-2026-11-26.md)和[视觉报告](native-forums-visual-2026-11-26.md)。下列build编号与原截图保留为历史阶段，不代表新增登录态验收。

## 环境与证据

- 原模拟器启动遇到 WGL 错误。使用已核对官方 SHA256 的 Mesa 软件渲染包，在临时目录复制的 Emulator 中以 llvmpipe 启动；DevEco Studio 安装目录和 SDK 文件未被替换。
- 隔离模拟器运行目录：`C:\Users\kavin\AppData\Local\Temp\arkdo-emulator-software`；Mesa 下载/解包目录：`C:\Users\kavin\AppData\Local\Temp\arkdo-mesa`。
- HDC 目标始终为 `127.0.0.1:5555`。签名产物为仓库内 `entry/build/default/outputs/default/entry-default-signed.hap`，无需将签名材料复制到预览项目。最终产物 SHA256：`f03a520b2418c7f1aec8de8de115765a43563e680b344483ee01c4c6879549b8`。
- 完整截图和对应 UI 树保存在 `C:\Users\kavin\AppData\Local\Temp\arkdo-emulator-evidence`；选定截图复制到仓库 [证据目录](artifacts/native-forums-2026-11-26/)。本机目录包含修复前失败状态，不能仅按文件存在认定功能通过。
- `task6-build7-` 对应最终包，`task6-final-` 对应 build6；其余 `task6-` 截图对应本轮 build5 集成重验；`task1-`、`task3-` 对应较早任务阶段的模拟器操作。`final-`、`verified-` 是本轮之前一次集成的证据命名，不表示比 `task6-` 更新。各阶段观察范围如下。
- 独立 ArkUI 离线预览位于 `C:\Users\kavin\AppData\Local\Temp\arkdo-native-preview`，`artifacts\README.md` 记录 fixture 与运行方式。它的示例图片和无网络数据只补充布局检查，不承担真实站点、标题栏或会话验收。

## 最终 build7 检查

最终 build7 已移除临时搜索诊断，包含两项终审修复：账号未知/受限页可手动确认账号，Discuz 收藏页可切换主题/版块。完整回归593/593、签名构建、模拟器覆盖安装和启动均成功，独立复审通过。真实查询“脱壳教程”重新返回5条，标题字号21的效果可见；打开第三项原生详情再返回，关键词与结果边界保留：[搜索与字号](artifacts/native-forums-2026-11-26/task6-build7-search.jpeg)、[详情](artifacts/native-forums-2026-11-26/task6-build7-detail.jpeg)、[返回](artifacts/native-forums-2026-11-26/task6-build7-back.jpeg)。没有真实账号登录或消息访问。

## build6 与短暂搜索超时调查

build6 已包含账号默认分页/空态修复和搜索、本机库列表样式接线。签名构建成功、覆盖安装模拟器并启动，完整回归588/588通过。将列表字号调到21后，[本机收藏标题和时间](artifacts/native-forums-2026-11-26/task6-final-library-max.jpeg)在实际页面同步放大；搜索列表样式已由真实 builder 执行回归验证。build6 的真实搜索首次与重试均出现[原生超时提示](artifacts/native-forums-2026-11-26/task6-final-search-retry-state.jpeg)，关键词保留，未把它当作非空结果验收。临时诊断包和最终无诊断 build7 随后均成功返回5条；诊断记录显示跳转、GBK纠正与请求归属正常。此前超时根因没有证实，未凭猜测修改导航逻辑；保留当时失败截图。下方 build5 搜索成功证据保留对应包次。

## Task 6 build5 集成重验

| 流程 | 实际观察 | 证据 |
| --- | --- | --- |
| 吾爱破解「我的」与账号游客入口 | 账号入口为紧凑布局；点按受支持入口进入登录，未访问真实已登录账号页 | [「我的」](artifacts/native-forums-2026-11-26/task6-my-guest.jpeg)、[登录入口](artifacts/native-forums-2026-11-26/task6-guest-login.jpeg) |
| 真实搜索 → 详情 → 返回 | `脱壳教程` 返回 5 条结果；滚动后打开第三条原生详情，返回保留同一查询与完全相同的可见列表边界 | [查询](artifacts/native-forums-2026-11-26/task6-search-query.jpeg)、[进入前位置](artifacts/native-forums-2026-11-26/task6-search-scroll.jpeg)、[原生详情](artifacts/native-forums-2026-11-26/task6-search-detail.jpeg)、[返回位置](artifacts/native-forums-2026-11-26/task6-search-back.jpeg) |
| 正文图片 → 全屏 | 公开主题图片实际显示，点开全屏查看器显示 1/9 | [正文](artifacts/native-forums-2026-11-26/task6-image-visible.jpeg)、[全屏](artifacts/native-forums-2026-11-26/task6-fullscreen.jpeg) |
| 系统分享打开 → 取消 → 关闭图片 | 通过图片菜单打开系统分享，取消且未选择接收者；查看器仍在 1/9，关闭后恢复正文同一图片边界 | [图片菜单](artifacts/native-forums-2026-11-26/task6-image-menu.jpeg)、[取消后](artifacts/native-forums-2026-11-26/task6-share-cancel.jpeg)、[返回正文](artifacts/native-forums-2026-11-26/task6-image-return.jpeg) |
| 收藏详情重新打开 → 继续阅读 | 重新打开已保存详情出现继续阅读提示，点击后恢复同一图片边界 | [继续提示](artifacts/native-forums-2026-11-26/task6-resume-offer.jpeg)、[恢复位置](artifacts/native-forums-2026-11-26/task6-resumed.jpeg) |
| 本机收藏检索与单条历史删除 | 查询“免费”匹配1/1；删除本轮产生的版块历史后9→8，其余记录保留 | [检索](artifacts/native-forums-2026-11-26/task6-library-search.jpeg)、[删除前](artifacts/native-forums-2026-11-26/task6-history.jpeg)、[删除后](artifacts/native-forums-2026-11-26/task6-history-delete.jpeg) |
| 本机文字草稿保存 → 退出 → 草稿箱 → 恢复 | 使用合成标题/正文保存本机草稿，退出后草稿箱列出，重新打开文字恢复；游客发布按钮禁用且未点击 | [本机保存](artifacts/native-forums-2026-11-26/task6-draft-save.jpeg)、[草稿箱](artifacts/native-forums-2026-11-26/task6-draft-list.jpeg)、[恢复](artifacts/native-forums-2026-11-26/task6-draft-restored.jpeg) |
| 设置 → 论坛 → 不可躺 → 冷启动 → 切回 | 不可躺显示原生登录提示、浅色「我的」与设置入口；冷启动保留当前站点，再切回吾爱破解浅色页面成功；没有 TangPT 登录会话 | [登录提示](artifacts/native-forums-2026-11-26/task6-tang-gate.jpeg)、[浅色「我的」](artifacts/native-forums-2026-11-26/task6-tang-my-light.jpeg)、[冷启动](artifacts/native-forums-2026-11-26/task6-tang-restart.jpeg)、[切回吾爱破解](artifacts/native-forums-2026-11-26/task6-back52-light.jpeg) |

本轮有本机合成草稿输入，未向站点发布帖子、回复或私信；没有点击发布/发送，没有选择分享接收者。草稿恢复结论只覆盖本机标题与正文，不包括真实分类下拉控件、服务器提交或结果确认。

## 本轮较早阶段的模拟器记录

以下观察来自任务阶段或此前集成包，保留为对应功能证据；不能将其全部记作 build5 的重新操作。

| 流程 | 实际观察 | 证据 |
| --- | --- | --- |
| 本机收藏/历史检索与单条删除（Task 1） | 标题/链接检索显示匹配数，无匹配和清除可用；单条历史删除后 7 → 6，其余记录保留 | [匹配](artifacts/native-forums-2026-11-26/task1-search-match.jpeg)、[无匹配](artifacts/native-forums-2026-11-26/task1-search-empty.jpeg)、[删除结果](artifacts/native-forums-2026-11-26/task1-history-delete.jpeg) |
| 阅读字号与列表样式（Task 3） | 从「我的」右上设置进入，将正文大小调到 19，正文和阅读列表样式变化可见 | [字号设置](artifacts/native-forums-2026-11-26/task3-font.jpeg)、[正文](artifacts/native-forums-2026-11-26/task3-detail-font.jpeg)、[列表设置](artifacts/native-forums-2026-11-26/task3-list-style.jpeg)、[列表效果](artifacts/native-forums-2026-11-26/task3-list-large.jpeg) |
| 冷启动与从头阅读（Task 3） | 冷启动重新打开后显示继续提示，点击恢复同一图片边界；从头阅读后再打开没有旧进度提示 | [冷启动提示](artifacts/native-forums-2026-11-26/task3-cold-offer.jpeg)、[恢复](artifacts/native-forums-2026-11-26/task3-cold-resumed.jpeg)；本机 `task3-zero-reopen.jpeg` |
| 设置、切站、外观与本机库 | 两站设置切换及冷启动保留所选站点；「我的」右上设置、浅深色、草稿箱空态、本机收藏新增 → 原生详情 → 返回均已操作 | [设置](artifacts/native-forums-2026-11-26/final-settings-location.jpeg)、[吾爱破解深色「我的」](artifacts/native-forums-2026-11-26/final-52-my-dark.jpeg)、[不可躺「我的」](artifacts/native-forums-2026-11-26/final-tang-my.jpeg)；本机 `final-forums.jpeg`、`tang-restart.jpeg`、`tang-drafts.jpeg`、`52-library-return.jpeg` |
| 吾爱破解真实阅读与分页 | 首页、Android + 热门组合筛选、公开主题正文可读；第二页返回恢复第一页底部位置；回顶、下拉刷新、手机作者信息与选中分类可读性通过 | [浅色分类](artifacts/native-forums-2026-11-26/final-category-light.jpeg)、[深色正文](artifacts/native-forums-2026-11-26/final-detail-dark.jpeg)、[第一页底部](artifacts/native-forums-2026-11-26/final-pagination-bottom.jpeg)、[第二页](artifacts/native-forums-2026-11-26/final-page-two.jpeg)、[返回](artifacts/native-forums-2026-11-26/final-page-return.jpeg) |
| 原生权限与登录入口 | 吾爱破解阅读权限要求为 10 的主题显示站点原因；不可躺游客进入原生提示 → 登录网页 → 返回原生入口，未自动打开桌面网页 | [权限提示](artifacts/native-forums-2026-11-26/final-permission.jpeg)；本机 `final-tang-gate.jpeg`、`final-tang-login.jpeg` |
| 空搜索 | `python` 查询显示正确的原生空结果，非空结果链路后续已由 build5 补验 | [空结果](artifacts/native-forums-2026-11-26/search-region-fixed.jpeg) |
| DoH 站点范围 | 默认专用 DoH 启用时两站可加载，日志 `OFF siteScoped=true`；切回 Linux.DO 为 `secure_only`，再切回吾爱破解正常，无 ArkWeb 参数错误 `401` | [设置](artifacts/native-forums-2026-11-26/final-doh-scoped.jpeg)；`doh-site-scope.test.mjs` |

## 图片历史证据与受控测试

吾爱破解公开附件图片缺失由防盗链 Referer 导致。独立公开图片缓存添加站点 Referer，不携带账号 Cookie；早期公开样本请求返回 HTTP 200、28,422 字节。修复后逐张核对正文第一张、全屏第一至第三张及关闭后的正文位置，截图为 [正文](artifacts/native-forums-2026-11-26/verified-inline-image.jpeg)、[第一张](artifacts/native-forums-2026-11-26/verified-preview-first.jpeg)、[第二张](artifacts/native-forums-2026-11-26/verified-preview-second.jpeg)、[第三张](artifacts/native-forums-2026-11-26/verified-preview-third.jpeg)、[返回](artifacts/native-forums-2026-11-26/verified-preview-return.jpeg)。

缓存回收重试修复后的当时安装包也复测了 [深色正文图片](artifacts/native-forums-2026-11-26/final-installed-inline.jpeg)、[全屏第一张](artifacts/native-forums-2026-11-26/final-installed-preview-first.jpeg)、[第二张](artifacts/native-forums-2026-11-26/final-installed-preview-second.jpeg)和 [返回](artifacts/native-forums-2026-11-26/final-installed-return.jpeg)。`52-image-retried.jpeg`、`final-image.jpeg` 等早期本机截图包含失败状态，不作为成功证据。缓存被删除的异常情形使用行为回归验证，未在模拟器中人为删除缓存。

新增受控回归执行实际图片分享/公开图片缓存服务及查看器方法：覆盖等待系统面板启动、正确文件 URI/类型、启动失败、取消后保留图片与恢复可分享状态、下载或存储失败后重试；下载回归补充临时文件清理、迟到回调隔离、保存选择器与复制失败后的恢复。测试对网络、系统面板和系统文件接口使用受控边界，未向外部应用发送图片。原有实现首次运行这些新增用例即通过，因此这是补充回归，不能记为新增功能的 RED → GREEN。

## 离线完成与尚未覆盖

| 项目 | 当前依据 | 未验收或未实现的边界 |
| --- | --- | --- |
| 原生账号页 | 固定公开 NexusPHP/Discuz 源码、合成 DOM、真实生成脚本和页面生命周期测试；游客入口已实测 | 两站真实登录态 DOM、权限、登录过期、账号切换、分页/返回及图片待验；自定义通知/信箱、TangPT 独立通知/活动、私信发送、服务器收藏写入未完成 |
| 分类与草稿 | Discuz 新主题 `typeid` 原始 select/初始化下拉控件、选项变化复核、分类草稿保存恢复均经离线验证；本机文字草稿已模拟器恢复 | 真实站点分类控件未操作；未知必填字段、`sortid`、隐藏富文本与自定义确认不支持；真实提交禁止执行 |
| TangPT 内容 | 2026-11-25 Mate 70 RS 历史真机记录见 [TangPT 文档](tangpt-native.md#历史真机记录2026-11-25) | 当前模拟器无 TangPT 会话，最新包登录后首页/种子/海报/论坛/图片未重验；历史真机结果不替代最新包验收 |
| 图片、下载、分享 | 公开图片样本、全屏返回、系统分享取消与受控失败/取消回归 | 所有图床、私有图片、长图、真实下载/另存为、其他应用实际接收分享待验 |

站点与 Bing 搜索结果会变化，5 条是本次查询的实际观察，不是固定数量保证。上述通过项不等于两站已达到 L 站全部原生功能。后续验证继续禁止发布测试内容。
