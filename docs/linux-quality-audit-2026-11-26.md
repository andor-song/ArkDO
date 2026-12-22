# Linux.DO 流程、视觉与鸿蒙适配自检（2026-11-26）

本轮检查 L 站既有原生页面，按计划、TDD、独立审查与模拟器复核推进。仅使用 API26、720×1560 模拟器 127.0.0.1:5555，没有操作物理手机，没有向真实站点发帖、回帖、私信或保存测试草稿。保留工作区原有改动，未提交或推送。

## 已定位并修复

| 类别 | 原问题 | 修复与证据 |
| --- | --- | --- |
| 返回流程 | 分类面板按系统返回直接退出到桌面 | Index 消费面板返回；改前/改后均有模拟器截图 |
| 搜索内导航 | 搜索详情/资料页的浮层返回和主栈不一致，Boost/回应/投票/关注列表入口未接 | 共用根浮层优先级，图片优先；补内部路由，返回保留搜索 |
| 首页筛选 | A请求未结束时切B/C，最新请求被忙碌状态丢掉，旧结果混入新列表 | 查询与请求版本隔离，合并执行最后一次筛选，覆盖旧翻页、异常与卸载 |
| 首页反馈 | 请求超时后仍显示“准备环境中” | 失败分支读取响应式状态，显示失败与重试；模拟器已确认失败→重试→重新加载 |
| 用户资料 | 摘要/赞过等失败后一直等待或误报为空，无法重试 | 独立加载/失败状态和重试，保留成功块；私信浮层标记按所有者清理 |
| 草稿退出 | 2秒防抖前关闭会丢编辑上下文，在途保存会吞掉后来输入 | 捕获完整快照并串行保存；回复/编辑与跨页面共用队列、序号和发布保护 |
| 草稿生命周期 | 迟到保存/清理、失败离页、身份变化可能导致丢字或恢复已发布正文 | 进程内恢复按站点/账号/主题隔离；已知发布成功立即清恢复文本；延迟调用检查所有者；离页同步释放自己拥有的编辑器标记 |
| 鸿蒙尺寸 | 消息胶囊把 Area.width 再次做密度换算，尺寸改变不触发更新 | 使用响应式 vp 宽度；验证不同密度、窗口缩放和挖孔位置 |
| 底部安全区 | 评论输入读取 SYSTEM 底部，未使用实际导航指示区 | 订阅项目共享的导航区 inset，验证键盘与表情面板偏移 |
| 设置观感 | 两条说明在手机上留下单字换行 | 精简等义文案，不改变字号或开关；浅深色截图确认 |

## 追加的字号响应问题

模拟器发现正文19→15时数值与行高更新，但行内文字仍是旧19；同为浅色、同一字号15，动态调整时第一段边界 y222–354，重新进入后为 y222–310。反向15→19亦有同类现象。根因是多参数 Builder 的字号按值传入，在 ForEach 首次生成时固定。现在传稳定的标题级别，在 Span 自身的更新闭包读取实时字号，保留原有节点 key、图片和交互状态。

最终包设备复核：同一页面15→19时第一段为 y222–390，重新进入19仍为相同边界；19→15立即变为 y222–310，与初始15一致。标题、两段正文和列表的全部选定边界均匹配，截图实际字形也已核对。最终设置保留列表21、正文19，外观恢复浅色。

## 设备证据与阶段

基线包 b064023d：分类返回退桌面，首页超时后持续准备。

中间包 a1f87c19：705/705；验证分类返回、首页失败/重试、浅深色我的/设置。

中间包 9798697b：719/719；确认设置文案缩短、分类返回、浅深色游客页和阅读设置。文件名 linux-final-* 是这个中间包的截图命名，不表示最终草稿或字号验收完成。此后独立审查继续补修草稿清理异常与浮层 owner。

截图目录：[本轮证据](artifacts/linux-quality-2026-11-26/)。计划与任务精确差异、RED/GREEN、审查报告在 .superpowers/sdd/2026-11-26-linux-quality-audit/。

## 最终验证与产物

