// 自定义 tabBar：原生 tabBar 无法拦截点击，加不了震动反馈，所以自己画一条
const haptics = require('../utils/haptics.js');
const theme = require('../utils/theme.js');

// 段位紧跟首页：它是主线的延伸，历史和我的都属于「次级」
const LIST = [
    { path: '/pages/index/index', text: '首页', icon: '/assets/tabbar/home.png', active: '/assets/tabbar/home-active.png' },
    { path: '/pages/stats/stats', text: '段位', icon: '/assets/tabbar/rank.png', active: '/assets/tabbar/rank-active.png' },
    { path: '/pages/friends/friends', text: 'PK 榜', icon: '/assets/tabbar/pk.png', active: '/assets/tabbar/pk-active.png' },
    { path: '/pages/me/me', text: '我的', icon: '/assets/tabbar/me.png', active: '/assets/tabbar/me-active.png' },
];

// 圣诞版：形状与常态完全一致，只把颜色换成墨绿
const XMAS_LIST = [
    { path: '/pages/index/index', text: '首页', icon: '/assets/tabbar/home-xmas.png', active: '/assets/tabbar/home-xmas-active.png' },
    { path: '/pages/stats/stats', text: '段位', icon: '/assets/tabbar/rank-xmas.png', active: '/assets/tabbar/rank-xmas-active.png' },
    { path: '/pages/friends/friends', text: 'PK 榜', icon: '/assets/tabbar/pk-xmas.png', active: '/assets/tabbar/pk-xmas-active.png' },
    { path: '/pages/me/me', text: '我的', icon: '/assets/tabbar/me-xmas.png', active: '/assets/tabbar/me-xmas-active.png' },
];

Component({
    data: {
        selected: 0,
        list: LIST,
        xmas: false,
        pressed: -1,
        // 庆祝动画盖住整页时，把 tabBar 一起压暗，避免它亮在最上层
        dim: false,
        // 底部浮层打开时让出空间，否则浮层按钮会被 tabBar 压住
        hidden: false,
    },

    lifetimes: {
        // tabBar 是框架独立节点，拿不到页面的 .xmas，只能自己判一次
        attached() {
            const on = theme.enabled();
            this.setData({ xmas: on, list: on ? XMAS_LIST : LIST });
        },
    },

    methods: {
        onTap(event) {
            const index = Number(event.currentTarget.dataset.index);
            if (index === this.data.selected) {
                haptics.tap();
                return;
            }
            haptics.tap();
            this.setData({ selected: index, pressed: index });
            setTimeout(() => {
                this.setData({ pressed: -1 });
            }, 180);
            wx.switchTab({
                url: LIST[index].path,
                fail: function () {},
            });
        },
    },
});
