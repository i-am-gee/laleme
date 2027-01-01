const { pad2 } = require('../../utils/constants.js');
const { createRecordStore, normalizeImportRow, recordSignature } = require('../../utils/record-store.js');
const { buildCsv, parseCsv } = require('../../utils/csv.js');
const haptics = require('../../utils/haptics.js');
const share = require('../../utils/share.js');
const rank = require('../../utils/rank.js');
const theme = require('../../utils/theme.js');
const cloud = require('../../utils/cloud.js');
const timer = require('../../utils/timer.js');
const privacyPopup = require('../../utils/privacy-popup.js');

const store = createRecordStore();

// 导入签名/归一化与落库共用 record-store 的同一套规则：预览判定为「新增」的行落库时一定可写、签名一致
function rowSig(r) {
    return recordSignature(r);
}

// 新增记录在写后同步时是否真的会上传：统一按同步资格判断（开启中/已开启且无清空封锁与挂起清理）
function syncWillUpload() {
    try {
        if (cloud.isEnabling()) {
            return true;
        }
        const cfg = cloud.readConfig();
        if (!cloud.isSyncOn(cfg) || !cfg.token) {
            return false;
        }
        if (require('../../utils/sync.js').isLocalCleared()) {
            return false;
        }
        if (require('../../utils/squat.js').hasPendingCleanup()) {
            return false;
        }
        return true;
    } catch (e) {
        return false;
    }
}

const CLEANUP_LABEL = {
    leave: '退出 PK 榜',
    cloud_off: '关闭云同步',
    purge: '删除云端数据',
};

