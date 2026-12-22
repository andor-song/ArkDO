# L站连接恢复与列表排版（2026-11-26）

这是前一轮[流程、视觉与鸿蒙自检](linux-quality-audit-2026-11-26.md)之后的连接专项跟进。使用 Superpowers 计划、TDD、独立审查和 API26 模拟器验证。只操作 `127.0.0.1:5555`；没有向真实站点发帖、回复、私信或保存测试草稿。保留既有工作区改动，未提交、推送或清理。

## 故障与修复

原配置「论坛优选」启用且为 `secure_only`。设备原生主文档报 `ERR_NAME_NOT_RESOLVED (-105)` 后，旧 `onPageEnd` 会无条件宣布宿主就绪。自愈重载已清掉失败标志，旧错误文档仍被装成执行器，随后多条读取各等15秒超时。DoH配置接受日志本身不证明解析成功；Windows直连403与WSL超时也不等于同一网络层根因。

现在每次实际引导加载有独立导航标记，并在真实文档中校验 origin、完成状态及当前标记；异步结果同时检查站点、加载代次与探测序号。错误页、旧页面和迟到探测不能放行请求。失败撤销执行器并释放等待者；等待后重新获取执行器，防止使用等待前保存的旧实例。SessionEventBus、直接桥重载和12秒watchdog沿用同一生命周期。

首页连接失败提供原生「重试」与「网络设置」。重试实际重载宿主，等待中合并重复点击，失败后可再次尝试；真正恢复会刷新原筛选。普通列表错误、宿主连接失败和CF验证保留各自操作。

每个站点代次的就绪回调共用一次冷启动认证恢复任务，防止同站重连重复把旧备份覆盖到当前cookie。等待中的就绪处理由序号、站点与页面状态保护。该保证针对这条就绪处理链；既有首页/前台/会话总线的其他检查入口不属于全局认证屏障。

独立审查发现通知轮询有直接桥调用入口，单在Host层判断不够。补充两项RED用例后，桥公共入口也检查执行器和重载状态；停止轮询仍可清理旧文档。Credit旧版未注册宿主重载回调路径保持兼容。

## 真实设备观察

中间包 `da5269d2e5bdd78b8e10dfd802b17c97c4b0327abc30b685f246a71cb21c8ea6` 已验证：

- 原「论坛优选」strict配置报-105，generation3/4/5均拒绝错误文档，未再出现该链路的虚假就绪与批量15秒超时。
- 两次紧接点击重试只产生一次新加载；提示变为「正在重新连接…」，失败后恢复可重试。网络设置能直接进入并返回首页。
- 备用配置「系统默认」仍启用且保留仅DoH。它是项目已有的 `arkdo.ddd.oaifree.com/query-dns` 项，并非关闭DoH或操作系统默认解析。初次尝试有watchdog失败，后续同进程第6代加载在设备日志13:39:19真正就绪，成功读取公开帖子列表与详情。没有自动修改全局代理，没有自动降级解析。
- 真实公告正文、链接、多楼层与列表返回已观察；另一个公开帖的两张大图正常显示。没有操作真人验证复选框。此前曾遇CF提示，不能把一次成功推断为网络长期稳定。

[中间包错误状态](artifacts/linux-connectivity-2026-11-26/linux-connectivity-original-failed.jpeg)、[重连等待](artifacts/linux-connectivity-2026-11-26/linux-connectivity-retrying.jpeg)、[公开帖子正文](artifacts/linux-connectivity-2026-11-26/linux-connectivity-topic-settled.jpeg)、[真实图片](artifacts/linux-connectivity-2026-11-26/linux-connectivity-real-images.jpeg)。`linux-connectivity-*` 为中间阶段证据，最终包将另以 `linux-connectivity-final-*` 标记。

## 真实列表暴露的大字号问题

恢复列表后发现，原卡片把置顶、分类、标签、回复数和时间挤在同一行，列表21时「公告」只剩半个字。这是实际截图确认的排版缺陷。调整为分类/标签占完整内容行，置顶和统计放紧凑页脚；长统计可换行。保留标题字号、正文19、头像偏好和原来的分类/标签点击行为。

## 验证边界

