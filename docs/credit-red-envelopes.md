# Credit 红包接入

协议依据是 [linux-do/credit](https://github.com/linux-do/credit) 的提交
`a57867678d030718748f8b89f67a5d0a9c3d5f0d`（2026-10-22）。实现仅支持查看和用户手动领取。

分享地址为 `https://credit.linux.do/redenvelope/<id>`。ID 是 uint64 字符串，金额为十进制字符串，
客户端不把它们转成 JS number。普通正文中的链接保留上下文；独立链接和 onebox 提升为红包卡片。

| 操作 | 接口 | 请求／响应 |
| --- | --- | --- |
| 查看详情 | `GET /api/v1/redenvelope/{id}` | `data: {red_envelope, claims, user_claimed?}` |
| 领取 | `POST /api/v1/redenvelope/claim` | `{"id":"…"}` → `data: {amount, red_envelope}` |

响应外层是 `{error_msg, data}`，非空 `error_msg` 不当成成功。字段定义见官方
`frontend/lib/services/redenvelope/types.ts`，端点逻辑见 `internal/apps/redenvelope/routers.go`。

Credit 使用自己的 `linux_do_credit_session_id` Cookie。`LdcCreditWebHost` 加载 Credit 同源页面，
独立桥只在 `window.location.origin === 'https://credit.linux.do'` 时发送红包请求，携带同源 Cookie、
`X-Requested-With: XMLHttpRequest` 和 JSON body；不使用论坛 `/session/csrf.json` 或论坛登录头。
请求禁止自动跟随重定向，Credit 的访问验证由本页处理，不触发论坛的验证页。

进入详情、刷新、登录完成都只读。点击领取后，在途按钮锁定；成功金额以服务端响应为准。
断网、超时、5xx 或无法解析成功响应时可能已完成领取，只读复查 `user_claimed`。仍未确认时
保留“查询领取结果”，不自动补发 POST。`expires_at` 与服务端状态共同决定是否可领取。

验证入口是 `entry/src/test/RedEnvelope.test.ets` 与 `ArkWebNetworkBridge.test.ets`，注册在
`List.test.ets`。本地测试使用假网络响应；编译成功不等于 ArkWeb OAuth、触摸与实际领取已真机验证。

2026-11-05 离线验证：18 套相关测试共 193/193 通过（包含草稿清理、论坛 CSRF、登录、正文解析与路由
回归）；生成的 Credit 请求脚本用假 fetch 实际执行，12/12 场景通过。`assembleHap` 成功，签名包
`entry/build/default/outputs/default/entry-default-signed.hap` 内的版本为 `1.0.17 / 1000017`。
设备列表为空，未进行真实领取、发帖、回帖或其他线上写测试。
