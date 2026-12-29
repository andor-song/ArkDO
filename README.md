<div align="center">

<img src="entry/src/main/resources/base/media/app_logo.png" width="96" alt="邻度" />

# 邻度（原 ArkDO）

**[LINUX DO](https://linux.do) 社区的第三方 HarmonyOS 原生客户端**

界面以 ArkTS / ArkUI 构建。公开阅读可独立启动；主客户端的登录、会话网络和部分内容渲染仍依赖 ArkWeb。

[![Platform](https://img.shields.io/badge/platform-HarmonyOS%207%2B-black)](https://developer.huawei.com/consumer/cn/)
[![Language](https://img.shields.io/badge/language-ArkTS-blue)](https://developer.huawei.com/consumer/cn/arkts/)
[![Community](https://img.shields.io/badge/LINUX%20DO-社区-ffb003)](https://linux.do)

</div>

---

## 关于 LINUX DO

> **[LINUX DO](https://linux.do) —— 新的理想型社区。**
> Where possible begins. 一个真诚、友善、团结、专业的技术社区。

邻度是 LINUX DO 社区的**非官方**第三方客户端，原项目 ArkDO 由社区成员 [@JoeyYin](https://linux.do/u/joeyyin/) 开发，与官方无隶属关系。

从 1.0.21 起，桌面名称和应用图标已更新。包名仍为 `com.kavin.linux.do`，原有 `arkdo://` 链接继续可用。升级请使用同一签名的安装包覆盖安装，不要先卸载，以免丢失本机草稿。

社区主站：**https://linux.do**

## 界面

底部导航为 **话题 · 板块 · 消息 · 我的**。「消息」集中提供提醒、私信、聊天和佬友入口。以下截图为历史版本展示，尚未重新拍摄本轮导航与消息中心界面，不作为当前送审截图。

<div align="center">

| 话题 | 板块 | 话题详情 |
| :--: | :--: | :--: |
| <img src="docs/screenshots/home-light.jpg" width="220" /> | <img src="docs/screenshots/categories-light.jpg" width="220" /> | <img src="docs/screenshots/topic-light.jpg" width="220" /> |
| <img src="docs/screenshots/home-dark.jpg" width="220" /> | <img src="docs/screenshots/categories-dark.jpg" width="220" /> | <img src="docs/screenshots/topic-dark.jpg" width="220" /> |

| 个人主页 | 等级进度 | 设置 |
| :--: | :--: | :--: |
| <img src="docs/screenshots/profile-light.jpg" width="220" /> | <img src="docs/screenshots/level-light.jpg" width="220" /> | <img src="docs/screenshots/settings-light.jpg" width="220" /> |
| <img src="docs/screenshots/profile-dark.jpg" width="220" /> | <img src="docs/screenshots/level-dark.jpg" width="220" /> | <img src="docs/screenshots/settings-dark.jpg" width="220" /> |

</div>

## 这是什么

邻度让你在鸿蒙手机和平板上直接浏览 LINUX DO、回复话题和查看消息。

它把 Discourse 的 JSON 接口直接渲染成原生 ArkUI 界面：帖子列表、话题详情、富文本正文、表情回应、投票、书签、通知、个人主页，都是原生控件绘制的，滚动跟手，支持深色模式和平板双栏。

## 功能

**浏览**
- 最新 / 最新发布 / 热门 / 排行榜 / 未读 / 未读新帖 / 已读多入口，可与版块、标签任意叠加
- 两级版块树抽屉，按分类看帖
- 话题详情窗口式分页加载，楼层 scrubber 拖动跳楼，按楼号直达
- 引用卡与被引用楼层按需展开、跨帖跳转
- 采纳答案面板、话题摘要卡、按帖子 ID 直跳
- 站内搜索：话题 / 用户两类结果，配分类、标签、@用户、时间、范围、排序等高级筛选
- Linux.DO 专用发行链路：启动直接进入主站。设置 → 网络与存储只读显示 `linux.do`，不提供添加或切换论坛入口。升级时保留旧站点、草稿、收藏和独立会话数据，不再激活旧站点
- 普通帖子外链及 Credit / Connect 必需网页仍可使用；旧非 Linux.DO 推送会被忽略，不会切站或误开同编号话题
- `arkdo://` 深链：`arkdo://t/<主题 id>`、`arkdo://u/<用户名>`、`arkdo://browse?url=…`，也能直接打开站内网页链接
- 草稿箱：正文与新建主题写到一半自动存草稿，回来可续写、编辑、删除
- 抽奖帖回复提醒：命中抽奖标签的帖子里，回复框上方直接给出规则提示与贴合场景的占位文字（只提示不拦截，可在设置里关掉；高级推广帖、已关闭/归档帖与楼主本人都不打扰）

**互动**
- 回复评论（输入浮层贴合键盘上沿）
- 表情回应、Boost 助力、投票、"俺也一样"
- 书签增删（详情页内三处联动：楼层按钮 / 顶栏标题 / 摘要卡）；置顶与备注在书签页管理
- 话题内「正在回复」在线条（Discourse presence 频道），谁在写回复一眼可见
- 帖子级通知档位：关注 / 跟踪 / 正常 / 静默，详情页顶栏铃铛一键切换
- 长按帖子列表项：复制链接 / 分享 / 标为已读
- LDC 红包：识别官方 Credit 分享链接，原生查看详情、手动领取、查看到账金额与领取记录；领取结果不明时跨页面、重启保留“仅查询”，不自动重复领取
- 红包中心：原生已发 / 已领红包列表与红包流水，分页、刷新及失败重试；发红包通过明确提示跳转官网，不收集支付密码或导出 Cookie

**账号**
- ArkWeb 网页登录，会话持久化，未登录写操作自动引导登录
- 个人主页、用户动态（我的话题 / 回复 / 点赞）、徽章墙
- 静音 / 忽略用户（忽略可选时长，到期自动恢复；入口按服务端权限位显示）
- 等级进度（读取 connect.linux.do 的升级要求）
- 消息中心：提醒 / 私信 / 聊天 / 佬友四个栏目；提醒覆盖 30+ 种通知类型（含 Boost、Follow），可按类型筛选（回复 / 提及 / 私信 / 点赞）
- 私信读取 Discourse 私信话题收件箱，聊天独立读取 Discourse Chat 私聊 / 群聊列表，两者不互相回退或混充；私信支持原生新建与话题阅读，聊天进入原生聊天页
- 佬友显示当前账号关注的人，可打开原生用户主页；关注动态单独进入原生动态页。刷新和从详情返回保留当前栏目及提醒筛选
- 提醒未读数在头像挖孔胶囊上显数、底栏「消息」红点提示（不是私信、聊天的合计未读数，也不是铃铛角标）
- LINUX DO Credit：余额、最近七日统计与红包中心；独立登录须经账户接口确认，余额过期和统计失败分别提示、分别恢复，不冒充退出或空记录

**阅读体验**
- ArkTS 版 Discourse 阅读进度跟踪，蓝点淡出、"上次访问"红线
- cooked HTML 自研解析器 → 原生 ArkUI 渲染
- LaTeX 数学公式渲染（TaskPool 离线排版，ImageKit 解码 SVG，行内 `ImageSpan` 直贴）
- 图片预览（双击缩放、下拉关闭）、音视频播放、附件下载
- 站内 Emoji、FontAwesome 徽章图标、标签图标完整还原
- 实时新帖 / 新回复提示：列表顶部提示条，点按增量插入并高亮新行
- 网页工具栏：常驻刷新与更多入口，可复制链接、用浏览器打开或直接返回 App

**系统推送**（需自建中继，见 [`server/`](server/)）
- App 关闭时也能收到回复 / @ / 私信的系统通知，点击直达对应楼层
- 点推送即标记该条通知已读，未读数同步递减

**适配**
- 三态深色模式：跟随系统 / 强制浅色 / 强制深色
- 平板横屏与折叠屏展开态双栏，竖屏 / 折叠态单栏自适应
- DoH 自定义 DNS（内置优选服务器可切换与逐条测速，自定义服务器可增删；内置项不可删）
- 长按应用图标的快捷入口：发帖 / 搜索 / 消息 / 公开阅读
- 「设置 → 诊断日志」网络快照：DoH 与直连实测 + 登录态 + 最近关键日志，一键给排查材料

## 技术实现

### 公开阅读（开发中）

长按桌面图标选择「公开阅读」，可直接启动 `PublicReaderAbility`，无需启动主客户端或加载 ArkWeb。在主客户端内，也可从「设置 → 网络与连接 → 公开阅读」或首页连接错误提示进入同一阅读界面；这两种入口不会卸载主客户端已启动的网络桥。

- NetworkKit 只请求 LINUX DO 的公开话题、搜索、楼层及指定的图片目录。访客请求不使用登录会话，不同步阅读进度，不发帖、不领取红包。站点拒绝访问、要求验证或连接超时会显示错误，不会自动切换通道。
- 列表和正文分别沿用已有字号与行距。普通段落支持粗体、斜体、代码和部分站内话题跳转；复杂内容以文字展示，不下载附件。
- 头像及正文图片进入屏幕后才加载。仅支持主站及指定的 `ldstatic.com` 静态资源目录，每楼最多 8 张正文图、单张下载上限 4 MiB。点击可全屏查看缩略图，失败可手动重试。只在当前详情页内存中复用允许缓存的图片（最多 8 MiB、40 张、5 分钟），不写磁盘。
- 刷新始终向站点确认。若服务端允许，页面可在内存中保留最多 5 分钟的首屏数据用于条件请求；收到有效 `304` 时保留已翻页的内容。搜索词和结果不写入持久缓存。
- 关闭 DoH 时使用系统 DNS，自动模式沿用选中的 DoH 服务。由于 NetworkKit 的 `dnsOverHttps` 没有与 ArkWeb 严格模式等价的开关，严格模式下不发起访客请求。

> 核心文件：`entryability/PublicReaderAbility.ets`、`services/topic/PublicTopicReader.ets`、`views/pages/PublicReaderPage.ets`

### 主客户端的 ArkWeb 网络桥
主客户端保留承载登录会话的 WebView，依赖该会话的请求由浏览器侧发出，JSON 回传给 ArkTS 并由 ArkUI 渲染。独立公开阅读不经过此桥。

> 核心文件：`services/network/ArkWebNetworkBridge.ets`

### Cloudflare 挑战的静默恢复
遇到挑战时先在后台重载宿主页，让挑战脚本自己跑通，每 2 秒用 `/latest.json` 探测是否放行；~12 秒还不通才弹出可见页面让用户手动点一下。首页也留了"手动验证"逃生口。

**明确不做的事**：不拦截 Cloudflare 内部端点，不隐藏、不自动绕过人机验证——该让用户看见的验证必须让用户看见。

> 核心文件：`services/challenge/ChallengeRecoveryCoordinator.ets`、`views/pages/CfChallengePage.ets`

### DoH
应对 DNS 污染。通过 `webview.setHttpDns` 把 DoH 下发给 ArkWeb 引擎，内置优选服务器，也可自己加。设置页能测速对比。
内置项只可切换与测速（它们是可复用的公共解析服务，删掉只会让列表变空），自定义项可增删；删掉当前生效项会自动回退到内置默认并重新下发。

> 核心文件：`services/network/DohManager.ets`

### 头像与静态图
原生 `Image` 走系统网络栈会在 TLS 握手阶段被按 SNI 阻断，所以头像也统一经宿主 WebView 取字节再解码成 PixelMap，带并发限流和内存缓存。
缓存按**插入序淘汰（FIFO，不是 LRU）**：命中缓存时不重新插入。列表是单向滚动的，头像不会回头再看，把「最近用过」提到队首只会让真正要淘汰的旧图留在内存里。
另有字节预算做意外兜底（站点把头像配成大图时先按字节收口），淘汰只移除引用不主动 release——仍绑定在某个 `Image` 上的 PixelMap 被销毁会崩。

> 核心文件：`services/network/AvatarImageCache.ets`

### 编辑器预览
点击「预览」后，鸿蒙 TaskPool 在工作线程上按需加载随应用分发的 markdown-it，将正文编译成供 ArkUI 富文本组件解析的 HTML。此过程不创建 WebView，也不执行帖子里的脚本。切回编辑、修改正文、关闭编辑器或更换账号后，旧预览不会覆盖当前内容。编译失败时保留正文，可直接重试。附件地址解析、上传和发表仍使用原会话。

> 核心文件：`services/content/MarkdownRenderService.ets`、`services/content/markdown/Compiler.js`、`views/pages/ComposerPage.ets`

### 数学公式
首次遇到 `discourse-math` 时，TaskPool 按需加载本地 MathJax，在独立的 TeX 上下文中排版。只保留自包含 SVG 的字形和几何属性，再由 ImageKit 直接解码为 PixelMap，供原生行内和块级控件使用。不创建 WebView，不加载外部扩展。无法解析、超过尺寸上限或超时的公式保留 LaTeX 原文。

编译器产物随代码提交，日常构建无需安装 npm 依赖。更新编译器时在 `tools/math-compiler/` 运行 `npm ci --ignore-scripts` 和 `npm run build`，然后从项目根目录运行 `node --test tools/tests/native-math.test.mjs`。

> 核心文件：`services/content/MathRenderService.ets`

### 系统推送
Discourse 的 Web Push 是标准协议（RFC 8291），订阅时的 `endpoint` / `p256dh` / `auth` 全由订阅方提供。把 `endpoint` 填成自建中继、密钥用中继生成的，LINUX DO 就会用**我们的**公钥加密并投递到**我们的**地址；中继解密后转成华为 Push Kit 通知下发。

```
LINUX DO ──Web Push（加密）──▶ 自建中继 ──解密──▶ 华为 Push Kit ──▶ 设备通知
```

中继代码与部署文档在 [`server/`](server/)。**推送不是开箱即用的**：需要自己部署中继、在 AGC 注册应用并申请 Push Kit 权益，然后在 `entry/src/main/resources/rawfile/relay-config.json` 里填中继地址（该文件已被 gitignore，模板见同目录 `relay-config.example.json`）。没有这份配置时推送功能自动降级为不可用，其余功能不受影响。

> 核心文件：`services/push/`、`server/relay.py`

### 沉浸光感

邻度使用系统 / HDS 的沉浸光感能力增强导航、固定操作、输入浮层和登录面板。
内容阅读区域保持克制，不使用图片叠层模拟光感。

## 项目结构

```
entry/src/main/ets/
├── common/          常量、主题管理、断点适配
├── models/          数据模型
├── navigation/      路由定义（单 @Entry + Navigation 路由栈）
├── services/        28 个服务子域
│   ├── network/     ArkWeb 网桥、DoH、头像缓存
│   ├── challenge/   Cloudflare 挑战检测与恢复
│   ├── content/     cooked HTML 解析、公式、下载、链接路由
│   ├── topic/       话题分页、回应、投票
│   ├── session/     登录态与写操作拦截
│   ├── push/        系统推送：Push Kit token、中继订阅、通知深链
│   ├── quickaction/ 长按图标的快捷入口（发帖 / 搜索 / 消息）
│   └── ...          auth / bookmark / connect / draft / logging / notification / reading / site / user / web
└── views/
    ├── pages/       33 个页面
    └── components/  49 个组件

server/              推送中继（Python，部署在自己的服务器上）
├── relay.py         Web Push 解密 → 华为 Push Kit 转发
└── README.md        部署文档
```

约 7.1 万行 ArkTS，唯一的第三方运行时依赖是 `@rv/image-preview`。

## 构建

**环境要求**
- DevEco Studio（HarmonyOS SDK 26.0.0 / API 26+）
- 设备：HarmonyOS 7（26.0.0）及以上，手机 / 平板

工程按 `targetSdkVersion` / `compatibleSdkVersion` = `26.0.0` 构建（见 `build-profile.json5`）。可编译不代表可上架；送审前仍需确认所用 SDK / DevEco Studio 为华为正式发布版本及应用市场支持范围。

本次准备核验发现本机工具链和产物的 SDK 通道为 **Beta1**，现有本机签名 profile 为 **debug**。因此即使 Release 构建成功，也不能将当前 signed 包当成已就绪的上架包，详见[发布阻塞项](docs/appgallery-release-readiness.md#4-签名工具链与凭据处理)。

**步骤**
1. 克隆仓库后用 DevEco Studio 打开
2. 如需本地签名，将根目录 `signing-config.example.json` 复制为 `signing-config.local.json`，填写你自己的证书、profile、keystore 路径和密码；不要将真实材料填入示例或 `build-profile.json5`
3. 按需连接设备运行；应用市场发布另需核对发布证书、AGC 应用和包名

```bash
cp signing-config.example.json signing-config.local.json
chmod 600 signing-config.local.json
```

本地文件已加入 `.gitignore`。根 Hvigor 插件只合并签名定义和产品签名映射，不允许它覆盖 SDK 等公共构建选项。材料的相对路径以项目根目录为基准，也支持绝对路径。**没有本地文件时不注入签名，仍可构建 unsigned 产物**；文件存在但无效时构建失败，加载器不输出凭据或私有路径。DevEco 的签名配置界面可能改写公共配置，使用后请检查 Git 差异，勿把密码、私钥或个人路径提交入库。

命令行构建（`hvigorw` 指向本机已安装的 HarmonyOS 命令行工具）：

```bash
hvigorw assembleHap --mode module -p product=default

# 应用级 Release 包，附带构建脚本类型检查
hvigorw assembleApp -m project -p product=default -p buildMode=release \
  --type-check --no-daemon --no-incremental
```

应用级产物在 `build/outputs/default/ArkDO-default-unsigned.app`，配置有效签名时另有 `ArkDO-default-signed.app`。不要把调试签名产物当成上架包。华为文档说明 SDK 26.0.0 起支持上传时重新签名，可按工具链支持情况选择 AGC 云管理证书或自有证书；这不代替包名、应用归属和最终发布签名核对。详见[上架准备清单](docs/appgallery-release-readiness.md)。

## 常见问题

**打开一直转圈 / 提示网络异常？**
多半是 DNS 被污染。进「设置 → DoH 设置」开启 DoH 并切换服务器，页面里可以测速。

**卡在人机验证？**
正常情况下 App 会在后台静默过盾。若首页空白超过几秒，会浮现「手动验证」按钮，点进去完成验证即可。也可在「设置 → 刷新 Cloudflare 通行证」主动刷新。

**能发新帖吗？**
能：发新主题、回复、上传图片/附件/音视频都在原生编辑器里完成。「消息 → 私信」按私信话题阅读与回复；「消息 → 聊天」是独立的 Discourse Chat 原生聊天页，不将私信话题当成聊天频道。

## 更新日志

各版本变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 参与贡献

欢迎 Issue 和 PR。已知问题见 `docs/known-issues.md`。

提 Bug 时麻烦附上设备型号、HarmonyOS 版本和复现步骤。

## 免责声明

邻度是个人开发的第三方客户端，与 LINUX DO 官方无关，不代表社区立场。所有内容版权归 LINUX DO 社区及原作者所有。本项目仅供学习交流，请遵守 [LINUX DO](https://linux.do) 社区规则。

## 开源协议

MIT License

---

<div align="center">

Made with ❤️ for **[LINUX DO](https://linux.do)**

</div>
