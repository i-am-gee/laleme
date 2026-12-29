// 微信隐私授权请求的统一调度（wx.onNeedPrivacyAuthorization）
// 规则：
//   1. 同一时刻只保留一个待应答请求；新请求到来时旧请求以 disagree 结算，绝不悬挂；
//   2. 触发页有 showPrivacyPopup() 就由触发页就地弹窗并应答（不依赖回首页）；
//   3. 每个请求只结算一次（settled 标记）；
//   4. 触发页卸载/离开时调用 dropPage()，该页待办立即以 disagree 结束，避免迟到回调重放；
//   5. 当前页没有弹窗能力时直接以 disagree 结算，让调用方的 fail 分支正常收尾。

let pending = null;

function settle(req, result) {
    if (!req || req.settled) {
        return false;
    }
    req.settled = true;
    if (pending === req) {
        pending = null;
    }
    try {
        req.resolve(result);
    } catch (e) {
        // resolve 由微信注入，异常时不影响后续请求
    }
    return true;
}

function onNeed(resolve) {
    if (pending && !pending.settled) {
        settle(pending, { event: 'disagree' });
    }
    const pages = (typeof getCurrentPages === 'function') ? getCurrentPages() : [];
    const cur = pages.length ? pages[pages.length - 1] : null;
    const req = { resolve: resolve, page: cur || null, settled: false };
    pending = req;
    if (cur && typeof cur.showPrivacyPopup === 'function') {
        try {
            cur.showPrivacyPopup();
            return;
        } catch (e) {
            // 弹窗失败按无弹窗处理
        }
    }
    settle(req, { event: 'disagree' });
}

function agree(page) {
    if (pending && !pending.settled && pending.page === page) {
        return settle(pending, { event: 'agree', buttonId: 'agree-btn' });
    }
    return false;
}

function disagree(page) {
    if (pending && !pending.settled && pending.page === page) {
        return settle(pending, { event: 'disagree' });
    }
    return false;
}

function pageHasPending(page) {
    return !!(pending && !pending.settled && pending.page === page);
}

function dropPage(page) {
    if (pending && !pending.settled && pending.page === page) {
        settle(pending, { event: 'disagree' });
    }
}

function isBusy() {
    return !!(pending && !pending.settled);
}

module.exports = {
    onNeed: onNeed,
    agree: agree,
    disagree: disagree,
    dropPage: dropPage,
    pageHasPending: pageHasPending,
    isBusy: isBusy,
};