const def = {
    data: Object.assign({}, privacyPopup.data, {
        xmas: false,
        cloudOn: false,
        cloudEver: false,
        cleanupPending: false,
        cleanupText: '',
        total: 0,
        pasteText: '',
        pasteOpen: false,
        status: '',
        statusType: 'info', // info | ok | warn
        resultShow: false,
        resultTotal: 0,
        resultAdded: 0,
        resultSkipped: 0,
        resultInvalid: 0,
        resultFailed: 0,
        resultShare: '',
    }),

    onLoad() {
        this._importing = false;
        this._clearing = false;
        this._clipBusy = false;
        const that = this;
        try {
            require('../../utils/squat.js').setCleanupListener(function () {
                that.onShow();
            });
        } catch (e) {
            // 忽略
        }
    },

    onShow() {
        this.setData({ xmas: theme.enabled() });
        this.refresh();
        this.refreshCloud();
    },

    // 云同步状态（默认开启；待确认/已开启/已关闭/关闭待确认）
    refreshCloud() {
        const sut = cloud.syncState();
        const squatUtil = require('../../utils/squat.js');
        let kind = '';
        try {
            kind = squatUtil.pendingCleanupKind ? squatUtil.pendingCleanupKind() : '';
        } catch (e) {
            kind = '';
        }
        this.setData({
            cloudOn: syncWillUpload(),
            // 曾经上过云（还有 token 或有过同步记录）：即使关了同步也要留删除入口
            cloudEver: sut.hasCloudData,
            cleanupPending: sut.pendingCleanup,
            cleanupText: kind && CLEANUP_LABEL[kind] ? CLEANUP_LABEL[kind] : '',
        });
    },

    // 重新推进未完成的云端清理任务（退出 PK / 关闭云同步 / 删除云端数据）
    retryCleanup() {
        const that = this;
        haptics.tap();
        wx.showLoading({ title: '处理中' });
        require('../../utils/squat.js').retryPendingCleanup().then(function (ok) {
            wx.hideLoading();
            that.refreshCloud();
            wx.showToast({ title: ok ? '已完成' : '仍未完成，联网后会自动重试', icon: 'none' });
            that.refresh();
        }).catch(function () {
            wx.hideLoading();
            that.refreshCloud();
            wx.showToast({ title: '仍未完成，联网后会自动重试', icon: 'none' });
        });
    },

    // 删除云端数据：只清服务器上的副本，本机记录保留；走持久清理任务，失败可前台自动重试
    purgeCloud() {
        const that = this;
        wx.showModal({
            title: '删除云端数据',
            content: '服务器上的记录、PK 榜成员身份、收到的好运签、提醒额度都会被删除，且无法恢复。本机记录不受影响。',
            confirmText: '删除',
            confirmColor: '#ff3b30',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '删除中' });
                const squatUtil = require('../../utils/squat.js');
                squatUtil.purgeAccount()
                    .then(function () {
                        wx.hideLoading();
                        that.refreshCloud();
                        wx.showToast({ title: '云端数据已删除', icon: 'success' });
                    })
                    .catch(function (err) {
                        wx.hideLoading();
                        const pending = squatUtil.hasPendingCleanup();
                        that.refreshCloud();
                        wx.showToast({
                            title: pending ? '删除待确认，联网后自动完成' : ((err && err.message) || '删除失败'),
                            icon: 'none',
                            duration: 2400,
                        });
                    });
            },
        });
    },

    onUnload() {
        privacyPopup.onPageUnload(this);
        try {
            require('../../utils/squat.js').setCleanupListener(null);
        } catch (e) {
            // 忽略
        }
    },

    onSyncDone() {
        this.refresh();
    },

    refresh() {
        const that = this;
        store.list().then(function (res) {
            that.setData({ total: (res.data || []).length });
        });
    },

    setStatus(text, type) {
        this.setData({ status: text, statusType: type || 'info' });
    },

    /* -------- 导出 -------- */
    exportFile() {
        haptics.tap();
        store.list().then(function (res) {
            if (res.error || !res.data.length) {
                wx.showToast({ title: '暂无数据可导出', icon: 'none' });
                return;
            }
            const csv = buildCsv(res.data, share.shareMeta());
            const now = new Date();
            const name = 'laleme-' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + '.csv';
            const path = wx.env.USER_DATA_PATH + '/' + name;
            try {
                wx.getFileSystemManager().writeFileSync(path, csv, 'utf8');
            } catch (e) {
                wx.showToast({ title: '写入文件失败', icon: 'none' });
                return;
            }
            wx.shareFileMessage({
                filePath: path,
                fileName: name,
                fail: function () {
                    wx.setClipboardData({
                        data: csv,
                        success: function () {
                            wx.showToast({ title: '已复制 CSV 到剪贴板', icon: 'none' });
                        },
                    });
                },
            });
        });
    },

    copyCsv() {
        haptics.tap();
        store.list().then(function (res) {
            if (res.error || !res.data.length) {
                wx.showToast({ title: '暂无数据可导出', icon: 'none' });
                return;
            }
            wx.setClipboardData({
                data: buildCsv(res.data, share.shareMeta()),
                success: function () {
                    wx.showToast({ title: '已复制，可发送到电脑保存', icon: 'none' });
                },
            });
        });
    },

    /* -------- 导入 -------- */
    importClipboard() {
        const that = this;
        if (this._importing || this._clipBusy) {
            return;
        }
        this._clipBusy = true;
        haptics.tap();
        wx.getClipboardData({
            success: function (res) {
                that._clipBusy = false;
                const text = String(res.data || '');
                if (!text.trim()) {
                    that.setStatus('剪贴板是空的。先在电脑上复制 CSV 内容，或从微信里复制这一份备份。', 'warn');
                    return;
                }
                that.importText(text, '剪贴板');
            },
            fail: function (err) {
                that._clipBusy = false;
                that.setStatus('读取剪贴板失败：' + ((err && err.errMsg) || '未知错误'), 'warn');
            },
        });
    },

    onPasteInput(event) {
        this.setData({ pasteText: event.detail.value });
    },

    togglePaste() {
        haptics.light();
        this.setData({ pasteOpen: !this.data.pasteOpen });
    },

    closeResult() {
        haptics.tap();
        this.setData({ resultShow: false });
    },

    noop() {},

    importPasted() {
        if (this._importing) {
            return;
        }
        haptics.tap();
        const text = (this.data.pasteText || '').trim();
        if (!text) {
            this.setStatus('粘贴框是空的，先把 CSV 内容粘进来。', 'warn');
            return;
        }
        this.importText(text, '粘贴内容');
    },

    // 分享进度随备份一起恢复：合并语义，取本地与备份的较大值，不降级
    applyShareMeta(meta) {
        if (!meta || (!meta.shareCount && !meta.shareBadge)) {
            return '';
        }
        const cur = share.shareMeta();
        const count = Math.max(cur.shareCount, meta.shareCount || 0);
        const badge = cur.shareBadge || !!meta.shareBadge;
        if (count === cur.shareCount && badge === cur.shareBadge) {
            return '';
        }
        share.setShareState(count, badge);
        if (badge && !cur.shareBadge) {
            return '「大屎官」称号已一并恢复';
        }
        return '分享进度已一并恢复';
    },

    // 统一导入入口：解析 → 比对差异 → 用户确认 → 才真正写入
    // 确认与写入期间锁住重复提交（_importing），避免连点弹出多个确认框或重复写入
    importText(text, sourceLabel) {
        const that = this;
        if (this._importing) {
            return;
        }
        const parsed = parseCsv(text);
        const meta = parsed.meta;
        // 预览即按落库同一归一化规则过滤：无法落库的行直接计入无效，避免「预览新增、落库失败/新增集合不一致」反复确认
        const rows = [];
        let dropped = 0;
        (parsed.rows || []).forEach(function (r) {
            const normalized = normalizeImportRow(r);
            if (normalized) {
                rows.push(normalized);
            } else {
                dropped += 1;
            }
        });
        const invalid = (Number(parsed.invalidCount) || 0) + dropped;
        if (!rows.length && !invalid && !meta.shareCount && !meta.shareBadge) {
            this.setStatus('没识别到有效记录：首行应为「时间,时长(分钟),布里斯托类型,感觉」，每行一条。', 'warn');
            return;
        }
        if (!rows.length && invalid && !meta.shareCount && !meta.shareBadge) {
            this.setStatus('没识别到有效记录：有 ' + invalid + ' 行日期或时长不合法、格式不完整，已忽略。请检查后重试。', 'warn');
            return;
        }
        this._importing = true;
        store.list().then(function (cur) {
            if (cur.error) {
                that._importing = false;
                that.setStatus('读取本机记录失败，请重试。', 'warn');
                return;
            }
            // 已存在记录按「完整字段签名」计数：同签名的备份行按出现次数依次匹配
            const bag = {};
            (cur.data || []).forEach(function (r) {
                const sig = rowSig(r);
                bag[sig] = (bag[sig] || 0) + 1;
            });

            // 先把差异算清楚，一个字都没写
            const fresh = [];
            let dup = 0;
            rows.forEach(function (row) {
                const sig = rowSig(row);
                if (bag[sig] > 0) {
                    bag[sig] -= 1;
                    dup += 1;
                    return;
                }
                fresh.push(row);
            });

            const curMeta = share.shareMeta();
            const nextCount = Math.max(curMeta.shareCount, meta.shareCount || 0);
            const nextBadge = curMeta.shareBadge || !!meta.shareBadge;
            const shareChanged = (nextBadge && !curMeta.shareBadge) || nextCount > curMeta.shareCount;

            // 没有任何新增记录、也没有分享进度变化：不弹确认框，直接告知无需导入
            if (!fresh.length && !shareChanged) {
                that._importing = false;
                let sameMsg = '这份备份与现有数据完全一致，没有需要导入的内容。';
                if (dup) {
                    sameMsg += '（已跳过 ' + dup + ' 条重复记录';
                    sameMsg += invalid ? '，另忽略 ' + invalid + ' 行格式无效记录）' : '）';
                } else if (invalid) {
                    sameMsg += '（已忽略 ' + invalid + ' 行格式无效记录）';
                }
                that.setStatus(sameMsg, 'info');
                return;
            }

            const parts = [];
            if (fresh.length) {
                parts.push('新增 ' + fresh.length + ' 条记录');
            }
            if (dup) {
                parts.push('跳过 ' + dup + ' 条重复记录');
            }
            if (invalid) {
                parts.push('忽略 ' + invalid + ' 行格式不完整的记录');
            }
            if (nextBadge && !curMeta.shareBadge) {
                parts.push('恢复「黄金大屎官」称号');
            } else if (nextCount > curMeta.shareCount) {
                parts.push('分享进度 ' + curMeta.shareCount + ' → ' + nextCount + ' 次');
            }

            const willUpload = syncWillUpload();
            const confirmed = {
                addedSigs: fresh.map(rowSig),
                shareCount: curMeta.shareCount,
                shareBadge: !!curMeta.shareBadge,
                willUpload: willUpload,
            };
            const syncNote = fresh.length
                ? (willUpload ? '新增记录会同步到云端备份。' : '新增记录只保存在本机。')
                : '';
            wx.showModal({
                title: '确认导入',
                // showModal 的 content 不吃换行，改用分号把差异串成一句
                content: parts.join('；') + '。' + syncNote + '导入后不可撤销，确定继续？',
                confirmText: '导入',
                cancelText: '再看看',
                success(res) {
                    if (!res.confirm) {
                        that._importing = false;
                        that.setStatus('已取消，数据没有变化。', 'info');
                        return;
                    }
                    // 提交时在存储层同一同步片段内核对：实际新增集合（含确认期同步删除导致的未披露新增）、分享进度与同步资格
                    // 任一超出确认范围则拒绝写入并重新导入流程（重新列差异与云端去向，让用户再次确认）
                    const expect = {
                        addedSigs: confirmed.addedSigs,
                        isCurrent: function () {
                            const cm = share.shareMeta();
                            if (cm.shareCount !== confirmed.shareCount || !!cm.shareBadge !== confirmed.shareBadge) {
                                return false;
                            }
                            return syncWillUpload() === confirmed.willUpload;
                        },
                    };
                    that.doImport(rows, invalid, meta, expect, text, sourceLabel);
                },
                fail() {
                    that._importing = false;
                    that.setStatus('确认框没有打开，请重试。', 'warn');
                },
            });
        }, function () {
            that._importing = false;
            that.setStatus('读取本机记录失败，请重试。', 'warn');
        });
    },

    // 用户确认后才落地：对最新库重新按全字段签名判重并一次性写入（确认期间同步合入的相同记录不会重复写入）；
    // 写入成功后才合并分享进度并触发同步；分享进度写入异常也解除导入锁并如实报告已完成的部分
    doImport(rows, invalid, meta, expect, text, sourceLabel) {
        const that = this;
        store.mergeMany(rows, expect).then(function (r) {
            if (r.error) {
                // 写盘失败：不报成功、不合并分享进度、不触发同步
                that._importing = false;
                that.setStatus('导入失败：本机存储写入失败，请重试。', 'warn');
                wx.showToast({ title: '导入失败，请重试', icon: 'none' });
                return;
            }
            if (r.data && r.data.stale) {
                // 确认后数据/资格发生变化：不写入，重新走导入流程展示最新差异与去向
                that._importing = false;
                that.importText(text, sourceLabel);
                return;
            }
            const added = (r.data && r.data.added) || 0;
            const skipped = (r.data && r.data.skipped) || 0;
            const failed = (r.data && r.data.failed) || 0;
            let shareNote = '';
            let shareFailed = false;
            try {
                shareNote = that.applyShareMeta(meta);
            } catch (e) {
                shareFailed = true;
                shareNote = added > 0 || skipped > 0
                    ? '记录已处理，但分享进度未能恢复，请重新导入备份重试。'
                    : '分享进度未能恢复，请重新导入备份重试。';
            }
            that._importing = false;
            if (added > 0) {
                haptics.tap && haptics.tap();
                try {
                    require('../../utils/sync.js').syncAfterWrite().catch(function () {});
                } catch (e) {
                    // 同步触发失败不影响已落库结果
                }
            }
            that.setData({
                pasteText: '',
                status: shareFailed ? shareNote : '',
                statusType: shareFailed ? 'warn' : 'info',
                resultShow: true,
                resultTotal: rows.length,
                resultAdded: added,
                resultSkipped: skipped,
                resultInvalid: invalid || 0,
                resultFailed: failed || 0,
                resultShare: shareNote,
            });
            that.refresh();
        }, function () {
            that._importing = false;
            that.setStatus('导入失败：本机存储写入失败，请重试。', 'warn');
            wx.showToast({ title: '导入失败，请重试', icon: 'none' });
        });
    },

    /* -------- 危险操作 -------- */
    clearAll() {
        const that = this;
        if (this._clearing) {
            return;
        }
        const meta = share.shareMeta();
        const hasShare = meta.shareCount > 0 || !!meta.shareBadge;
        let hasTimer = false;
        let hasDraft = false;
        let hasRank = false;
        let hasPending = false;
        try { hasTimer = !!wx.getStorageSync('laleme_timer_start'); } catch (e) { hasTimer = false; }
        try { hasDraft = !!wx.getStorageSync('laleme_draft'); } catch (e) { hasDraft = false; }
        try { hasRank = !!wx.getStorageSync('laleme_rank'); } catch (e) { hasRank = false; }
        try { hasPending = !!wx.getStorageSync('laleme_clear_pending'); } catch (e) { hasPending = false; }
        // 只要还有任何一类本机状态就允许清空（部分清理失败后也能再次进入重试）
        if (!this.data.total && !hasShare && !hasTimer && !hasDraft && !hasRank && !hasPending) {
            wx.showToast({ title: '暂无数据', icon: 'none' });
            return;
        }
        haptics.tap();
        const st = cloud.syncState();
        const cloudNote = (st.state === 'on' || st.state === 'closing' || st.state === 'enabling' || st.hasCloudData)
            ? ' 云同步将随之关闭，云端已有备份不会删除；再次明确开启云同步时会从云端恢复。如需彻底删除云端，请使用「删除云端数据」。'
            : '';
        const what = '分享进度、「大屎官」称号、段位、未保存草稿与进行中的计时';
        const content = (this.data.total
            ? '将删除本机全部 ' + this.data.total + ' 条记录，以及' + what + '，不可恢复。建议先导出备份。'
            : '将删除' + what + '，不可恢复。建议先导出备份。') + cloudNote;
        wx.showModal({
            title: '清空全部数据',
            content: content,
            confirmText: '清空',
            confirmColor: '#e24b4a',
            success(result) {
                if (!result.confirm) {
                    return;
                }
                doClear(that);
            },
        });
    },

    // 本机清空：先持久化清空状态并作废在途同步 / 旧计时写入，再清记录与本机状态；
    // 任一步失败都明确报告未完成并可重试，只有全部完成才提示成功；全程不向云端发删除请求
    doClearAll() {
        doClear(this);
    },
};

