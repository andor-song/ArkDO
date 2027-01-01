# 邻度纯原生客户端与应用内网页实施计划（2027-01-01 收尾状态）

> 纯原生实现已落地；实现完成、离线门禁、模拟器检查和真机实测分别记录，不能相互替代。架构约束详见 [整体架构与技术设计](../specs/2026-12-29-native-client.md)。

**总体目标**：在 HarmonyOS API 26 下保留「邻度」单站全部社区功能与最新四栏原生体验（`话题 · 版块 · 消息 · 我的`），将所有站内未原生化链接与外链统一收口到**带 DoH 能力的应用内 `WebViewPage`（不自动跳系统浏览器）**，并用 `RemoteCommunicationKit (rcp)` + 原生安全存储逐步替换全部后台隐藏 WebView（`ArkWebHost`、`LdcCreditWebHost`、`LevelProgressPage` 隐藏 Web）。

**路径约定**：源码路径相对 `entry/src/main/ets/`，测试路径相对 `tools/tests/`。

## 当前交付状态

| 阶段 | 实现状态 | 本轮验证状态 |
| --- | --- | --- |
| 1 原生访客与严格 DoH | 已完成原生传输、严格 DoH 与挑战识别 | 真机网络探针待验收 |
| 2 应用内网页闭环 | 路由、可见网页与 DoH 门卫已实现 | API 26 模拟器可用；完整交互与真机矩阵待验收 |
| 3 原生网络底座 | RCP、凭据隔离、账号代次与失效处理已实现 | WSL 与 Windows 全量各 4730/4730 通过 |
| 4 论坛、消息、Credit、Connect 迁移 | 业务已切换原生通道，按需保留可见登录/验证页 | 登录态实站功能与媒体真机矩阵待验收 |
| 5 移除后台 Web 与交付 | 隐藏宿主和旧桥接脚本已移除 | API 26 Debug/Release `--type-check` 签名构建均零错误通过；真机验收待完成 |

- 本轮先前仅连接 API 26 模拟器，没有物理设备；末轮检查已无连接设备。未完成真人 CAPTCHA 放行后的原生恢复验收。
- 此前网络观测：严格 DoH 且保持有效 TLS 证书校验时，原生请求返回 HTTP 403、`cf-mitigated: challenge`；代理出口也出现挑战。这证明已到达站点挑战响应，不能据此认定 TLS 指纹差异或宣称已打通。
- 本轮只做现有实现收尾与验证，不新增 OAuth 接入；真机与登录态检查保留下方未勾选项目。
- 本地历史 `docs/artifacts/` 共 398 个文件、约 34 MiB，包含设备标识与本机路径，仅本地保留并由 `.gitignore` 排除；未删除或加入版本控制。

---

## 阶段 1：主入口原生访客基线与真机网络探针（在 256e2ec / 760e600 基础上补齐）

- [x] 原生主入口、公共图片、DoH 和阅读字号等基础实现与历史离线回归已落地；本轮完整门禁以「当前交付状态」为准。
- [ ] **1A 真机网络与站点能力实测探针（最终真机待验收项，解决模拟器 2300028 盲区）**：
  - 在已连接的 HarmonyOS 真机（USB `hdc`）上实测原生网络栈直连 `https://linux.do`、`https://cdn.ldstatic.com`、`https://credit.linux.do`、`https://connect.linux.do` 的 DNS、TLS 握手与 HTTP 响应表现，区分「模拟器虚拟网卡超时」与「实站 Cloudflare TLS 指纹 / Challenge 策略」。
  - 在当前按需可见登录/验证方案下核对原生请求、会话恢复与账号接口；不将新的第三方 OAuth / User API Key 接入列入本次收尾。
- [x] **1B 打通原生通道的真 `SECURE_ONLY` 严格 DoH（修复自锁问题）**：
  - 基于 `@kit.RemoteCommunicationKit`（`rcp.Session`）封装原生 `DohResolver`（向当前选定 DoH 服务器发起 RFC 8484 查询并按 TTL 缓存 IP，通过 `DynamicDnsRule` + `happyEyeballOnDnsRule: true` 注入会话，保持完整 HTTPS 证书校验）。
  - 修复 `services/network/DohProfiles.ets` 的 `publicReadDns` 在默认 `SECURE_ONLY` 模式下直接返回 `undefined` 阻断原生请求的缺陷：严格模式下强制只用 DoH 解析结果，解析失败则明确报错提示检查 DoH，绝不回退系统 DNS。

---

## 阶段 2：应用内 `WebViewPage` + DoH 闭环（替代 `39946bb` 系统浏览器外开）

