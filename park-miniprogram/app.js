const api = require("./utils/api");
const auth = require("./utils/auth");
const session = require("./utils/session");

/** 暗色模式下保留 app.json + theme.json 的暗色变量，不再用品牌色覆盖导航栏。 */
function isDarkTheme() {
  try {
    const info = wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync();
    return !!(info && info.theme === "dark");
  } catch (e) {
    return false;
  }
}

App({
  globalData: {
    bootstrap: null,
    error: "",
    ready: null,
  },

  onLaunch() {
    this.bindThemeChange();
    this.globalData.ready = this.loadBootstrap();
    this.globalData.ready.then(() => {
      auth.ensureLogin().catch(() => {});
    });
  },

  loadBootstrap() {
    return api
      .bootstrap()
      .then((data) => {
        this.applyBootstrap(data);
        return data;
      })
      .catch((error) => {
        this.globalData.error =
          (error && error.message) || "园区服务暂不可用";
        this.globalData.bootstrap = null;
        return null;
      });
  },

  applyBootstrap(data) {
    const value = data || {};
    const site = value.site || {};
    this.globalData.bootstrap = value;
    this.globalData.error = "";
    this.applyChrome(site.themeColor || session.themeColor || "#3370FF", false);
    try {
      wx.setNavigationBarTitle({
        title: site.name || session.appName || "园区服务",
      });
    } catch (error) {
      // 启动阶段页面尚未就绪时忽略；页面 onShow 会再次应用。
    }
  },

  /** 浅色下用品牌色覆盖导航栏；暗色保留 theme.json 的暗色变量。 */
  applyChrome(color, forceLight) {
    if (color) this._chromeColor = color;
    if (!this._chromeColor) return;
    if (!forceLight && isDarkTheme()) return;
    try {
      wx.setNavigationBarColor({
        frontColor: "#ffffff",
        backgroundColor: this._chromeColor,
      });
    } catch (error) {
      // 启动阶段页面尚未就绪时忽略；页面 onShow 会再次应用。
    }
  },

  /** 系统主题切换时只恢复浅色品牌色；切到暗色交给 theme.json。 */
  bindThemeChange() {
    if (this._themeChangeBound || !wx.onThemeChange) return;
    this._themeChangeBound = true;
    wx.onThemeChange((res) => {
      if (res && res.theme === "light") this.applyChrome("", true);
    });
  },

  ensureReady() {
    if (!this.globalData.ready) this.globalData.ready = this.loadBootstrap();
    return this.globalData.ready;
  },

  reloadBootstrap() {
    this.globalData.bootstrap = null;
    this.globalData.error = "";
    this.globalData.ready = this.loadBootstrap();
    return this.globalData.ready;
  },

  bootstrap() {
    return this.globalData.bootstrap || {};
  },

  setParkCode(code) {
    session.setParkCode(code);
    session.clear();
    session.clearStaff();
    return this.reloadBootstrap();
  },

  hasToken() {
    return Boolean(session.getToken());
  },

  hasStaffToken() {
    return Boolean(session.getStaffToken());
  },
});
