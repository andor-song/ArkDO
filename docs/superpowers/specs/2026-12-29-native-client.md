# 邻度 · API 26 纯原生客户端与应用内网页架构设计（2026-12-29 修订版）

**目标**：在 HarmonyOS API 26 下，以 `ArkUI`、`RemoteCommunicationKit (rcp)` / `NetworkKit`、`ImageKit`、`Asset Store Kit` 和 `TaskPool` 完成 Linux.DO 单站启动、阅读、互动、消息、账号、积分与等级流程。**全面消灭后台常驻/隐藏 WebView（`ArkWebHost`、`LdcCreditWebHost`、`LevelProgressPage` 隐藏 Web）**；仅在**用户显式打开网页**（走应用内 `WebViewPage` 以复用内置 DoH 能力，绝不自动外跳系统浏览器）以及**用户主动触发的可见登录/站点验证步骤**时按需挂载 `ArkWeb`，用完即毁。在 `codex/harmony-native-client` 分支渐进实施，保留最新四栏原生导航（`话题 · 版块 · 消息 · 我的`）与正式包用户数据兼容。配套执行步骤见 [详细实施计划](../plans/2026-12-29-native-client.md)。

---

## 1. 现状诊断与核心架构决策

- **基线状态**：独立阅读窗口、离线数学公式（`TaskPool` + `ImageKit` SVG 解码）、Markdown 编辑预览（`TaskPool`）已彻底脱离 Web；但主入口仍有隐藏宿主 Web 与 `39946bb` 临时引入的系统浏览器外跳逻辑。必须区分四个独立判据：**原生 UI 外观 ≠ 运行期零隐藏 Web ≠ 静态依赖图隔离 ≠ 实站全功能可用**。
- **推翻 `39946bb` 外跳系统浏览器，统一收口回应用内 `WebViewPage`**：
  - 系统浏览器无法继承应用内 `DohManager` 的 DoH 解析能力；在 DNS 污染环境下，把站内未原生化页面、Credit 发红包交易页或第三方积分红包页抛给系统浏览器会导致直接无法打开。
  - 所有站内未原生化链接、社区生态网页及帖子外链，**默认一律在发起页所在导航栈（主栈 `RootTabPage` 或搜索栈 `SearchFlow`）内压入应用内 `WebViewPage`**。网络失败时展示应用内重试与 DoH 诊断入口，绝不自动拉起外部浏览器。
- **解决原生通道 `SECURE_ONLY` DoH 自锁问题（升级为 `rcp` + 自管 DoH 解析）**：
  - 现状缺陷：`@ohos.net.http` 的 `dnsOverHttps` 无法保证严格禁止系统 DNS 回退，导致当前 `DohProfiles.publicReadDns` 在默认 `SECURE_ONLY` 严格模式下直接返回 `undefined` 自锁阻断请求。
  - 架构修正：原生传输层引入 API 26 `@kit.RemoteCommunicationKit`（`rcp.Session`），配合应用层受控的 **RFC 8484 DoH 解析器 + `DynamicDnsRule`（开启 `happyEyeballOnDnsRule: true`）**。严格模式下仅使用 DoH 返回的干净 IP 建立连接（保留完整 HTTPS SNI 与系统标准 X.509 证书校验，严禁跳过 TLS 校验），DoH 失败则明确报错、绝不回退污染系统 DNS；`AUTO` 模式下允许 DoH 失败后回退系统解析。
