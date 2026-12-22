# 两站原生功能自检（2026-11-26）

本次根据用户“自己先自检下”进行独立代码审查、实际编译产物检查、全套回归和模拟器操作。仅使用模拟器 127.0.0.1:5555；不发布帖子、回复、私信，不操作真机。保留既有工作区与任务证据。

## 检查清单

- [x] 重新核对计划、当前代码和功能边界；两位审查者分别检查阅读导航与账号/编辑器，最多 3 并发含主线程。
- [x] 初始全套 593/593 通过；签名构建成功，确认与此前 build7 包相同。
- [x] 模拟器复查搜索 → 原生详情 → 返回，设置入口、两站切换、公开图片/全屏/返回、继续阅读。
- [x] 保存新发现的复现与修复前证据。
- [x] 完成全部修复的独立复审、最终回归和签名构建。
- [x] 模拟器复验修复包并保存最终包哈希。

## 本轮发现

| 问题 | 证据与影响 | 修复方向 |
| --- | --- | --- |
| 搜索按钮文字被挤成省略号 | 模拟器可重复观察；48vp 宽度加系统默认内边距导致标签不可读 | 明确左右内边距为零，修复包已经显示完整“搜索”并成功返回 5 条结果 |
| 刷新仍显示旧正文、列表等内容 | 实际 Hvigor 产物中的按值 Builder 捕获旧对象；内部固定 key 也保留旧内容 | 仅在文档投影变化时重建内容子树，保留外层滚动；相同探测复用图片 |
| 下载状态卡保留旧进度 | 与正文相同的按值 Builder 问题 | 状态变化时更新状态卡，受控测试不执行真实下载 |
| 草稿保存返回后再次“继续编辑”无响应 | 模拟器打开合成草稿 → 取消 → 同列表再次继续；旧卡片 version 被保护逻辑拒绝 | 卡片 key 纳入持久化版本，刷新可见文本和回调，仍拒绝脱离界面的旧回调 |
| 草稿读取异常被当成空稿 | 真实 Preferences 服务受控读取失败，随后取消保存会覆盖/删除旧稿和 pending 保护 | 区分读取失败与没有草稿，恢复前阻止写入和发布，提供重试及安全退出 |
| 不可躺账号收藏默认分页被拒绝 | 固定 NexusPHP 上游分页添加 spstate=0；现有白名单和页面家族比较漏掉该缺省值 | 仅兼容已核实的默认值，并保持危险参数和不同筛选的拒绝规则 |
| 消息正文长链接文字丢失 | 合成正文链接 406 字仅保留 240 字；非可导航链接的文本也会丢失 | 正文保留完整可见文本，危险链接只取消跳转能力，维持大小与敏感节点边界 |
| 不可躺空账号收藏误报不支持 | 固定上游 stdmsg 空结果结构未识别 | 加入精确可见空态契约，未知/权限状态不能误报为空 |

## 设备证据

- 搜索标签：[修复前](artifacts/native-forums-2026-11-26/selfcheck-initial.jpeg)、[修复后并成功搜索](artifacts/native-forums-2026-11-26/selfcheck-search-button-enabled.jpeg)。
- 设置与切站：[设置入口](artifacts/native-forums-2026-11-26/selfcheck-settings.jpeg)、[不可躺“我的”](artifacts/native-forums-2026-11-26/selfcheck-tang-my.jpeg)。
- 公开图片：[正文](artifacts/native-forums-2026-11-26/selfcheck-image-visible.jpeg)、[全屏](artifacts/native-forums-2026-11-26/selfcheck-image-fullscreen.jpeg)、[返回](artifacts/native-forums-2026-11-26/selfcheck-image-return.jpeg)。
- 草稿再次继续失败：[取消返回](artifacts/native-forums-2026-11-26/selfcheck-drafts-after-cancel.jpeg)、[再次点击仍在列表](artifacts/native-forums-2026-11-26/selfcheck-drafts-second-resume.jpeg)。草稿为此前测试生成的合成内容，没有点击发布。

最初 selfcheck 截图对应搜索按钮修复包；selfcheck-fixed-draft-* 对应首次整合包，selfcheck-final-* 对应最终自检包。失败条件通过真实生产脚本/服务或实际编译产物复现。搜索标签属于布局问题，用模拟器截图作视觉失败与通过依据，没有增加只检查源码字符串的测试。

## 验证边界

真实登录态仍未验收；账号解析修复依据固定公开上游源码及受控 DOM。私信发送、服务器收藏写入、自定义通知/信箱、TangPT 独立通知/活动、未知特殊表单仍未实现。自检不等于达到 Linux.DO 全部功能；未执行真实提交、私有下载或发送图片。

## 自检收尾结果

完整自动回归628/628通过，0失败/跳过；签名构建成功，独立复审无剩余重要问题。最终自检包SHA256为 c86d21008d0e618dbfc69fb609e7cad43795479d8507d44a91ddb01038aabc21，已安装并启动模拟器。已有Node实验性与ArkTS警告仍存在。

模拟器真实复验草稿打开→取消保存→更新时间变化→再次继续编辑，发布按钮保持禁用且未点击：[更新后的列表](artifacts/native-forums-2026-11-26/selfcheck-fixed-draft-return.jpeg)、[再次编辑成功](artifacts/native-forums-2026-11-26/selfcheck-fixed-draft-second.jpeg)。最终包从收藏打开详情、点击继续阅读显示公开图片，然后菜单刷新：[图片](artifacts/native-forums-2026-11-26/selfcheck-final-image.jpeg)、[刷新后](artifacts/native-forums-2026-11-26/selfcheck-final-refreshed.jpeg)。动态长图收缩与隐藏迟到投影时序由真实图片生命周期加布局钳制边界模型验证，没有声称在站点上制造了该时序。

用户随后要求进一步打磨视觉；该工作继续执行，最终安装包将另记。自检包记录保留为阶段性证据。
