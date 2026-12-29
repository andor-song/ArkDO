# 邻度原生业务与应用内网页实施计划

> 按 Superpowers executing-plans 顺序执行；先写失败测试，再做最小实现，每批回归并提交到功能分支。详细约束见 [设计](../specs/2026-12-29-native-client.md)。

**目标**：API 26 下以 ArkUI 和平台网络能力保留单站全部功能，只在用户明确访问网页或进入专用站点授权步骤时使用 ArkWeb，消除业务取数对隐藏网页的依赖。

**代码根**：下文 `.ets` 相对 `entry/src/main/ets`，测试相对 `tools/tests`。依赖外部服务的项未通过时不切断旧通道，先继续无依赖项。

## 1. 收尾主入口访客（基线 256e2ec）

- [x] 跑 `native-main-reader`、`native-public-images`、`public-image-integration`、`doh-speed-tester` 和 `linux-reading-font-reactivity`。先复现编译回调缺少 ContentImageCache，再给 VM 加无公开图片的缓存替身，不跳过回调。
- [x] 复查 `entryability/EntryAbility`、`views/pages/RootTabPage`、`services/session/NativeGuestPolicy`、`services/network/{NativeForumClient,PublicJsonRequest,PublicForumPath}`：新访客 GET、旧身份检查、主动登录、取消、图片重试、严格 DoH 和失效回包。使用隔离包验证首页和网络错误态；样例图集重试与实站分开。
- [x] 编译 API 26 双模式，跑全量，检查暂存差异，提交访客迁移。

阶段记录：API 26 普通 Debug 及未签名 Release 编译成功，Node 1567/1567。API 26 模拟器离线图集验证滑动、加载失败重试、返回；普通包验证访客网络错误和设置。模拟器到实站 DNS 有响应，NetworkKit 在 HTTP 响应前超时（2300028），公开内容的实站验收待补。

## 2. 显式网页留在邻度，检查布局与单站边界

修订依据：`39946bb` 把普通网址交给系统，与用户最新要求冲突。以下为待执行方案，先明确原生能力边界，独立交付导航，不等价于账号迁移。保留 `760e600` 的搜索栈设计思路，不整批回退旧实现。

- [ ] **2A 先固定路由契约**。改 `linux-only-ui.test.mjs`、`native-link-sections.test.mjs`、`linux-navigation.test.mjs`、`credit-history-ui.test.mjs`、`forum-onboarding-ui.test.mjs`。执行真实 builder 回调：`/t/42/7` 去第 7 楼，`//example.test/a?b#c` 在原栈追加网页，`/latest` 由同站深链确认内开，`javascript:` 和带凭据的 URL 不入栈。对话框取消不变栈；发红包只转到固定交易页，无系统调用。先跑 `node --test tools/tests/{linux-only-ui,native-link-sections,linux-navigation,credit-history-ui,forum-onboarding-ui}.test.mjs`，确认旧外开行为导致失败。
- [ ] **2B 独立验证网页边界**。在 `doh-site-scope.test.mjs`、`web-resource-callbacks.test.mjs` 和新增 `in-app-web.test.mjs` 测 `初始化 → 设置模式 → 首次 Web 请求`，初始化或配置失败时零加载，主框架失败可重试，子资源错误不盖整页，非 HTTP(S) 主导航被拒绝。测试网页两级历史、关闭、连续入栈与回退释放。先在 API 26 隔离预览验证外站临时环境和跨域处理，不从网页登录结果推断原生授权。
- [ ] **2C 实现共用页面**。将 `services/content/SystemLink` 的校验改为 `WebAddress`，在 `navigation/AppRoutes` 定义 `WEB` 和 `WebRouteParam`。`services/network/DohManager` 返回配置结果。`views/pages/WebViewPage` 按需初始化，控制首载与导航，保留域名、复制、刷新、重试和关闭，移除外开按钮。不得给任意网页接入 `ArkWebNetworkBridge`。运行 2B 测试至通过。
- [ ] **2D 接入来源栈**。`views/pages/RootTabPage` 与 `views/components/SearchFlow` 只在原生不能处理或显式看网页时压入各自的 `WEB`。`views/pages/{CreditHistoryPage,LevelProgressPage,DraftsPage,UserProfilePage,RedEnvelopePage}` 对齐入口文案和回调，`docs/credit-red-envelopes.md` 与实现同步。查 `NexusSitePage` 等旧代码残留、主入口静态依赖及系统 URL 调用，保留用户选择本地文件打开方式。重跑 2A/2B，双模式构建、全量回归后单独提交。
- [ ] **2E 模拟器验收**。只用 `ArkDO_Native_Test26` 和隔离包：启动不预热 Web；点击普通链接、`arkdo://browse?url=https%3A%2F%2Flinux.do%2Flatest`、搜索结果内链接、交易页，核验当前任务、实际域名、返回位置、弹窗和异常。开启/关闭/严格模式分别检查下发、解析、TLS、HTTP 和页面结果；不以设置调用成功冒充 DoH 查询成功。登录态不足的情形记未验收，不提交交易。
- [ ] 查 `module.json5`、页面清单、`pages/Index`、`SiteForumRoot`、Nexus 页面/下载与旧数据；分离仍复用的模块后再清理无入口实现及其专用资源。检查设置中「论坛地址」只读显示 `linux.do`，没有切站、客户端官网或反馈，检查首末条横滑、深色、大字、窄屏、折叠及输入布局。只修可复现问题，先补回归。