> **核心目标**：站内未实现页、Credit 发红包交易页、积分乐园第三方红包页及帖子外链 **100% 在应用内 `WebViewPage` 打开并走内置 DoH**，绝不自动拉起系统浏览器。

- [x] **2A 先固定应用内网页路由契约（测试先行）**：
  - 更新 `linux-only-ui.test.mjs`、`native-link-sections.test.mjs`、`linux-navigation.test.mjs`、`credit-history-ui.test.mjs`、`forum-onboarding-ui.test.mjs`：
    - `/t/42/7` 直达原生第 7 楼；
    - 站内非原生路径（如尚未原生化的版规页）、`//example.test/a?b#c`、Credit 交易页 `https://credit.linux.do/trade`、第三方红包分享页均在**发起方所在导航栈（`RootTabPage` 主栈或 `SearchFlow` 搜索栈）**压入 `AppRouteName.WEB`；
    - 拒绝 `javascript:`、`data:`、`file:` 及含 `user:pass@` 凭据混淆的 URL 入栈；
    - 确认不再自动调用 `context.openLink` 外跳系统浏览器。
- [x] **2B 验证 DoH 首载门卫、双档隔离与外站专用 DoH 兼容（新增 `in-app-web.test.mjs`）**：
  - `DohManager.ensureWebEngine(context)` 返回结构化结果；验证 `引擎初始化 → setHttpDns 下发成功 → 触发首次网页加载` 严格顺序，若严格模式下引擎或 DoH 配置失败则零网络请求并展示重试/网络设置引导。
  - 验证 `WebAddress` 分类器：`*.linux.do` 及已核实的社区 OAuth 红包域名使用 `incognitoMode: false`（保留 Connect SSO 免重复登录能力，关闭第三方跨站 Cookie），其余陌生外站使用 `incognitoMode: true`（无痕隔离）。
  - DoH 关闭或当前解析配置导致请求失败时，展示明确错误，并由用户通过网络设置手动调整（方案 A）；不得为恢复访问自动切换 DNS 模式或放宽 TLS 校验。
  - 验证网页多级历史回退（侧滑/返回键先退网页历史再出栈）、重定向后顶栏真实域名同步刷新、`target="_blank"`（`onWindowNew`）内开不弹窗、子资源失败不误盖整页错误态。
- [x] **2C 重构 `WebAddress`、`DohManager` 与 `WebViewPage`**：
  - 将 `services/content/SystemLink.ets` 升级为 `services/content/WebAddress.ets`（含安全校验、域名提取与 `isTrustedEcosystemHost` 判定），在 `navigation/AppRoutes.ets` 恢复标准 `WEB` 与 `WebRouteParam`。
  - 加固 `views/pages/WebViewPage.ets`：移除任何 JS Bridge 注入，`fileAccess(false)`、`mixedMode(MixedMode.Compatible)`、接入 `onOverrideUrlLoading` 拦截非 `http(s)` scheme、接入 `onWindowNew` 当前页内开；错误页去掉误导外跳的主按钮，仅在顶栏 `⋮` 更多菜单末位保留手动「用系统浏览器打开」与「复制链接」兜底。
- [x] **2D 接入主栈、搜索栈与各业务入口**：
  - `views/pages/RootTabPage.ets` 与 `views/components/SearchFlow.ets` 各自挂载 `AppRouteName.WEB` 目的地并绑定独立返回键处理器。
  - 对齐 `CreditHistoryPage`（前往交易页发红包）、`RedEnvelopePage`、`UserProfilePage`、`DraftsPage`、`LevelProgressPage` 的应用内打开文案与回调，同步更新 `docs/credit-red-envelopes.md`。
  - 清理无入口的多站遗留页面（如 `NexusSitePage`、`ForumsPage`、`SitesPage`）及冗余静态引用，同时完整保留最新的独立 `CategoriesPage` 版块一级页与 UI 美化成果。
- [ ] **2E 模拟器 + 真机双端验收**：
  - 冷启动验证未预热 `ArkWeb`；从首页、帖子正文、搜索结果、红包中心点击各类站内/外站链接，确认全程留在邻度应用内、DoH 生效、返回栈位置精准恢复，单独提交阶段 2 成果。

---

## 阶段 3：网络服务接口解耦与原生传输底座就绪

- [x] **3A 业务服务彻底去 `ArkWeb` 类型依赖**：
  - 盘点 `services/` 下所有引用 `ArkWebNetworkBridge` 的模块，拆分为纯接口契约：`JsonNetworkClient`（GET/POST/PUT/DELETE JSON + CSRF/鉴权头治理）、`MediaTransferClient`（头像/正文图限流拉取、附件上传与下载）、`RealtimeStreamClient`（MessageBus 长轮询）。
  - 确保未绑定客户端时快速失败、切换账号代次（epoch）立即作废旧响应、写操作绝不自动重发。
