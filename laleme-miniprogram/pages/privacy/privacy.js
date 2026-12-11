const { PRIVACY_TEXT } = require('../../utils/constants.js');
const theme = require('../../utils/theme.js');

Page({
    data: {
        xmas: false,
        paragraphs: PRIVACY_TEXT.split('\n'),
        canAgree: false,
    },

    onLoad(options) {
        this.setData({
            xmas: theme.enabled(),
            canAgree: options && options.agree === '1',
        });
    },

    goBack() {
        wx.navigateBack();
    },
});
