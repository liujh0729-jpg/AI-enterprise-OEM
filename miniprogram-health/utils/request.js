var session = require("./session");
var core = require("./core");

/**
 * 顾客端请求统一走这里（骨架在 utils/core.js）。
 *
 * 本端差异：医护通道（`options.staff === true`）的令牌单独存一格，
 * 所以取令牌/清会话/401 文案都按槽位走，医护掉线不会把顾客一起踢出。
 */
module.exports = core.createRequest({
  rawWhenNoCode: true,
  slots: session.slots,
  slotOf: function (options) {
    return options.staff ? "staff" : "customer";
  },
  clearKeys: function (options) {
    return options.staff ? ["token", "practitioner"] : ["token", "profile", "patientId"];
  },
  getApiBase: function () {
    return session.getApiBase();
  },
  // 问诊等公开通道的访客令牌由页面放在单次请求的 options.deskToken 上，
  // 这里统一追加到请求头，避免令牌进入查询串与访问日志。
  extraHeaders: function (options) {
    return options && options.deskToken ? { "x-desk-token": options.deskToken } : {};
  },
  missingBaseMessage: "未配置服务器地址",
  unauthorizedMessage: function (options) {
    return options.staff ? "医护登录已过期，请重新绑定" : "登录已过期，请重新进入小程序";
  },
  domainMessage: "服务器地址未在该小程序后台配置为合法域名"
});
