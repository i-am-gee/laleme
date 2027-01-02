# 拉了么 · 交接手册

> 这份文档是给**后续接手的 AI 或开发者**看的。
> 目标：读完这一份，不需要翻历史对话，就能安全地继续改这个项目。
>
> 最后更新：2026-12-30 · 对应版本 v1.27.0

---

## 一、项目速览

| 项 | 值 |
|---|---|
| 产品 | 「拉了么」——极度克制的肠道健康记录小程序 |
| 形态 | 微信原生小程序，**零第三方依赖**，数据 100% 存本机 |
| 代码位置 | `laleme-miniprogram/`（仓库根目录还有 Web 原型与图标生成脚本） |
| 当前版本 | **1.28.8**（成就墙大屏适配：改 CSS Grid 两列等分，修复 iPhone 14/15 Pro Max 等大屏退化为单列） |
| 包体 | 上传 1428596B ≈ 1.36MB（体验版 1.28.8；预览 1428134B） |
| AppID | `wxc8c0a431489d7ea7` |
| 仓库 | https://github.com/i-am-gee/laleme |
| 基础库 | ≥ 2.30.0 |

核心交互只有一件事：**点首页中央的大圆按钮，记一次**。所有设计决策都围绕"降低记录成本"。

---

## 二、开发环境与常用命令

项目在微信开发者工具里开发，命令行工具是 `wechatide`。下文 `$P` 指 `laleme-miniprogram` 的绝对路径。

```bash
# 编译并打开某个页面
wechatide -c ide simulator_open_page --project $P --page pages/index/index

# 截图（返回一个 /var/... 的临时路径，需要自己 cp 出来）
wechatide -c ide simulator_screenshot --project $P

# 看运行时错误（返回空字符串 = 干净）
wechatide -c ide get_simulator_console --project $P --command "grep -iE 'error|warn|fail'"

# 上传体验版（同版本号会覆盖）
wechatide -c ide upload --project $P --upload-version 1.7.9 --desc "说明"

# 推真机预览
wechatide -c ide auto_preview --project $P
```

### 三种必用的验证手法

**1. 截图 + 放大看细节**
全屏截图只能看大局，细节要用 PIL 裁切放大再判断：

```bash
python3 -c "
from PIL import Image
im = Image.open('/tmp/shot.jpg'); w,h = im.size
im.crop((0, 745, w, 850)).resize((int(w*1.8), int(105*1.8)), Image.LANCZOS).save('/tmp/zoom.jpg')
"
```

**2. 临时改状态看极端形态**
已解锁态、空状态这类不好触发的界面，在页面 `onLoad` 里临时写 storage：

```js
onLoad(options) {
    wx.setStorageSync('laleme_share_badge', 1);   // 临时：模拟已解锁
    wx.setStorageSync('laleme_share_count', 3);
    this.setData({ navTop: getNavTop() });
}
```

**截完必须删掉这几行，并再编译一次把 storage 清空**，否则模拟器里会一直停在测试状态。

**3. 像素级核对**
判断"有没有露色""是否真的居中"时，直接扫像素比肉眼可靠：

```bash
python3 -c "
from PIL import Image
im = Image.open('/tmp/shot.jpg').convert('RGB'); px = im.load()
print([ (x,y) for y in range(700,850) for x in range(200,260) if px[x,y][0] > 200 and px[x,y][1] < 120 ])
"
```

---

## 三、代码地图

```
laleme-miniprogram/
├── app.wxss                 设计系统：全部 CSS 变量在这里，改颜色/字号/间距只改这一处
├── app.js                   全局注册 wx.onNeedPrivacyAuthorization → utils/privacy-auth.js 调度
├── app.json                 9 个页面 + custom tabBar + __usePrivacyCheck__
├── pages/
│   ├── index/               首页：Large Title / 大圆按钮 / 统计卡 / 六行日历 / 分享入口 / 庆祝动画
│   ├── history/             历史：按天分组、左滑改删、逐条飞入、日历锚定
│   ├── stats/               **段位页**：段位卡 → 好友 PK → 周/月指标、分布图、成就墙
│   ├── me/                  我的：数据概览、入口聚合、致谢与开源地址
│   ├── data/                备份恢复：导出/复制/导入（含确认）/清空
│   ├── record/              记录页薄壳，复用 record-form 组件
│   ├── annual/              **羊年顺顺年报**：授权 → 生成中 → 四屏年报 → 分享卡预览/导出（本机计算，不预取）
│   ├── pk/                  **好友 PK**：pk 主页面（三态）+ invite 授权落地页
│   └── privacy/             隐私指引全文
├── components/
│   ├── record-form/         记录表单：首页抽屉与编辑页共用，计时器与时长拉霸在这里；记录时间拆成日期/时间两个胶囊 picker（日期不超过今天，时间不得晚于现在，提交按所选时刻算 timestamp）
│   ├── roll-number/         拉霸滚动数字（逐位竖排）
│   ├── challenge-btn/       分享入口：首页与统计页共用，见下方「分享状态机」
│   └── timer-bar/           计时浮条：任意 Tab 页贴在 tabBar 上方，点击回首页继续记录
├── custom-tab-bar/          自定义底部导航（原生 tabBar 加不了震动反馈；dim 时不可点、switchTab 成功后才选中）
├── templates/privacy-popup.wxml  共用隐私授权弹窗模板（数据页 / 年报页 / 首页 / 我的）
├── styles/privacy-popup.wxss     共用隐私弹窗样式（各页 @import）
├── assets/                  tabbar(4×2) / badges(4×2) / actions(5) / bristol(7 形状 + 3 感受) / share/cover-5x4.png 通用分享图
└── utils/
    ├── constants.js         布里斯托 7 型、徽章定义、月历口径、分享文案、隐私文本
    ├── record-store.js      存储层：list/create/update/remove，统一返回 {data, error}
    ├── share.js             分享信息 + 5:4 海报绘制 + **分享计数/称号/金色开关**
    ├── timer.js             **全局计时**：以开始时间戳为准，跨页面/切后台都不中断
    ├── rank.js              **段位制度**：连续天数 × 质量门槛晋级，断签退级
    ├── csv.js               CSV 导出解析（含末尾 # 附属状态行；parseCsv 返回 {rows, meta, invalidCount}，严格日期/时长校验）
    ├── cloud.js             云端配置与状态机：choice ''/on/off/suspended、isSyncOn()、syncState() 五态、normalizeChoice()
    ├── sync.js              同步引擎：epoch 作废在途、markLocalCleared()、enable() 解除清空封锁、syncNow() 资格检查
    ├── privacy-auth.js      wx.onNeedPrivacyAuthorization 单待办调度（就地弹窗/只结算一次/dropPage）
    ├── privacy-popup.js     共用隐私弹窗 data + methods + PRIVACY_SUMMARY
    ├── date-range.js        本地自然日范围 [start,end)（rangeFromStrings/lastNDays/inRange，供段位页）
    ├── squat.js             一起蹲/好运签/PK 清理任务（pendingCleanupKind、retryPendingCleanup 等）
    ├── pk/                  **好友 PK 数据层**，见下方「PK 模块」
    │   ├── api.js           门面：周期口径 + 适配器切换（setAdapter）
    │   ├── local-api.js     本地实现：无服务端时的适配器，契约与云端一致
    │   └── score.js         评分：时长倒 U 曲线 + 布里斯托质量分
    ├── nav.js               Large Title 顶部安全距离
    └── haptics.js           震动三档：light / tap / strong
```

仓库根目录另有：`gen-*-icons.py`（PIL 图标生成脚本）、`拉了么/`（Web 原型）、`拉了么-产品设计文档.md`。

---

## 四、数据层

全部数据在 `wx.storage`，没有服务端、没有账号。

| Key | 内容 | 维护方 |
|---|---|---|
| `laleme_records` | 打卡记录数组 | `record-store.js` |
| `laleme_share_count` | 已拉起分享次数 | `share.js` |
| `laleme_share_badge` | 是否已解锁「黄金大屎官」（=1） | `share.js` |
| `laleme_gold_off` | 用户是否主动切回普通外观（=1） | `share.js` |
| `laleme_privacy_agreed` | 隐私授权已同意 | `privacy-popup.js` / 首页 |
| `laleme_invite_code` | 我的邀请码（服务端下发 `i_`+24 hex，分享链接 `ref` 参数用） | `utils/invite.js`（登录响应/prefetch 写入） |
| `laleme_invite_ref` | 待归属的邀请来源 `{ref, ch, page, ts, reported}`：首次打开分享链暂存，登录成功才清除 | `utils/invite.js::capture` / `cloud.js::login` |
| `laleme_cloud` | 云配置：`choice`（'' 未选择 / 'on' 已开启 / 'off' 已关闭 / 'suspended' 旧版有历史待确认）、`enabled`（由 choice 推导）、token、游标、lastSync | `cloud.js` / `sync.js` |
| `laleme_local_cleared` | 本机清空后到再次明确开启云同步前的同步封锁标记 | `sync.js::markLocalCleared`（`enable()` 清除） |
| `laleme_clear_pending` | 清空进行中/未完成的持久标记：期间 `app.settleExpiredTimer` 不自动落库；全部清理成功才移除 | `pages/data/data.js::doClear`（仅全部清理成功后移除；`enable()` 遇该标记直接拒绝并引导先完成清空） |
| `laleme_squat_pending_task` | 持久清理任务 `{id, kind:'leave'|'cloud_off'|'purge', stage:'server'|'local'}` | `squat.js`（`pendingCleanupKind()` 供页面展示） |
| `laleme_celebrate_flag` | 打卡后待播放的庆祝（时间戳） | `record-form` 写入、首页消费 |
| `laleme_badge_flag` | 称号达成后待播放的庆祝（时间戳） | `share.js` 写入、首页消费 |
| `laleme_thanks_flag` | 分享后待播放的致谢（时间戳） | `share.js` 写入、首页消费 |
| `laleme_timer_start` | 计时开始时间戳（有值即在计时） | `timer.js` 维护 |
| `laleme_draft` | 未保存的草稿：性状/感受/手填时长/手动改过的日期时间（未改不写），24 小时过期 | `record-form` 读写 |
| `laleme_launch_intro_day` | 上次展示并关闭启动动画的自然日（YYYY-MM-DD） | `components/launch-intro` 读写 |
| `laleme_registered_at` | 首次使用时间戳（老用户升级按最早记录/历史存储回填；2027 年及以后注册的新用户不展示 2026 年报入口） | `app.js::ensureRegisteredAt` 写，`index.js::refresh` 读 |
| `laleme_pk_profile` | PK 身份：随机 id + 可改昵称 | `pk/local-api.js` |
| `laleme_pk_mode` | 是否开启 PK（=1）。未开启时不产生任何 PK 数据 | 同上 |
| `laleme_pk_friends` | 已授权好友：id / nick / since | 同上 |
| `laleme_pk_peer_stats` | 对端周期统计快照（按 peerId + 周期 stamp） | 同上 |
| `laleme_pk_my_stats` | 本机周期统计的「上报」留痕 | 同上 |
| `laleme_rank` | 段位状态：level / peak / 断签基准 / 掉级提示 | `rank.js` |

**记录字段**：`id` / `timestamp`(ms) / `durationMin`(1–720) / `bristol`(1–7，可空) / `mood`(`good|normal|hard`，可空) / `color`(`brown|dark|tan|green|black|red`，可空) / `amount`（分量，可空）/ `smell`（气味，可空）/ `aux`（辅助工具：`none|enema|wipe|other`，可空）

**记录形态**：形状（布里斯托 1–7，可空）+ 颜色（6 档，可空）+ 感受（通畅/一般/费劲，可空）。
颜色只做记录与展示，不参与 PK 评分；发黑/带红只给一句就医提示，不做诊断。

**分享状态机**：

```
count 0..2  →  badge=0, gold=0  →  普通棕色按钮 + 「已转发 N 次 · 还差 M 次解锁黄金大屎官」
count >= 3  →  badge=1, gold=1  →  金色按钮 + 日历便便镀金 + 「已解锁『黄金大屎官』，让更多人闪闪发光」
             →  点底部那行字切 gold=0（纯展示开关，不影响 badge）
```

备份导出时，分享状态以 `# 分享次数,N` / `# 大屎官,1` 两行附在 CSV 末尾；导入按合并语义取较大值，不会降级。

**云同步（v1.28.2 起云备份默认开启；v1.27.0–1.28.1 曾为默认本机模式）**：

