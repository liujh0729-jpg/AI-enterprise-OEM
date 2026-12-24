const api = require("./utils/api");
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
    bootstrapError: "",
    ready: null,
  },

  onLaunch() {
    this.bindThemeChange();
    this.globalData.ready = this.loadBootstrap();
    this.recordPromoterClick();
  },

  /** 分享链接带 promoter 时记一次点击；归因与登录绑定由服务端完成，失败不影响浏览。 */
  recordPromoterClick() {
    try {
      const launch = wx.getLaunchOptionsSync ? wx.getLaunchOptionsSync() : null;
      const code = (launch && launch.query && launch.query.promoter) || "";
      if (code) api.promoterHit(code).catch(function () {});
    } catch (e) {
      /* 取不到启动参数就跳过 */
    }
  },

  /**
   * 店铺外观与开关只拉一次；失败时页面按「未开通」渲染并保留原因，
   * 顾客看到的提示要和店主后台的引导口径一致，不能只说“加载失败”。
   */
  loadBootstrap() {
    return api
      .bootstrap({ shopCode: session.getShopCode() })
      .then((data) => {
        this.applyBootstrap(data);
        return data;
      })
      .catch((error) => {
        this.globalData.bootstrapError = (error && error.message) || "店铺服务暂不可用";
        return null;
      });
  },

  applyBootstrap(data) {
    const theme = (data && data.theme) || {};
    const color = theme.themeColor || "#1a73e8";
    this.globalData.bootstrap = data || null;
    this.applyChrome(color, false);
    wx.setNavigationBarTitle({
      title: theme.navigationTitle || (data && data.shopName) || "健康管理",
    });
    const labels = theme.tabBarLabels || [];
    if (labels.length === 4) {
      labels.forEach((text, index) => {
        if (text) wx.setTabBarItem({ index, text, fail: () => undefined });
      });
    }
  },

  /** 浅色下用品牌色覆盖导航栏；暗色保留 theme.json 的暗色变量。 */
  applyChrome(color, forceLight) {
    if (color) this._chromeColor = color;
    if (!this._chromeColor) return;
    if (!forceLight && isDarkTheme()) return;
    wx.setNavigationBarColor({ frontColor: "#ffffff", backgroundColor: this._chromeColor });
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

  bootstrap() {
    return this.globalData.bootstrap || {};
  },

  themeColor() {
    const theme = this.globalData.bootstrap && this.globalData.bootstrap.theme;
    return (theme && theme.themeColor) || "#1a73e8";
  },

  /** 店主在「装修与协议 → 服务入口」里关掉的入口，端上整块不渲染。 */
  entryVisible(key) {
    const data = this.globalData.bootstrap;
    if (!data) return false;
    const entry = (data.entries || []).find((item) => item.key === key);
    return !!entry && !!entry.visible;
  },

  agreement(key) {
    const data = this.globalData.bootstrap;
    const list = (data && data.agreements) || [];
    return list.find((item) => item.key === key) || null;
  },

  hasToken() {
    return !!session.getToken();
  },
});
