var api = require("./utils/api");
var session = require("./utils/session");

/** 暗色模式下保留 app.json + theme.json 的暗色变量，不再用品牌色覆盖导航栏。 */
function isDarkTheme() {
  try {
    var info = wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync();
    return !!(info && info.theme === "dark");
  } catch (e) {
    return false;
  }
}

App({
  globalData: {
    bootstrap: null,
    bootstrapError: "",
    viewer: null,
    ready: null,
  },

  onLaunch: function () {
    this.bindThemeChange();
    session.getProfile();
    this.globalData.ready = this.loadBootstrap();
  },

  loadBootstrap: function () {
    var that = this;
    var code = session.getSiteCode();
    if (!code) {
      this.globalData.bootstrapError = "还没有配置站点码";
      return Promise.resolve(null);
    }
    return api
      .bootstrap(code, session.getProfile().participantId)
      .then(function (data) {
        that.applyBootstrap(data);
        return data;
      })
      .catch(function (error) {
        that.globalData.bootstrapError =
          (error && error.message) || "答题服务暂不可用";
        return null;
      });
  },

  applyBootstrap: function (data) {
    this.globalData.bootstrap = data || null;
    this.globalData.viewer = (data && data.viewer) || null;
    var site = (data && data.site) || {};
    var color = site.themeColor || session.themeColor || "#1bd0ad";
    this.applyChrome(color, false);
    wx.setNavigationBarTitle({ title: site.name || session.siteName || "智汇答题" });
  },

  /** 浅色下用品牌色覆盖导航栏；暗色保留 theme.json 的暗色变量。 */
  applyChrome: function (color, forceLight) {
    if (color) this._chromeColor = color;
    if (!this._chromeColor) return;
    if (!forceLight && isDarkTheme()) return;
    wx.setNavigationBarColor({ frontColor: "#ffffff", backgroundColor: this._chromeColor });
  },

  /** 系统主题切换时只恢复浅色品牌色；切到暗色交给 theme.json。 */
  bindThemeChange: function () {
    var that = this;
    if (this._themeChangeBound || !wx.onThemeChange) return;
    this._themeChangeBound = true;
    wx.onThemeChange(function (res) {
      if (res && res.theme === "light") that.applyChrome("", true);
    });
  },

  ensureReady: function () {
    if (!this.globalData.ready) this.globalData.ready = this.loadBootstrap();
    return this.globalData.ready;
  },

  reload: function () {
    this.globalData.ready = this.loadBootstrap();
    return this.globalData.ready;
  },

  bootstrap: function () {
    return this.globalData.bootstrap || {};
  },

  site: function () {
    var data = this.globalData.bootstrap || {};
    return data.site || {};
  },

  viewer: function () {
    return this.globalData.viewer || null;
  },

  feature: function (key) {
    var site = this.site();
    var settings = site.settings || {};
    return settings[key] !== false;
  },
});