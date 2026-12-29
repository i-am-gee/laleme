# Codex 整体审查整改记录（v1.27.0）

审查基线：`a0115fa`（v1.26.0）。Codex 只读审查输出 R01–R13（P0 4 条、P1 7 条、P2 2 条）；
第一轮复核（对 `5d13570`）结论「需整改」，以下为第二轮整改与复测证据。
模拟器验证均使用合成记录/脱敏 mock，验完已恢复模拟器原始存储（112 条、17 个 key）与机型（iPhone 17）；
控制台（`grep -n .`）仅有系统信息行，无 error / fail / warn。

## 验收命令与结果（第二轮）

```bash
node tests/audit-fixes.test.js                     # 31 通过（Asia/Shanghai）
TZ=America/New_York node tests/audit-fixes.test.js # 31 通过
node tests/annual-poster.test.js                   # 20 通过，0 失败
TZ=Asia/Shanghai node tests/annual-report.test.js  # 15 通过，0 失败
TZ=America/New_York node tests/annual-report.test.js # 15 通过，0 失败
(cd laleme-server && npm test)                     # 8 个文件共 194 通过（16+10+4+3+5+33+87+36）
node --check <全部改动 JS> / WXSS 括号 / JSON      # 通过 / 无异常
```

## 第二轮相对首轮的整改（逐项）