- **零隐藏 WebView 的双轨原生鉴权模型（消除外部未证实假设的阻塞）**：
  - **轨道 A（官方 API Key 优先）**：若实站验证确认 Linux.DO 开放第三方 `User API Key` 且覆盖所需读写/消息 scope，优先采用可见授权页 + 加密回调 + `Asset Store Kit` 硬件级安全存储。
  - **轨道 B（可见一次性登录/验证 + 原生 `rcp` 会话托管兜底）**：针对不支持 `User API Key` 的插件接口（如 Boost、Chat、Follow、Shared Issue）、无第三方原生 OAuth 的 `credit.linux.do` BFF 接口、以及纯 SSR HTML 的 `connect.linux.do` 等级页，**仅在用户主动点击登录或人工过盾的数秒内挂载可见 WebView**，完成后提取同源会话凭证存入 `Asset Store Kit` 并立即销毁 WebView；后续所有 JSON API 读写、MessageBus 长轮询及 Connect HTML 拉取（交由 `TaskPool` 运行原生解析器提取进度）均由原生 `rcp` 客户端直接收发，彻底清零后台隐藏 WebView，内存降低 150~250 MB。
- **单站纯净边界**：设置中「论坛地址」只读展示 `linux.do`，移除多站切换与旧站点阅读器入口；保留升级用户的历史草稿与本地偏好不丢失。

---

## 2. 产品与路由边界：原生业务 + 应用内显式网页

判断依据是**用户意图与原生覆盖度**：能原生承载的目标走纯原生页；需网页承载的目标走应用内带 DoH 的 `WebViewPage`。

| 入口场景 | 目标路由与安全约束 |
| :--- | :--- |
| **首页、版块导览、搜索、话题详情、图片预览、用户主页、消息中心、编辑器、设置** | **100% ArkUI 原生页面**。普通启动与原生浏览期间绝不预热或初始化 `ArkWeb` 引擎。 |
| **已支持的帖子/楼层、用户主页及子栏、官方 Credit 红包详情** | 在当前所在导航栈（主栈或搜索栈）压入对应原生页。红包详情页保持只读，仅用户主动点「拆红包」才发一次持久化防重请求。 |
| **站内未原生化路径（如 `/latest`、版规说明）、Credit 交易页、积分乐园第三方红包页、普通外链 HTTP(S)、显式「查看原网页」** | **在同一导航栈压入应用内 `WebViewPage`**，保留完整 Query 参数与 `#anchor` 锚点。Credit 发红包页（`credit.linux.do/trade`）与第三方红包页（如 `hb.unsnow.org`、`hb.lafi.sh`）在应用内完成浏览与手动操作，客户端不收集支付密码、不自动代点提交。 |
| **系统推送通知、外部 `arkdo://` 深链** | 保持精确的 `https://linux.do` 来源校验；命中原生路由则直达对应话题/楼层/用户，未识别的站内路径在应用内 `WebViewPage` 打开；拒绝外部构造的非主站跳转。 |
| **附件下载、图片保存与系统分享** | 走原生下载流与系统文件/分享面板（本地沙箱文件 URI），不借文件分享接口转发 `http(s)://` 链接。 |
| **登录、OAuth 授权、Cloudflare 访问验证** | 仅在用户主动点击登录或服务端明确返回挑战（403 Challenge）且用户确认时，弹出**可见**的登录/验证页；严禁拦截或自动绕过人机验证，验证完成后立即释放 Web 实例。 |

---

## 3. 主入口 Web 依赖盘点与清退路线

从 `entryability/EntryAbility` 与 `pages/Index` 静态依赖图出发，将现有 5 类 `Web` 构造点全部收口为「仅显式浏览页 + 仅瞬时可见登录/验证页」：

