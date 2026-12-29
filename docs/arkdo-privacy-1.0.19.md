# ArkDO 1.0.19（1000019）· 隐私与诊断内测

**2026-12-25：设置和诊断通过手机模拟器验证。新装游客访问仍需站点人工验证，在线阅读未验收。尚未部署真机或提交市场。**

[截图总览](artifacts/privacy-1019/overview.jpg) · [16 张原图](artifacts/privacy-1019/) · [发布检查表](appgallery-release-readiness.md)

## 已在模拟器验证

设备为 HarmonyOS 7 API 26 手机模拟器，720 × 1560 px（360 × 780 vp）。通过 UI 树、控件状态、边界、页面文本和截图明暗值核验，未逐像素人工审图。

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| 1.0.18 覆盖升级 | 游客首页可见话题列表，设置中保留标题 21、正文 19，版本更新到 1.0.19。 | [设置](artifacts/privacy-1019/01-privacy-group.jpeg) |
| 权限与数据说明 | 「我的 → 设置 → 隐私与权限」可查看网络访问、域名解析、社区登录、握姿、通知与本机诊断六项内容，底部可滚动到最后一段。 | [开头](artifacts/privacy-1019/02-privacy-sheet.jpeg) · [末段](artifacts/privacy-1019/03-privacy-sheet-end.jpeg) |
| 诊断摘要 | 升级后开关关闭、导出栏为空。开启并操作网络设置，记录 390 B。点导出出现用途说明；取消后留在原页，没有分享。 | [升级](artifacts/privacy-1019/04-logs-default.jpeg) · [开启](artifacts/privacy-1019/05-logs-on.jpeg) · [确认框](artifacts/privacy-1019/08-export.jpeg) |
| 关闭与清理 | 强制停止后重启，开关关闭、原有 390 B 仍保留。确认清空后显示「空」。 | [重启](artifacts/privacy-1019/09-cold-off.jpeg) · [确认清理](artifacts/privacy-1019/10-clear.jpeg) · [结果](artifacts/privacy-1019/11-cleared.jpeg) |
| 升级的 DNS 配置 | 保留原开关和所选解析服务，原「系统默认」第三方预设显示为「论坛备用」。关闭后上级页显示「已关闭」，手动网络快照显示跳过 DoH。 | [原有选择](artifacts/privacy-1019/06-doh-upgrade.jpeg) · [关闭](artifacts/privacy-1019/07-doh-off.jpeg) |
| 模拟器清装 | 卸载测试应用后重装同一 HAP，确认 DoH 关闭、使用系统 DNS，诊断记录关闭、日志为空。 | [网络](artifacts/privacy-1019/12-new-dns.jpeg) · [诊断](artifacts/privacy-1019/13-new-diagnostics.jpeg) |
| 深色模式 | 设置、权限说明和诊断页均可打开，之后恢复浅色。 | [设置](artifacts/privacy-1019/14-dark-settings.jpeg) · [说明](artifacts/privacy-1019/15-dark-privacy.jpeg) · [诊断](artifacts/privacy-1019/16-dark-logs.jpeg) |

## 构建与验证范围

- DevEco Studio 26.0.1.450，正式 SDK 26.0.1.130，`assembleApp -p buildMode=release --type-check` 在独立 Windows 目录执行成功，44 个构建任务完成。沿用本地开发签名，仅在临时目录适配 WSL 的构建路径。华为签名工具确认 `.app` 和独立 HAP 均为 `com.kavin.linux.do`、`type=debug`，包内 `debug=false`、SDK 为 Release。发布预检按预期拦下开发签名。保留 11 处音视频与输入框设备能力警告及第三方资源、混淆提示。
- HAP SHA-256：`78c656f66ba8590c6d6fe478f63a83b82cdff25a2100b54c9c479a2590a3c059`。APP SHA-256：`1b474be53cf30dca66316175631aa2e959ac37e5864bc06738470806c481c10e`。
- 1,420 项 Node 离线 / VM 测试通过，0 失败、0 跳过。测试用虚构账号、正文、错误、授权标记与旧版日志验证控制台、缓冲、磁盘导出不包含原文，业务侧仍能接收校验错误。另验证取消不生成分享文件、禁用 DoH 不向所选服务发探测请求。模拟器未传出文件，未操作真实账号。
- 新日志使用独立文件名，旧文件不会纳入导出或快照；旧文件在用户选择「清空日志」时一并清理。关闭记录不会删除已保存摘要。升级不会自动改动原有 DNS 选择和开关。未启用 DoH 时，主动点击测速仍会访问明确选择的服务器。

## 剩余发布条件

1. 全新安装后游客首页显示「访问验证未完成」。需要人工完成站点验证再复测首页、详情和首末楼；当前不能据此断定是 DNS 故障或客户端问题。真机保留 1.0.18，旧任务断点 1,456 / 4,000；本轮没有操作真机界面。
2. 「权限与数据说明」只说明实际功能，不代替发布者隐私政策、用户协议和撤回机制。确认发布主体、备案、服务与授权、隐私托管方案后复核首启及撤回；另查备份、中继安全存储、登录态和日志导出。
3. 平板与横屏、正式签名、AGC 校验和最终商店资料仍待完成。原 1.0.18 商店文案和预览图需按最终版本再核对。