| ID | 级别 | 首轮复核问题 | 第二轮改动 | 第二轮实测 |
|---|---|---|---|---|
| R01 | P0 | 完整隐私指引仍写「默认开启」「导入导出均只在本机」；开启在登录前写 `choice:'on'`、无独立开启中状态、登录未传清理取消检查；缺四态入口/离线写入实测 | `utils/constants.js` PRIVACY_TEXT：云同步改「默认关闭，需主动开启」并说明清空会关闭云同步不删云备份、导入后开启云同步会同步新增（日期 2026-12-30）；`utils/cloud.js` 新增内存态 `setEnabling/isEnabling`（`syncState().state='enabling'`），`normalizeChoice` 对持久化的 `choice:'enabling'` 按历史回退为 `suspended` 或未选；`sync.enable()` 登录前只写 `{choice:'enabling', enabled:false}`，把 `guard`（epoch + cleanupPending）传给 `cloud.login` 并以 `call(...,{isCancelled})` 中止 `/api/login`，登录成功后才写 `choice:'on'`，失败按 prev 回滚并恢复 `laleme_local_cleared`，若清理任务接管则落 `choice:'off'`；`me.js` 处理 `enabling` 提示；`enable()` 同步清除 `laleme_clear_pending` | 单测（audit-fixes）：`normalizeChoice` enabling 三态、`syncState` enabling、离线开启失败回滚保持 `local_cleared` 且 state=unset、清理挂起时 enable 不发登录（loginCalls=0/requests=0）且最终 `choice=off`、`state=closing`。模拟器（我的页真实开关入口）六种存储态输出：fresh/旧默认/旧关闭/旧有历史 suspended/newOn/中断 enabling 的 `choice/enabled/syncOn/state/pageCloudOn/hint` 全部符合（旧默认不自动同步，旧历史提示「此前已开启过云同步…」）；完整流程：离线点开启 → 仅 `[offline] /api/login` 一次、回滚 state=unset、hint 恢复；离线写入 1 条记录落本机（记录数 1），`syncAfterWrite` 返回 `{skipped:true,reason:'not_enabled'}` 且无网络请求；恢复网络点开启 → `[online] /api/login`、`push`、`pull` 各一次，state=on、records=1；再写第二条并写后同步 → 仅新增一轮 `push+pull`，records=2。截图 `r01-me-default-local.jpg` `r01-suspended-confirm.jpg` |
| R02 | P0 | `onPrivacyAgree` 先写存储再结算，写入抛错会挂起请求与计时；缺真实授权回调证据 | `utils/privacy-popup.js`：同意时 `setStorageSync` 包 try/catch，无论存储成败都关闭弹窗、`privacyAuth.agree`、执行 `afterPrivacyAgree(agreedSaved)`；拒绝增加 `_privacyDeclining` 连点锁、`fail` 释放、确认只结算一次；`onPageUnload` 标记 `_privacyUnloaded` 防迟到 `setData` | 单测：存储抛错时 resolve 仍仅 1 次 agree、弹窗关闭、afterPrivacyAgree 调用 1 次；拒绝连点两次只弹 1 次确认框，确认后 resolve 1 次 disagree，再点无效。模拟器年报分享页：保存中 `onNeed` → 弹窗显示、`_albumTimer.paused=true`、剩余 9597ms 不变；mock `setStorageSync` 抛错后真实点击 `.privacy-agree` → resolve 仅 1 次 agree、`showPrivacy=false`、`paused=false`、计时器恢复（remaining 仍 9597）、`saving=true`；调用相册成功回调后保存完成「已保存到相册…」、`_albumTimer` 清空。数据页：真实点击同意 / 注入 onNeed + dropPage 的调度结果同首轮；平台真实首次授权回调仍受模拟器已授权状态限制（见未验证项） |
| R03 | P0 | 清空吞掉 `timer.stop()` 异常仍报成功；记录清零后分享/段位/草稿异常使 `_clearing` 卡住；仅计时/草稿时入口提示暂无数据 | `pages/data/data.js`：`clearAll` 可用性判定加入计时/草稿/段位/`laleme_clear_pending`；`doClearAll/doClear` 顺序 `markLocalCleared` → 写 `laleme_clear_pending` → 云 choice 置 off → `timer.stop()`（异常即失败并保留记录）→ `removeAll` → 分享/段位/草稿逐项 try 收集失败项 → 只有全部成功才移除 `laleme_clear_pending` 并报成功；失败项提示「清空未完成：…未能清除，请再试一次。」并 `_clearing=false` 可重试；`app.settleExpiredTimer` 见到 `laleme_clear_pending` 不自动落库；`sync.enable` 清理该标记 | 模拟器数据页真实 `clearAll/doClearAll` 入口：① 仅计时+草稿（记录 0/无分享）→ 允许清空，确认文案含「分享进度…未保存草稿与进行中的计时」，成功清空且标记移除；② mock `removeStorageSync('laleme_timer_start')` 抛错 → 状态「清空没有完成，记录未被删除，请重试。」、toast「清空失败，请重试」、记录仍 1、计时仍在、`laleme_clear_pending=true`、`_clearing=false`；恢复后从入口重试 → 成功清空（记录 0/计时/草稿/标记均无）；③ mock 分享/段位/草稿删除抛错 → 记录已清 0 但状态「清空未完成：分享进度、段位、草稿未能清除，请再试一次。」toast「清空未完成，请重试」，分享计数 2 仍在、段位/草稿仍在、`_clearing=false`、标记仍在；恢复后 `clearAll`（此时 total=0）仍可进入并成功清干净；④ 置 `laleme_clear_pending` + 过期计时调用 `getApp().settleExpiredTimer()` → 返回 false 且记录 0；移除标记后再调用才自动落库 1 条。首轮清空后强制 `choice:'on'` 调 `syncNow` → `local_cleared` 跳过且 0 请求；`enable({})` 才拉取旧云备份的验证保持通过 |
| R04 | P0 | 证据不足：缺同意前/拒绝后零读取计数、仅 12-31 隐藏、次数开关前后导出 PNG 对照 | 代码无改动（首轮静态符合） | 模拟器：① 仅 2026-12-31 一条记录 → 首页 `annualEntry=false`；② 打开年报 `view=consent`，挂 `getStorageSync` 计数后调用 `onDecline()` → `view=declined`、`readsBefore=0/readsAfterDecline=0`；③ 另一轮 `view=consent` 时 `readsBefore=0`，`onAgree()` 后 `view=report`、`reportCount=2`（3 条中排除 2025）、`readsAfterAgree=1`、`_rankKey=platinum`、`laleme_rank` 未被改写；④ 分享页关闭次数：`includeCount=false`、文本无「记录了」、PNG `.../s0CU...png` 1080×1440；真实点击 `.annual-switch-row` 后 `includeCount=true`、文本含「2026 年记录了 2 次」、预览换为 `.../vYAg...png` 且 `getImageInfo` 同为 1080×1440 PNG；`r04-annual-consent.jpg` `r04-annual-share-poster.jpg` |
| R05 | P1 | 确认前算 `fresh`，确认期间同步合入相同记录会重复写入；无时区 ISO 未分量回读（纽约 DST 跳过时刻被顺延）；分享进度写入抛错未解除锁 | `utils/record-store.js` `mergeMany(rows)` 改为读取最新库后按全字段签名多重集在写入时判重，返回 `{added, skipped, failed}`，仅 `added>0` 写盘，任一异常整体报错；`utils/csv.js` 抽出 `localValidated()`，无时区 ISO 与本地格式统一回读年月日时分秒毫秒；`pages/data/data.js` 确认后把全部有效解析行交给 `mergeMany`，结果使用实际 `added/skipped/failed`；`applyShareMeta` 包 try/catch，失败时解除 `_importing`、状态与结果均提示「记录已处理，但分享进度未能恢复，请重新导入备份重试。」 | 单测：mergeMany 首导 added2、同签名 2 行 added2、确认期已合入场景 added1/skipped2、缺字段 failed1、存储抛错返回 error；CSV 纽约 DST 跳过 `2026-03-08 02:30` 两种无时区格式均 invalidCount=2（上海时区两者有效则 0）。模拟器数据页真实粘贴入口：首导 3 有效（含同签名两行）+2 无效 → added3/skipped0/invalid2/failed0、分享恢复；同份重导 → 0 弹窗、提示完全一致；**确认框打开期间插入同签名记录后确认** → 弹窗文案「新增 1 条…」，结果 added=0/skipped=1/failed=0/total=1、该时刻记录数仍 1、总记录 4；mock `laleme_share_count` 写入抛错 → added=1、skipped=0、`resultShare` 与 `status` 均为「记录已处理，但分享进度未能恢复，请重新导入备份重试。」、`_importing=false`、记录已落库、shareCount 仍 3；连点锁与写入失败场景保持首轮通过 |
| R06 | P1 | 通过 | 无改动 | 双时区单测 25 项含日期断言；模拟器段位页近 7 天/同日 1 天/反向交换保持通过 |
| R07 | P1 | 缓存键把逐格压成有/无两态，漏掉 `count>1` 金点；`getPosterPath(undefined)` 返回旧图；段位页 `onSyncDone` 不刷新分享快照；缺清空/迟到绘制身份校验 | `utils/share.js`：`posterKey` 逐格编码为 `_`(blank)/`0`/`t`(today)/`1`/`2`(>1 金点)；`getPosterPath(stats)` 对空快照直接返回 `''`；在途绘制使用自增 token 作为任务身份，`clearShareState()` 递增 `drawSeq` 并清空 pending，迟到回调 `isCurrent()` 为假时既不写缓存也不清理新任务标记；`pages/stats/stats.js` `onSyncDone` 重新计算 `_shareStats` 并 `ensurePoster` | 单测：count1 vs count2、today/blank 键均不同；`getPosterPath()/getPosterPath(undefined)===''`、`getPosterImage(undefined)` 与 `makeShareInfo(undefined)` 均回退通用图；同前 `r07` 键差异断言。模拟器段位页：先就绪 PNG `.../Dstg...png`（key `…0001…`），往存储同日加第二条（monthDays 仍 1）并调用 `onSyncDone()` → 新 key `…0002…`、新 PNG `.../cgGF...png`、`getPosterImage(newStats)` 即新图；调 `clearShareState()` 后立即 `onShareAppMessage().imageUrl=/assets/share/cover-5x4.png`、`getPosterPath()=''`、`getPosterImage()=通用图` |
| R08 | P1 | 证据不足：缺短屏/普通外观/浮层开合证据 | 无代码改动（入口已收进标题行） | 模拟器 iPhone 12/13 mini（375×812）：羊年外观 + 双横幅 + 胶囊 → `.fab` rect 349.96–467.96px（完整可见可操作）、胶囊 100.05–126.05px、标题行 40.1px `r08-home-banners-chip-short.jpg`；切换普通外观（`goat:false,xmas:false`，无横幅）：胶囊显示/隐藏两种状态 `.cb-area` top 均为 656.37px（零位移）；浮层逐一验证：启动开屏已展示并关闭、记录抽屉 `sheetShow true→false` 且 tabbar `hidden true→false`、分享致谢 `showThanks true→false` 且 tabbar `dim true→false`、隐私弹窗 `showPrivacy true→false`、常驻庆祝层见 R12（其 dim/关闭联动由真实点按验证）；离屏 shareCanvas 存在于三页（分享海报在段位/首页/我的实测可生成）。大字号与全面屏仅既有 iPhone 17 记录，未新增独立字号注入截图（见未验证项） |
| R09 | P1 | 保存中返回/回到首页外观仍可点击，行为与视觉未同步；缺图片加载失败、相册超时/迟到回调与 1080×1440 本版复核 | `pages/annual/annual.wxml` 顶部返回增加 `is-disabled` + `aria-disabled="{{saving}}"` + aria 角色/标签，分享页「回到首页」增加 `is-disabled` + `disabled="{{saving}}"` + `aria-disabled`；`annual.wxss` 新增 `.annual-back.is-disabled,.annual-btn.is-disabled{opacity:.4;pointer-events:none}` | 模拟器保存中 `.annual-back` outerWxml 为 `class="annual-back is-disabled" aria-disabled="true"`，`.annual-btn-home` 为 `disabled="true" aria-disabled="true"` 且 `is-disabled`；图片真实加载失败：将 sharePreview 指向不存在的 `wxfile://` 路径 → `binderror` 触发、`sharePreviewError='海报预览加载失败，请点击重试。'`、`ready=false`、主按钮 outerWxml「重新生成预览」`disabled=false`，真实 tap 后恢复 ready=true；相册超时：mock 永不回调 → 10 秒后 `saving=false`、反馈「相册写入结果未知，请先到相册确认后再试。」、`_albumTimer` 清空；此后调用超时前保存的迟到 success 回调 → 页面状态与反馈不变、相册调用数仍 1；权限拒绝保留同路径，恢复后真实 tap 主按钮 → 传给 `saveImageToPhotosAlbum` 的 filePath 与当前预览路径完全相同，`getImageInfo` 为 1080×1440 PNG；完成反馈「已保存到相册，可以发朋友圈或发给朋友啦。」 |
| R10 | P1 | PK 榜在榜内确认退榜离线失败仍 `ready:false` 停在「正在读取榜单…」；缺退榜/关云/删云真实入口与迟到旧榜证据 | `pages/friends/friends.js` 新增 `setCleanupPending(kindOverride)`（invalidateBoard → ready:true/boardError:false/cleanupPending:true/cleanupText），`onShow` 与 `onLeave().catch` 离线待确认共用它 | 模拟器真实入口：① PK 页 `onLeave` 确认（mock 断网）→ 任务 `{kind:'leave',stage:'server'}`、`ready=true/boardError=false/cleanupPending=true/cleanupText='退出 PK 榜'`、toast「等待退出确认，联网后自动完成」；离线点「重试」→ 任务 id 不变、状态保持；改 mock `/api/pk/leave` 成功再重试 → 任务移除；② 迟到旧榜：先 `onShow` 发起 `/api/pk/view` 并扣住回包，再离线退榜失败 → 待确认卡；随后释放旧榜回包（joined true + 旧榜数据）→ `cleanupPending=true/ready=true/joined=false/list=0/myRank=0` 未被恢复；③ 我的页 `onCloudToggle(false)` 真实入口（mock 断网）→ 任务 `kind:'cloud_off'`、state=closing、cleanupPending/cleanupText='关闭云同步'、hint「关闭待确认，联网后自动完成」；离线重试同 id；mock 网恢复重试 → 任务清空、state=off、choice=off、hint「已关闭，记录只保存在本机」；④ 数据页 `purgeCloud` 真实入口（mock 断网）→ 任务 `kind:'purge'`、state=closing、cleanupPending/cleanupText='删除云端数据'、cloudEver=true；离线重试同 id；联网重试成功 → 任务清空、state=off、choice=off、token=''、cloudEver=false。重新进入页面的待确认卡截图 `r10-pk-cleanup-pending.jpg`（卡片标题与重试按钮） |
| R11 | P1 | 证据不足：缺真实轮询恢复、两页保留及收起重开/在途交错证据 | `pages/friends/friends.js` 首轮抽出的 `_applyInboxEmpty` 保持 | 模拟器：① 收件箱失败态（`inboxError='加载失败，请重试'`、`inboxLoading=false`、items=0）调用页内 `scheduleInboxPoll()`，等真实 10 秒轮询触发（mock `fetchInbox` 返回空）：实际 `fetchInbox` 被调用 1 次（after=undefined, limit=20），回调后 `inboxError=''`、`inboxLoading=false`、`inboxUnread=0`、`receivedCount=2`、`inboxUnreadHint=''`、items=0；② 已有两页（items=[a,b]、inboxAckSeq='cursor-2'、旧错误）再次真实轮询：`fetchInbox(after='cursor-2')` 调用，空响应后 `inboxError=''`、items 仍 2、`seq='cursor-2'`；③ 收起重开与在途交错：轮询请求被扣住（held），调用 `closeInbox()` → `_inboxGen 2→3`、`_inboxReadSeq 3→4`，重开新会话后释放旧回包（items=[旧签], unread=3）→ 旧回包被 guard 丢弃：`items=0/unread=0/recv=0/err=''/loading=false`；ACK 互斥与请求代次代码未改 |
| R12 | P2 | 证据不足：缺真实常驻庆祝层下点按与关闭后再试 | 无新增代码（首轮语义与拦截已就位） | 模拟器：首页调用 `playCelebrate(...,{persistent:true})` 进入常驻晋级庆祝层 → tabbar `dim=true/selected=0`；按底栏第二项坐标（151,808）真实点按 → 路由仍 `pages/index/index`、`dim=true`、`selected=0`（被拦截）；真实点击 `.celeb-close` → `showCelebrate=false/dim=false`；再次坐标点按底栏第二项 → 路由切换 `pages/stats/stats`、`selected=1`、`dim=false`。WXML 保留 `aria-role=tablist/tab`、当前项 label 后缀与 `aria-hidden` 图标；真机读屏待验 |
| R13 | P2 | 降到 minSize 仍超宽时继续按超宽绘制（缺最终限宽）；缺像素接口异常后的真实 PNG 导出证据 | `utils/annual-poster-draw.js`：`resolveText` 增 `scale`（minSize 仍超宽时 `maxW/total`，`drawnWidth=total*scale`），`drawText` 以对齐锚点 `translate+scale(scale,1)` 逐字绘制并返回 `drawnWidth`，`measureTracked` 返回限宽后宽度（铭牌底框不超宽）；导出 `resolveText` 供测试 | 单测（annual-poster 20 项）：超长标题在假 ctx 下 size 降至 minSize 且 `scale<1`、`drawnWidth<=maxW`、铭牌 `drawnWidth<=maxW`、`drawPoster` 调用出现 `scale<1`；像素接口缺失 / `getImageData` 抛错 / `putImageData` 抛错三种模式 `drawPoster` 均不抛错、铭牌文本色等于 `layout.fallbackTier.badgeText`、卡片文案绘制到结尾；接口可用时铭牌用公开模型段位色。模拟器真实 Canvas 导出：normal / missing(删除两接口) / getThrows / putThrows 四种模式均无 drawErr，`wx.canvasToTempFilePath` + `getImageInfo` 全为 1080×1440 PNG（4 个 temp 文件路径）；当前机型未做 iOS/Android 真机字体回退样本（见未验证项） |

