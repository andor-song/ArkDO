# ArkDO 1.0.18 · 华为应用市场发布复核

2026-12-25。按拟以个人主体在中国大陆发布 HarmonyOS 手机 / 平板应用评估。**可以继续内部测试，暂不提交公开审核。** 建议先确定个人主体能否按实际功能和分类发行、备案路径和隐私方案，同时做日志与数据保护整改。继续增加功能会扩大首版审核和回归范围。

## 包的实测结果

三个产物版本均为 `com.kavin.linux.do` / `1.0.18` / `1000018`，`debug=false`。区分构建模式、SDK 通道和签名类型，不能只看文件名或版本号。

| 产物 | SDK / 通道 | 签名与用途 | SHA-256 |
| --- | --- | --- | --- |
| 真机内测 `ArkDO-1.0.18-polish.hap` | 26.0.0.23 / Beta1 | 华为工具验签通过，profile 为 debug；只用于内测 | `cf5e8679f95bc2a6808f4f24e5e26aa7687140907887581d6eab3a0dfa5245e6` |
| 工作区 `ArkDO-default-signed.app` | 26.0.0.23 / Beta1 | 华为工具验签通过，profile 为 debug；不要提交 | `4dc4870354fa1cef8a57f2b26eaa27508e15a32f2cdc46c4a7745031211d963e` |
| 独立构建 `ArkDO-default-unsigned.app` | 26.0.1.130 / Release | 未签名，仅作工程验证；未安装、未上传 | `987315beb1111e245fa79b02c591a167091d97d9c3811d6b0a1f9954dcb9cf8e` |

新版 DevEco Studio 26.0.1.450 自带正式 SDK，在隔离目录、未加载本地签名材料的条件下执行 `assembleApp -m project -p product=default -p buildMode=release --type-check --no-daemon --no-incremental`，44 个任务执行成功。外层 `pack.info` 和内层 `entry-default.hap/module.json` 都是 Release。支持 `phone`、`tablet`，最低和目标都是 API 26（HarmonyOS 7）。暂不承诺支持更早系统。新包只带 `relay-config.example.json`，不能据此声称公共推送服务可用。

构建留下 11 处设备能力警告：`VideoTranscoder` 5、`AudioPlayer` 4、`ComposerPage` 和 `CommentInputBar` 各 1。另有两处资源同名、`@rv/image-preview` 字节码 HAR 未混淆提示。需验证不支持音视频和输入控制能力时的行为；混淆是本项目的构建决策，不能用开关代替数据保护，也不能把这些警告直接等同于审核拒绝。

## 送审前先处理