历史记录：`39946bb` 的双构建和 1570 项测试仅对应旧系统外开方案，不能作为应用内网页的验收结果。

## 3. 解耦服务并核实三项正式接入条件

- [ ] 盘点 `services` 内直接引用 `ArkWebNetworkBridge` 的消费者；区分 JSON 读写、二进制、长轮询、Web 生命周期。先以可注入的 `JsonNetworkClient` 替换纯 JSON 服务依赖，验证未绑定时显式失败、切身份后不沿用旧实例、账号写入不重试。保留启动层绑定和独立公开入口。
- [ ] 对照 Discourse 官方 User API Keys 与 Linux.DO 公布能力，记录可注册的客户端、重定向、所需 scope、撤销、消息与附件限制；单独对照 `docs/credit-red-envelopes.md` 和 Credit 官方授权/领取合同；查询 Connect 是否有受支持的等级接口。SDK 26 查 NetworkKit DoH 强制模式。无文档或不可达一律记待核实，不猜授权路径。

## 4. 按能力迁移账号、消息、积分、等级

- [ ] 仅对确认支持的授权接入 `EntryAbility` 回调、`services/session` 和平台安全存储；先测取消、伪造或过期回调、吊销、重启、切账号。身份读回一致后再启用账号通道；旧会话未确认迁移前不删除。
- [ ] 按用户资料与主题 → 收藏、点赞、投票 → 草稿、发帖、编辑、附件 → 通知、私信和 MessageBus 顺序替换网络适配。每项测 401/403、网络中断、回包乱序与重复操作；模拟器使用获授权测试账号逐项核对实站，不自动制造公开内容。
- [ ] 独立替换 `LdcCreditWebHost`；保留 `RedEnvelopeAttemptStore`、`RedEnvelopePage`、`CreditHistoryPage`。详情不得领取，连点只发一次，未知结果跨重启只查询，成功对账余额与流水，实领需可用账号和明确操作。`LevelProgressPage` 对照站点真实数据；无授权不把网页打开当完成。

## 5. 拆兼容层与交付

- [ ] 上述实站验收后删 `ArkWebHost`、旧登录/验证、`WebSessionManager`、桥、Cookie 适配等业务依赖，保留显式网页所需的独立 DoH 配置。入口图与全项目双查 `@kit.ArkWeb`、`@ohos.web`、`Web(`、动态导入、资源及最终 HAP。对照显式网页、专用可见授权及引擎配置清单。模拟器冷启动、登录后读写、积分、登出均不加载隐藏 Web。
- [ ] SDK 26 隔离工程运行 `hvigorw assembleApp -m project -p product=default -p buildMode=debug --type-check --no-daemon --no-incremental` 和 `release`。指定 `ARKDO_COMPILED_POST_RICH_CONTENT` 为对应 Release 编译产物，以 Node 24 跑 `node --test --test-reporter=tap tools/tests/*.test.mjs`，无失败且无非预期跳过。`git diff --check` 与 `git diff --cached --check` 均无输出才推送。
- [ ] 普通 Debug 包复验设计矩阵，记录日期、版本、场景、结果和阻塞。实站无 HTTP 响应时报告解析/HTTPS 分阶段结果，绝不换代理、关闭 TLS 或把样例算实站。当前只用模拟器；真机和合入待用户另行安排。