## 模拟器证据截图（docs/audit-1.27/）

| 文件 | 内容 |
|---|---|
| `r01-me-default-local.jpg` | 全新库默认本机模式：我的页云同步关闭、未写 `laleme_cloud` |
| `r01-suspended-confirm.jpg` | 旧版有同步历史 → 暂停自动同步；点开关弹「继续使用云同步」合并说明 |
| `r02-data-privacy-popup.jpg` | 数据页共用隐私授权弹窗（4 条摘要，就地应答） |
| `r04-annual-consent.jpg` | 年报生成前说明（读取 2026 记录与已结算段位、公开内容披露） |
| `r04-annual-share-poster.jpg` | 年报分享页铂金段位海报（预览与导出一致） |
| `r05-import-confirm-local.jpg` | 导入确认框：新增 1 条，新增记录只保存在本机 |
| `r05-import-result.jpg` | 导入结果弹窗（识别/新增） |
| `r08-home-chip.jpg` | 首页标题行内嵌「我的年报 ›」胶囊（iPhone 17） |
| `r08-home-banners-chip.jpg` | 羊年双横幅 + 胶囊并存，大圆按钮完整可操作（iPhone 17） |
| `r08-home-banners-chip-short.jpg` | 375×812 短屏双横幅 + 胶囊（R08 补充） |
| `r10-pk-cleanup-pending.jpg` | PK 榜待确认卡（云端操作待完成：关闭云同步 + 重试） |

