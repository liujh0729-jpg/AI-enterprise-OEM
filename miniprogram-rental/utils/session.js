const config = require("../config");
const core = require("./core");

const KEY = "rental:miniprogram:session";
const store = core.createSession(KEY);

module.exports = {
  storageKey: KEY,
  getToken() {
    return store.get("token") || "";
  },
  setToken(token) {
    store.set({ token: token || "" });
  },
  getProfile() {
    return store.get("profile") || null;
  },
  setProfile(profile) {
    store.set({ profile: profile || null });
  },
  getApiBase() {
    const value = store.get("apiBase") || config.apiBase || "";
    return String(value).trim().replace(/\/+$/, "");
  },
  /**
   * 服务器地址只接受 https，本机回环例外；空值表示恢复出包默认地址。
   * @param {string} value 用户填写的地址
   */
  setApiBase(value) {
    const next = String(value || "").trim();
    // 令牌走明文 http 会在线路上暴露：只有本机回环允许 http，其余必须 https。
    const loopback = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(next);
    if (next && !/^https:\/\//i.test(next) && !loopback) {
      throw new Error("请填写 https:// 开头的地址（本机调试可用 http://localhost）");
    }
    store.set({ apiBase: next });
  },
  getShopCode() {
    return String(config.shopCode || "").trim().toUpperCase();
  },
  clearToken() {
    store.clear(["token", "profile"]);
  },
  getStaffToken() {
    return store.get("staffToken") || "";
  },
  setStaffToken(token) {
    store.set({ staffToken: token || "" });
  },
  getStaff() {
    return store.get("staff") || null;
  },
  setStaff(staff) {
    store.set({ staff: staff || null });
  },
  clearStaffToken() {
    store.clear(["staffToken", "staff"]);
  },
};