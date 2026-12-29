# 邻度纯原生迁移实施计划

> 按 Superpowers executing-plans 顺序执行；先写失败测试，再做最小实现，每批回归并提交到功能分支。详细约束见 [设计](../specs/2026-12-29-native-client.md)。

**目标**：API 26 下以 ArkUI 和平台网络能力保留单站全部功能，消除产品对 ArkWeb 的依赖。

**代码根**：下文 `.ets` 相对 `entry/src/main/ets`，测试相对 `tools/tests`。依赖外部服务的项未通过时不切断旧通道，先继续无依赖项。

## 1. 收尾主入口访客（基线 256e2ec）

- [x] 跑 `native-main-reader`、`native-public-images`、`public-image-integration`、`doh-speed-tester` 和 `linux-reading-font-reactivity`。先复现编译回调缺少 ContentImageCache，再给 VM 加无公开图片的缓存替身，不跳过回调。
- [x] 复查 `entryability/EntryAbility`、`views/pages/RootTabPage`、`services/session/NativeGuestPolicy`、`services/network/{NativeForumClient,PublicJsonRequest,PublicForumPath}`：新访客 GET、旧身份检查、主动登录、取消、图片重试、严格 DoH 和失效回包。使用隔离包验证首页和网络错误态；样例图集重试与实站分开。
- [x] 编译 API 26 双模式，跑全量，检查暂存差异，提交访客迁移。

阶段记录：API 26 普通 Debug 及未签名 Release 编译成功，Node 1567/1567。API 26 模拟器离线图集验证滑动、加载失败重试、返回；普通包验证访客网络错误和设置。模拟器到实站 DNS 有响应，NetworkKit 在 HTTP 响应前超时（2300028），公开内容的实站验收待补。

## 2. 去掉通用内嵌浏览器，检查布局和单站边界

- [x] 给 `services/content/LinkRouter` 及新的系统链接处理写表驱动测试：站内已支持深链保持原生；用户主动打开的普通 HTTP(S) 和未知同站路径走系统；危险协议、伪同源、混淆地址拒绝；打开失败提示、不压栈。检查 `entryability` 外部事件是否能造成自动外跳。
- [ ] 替换 `views/pages/RootTabPage` 和 `views/components/SearchFlow` 的通用 `WebViewPage` 分支，保留红包详情、草稿、用户资料和等级的明确外开按钮。给主入口做依赖图回归；模拟器检查外开、返回、搜索栈和失败提示。
- [ ] 查 `module.json5`、页面清单、`pages/Index`、`SiteForumRoot`、Nexus 页面/下载与旧数据；分离仍复用的模块后再清理无入口实现及其专用资源。检查设置中「论坛地址」只读显示 `linux.do`，没有切站、客户端官网或反馈，检查首末条横滑、深色、大字、窄屏、折叠及输入布局。只修可复现问题，先补回归。

阶段记录：主入口与搜索的通用网页路由已替换；API 26 双模式构建和 Node 1570/1570 通过。模拟器普通包验证 Linux.DO 深链确认、取消、打开系统浏览器；返回前设备已断开，待复验。此轮站点返回访客受限提示，未见公开正文。

## 3. 解耦服务并核实三项正式接入条件

- [ ] 盘点 `services` 内直接引用 `ArkWebNetworkBridge` 的消费者；区分 JSON 读写、二进制、长轮询、Web 生命周期。先以可注入的 `JsonNetworkClient` 替换纯 JSON 服务依赖，验证未绑定时显式失败、切身份后不沿用旧实例、账号写入不重试。保留启动层绑定和独立公开入口。
- [ ] 对照 Discourse 官方 User API Keys 与 Linux.DO 公布能力，记录可注册的客户端、重定向、所需 scope、撤销、消息与附件限制；单独对照 `docs/credit-red-envelopes.md` 和 Credit 官方授权/领取合同；查询 Connect 是否有受支持的等级接口。SDK 26 查 NetworkKit DoH 强制模式。无文档或不可达一律记待核实，不猜授权路径。

## 4. 按能力迁移账号、消息、积分、等级

- [ ] 仅对确认支持的授权接入 `EntryAbility` 回调、`services/session` 和平台安全存储；先测取消、伪造或过期回调、吊销、重启、切账号。身份读回一致后再启用账号通道；旧会话未确认迁移前不删除。
- [ ] 按用户资料与主题 → 收藏、点赞、投票 → 草稿、发帖、编辑、附件 → 通知、私信和 MessageBus 顺序替换网络适配。每项测 401/403、网络中断、回包乱序与重复操作；模拟器使用获授权测试账号逐项核对实站，不自动制造公开内容。
- [ ] 独立替换 `LdcCreditWebHost`；保留 `RedEnvelopeAttemptStore`、`RedEnvelopePage`、`CreditHistoryPage`。详情不得领取，连点只发一次，未知结果跨重启只查询，成功对账余额与流水，实领需可用账号和明确操作。`LevelProgressPage` 对照站点真实数据；无授权不把外开当完成。

## 5. 拆兼容层与交付

- [ ] 上述实站验收后删 `ArkWebHost`、旧登录/验证、`WebSessionManager`、桥、Cookie 适配、旧 `DohManager` 的 Web 绑定等残余。入口图与全项目双查 `@kit.ArkWeb`、`@ohos.web`、`Web(`、动态导入、资源及最终 HAP。模拟器冷启动、登陆后读写、积分、登出均不加载 Web。
- [ ] SDK 26 隔离工程运行 `hvigorw assembleApp -m project -p product=default -p buildMode=debug --type-check --no-daemon --no-incremental` 和 `release`。指定 `ARKDO_COMPILED_POST_RICH_CONTENT` 为对应 Release 编译产物，以 Node 24 跑 `node --test --test-reporter=tap tools/tests/*.test.mjs`，无失败且无非预期跳过。`git diff --check` 与 `git diff --cached --check` 均无输出才推送。
- [ ] 普通 Debug 包复验设计矩阵，记录日期、版本、场景、结果和阻塞。实站无 HTTP 响应时报告解析/HTTPS 分阶段结果，绝不换代理、关闭 TLS 或把样例算实站。当前只用模拟器；真机和合入待用户另行安排。