## 未验证 / 受环境限制（如实保留）

- 微信首次隐私授权真实回调：模拟器当前为已授权且无法重置 `needAuthorization`；以 `privacyAuth.onNeed` 注入 + 模板真实按钮点击、存储抛错、拒绝连点与 dropPage 验证调度与页面行为；真机首次授权（数据页「从剪贴板导入」、年报页保存）待体验版确认。
- 真机相册落盘/超时与系统权限：模拟器 `saveImageToPhotosAlbum` errno 112，用 mock 的缺失文件/拒绝/超时/迟到成功/成功路径验证状态机；本版预览 PNG 已在模拟器校验为 1080×1440，真机落盘仍待验。
- 大字号（系统字体缩放）下的首页纵向布局未单独注入验证；已覆盖 iPhone 17（402×874）与 iPhone 12/13 mini（375×812）及普通外观切换。
- 真机读屏（底栏四项名称与当前项）、iOS/Android 字体回退下最长称号与 `9999` 次样本的视觉核对。
- 正式提审发布需在 mp.weixin.qq.com 后台完成（命令行只能上传体验版）。
- 通用 5:4 海报换皮、段位/PK 规则重定、全站深色主题、服务端重构按原审查不纳入本次整改。


---

## 第三轮整改（针对第二轮 Codex 复核，最终提交记录）

