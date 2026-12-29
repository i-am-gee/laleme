// 自定义 tabBar：原生 tabBar 无法拦截点击，加不了震动反馈，所以自己画一条
const haptics = require('../utils/haptics.js');

// 段位紧跟首页：它是主线的延伸，历史和我的都属于「次级」
const LIST = [
    { path: '/pages/index/index', text: '首页', icon: '/assets/tabbar/home.png', active: '/assets/tabbar/home-active.png' },
    { path: '/pages/stats/stats', text: '段位', icon: '/assets/tabbar/rank.png', active: '/assets/tabbar/rank-active.png' },
    { path: '/pages/friends/friends', text: 'PK 榜', icon: '/assets/tabbar/pk.png', active: '/assets/tabbar/pk-active.png' },
    { path: '/pages/me/me', text: '我的', icon: '/assets/tabbar/me.png', active: '/assets/tabbar/me-active.png' },
];

Component({
    data: {
        selected: 0,
        list: LIST,
        pressed: -1,
        // 庆祝动画盖住整页时，把 tabBar 一起压暗，避免它亮在最上层
        dim: false,
        // 底部浮层打开时让出空间，否则浮层按钮会被 tabBar 压住
        hidden: false,
    },

    methods: {
        onTap(event) {
            const index = Number(event.currentTarget.dataset.index);
            const list = this.data.list || LIST;
            // 庆祝等阻断式浮层期间底栏压暗且不可交互（dim 不再只是视觉透明度）
            if (this.data.dim || this.data.locked) {
                return;
            }
            if (!list[index]) {
                return;
            }
            if (index === this.data.selected) {
                haptics.tap();
                return;
            }
            haptics.tap();
            // 按压动画即时反馈；选中态等 switchTab 成功后才切换（以实际到达页面为准）
            const that = this;
            this.setData({ pressed: index });
            setTimeout(function () {
                if (that.data.pressed === index) {
                    that.setData({ pressed: -1 });
                }
            }, 180);
            wx.switchTab({
                url: list[index].path,
                success: function () {
                    that.setData({ selected: index, pressed: -1 });
                },
                fail: function () {
                    // 切换失败：保持原选中项，pressed 复位后允许再次点击重试
                    that.setData({ pressed: -1 });
                },
            });
        },
    },
});
