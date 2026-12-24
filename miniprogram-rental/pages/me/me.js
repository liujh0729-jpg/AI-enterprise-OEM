const session = require("../../utils/session");
const auth = require("../../utils/auth");
const staff = require("../../utils/staff");

Page({
  data: {
    profile: null,
    apiBase: "",
    staff: null,
  },

  onShow() {
    this.setData({
      profile: session.getProfile() || null,
      apiBase: session.getApiBase(),
      staff: session.getStaff() || null,
    });
  },

  editApiBase() {
    wx.showModal({
      title: "服务器地址",
      editable: true,
      placeholderText: "https://your-domain.com",
      content: this.data.apiBase,
      success: (res) => {
        if (!res.confirm) return;
        try {
          session.setApiBase(String(res.content || "").trim());
        } catch (error) {
          wx.showToast({ title: error.message, icon: "none" });
          return;
        }
        getApp().globalData.ready = null;
        this.setData({ apiBase: session.getApiBase() });
        wx.showToast({ title: "已保存", icon: "success" });
      },
    });
  },

  loginNow() {
    auth
      .ensureLogin()
      .then((profile) => {
        this.setData({ profile: profile || session.getProfile() });
        wx.showToast({ title: "已登录", icon: "success" });
      })
      .catch((error) => wx.showToast({ title: (error && error.message) || "登录失败", icon: "none" }));
  },

  logout() {
    wx.showModal({
      title: "退出登录",
      content: "退出后需重新登录才能查看租单与使用顾客功能。确定退出登录？",
      confirmText: "退出登录",
      success: (res) => {
        if (!res.confirm) return;
        auth.logout();
        this.setData({ profile: null });
        wx.showToast({ title: "已退出登录", icon: "none" });
      },
    });
  },

  openStaff() {
    staff.openWorkbench();
  },

  unbindStaff() {
    wx.showModal({
      title: "解绑员工身份",
      content: "解绑后需重新绑定手机号与工号才能进入员工工作台。确定解绑？",
      confirmText: "解绑",
      success: (res) => {
        if (!res.confirm) return;
        session.clearStaffToken();
        this.setData({ staff: null });
        wx.showToast({ title: "已解绑员工身份", icon: "none" });
      },
    });
  },

  openDesk() {
    const shop = getApp().bootstrap();
    const desk = (shop && shop.desk) || {};
    if (!desk.enabled || !desk.siteKey) {
      wx.showToast({ title: "门店尚未绑定在线客服", icon: "none" });
      return;
    }
    wx.navigateTo({
      url:
        "/pages/webview/webview?src=" +
        encodeURIComponent(session.getApiBase() + "/embed/service-desk?key=" + desk.siteKey),
    });
  },

  openOrders() {
    wx.switchTab({ url: "/pages/order-list/order-list" });
  },
});