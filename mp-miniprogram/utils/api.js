var request = require("./request");
var session = require("./session");
var core = require("./core");

/**
 * 买家通道薄封装：一个方法对应 backend/src/marketplace/mp.buyer.routes.ts 的一条路由，
 * 路径、参数名与请求体形状都以该文件为准（`/api/public/market/**`）。
 * 浏览接口每次都显式带 marketCode：令牌按市场签发，换市场后浏览也不能串。
 */
function code() {
  return session.getMarketCode();
}

module.exports = {
  // ---------- 公开浏览 ----------
  bootstrap: function () {
    return request({ path: "/bootstrap", query: { marketCode: code() } });
  },
  products: function (query) {
    return request({
      path: "/product/list",
      query: core.assign({ marketCode: code() }, query || {})
    });
  },
  product: function (id) {
    return request({ path: "/product/detail", query: { marketCode: code(), id: id } });
  },
  /** 店铺首页装修：未发布过返回 null，端上回落默认店铺页。 */
  shopDiy: function (shopId) {
    return request({
      path: "/diy/shop",
      query: { marketCode: code(), shopId: shopId }
    });
  },

  // ---------- 优惠券 / 关注 ----------
  coupons: function (shopId) {
    return request({
      path: "/coupon/list",
      query: { marketCode: code(), shopId: shopId || 0 }
    });
  },
  claimCoupon: function (couponId) {
    return request({
      path: "/coupon/claim",
      method: "POST",
      data: { couponId: couponId }
    });
  },
  tickets: function (status) {
    return request({
      path: "/coupon/tickets",
      query: { status: status || "" }
    });
  },
  follows: function () {
    return request({ path: "/follow/list" });
  },
  follow: function (shopId) {
    return request({ path: "/follow", method: "POST", data: { shopId: shopId } });
  },
  unfollow: function (shopId) {
    return request({
      path: "/follow/cancel",
      method: "POST",
      data: { shopId: shopId }
    });
  },

  // ---------- 顾客会话 ----------
  login: function (payload) {
    return request({
      path: "/login",
      method: "POST",
      data: core.assign({ marketCode: code() }, payload)
    });
  },
  profile: function () {
    return request({ path: "/profile" });
  },

  // ---------- 地址簿 ----------
  addresses: function () {
    return request({ path: "/address/list" });
  },
  saveAddress: function (payload) {
    return request({ path: "/address/save", method: "POST", data: payload });
  },
  removeAddress: function (id) {
    return request({ path: "/address/remove", method: "POST", data: { id: id } });
  },

  // ---------- 购物车 ----------
  cart: function () {
    return request({ path: "/cart/list" });
  },
  addCart: function (productId, skuId, quantity) {
    return request({
      path: "/cart/add",
      method: "POST",
      data: { productId: productId, skuId: skuId || 0, quantity: quantity || 1 }
    });
  },
  updateCart: function (id, quantity) {
    return request({
      path: "/cart/quantity",
      method: "POST",
      data: { id: id, quantity: quantity }
    });
  },
  selectCart: function (id, selected) {
    return request({
      path: "/cart/select",
      method: "POST",
      data: { id: id || 0, selected: selected !== false }
    });
  },
  removeCart: function (ids) {
    return request({ path: "/cart/remove", method: "POST", data: { ids: ids } });
  },

  // ---------- 结算与订单 ----------
  settle: function (cartIds) {
    return request({ path: "/order/settle", method: "POST", data: { cartIds: cartIds } });
  },
  createOrder: function (payload) {
    return request({ path: "/order/create", method: "POST", data: payload });
  },
  repay: function (id) {
    return request({ path: "/order/repay", method: "POST", data: { id: id } });
  },
  orders: function (status, page, pageSize) {
    return request({
      path: "/order/list",
      query: { status: status || "", page: page || 1, pageSize: pageSize || 10 }
    });
  },
  order: function (id) {
    return request({ path: "/order/detail", query: { id: id } });
  },
  cancelOrder: function (id) {
    return request({ path: "/order/cancel", method: "POST", data: { id: id } });
  },
  confirmOrder: function (id) {
    return request({ path: "/order/confirm", method: "POST", data: { id: id } });
  },

  // ---------- 售后 ----------
  afterSales: function (status, page, pageSize) {
    return request({
      path: "/aftersale/list",
      query: { status: status || "", page: page || 1, pageSize: pageSize || 10 }
    });
  },
  afterSale: function (id) {
    return request({ path: "/aftersale/detail", query: { id: id } });
  },
  applyAfterSale: function (payload) {
    return request({ path: "/aftersale/apply", method: "POST", data: payload });
  },
  cancelAfterSale: function (id) {
    return request({ path: "/aftersale/cancel", method: "POST", data: { id: id } });
  },
  returnAfterSale: function (payload) {
    return request({ path: "/aftersale/return", method: "POST", data: payload });
  }
};