- **云备份默认开启**：全新空库 `readConfig()` → `choice:'on'`, `enabled:true`（`DEFAULTS` 同步改为 on）；记录仍先存本机，已同意隐私指引后 `app.onLaunch/onShow` 的 `syncInBackground()` 会自动 `ensureToken()` 登录并同步；只有用户明确关闭（`choice:'off'` 或旧格式 `enabled:false` 且无 choice）才停止上传。
- **已参与过 PK 默认启用**：`normalizeChoice(raw, pkJoined)` 中 `laleme_pk_joined === 1` 且非明确关闭时强制 `'on'`（缺配置、旧同步历史、suspended 都默认启用，PK 榜直接可见）。`readConfig()` 读取 `laleme_pk_joined` 传入。迁移规则：明确 `choice:'off'` 或旧版 `enabled:false` 且无 choice → `off`（**明确关闭优先**，本机清空/用户关闭不会被旧 PK 标记拉回开启）；旧默认 `enabled:true`、旧同步历史（`token`/`lastSync`）、1.27–1.28 的 `choice:''` → `on`；`choice:'enabling'` 中断：有历史 → `suspended`，无历史 → `off`。
- `sync.syncNow()` 三道闸：清理任务挂起 → `not_enabled` → `local_cleared`（且不消耗 pendingWrite、不发请求）。`markLocalCleared()` 持久化封锁并 `invalidate()` 递增 epoch；`pushAll/pullAll` 以 `(gen, epoch)` 复核，迟到回包不写记录/不落游标/不更新 lastSync。
- 本机「清空全部数据」= `markLocalCleared()` → 云 choice 置 off → `timer.stop()` → `removeAll()` → 清分享/段位/草稿；**不向云端发删除**；再次明确开启（`enable()` 删除封锁标记、作废旧轮次后新开一轮）才会合并旧云备份；云端删除仍走「删除云端数据」持久清理任务。
- 开启流程 `sync.enable()`：① 先检查挂起清理任务与 `laleme_clear_pending`，命中直接拒绝（错误码 `cleanup_pending`/`clear_pending`，不改任何配置，「我的」页弹窗引导先处理）；② 登录前只写 `{choice:'enabling', enabled:false}`（保留旧 token/游标，内存 `cloud.setEnabling(true)` 使 `syncState().state==='enabling'`）；③ guard = `epoch!==myEp || cleanupPending() || cleanupGen()!==cleanupEp`，贯穿 `cloud.login(profile, guard)` 与 `/api/login` 的 `isCancelled`；④ 登录成功且等旧轮次收尾后再次校验 guard 才提交 `{choice:'on', cursor:0, seqCursor:0…}`；⑤ `syncNow()` 返回 skipped 时抛 `enable_skipped`，不报已开启；⑥ catch：cleanupTookOver（err.code==='cleanup_pending' 或 cleanupPending() 或 cleanupGen()!==cleanupEp，含清理在途中已完成）→ 只写 `{enabled:false,choice:'off'}`（保留清理后的空凭据/游标，不写回旧值），其他失败按 prev 精确回滚（token 取 `prev.token || ''`，原空凭据不保留本轮新令牌）且 cursor/seqCursor/lastSync 原样；`enable()` 不再移除 `laleme_clear_pending`（只由清空流程成功后移除）。持久化的 `choice:'enabling'` 被 `normalizeChoice` 视为中断，有 token/lastSync 历史回退为 `suspended`，无历史回退为 `off`。
- 页面状态由 `cloud.syncState()` 统一：`enabling/on（默认）/off/closing（choice off 且有任务，或 choice on 且任务为 cloud_off/purge）/suspended`；「我的」「数据」「PK 榜」均有待确认清理展示与重试入口。
- 导入同步口径：`pages/data/data.js::syncWillUpload()` = `cloud.isEnabling() || (isSyncOn && cfg.token && !local_cleared && !cleanupPending)`；数据页 tip/cloudOn、导入确认文案都用它（`cloudOn` 不再额外判 token）。**导入归一化/签名唯一来源**：`record-store.js::normalizeImportRow(payload)`（与落库同用 `toRow` 规则，非法时间戳 0/负值、时长非法等返回 null）与 `recordSignature(row)`；`data.js` 解析 CSV 后先用 `normalizeImportRow` 过滤，无法落库的行计入 invalid，`rowSig` 直接用 `recordSignature`。确认时把「已确认新增签名集合 + 分享进度 + 同步资格」传给 `record-store.mergeMany(rows, expect)`，存储层在与判重同一同步片段内核对实际新增签名与 `expect.isCurrent()`；若确认期同步删除导致未披露新增、分享进度或资格变化，返回 `{stale:true}` 不写入，页面重新 `importText` 重新列差异与云端去向再确认。`pages/stats/stats.js` 在 `onLoad` 订阅 `sync.onSyncDone`、`onUnload` 解绑，写后同步/后台拉取合入新记录后立即刷新 `_shareStats` 并重绘分享海报。
- 本机清空 `pages/data/data.js`：可用性检查覆盖记录/分享进度/计时/草稿/段位/`laleme_clear_pending`；执行顺序 `markLocalCleared` → 写 `laleme_clear_pending` → 云 choice off → `timer.stop()`（异常即失败且不删记录）→ `removeAll` → 分享/段位/草稿逐项 try 收集失败项 → 全部成功才移除 `laleme_clear_pending` 并报成功，失败项提示未完成且解除 `_clearing` 可重试。

**隐私授权调度（v1.27.0 起）**：`app.js` 只调用 `privacy-auth.onNeed(resolve)`。单待办，新请求顶掉旧请求（旧请求以 disagree 结算）；取当前页，若 `typeof page.showPrivacyPopup === 'function'` 就地弹窗，否则立即 disagree。`agree(page)/disagree(page)` 校验 `pending.page === page` 且只结算一次。`privacy-popup.js` 提供共用 `PRIVACY_SUMMARY`（4 条，含本机存储/云同步仅在主动开启后上传、剪贴板仅导入、分享、全文），页面混入 `methods` 并引入 `templates/privacy-popup.wxml` + `styles/privacy-popup.wxss`；数据页、年报页、首页、我的页均已接入；页面 `onUnload` 调 `privacyPopup.onPageUnload(this)` 做 `dropPage`。`onPrivacyAgree` 对 `laleme_privacy_agreed` 写入包 try/catch，写入失败也必须关闭弹窗并 `agree` 结算与执行 `afterPrivacyAgree`；`onPrivacyDecline` 有 `_privacyDeclining` 连点锁与 `fail` 释放。完整隐私指引 `utils/constants.js::PRIVACY_TEXT` 口径为「云备份默认开启、可随时关闭；已参与 PK 榜的用户默认保持开启；关闭后数据仅存本机」，并说明清空会关闭云同步但不删云备份、开启云同步后导入新增记录会同步；`PRIVACY_SUMMARY` 同步改为云备份默认开启。年报页已移除相册写入调用，海报改为长按图片菜单保存/转发（微信隐私指引的「相册（仅写入）」项可不再申报）。

**PK 模块（v1.9.0 新增）**

```
pages/pk/*  ──►  utils/pk/api.js  ──►  local-api.js    （现在）
                                   └─►  remote-api.js   （接云开发后）
```

- 页面只 require `api.js`，**永远不知道背后是本地还是云端**。换实现只有一行：
  `require('./utils/pk/api.js').setAdapter(require('./utils/pk/remote-api.js'))`
- 当前只有本地实现，且**没有跨设备能力**：邀请 token 只带邀请人的 id 与昵称，
  对端统计一律返回 null，页面显示「等待对方同步数据」。
  **不要为了演示在客户端伪造好友数据**——那会让「授权后才互见」这件事失去意义。
- 三个维度各自判定：次数比大；平均时长比谁更接近 5.5 分钟；质量分比高。
  时长故意做成倒 U（`D(t) = 100 · exp(−(ln(t/5.5))²/2)`），因为久蹲不是优点，
  线性「越久越高」会直接制造刷分行为。
- 授权：一次性 token（48 小时有效），双向只存一条关系；任一方可解除，退出 PK 会清掉关系与对端快照。
- 服务端上线后要改的只有三处：local-api 换 remote-api、评分公式复制进云函数作唯一权威、
  `records` 增加 `clientId` 幂等键与 `source` 字段（手动补录不入榜）。

---

**段位制度（v1.11.0 新增，v1.12.0 简化为纯天数）**

```
青铜 3 天 · 白银 7 天 · 黄金 10 天 · 铂金 14 天 · 钻石 21 天 · 星耀 30 天 · 王者 60 天
```

- **只看连续天数**，不看性状、不看质量（v1.12.0 起）。要调档只改 `rank.js` 的 `TIERS` 一处。
- **只升不降**：唯一会掉级的原因是断签。
- **记录被删会重算段位**：storage 里存了上次结算的记录条数 `count`，条数变少即认为删过记录，
  段位按当前连续天数重算（`peak` 一起回落，不弹掉级横幅）。正在受断签惩罚的用户跳过这条，
  否则会把他们惩罚后的等级再压一次。**没有这条会出现「删了历史、重新连 7 天却不晋级」**——
  旧段位虚高，`earned` 永远追不上，动画也就永远不触发。
- **断签退级**：断签首日掉 1 级，此后每再断 3 天多掉 1 级（`DECAY_EVERY`），最多退到未定级。
  基数是「断签开始那一刻的等级」，因此同一天反复进小程序不会重复扣；重新记录即止跌。
- **每档一枚便便图标**：`assets/rank/{none,bronze,silver,gold,platinum,diamond,star,king}.png`，
  由根目录 `gen-rank-icons.py` 生成（渐变体块 + 奶白描边 + 逐档加装饰）。
  首页「记一次」按钮直接用它（`rankIcon`），段位卡的解锁刻度也用同一套。
- **解锁刻度**：段位页进度条下方一行 7 个图标，按连续天数点亮；未解锁 `opacity: 0.32`，当前档 `scale(1.16)`。
- **晋级庆祝**：`rank.sync()` 把「待播晋级」写进 storage（`pendingUp`），首页用 `rank.takePendingUp()` 取走再播。
  **取到空值时不要覆盖页面里待播的那条**：同一屏可能连跑两次 `refresh`，后一次的空值会把动画冲掉。
  两个页面都会结算段位，动画必须走存储传递，否则统计页先结算就把这次晋级吞掉了。
  v1.12.0 起晋级庆祝**常驻不自动退场**（`playCelebrate` 第 5 个参数 `{persistent:true}`），
  底部是带扫光与呼吸动画的金色「邀请好友挑战」（含分享图标），**只能点右上角 × 关闭**，
  空白处不响应（`onCelebrateMaskTap` 在 `celebrateActions` 为真时直接返回）。
  分享没有成功回调，用「分享后回到前台」代替：`onShareAppMessage` 里置 `_closeAfterShare`，`onShow` 见到就收掉庆祝层。
  彩带与烟花在 `.celebrate-mask.hold` 下无限循环。
  分享走 `open-type="share"`，`_shareRank` 让 `onShareAppMessage` / `onShareTimeline` 换成晋级战报。
- **重回也要有动画**：掉级后连续天数重新爬到 `peak` 时，标题改「重回 X」，副文案「断过一段，还是爬回来了」，同时收起掉级横幅。
- **掉级提示**：首页顶部横幅，出现 8 秒自动收走，点 ✕ 则 3 天内不再提。首页纵向很紧，**不要**把它做成常驻行。
- **口径修正**：聊天原型里「连续 5 天正常 = 黄金」比「连续 7 天 = 白银」天数短，照抄会出现
  「连到第 6 天反而掉段」。这里把黄金提到 10 天，让天数严格单调。
- **记录页三段必填**：形状（含「不确定」）、颜色、感受。缺项时 `submit` 直接 return，把对应 `.sec-label` 置红并 toast。
- **清空数据**会连段位一起清（`data.js` 里调 `rank.clear()`），否则会留下幽灵称号。
- **底部 tab 顺序是：首页 → 段位 → 历史 → 我的**（段位紧跟首页，它是主线的延伸；路由仍是 `pages/stats/stats`）。
  图标 `assets/tabbar/rank*.png`（奖牌）由 `gen-tabbar-icons.py` 的 `draw_rank` 生成。
  改顺序要同时动三处：`app.json` 的 tabBar.list、`custom-tab-bar/index.js` 的 LIST、各页 `syncTabBar(page, N)` 的下标。
## 五、设计系统速查

所有取值在 `app.wxss` 顶部，**页面里不要写死颜色和字号**。

| 维度 | 规则 |
|---|---|
| 换算 | 苹果 1pt = 2rpx |
| 字号 | 68 / 56 / 44 / 40 / 34 / 32 / 30 / 26 / 24 / 22rpx（`--t-*`） |
| 色彩 | 只用语义令牌：`--bg` `--bg-card` `--fill-1/2/3` `--label/2/3/4` `--sep` `--tint` |
| 主色 | `--tint: #8b5e3c`（品牌棕），金色系 `#b8893c → #e9cb80` |
| 间距 | `--sp-1..6` = 8 / 16 / 24 / 32 / 48 / 64rpx |
| 圆角 | `--r-sm` 16 / `--r-md` 24 / `--r-lg` 32 / `--r-full` 999rpx |
| 大按钮 | 高 96–100rpx + `--r-full` 胶囊 |
| 动效 | `--ease-sheet` 进入、`--ease-spring` 按压；不做常驻装饰动画 |
| 数字 | 一律 `font-variant-numeric: tabular-nums` |

**模块间距**：卡片之间 `--sp-3`，卡片内元素之间 `--sp-2`。四个 Tab 页保持一致，不要一处 12rpx 一处 24rpx。

---

## 六、改动前必读

1. **首页纵向预算已经到顶。** 从标题到分享入口，正好占满一屏。任何"再加一个元素"都会挤掉别的东西——要么换成不占高度的表达（文字/内联），要么先想清楚从哪儿减。前几轮为了塞进新需求，大圆按钮从 300rpx 一路缩到 236rpx。
2. **改页面 WXML 前先列出这个页面的所有浮层。** 曾经重写首页时把「记录抽屉 / 庆祝动画 / 隐私弹窗 / 分享 canvas」整块漏掉，功能静默损坏了好几轮没人发现。
3. **新组件加专属前缀。** 同一页的 WXSS 里类名会互相覆盖。踩过：分享按钮的文字用了 `.challenge-text`，被同页「好友挑战横幅」的 `color` + `flex:1` 覆盖，表现为文字发灰、图标被挤到最左。
4. **组件样式默认隔离**，但组件里用到的 CSS 变量要在组件根节点兜底一份，否则拿不到 `app.wxss` 的令牌。
5. **动效优先用 `backwards` 而不是 `both`** 作为 fill-mode。`both` 会让元素动画结束后长期持有 `transform`，形成合成层，圆角边缘可能露出下面 1px 的颜色。
6. **不要引入第三方依赖。** 这是产品的卖点之一，也是包体小的原因。

