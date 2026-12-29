const { pad2 } = require('../../utils/constants.js');
const { createRecordStore } = require('../../utils/record-store.js');
const { buildCsv, parseCsv } = require('../../utils/csv.js');
const haptics = require('../../utils/haptics.js');
const share = require('../../utils/share.js');
const rank = require('../../utils/rank.js');
const theme = require('../../utils/theme.js');
const cloud = require('../../utils/cloud.js');
const timer = require('../../utils/timer.js');
const privacyPopup = require('../../utils/privacy-popup.js');

const store = createRecordStore();

// 导入去重签名：覆盖全部可恢复字段（同刻同时长但性状/感受不同的两条记录不能互相顶掉）
function rowSig(r) {
    return [
        r.timestamp,
        r.durationMin,
        r.bristol === null || r.bristol === undefined ? '' : r.bristol,
        r.mood || '',
        r.color || '',
        r.amount || '',
        r.smell || '',
        r.aux || '',
    ].join('|');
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

    // 云同步状态（默认本机模式；未选择/待确认/已开启/已关闭/关闭待确认）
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
            cloudOn: sut.state === 'on' && !!cloud.readConfig().token,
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
        const rows = parsed.rows;
        const meta = parsed.meta;
        const invalid = Number(parsed.invalidCount) || 0;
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

            const sut = cloud.syncState();
            const syncNote = fresh.length
                ? (sut.state === 'on' ? '新增记录会同步到云端备份。' : '新增记录只保存在本机。')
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
                    that.doImport(fresh, dup, rows.length, invalid, meta);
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

    // 用户确认后才落地：基于最新快照一次性合并写入；写入成功后才合并分享进度并触发同步
    doImport(fresh, dup, total, invalid, meta) {
        const that = this;
        const finish = function (added, failed, shareNote) {
            that._importing = false;
            if (added > 0) {
                haptics.tap && haptics.tap();
                require('../../utils/sync.js').syncAfterWrite().catch(function () {});
            }
            that.setData({
                pasteText: '',
                status: '',
                resultShow: true,
                resultTotal: total,
                resultAdded: added,
                resultSkipped: dup,
                resultInvalid: invalid || 0,
                resultFailed: failed || 0,
                resultShare: shareNote || '',
            });
            that.refresh();
        };
        store.mergeMany(fresh).then(function (r) {
            if (r.error) {
                // 写盘失败：不报成功、不合并分享进度、不触发同步
                that._importing = false;
                that.setStatus('导入失败：本机存储写入失败，请重试。', 'warn');
                wx.showToast({ title: '导入失败，请重试', icon: 'none' });
                return;
            }
            const added = (r.data && r.data.added) || 0;
            const failed = (r.data && r.data.failed) || 0;
            // 记录写入成功后再合并分享进度（写入失败时不会提前落到状态里）
            const shareNote = that.applyShareMeta(meta);
            finish(added, failed, shareNote);
        });
    },

    /* -------- 危险操作 -------- */
    clearAll() {
        const that = this;
        if (this._clearing) {
            return;
        }
        const meta = share.shareMeta();
        const hasShare = meta.shareCount > 0 || meta.shareBadge;
        if (!this.data.total && !hasShare && !meta.shareBadge) {
            wx.showToast({ title: '暂无数据', icon: 'none' });
            return;
        }
        haptics.tap();
        const st = cloud.syncState();
        const cloudNote = (st.state === 'on' || st.hasCloudData)
            ? ' 云同步将随之关闭，云端已有备份不会删除；再次明确开启云同步时会从云端恢复。如需彻底删除云端，请使用「删除云端数据」。'
            : '';
        const content = (this.data.total
            ? '将删除本机全部 ' + this.data.total + ' 条记录，以及分享进度、「大屎官」称号、段位与未保存草稿，不可恢复。建议先导出备份。'
            : '将删除分享进度、「大屎官」称号、段位与未保存草稿，不可恢复。') + cloudNote;
        wx.showModal({
            title: '清空全部数据',
            content: content,
            confirmText: '清空',
            confirmColor: '#e24b4a',
            success(result) {
                if (!result.confirm) {
                    return;
                }
                that.doClearAll();
            },
        });
    },

    // 本机清空：先持久化清空状态并作废在途同步 / 旧计时写入，再清记录与本机状态；
    // 全程不向云端发删除请求（云端删除仍走「删除云端数据」的持久清理任务）
    doClearAll() {
        const that = this;
        this._clearing = true;
        try {
            const sync = require('../../utils/sync.js');
            // 1) 先落盘「已清空」并作废在途同步：之后自动同步被拦截，直到用户再次明确开启云同步
            sync.markLocalCleared();
            // 2) 关闭云同步选择（不删云端数据）：后台同步 / 心跳不再继续
            const cfg = cloud.readConfig();
            if (cfg.choice === 'on' || cfg.enabled) {
                cloud.writeConfig({ enabled: false, choice: 'off' });
            }
            // 3) 停掉普通计时，避免计时到 60 分钟自动写回一条记录
            try {
                timer.stop();
            } catch (e) {
                // 计时未运行
            }
        } catch (e) {
            this._clearing = false;
            wx.showToast({ title: '清空失败，请重试', icon: 'none' });
            return;
        }
        store.removeAll().then(function (r) {
            if (r.error) {
                that._clearing = false;
                wx.showToast({ title: '清空失败，请重试', icon: 'none' });
                that.setStatus('清空没有完成，记录未被删除，请重试。', 'warn');
                return;
            }
            // 4) 其余本机状态：分享进度、称号、段位、草稿
            share.clearShareState();
            rank.clear();
            wx.removeStorageSync('laleme_draft');
            that._clearing = false;
            that.setStatus('已清空本机全部数据，包括分享进度、称号与段位。', 'info');
            that.refresh();
            that.refreshCloud();
            wx.showToast({ title: '已清空', icon: 'success' });
        });
    },
};

Page(Object.assign(def, privacyPopup.methods));
