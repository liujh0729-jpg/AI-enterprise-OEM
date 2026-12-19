/**
 * 网页容器：装修里的 WEBVIEW 链接落在这里。
 * 只放行 https，且主机必须是本站域名（从 config.apiBase 推导），
 * 业务域名还得在小程序后台登记过，否则微信会直接白屏；
 * 宁可停在提示页，也不摆一个打不开的容器给用户。
 */
const config = require("../../config");

/**
 * 取 URL 的主机（小写、去默认端口 443）；非 https、带别的端口或带 userinfo 时返回空串，
 * 避免 `https://本站:8443` 或 `https://本站@别的域` 混进白名单。
 */
function hostOf(url) {
  const match = /^https:\/\/([^\/?#]*)/i.exec(String(url || ""));
  if (!match) return "";
  let authority = match[1];
  if (authority.indexOf("@") >= 0) return "";
  const colon = authority.lastIndexOf(":");
  if (colon >= 0) {
    if (authority.slice(colon + 1) !== "443") return "";
    authority = authority.slice(0, colon);
  }
  return authority.toLowerCase();
}

/** 白名单：只登记本站接口域名；config 里没有别的站外业务域名。 */
function allowedHosts() {
  const hosts = [];
  const site = hostOf(String(config.apiBase || "").trim());
  if (site) hosts.push(site);
  return hosts;
}

function isAllowed(url) {
  const host = hostOf(url);
  if (!host) return false;
  const hosts = allowedHosts();
  for (let i = 0; i < hosts.length; i++) {
    if (host === hosts[i]) return true;
  }
  return false;
}

Page({
  data: { url: "", error: "" },

  onLoad(query) {
    let url = "";
    try {
      url = decodeURIComponent((query && query.url) || "");
    } catch (e) {
      url = String((query && query.url) || "");
    }
    if (!url) {
      this.setData({ error: "缺少页面地址" });
      return;
    }
    if (url.indexOf("https://") !== 0) {
      this.setData({ error: "只允许打开 https 页面，当前地址：" + url });
      return;
    }
    if (!isAllowed(url)) {
      this.setData({ error: "只允许打开本站页面，当前地址：" + url });
      return;
    }
    this.setData({ url: url });
    wx.setNavigationBarTitle({ title: (query && query.title) || "详情" });
  },

  onShareAppMessage() {
    return { title: getApp().bootstrap().name || "商城", path: "/pages/index/index" };
  },
});
