# 2026-11-05 运行日志排查

本次基于 1.0.17 安装后的日志，采样窗口为 11:25:52.351—11:26:54.467。
手机在本轮修复时已离线，未执行任何发帖、回帖、点赞或红包领取操作。

## Vsync 时间戳日志

原文是 `PrintRequestTs: recv vsync timestamp ... timeInterval:357002ns`，换算为 **0.357002ms**。
它与 `recv vsync timeout` 是两个不同分支。

官方 OpenHarmony 固定修订
[`7bdf08e` 的 vsync_callback_listener.cpp](https://github.com/openharmony/graphic_graphic_2d/blob/7bdf08ee1aa81c7e8b1e3e024c2422aac688d85b/rosen/modules/composer/vsync/src/vsync_callback_listener.cpp#L156)
中，非 `rs` 接收器每累计 1200 次调用就打印 `recv vsync timestamp`，即使等级为 WARN；
只有接收时间差达到 450ms 且来源时间戳有效，才另外打印 `recv vsync timeout`。

该时间差不等于 App 的一帧渲染耗时。现有日志对应周期分支，没有理由为消除这条记录去关闭
硬件加速、改变帧率或过滤系统日志。设备具体系统修订尚未核对，不能据此排除其他独立卡顿。

## 两次网络事务超时

11:25:56.868 与 11:26:37.388 的 ArkWeb 内核日志均显示：
`NetworkTransactionTimeout ... connectionInfo:unknown receivedBodyBytes:0 url:ht**s://pin***`。

完整域名、请求起点与最终结果缺失，不能确定是探测、第三方资源还是业务请求，也不能把两次
日志相隔的 40.520 秒当成请求超时阈值。片段内 `/session/current.json` 返回 200，消息仍在交付；
这些只能证明当时部分路径正常，不能证明超时没有影响。因此不按 `pin***` 猜域名拦截，也不
全局禁用 IPv6 或更改用户的 DoH 选择。

排查源码时独立确认、并在离线运行测试中复现了以下问题，1.0.18 已修复：

- `stopMessageBus()` 原先只翻转标志/代次，不取消在途 fetch。现在立即取消请求和定时器。
- 配置、轮询在 await 后不复验代次。现在旧响应不能发布事件、触发挑战或替换新的订阅状态。
- 配置和长轮询没有独立超时。现在分别限为 15s、65s，包含正文读取，长轮询超时按 1—30s
  指数退避重试；配置传输失败也退避重取，避免永久缺少通知频道。这是订阅读取，未改变任何
  业务写请求的重试策略。
- 服务端重复的 `/__status` 被每次标记为“初始化”。现在继续推进所有游标，仅首次报告
  `cursor-ready`，减少多余跨桥调用。它不等于修复了 Vsync 日志。
- 动态频道从状态包取得的游标同步保留，停启后不再回到 `-1`。

## 下次真机核验

应用新增 `[ArkDO][WebResource]` 记录：`source`（组件）、`navigation`（导航代次）、`host`，
错误时附 `mainFrame` 和 `code`。每次导航最多 16 个资源域名、32 个不同错误，分别去重限量。
日志不输出用户信息段、路径、查询参数、fragment、Cookie 或请求头；不会拦截资源或改变
错误页、登录与 Cloudflare 验证判定。MessageBus 自身失败额外带 host、generation 和 seq。

1. 连接手机后覆盖安装 1.0.18，保持普通浏览，不执行线上写操作。
2. 捕获 `[ArkDO][WebResource]`、`[ArkDO][MessageBus]` 及相邻内核超时日志，先确定目标组件和域名。
3. 前后台切换后确认旧轮询已取消，取消不显示错误或挑战，返回前台只有新循环工作。
4. 核对是否仍出现原来的网络超时，并据完整关联证据决定后续处理。

`onResourceLoad/onErrorReceive` 不保证覆盖所有内核请求或已经恢复的事务重试。
如果同一超时仍无对应应用日志，需要继续获取 ArkWeb 层关联证据，不能仅凭缺少日志宣称修复。

## 离线回归入口

```bash
node --test tools/tests/*.test.mjs
```

该测试在独立 VM 中执行真实生成的注入脚本，以本地 fetch 边界和可控计时器验证取消、
过期回包、响应体卡住、超时退避、挑战重启清理与游标更新，全程不访问真实站点。
`entry/src/test/WebResourceDiagnostics.test.ets` 覆盖域名脱敏、去重和限量。
错误回调的故障注入测试还验证了诊断 getter 抛异常后，原有错误页、登录重试和验证恢复仍执行。

本轮验证结果：15 个脚本/回调运行测试通过；11 个相关 ArkTS 逻辑套件共 114 项通过；
`assembleHap` 签名构建成功，包内版本为 1.0.18 / 1000018。构建保留上一版已有的 49 条
ArkTS 警告及第三方 source-map 元数据警告，本次修改文件未新增这些警告。

验证限制：Node 运行器不能解析 ArkUI `struct`。全量 `List.test.ets` 入口在 `FaIcon` 依赖处
无法加载，独立 `HomeIncomingTopicsPrompt.test.ets` 也因同类依赖无法执行；这两项不计入通过数。
本轮没有安装包到手机，也没有进行界面与原始超时的真机复验。