| 优先项 | 证据和待办 | 完成标准 |
| --- | --- | --- |
| 主体、分类和备案 | `AppScope/app.json5` 的 `vendor` 仍为 JoeyYin，根 LICENSE 为原作者 MIT 授权；工程中存在 AGC 标识。两者都不能证明当前个人账号拥有应用、商标或服务授权。按真实的论坛 UGC、私信、聊天、Credit、红包和外链功能向华为确认个人主体、类目和资质。 | 确认 AGC 应用归属、应用名和包名、发布地区、运营主体、支持渠道、内容与品牌许可。落实适用的 APP 备案或平台确认的适用路径，已有其他平台备案时核对鸿蒙平台特征。适用时展示真实编号并链接[工信部](https://beian.miit.gov.cn/)。不要仅凭论坛在境外或调用第三方接口推断豁免。 |
| 隐私和首启 | `SettingsPage.ets` 的「关于」只有版本、反馈等及免责声明。未找到可直达的隐私政策、用户协议、撤回入口；`EntryAbility.ets` 启动即初始化日志、ArkWeb、DoH、推送相关逻辑。尚未实测首次同意前的外发范围。 | 先查 AGC 是否启用标准化隐私托管。已托管时使用系统签署状态和撤回能力，不重复弹自定义隐私框；未托管时按适用要求实现告知、选择与撤回。拒绝时可查政策，非必要处理不启动。冷启动、推送、深链、升级、撤回后重启都要验证。 |
| 默认网络和日志 | `DohManager.ets` 初装默认启用 `edge.47258.xyz`；名为「系统默认」的预设实际指向 `arkdo.ddd.oaifree.com`，与关闭 DoH 不同。`FileLogger.ets` 默认开启，按 1 MiB × 10 份轮转。`ArkWebNetworkBridge.ets` 会记录部分异常正文，详细模式可能写完整响应；登录与访问验证页也记录 URL 或错误。 | 确认服务运营方、用途、隐私说明和必要性；优先使用真正的系统解析或由用户明确选择。关闭默认详细诊断和非必要持久日志。统一裁剪 URL、查询串、响应、账号与会话信息；旧归档也要处理，导出前提示范围并允许取消。用虚构敏感标记验证系统日志、文件、导出都无泄露。 |
| 推送、备份和退出 | `PushRelayConfig` 和订阅恢复记录依赖 preferences，含原中继配置。`backup_config.json` 允许备份恢复，未见显式排除清单。配置本身不能证明所有数据都被备份。 | 中继密钥改用安全存储；按数据类型核实会话、日志、草稿、推送凭据的备份范围与恢复行为。测试换号、退出、退订失败、重启恢复，确保不串号。区分清本机数据、退出社区账号和申请删除上游账号。 |
| 社区内容和版权 | `TopicPostItem`、`TopicDetailPage` 有楼层举报；`UserProfilePage`、`UserRelationService` 支持依上游权限静音和限时忽略。前者影响通知，后者过滤部分可见内容，均非永久全面屏蔽。 | 核验各权限等级下举报、骚扰处理、申诉和联系渠道。确认是否需要补足本地屏蔽。核实 Credit 领取、外跳和 Boost 的规则、受众与资质；无法确认的可选功能建议首发暂不开放，审核与实际发行保持一致。 |

这些是本项目的发布判断，是否需要特定资质、备案及具体隐私托管方式须结合发布地区、控制台和服务模式确认。未查验个人 AGC 账号或外部登记结果。

## 从内测走到市场包

1. 核对发布者控制的 AGC 应用及 Push Kit 权益，确认版本码高于相关已发布版本，核对签名归属和升级连续性。已有开发签名能覆盖内测包，不代表市场签名能覆盖该包。旧凭据的处置见[原清单](appgallery-release-readiness.md)。
2. 在独立测试环境验证清装、保留数据升级、登录和退出、断网恢复、人工验证与深链。补手机横屏、大字号、平板竖横屏和分屏，验证媒体播放、输入框和转码降级。当前[内测记录](arkdo-reading-polish-2026-12-25.md)覆盖 1,413 项离线回归、模拟器阅读与真机抽样；未覆盖最终市场签名包。浏览次数不等于帧率或审核通过率。
3. 验收消息分页、换号、草稿恢复和通知退订。发帖、回复、举报、私信、红包等写操作只在另行授权的隔离测试环境验证；不使用个人真机账号做这类测试。标准化隐私管理能力需真机复核。
4. 冻结版本后用正式 DevEco 重新构建 Release `.app`。按[发布应用](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-publish-app)，26.0.0 起 DevEco 在上传时可用 AGC 云管理证书或自有证书重新签名。构建产物可先不签；最终需复核重签后的包。上传和提交审核是单独操作，本次均未执行。
5. 对最终 `.app` 执行下方命令。工具使用随 IDE 提供的 `verify-app`、`verify-profile`，不要求输入密钥。它检查当前单入口包的版本一致性、SDK、调试标记、签名类型和包名，列出权限与设备；不代替 AGC 归属、版本递增、业务及合规检查。非零退出表示无法通过本地检查。已用上述三份实际文件验证拦截，暂无正式签名样本验证成功路径。

```powershell
python tools/appgallery_preflight.py '重签后的文件.app' --studio 'D:/software/devecosstudio/DevEco_Studio/DevEco Studio'
```

[检查工具](../tools/appgallery_preflight.py) · [商店资料和隐私清单](appgallery-store-draft-2026-12-25.md) · [华为发布流程](https://developer.huawei.com/consumer/cn/doc/app/agc-help-release-app-0000002271695230) · [备案 FAQ](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/appgallery-kit-faq-0003) · [隐私管理](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/store-privacy) · [隐私托管](https://developer.huawei.com/consumer/cn/doc/app/agc-help-privacy-policy-0000002316794885)
