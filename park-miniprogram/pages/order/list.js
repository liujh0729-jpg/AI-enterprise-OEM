const api = require("../../utils/api");
const auth = require("../../utils/auth");

Page({
  data: { loading: true, list: [], paying: false },

  onShow() {
    this.load();
  },

  onPullDownRefresh() {
    this.load();
  },

  pay(event) {
    if (this.data.paying) return;
    const id = Number(event.currentTarget.dataset.id);
    this.setData({ paying: true });
    api
      .orderPayParams(id)
      .then((result) => {
        if (!result || !result.payable || !result.params) {
          this.setData({ paying: false });
          wx.showToast({
            title: (result && result.reason) || "暂不可在线支付",
            icon: "none",
          });
          return;
        }
        wx.requestPayment({
          ...result.params,
          success: () => {
            this.setData({ paying: false });
            wx.showToast({ title: "支付成功", icon: "success" });
            this.load();
          },
          fail: (err) => {
            this.setData({ paying: false });
            const raw = (err && err.errMsg) || "";
            const cancelled = raw.indexOf("cancel") >= 0;
            wx.showToast({
              title: cancelled ? "已取消支付" : "支付未完成，请重试",
              icon: "none",
            });
          },
        });
      })
      .catch((error) => {
        this.setData({ paying: false });
        wx.showToast({
          title: (error && error.message) || "支付发起失败",
          icon: "none",
        });
      });
  },

  load() {
    this.setData({ loading: true });
    auth
      .ensureLogin()
      .then(() => api.orders())
      .then((list) => {
        this.setData({ loading: false, list: Array.isArray(list) ? list : [] });
        wx.stopPullDownRefresh();
      })
      .catch((error) => {
        this.setData({ loading: false });
        wx.stopPullDownRefresh();
        wx.showToast({
          title: (error && error.message) || "读取失败",
          icon: "none",
        });
      });
  },
});
