const api = require("./utils/api");
const auth = require("./utils/auth");
const session = require("./utils/session");

/** 暗色模式下保留 app.json + theme.json 的暗色变量，不再用品牌色覆盖导航栏/标签栏。 */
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
    /** 结算页与地址簿之间的临时传值，读完即清。 */
    pickedAddress: null,
  },

  onLaunch(options) {
    this.bindThemeChange();
    this.applyEntryMarket(options);
    this.globalData.ready = this.loadBootstrap();
    this.globalData.ready.then(() => {
      // 静默登录只影响购物车 / 订单 / 地址；失败不打扰逛店的顾客
      if (this.globalData.bootstrap) auth.ensureLogin().catch(() => {});
    });
  },

  /** 小程序码的 scene 带的是市场编号：与 config.js 里填的不一致时以码为准。 */
  applyEntryMarket(options) {
    const query = (options && options.query) || {};
    let scene = String((options && options.scene) || "");
    try {
      scene = decodeURIComponent(scene);
    } catch (error) {
      scene = "";
    }
    const code = String(query.market || scene || "").trim();
    if (/^[0-9A-Za-z]{4,16}$/.test(code)) session.setMarketCode(code);
  },

  /**
   * 市场配置只拉一次；失败时页面按「未开通」渲染并保留原因，
   * 不用假数据兜底——用默认店名渲染出的购买入口更容易造成误下单。
   */
  loadBootstrap() {
    if (!session.getMarketCode()) {
      this.globalData.bootstrapError =
        "小程序没有绑定市场编号，请按后台「小程序发布说明」核对 config.js 的 marketCode";
      return Promise.resolve(null);
    }
    return api
      .bootstrap()
      .then((data) => {
        this.applyBootstrap(data);
        return data;
      })
      .catch((error) => {
        this.globalData.bootstrapError =
          (error && error.message) || "市场服务暂不可用";
        return null;
      });
  },

  applyBootstrap(data) {
    const market = (data && data.market) || {};
    const themeColor = market.themeColor || session.themeColor || "#3370ff";
    this.globalData.bootstrap = data || null;
    this.applyChrome(themeColor, false);
    wx.setNavigationBarTitle({
      title: market.name || session.appName || "多店铺商城",
    });
  },

  /** 浅色下用品牌色覆盖导航栏/标签栏；暗色保留 theme.json 的暗色变量。 */
  applyChrome(color, forceLight) {
    if (color) this._chromeColor = color;
    if (!this._chromeColor) return;
    if (!forceLight && isDarkTheme()) return;
    wx.setNavigationBarColor({
      frontColor: "#ffffff",
      backgroundColor: this._chromeColor,
    });
    wx.setTabBarStyle({
      color: "#6b7280",
      selectedColor: this._chromeColor,
      backgroundColor: "#ffffff",
      borderStyle: "black",
    });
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

  /** 下拉刷新与「重新加载」共用：清掉缓存后重新拉一次。 */
  reload() {
    this.globalData.bootstrap = null;
    this.globalData.bootstrapError = "";
    this.globalData.ready = null;
    return this.ensureReady();
  },

  hasToken() {
    return !!session.getToken();
  },

  /** 在线客服入口：市场绑定了 AI 客服站点才有会话地址，否则客服页显示未开通。 */
  serviceEntry() {
    const market = this.bootstrap().market || {};
    return {
      url: String(market.deskEmbedUrl || ""),
      deskSiteKey: String(market.deskSiteKey || ""),
      marketName: String(market.name || ""),
    };
  },
});
