/**
 * 外链视图：只接受 https 且主机为本站域名（从 config.apiBase 推导）的地址；
 * 其余直接退回，避免 web-view 白屏或被当成任意跳板。
 */
var config = require("../../config");

/**
 * 取 URL 的主机（小写、去默认端口 443）；非 https、带别的端口或带 userinfo 时返回空串，
 * 避免 `https://本站:8443` 或 `https://本站@别的域` 混进白名单。
 */
function hostOf(url) {
  var match = /^https:\/\/([^\/?#]*)/i.exec(String(url || ""));
  if (!match) return "";
  var authority = match[1];
  if (authority.indexOf("@") >= 0) return "";
  var colon = authority.lastIndexOf(":");
  if (colon >= 0) {
    if (authority.slice(colon + 1) !== "443") return "";
    authority = authority.slice(0, colon);
  }
  return authority.toLowerCase();
}

/** 白名单：只登记本站接口域名；config 里没有别的站外业务域名。 */
function allowedHosts() {
  var hosts = [];
  var site = hostOf(String(config.apiBase || "").trim());
  if (site) hosts.push(site);
  return hosts;
}

function isAllowed(url) {
  var host = hostOf(url);
  if (!host) return false;
  var hosts = allowedHosts();
  for (var i = 0; i < hosts.length; i++) {
    if (host === hosts[i]) return true;
  }
  return false;
}

Page({
  data: {
    url: "",
  },

  onLoad(query) {
    var url = "";
    try {
      url = decodeURIComponent(String(query.url || ""));
    } catch (e) {
      url = "";
    }
    if (!/^https:\/\//i.test(url)) {
      wx.showToast({ title: "链接无效", icon: "none" });
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    if (!isAllowed(url)) {
      wx.showToast({ title: "只能打开本站链接", icon: "none" });
      setTimeout(() => wx.navigateBack(), 800);
      return;
    }
    this.setData({ url: url });
  },
});