- [x] **3B 实现 `NativeRcpClient` 与安全凭据仓**：
  - 基于 `rcp.Session` + 阶段 1B 的 `DohResolver` 实现支持同源 Cookie 仓 / API Key 双模式的原生客户端，敏感令牌与会话统一存入 `Asset Store Kit`（分块加密、首次解锁可读、禁止云同步）。
  - 封装统一 403 Cloudflare Challenge 检测器：当实站在原生请求上返回挑战响应时，不伪造、不绕过，按需通知 UI 层引导用户完成可见验证并刷新会话。

---

## 阶段 4：分域迁移账号、实时消息、Credit 积分与 Connect 等级

- [x] **4A 登录、验证与会话恢复迁移**：
  - 当前实现使用按需可见登录页，将账号凭据交由原生会话与安全存储治理，完成后销毁可见 Web；登录取消、过期失效（401/403）、主动登出清理（含推送中继退订）与账号代次隔离已有离线覆盖，实站真机核验待完成。
- [x] **4B 核心论坛读写与实时通道迁移**：
  - 依次切换：① 个人资料与主题详情 → ② 书签、表情回应、Boost、投票、「俺也一样」 → ③ 草稿自动保存/冲突恢复、发帖、回复、编辑、图片/附件上传 → ④ 消息中心（提醒、私信、Discourse Chat）与 `MessageBus` 原生长轮询。
  - 待真机用测试账号核对弱网中断、乱序回包与防重提交，不向公开版块制造垃圾测试帖。
- [x] **4C Credit 积分红包与 Connect 等级去隐藏 Web 化**：
  - 移除 `LdcCreditWebHost`：Credit 独立登录走按需可见授权页并存入安全存储；余额、七日统计、红包流水、红包详情与手动拆红包全部走 `NativeRcpClient` 固定契约请求，完整保留 `RedEnvelopeAttemptStore` 防重锁与重启只读对账。
  - 移除 `LevelProgressPage` 内部隐藏 `Web`：改用 `NativeRcpClient` 获取 `connect.linux.do` 页面 HTML，在 `TaskPool` 内运行纯原生解析提取信任等级进度数据，解析异常时提供一键在 `WebViewPage` 查看原网页兜底。

---

## 阶段 5：拆除后台 Web 兼容层与终版交付验收

- [x] **5A 清退隐藏宿主与旧桥接代码**：
  - 已删除 `ArkWebHost.ets`、`LdcCreditWebHost.ets`、`ArkWebFetchScriptFactory.ets`、`CsrfScriptTemplate.ets`、`MessageBusScriptTemplate.ets` 等后台桥接脚本与隐藏组件；此项仅代表代码拆除完成，不代表全功能实站真机验收通过。
  - 扫描全仓与构建产物：确认 `@kit.ArkWeb` / `@ohos.web.webview` / `Web(` **仅存在于** `WebViewPage`、`DohManager` 及按需可见的登录/验证页白名单内，业务层与后台常驻组件 **0 Web 依赖**。
- [ ] **5B 全量门禁与双端实测归档**：
  - 执行 `hvigorw assembleApp -m project -p product=default -p buildMode=debug --type-check --no-daemon --no-incremental` 与 `release` 双模式构建零错误通过。
  - 指定最新 Release 产物运行全量 Node 测试套件（`node --test tools/tests/*.test.mjs`）100% 通过，`git diff --check` 零格式告警。
  - 在 API 26 模拟器与 USB 真机分别完成冷启动内存/耗时对比、DoH 三态（关/自动/严格）、应用内网页跳转与登录读写全矩阵复验，输出验收报告交由用户确认合入。


---

## 本轮门禁与交付记录（2027-01-01）

主仓库位于 WSL `/home/kavin/projects/hongmeng/ArkDO`；按用户授权，将同一源码同步至固定 Windows 工作区 `C:\Users\kavin\Documents\Codex\ArkDO-native-client`，使用本机 DevEco API 26 SDK 编包。未使用不存在的 E 盘路径。

| 检查 | 结果 |
| --- | --- |
| `node tools/verify-native-boundaries.mjs` | WSL 与 Windows 均 PASS：345 模块、338 可达、5 个入口 |
| `node tools/verify-platform-tests.mjs` | WSL 与 Windows 均 PASS：235 模块、73 套件、73 注册 |
| `node --test tools/tests/*.test.mjs`（WSL） | 4730 测试、4730 通过、0 失败、0 跳过 |
| `node --test tools/tests/*.test.mjs`（Windows） | 4730 测试、4730 通过、0 失败、0 跳过 |
| `git diff --check`（WSL 主仓库） | 通过 |
| Debug API 26 `--type-check` | 20.334s，43 任务，零错误；14 条既有 SDK/依赖警告 |
| Release API 26 `--type-check` | 38.519s，43 任务，零错误 |

