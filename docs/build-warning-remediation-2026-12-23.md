# Release 构建告警处理（2026-12-23）

## 范围

基线为 `a92ec2b` 的 Release 构建：53 条 ArkTS 告警，以及图片预览依赖相关打包提示。
本批只处理这些告警及发现的转码清理缺陷，不关闭检查、不增加系统权限、不改 SDK、签名或生成依赖。
未安装设备、连接真实账号或上传 AGC。

## 修改与错误处理边界

- **编辑器**：移除 `showSoftKeyboard()`。SDK 明确该接口仅供系统应用且要求
  `CONNECT_IME_ABILITY`；普通应用保留 TextArea 挂载时的 `requestFocus`。
  没有增加该权限；回复 / 新话题的实际键盘交接动画仍待真机回归。
- **握姿**：原本已有设备能力判断，但封装函数无法被编译器在调用点识别。
  在 `motion` 枚举、订阅和退订处使用直接 `canIUse` 分支；不支持时仍默认右侧、不订阅。
- **附件选择**：移除 `DocumentSelectOptions.selectMode = FILE`。
  SDK 默认就是 FILE，无需访问要求 FolderSelection 系统能力的可选属性。
  文件后缀过滤和数量限制保留。
- **悬浮按钮**：固定透明色直接用 RGBA；需要解析的颜色使用 `safeResourceColor`，
  解析失败回退可见品牌蓝，正常路径保留主题资源解析。
- **转码资源**：两个文件独立清理。目标 fd 关闭失败仍尝试关闭源 fd；
  关闭异常记录固定日志，不再替换真正的转码 / 元数据异常，提取器仍先释放。
  此为 best-effort 清理，不保证平台关闭失败后 fd 已释放，也不盲目重复关闭 fd。
- **异常契约**：Preferences、红包领取记录、缓存目录、上传与转码的底层方法，
  原本就由上层 try/catch 处理或通过 Promise 拒绝向上传播，现补充准确 `@throws` 契约，
  不添加无意义的 catch/rethrow，不吞掉失败，也不关闭编译器检查。
  特别是红包记录读取 / 持久化失败仍阻止领取，不能回退成“没有领取记录”。
  该批不代表其他已有异步 flush、媒体生命周期问题全部修复。

`@throws` 是当前 ArkTS 检查器支持的异常传播声明：被调用的方法声明可抛错后，
调用处仍需处理或继续声明；不是 `ts-ignore` 或全局屏蔽。

## 仍保留的依赖 / 工具链提示

1. `@rv/image-preview@2.1.3` 的两个资源键 `agcit_Rainvice_ImagePerview` 和 `page_show`
   重复声明：一份位于依赖原始 `src/main/resources/base/element/string.json`，
   另一份位于构建器生成的 `resource_str/base/element/string.json`，键和值相同。
   应用 `entry/src` / `AppScope` 没有这两个声明。不要删除或重命名 `oh_modules` / `build`
   中的资源来消警；字节码 HAR 的资源引用也不能假定可随意修改。
2. 依赖 manifest 标记 `byteCodeHar: true`、`obfuscated: false`，构建器提示该 HAR 未混淆、
   后续不会再混淆。应用 Release 混淆当前也未开启。本批不为去掉提示直接打开混淆，
   更不能将未混淆 HAR 的标记改成 true。后续需选择经验证的依赖发布物或从授权源码构建，
   再做图片预览、资源和混淆规则的真机验证。

因此 **ArkTS 零告警不等于整个构建零告警**，也不等于上架就绪。
Beta SDK、发布签名、隐私及原有业务审计开放项仍见 [发布准备清单](appgallery-release-readiness.md)。

## 验证

- 新增 `tools/tests/release-warning-runtime.test.mjs`：18 项，包含实际生产方法的异常传播、
  文件清理、主题回退、设备能力分支和红包存储失败保护；键盘 / 文件选择为源码 API 约束检查。
  首批 7 项先观察到失败再修复（含尚不存在的颜色 helper），其余为既有错误契约的补充回归。
- 全量 `node --test --test-reporter=tap tools/tests/*.test.mjs`：**1344/1344**，
  0 失败 / 跳过 / 取消。不是设备 Hypium 或真实社区操作。
- 首轮 `assembleApp --type-check --no-daemon --no-incremental`：成功，ArkTS **53 → 0**。
- 最终 `hvigorw clean assembleApp -m project -p product=default -p buildMode=release
  --type-check --no-daemon --no-incremental`：**BUILD SUCCESSFUL，33.812 秒**，
  ArkTS **0 条**；上述两项重复资源和 HAR 混淆提示仍可复现。
- `git diff --check` 通过。
- 完整日志在被忽略的 `.superpowers/warning-remediation/`，不将本机路径日志纳入发行材料。
