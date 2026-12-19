/**
 * 微信支付统一封装：支付参数只由后端 prepay 下发，端上不拼参数、不改金额。
 * 用户主动取消不算失败，页面按「已取消支付」提示并允许原单重付。
 *
 * signType 必须由后端下发：端上不再默认回落 "RSA"，避免签名算法与后端实际签名不一致时
 * 才在微信侧报一个看不懂的错。缺字段直接拒绝并说明缺什么。
 *
 * 语法必须停在 ES5（老基础库会整份文件语法错）：只用 var、不用箭头函数、不加尾逗号。
 */
function requestPayment(payParams) {
  return new Promise(function (resolve, reject) {
    var params = payParams || {};
    var missing = [];
    if (!params.timeStamp) missing.push("timeStamp");
    if (!params.nonceStr) missing.push("nonceStr");
    if (!params.package) missing.push("package");
    if (!params.signType) missing.push("signType");
    if (!params.paySign) missing.push("paySign");
    if (missing.length) {
      reject(
        new Error(
          "支付参数不完整（缺少 " +
            missing.join("、") +
            "），请返回订单页重新发起支付"
        )
      );
      return;
    }
    wx.requestPayment({
      timeStamp: params.timeStamp,
      nonceStr: params.nonceStr,
      package: params.package,
      signType: params.signType,
      paySign: params.paySign,
      success: function () {
        resolve(true);
      },
      fail: function (err) {
        var raw = (err && err.errMsg) || "";
        var cancelled = raw.indexOf("cancel") >= 0;
        var error = new Error(cancelled ? "已取消支付" : "支付未完成，请重试");
        error.cancelled = cancelled;
        // 微信原文只挂在错误对象上供排查，不直接回显给用户。
        error.errMsg = raw;
        reject(error);
      }
    });
  });
}

module.exports = { requestPayment: requestPayment };