---

## 七、踩坑清单

| 现象 | 根因 | 解法 |
|---|---|---|
| 文字/图标颜色怎么调都不生效 | 类名与本页其他块重名，后写的覆盖了 | 加前缀，或直接改类名 |
| 新加的字段存进去读出来就没了 | `readRecords` 用固定形状做投影，`sync.js` 也有独立映射，没列出的字段被静默丢弃 | 加字段要**同时改五处**：`toRow` 白名单、`create` 落库、`update` 合并、`readRecords` 投影、`sync.js` 的上行 `toRemote` 与两处下行映射。另需同步 CSV 列与隐私条款 |
| `<text>` 上设 `display:flex` 不居中 | 小程序 text 组件不完全支持 flex | 改用 `<view>`，或 `text-align` + `line-height` |
| CSS `filter` 没反应 | 作用对象是行内元素 | 加 `display: block / inline-block` |
| 遮罩不铺满全屏 | `inset: 0` 在部分基础库不生效 | 写死 `top/right/bottom/left: 0` |
| 庆祝遮罩盖不住底部导航 | custom tabBar 是框架独立节点 | `this.getTabBar().setData({ dim: true })` 让它自己压暗 |
| 按钮宽度改不动 | 微信 button 默认宽 184px | `width: 100% !important` |
| button 内部 flex 布局错乱 | button 默认样式干扰 | 里面再包一层 `<view>` 承载 flex |
| `showModal` 的 content 换行变空格 | content 不吃 `\n` | 用分号/句号串成一句话 |
| 组件读到的进度比实际旧 | 组件 `attached` 早于页面 `onShow` | 页面 `onShow` 里主动调 `selectComponent('#id').sync()` |
| 改完 wxml/wxss 截图没变化 | 编译器没热更新 | 先打开别的页面再回来，或 `simulator_reload` |
| 日历数字与便便不在一条中线 | 数字用了 `<text>`，`width` 生效但 `justify-content` 不生效 | 改 `<view>` |
| emoji 染色把圆底也染了 | `filter` 作用于整个元素 | 把 emoji 单独包一层 `<text>`，滤镜只打这层 |
| 断签后段位永远停在同一级 | 把「断签首日」缓存进 storage，之后都按第一次的天数算 | 断签首日**每次**由「最后一次记录」推导，只缓存「断签开始时的等级」 |
| 删了记录但段位不降 / 之后怎么连都不晋级 | 段位只在 sync 时按「升级」处理，删除不会触发降级，level 虚高 | `count` 变小即按天数重算，见「段位制度」 |
| 「不确定」和「没选」分不开 | bristol 的 null 既表示选了「不确定」，也表示没选过 | 另存 `bristolPicked`，bristolOptions 多收一个 picked 参数 |
| 布尔字段存进去读出来变 false | `readState` 用 `=== 1` 判断，代码里写的却是 `true` | 写入统一用 1/0；读的时候两种都接受 |
| 庆祝层的 × 撞上微信胶囊或状态栏 | 右上角是微信胶囊，`env(safe-area-inset-top)` 在无刘海机型上为 0 | 用固定值 `top: 178rpx`，落在胶囊下方 |
| 历史侧滑图标显脏 | 铅笔/垃圾桶用实心多边形拼，边缘毛糙 | `gen-action-icons.py` 改成圆头描边（stroke + 两端补圆） |
| page-container 里 position:fixed 不生效 | page-container 用 transform 做进出场，fixed 被降级成相对容器 | 浮层挂在表单根节点上用 absolute，或提到页面层 |
| 想要滚轮逐格震动但 picker-view 做不到 | picker-view 只在停稳时给一次 change，没有滚动过程事件 | 自绘 scroll-view：`bindscroll` 算 index、翻行即震动，停 140ms 吸附 |
| picker-view 永远停在第一项 | `value` 传的是数字，组件要的是数组 | 传 `[index]` |
| 表情图标怎么放大都显小 | 素材本身只占画布的 56%（54/96），放大的是空白 | 重绘让内容占 90/96（`gen-bristol-icons.py` 的 `face()`） |
| 掉级在一天内被反复扣 | 每次 sync 都从当前 level 往下减 | 退级基数用 `levelAtBreak`，并用「本次结算是否真的变化」决定写盘 |

**工具链坑**（只影响开发过程）：本机 bash 里 `grep` 会静默返回空，查内容用 Grep 工具或 `node -e`；python heredoc 改文件会误报 MISS（实际已写成功），改完必须 Read 复核；批量改样式用 `node -e` + `fs.writeFileSync` 更稳。

---

## 八、发布流程

```bash
# 1. 改完先做全量校验
cd laleme-miniprogram
for f in $(find . -name "*.js"); do node --check "$f"; done
for f in $(find . -name "*.json"); do python3 -c "import json;json.load(open('$f'))"; done
# WXSS 校验括号是否配平

# 2. 遍历所有页面确认 console 干净（打开每个页面再查）
# 3. 更新版本号：pages/me/me.wxml 的文案 + README 徽章
# 4. 上传
wechatide -c ide upload --project $P --upload-version x.y.z --desc "..."
# 5. 推真机
wechatide -c ide auto_preview --project $P
# 6. 提交 git
```