| 现有路径（相对 `entry/src/main/ets/`） | 当前问题 | 目标形态与清退验收条件 |
| :--- | :--- | :--- |
| `views/pages/{RootTabPage,CreditHistoryPage}` + `views/components/SearchFlow` | `39946bb` 改为调系统外部浏览器，丢失应用内 DoH 能力 | **最先修复（阶段 2）**：恢复并加固共用 `WebViewPage`，主栈与搜索栈各自内开 `WEB` 路由；移除自动外跳逻辑，顶栏 `⋮` 菜单仅保留用户手动触发的复制链接与备用外开逃生口。 |
| `views/components/ArkWebHost` | 后台常驻隐藏 WebView 承载论坛请求与 MessageBus | **阶段 3~4 清退**：用原生 `rcp` 客户端（含自管 DoH 与安全存储凭据）替换全部 JSON 读写、头像/正文图片缓存、附件上传下载与 MessageBus 长轮询；全功能真机验收通过后彻底移除组件。 |
| `views/components/LdcCreditWebHost` | 后台隐藏全屏透明 WebView 拉取 Credit 余额与红包接口 | **阶段 4 清退**：Credit 登录复用可见 OAuth 流程并将独立会话存入 `Asset Store Kit`；余额、七日统计、流水、红包详情与拆红包全部改走原生 `rcp` 同源契约请求，验收后移除隐藏宿主。 |
| `views/pages/LevelProgressPage` | 页内挂载隐藏 WebView 加载 `connect.linux.do` 并注入 JS 抠 DOM | **阶段 4 清退**：改由原生 `rcp` 携带安全会话拉取 `connect.linux.do` 响应 HTML，交由 `TaskPool` 纯原生 HTML/正则解析器提取信任等级指标渲染 ArkUI 环形/条形图；无后台 Web 实例。 |
| `views/pages/{LoginPage,CfChallengePage}` | 登录与人机验证 | **保留为按需瞬时可见页**：仅在用户登录或触发人机验证时挂载，完成即销毁，日常浏览零驻留。 |

---

## 4. 应用内 `WebViewPage` 的安全、隔离与 DoH 规范

1. **导航与返回栈闭环**：
   - 统一经 `WebAddress` 校验器过滤（仅允许合法 `http://` / `https://`，拒绝 `javascript:`、`data:`、`file:`、控制字符及 `user:pass@host` 凭据混淆地址）。
   - 主栈与搜索栈各自挂载 `WEB` 目的地，网页内部链接点击、30x 重定向以及 `target="_blank"` 新窗口请求（通过 `multiWindowAccess(true)` + `onWindowNew` 拦截回灌 `controller.loadUrl`）一律留在当前 `WebViewPage` 实例，不反复压原生栈，也不跳出系统浏览器。
   - 顶栏展示实时标题与当前真实域名（随重定向同步更新，防止钓鱼误导）、线性进度条、刷新按钮与 `⋮` 更多菜单（复制链接、关闭返回、以及排在末位的手动「用系统浏览器打开」逃生口）。系统侧滑/返回键优先消费 `controller.accessBackward()` 网页历史，无历史时弹出回原栈位。
2. **基于 API 26 `incognitoMode` 的双档会话隔离（兼顾安全与生态 SSO）**：
   - API 26 的 `Web({ src, controller, incognitoMode })` 在构造期决定存储分区，不可在单实例内动态切换。据此按初始目标域名分两档挂载：
     - **社区可信与 SSO 生态档（`incognitoMode: false`）**：目标为 `linux.do`、`*.linux.do`（如 `credit.linux.do`、`connect.linux.do`）及已核实的社区积分乐园 OAuth 红包站（如 `hb.unsnow.org`、`hb.lafi.sh`）。共享标准同源 Cookie 仓（浏览器同源策略天然保证外站读不到 `linux.do` 的 `_t` Cookie），使第三方红包页跳转 `connect.linux.do` OAuth 时免去重复输入账号密码；同时强制 `putAcceptThirdPartyCookieEnabled(false)`。
     - **外部普通网页档（`incognitoMode: true`）**：其余一切外部站点默认以无痕隔离模式打开，不携带任何历史 Cookie，关闭页面时清理临时存储。
   - **零特权桥铁律**：`WebViewPage` 严禁注册 `ArkDOBridge` 或任何 `javaScriptProxy`，关闭 `fileAccess(false)`，混合内容收紧为 `MixedMode.Compatible`，`onOverrideUrlLoading` 拦截一切非 `http(s)` 自定义 scheme 唤起。