第二轮复核结论：R04/R06/R10/R12/R13 通过；R01/R03/R05/R07 源码仍需整改；R11 证据需换成数值游标与真实接口格式；R02/R08/R09 剩余证据可延期到体验版阶段补验。以下为第三轮对必须修复项的处理与实测。

| ID | 复核指出问题 | 第三轮改动 | 第三轮实测 |
|---|---|---|---|
| R01 | 开启在检查清理前清空旧令牌/游标，取消时 off 原凭据游标丢失；守卫未记录清理代次，清理在登录回包前已完成仍可能写令牌重开；首轮同步 skipped 仍走「已开启」 | `utils/sync.js enable()`：① 进入即先检查 `cleanupPending()` 与 `laleme_clear_pending`，命中则不改任何配置直接拒绝（错误码 `cleanup_pending` / `clear_pending`）；② 开启中只写 `{choice:'enabling', enabled:false}`，**不再清空**旧 token/游标；③ `guard = epoch!==myEp || cleanupPending() || cleanupGen()!==cleanupEp`（记录清理代次），贯穿 `cloud.login(profile, guard)` 与 `/api/login` 的 `isCancelled`；④ 登录成功且等旧轮次收尾后再次校验 guard 才提交 `{choice:'on', cursor:0, seqCursor:0…}`；⑤ `syncNow()` 返回 `skipped` 时抛 `enable_skipped` 不报已开启；⑥ catch：清理接管（含清理途中已完成）且 prev≠on → 落 `choice:'off'`；其他失败（登录失败/enable_skipped）按 prev 原样回滚 token/游标/seqCursor/lastSync；⑦ `enable()` 不再移除 `laleme_clear_pending`。`pages/me/me.js`：`clear_pending`/`cleanup_pending` 用不可取消弹窗「暂时无法开启云同步」引导用户先处理；`enable_skipped` toast「开启未完成，请稍后重试」 | 单测：清理挂起时先拒绝，`loginCalls=0/requests=0`，原 `off/token=oldtok/cursor=5` 完整保留；`clear_pending` 时拒绝且标记保留、配置不变；**登录回包前清理任务已完成场景**（测试中在 `/api/login` 未回包期间跑完 `squat.leavePk()` 使清理代次递增且任务移除）→ enable 抛错、最终 `choice:'off'`、`token='oldtok'`、`cursor=5`、`seqCursor=7` 未被竞态回包改写，登录仅 1 次。模拟器我的页真实开关入口：清空未完成（`laleme_clear_pending`）时点开启 → 二次弹窗标题「暂时无法开启云同步」正文「本机清空尚未完成，请先到「数据备份与恢复」重试完成清空。」、`laleme_cloud` 仍为空、`laleme_clear_pending` 仍在、请求 0、`settleExpiredTimer()` 返回 false 且记录 0；挂起清理任务时点开启 → 二次弹窗正文「有云端操作尚未完成，请先完成后再开启云同步。」、请求 0、原 `{choice:'off',token:'oldtok',cursor:5}` 与任务 `task-x` 均保持不变；之后从数据页重试清空成功（状态「已清空…」、pending 移除、timer 移除、`laleme_local_cleared` 保留）。首轮离线开启失败回滚、登录成功后才 on、清理挂起不发请求等保持通过 |
| R03 | `enable()` 在登录前移除 `laleme_clear_pending`，清空失败后点开启再离线回滚只恢复 `local_cleared`，残留过期计时回前台仍会落库 | `sync.enable()` 遇到 `laleme_clear_pending` 直接拒绝并引导（见 R01），不再移除该标记；`laleme_clear_pending` 仅由 `pages/data/data.js::doClear` 全部步骤成功后移除；`app.settleExpiredTimer()` 遇该标记返回 false | 单测 clear_pending 保留断言；模拟器：制造计时清除失败（`laleme_clear_pending` 存在、计时仍在、记录未删）→ 我的页点开启被引导拒绝 → 将计时改为已过期并调用 `getApp().settleExpiredTimer()` → 返回 false、记录仍 0、计时仍在；从数据页 `clearAll()` 重试 → 成功提示「已清空本机全部数据…」、toast「已清空」、`laleme_clear_pending` 与计时均移除、`laleme_local_cleared` 保留（同步封锁到再次明确开启） |
| R05 | 导入确认用 `syncState().state==='on'` 判断提示，登录成功首轮同步期间 cfg 已 on 但 state 仍 enabling，提示「只保存在本机」随后却上传；确认期间资格变化未重新确认 | `pages/data/data.js` 新增 `syncWillUpload()`：`cloud.isEnabling()` 或 `cloud.isSyncOn(cfg)` 且无 `local_cleared`/挂起清理 为可上传；确认框文案与数据页 tip/`cloudOn` 都用它；`importText` 在弹确认框时记录 `willUpload`，用户确认瞬间再次计算，若变化则放弃本次确认并重新执行 `importText` 按最新资格重新列差异确认 | 单测：CSV/mergeMany 相关全部保持通过。模拟器数据页真实粘贴入口：① 模拟首轮同步在途（`laleme_cloud.choice:'on'` + `cloud.setEnabling(true)`）→ 确认框文案「新增 1 条记录。新增记录会同步到云端备份。…」、页面 `cloudOn=true`；② 确认框打开期间把状态改为 `off` 且结束 enabling（资格 true→false）后点确认 → 未写入（records=0、`_importing=true`），立即弹出第二个确认框「新增 1 条记录。新增记录只保存在本机。…」；确认第二框后写入成功：`resultShow=true, added=1, skipped=0, records=1, _importing=false` |
| R07 | 普通写后同步走 `sync.js` 的 `emitSyncDone` 监听器，段位页未订阅；写后同步在途时切到段位页，拉取合入新记录后仍可用旧快照分享 | `pages/stats/stats.js` `onLoad` 订阅 `sync.onSyncDone(() => this.onSyncDone())`，`onUnload` 解绑；`onSyncDone` 重算 `_shareStats` 并 `ensurePoster`（drawSeq token 已在第二轮就位） | 模拟器从**真实写入入口**验证：数据页粘贴导入 2026-12-08 记录（自动确认）→ 写后同步触发 `POST /api/sync/push`（响应）→ `GET /api/sync/pull?sinceSeq=0…` 被扣住在途；在拉取未回包时 `wx.switchTab` 到段位页 → 页面初始 `_shareStats` 为 2 天（key `…0001…`）且海报已生成为 `.../ykeu…png`；随后释放被扣住的拉取回包（合入远端 2026-12-15 记录，`seqCursor:1`）→ 未手动调用任何页面方法，段位页通过订阅自动刷新：`_shareStats.monthDays 2→3`、key 变为 `…0010…`、`getPosterImage(newStats)` 为新 PNG `.../wdTw…png`（非通用图）、记录总数 3；整个过程请求日志仅 `POST push` + `GET pull` 各 1 次 |
| R11 | 证据用字符串 `cursor-2` 且 mock `fetchInbox`，实际会转成 `afterSeq=0`；缺数值游标两页、ACK 与在途轮询交错 | 无代码改动（逻辑首轮已实现）；重做接口级实测 | 模拟器不 mock `fetchInbox`，只在 `wx.request` 层按真实 URL 返回数据：`p.openInbox()` → `GET /api/pk/squat/cheers/inbox?limit=50` 返回 seq 101/102、`hasMore:true, ackedSeq:100, unreadCount:2, receivedCount:2` → 页面 items `[101:甲,102:乙]`、`inboxAckSeq=102`、`canAck=true`；调用 `onInboxMore()` → `GET /api/pk/squat/cheers/inbox?afterSeq=102&limit=50` → items `[101,102,103:丙]`、`inboxAckSeq=103`、`hasMore=false`；等待真实 10 秒轮询 → `GET /api/pk/squat/cheers/inbox?afterSeq=103&limit=20` 返回空 items → 列表仍 3 条、`inboxAckSeq=103`、`hasMore=false`、`inboxCanAck=true`、`unreadCount=1`、`inboxUnreadHint='还有 1 张未读…'`、`inboxError=''`、`loading=false`；ACK 交错：再等轮询发出 `?afterSeq=103&limit=20` 并扣住回包 → 调用 `onInboxAck()` 发出 `POST /api/pk/squat/cheers/ack {"throughSeq":103}`（扣住回包）→ `inboxAcking=true`；此时释放在途轮询回包（含 seq 104 新签）→ 被丢弃：列表仍 `[101,102,103]`、`inboxAckSeq=103`、`unread=1`、`acking=true`；释放 ACK 成功 `{ok:true,ackedSeq:103}` 完成对账 → `laleme_squat_ack=103`、`inboxAcking=false`、`inboxCanAck=false`、`inboxAckText='已标为已读'`，旧轮询的 seq104 未出现在列表/未读边界中 |


