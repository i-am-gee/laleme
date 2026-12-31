// 共用隐私授权弹窗：需要触发隐私接口的页面（数据页、年报页）在 Page 上混入 data + methods
const privacyAuth = require('./privacy-auth.js');
const haptics = require('./haptics.js');

const PRIVACY_SUMMARY = [
    '1. 你的打卡记录保存在本机，云备份默认开启并加密上传用于换机恢复；可在「我的」随时关闭，不加入 PK 榜时没有人能看到你的数据。',
    '2. 剪贴板只在你主动点击「从剪贴板导入」时读取。',
    '3. 仅在你主动点击分享时，微信向你选择的好友发送打卡统计卡片（链接带匿名邀请码，用于统计邀请来源）。',
    '4. 全文见「用户隐私保护指引」，同意后即可使用。',
].join('\n');

const data = {
    showPrivacy: false,
    privacySummary: PRIVACY_SUMMARY,
    privacyContractName: '《小程序隐私保护指引》',
};

const methods = {
    showPrivacyPopup() {
        if (this.data.showPrivacy) {
            return;
        }
        const that = this;
        this._privacyUnloaded = false;
        this._privacyDeclining = false;
        if (wx.getPrivacySetting) {
            wx.getPrivacySetting({
                success(res) {
                    if (that._privacyUnloaded) {
                        return;
                    }
                    that.setData({
                        showPrivacy: true,
                        privacyContractName: (res && res.privacyContractName) || '《小程序隐私保护指引》',
                    });
                },
                fail() {
                    if (that._privacyUnloaded) {
                        return;
                    }
                    that.setData({ showPrivacy: true });
                },
            });
        } else {
            this.setData({ showPrivacy: true });
        }
    },

    // bindagree（官方授权按钮回调）与 bindtap 双通道触发：data.showPrivacy 幂等保护只结算一次。
    // 本地授权标记写入失败（存储异常）也必须结算本次请求并关闭弹窗，不能让调用方与页面计时挂起。
    onPrivacyAgree() {
        if (!this.data.showPrivacy) {
            return;
        }
        if (haptics.tap) {
            haptics.tap();
        }
        let agreedSaved = true;
        try {
            wx.setStorageSync('laleme_privacy_agreed', Date.now());
        } catch (e) {
            agreedSaved = false;
        }
        this.setData({ showPrivacy: false });
        privacyAuth.agree(this);
        if (typeof this.afterPrivacyAgree === 'function') {
            try {
                this.afterPrivacyAgree(agreedSaved);
            } catch (e) {
                // 页面后续动作异常不影响请求已结算
            }
        }
    },

    onPrivacyDecline() {
        if (!this.data.showPrivacy || this._privacyDeclining) {
            return;
        }
        const that = this;
        this._privacyDeclining = true;
        const release = function () {
            that._privacyDeclining = false;
        };
        if (haptics.light) {
            haptics.light();
        }
        wx.showModal({
            title: '需要你的同意',
            content: '不同意《隐私保护指引》将无法完成本次操作。确定放弃吗？',
            confirmText: '放弃',
            cancelText: '再想想',
            success(res) {
                release();
                if (!res.confirm) {
                    return;
                }
                if (that._privacyUnloaded) {
                    return;
                }
                privacyAuth.disagree(that);
                that.setData({ showPrivacy: false });
                if (typeof that.afterPrivacyDecline === 'function') {
                    try {
                        that.afterPrivacyDecline();
                    } catch (e) {
                        // 已结算，页面后续异常不影响收尾
                    }
                }
            },
            fail() {
                // 确认框未能弹出：保持弹窗可再次点击拒绝
                release();
            },
        });
    },

    goPrivacyPage() {
        wx.navigateTo({ url: '/pages/privacy/privacy' });
    },
};

// 页面卸载时结束该页待办，避免迟到回调重放
function onPageUnload(page) {
    if (!page) {
        return;
    }
    page._privacyUnloaded = true;
    privacyAuth.dropPage(page);
}

module.exports = {
    PRIVACY_SUMMARY: PRIVACY_SUMMARY,
    data: data,
    methods: methods,
    onPageUnload: onPageUnload,
};