function finishClearFail(page, msg) {
    page._clearing = false;
    page.setStatus(msg, 'warn');
    wx.showToast({ title: '清空失败，请重试', icon: 'none' });
    page.refresh();
    page.refreshCloud();
}

function doClear(page) {
    if (page._clearing) {
        return;
    }
    page._clearing = true;
    const that = page;
    try {
        const sync = require('../../utils/sync.js');
        // 1) 先落盘「已清空」并作废在途同步：之后自动同步被拦截，直到用户再次明确开启云同步
        sync.markLocalCleared();
        // 1.1) 持久化「清空中」：期间即使中断，过期计时也不会自动写回一条记录
        wx.setStorageSync('laleme_clear_pending', Date.now());
        // 2) 关闭云同步选择（不删云端数据）：后台同步 / 心跳不再继续
        const cfg = cloud.readConfig();
        if (cfg.choice === 'on' || cfg.enabled || cfg.choice === 'suspended' || cfg.choice === 'enabling') {
            cloud.writeConfig({ enabled: false, choice: 'off' });
        }
        // 3) 停掉普通计时（存储异常必须视为失败，不能静默吞掉后仍报清空成功）
        timer.stop();
    } catch (e) {
        finishClearFail(page, '清空没有完成，记录未被删除，请重试。');
        return;
    }
    store.removeAll().then(function (r) {
        if (r.error) {
            finishClearFail(page, '清空没有完成，记录未被删除，请重试。');
            return;
        }
        // 4) 其余本机状态逐项清理：任一项失败继续清其它项并记录失败项，保留下次重试入口
        const failed = [];
        try {
            share.clearShareState();
        } catch (e) {
            failed.push('分享进度');
        }
        try {
            rank.clear();
        } catch (e) {
            failed.push('段位');
        }
        try {
            wx.removeStorageSync('laleme_draft');
        } catch (e) {
            failed.push('草稿');
        }
        try {
            require('../../utils/pk-sign.js').clearLocal();
        } catch (e) {
            failed.push('PK 签');
        }
        try {
            wx.removeStorageSync('laleme_celebrate_flag');
            wx.removeStorageSync('laleme_badge_flag');
            wx.removeStorageSync('laleme_thanks_flag');
        } catch (e) {
            // 待播庆祝标记清不掉不影响数据一致性
        }
        if (failed.length) {
            that._clearing = false;
            that.setStatus('清空未完成：' + failed.join('、') + '未能清除，请再试一次。', 'warn');
            wx.showToast({ title: '清空未完成，请重试', icon: 'none' });
            that.refresh();
            that.refreshCloud();
            return;
        }
        // 5) 全部清理完成才移除「清空中」标记并报成功
        try {
            wx.removeStorageSync('laleme_clear_pending');
        } catch (e) {
            that._clearing = false;
            that.setStatus('清空未完成：清空状态标记未能清除，请再试一次。', 'warn');
            wx.showToast({ title: '清空未完成，请重试', icon: 'none' });
            that.refresh();
            that.refreshCloud();
            return;
        }
        that._clearing = false;
        that.setStatus('已清空本机全部数据，包括分享进度、称号与段位。', 'info');
        that.refresh();
        that.refreshCloud();
        wx.showToast({ title: '已清空', icon: 'success' });
    }, function () {
        finishClearFail(that, '清空没有完成，记录未被删除，请重试。');
    });
}

Page(Object.assign(def, privacyPopup.methods));