**正式发布只能在 [mp.weixin.qq.com](https://mp.weixin.qq.com) 后台操作**：管理 → 版本管理 → 开发版本 → 提交审核 → 审核通过后点发布。命令行工具没有提审能力。

**服务端改动必须同步部署到生产**（历史上曾只发布小程序端，导致生产停在 12-19 旧代码、`/api/pk/view` 404）：部署后验证 `/api/health` 与 `/api/pk/view`（带真实令牌应返回 200 与 `joined`），并优先在非生产账号上联调；**严禁对生产账号执行退榜（`POST /api/pk/leave`）、关闭云同步或注销等清理调用**。

**生产备份**：`laleme-backup.timer` 每天 03:30 备份 `<APP_DIR>` 全量代码与 MySQL 全库到独立目录 `<BACKUP_DIR>/YYYY-MM-DD/`（`code.tar.gz` / `db.sql.gz` / `SHA256SUMS`，root 700，保留 30 天），成功后经 `<ALERT_ENV>` 的 `WEBHOOK_URL` 推送 WorkBuddy/企业微信消息；脚本与 systemd 单元在 `laleme-server/deploy/backup.sh`、`laleme-backup.{service,timer}`，手动触发 `systemctl start laleme-backup.service`。旧的每日 cron 备份已停用。（真实路径不入库，见「敏感信息与脱敏红线」。）

注意事项：类目建议选「工具」而非「医疗」（后者可能要资质）；2023 年 9 月后新小程序需先完成备案才能发布。

---

## 九、当前状态与待办

**已完成**：记录/计时、布里斯托分类、六行日历（可切月、点天跳历史）、连续打卡与 4 枚徽章、庆祝动画、5:4 分享海报、分享三次解锁「黄金大屎官」（含金色身份手动切换、日历同步镀金）、CSV 备份恢复（含分享状态、导入前确认差异）、清空全部数据、隐私授权、iOS 设计语言、图形化记录与统计、好友 PK（本地适配器）、段位制度。

**待办**：

- [ ] 后台提审 1.28.8（成就墙大屏单列修复；体验版已上传、真机预览已推；真机需在 Pro Max 等大屏确认成就墙为 2×2；服务端无改动，沿用 1.28.7 部署）
- [ ] 后台提审 1.28.7（好运签历史保留与已读回看；体验版已上传、真机预览已推；服务端已部署：`cleanup` 不再删 `pk_cheers`、退榜保留 `pk_cheers`/`pk_cheer_cursors`、`inbox?order=desc&beforeSeq=` 倒序分页；真机需测：未读红角标 → 点自己的签按近到远列出全部历史并带「新」标记 → 下拉加载更早 → 标为已读后签变灰、列表仍保留 → 退出 PK 再加入/换设备仍见历史与已读状态）
- [ ] 后台提审 1.28.5（邀请来源追踪；体验版已上传 1426603B、真机预览已推 1426141B，服务端已部署并完成迁移；真机需测：A 分享任一页面 → B 首次打开并登录 → 服务端 users 表 B 的 `invited_by`=A 的 openid、`invite_channel`=对应入口；B 再次打开 C 的链接不改写；访问日志有对应 invite_visits 行）
- [ ] 后台提审 1.28.4（体验版已上传 1422831B、真机预览已推 1422369B；真机需验证：点「加入 PK 榜」先弹微信原生授权确认弹窗「申请使用你的微信昵称」→ 允许 → 底部弹层自动聚焦、键盘上方出现微信昵称候选条 → 点选 → 「授权并加入 PK 榜」入榜且昵称正确；若自动聚焦未弹键盘，点「授权并加入 PK 榜」应再次拉起键盘并提示「请在键盘上方点选微信昵称」）
- [ ] 后台提审 1.28.2（体验版已上传 1420963B、真机预览已推 1420501B；命令行无提审能力，需在 mp.weixin.qq.com 版本管理提交审核）
- [x] 1.28.0 分享页三风格海报改版完成，Codex 四轮复核「通过」，体验版已上传（见版本历史 1.28.0）；体验版阶段需真机验证：长按微信图片菜单（好友/群聊/保存后发朋友圈）、接收侧扫码落到普通首页、Android 字体回退与离屏 canvas、系统大字体与 VoiceOver
- [x] 1.27.0 Codex 审查整改已获 Codex 最终复核「通过」（commit 195ffb2），证据见 `docs/audit-1.27/README.md`；体验版阶段需补验：首次真实隐私授权、真机相册落盘、真实云端清理、短屏大字号/读屏/三页分享 Canvas、iOS/Android 海报字体与 9999 次
- [ ] `assets/actions/share.png` 已无人引用，可清理（省几 KB）
- [ ] 首页纵向已满，若要继续加功能，建议先做一次信息架构减法

**已知取舍**：

- 「最近一次」从日历卡脚注挪到了页面末尾，为分享入口腾出首屏空间
- 分享次数按「拉起」计数，微信不回调发送结果，这是平台限制
- 段位只按「连续天数 + 质量」判定，不看总记录量：这是产品调性（不制造焦虑）的取舍，不是遗漏
- 掉级横幅会临时占用首页第一屏空间，所以做成 8 秒自动收走

---

## 十、版本历史

| 版本 | 关键变化 |
|---|---|
| 1.28.8 | 成就墙跨机型适配：`pages/stats/stats.wxss` 的 `.ach-grid` 由 `flex-wrap` + `.ach width: calc(50% - 8rpx)` + `gap: 16rpx` 改为 `display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap: var(--sp-2)`，`.ach` 改 `width:auto; min-width:0`，`.a-desc` 加 `word-break:break-word`；修复 430/466 等大屏因 rpx 子像素舍入使两列宽 + gap 略超 100%、第二张卡被 wrap 到下一行退化为单列的问题（无媒体查询断点，问题由宽度算术决定）；模拟器 327/375/402/430/466 宽均验证为 2×2 |
| 1.28.7 | 好运签历史保留与已读回看：服务端 `squat.js` 新增 `mapInboxRows`（每行带 `unread = seq > acked_seq`），`inbox()` 支持 `order=desc` + `beforeSeq` 倒序分页（`items/hasMore/nextBeforeSeq/ackedSeq/unreadCount/receivedCount`），保留旧 `afterSeq` 升序路径兼容旧客户端；`cleanup()` 不再清理 `pk_cheers`，`pkLeave` 只下线并结束场次、保留 `pk_cheers` 与 `pk_cheer_cursors`（仅注销 `purgeUser` 物理删除）；`unreadCountQ`/`receivedCountQ` 去掉 7 天时间窗，`receivedCount` 改为历史累计；`index.js` 收件箱路由透传 `order/beforeSeq`；客户端 `utils/squat.js` 新增 `fetchInboxHistory(beforeSeq, limit)`、`agoText` 支持天/日期；`friends.js` 收件箱重写为倒序列表（`loadInboxFirst` 首批 30、`applyInbox` 支持 replace/older/newer 合并去重并重标未读、`onInboxMore` 下拉加载更早、`scheduleInboxPoll` 合入新签、`onInboxAck` 后仅本地重标仍保留历史、新增 `inboxHasItems` 布尔字段避免 WXML `.length` 取不到值）；`friends.wxml` 榜单本人签已读加 `is-read` 变灰、收件箱未读红「新」标记、`scroll-view bindscrolltolower` 下拉加载、文案更新；`friends.wxss` 灰签、`is-unread`/`inbox-new`、收件箱列表固定 640rpx 高度并让按钮 `flex:none` 不被挤出；`constants.js` 隐私条款更新「好运签与已读状态长期保留，退出/关云同步/换设备重入仍可查看」；`squat.test.js` 91 项全过 |
| 1.28.5 | 全部分享入口接入邀请来源追踪：服务端 `src/invite.js`（邀请码 `i_`+24 hex、频道白名单、页面清洗）；`users` 增加 `invite_code`（唯一）/`invited_by`/`invited_at`/`invite_channel` 列 + `invite_visits` 访问日志表；`POST /api/login` 收 `ref/ch`、首次建档事务内只写一次归属并返回自己的 `inviteCode`，老账号再带 ref 不改写；新增 `GET /api/invite/me`（登录后取/补发邀请码）与 `POST /api/invite/visit`（匿名访问上报，按 IP 限流）；注销时清邀请引用；客户端 `utils/invite.js`（缓存邀请码、首次打开分享链暂存 ref/ch、`withRef`、`timelineQuery`、访问上报、`prefetch`）；首页/战报/段位/我的/PK 榜/朋友圈全部分享路径接入；隐私条款新增 1.3 邀请来源说明 |
| 1.28.4 | 加入 PK 榜先弹微信原生授权确认弹窗：`onJoin()` 在无可用昵称时先 `wx.showModal({title:'申请使用你的微信昵称', confirmText:'允许', cancelText:'暂不加入'})`，说明用途（仅展示昵称/段位/打卡天数）后进入微信昵称填写弹层；已有可用昵称仍直接进弹层确认。弹层说明写明「微信已不再提供昵称授权弹窗，只能由你点选确认」；空昵称点「授权并加入 PK 榜」改为先复位再置 `sheetFocus` 重新拉起键盘并提示「请在键盘上方点选微信昵称」。平台限制：`wx.getUserProfile` 已无授权弹窗，微信无任何 API 可再次拉起「获取昵称头像」官方授权弹窗，因此用原生 showModal 确认 + 官方昵称填写替代，不仿冒官方授权界面 |
| 1.28.3 | PK 榜加入改为微信昵称授权：`pages/friends` 昵称弹层改用微信官方头像昵称填写能力 `<input type="nickname">`（不再让用户手打昵称），首次无可用昵称时自动聚焦并拉起键盘上方的微信昵称建议，点选一键填入；弹层改为 `<form bindsubmit>` + `<button form-type="submit">` 收集昵称（规避昵称安全检测异步清空），失焦兜底读值并复位 focus；文案改为「授权并加入 PK 榜」，隐私条款同步为「通过微信昵称选择并确认加入 PK 榜时保存」；`wx.getUserProfile` 已回收真实昵称，不采用 |
| 1.28.2 | 云备份默认开启、已参与过 PK 的用户默认启用云同步：`utils/cloud.js` DEFAULTS 改 `enabled:true, choice:'on'`；`normalizeChoice(raw, pkJoined)` 中明确关闭（`choice:'off'` 或旧版 `enabled:false` 无 choice）优先保留关闭，`laleme_pk_joined===1` 且非明确关闭强制 `'on'`，旧默认 `enabled:true`/旧同步历史/1.27–1.28 `choice:''` → `'on'`，`choice:'enabling'` 中断有历史 → `'suspended'`、无历史 → `'off'`；`readConfig()` 读取 `laleme_pk_joined`；默认开启后 app 后台 `ensureToken→syncNow` 自动登录同步（隐私指引同意前仍不上传），本机清空/关闭仍写 `choice:'off'` 且不被旧 PK 标记拉回。隐私与页面文案同步：`constants.js` 隐私指引（云备份默认开启/已参与 PK 默认保持开启，更新日期 2026-12-31）、`privacy-popup.js` 摘要、`me.wxml` 关于文案、`me.js` 云同步提示、`data.wxml` 导入提示、`friends.wxml` 关闭态文案、`README.md`。测试 `tests/audit-fixes.test.js` R01 重写（默认开启/PK 默认启用/明确关闭优先/enabling 中断/空库 syncNow 返回 not_logged_in），三时区 31 项 + 其余全过 |
| 1.28.1 | 修复体验版 PK 榜提示开启云同步：`pages/friends/friends` 云同步关闭卡片新增主按钮「开启云同步并查看 PK 榜 / 继续使用云同步并查看 PK 榜」——复用与「我的」相同的确认弹窗与 `sync.enable({})` 流程（默认关闭，必须明确确认；开启只代表允许上传/恢复，不自动加入 PK 榜），成功后 `onShow()` 重载榜单；`onShow` 增加 `cloudSuspended`（旧版 enabled:true 无 choice 的账号 normalizeChoice→suspended），卡片标题/说明/按钮改为「继续使用云同步…」并说明已暂停自动同步、确认后合并本机与云端备份；保留「也可以到「我的」开启云同步」次级入口。模拟器验证：临时切 cloudOff 渲染出卡片与按钮，取消弹窗文案正确，云同步恢复后原配置未改 |
| 1.28.0 | 重新设计「预览分享海报」页（Codex 设计方案，待真机验收）：页面强化「告别 2026，迎接顺顺 2027」——标题 + 副标题 + 两行长按分享提示块（生成中/加载中/失败重试原位切换）+ 三等分风格卡（小构图图标 + 风格名 + 场景 + 选中态/勾选 + 无障碍标签）+ 海报 + 底栏次数开关/回首页；海报升级为三套 1080×1440 模板（`morning` 顺风封面/朋友圈 红金中轴、`streak` 顺顺寄语/送好友 暖白信笺+信封折线+朱印、`month` 新年盖章/家庭群 暖杏+静态盖章格），共用扫码区、段位换色/装饰与可选次数行，未定级铭牌简化「段位 · 未定级」；分享入口仅当前海报的微信长按图片菜单（`shareLongPress` 门控：槽位+路径+请求身份+bindload），第 4 屏按钮改「选风格并分享」并共用实测高度预算；绘制层改数据驱动，便便换色改透明局部缓冲（离屏 canvas）取样避免纸色误筛；实测预算 `_layoutShare/_layoutReportFinal` 替代固定常数，支持窗口变化/紧凑态；测试更新为三模板规格并补充缓冲降级/椭圆兜底/码区不侵占/铭牌对比度≥4.5:1/离屏合成抛错恢复/三时区隐私断言（29+17 项）；Codex 验收整改（第二轮复核后再整改）：一屏预算去除最小宽高硬夹+空间不足/测量失败切可滚动页+导航占用改页面坐标（滚动安全）+全状态重测入口+临界高度先试紧凑态、分享图 `<image>` 直接承载 aria-label（就绪追加「长按海报分享」）、铭牌内芯提亮+文字压深达 ≥4.5:1、离屏合成 try/finally 恢复主画布状态 |
| 1.23.2 | 圣诞限定主题「圣诞顺顺」：首页背景换暖白 + 淡棕雪花纹理 + 星光射线，主按钮墨绿便便戴帽，打卡庆祝改深色遮罩 + 白雪花飘落（5 秒、可点任意处关闭）+ 微笑版便便；新增每日首次打开的主题弹窗；主题按日期门控（12-01 至 12-26），到期自动回退。新增记录字段 `aux`（辅助工具）并打通本地存储 / 云同步 / CSV / 隐私条款全链路 |
| 1.23.3 | 段位改为按全部记录确定性重算（跨设备一致）；后台同步拉取到新数据后通知当前页面刷新；打卡/编辑/删除/导入后立即补推云端，打开 PK 榜前先完成同步，修复「打卡后 PK 榜仍显示今天还未打卡」 |
| 1.24.0 | PK 榜移除顺气池（一起蹲/隐身/收工/小结界面），行尾「签」保留并显示每人近 7 天收到数量角标（送签后即时 +1，未读红色/已读灰色），点自己的签看收件箱明细（单收起入口、显式已读、回赠）；榜单首屏不再等待全量同步并后台补同步；新增好运签开屏动画（平面风图标背景水印、每日首次弹出），取消圣诞弹屏 |
| 1.24.1 | 优化运行速度，改善体验（体验版发布说明） |
| 1.27.0 | Codex 整体审查 R01–R13 整改（Codex 最终复核「通过」，体验版 1398147B，commit 195ffb2）（含第二轮复核整改：隐私指引统一默认关闭、enable 独立 enabling 状态/清理取消守卫、清空分步可重试+clear_pending 防过期计时落库、mergeMany 写入时判重/无时区 DST 回读、分享键逐格状态与绘制 token、统计页同步刷新分享快照、年报保存中返回/首页视觉禁用、PK 退榜失败复用待确认、海报限宽最终压缩与像素异常真实 PNG 导出）：云同步默认本机模式（choice 四态/五态状态机、旧版有历史转 suspended 待确认、本机清空持久封锁与 epoch 作废在途、关闭待确认在 PK/我的/数据页统一展示与重试）；微信隐私授权在触发页就地应答（共用 privacy-auth/privacy-popup + 模板样式，数据/年报/首页/我的接入，相册计时可暂停）；年报只读 2026 投影与已结算段位快照（移除公开铭牌实时连签天数，同意/分享文案披露段位公开）；CSV 严格日期/时长校验 + 补 AUX_KEYS + 全字段签名去重 + mergeMany 原子合并 + 连点锁 + 结果分列；统计自然日范围 `date-range.js`（同日 1 天、近 7 天按自然日、反转交换）；5:4 分享键 v6 含逐格日历 + 在途合并 + 固定通用图回退；首页年报入口收进标题行胶囊（零纵向占位）；年报主按钮随状态切换重试/保存 + 禁用锁定 + 文件失效回预览重试；收件箱成功空响应清错误；底栏 dim 不可点/成功后才选中/ARIA 语义；海报文字限宽缩字与像素接口失败统一降级配色；新增 `tests/audit-fixes.test.js`（31 项双时区）与 `docs/audit-1.27/` 证据；第三轮复核整改：enable 先检查清理/清空并保留旧凭据游标、记录清理代次、skipped 不报已开启、导入按实际同步资格提示并重新确认、段位页订阅同步完成事件、R11 数值游标两页/空轮询/ACK 交错实测 |
| 1.26.0 | 年报分享从「九宫格盖章卡」改为「羊年顺顺 · 朋友圈海报」（1080×1440）：保留基准海报版式（深枣红点阵底/品牌栏/宋体大标题/光圈四角星/米纸卡片+小程序码），光圈便便按用户当前段位换色（8 档色值与段位图标一致）并叠加对应段位装饰，新增段位铭牌显式对应；`utils/annual-poster.js` + `annual-poster-draw.js`，运行时 `getImageData/putImageData` 重着色不新增图片资源；分享页与第 4 屏文案改为海报 |
| 1.25.5 | 接入羊年顺顺年报（2026）：首页入口按 12-30 前有效记录显隐，授权后才读本机记录生成四屏年报（月历只展示上线后 11–12 月，不再铺整年）；Codex 设计的「我的顺顺盖章卡」单张九宫格分享图（称号居中、三维利益点/扫码转化，布局对象统一 Canvas 渲染，预览与保存复用同一张 960×960 PNG，次数默认关闭可开关）；5:4 通用海报保持 v5 九宫格 |
| 1.25.4 | PK 榜与服务器交互提速：新增 `GET /api/pk/view`（首屏一次返回成员资格 + 榜单 + 好运签角标/额度）与 `GET /api/pk/cheers/status`（轻量轮询，只查角标/额度/未读 + 成员集合），旧 `/api/pk/board`、`/api/pk/squat/state` 完全兼容；`friends.js` 接入新接口并在 404/未知结构时按服务端会话自动降级旧接口，加入/退榜/清理/登录失效统一按代次作废旧回包；`profilesOf` 改 SQL 日聚合（`recordsDailyAgg` + `summarizeDaily`），新增 `records(openid,deleted,ts)`、`pk_cheers(receiver_openid,created_at)` 索引；`boardSnapshot`/`cheersState` 单次读有效成员快照；`pkJoinWithLimit` 容量判断与写入在 DB 层串行（MySQL `mysqlNamedTx` 命名锁覆盖 COMMIT/ROLLBACK 后释放）；轮询节奏 20s/8s/30s、提醒额度 60s 缓存、同步完成通知替代 PK 页独立全量同步 |
| 1.25.3 | 启动动画改为「每天第一次打开小程序展示一次」：`components/launch-intro` 在 `maybeShow()` 里比对 `laleme_launch_intro_day` 与本地日期，同一天再次打开/回前台只消费待播标记不弹出；当日标记只在关闭开屏（`close` / `goPk` / `onPrimary`）时写入，避免开屏未渲染就被吞；跨自然日后首次打开重新展示；隐私未同意仍不消费、同意后补播 |
| 1.25.2 | 段位页分析数据区卡片间距统一为 `--gap-card`（24rpx）：指标卡到首张分布卡、三张分布卡彼此之间一致（原为指标卡下 16rpx、分布卡之间 0）；羊年首页打卡按钮改为「沿用原段位按钮配色 + 段位图标叠加金色羊角」（`assets/goat-new-year/rank/*.png`，由 `gen-rank-icons.py` 生成），不再统一替换为朱砂红卷角便便；羊年窗口结束后自动切回原 `rankIcon` |
| 1.25.1 | 打卡与编辑记录时可改本次记录的日期和时间：记录时间行拆为日期、时间两个胶囊 picker（`record-form.wxml/wxss`），日期上限今天、提交校验非法值与晚于当前时刻；保存与编辑均以所选时刻生成 `timestamp`，草稿会记住手动改过的日期时间；历史/日历/今日次数按新时间展示 |
| 1.25.0 | 羊年限定主题「羊年顺顺」（12-26 至 2027-02-20，覆盖春节到元宵）：首页米纸底 + 朱砂红圆钮 + 165rpx 卷角便便 + 8 个静态装饰；普通打卡庆祝深枣红全屏 + 微笑版 360rpx 主视觉 + 36 个分层随机、大小错落（16–60rpx）无限循环粒子（4.6–5.0s 线性匀速、7.2s 自动收起/轻触关闭）；好运签 6 条祝福语换羊年新签（羊眉吐气/三羊开泰/羊羊得意/多晒羊光/喜气羊羊/羊年吉祥如意）；新启动动画（深枣红米白卡、每次打开一次、顺势记一笔开记录、先沾沾喜气跳 PK 榜）替代旧好运签开屏；移除旧 `components/sign-intro` |
| 1.16.0 | 形状/颜色/感受改为必填（「不确定」与「未选」分开记）；时长入口收到计时卡上，不再单独占一行；历史日期补「今天/昨天/周X」，每条记录改成图标化展示；段位页在段位卡下加挑战按钮、去掉底部分享区；感受表情图标缩到 72rpx |
| 1.15.0 | 时长拉霸改用自绘 scroll-view（picker-view 拿不到逐格事件，做不出滚动震动）：每翻一行震一下、停稳吸附、点行直达；时长字段字号与日期/时间统一到 footnote；晋级分享后回到前台自动收掉庆祝层 |
| 1.14.0 | 晋级庆祝加金色扫光按钮与分享图标、右上角 × 关闭（避开微信胶囊）；时长拉霸上限收到 60 分钟、首项改「计时中」、滚动静默震动、底部加一句关心话术、选中行加高亮带与上下淡出；历史侧滑的编辑/删除换成新绘制的线性图标并配文字；「转发给你在乎的人」改为「分享给你在乎的人」 |
| 1.13.0 | 底部 tab 改为「首页 · 段位 · 历史 · 我的」；记录浮层的时长改成拉霸选择（0 位是「取计时时长」，默认停在 5 分钟，不碰它仍按计时走） |
| 1.12.0 | 段位只按连续天数（去掉质量维度）；八枚材质递进的段位便便图标，首页主按钮与段位刻度共用；晋级庆祝改为常驻并加「确认 / 邀请好友挑战」，分享内容换成晋级战报；底部「统计」改「段位」（奖牌图标），段位卡与 PK 入口前置；删除「每天几次」模块；记录浮层形状图标 64→108rpx、4 型「理想」前置；删记录后段位按天数重算（修「重新晋级无动画」）；金色角标改奶白环 + 白字；感受模块与颜色模块统一盒子，表情图标重绘为占满画布；晋级庆祝只留「邀请好友挑战」，点空白关闭 |
| 1.11.0 | 段位制度：6+1 档（青铜→王者），连续天数 + 正常日占比双门槛，断签按天数退级；首页统计栏第一格显示段位、掉级横幅、晋级/重回庆祝；统计页段位卡含进度条 + 按天数点亮的七阶刻度 |
| 1.10.0 | 记录浮层改成图形化：7 型形状图标 + 6 档颜色 + 3 种感受表情；统计页新增「每天几次」，一天一行、每次用形状图标 + 颜色条表示；PK 页新增排名榜 |
| 1.9.0 | 新增好友 PK：三维对比（次数/平均时长/质量分）、邀请授权落地页、退出与解除关系；服务端未接入，走 local-api 适配器 |
| 1.8.6 | 金色模式下日历里「同日多次」的角标也镀金（金底深字 + 奶白描边），不再留棕色 |
| 1.8.5 | 修「沿用上次选择」一直取到最旧一条（readRecords 是倒序，应取 list[0]）；草稿不再存时长；按钮文案「轻触结束」改「计时中」 |
| 1.8.4 | 计时中按按钮只拉起浮层，表继续走、按钮保持计时态，直到点「完成记录」才停表复位 |
| 1.8.3 | 浮层草稿持久化（关掉、换页再回来选择还在）；结束计时后时长输入框留空、用计时结果落库；修掉 onLoad 里残留的一行 setStorageSync 导致每次进首页都播致谢 |
| 1.8.2 | 计时结束改为拉起浮层补录性状（openFinish）；新建记录时长默认留空，不再预填上次 |
| 1.8.1 | ~~抽屉式计时卡、欢迎页~~ 已回滚 |
| 1.8.0 | 计时全局化：关掉抽屉也继续走，首页按钮显示时间、再按结束；其余 Tab 页有计时浮条可跳回；超过 1 小时自动收尾。致谢动画改为无卡片的暗底大图，与打卡庆祝同构。打开抽屉默认沿用上次的性状与感受 |
| 1.7.11 | 致谢动画加金色系彩带与烟花环，时长 3.2s；卡片加金色描边、标题转金 |
| 1.7.10 | 分享后加轻量致谢动画（金色便便 + 感谢语，2.4 秒自动退场）；称号庆祝优先，不与致谢叠加 |
| 1.7.9 | 首页间距统一到令牌；解锁文案「让更多人闪闪发光」+ 身份可切换；导入前先比对再确认 |
| 1.7.8 | 进度文案点出「黄金大屎官」；解锁后日历便便同步镀金 |
| 1.7.7 | 分享区回到统一胶囊，进度改用文字 |
| 1.7.6 | 分享区三图标方案；话术从「比拼」转「关心」 |
| 1.7.5 | 组件化分享入口；备份含称号；清空一并清除 |
| 1.7.4 | 挑战按钮抽成组件，首页与统计共用 |
| 1.7.3 | 分享三次解锁「大屎官」；我的页致谢与开源地址 |
| 1.7.2 | 挑战入口移到日历下方；tabBar 放大；历史逐条飞入 |
| 1.7.1 | 修复记录抽屉；日历固定六行 |
| 1.7.0 | 拉霸数字动画；首屏挑战入口 |
| 1.6 | 全站改造为 iOS / Apple Design Language |

---

## 羊年限定主题「羊年顺顺」（2026-12-26 ~ 2027-02-20）

- 规格来源：`羊年顺顺-WorkBuddy开发包.zip`；切图放在 `laleme-miniprogram/assets/goat-new-year/`（poop-horns-success / plum-home / plum-success / spark-gold / foil-gold；`poop-horns-home.png` 保留但已不再被首页引用——主按钮改为段位图标加羊角）。段位羊年款在 `assets/goat-new-year/rank/{none,bronze,silver,gold,platinum,diamond,star,king}.png`，由根目录 `gen-rank-icons.py` 在原段位图标上叠加金色羊角生成（原 `assets/rank/*.png` 同时输出且内容不变）。
- 门控在 `utils/theme.js`：`GOAT_START='2026-12-26'` / `GOAT_END='2027-02-20'`（覆盖春节到元宵，首尾日均含；与圣诞窗口重叠时羊年优先）。`active()` 返回 `'goat' | 'xmas' | ''`，两个窗口重叠时羊年优先、互斥；`enabled()` 仍只代表圣诞（其他页面据此保持常态），`festive()` 供记录保存判断写 `laleme_celebrate_flag`。
- 仅作用于首页（米纸底 + 8 个静态装饰，主按钮沿用原段位配色）与普通打卡成功的全屏庆祝（`playCelebrate(..., { kind: 'goat' })`：深枣红径向渐变、微笑版 360rpx 主视觉、36 个循环粒子、7.2 秒自动收起/点任意处关闭）。首页主按钮在羊年窗口内沿用各段位原有按钮配色与布局（品牌棕圆钮 / 黄金大屎官黑金态、132rpx 图标、原 `--tint` 光晕与按下动效），只把图标切到 `goatRankIcon`（当前段位图标叠加一对金羊角，原段位材质、皇冠、星轨等全部保留）；`goat=false` 时自动用回 `rankIcon`，无需恢复代码。粒子每次触发用分层随机：36 条横向细带带内抖动（4%–96%）并打乱带序，36 个相位时段内随机取负延迟，素材各 12 颗、尺寸 16–60rpx；单粒 4.6–5.0s 线性匀速、`animation-iteration-count: infinite` 无限循环（首尾 opacity 0 隐藏重置），开播即满屏错落、永不空场；大件≥46 更稳（透明度 0.78）、中件 0.88、小件≤26 更灵动（0.94），金箔按 60/96 比例（0.62）。晋级、称号、分享致谢、好运签与其余页面沿用原逻辑。
- 开发验收开关（仅 `envVersion === 'develop'` 生效，不影响预览/体验/正式版）：
  `wx.setStorageSync('laleme_theme_dev_today', '2027-02-06')` + `wx.setStorageSync('laleme_theme_dev_goat_window', '2027-02-01~2027-02-07')`，在首页 `onShow()` 后生效；验证完清掉这两个 key。
- 启动动画：`components/launch-intro` 替代旧「好运签（PK）」开屏（`components/sign-intro` 已删除），挂载于首页/段位/PK 榜/我的四个 tab 页。每天第一次打开小程序（冷启动或从后台回到前台）由 `app.onShow` 置 `globalData.launchIntroPending=true`，当前 tab 延迟 450ms 由 `maybeShow()` 消费后置 false 并展示；同一次打开内切换 tab、返回子页不重复；是否当天首次通过 storage `laleme_launch_intro_day`（YYYY-MM-DD 本地日期）比对，**当日标记只在用户关闭开屏时写入**（`close`/`goPk`/`onPrimary` → `_markShown()`），同一天再次打开只清 pending 不再弹出，跨过零点后的第一次打开重新展示；不依赖羊年主题窗口。隐私未同意时不消费 pending、不写标记，首页同意后经 `#launchIntro` 补播。文案：标题「羊年顺顺」/ `LALEME · YEAR OF THE GOAT` /「羊年到，福气到。愿你羊眉吐气，三羊开泰，羊羊得意，喜气羊羊，多晒羊光，羊年吉祥如意。」（六句与好运签新签面逐字一致）/ 主按钮「顺势记一笔」/ 次按钮「先沾沾喜气」。好运签六签：FLOW 羊眉吐气·顺气上上签 / SMOOTH 三羊开泰·开泰上上签 / BREEZE 羊羊得意·得意上上签 / WATER 多晒羊光·暖羊上上签 / REST 喜气羊羊·喜乐上上签 / RELIEF 羊年吉祥如意·吉祥上上签。主按钮「顺势记一笔」在首页直接 `openRecordSheet()`，其他 tab 写 `app.globalData.openTimer=true` 后切首页（首页 onShow 会先隐藏 tabBar 再弹抽屉）；次按钮「先沾沾喜气」`goPk()` 关闭开屏并 `switchTab` 到 PK 榜（已在 PK 榜则只关闭）。隐私未同意时不展示，首页同意后通过 `#launchIntro` 补播。
- 首页装饰以 `.hero-stage`（宽 686rpx × 高 300rpx；羊年下 `.chips` margin-top 归零以保持原高度预算）为定位基准；粒子下落距离按 `windowHeight × 750 / windowWidth × 0.68` 计算，约走完七成屏高后淡出。

## PK 榜加入：微信昵称授权（v1.28.3 / v1.28.4）

- 平台限制：`wx.getUserProfile` / `wx.getUserInfo` 已回收真实昵称头像（真机返回匿名「微信用户」+ 灰头像），唯一合规方式为微信「头像昵称填写能力」：`<input type="nickname">` 聚焦后键盘上方展示微信昵称，用户点选即填入（基础库 ≥ 2.21.2，项目要求 ≥ 2.30.0）。
- 客户端实现：`friends.wxml` 的昵称弹层（`sheetOpen`）改为 `<form bindsubmit="onSheetSubmit">`，输入框 `type="nickname"`、`maxlength="20"`、`placeholder="点击获取微信昵称"`，按钮 `<button class="sheet-btn" form-type="submit">`（待加入时文案「授权并加入 PK 榜」）；`openNickSheet()` 在无可用昵称（空 / 「我」/「拉友」开头）时延迟 260ms 置 `sheetFocus=true` 自动聚焦拉起微信昵称建议；`onSheetNick`（input）与 `onSheetNickBlur`（失焦）同步 `sheetNick/sheetReady`，失焦复位 `sheetFocus` 防重复弹键盘；`onSheetSubmit(e)` 优先取 `e.detail.value.nick`，空昵称提示「点击输入框，选择微信昵称」，`拉友` 开头拒绝。
- 头像仍不采集（榜单用段位图标）；`sheetAvatar` 旧字段已移除。隐私文案（`utils/constants.js` 1.2）改为「昵称仅在你通过微信昵称选择并确认加入 PK 榜时保存」。
- v1.28.4 授权确认弹窗：`onJoin()` 无可用昵称时先 `wx.showModal`（标题「申请使用你的微信昵称」，正文说明用于 PK 榜展示昵称/段位/打卡天数、记录明细不展示，允许后请在键盘上方点选微信昵称），允许后走 `openNickSheet`；弹层说明注明微信已无昵称授权弹窗；空昵称提交时切换 `sheetFocus` 重新拉起键盘并 toast 引导。
- 验证：模拟器（云同步临时关闭）打开昵称弹层，标题「加入 PK 榜」、说明、`微信昵称 / 点击获取微信昵称` 输入行、「授权并加入 PK 榜」按钮、以后再说齐全，页面无报错；**微信昵称建议条与自动弹键盘只能在真机验证**（开发者工具为 web 模拟输入框）。已上传 1.28.3 体验版 1422309B、真机预览 1421847B；v1.28.4 已上传体验版 1422831B、真机预览 1422369B，待真机确认后后台提审。

## PK 榜性能优化（v1.25.4）

- 服务端新接口：`GET /api/pk/view` → `{version:1, serverTime, joined, count, limit, board:{myRank, me, list}, cheers}`（未加入 `list:[]`、`cheers:null`；列表行只含 `memberId,nick,rank,weekDays,tierName,tierLevel,todayDone,isMe`，不回 openid/avatar/avgMin）；`GET /api/pk/cheers/status` → `{version:1, serverTime, joined, cheers:{members:[{memberId,receivedCount,cheersRemaining,nextCheerAt}], me:{memberId,receivedCount,unreadCount}}}`。旧路由字段与行为保持不变，供旧客户端与降级使用。
- 一致性：`boardSnapshot`（`view`/`board` 共用）与 `cheersState` 都只调一次 `db.pkActiveMembers()` 同时得出资格、人数与成员集合，避免跨退榜时点拼装快照；`pkJoinWithLimit` 满员判断与写入在 DB 层同一事务内（SQLite 单连接串行；MySQL 用 `mysqlNamedTx('laleme_pk_join')`：锁名按实际库名哈希隔离，`GET_LOCK` 覆盖到同一连接 `COMMIT/ROLLBACK` 之后才 `RELEASE_LOCK`，拿锁结果不确定/提交失败/回滚失败/解锁失败一律销毁连接，避免脏连接回池）。MySQL 索引迁移用 `ensureIndex` 捕获并发建索引的 `ER_DUP_KEYNAME(1061)` 并复核后继续启动。
- 统计：`db.recordsDailyAgg(ids, sinceTs)` 按 `openid + FLOOR((ts+28800000)/86400000)` 聚合（只 `deleted=0` 且 `ts>=sinceTs`），`stats.summarizeDaily` 与旧 `summarize` 同口径（对拍见 `test/pkview.test.js`）；`profilesOf` 并行查资料与日聚合。`users`/`records` 索引：`records(openid, deleted, ts)`、`pk_cheers(receiver_openid, created_at)`（SQLite 新库/迁移与 MySQL 新库/启动检测迁移均补）。
- 客户端：`pages/friends/friends.js` 的 `load()` 先走 `/api/pk/view`，404/畸形结构时落回 `/api/pk/board` + `/api/pk/squat/state`（`pkCapability()` 按 baseUrl+token 记忆 5 分钟）；`refreshState()` 走 `/api/pk/cheers/status`，返回结构不合法或 404 时同次请求降级旧 `/api/pk/squat/state`，成员集合与榜单不一致时合并触发一次 `refreshBoardQuiet()`；新旧响应均有完整契约校验 `isViewResponse`/`isStatusResponse`/`isLegacyBoardResponse`/`isLegacyStateResponse`（serverTime/人数/本人字段/数组元素逐项校验），只有通过校验且 `joined === false` 才清榜；静默榜畸形同次请求回退旧榜；`applyView`/`refreshState` 以 `_lastStateTime` 做 `serverTime` 时间门，晚到的旧快照整包丢弃（含未加入与成员变更副作用）。
- 认证与生命周期：登录失效/账号重建（401/`session_stale`/`reauth_required`/`account_deleted`）在首屏、状态轮询、静默榜三条路径统一 `invalidateBoard()` 并显示带「重试」按钮的失败页；首屏确认普通网络失败同样清空旧榜进入失败页，不再恢复未确认旧数据；`onShow` 先收起送签/收件箱/飞签（`_closeOverlaysForConfirm()`），清理挂起时由清理完成监听自动恢复；`invalidateBoard()` 统一清榜单/好运签/提醒缓存/弹层/代次/会话缓存。代次与归属：`_boardEpoch`/`_boardQuietSeq`/`_stateSeq`/`_inboxGen`/`_inboxReadSeq`；送签/已读 ACK 后 `_invalidateStateReads()` 同时作废状态读与写前静默榜读（`_boardQuietSeq++`、清 busy/dirty），需强刷（加入/退榜）走 `_reloadFresh()`；`refreshBoardQuiet()` 返回 `Promise<boolean>`，成功/失败均在 token 归属校验下释放 busy，异常也被 catch 收口，不可能永久 busy。
- 收件箱与同步：收件箱首批/增量/翻页/ACK 串行化（`_inboxBusy`+读代次）；ACK 回包先按账号/榜单代次与清理状态对账页面级已读（`_invalidateStateReads()+refreshState()`，即使抽屉已关闭/回赠仍执行），抽屉内容更新才受 `_inboxGen`/`inboxSheet` 归属检查；`sync.pendingWrite` 改为待补推计数，同步轮次开始时消费、清理中止/失败时回补、清理挂起/未登录保留不丢，`sync.onSyncDone` 通知后 `_needBoardAfterSync` 保持到 `refreshBoardQuiet()` 成功且期间无新同步通知才清除（轮询成功也会继续补拉；`_applyLegacyBoardResult` 首屏后同样调度）；`friends.wxml` 榜单 `wx:key` 改为 `memberId`。
- 轮询：`pollBase()` 空闲 20s、送签浮层 8s、收件箱 30s（收件箱明细仍 10s 增量）；`refreshRemind` 成功缓存 60s（`invalidateBoard` 清 `_remindAt`）。
- 验证：`laleme-server` `npm test` 共 8 个测试文件 194 项全过（其中新增 `test/pkview.test.js` 36 项：接口契约/字段白名单/排名一致/固定东八区边界与 `profilesOf` 对拍/并列名次/SQL 次数预算/SQLite 第 100 席并发只放行一人；测试时刻全部显式按 UTC+8 构造，`TZ=UTC` 下也通过）；100 人×90 天×每日 1–2 条合成数据（`npm run bench:pk`，`test/bench-pk.mjs`，预热旧 state 稳态）：`17e5604` 基线 board(7)+state(11)=18 条 SQL / 37,001B；新 `view` 7 条 SQL / 24,304B（-34.3%），`cheers/status` 5 条 SQL / 8,950B（较旧 state 11 条 SQL/10,542B 轮询 SQL 与字节均下降）；当前兼容路由 `board`(3)+`state`(11) 14 条 / 37,001B。SQLite 单机在进程内测耗时（无网络 RTT）基线 p50 ≈6.0ms、view ≈7.1ms，本地毫秒级不占优，收益来自 SQL 往返次数、payload 与生产 MySQL 不再逐条拉明细。
- 模拟器：首版实现已验证首屏单请求 `/api/pk/view`、送签计数/额度/冷却、远端入榜轻量 status → 静默补榜、迟到回包被 invalidate 丢弃、退出立即未加入/重新加入、收件箱加载、旧服务端 404 自动降级；CLAUDE 该段为首版记录。**第二次/第三次整改后的客户端回归待开发者工具 automation 授权后补做**（`automation` 客户端调用一直返回 `toolCall:auth pending`）。注意模拟器联调本地服务需临时 `urlCheck:false`，测后恢复 `project.private.config.json` 与原云配置。
- 审查整改（Codex 共三轮，均「需整改」，已按三轮意见完成三轮整改）：
  - 第一轮后：MySQL 命名锁提交顺序、资格/成员同快照、401 清会话、旧回包代次、收件箱 ACK 串行、同步标记绑定轮次、读路径降级统一。
  - 第二轮后：MySQL 命名锁连接销毁与锁名按库隔离、索引并发迁移 `ensureIndex`（不含补列）、401 全路径清榜与失败页重试（删除旧榜恢复分支）、`_invalidateStateReads` 作废写前静默榜读、`refreshBoardQuiet` 返回 Promise 且归属释放 busy、收件箱关闭后 ACK 页面级对账、`pendingWrite` 计数 + `_syncNotifySeq` 成功才清待刷新、新旧协议严格校验与同次降级、测试显式 UTC+8、基准加入 17e5604 基线（7+11=18 SQL / 37,001B）。
  - 第三轮后：`GET_LOCK` 仅明确 0 才算 busy（NULL/缺行/异常销毁连接）、`ensureColumn` 处理多实例补列 1060 竞争、`cloud.js` 自动重登失败保留 `authFail/httpStatus=401` 语义、`invalidateBoard`/回前台同时关闭昵称弹层并清 `_afterProfile`、旧 `/board` 无 serverTime 的未加入先由旧 state 复核资格、迟到 404 不再 `degradeCheers`、`onShow` 重置时间门且首屏被时间门拒绝时进入失败重试、ACK 成功/畸形/失败统一 `_reconcileInboxAfterAck()`（作废在途收件箱读并重取当前抽屉）、同步补拉失败按 3s→60s 退避独立重试（仅榜单兼容模式也可补）、校验补榜单/签成员集合一致 + 唯一本人行 + myRank 一致 + `cheers.members` 非空含本人。
  - **审查状态**：三轮审查均未给出「通过」。剩余未验证/阻塞：MySQL 实库双连接抢位与锁/提交/回滚/解锁故障注入、MySQL 索引/分桶实际执行计划；整改后模拟器回归（开发者工具 `automation` 客户端始终 `toolCall:auth pending`，需用户点击授权）；真机网络 p95/弱网/长轮询退避。`1.25.5` 发布时已随版本提交并上传体验版；**服务端已于 2026-12-30 同步部署到生产**（`/api/pk/view`、`/api/pk/cheers/status` 均返回 200，`records(openid,deleted,ts)` 与 `pk_cheers(receiver_openid,created_at)` 索引已迁移），此前生产停在 12-19 旧代码、新客户端走 404 自动降级。
  - **2026-12-30 生产 PK 榜单为空事故与恢复**：12-30 00:10:46 一条来自开发者工具的 `POST /api/pk/leave`（真实账号）将主账号 `pk_members.active` 由 1 置 0，并在同一事务删除其 29 条 `pk_cheers` 与 `pk_cheer_cursors(acked_seq=14)`；未加入账号请求 `/api/pk/board` 返回 `list:[]`（180B），真机页面表现为空榜。恢复：`<服务器备份路径>/backup-before-pk-restore-<日期>.sql.gz` 全库备份后，按 `binlog.000049` 精确回放 29 条好运签与游标、将成员恢复为 `active=1`；结果 12 名活跃成员、`pk_cheers` 60 条；生产 HTTPS `GET /api/pk/view` 验证 `joined:true,count:12,list:12,myRank:1`、`cheers.members=12`。教训：联调/测试不得命中生产账号的清理路径。
- 未做（P2，按实测决定）：服务端共享榜单快照、条件请求/304、boardVersion、delta。

## 羊年顺顺年报（2026，v1.28.0）

- 首页入口：`pages/index/index.wxml` 标题行内的 `.annual-chip`（旧 `.annual-entry` 大卡片已删除）。**统计周期截止 2026-12-31**：`entryWindow()`/`reportWindow()` 均为 [2026-01-01 00:00, 2027-01-01 00:00) 本地时间（12-31 当天含）；`index.js` 的 `refresh()` 用 `annualReport.canShowEntry(records, registeredAt)`（`hasEligibleRecord` 只扫描已有记录 `timestamp`，命中即停），其中 `registeredAt` 读 `laleme_registered_at`（`app.js::ensureRegisteredAt` 在 onLaunch 回填：优先最早记录时间，其次已有隐私/段位历史存储记为 2026-11，否则取当前时间）；**2027-01-01 及以后首次使用的用户即使补记 2026 记录也不展示入口**。首次载入/读取失败隐藏且不占位（`annualEntry` 默认 false），onShow/保存/同步落地后沿用现有 `refresh()` 重算。样式（2026-12-31 起醒目升级）：深枣红渐变红金胶囊 `#a6432f → #7b2a21` + 金边 + `2026` 金标 + 46rpx 羊角便便 + 呼吸金晕 `annualChipGlow`，高 72rpx 落在 68rpx 标题行高内不增纵向预算，不依赖主题窗口。
- 年报页 `pages/annual/annual`（`navigationStyle:custom`，`app.json` 已注册）：状态机 consent → loading → report(stage 0..3) → share，另有 declined/empty/error。**onLoad/onShow 不读记录**；只有点「同意并生成」（`onAgree`）后经 240ms 定时器才 `store.list()`，`_genToken` + `_generating` 防重复/离开丢弃；`onRetry` 仅用于已授权后的读失败重试。暂不生成/返回/离开不触发读取与汇总。统计窗口是完整 2026 自然年 [2026-01-01, 2027-01-01)，含 12 月 31 日；按本地自然日去重计有记录天数、连续天数按相邻日历日、时段 00-05/06-11/12-17/18-23、并列取稳定先出现者。空记录显示 empty 可回首页。**月历只展示上线后日期**：小程序 2026 年 11 月上线，`annual-report.js` 的 `LAUNCH_MONTH=10`（0 基）/`CALENDAR_START_MONTH=11`，`monthCalendar` 只生成 11、12 月，`report.months` 固定 2 项；页面 `.annual-months` 改 2 列大格（`.annual-days` 252rpx、`.annual-day` 24rpx），文案改为「上线以来记录」「上线以来 X% 的记录…」「上线以来最长连续记录」「仅展示上线后的 11–12 月」。
- 分享卡末页提供「回到首页」按钮（`goHome` 统一 `wx.switchTab('/pages/index/index')` 回 Tab 首页，失败回退 reLaunch，不依赖上一页来源）；顶部返回仍按 分享卡→第 4 屏→…→首页 逐级返回。
- 分享海报「羊年顺顺 · 新年海报」（v1.28.0 起为三风格，1080×1440 3:4；替代 v1.26.0 单套红金版，v1.25.5 九宫格更早废弃）：`utils/annual-poster.js` 的 `buildPosterLayout(publicModel, themeKey)` 输出布局 `version:3`；`POSTER_STYLES` 为页面风格卡与布局的共用配置（key/label/scene/icon/swatch/desc）：①`morning` **顺风封面**（朋友圈，红金满版中轴：纵向渐变 `#792A21→#963B31` + 两侧压暗 + 中央暖光 + 点阵 + 细金框；眉题「2026 · 我的顺风年报」；称号宋体 122/900 字距 −1 maxW 888；宣言 maxW 864；光圈中心 (540,645)；两颗四角星；素材盒 (324,432,432)；铭牌中心 x=540 顶 864；祝福「2027，愿你一路顺风。」；码卡「你是哪只顺顺羊？」/「来「拉了么」记下每一次。」）②`streak` **顺顺寄语**（送好友，暖白信笺左右分栏：外底 `#F3E6D8`、信笺 `(56,148,968,870)` `#FFF9F1` 带投影、左上信封折线、右上朱印「顺」、素材盒 (92,462,366)、左侧铭牌中心 x=275 顶 832、右侧左对齐称号宋体 76/700 maxW 478、宣言、两行祝福「2027，愿你每天」「都顺一点。」、码卡「把顺顺带回家」/「来「拉了么」记录日常。」）③`month` **新年盖章**（家庭群，暖杏 `#F5E3C4` 平涂：横排称号黑体 104/800 maxW 896、眉题「给 2026 盖个章」、静态 7×4 盖章格 `(92,482,438,260)` 含唯一朱红「顺」章格与「2026 → 2027」、素材盒 (585,432,390)、铭牌中心 x=780 顶 832、祝福「2027，愿日子顺顺当当。」、码卡「一起盖个顺顺章」/「来「拉了么」记下日常。」）。三款共用扫码区：卡片 `(56,1056,968,328)` r24，白底码块 `(716,1076,288,288)` r12 + 官方码 `(736,1096,248,248)`（四周各留 20px），码卡文字 x=96 最大宽 580、基线 1166/1226/1300，CTA「微信长按识别 →」；铭牌 56px 高/r28/3px 奶白描边/每侧 24px 内边距，内芯渐变向白色提亮（`badgeBox.topTint=0.6 / bottomTint=0.4`）、文字取段位 ink 与 `[34,20,14]` 混合 78%，8 档与降级铭牌在渐变全程对比度 ≥ 4.5:1（实测最低 ≈5.7:1，测试断言）；未定级铭牌简化为「段位 · 未定级」，已定级「段位 · {name}」；次数开启在祝福下追加次数节点（morning x540 y1024 / streak x486 y774 / month x92 y1016），关闭直接省略且不移动其他元素；段位只从 `publicModel.rankKey` 读取（旧第三参忽略），8 档色值与装饰原语（ellipse/arc/line/sparkle/star5/poly）按每个风格素材盒缩放 `makeXf`。布局输出 `{version:3,width,height,previewWidthRpx,previewHeightRpx,themeKey,styleKey,style,rankKey,rank,palette,background,pattern,paper,decorBack,frame,divider,halo,stars,logo,texts,card,qr,ctaArrow,badgeBox:{cx,y,...},mascot,fallbackTier,images}`（frame/divider/halo/paper/glow 可为 null；`texts[].group` = header/top/decor/post/card）。`utils/annual-poster-draw.js` 的 `drawPoster(ctx, layout, images, options)` 数据驱动：背景（cover/solid）→ 点阵 → 信笺 → `decorBack`（折线 `polyline`、朱印/盖章格 `roundRect`）→ 边框 → 光圈 → 星 → 品牌栏 → top 文字 → decor 文字 → 便便 → 表情/段位装饰 → 铭牌（`badgeBox.cx` 轴）→ post 文字 → 卡片/二维码。便便重着色改为在透明局部缓冲（`options.createBuffer(w,h)` 由页面 `_createPosterBuffer` 用 `wx.createOffscreenCanvas({type:'2d'})` 提供，缓冲尺寸为 `mascot.x/y/w/h` 取整覆盖素材绘制矩形）里画入吉祥物后按色相 14–27°、饱和度 >0.22、亮度常数 0.35686/0.44706 映射段位 top→bottom（不再从合成画布取样，纸色/盖章格不会误入筛选），再带投影整块合回主画布；缓冲创建/取像素/合回失败时降级为原色便便 + `fallbackTier` 同系铭牌与表情 + 真实段位文字（`pickPaint`）；`buildEllipsePath` 保留无 `ctx.ellipse` 时的缩放圆弧兜底；文字仍用 `resolveText` 降到 `minSize` 再横向压缩兜底。
- 预览/导出同源：`annualPoster` 模板显示 `<image class="annual-poster-img" src="{{src}}" mode="aspectFit" data-slot data-src bindload="onPreviewImageLoad" binderror="onPreviewImageError" show-menu-by-longpress="{{slot === 'share' && canLongPress}}" />`（report 槽恒为 false），`ariaLabel` 含风格/称号/长按说明；`wx:elif="{{error}}"` 占位可点 `onRetryPreview`，`wx:else` 为不可点的「正在生成海报…」。`PreviewReady` 仅在 `<image bindload>` 且 `dataset.src === data[slot+'Preview']` 时置 true；分享槽另要求 `_sharePreviewKey === _layoutKey(_shareLayout)`、`_sharePreviewPath === src`、`_previewWanted.share === key` 才把 `shareLongPress` 置 true；任何切换/清空/失败/换图先置 false（关闭次数后旧图立即失去长按入口）。`_armPreviewLoadTimer` 4s 守卫，`_failPreview` 清匹配缓存并递增 token；`_layoutKey` 含 version/themeKey/rankKey/文案节点（次数节点参与），`_previewCache` 命中复用、`_previewPending` 合并同布局在途请求、`_renderCard` 串行队列并按 `_previewWanted` 跳过过期任务；`_drawCard` 重置 1080×1440 画布（`.annual-canvas` CSS 1080px×1440px）后调 `posterDraw.drawPoster(..., {createBuffer})`。预览与保存是同一张 1080×1440 PNG，WXML 不参与文字排版；第 4 屏始终用无次数模型 `_reportLayout`。
- 保存与并发：`_exportCard(layout)` 按 `layout.images` 预加载 mascot/logo/qr 三张素材（`_loadCanvasImage` 8s 超时；失败映射 asset_qr→「小程序码未加载，请重试。」、其余→「海报素材加载失败，请重试。」），`_queryCanvas` 5s 超时（canvas_timeout）、`canvasToTempFilePath` 10s 超时（export_timeout）均映射「海报生成超时，请重试。」；每张海报从干净 1080×1440 画布重绘并原尺寸输出。**分享页三风格改版（v1.28.0，2026-12-31）**：状态机新增分享页三卡选择——首次进入新报告选 `morning`、次数关；`_openShare` 复用当前 `_themeKey/_includeCount`（同一次报告返回再进入保留；重新生成年报 `_applyReport` 重置 morning + 关闭）。`onPickTheme` 重复点已选项直接 return（保持图片与加载计时）；切换风格/开关次数立即清 `_sharePreviewKey/_sharePreviewPath`、置 `shareLongPress=false`、同尺寸占位，只认最新 token；`onToggleCount` 不重建第 4 屏模型。生成中/解码中提示块原位显示「正在生成海报…」/「正在加载预览…」；就绪恢复两行「✦ 长按海报分享 / 转发给朋友，或保存到相册后发朋友圈」；失败态提示块原位显示「海报没有生成成功」+ 深枣红实底暖白字「重试生成」按钮，占位同时显示具体原因，按钮与占位均走 `onRetryPreview`（仅失败态有效，清缓存重绘），选择与开关保留。分享入口仅为微信图片长按菜单（不调用 `wx.saveImageToPhotosAlbum`、不弹相册授权、无原生转发按钮/复制文案）；`onLoad/onShow/_hideNativeShare` 持续隐藏原生转发；第 4 屏按钮「选风格并分享」、引导语「选一张海报，把新年祝福送出去。」。**一屏尺寸实测预算**：`.annual-page-poster` 固定左右边距 16px（appbar 同步 -16px）；一屏模式 `.annual-page-fixed` 为 100vh（overflow:hidden 仅在预算内兜底），`.annual-screen` 上下 8px + 底部安全区；`_windowInfo()` 用 `windowHeight/screenHeight/safeArea.bottom` 计算 `safeBottom = screenHeight − safeArea.bottom`；`_layoutShare()` 实测 `#shareHead/#shareHint/#shareStyles/#shareFoot/#annualAppbar`，导航占用取页面坐标 `_navBottom(bar) = data.navTop + bar.height`（不用随滚动变化的视口坐标 `bar.bottom`）；`可用高 = wh − _navBottom − 上下内边距(16) − safeBottom − 实测区块和 − 4×间距(8px，紧凑 6px) − 4px`，`_fitPosterBox(availH, ww−32)`：`可用高 ≥ 140` 时 `W=floor(min(ww−32, 370, 可用高×3/4))`、`H=floor(W×4/3)`（不再强制最小宽高）；`可用高 < 140` 时切为可滚动页（`shareScroll/reportScroll=true`，移除 `annual-page-fixed` 类，海报 `W=min(ww−32,370)`），保证内容不被裁切；测量不可用（节点查询失败、任一参与预算节点高度为 0/非有限数或窗口高无效）时也保留可滚动布局（`_heightsOk(res, 5)` 逐一校验分享页 head/hint/styles/foot/appbar 或第 4 屏 progress/head/chips/actions/appbar；`_fallbackPosterSize` 返回 `scroll:true` 全宽海报）；紧凑态顺序：常规预算一屏不足（`box.scroll` 或 `W<260`）时先启用紧凑态（隐藏风格卡图标、间距 6px、提示块最小高 52px）并实测一次，紧凑后仍不足才滚动并自动退出紧凑态；窗口恢复宽敞（一屏且 W≥300）自动退出紧凑态；第 4 屏无紧凑态，空间不足直接滚动；`_layoutReportFinal()` 同法实测 `#reportProgress/#reportHead/#reportChips/#reportActions`（间距 14rpx）；`onResize`、`onShow`（系统字体缩放后回前台）、进入分享、生成/解码/就绪/失败/重试/预览就绪（含第 4 屏）与导出失败回调都调用重测；测量不可用时 `_fallbackPosterSize()` 兜底。分享页规格：标题宋体 24px/700、副标题 13px/400、提示块 `#F3E6D8` 底 `#792A21` 字圆角 12px 最小高 56px、风格卡三等分高 52px（名称 14/700、场景 12px；未选 `#FFFDF8`+1px `#DFD1C3`，选中 `#F3E6D8`+2px `#9D3E31`+右上勾选；小构图图标 halo/letter/stamp）、海报圆角 8px 阴影 `0 4px 14px rgba(96,34,26,.141)`、底栏 14px（开关 36×22 暖灰→枣红、回首页 600，各自 44px 触区）。
- 小程序码：`assets/annual/miniprogram-code.png`（430×430，30,896 B）由生产凭据调微信 `wxa/getwxacodeunlimit` 生成：scene `from=annual`、page `pages/index/index`、`check_path:false`、`env_version:'release'`、width 430；正式扫码落到首页普通链路。年报海报卡片白底码块 288×288 内嵌 248×248（四周留 20px），5:4 海报右下次格内嵌 84×84。
- 5:4 通用分享海报（`utils/share.js`，index/stats/me 三页共用）：v1.27.0 起 `POSTER_VERSION=6`（键含年月、逐格状态 `_`blank/`0`/`t`today/`1`/`2`(>1 金点)、今日、连签、本月天数、徽章；`getPosterImage(stats)` 未命中或无快照一律回退 `/assets/share/cover-5x4.png`；在途绘制以自增 token 校验任务身份，`clearShareState()` 递增 `drawSeq` 作废旧回调；段位页 `onSyncDone` 会刷新 `_shareStats` 并重绘）；500×400 单张九宫格版式不变（padX 10/padY 11/gap 6/tile 156×122/radius 13）：①品牌+标语 ②本月打卡 N 天 ③成就徽章 2×2 ④💩顺顺打卡 ⑤中心利益点「每天 10 秒 / 记下肠道小信号 / 看懂自己的节律」⑥本月日历小块 ⑦连续 N 天 ⑧「连续记录攒段位 / 每年有顺顺年报」⑨小程序码 84px +「微信扫码 · 免费记录」；`loadBadgeImages` 同时预加载徽章与码。
- 验收与证据（v1.28.0 三风格分享页，2026-12-31）：`node tests/annual-poster.test.js` 29/29（含铭牌对比度断言与离屏合成抛错恢复断言）、`node tests/annual-report.test.js` 17/17（三时区 Asia/Shanghai、UTC、America/New_York 均全过）、`tests/audit-fixes.test.js` 31/31、`npm --prefix laleme-server test` 194 项全过。模拟器（iPhone 17 402×874、iPhone 12/13 mini 375×812，112 条记录 / 未定级）：分享页实测海报 334×445 / 295×393，第 4 屏 370×493 / 343×457，两档一屏无滚动、生成中/失败/重试均无溢出；短窗口（假窗口高 430）验证 `shareScroll=true` 可滚动页上滑 63px 后重测仍保持 scroll（不因视口坐标高估而切回一屏被裁切）、恢复真实窗口回到 334×445；第 4 屏假窗口高 470 验证 `reportScroll=true` 且重测仍为 scroll、恢复后 370×493；临界高度按 Codex 场景验证：剩高约 130px → 先进入紧凑态一屏放下（106×141、scroll=false），剩高约 100px → 紧凑后仍不足才滚动（370×493、compact=false）；节点零高度注入：分享页 hint/styles/foot 分别为 0 与第 4 屏 chips/actions 分别为 0 时均落入滚动兜底（370×493、scroll=true），恢复测量后回到 334×445 / 370×493 一屏；分享图 `<image>` 实际节点 aria-label 实测为「分享海报：顺风封面，称号晨间顺风羊，长按海报分享」；三风格 1080×1440 PNG 与 240px 并排对比见 `docs/annual-report/poster-v3-{morning,streak,month,month-count,morning-gold}.png`、`poster-v3-compare-240.png`；页面截图 `15-share-redesign-17-morning.png`、`16-share-redesign-17-streak.png`、`17-share-redesign-17-month.png`、`18-share-redesign-17-month-count.png`、`19/20-share-redesign-mini-{morning,streak}.png`、`21-share-redesign-mini-error.png`、`22/23-share-redesign-stage4-{17,mini}.png`、`24-share-redesign-generating-17.png`、`25-share-redesign-17-gold.png`。已验证：快速 A→B→C 切换（含次数开关）、开→关次数、重复点已选项保持图片与就绪态、生成中返回第 4 屏再进入保留选择、第 4 屏始终无次数模型、旧图在切换后立即失去长按入口、失败注入 `asset_qr` → 重试成功、黄金段位在模拟器经离屏缓冲重着色（暖杏底无杂边，徽章与三颗闪光正确）、相册写入 API 调用数为 0、控制台无报错。未验证（待真机/Codex 验收）：真实微信长按菜单保存/转发/朋友圈选图与接收端扫码落地、Android 宋体回退/离屏 canvas 兼容、系统大字体与胶囊避让实测。
- 历史：v1.25.5 的「我的顺顺盖章卡」九宫格方案（Codex 设计、四轮整改记录）已于 v1.26.0 下线，九宫格相关交付仅保留在 `docs/annual-rank-posters/` 设计稿与 git 历史（`f2ddb73` 等）。

## 邀请来源追踪（v1.28.5）

**目标**：每个新用户首次建档时记录「谁邀请了他 / 从哪个分享入口来」，全部分享入口统一携带，来源不可被后续链接改写或丢失。

### 服务端
- 字段：`users` 增加 `invite_code`（唯一，`i_` + 24 位十六进制，服务端随机生成）、`invited_by`（邀请人 openid）、`invited_at`（毫秒时间戳）、`invite_channel`；新表 `invite_visits (id, ref_code, inviter_openid, visitor_openid, channel, page, created_at)` 记录访问漏斗。SQLite / MySQL 都有建表与迁移（`ensureColumn`/`ensureIndex`，老库自动补列）。
- 邀请码只由服务端生成（`src/invite.js::makeInviteCode`）；`/api/login`、`/api/invite/visit` 只接受 `/^i_[a-f0-9]{24}$/` 且能在 `users.invite_code` 查到；大小写/增删字符一律失效。频道白名单：`home / rank / stats / me / pk / home_timeline / pk_timeline / other`，其他值归一为 `other`；`page` 仅保留 `[a-z0-9_/-]{1,32}`。
- 归属写入在 `db.loginAccount` 同一事务内：**仅当 `users` 无该 openid（首次建档）** 才查邀请码并写 `invited_by/invited_at/invite_channel`；`inviteRef` 等于自己或查无此码则忽略。老账号（包括历史用户）再登录带 ref 不改写、不补归属。并发/邀请码唯一冲突有重试。
- 接口：`POST /api/login` 收 `ref`、`ch`，返回 `inviteCode`；`GET /api/invite/me`（需令牌）取或补发自己的邀请码；`POST /api/invite/visit`（匿名，位于鉴权门之前，按 IP 60 次/分钟限流）记录有效码访问，访客身份只从签名令牌（或测试 debug 头）解析，不信任请求体。
- 注销 `purgeUser`：删除该 openid 的 `invite_visits` 行，并把以他为邀请人的 `users.invited_by/invited_at/invite_channel` 清空，不留已注销账号的 openid 引用。

### 客户端
- `utils/invite.js`：`capture(query,page)` 校验 `ref` 后**首次归属优先**写入 `laleme_invite_ref`（已有待归属记录不覆盖，非法 ref 不落库）；App.onLaunch/onShow 与首页/PK 榜 onLoad 都调用（冷启动、热启动、分享落地均覆盖）；`cloud.login()` 自动带 `ref/ch`，成功后缓存响应 `inviteCode` 并清除暂存，失败保留待重试；`prefetch()` 在已登录但无缓存码时 `GET /api/invite/me`（不额外 wx.login，避免并发）；`reportVisit()` 在同意隐私且云同步开启时上报一次访问（成功标记 `reported`，失败下次重试）。
- 分享路径：统一经 `invite.withRef(path, channel)` 追加 `ref`（有码时）与 `ch`，保留原 query。入口：首页 `share.makeShareInfo(stats,'home')`、首页晋级战报 `'rank'`、段位页 `'stats'`、我的页 `share.makeShareInfo(stats,'me')`、PK 榜 `'pk'`；朋友圈 `onShareTimeline` 返回 `query: invite.timelineQuery('home_timeline' | 'pk_timeline')`。
- 隐私：`utils/constants.js` PRIVACY_TEXT 1.3 说明邀请来源记录（更新/生效日期 2027-01-01）；`PRIVACY_SUMMARY` 第 3 条补充匿名邀请码。**未覆盖**：年报海报长按分享走静态图片+静态小程序码（不经过分享卡片路径，无法带参数）；未登录/明确关闭云同步且无令牌的用户分享时不带 ref（不伪造占位值，待其登录后新分享自带）。

### 查询 SQL（生产 MySQL；`MYSQL_PWD` 等从 `/etc/laleme-server.env` 读取）

```sql
-- 1) 每个被邀请用户由谁邀请（含入口、时间；invited_by 为空的为自然/历史用户）
SELECT u.openid AS invitee_openid, u.nick AS invitee_nick,
       u.invited_by AS inviter_openid, inv.nick AS inviter_nick,
       u.invite_channel, FROM_UNIXTIME(u.invited_at / 1000) AS invited_at
FROM users u LEFT JOIN users inv ON inv.openid = u.invited_by
WHERE u.invited_by IS NOT NULL
ORDER BY u.invited_at DESC;

-- 2) 按邀请人汇总拉新人数
SELECT u.invited_by AS inviter_openid, inv.nick AS inviter_nick,
       COUNT(*) AS invited_users
FROM users u LEFT JOIN users inv ON inv.openid = u.invited_by
WHERE u.invited_by IS NOT NULL
GROUP BY u.invited_by, inv.nick ORDER BY invited_users DESC;

-- 3) 分享访问漏斗（按邀请码 / 入口）
SELECT ref_code, inviter_openid, channel, page,
       COUNT(*) AS visits, COUNT(visitor_openid) AS logged_visits,
       FROM_UNIXTIME(MIN(created_at) / 1000) AS first_at, FROM_UNIXTIME(MAX(created_at) / 1000) AS last_at
FROM invite_visits GROUP BY ref_code, inviter_openid, channel, page ORDER BY visits DESC;

-- 4) 从访问到注册：某码带来的访问数 vs 注册归属数
SELECT v.ref_code, COUNT(*) AS visits
FROM invite_visits v GROUP BY v.ref_code ORDER BY visits DESC;
SELECT inv.invite_code AS ref_code, COUNT(*) AS registered
FROM users u JOIN users inv ON inv.openid = u.invited_by
GROUP BY inv.invite_code;
```

验证：`laleme-server/test/invite.test.js`（26 项：邀请码格式/权限/首次建档归属/不可改写/非法与篡改 ref 忽略/非法频道归一/访问日志/唯一约束/按邀请人反查）；`tests/invite.test.js`（16 项：客户端校验、withRef/timelineQuery、首次归属不覆盖、访问上报去重与失败重试、登录带 ref 且失败保留、prefetch）；`migrate.test.js` 增加老 users 表补列、补发邀请码、不追溯归属。

---

## 好运签历史保留与已读回看（v1.28.7）

**目标**：PK 榜的好运签是「对方递来的祝福」长期资产——换设备、退出 PK 再重新加入都不丢；已读只改变未读角标，不隐藏历史。

### 服务端
- `pk_cheers` 不再随 7 天清理或退榜删除：`squat.js::cleanup()` 只清理过期场次/配额/额度/计数，不删 `pk_cheers`；`db.pkLeave` 只把 `pk_members.active=0` 并结束在线场次，`pk_cheers` 与 `pk_cheer_cursors` 原样保留；只有注销 `purgeUser` 才物理删除。
- 计数口径：`unreadCountQ` = `receiver_seq > acked_seq` 的全部历史；`receivedCountQ` = 该用户历史累计收到的签总数（不设时间窗、不受已读影响）；`state()` / `cheersStatus()` 的 `receivedCount` 均改为历史累计；`wallOf()` 仍是单场次 7 天墙（只在活跃会话内用）。
- `GET /api/pk/squat/cheers/inbox`：新路径 `?order=desc&limit=1..50[&beforeSeq=]`，按 `receiver_seq DESC` 取，返回 `{order:'desc', ackedSeq, unreadCount, receivedCount, items:[{id,seq,sessionId,senderMemberId,nick,tierLevel,code,createdAt,unread}], hasMore, nextBeforeSeq}`；`beforeSeq` 为当前已加载最早一条的 `seq`。不传 `order` 且不传 `beforeSeq` 时走旧 `afterSeq` 升序路径，兼容旧客户端。路由 `src/index.js` 已透传 `order` 与 `beforeSeq`。
- 测试：`laleme-server/test/squat.test.js` 覆盖「超过 7 天仍保留 + 累计 receivedCount」「退榜后重新加入历史签/已读状态/数字恢复」「退榜后重入榜单数量仍为历史累计」「注销才清空」。

### 客户端
- `utils/squat.js`：`fetchInboxHistory(beforeSeq, limit, opts)` 请求 `?order=desc&limit=…[&beforeSeq=…]`；`agoText` 超过 1 天显示「N 天前」，更早显示日期。
- `pages/friends/friends.js`：`openInbox` 重置 `inboxHasItems`；`loadInboxFirst` 拉最新 30 条 `replace`；`applyInbox(res, mode)` 支持 `'replace' | 'older' | 'newer'`（旧 `true` 等同 older），按 `id` 去重、按 `seq` 倒序，并按 `max(_inboxAcked, res.ackedSeq)` 逐条重算 `unread`；`canAck = unread > 0 && topSeq > acked`，`inboxAckSeq = topSeq`；`onInboxMore` 用最后一条（最早）`seq` 作为 `beforeSeq` 取更早 30 条 `'older'` 追加；`scheduleInboxPoll` 每 10 秒拉最新 20 条 `'newer'` 合入顶部并保留已加载的更早分页；`onInboxAck` 成功后仅本地重标 `unread`，不清空列表，随后 `_reconcileInboxAfterAck` 重新对账；`_applyInboxEmpty` 保留已加载分页与 `inboxHasItems`。
- `pages/friends/friends.wxml`：本人行尾签 class 加 `is-read`（`inboxUnread == 0 && receivedCount > 0`）；收件箱列表项未读加 `is-unread` 与红色「新」徽标；`scroll-view` 加 `bindscrolltolower="onInboxMore" lower-threshold="160"`；底部「下拉查看更早的签」仍可点；空态与「本页标为已读」按钮用显式布尔 `inboxHasItems`（**WXML 里 `arr.length` 在该运行环境取不到值，禁止在模板中依赖 `.length`**）；说明文案更新为「时间从近到远；点『标为已读』后签会变灰，历史仍可继续回看」。
- `pages/friends/friends.wxss`：`.rank-sign-own.is-read` 把签底改 `--fill-2`、字改 `--label-2`（灰签）；`.inbox-item.is-unread .inbox-title` 加粗；`.inbox-new` 红底白字；`.inbox-list` 固定 `height: 640rpx` 使 `scroll-view` 真正可滚动、底部按钮不被挤出（此前 `max-height: 46vh` 在 scroll-view 上不生效，且 `vh` 在模拟器与屏幕高度不一致会顶掉按钮）；`.inbox-head/.inbox-hint/.inbox-sheet .sheet-btn` 统一 `flex: none`。
- 隐私条款（`utils/constants.js`）同步：好运签与已读状态长期保留，退出 PK 榜、关闭云同步或换设备后重新加入仍可查看；关闭云同步条目补充历史好运签保留在账号下。

## 十一、敏感信息与脱敏红线

仓库是 **public**，所有内容永久可见（包括历史提交）。以下信息**一律不得入库**：

- 服务器公网 IP、内网拓扑、SSH 登录命令/私钥文件名、`ssh-ed25519 AAAA…` 公钥与主机名
- 任何密码、密钥、Token、Webhook key、AppSecret、数据库连接串、备份文件名/服务器目录细节
- 真实 openid、手机号、邮箱、用户数据

写法约定：文档与脚本用占位符——`<SERVER_IP>`、`<DEPLOY_KEY>`（如 `~/.ssh/<DEPLOY_KEY>`）、`<API_DOMAIN>`、`<TOKEN>`、`<APP_DIR>`、`<BACKUP_DIR>`、`<ALERT_ENV>`；真实值只放部署机 `/etc/laleme-*.env`、`~/.ssh/` 与密码管理器。

唯一例外是**运行时必需的公开 API 端点**：`laleme-miniprogram/utils/cloud.js` 的 `DEFAULTS.baseUrl`、`laleme-server/deploy/nginx-laleme.conf`、`laleme-server/deploy/healthcheck.sh` 中的域名（小程序包与证书透明日志本就会公开该域名）；不得在该例外之外写入 IP、其他域名或任何凭据。

**提交前守卫**：`scripts/secret-guard.py` 扫描暂存区/已跟踪文件，命中公网 IPv4、私钥块、SSH 公钥、AKIA/ghp_/JWT、企业微信 webhook 真实 key、真实 secret 赋值即拦截。启用一次即可（新克隆也要执行）：

```bash
git config core.hooksPath .githooks
```

`.githooks/pre-commit`（暂存区）与 `.githooks/pre-push`（已提交树）自动调用；**禁止用 `--no-verify` 绕过**。若确需在文档里举例，用上述占位符。历史已于 2026-12-31 重写以清除旧 IP/SSH 信息，旧 commit 号作废；如再发现遗漏，先改当前文件再 `git filter-branch` 重写并强推。

---

## 十二、给下一个 AI 的三句话

1. **先读 `app.wxss` 的变量表**，再动手改样式——这个项目的视觉一致性靠令牌维持，硬编码一个色值就会破坏它。
2. **改首页前先数一遍高度**，那是全项目最紧的一屏。
3. **每次改完都截图看**，不要相信"逻辑上应该没问题"——前面十来轮需求里，绝大多数问题都是靠截图发现的。