3. **DoH 严格首载时序与“专用 DoH 外站死锁”破局**：
   - **首载门卫**：`WebViewPage` 初始挂载时先不直填未配置的请求，先执行 `DohManager.ensureWebEngine(context)` 获取明确状态（`ok` / `engineError` / `dohError`），确认 `initializeWebEngine()` 与 `setHttpDns` 已成功下发后再触发首次导航；若严格模式下引擎或 DoH 下发失败，直接展示应用内错误态（提供「重试」与「网络设置」），绝不静默裸奔发请求。
   - **专用 DoH 访问外站兼容**：内置 `论坛优选`（`edge.47258.xyz`）与 `论坛备用` 属于仅解析 Linux.DO 相关域名的专用 DoH。当用户开启 `SECURE_ONLY` + 专用 DoH 且在 `WebViewPage` 打开非 `*.linux.do` 外站时，专用解析器必然无法解析外站域名。此时若主框架报 `ERR_NAME_NOT_RESOLVED`，错误页明确提示“当前使用的是论坛专用 DoH（严格模式），不包含该外部网站域名”，并提供一键**「本次临时允许系统 DNS 解析外站」**（调用 `applyTransientMode(AUTO)` 重载，离开 `WebViewPage` 时在 `aboutToDisappear` 自动还原 `applyActive`），既不篡改用户持久化的严格设置，又彻底解决外链打不开的痛点。

---

## 5. 原生网络、防重与异常处理准则

1. **纯接口依赖**：所有业务 `Service` 仅依赖与平台无关的 `JsonNetworkClient` / `BinaryMediaClient` 接口，严禁直接 `import { webview } from '@kit.ArkWeb'`。
2. **原生 DoH 与连接治理**：基于 `rcp.Session` 统一管理超时（连接 8s / 读取 15s）、请求取消、并发上限、ETag 条件缓存与错误分类（DNS 失败 / TLS 握手阻断 / 连接超时 / HTTP 401·403·429·5xx / 403 Cloudflare Challenge）。日志全面脱敏，严禁打印完整查询参数、Cookie、Token 或响应正文。
3. **身份切换与写操作安全**：账号切换或登出时立即递增会话代次（epoch）、中止在途请求并隔离缓存；所有写操作（发帖、回复、点赞、投票、拆红包、私信）禁止自动重试重放；红包领取继续严格执行 `RedEnvelopeAttemptStore` 先落盘加锁再请求、结果不明跨重启仅只读对账的铁律。

---

## 6. 分阶段验收矩阵

| 验收域 | 通过标准 |
| :--- | :--- |
| **原生访客与版块导览** | 冷启动零 `ArkWeb` 引擎初始化；首页排序秒切、独立「版块」双栏页（简介/热度/收藏/搜索）、帖子详情、离线公式、图片缓存与重试在 DoH 关闭 / 自动 / 严格三态下均符合预期。 |
| **应用内显式网页（`WebViewPage`）** | 主栈与搜索栈点击站内未实现页、Credit 交易页、积分乐园红包页、普通外链均在应用内打开，**零自动拉起系统浏览器**；网页多级前进后退、重定向域名更新、`target="_blank"` 内开、DoH 首包生效及外站专用 DoH 提示均验证通过。 |
| **原生账号与互动闭环** | 经可见授权/登录建立安全凭据后，后台零隐藏 WebView 完成刷新会话、发帖/回复/编辑、上传附件、书签/回应/投票、提醒/私信/Chat 及 MessageBus 实时推送；遇 CF 挑战可平滑唤起可见验证并恢复。 |
| **原生积分与等级进度** | 移除 `LdcCreditWebHost` 与 `LevelProgressPage` 隐藏 Web 后，原生 `rcp` 准确读取 Credit 余额、七日统计、红包中心三栏流水、红包详情与实领对账；`connect.linux.do` 等级环卡与网页端数据逐项一致。 |
| **构建与交付门禁** | 静态依赖扫描确认业务服务层零 `@kit.ArkWeb` 引用，运行期除 `WebViewPage` 与瞬时登录/验证外零 `Web` 实例；API 26 Debug + Release `--type-check` 编译通过，Node 全量回归测试 100% 通过，**模拟器与 USB 真机双端实测记录齐备**。 |