- 带 `_arkdo_host` 参数的引导地址在此次设备上确实获得有效文档及公开数据。合法重定向若丢弃参数会拒绝就绪，由12秒watchdog有界失败；不以任意同源旧文档兜底。
- 页面自己导航但复用相同标记时，原生回调没有内建导航ID。独立审查记录了受控旧文档回调排序的限制；尚无真实内核事件顺序证实，不能宣称所有自主导航竞态已覆盖。
- 公开内容成功与受控认证测试不能等同登录账号、真人验证或真实发布验收。横屏/折叠屏及物理手机仍未验收。
- 已有SDK/Node警告未清零。测试执行真实生产类/Builder，原生I/O边界受控；排版最终以模拟器截图为准。

计划、精确任务差异、RED/GREEN与独立审查位于 `.superpowers/sdd/2026-11-26-linux-connectivity/`；用户可查阅的截图和过滤日志位于 `docs/artifacts/linux-connectivity-2026-11-26/`。

## 最终包验收

- 签名HAP构建成功：`build-final.log`；SHA256为 `4b802a06379cc9df1230842e8639d9fcc5477036fa4cd2c8794840aa34dee324`。产物 `entry/build/default/outputs/default/entry-default-signed.hap`，Windows副本 `C:/Users/kavin/AppData/Local/Temp/arkdo-linux-connectivity-verified.hap`。覆盖安装模拟器成功，最终设备进程21378。
- 最新完整Node24回归 **774/774通过，0失败/跳过**，日志 `all-tests-verified.log`。先构建以更新SDK生成的真实字号测试输入；所有冻结源文件哈希与工作区一致，`git diff --check`通过。
- 桥就绪新增24项、首页恢复12项、列表排版9项均有RED→GREEN。独立审查均通过。全量回归曾暴露两个旧MessageBus测试夹具缺少“健康文档”初始化；仅补executor与非重载状态，原断言保留，root独立核对精确补丁并重跑全套。`all-tests-final.log`是这次中间失败记录，不是最终通过日志。
- 最终故障复测：原「论坛优选」strict冷启动约7.5秒报-105，自愈重载后的旧错误文档仍被拒绝；手动重复点击只产生generation3一次加载，约6.4秒后可再次重试。过滤日志未出现该故障窗口的hostPageEndReady或executor timeout。第二次手动重试也可发起，首页网络设置可达。
- 切回已有「系统默认」strict配置后，同一最终进程恢复真实原生列表，公开详情与图片可读。最终保留该备用配置、DoH启用和仅DoH；没有更改应用默认选择策略或全局代理。
- 排版：同为列表21，前3条置顶「公告」文本宽度原为26/7/26px，修后均57px，文字与图标完整。回复/时间分行清晰。分类/搜索系统返回仍在App。当前“点徽标筛选”关闭，点标签按原偏好打开所属帖子，返回列表位置保持；开启后的回调传递由真实Builder回归覆盖。
- 最终包真实图片→全屏→系统返回，图片区域前后同为 `[20,544][700,953]`；再返回首页保留位置。列表21、正文19及浅色设置均从设备界面确认。游客搜索明确显示“登录后即可搜索帖子与用户”，未宣称登录搜索通过。

最终截图：

- [列表排版](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-list.jpeg)；[最终停留首页](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-home.jpeg)。
- [连接失败](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-fault-start.jpeg) → [重连等待](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-retrying.jpeg) → [仍可重试](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-retry-failed.jpeg) → [恢复列表](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-recovery-home.jpeg)。
- [真实正文图片](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-image-inline.jpeg) → [全屏](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-image-viewer.jpeg) → [返回原位置](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-image-return.jpeg)。
- [列表21](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-list21.jpeg)、[正文19](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-font19.jpeg)、[浅色设置](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-settings.jpeg)、[游客搜索边界](artifacts/linux-connectivity-2026-11-26/linux-connectivity-final-search-typed.jpeg)。

原生截图与布局树是分时采样，`*-loading`或`*-start`可出现加载动画；最终版式以已稳定的`final-list`、`final-image-inline`、`final-image-return`和`final-home`为准。过滤后的日志只含配置名、状态、代次和错误码，完整UI树留在本机临时目录。