---

## 最终收尾（针对第三轮复核的三项必须关闭项）

第三轮复核结论：R03/R04/R06/R07/R10/R12/R13 通过；R01/R05/R11 仍需关闭；R02/R08/R09 证据按约定延至体验版阶段。以下为三项的最终处理与实测。

| ID | 复核指出问题 | 最终改动 | 最终实测 |
|---|---|---|---|
| R01 | 首轮同步在途时删云成功（任务移除、凭据/游标清空、写 off），旧拉取随后 skipped 被转成 enable_skipped，catch 只看错误码/当前挂起状态，会把开启前旧 token/游标/lastSync 写回；普通失败回滚用 `prev.token \|\| cur.token`，原凭据为空时会保留本轮新令牌 | `utils/sync.js`：`cleanupTookOver = err.code==='cleanup_pending' \|\| cleanupPending() \|\| cleanupGen() !== cleanupEp`；命中时只写 `{enabled:false, choice:'off'}`（readConfig 合并当前存储，保留删云后的空 token/游标/0 lastSync 与清理最终配置，绝不恢复旧值）；普通失败按 prev 精确回滚，`token: prev.token \|\| ''`（原凭据为空就保持空） | 单测新增「首轮拉取在途删云完成」：enable 登录成功 token `newtok` → commit on → push 成功 → 拉取请求被扣住期间跑完 `squat.purgeAccount()`（DELETE /api/account 成功 → 本机 token/cursor/seqCursor/lastSync 清空并写 off → 任务移除）→ 释放拉取回包（seqCursor 9）→ enable 抛错；断言最终 `choice:'off'`、`token:''`、`cursor:0`、`seqCursor:0`、`lastSync:0`、任务已移除、state=off。单测新增「普通失败精确回滚」：prev `{choice:'off', token:'', cursor:5, seqCursor:7, seqCursorId:'x', lastSync:111}`，登录成功 `newtok` 后 push 失败 → 断言 token 仍为 `''`（不保留 newtok）、cursor 5、seqCursor 7、seqCursorId 'x'、lastSync 111。既有「登录回包前清理完成」「先拒绝挂起清理/未完成清空」保持通过 |
| R05 | 备份记录全为重复项仅分享进度变化时确认框无新增/上传提示；确认时远端拉取删掉本机重复行后同步资格仍 true，mergeMany 会新增并上传未披露记录；数据页 `cloudOn` 额外要求 token 与确认文案口径不一致 | `utils/record-store.js`：`mergeMany(rows, expect)` 在与判重写入同一同步片段内核对 `expect.addedSigs`（排序后多重集）与 `expect.isCurrent()`，不匹配则返回 `{stale:true}` 且不写盘；`pages/data/data.js`：确认时记录 `confirmed={addedSigs, shareCount, shareBadge, willUpload}`，`doImport` 透传 expect；stale 时解除锁并重新 `importText` 重新列差异并重新确认；`syncWillUpload()` 纳入 `cfg.token`，数据页 `cloudOn` 直接等于 `syncWillUpload()`（不再额外判 token），tip/导入文案共用同一口径 | 单测新增：`mergeMany` 确认新增集合为空但实际将新增 → stale 且未写入；`isCurrent=false` → stale 且未写入；重新确认一致后写入 added=1；再次导入重复行 added=0/skipped=1 不 stale。模拟器数据页真实入口：本机已有 2026-12-09 10:00 记录、CSV 为同签名 1 行 + `# 分享次数,5`（本地分享 0）→ 首次确认框「跳过 1 条重复记录；分享进度 0 → 5 次。导入后不可撤销，确定继续？」（无新增/上传提示）；确认框打开期间删除 storage 中该相同记录（模拟远端拉取删除，云同步保持开启）→ 点击确认后未写入（records=0、_importing=true），自动弹出第二框「新增 1 条记录；分享进度 0 → 5 次。新增记录会同步到云端备份。导入后不可撤销，确定继续？」；确认第二框 → resultShow=true、added=1、skipped=0、records=1、shareCount=5、_importing=false。另：`choice:'on'` 但 token 为空时 refreshCloud → cloudOn=false，导入确认弹窗「新增记录只保存在本机」，两处一致。首轮同步在途提示与资格 true→false 重新确认的第三轮实测保持通过 |
| R11 | 首屏样本 `limit=50` 返回 2 条且 `hasMore:true` 与服务端 `hasMore = rows.length === limit` 契约不符；ACK 成功后对账重取未展示结果 | 无客户端改动（服务端契约按 `rows.length===limit`）；重做接口级实测 | 模拟器不 mock `fetchInbox`，在 `wx.request` 层按服务端契约返回：准备 51 条可见签 seq1..51。① `openInbox()` → `GET /api/pk/squat/cheers/inbox?limit=50` 返回 50 条（seq1..50）`hasMore:true, ackedSeq:0, unreadCount:51, receivedCount:51` → 页面 items=50、首 seq1、末 seq50、`ackSeq=50, hasMore=true, canAck=true, unread=51`；② `onInboxMore()` → `GET …/inbox?afterSeq=50&limit=50` 返回 1 条（seq51）`hasMore:false` → items=51、末 seq51、`ackSeq=51, hasMore=false, canAck=true`；③ 真实 10 秒轮询 → `GET …/inbox?afterSeq=51&limit=20` 返回空 items → 列表仍 51 条、`ackSeq=51`、`hasMore=false`、`canAck=true`、unread=51、提示「还有 51 张未读，看完再一起标为已读」、error=''、loading=false；④ ACK 交错：下一轮 `?afterSeq=51&limit=20` 被扣住 → `onInboxAck()` 发出 `POST /api/pk/squat/cheers/ack {"throughSeq":51}` 并扣住回包（`inboxAcking=true`）→ 释放在途轮询回包（含 seq52 新签、unreadCount 52）→ 被丢弃：items 仍 51、末 seq51、ackSeq=51、unread=51、acking=true；⑤ 释放 ACK 成功 `{ok:true,ackedSeq:51}` → 对账 `GET /api/pk/cheers/status` 与重取 `GET …/inbox?limit=50`（服务端以 acked=51 返回边界之后的 1 条未读签 seq52、ackedSeq:51、unreadCount:1、receivedCount:52）→ 最终 items `[52:签52]`、`ackSeq=52`、`canAck=true`、`ackText='本页标为已读'`、`inboxAcking=false`、本地 `laleme_squat_ack=51`、unread=1、error=''、loading=false；完整请求日志按序为：GET ?limit=50 → GET ?afterSeq=50&limit=50 → GET ?afterSeq=51&limit=20 → GET ?afterSeq=51&limit=20 → GET /api/pk/cheers/status → POST ack {"throughSeq":51} → GET /api/pk/cheers/status → GET ?limit=50 |


