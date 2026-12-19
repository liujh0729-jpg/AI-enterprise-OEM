/**
 * 统一请求出口：本站只声明差异，URL 组装 / 信封解包 / 401 策略都在 utils/core.js。
 *
 * 后端知识付费公共接口固定挂在 `/api/public/knowledge-pay` 下，且所有接口都靠
 * `?site=` 做租户寻址（后端统一从 query 读，避免 body 字段遗漏），所以在包装层一次带上。
 *
 * 本文件与 core.js 同链路，必须停在 ES5：老基础库对整份文件做语法解析，
 * 一处 ES6 语法就让整个请求出口不可用。
 */
var config = require("../config");
var session = require("./session");
var core = require("./core");

var API_PREFIX = "/api/public/knowledge-pay";

var send = core.createRequest({
  rawWhenNoCode: true,
  getSessionKey: session.storageKey,
  getApiBase: function () {
    return String(config.apiBase || "").trim().replace(/\/+$/, "");
  },
  apiPrefix: API_PREFIX,
  // 令牌失效只清身份，member 快照留着给页面显示上次数据。
  clearKeys: ["token"],
  missingBaseMessage: "未配置站点接口地址，请用后端打包生成小程序包",
  unauthorizedMessage: "登录已过期，请重新进入小程序",
  domainMessage: "站点域名未加入小程序 request 合法域名名单",
});

module.exports = function request(options) {
  var opts = options || {};
  return send(
    core.assign({}, opts, {
      query: core.assign({ site: config.site }, opts.query || {}),
    })
  );
};
