# 两站原生页面视觉验收（2026-11-26）

本轮针对用户“页面要做好看”的要求，参考现有 Linux.DO 的个人页和帖子列表，完成两站页面分组与阅读层级打磨。仅操作 HarmonyOS API26 模拟器 127.0.0.1:5555（720×1560、320DPI）；未操作物理手机，未发布帖子、回复或私信。

## 页面改进与实际对照

| 页面 | 本轮改动 | 实际验收 |
| --- | --- | --- |
| 吾爱破解“我的” | 身份卡保留；资料一行，主题/回复/账号收藏/本机草稿四等分图标入口；通知、私信及完整说明归入同一功能卡 | 原本收藏内容在首屏外，现在同一屏显示所有功能入口、收藏分段、检索和第一条收藏；右上角设置保持 |
| 不可躺“我的” | 收藏/草稿双列，站内消息说明保留；本机内容与账号内容命名区分 | 浅/深色首屏完整显示收藏空态及下一步说明 |
| 搜索 | 卡片更紧凑、摘要最多两行，标题和偏好不缩小 | 字号21下，原本完整显示3条，现在完整显示4条且露出第五条标题；真实查询均返回5条 |
| 详情 | 完整标题、meta、作者和第一楼合成阅读卡，导航使用“主题详情” | 同一内容和继续阅读提示下，正文起点由约y691移至y627；长标题完整且仅一处，图片与后续楼层保持 |
| 账号资料/消息 | 字段在一张卡内分隔，消息正文连续成卡 | 真实Builder验证全部文字、图片、链接及身份保护；没有真实登录态设备验收 |

列表设置保留为标题21、行高1.35、行间距5，正文19。图标快捷入口采用既有L站个人页规格。没有用缩小用户字体实现紧凑。

## 截图

[同条件改前/改后对照](artifacts/native-forums-2026-11-26/visual-my-before-after.jpg)。

- 吾爱“我的”：[改前](artifacts/native-forums-2026-11-26/visual-before-my52.jpeg)、[改后浅色](artifacts/native-forums-2026-11-26/visual-my52-light.jpeg)、[改后深色](artifacts/native-forums-2026-11-26/visual-my52-dark.jpeg)。
- 不可躺：[改前](artifacts/native-forums-2026-11-26/selfcheck-tang-my.jpeg)、[浅色](artifacts/native-forums-2026-11-26/visual-tang-my-light.jpeg)、[深色](artifacts/native-forums-2026-11-26/visual-tang-my-dark.jpeg)。
- 搜索：[改前](artifacts/native-forums-2026-11-26/selfcheck-search-button-enabled.jpeg)、[浅色](artifacts/native-forums-2026-11-26/visual-search-light.jpeg)、[深色](artifacts/native-forums-2026-11-26/visual-search-loading.jpeg)、[英文混排摘要](artifacts/native-forums-2026-11-26/visual-search-english.jpeg)。其中 loading 命名截图实际已是返回5条的终态。
- 详情：[改前](artifacts/native-forums-2026-11-26/selfcheck-final-detail.jpeg)、[长标题与第一楼](artifacts/native-forums-2026-11-26/visual-detail-light.jpeg)、[深色正文](artifacts/native-forums-2026-11-26/visual-search-detail-dark.jpeg)。
- 图片：[正文](artifacts/native-forums-2026-11-26/visual-image-light.jpeg)、[全屏1/9](artifacts/native-forums-2026-11-26/visual-image-fullscreen.jpeg)、[返回](artifacts/native-forums-2026-11-26/visual-image-return.jpeg)。返回前后第一张图边界相同：[56,212][664,968]。
- 草稿：[取消保存后列表更新](artifacts/native-forums-2026-11-26/visual-draft-return.jpeg)、[再次继续编辑](artifacts/native-forums-2026-11-26/visual-draft-second.jpeg)。使用已有合成本机草稿，发布按钮禁用，未点击。
- [设置](artifacts/native-forums-2026-11-26/visual-settings-light.jpeg)、[切到不可躺的原生登录提示](artifacts/native-forums-2026-11-26/visual-switch-confirm.jpeg)、[保留的大字体设置](artifacts/native-forums-2026-11-26/visual-list-preferences.jpeg)。

## 测试、构建与审查

- 我的/搜索先执行真实Builder结构与回调：8项预期失败 → 10/10通过；聚焦回归123/123。
- 详情/账号分组：5项预期失败 → 7/7通过；聚焦回归177/177。
- 最终 Node24 全套：**641/641通过，0失败/跳过**；git diff --check通过。
- 签名Hvigor构建成功，已安装启动模拟器。已有ArkTS和Node实验特性警告仍存在。
- 两任务独立规范/代码审查及整体独立代码/视觉审查均通过，没有未解决的可操作问题。实际截图和账号验证边界单列。
- 完整日志、精确改前快照和diff在 .superpowers/sdd/2026-11-26-native-forum-visual-polish/，保留既有工作区，没有提交、推送或清理。

产物：entry/build/default/outputs/default/entry-default-signed.hap。

SHA256：b064023d239b98dd3c3fc3ade9d1e2b338e162bbf4b3f49dc8bfb77653fe8421。

Windows副本：C:/Users/kavin/AppData/Local/Temp/arkdo-native-forums-visual.hap。

## 验证边界

两站“我的”、设置切换、公开搜索与详情、图片全屏返回和本机草稿在实际模拟器验收。中文长标题和中英文混排标题/摘要已检查；未取得纯英文长段落实站样本。不可躺当前是游客，登录后的首页/种子/帖子和两站私有账号页没有重验。账号分组测试使用合成数据和真实Builder，不能代替真实登录。

自检修复的动态长图迟到投影由真实图片生命周期和布局钳制模型覆盖，未在真实网站制造该时序。全部图床、真实下载、发布、私信发送、服务器收藏写入等边界见 [原生功能说明](native-forums.md)。本轮完成的是视觉打磨与回归，不代表与L站全部功能完全一致。

## 实施取舍

保留原有未提交工作，在原分支保存精确快照并审查，避免移动签名配置和混合改动；代价是依赖快照而非提交范围复核。按此前自主开发授权落实既有L站视觉风格，若风格需要调整可继续修改。两个互不改同一文件的任务并行、主线程负责构建和设备；指定审查模型不可用时使用可用继承模型继续独立审查。未删除任务证据，方便复查。
