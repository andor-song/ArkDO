# Credit 与红包中心

## 当前范围（2026-12-23）

协议依据是 [linux-do/credit](https://github.com/linux-do/credit) 的提交
`7cae0143000a12cea0a62a67abcf861e46732133`。本批实现：

- Credit 账户余额、最近七日统计、独立登录与访问验证。
- 官方红包分享链接识别、原生详情、显式手动领取、到账金额和领取记录。
- Credit 页进入“红包中心”，原生“已发红包 / 已领红包 / 红包流水”分页、刷新和重试。
- “前往官网发红包”外开 `https://credit.linux.do/trade`，提示“活动 → 积分红包 → 发红包”。
  浏览器或关联应用的登录独立，不向外导入 App Cookie，不收集支付密码，不调用创建红包或 `pay_key` 接口。

分享地址为 `https://credit.linux.do/redenvelope/<id>`。ID 是 uint64 字符串，金额为十进制字符串，
客户端不把它们转成 JS number。普通正文中的链接保留上下文；独立链接和 onebox 提升为红包卡片。

## 固定接口与数据语义

| 操作 | 接口 | 请求／响应 |
| --- | --- | --- |
| 查看详情 | `GET /api/v1/redenvelope/{id}` | `data: {red_envelope, claims, user_claimed?}` |
| 手动领取 | `POST /api/v1/redenvelope/claim` | `{"id":"…"}` → `data: {amount, red_envelope}` |
| 已发 / 已领列表 | `POST /api/v1/redenvelope/list` | `{"page":1,"page_size":20,"type":"sent"}`，或 `type:"received"` |
| 红包流水 | `POST /api/v1/order/transactions` | `{"page":1,"page_size":20,"types":["red_envelope_send","red_envelope_receive","red_envelope_refund"]}` |

列表接口虽然使用 POST，但只读取记录，不创建或领取红包。页码从 1 开始，每页固定 20 条。
桥只提供这些固定请求，不接受任意 URL 或任意 POST body。响应外层是 `{error_msg, data}`，
非空 `error_msg`、错误结构或不符合契约的数据不能当成功或空列表。

- 已领列表的 `total_amount` 是红包总额，不是本人到账额；`created_at` 是红包创建时间，不是领取时间。
- 只有红包列表的红包 ID 可以打开详情；流水订单 ID 不能当红包 ID。
- 发放支出包含手续费，过期退款不含手续费。未发生交易的 Go 零值时间不能展示成已成交。
- tab、账号、刷新代次和销毁状态隔离迟到响应；分页按业务 ID 去重，失败保留可重试状态。

主要实现：`CreditHistoryParser/Service/Controller.ets`、`CreditHistoryPage.ets`、
`RedEnvelopeParser/Service/Controller.ets`，以及 `ArkWebFetchScriptFactory` / `ArkWebNetworkBridge` 的专用方法。

## 会话、领取与生命周期

Credit 使用自己的 `linux_do_credit_session_id` Cookie。`LdcCreditWebHost` 加载 Credit 同源页面，
独立桥只在 `window.location.origin === 'https://credit.linux.do'` 时发送红包请求，携带同源 Cookie、
`X-Requested-With: XMLHttpRequest` 和 JSON body；不使用论坛 `/session/csrf.json` 或论坛登录头。
请求禁止自动跟随重定向，Credit 的访问验证由本页处理，不触发论坛的验证页。

Cookie 存在只是连接提示，登录必须经 `user-info` 成功确认。余额失效保留已验证身份、标为待刷新；
七日统计有自己的错误、旧数据提示和重试入口，不把网络或访问验证失败当作零记录或退出。
明确的非挑战 401 才撤销身份，迟到的旧身份响应不能覆盖新账号。

领取前按“已验证 Credit 用户名 + 红包 ID”持久化意图并等待 flush；存储失败不提交。
进入详情、刷新、登录完成和恢复可见都只读，不自动领取。点击领取后在途按钮锁定，成功金额以服务端为准。
断网、超时、5xx 或无法解析成功响应时可能已领取，只读复查 `user_claimed`；仍未确认时，
跨页面、进程重启保留“查询领取结果”，不自动补发 POST，也不提供清空未知结果后重领的入口。
明确未提交或服务端明确拒绝才可解除待确认锁。`expires_at` 与服务端状态共同决定是否可领取。

到账已确认与领取记录加载分开：记录失败不抹掉到账金额，显示“记录尚未更新”并提供仅查询重试。
离页后晚到的成功仍保存全局领取结果并使余额过期，但不写已失效页面。

`CreditReadLifecycle.ets` 同时检查页面挂载、NavDestination 可见、宿主可用及 App 前台状态；
搜索和图片浮层覆盖时暂停读取与登录轮询。恢复只做有界的账号验证和读取，不重发领取；
只有显式重新登录才重置登录探测预算。

红包的每秒状态时钟仅更新本地过期状态，不覆盖账号验证失败后的登录 / 验证 / 重试入口。
历史页未验证当前账号时禁用记录标签并保留恢复提示；验证成功后恢复切换。列表自身的网络失败
不撤销已验证身份，仍可切换标签读取其他记录，不把身份验证失败显示成“暂无记录”。

## 验证与尚未验收的边界

Node 入口为 `tools/tests/credit-*.test.mjs`、`linux-credit-retry-runtime.test.mjs`、
`linux-only-ui.test.mjs` 等，执行真实 parser、controller、session、preferences 锁与页面方法；
网络和系统边界使用假响应，生成的固定 Credit 脚本使用假 fetch 执行。
设备侧测试入口仍保留 `entry/src/test/RedEnvelope.test.ets` 与 `ArkWebNetworkBridge.test.ets`。

2026-12-23 当前离线结果与 Release 构建记录见 [发布准备](appgallery-release-readiness.md#构建与验证记录)。
本批未连接或安装设备，未真实领取、发放红包或发布社区内容。VM 不能证明 ArkUI 真机事件顺序、
实际 OAuth、Cookie 恢复和持久化 flush 的平台行为；这些仍须在获准的账号 / 环境完成验收。

### 1.0.24–1.0.25 真机复测（2026-12-28）

- PLU-AL10 覆盖安装后，1.0.24 的 Credit 登录页不再提前关闭。用户完成授权后可以进入余额页与红包中心。
- 1.0.25 保留 Credit 登录状态，红包流水能读取历史领取记录；已发和已领列表均返回「红包功能未启用」。
  客户端仅展示已核对的 Credit 业务提示，不再将该错误误报为论坛权限不足。上游红包详情、领取和列表共用功能开关。
- 1.0.25 Credit 专项 123/123、全量 Node 测试 1466/1466，Release 类型检查与开发签名构建通过。
  本次未提交真实领取，仍需等服务端开启红包并提供可领取的测试红包，才能核对新流水与到账金额。

### 1.0.26 积分乐园的第三方红包（2026-12-28）

- 积分乐园是论坛版块。这里的第三方红包不受 Credit 官方红包开关控制，也不走 Credit 原生领取接口。
- 实测一类帖子由空的站内 iframe 和紧随其后的独立链接图片组成。正文解析会把它们合成一张显示
  `hb.unsnow.org` 的「积分红包 · 打开红包」卡片，仅识别该域名下已核对格式的 HTTPS 分享页。
  不执行 iframe、不预加载领取站点、不拼接领取请求。用户点卡片后在应用内网页完成登录和手动领取。
- PLU-AL10 覆盖安装 1.0.26，实帖的「待实现：视频/嵌入内容」已消失；点卡片实际打开「领取红包」，
  随后出现 LINUX DO Connect 对第三方应用「LDC红包」的授权提示。用户亲自确认授权后，真机回到红包页，
  服务端提示「红包已被领取完」，「拆红包」按钮不可点。重新连接真机后，另外打开的红包已过期或活动已结束。
  已验证帖子卡片、网页打开、授权回跳和不可领取状态；未提交领取，尚未验证拆开成功及到账。
  其他第三方站点的格式与领取流程不在本次验收范围内。
- 全量 Node 测试 1469/1469，Release 类型检查与签名构建通过。测试使用虚构分享地址，不保存实帖领取链接。

### 历史记录（不是当前发行包证据）

2026-11-05 当时按 `a57867678d030718748f8b89f67a5d0a9c3d5f0d` 协议仅实现详情和手动领取。
18 套相关离线测试共 193/193 通过（包含草稿清理、论坛 CSRF、登录、正文解析与路由回归）；
Credit 请求脚本用假 fetch 执行，12/12 通过。`assembleHap` 成功，当时签名 HAP 版本为
`1.0.17 / 1000017`。当时设备列表为空，未做真实领取、发帖、回帖或其他线上写测试。

## 1.0.28 真机补验

官方红包中心提示“红包功能未启用”，余额读取与红包服务不是同一个验收项。积分乐园中，除已有分享样式外，还支持 hb.lafi.sh 的独立带链接红包图；仅将符合域名、路径和红包图片说明的链接交给应用内网页。实测“周末小红包🧧”已能从卡片打开，网页显示“已结束”。未自动领取，也未确认到账。见[真机复核](lindo-1028-acceptance.md)。