---

## 最后一处收口：R05 导入归一化与落库共用规则（针对第四轮复核）

第四轮复核结论：R01 通过、R11 通过；R05 发现预览按 CSV 解析值生成签名、落库按 `toRow()` 归一化（`timestamp > 0`）生成签名，例如 `1970-01-01T00:00:00Z,5` 预览为新增但落库丢弃，`addedSigs` 永远不一致 → 每次确认都 stale 重弹同一确认框。

修复：
- `utils/record-store.js` 新增并导出 `normalizeImportRow(payload)`：与 `mergeMany` 落库共用同一 `toRow()` 校验/截断/白名单/空值归一化；无法落库（时间戳非正、时长非法等）返回 `null`。新增并导出 `recordSignature(row)` 作为唯一签名函数；`mergeMany` 内部也调用这两个函数。
- `pages/data/data.js`：`parseCsv` 后先逐行 `normalizeImportRow`，归一化失败的行计入 `dropped` 并累加到 `invalid`；预览 `fresh/dup`、`rowSig`、`confirmed.addedSigs`、`doImport` 全部使用归一化后的行与 `recordSignature`。`resultTotal` 为可导入有效行数，`resultInvalid` 含解析无效 + 归一化丢弃。
- 这样同一输入在预览与落库得到相同的新增集合：不会 stale 循环；若确认期发生同步删除/分享/资格变化导致新增集合超出确认，仍由 `mergeMany` 返回 stale 重新确认。