构建命令：`hvigorw assembleApp -m project -p product=default -p buildMode=debug --type-check --no-daemon --no-incremental`，Release 将 `buildMode` 改为 `release`。两次均重新完整构建；标准 `entry/build/default/outputs/default/` 当前为最新 Release，Debug 单独保存在 `delivery/debug/`。

| 已签名 HAP（相对 Windows 工作区） | 生成时间（UTC+08:00） | 字节 |
| --- | --- | ---: |
| `delivery/debug/entry-default-signed.hap` | 2027-01-01 11:18:26 | 15771512 |
| `delivery/release/entry-default-signed.hap` | 2027-01-01 11:19:06 | 7306711 |

两种 buildMode 都使用现有调试签名配置，仅授权 1 台设备；这里的 Release 指构建模式，不代表商店发布签名或任意真机可安装。源码与测试中未包含本地签名材料。Windows 构建副本补齐本地 Git 元数据后，签名文件忽略规则检查通过。

本轮此前已在 API 26 模拟器安装并启动 Debug，原生首页展示四个标签及「安全验证 / 网页查看」入口；主动点击应用的安全验证按钮后打开可见验证页，含一个可见 Web 与「确认已完成验证」。末轮最终包重新安装时，`hdc list targets` 已无连接设备，重连失败；不将此前截图作为最终包重新安装证据。未操作 CAPTCHA，未宣称真人过盾或真机完整闭环通过。TLS 指纹差异仍待真实证据确认。

访客路径：公开请求识别挑战 → Home 用户点击安全验证 → 可见页面由用户完成验证并确认 → 读取 clearance 与实际 UA，按站点/网络代次写入内存 → 匿名 `/latest.json` 探针须返回有效列表 → 关闭验证页并自动刷新原生首页。失败时区分未完成验证、未读到 clearance、原生复核仍受阻三类提示，不输出 Cookie 明文。

## 最终真机验收清单（待设备与人工操作）

- [ ] **访客挑战恢复闭环**：未登录冷启动并由原生通道请求 `/latest` 列表，确认原生请求遇到 CF 挑战后展示可见验证页；由用户亲自完成 CAPTCHA，再点击显式确认。仅将 `cf_clearance` 与该可见 Web 实际 UA 放入最长 30 分钟的内存上下文；随后用匿名原生 JSON 探针确认通过，再刷新原生列表。不得以页面加载完成代替用户确认或探针成功。
- [ ] **三种诊断失败分清**：① 页面仍停留在验证页，提示尚未完成人机验证；② 页面已放行但未读取到 `cf_clearance`，在真机核查 HttpOnly Cookie 可读性；③ 已读取 clearance 与实际 UA，原生探针仍返回 403/挑战，记录 HTTP status 与 `cf-mitigated`，TLS 指纹差异仅作为待证实原因。诊断输出不得泄露 Cookie、令牌或完整 UA。
- [ ] **网络与生命周期**：DoH 关闭导致请求失败时保留错误，由用户点击首页「网络设置」进入 DoH 设置并预选论坛线路 A，仍需用户手动开启；普通连接设置入口保持原路由；严格模式不回退系统 DNS。退出登录、切站、网络上下文变化与内存过期均清除临时 clearance/UA，旧请求不得恢复旧会话或自动重放写操作。
- [ ] **登录态功能**：用测试账号检查登录/取消/恢复、资料、书签/表情/投票、草稿、发帖/回复/编辑/上传、提醒/私信/Chat、MessageBus、推送退订、Credit 余额/流水/红包与 Connect 等级；红包与其他写操作确认防重，重启后只读对账。
- [ ] **媒体与可见网页**：检查头像/正文图、图片保存与分享、音视频播放/拖动/退出、附件上传/下载；检查主栈/搜索栈内网页、外链、重定向、网页历史返回及键盘。仅允许按需可见登录、验证或用户主动打开的网页，无隐藏 Web 后台请求，不降低 TLS 验证。
- [ ] **发布记录**：记录实际设备/API/网络、Debug/Release 产物与签名适用范围、每项通过或失败及必要的脱敏证据。当前 Debug 签名配置仅绑定 1 台已授权设备，不能视为任意设备可安装；本清单全部完成前不标记「真机验收通过」。
