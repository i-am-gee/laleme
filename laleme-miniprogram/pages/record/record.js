// 编辑记录页：表单本身在 components/record-form，与首页底部抽屉共用
const theme = require('../../utils/theme.js');

Page({
    data: {
        xmas: false,
        recordId: '',
    },

    onLoad(options) {
        const id = options && options.id ? String(options.id) : '';
        this.setData({ recordId: id });
        this._prefill = null;
        if (id) {
            wx.setNavigationBarTitle({ title: '编辑记录' });
        } else {
            wx.setNavigationBarTitle({ title: '记一次' });
            // 一起蹲小结跳转：预填时长、结束时间，并带上本次场次用于幂等保存
            const dur = Number(options && options.durationMin);
            const ts = Number(options && options.timestamp);
            if (dur > 0 || ts > 0) {
                this._prefill = {
                    durationMin: dur > 0 ? dur : undefined,
                    timestamp: ts > 0 ? ts : undefined,
                    sourceId: options && options.sessionId ? String(options.sessionId) : '',
                };
            }
            // 新建模式：等表单组件就绪后再打开
            this._pendingOpen = true;
        }
    },

    onReady() {
        if (this._pendingOpen) {
            this._pendingOpen = false;
            const form = this.selectComponent('#recordForm');
            if (form) {
                form.open(this._prefill || undefined);
            }
        }
    },

    onShow() {
        this.setData({ xmas: theme.enabled() });
        const form = this.selectComponent('#recordForm');
        if (form) {
            form.resume();
        }
    },

    onHide() {
        const form = this.selectComponent('#recordForm');
        if (form) {
            form.pause();
        }
    },

    onUnload() {
        const form = this.selectComponent('#recordForm');
        if (form) {
            form.close();
        }
    },

    onSaved() {
        setTimeout(function () {
            wx.navigateBack();
        }, 350);
    },

    onDeleted() {
        setTimeout(function () {
            wx.navigateBack();
        }, 350);
    },
});