实测：
- 单测（`tests/audit-fixes.test.js`，双时区各 31 通过）：
  * `1970-01-01T00:00:00Z,5`（时间戳 0）与 `1970-01-01T00:30:00+01:00,5`（偏移后为负）经 `parseCsv` 解析后 `normalizeImportRow` 均为 `null`，有效行归一化后签名与 `recordSignature` 手算一致；用该签名传入 `mergeMany(rows,{addedSigs})` → `{added:1,skipped:0,failed:0}` 不 stale。
  * 混合备份（1 行归一化丢弃 + 1 行有效）：`dropped=1`，有效行合并 `{added:1,skipped:0,failed:0}`，再次导入 `{added:0,skipped:1,failed:0}` 不 stale。
  * 既有 stale 测试（空新增集合但实际新增、isCurrent=false、重新确认一致、重复行）、首导/多重集/缺字段/存储异常保持通过。
- 模拟器数据页真实粘贴入口：CSV 含 2 行非法（`1970-01-01T00:00:00Z`、`1970-01-01T00:30:00+01:00`）+ 2 行相同有效（2026-12-11 10:00）+ `# 分享次数,2`，空库 → 只弹出 **1 次** 确认框「新增 2 条记录；忽略 2 行格式不完整的记录；分享进度 0 → 2 次。新增记录只保存在本机。导入后不可撤销，确定继续？」；确认后 `resultShow=true、added=2、skipped=0、invalid=2、failed=0、records=2、shareCount=2、_importing=false`，无重复确认循环。
- 既有第三轮模拟器场景保持通过：全重复仅分享变化确认 → 确认期删行 → 第二次确认新增+同步 → 写入 1 条；开启中/缺凭据/清理挂起口径一致。
- 模拟器已恢复原始存储（112 条 / 17 key）与 iPhone 17。


---

## Codex 最终复核与发布记录

- 最终复核（对 commit `195ffb2`）：**结论「通过」**。R01、R03、R04、R05、R06、R07、R10、R11、R12、R13 通过；R02、R08、R09 的平台真实授权/相册落盘/大字号读屏/真机样本等剩余证据按复核约定在体验版阶段补验（清单见 Codex 复核意见与下节）。
- 低严重度测试建议（不阻塞）：`tests/audit-fixes.test.js` 混合备份用例标题写「2 行归一化无效」实际样本为 1 行，且未同时放入解析阶段无效行；产品行为已有模拟器「2 行非法 + 2 行有效」合计 invalid=2 实测覆盖，测试样本留待后续补强。
- 上传体验版 1.27.0：`wechatide -c ide upload --upload-version 1.27.0` → 成功，包体 **1,398,147 B ≈ 1.33 MB**（低于 2 MB）。
- 推送真机预览：`wechatide -c ide auto_preview --auto-preview-type mobile` → 成功，包体 **1,397,685 B**。
- 候选包对应提交：`195ffb2`（分支 main，已 push 到 github.com/i-am-gee/laleme）。
- 正式提审需在 mp.weixin.qq.com 后台操作，命令行不具备提审能力。

体验版阶段必补验（按 Codex 最终复核）：
1. 核对后台 1.27.0 体验版对应提交及相册用途声明；未授权状态从数据页「从剪贴板导入」与年报保存触发真实微信隐私授权，覆盖同意/拒绝/再次操作。
2. 真机年报海报实际落盘（相册确认 1080×1440 PNG）、系统相册权限拒绝/恢复后重试、超时提示与可重试。
3. 测试账号真实云端清理：退榜/关云/删云断网待确认与恢复网络收尾，删云后凭据与两套游标及 lastSync 保持清空、旧同步回包不恢复已清除数据。
4. 短屏大字号下首页双横幅+年报胶囊主操作可用、浮层关闭后底栏恢复；iOS VoiceOver / Android TalkBack 核对底栏四项名称与当前项。
5. 首页、段位页、我的页三处离屏 Canvas 分享图生成；iOS/Android 年报最长称号与 9999 次海报字体回退、边界与导出。
6. 以上完成后在微信公众平台核对隐私声明与提审版本并提交审核。