- 最终 Node24 全套 **729/729通过，0失败/跳过**；git diff --check 通过。包含导航21、首页/资料25、草稿33、鸿蒙布局4、字号5项本轮新增测试。
- 最终签名 Hvigor 构建成功并覆盖安装模拟器；包 SHA256：`d510f2081a197745c4cc3d26d8cfc14c0cac0512fdc300e6f71f993f9edc287b`。
- 项目产物：`entry/build/default/outputs/default/entry-default-signed.hap`；Windows副本：`C:/Users/kavin/AppData/Local/Temp/arkdo-linux-quality-verified.hap`。
- 所有任务独立审查通过；草稿审查发现的跨实例/身份/失败恢复/清理异常/浮层所有者缺陷均补了失败用例并修正。T3最终33项由独立审查者复跑；字号最终5项与基线3个预期失败均由审查者独立复现。
- 最终包游客分类返回、超时重试、搜索打开/返回、浅深色我的/设置、大字号动态预览通过。需要登录的资料、草稿和搜索用户子路由以真实方法/Builder及受控I/O边界验证，不能等同真实账号设备验收。
- 完整日志：`full-tests-verified.log`、`build-verified.log`、`diff-check-verified.log`；设备边界对比与包哈希：`device-checks.json`。字号测试执行SDK生成的真实ArkUI类，需先构建生成debug产物再运行全套测试，避免使用过时编译结果。

最终包截图均以前缀 **linux-verified-** 标记：

- 设置：[浅色](artifacts/linux-quality-2026-11-26/linux-verified-settings-light.jpeg)、[深色](artifacts/linux-quality-2026-11-26/linux-verified-settings-dark.jpeg)。
- 我的：[浅色](artifacts/linux-quality-2026-11-26/linux-verified-my.jpeg)、[深色](artifacts/linux-quality-2026-11-26/linux-verified-my-dark.jpeg)。
- [分类面板](artifacts/linux-quality-2026-11-26/linux-verified-category-dark.jpeg) → [系统返回仍在App](artifacts/linux-quality-2026-11-26/linux-verified-category-back.jpeg) → [重试加载](artifacts/linux-quality-2026-11-26/linux-verified-retry.jpeg)。
- 字号：[初始15](artifacts/linux-quality-2026-11-26/linux-verified-font-start15.jpeg) → [即时19](artifacts/linux-quality-2026-11-26/linux-verified-font-dynamic19.jpeg) → [重进19](artifacts/linux-quality-2026-11-26/linux-verified-font-reopen19.jpeg)；[即时缩回15](artifacts/linux-quality-2026-11-26/linux-verified-font-dynamic15.jpeg)，最后恢复19。
- [列表21](artifacts/linux-quality-2026-11-26/linux-verified-list21-confirmed.jpeg)、[搜索打开](artifacts/linux-quality-2026-11-26/linux-verified-search.jpeg)、[搜索返回](artifacts/linux-quality-2026-11-26/linux-verified-search-back1.jpeg)。

## 后续适配重点与本轮边界

- 当前 L 站首页/搜索请求超时，WSL 的 HTTPS 连通性探测也超时，但尚未定位共同根因。本轮修复失败后的界面恢复，不宣称已解决连接。真实帖子/图片和登录后资料等页面未完成最终设备验收。
- 横屏/折叠屏仍需实际屏幕尺寸与转屏验证；本轮仅有受控 vp/安全区/窗口尺寸测试，尝试模拟器旋转未改变实际方向。大屏分栏不能据此宣称验收。
- 图片查看器等纯图标按钮的无障碍名称、屏幕朗读顺序可继续专项检查；未做屏幕朗读实测，未把建议当成已确认缺陷。
- 草稿失败恢复是当前进程内存兜底，不保证杀进程后仍在；真实服务器草稿保存/删除没有执行。成功发布后的服务器清理仍是尽力操作。
- 新的草稿所有者检查位于页面服务调用边界，通用 ArkWeb bridge 等待宿主再注入请求的既有身份窗口仍未专项处理，不能宣称端到端网络身份隔离。
- 已有 ArkTS/Node 实验性警告未清零。没有宣称所有L站流程或全部鸿蒙设备已验收。

## 后续跟进

同日后续[连接恢复与列表排版](linux-connectivity-2026-11-26.md)定位并修复错误文档假就绪及重连流程，备用DoH下最终包已验证真实公开列表、详情和图片。该后续包774/774通过；本报告的729项与连接超时记录保留为当时阶段证据。
