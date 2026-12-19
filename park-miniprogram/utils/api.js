const request = require("./request");
const session = require("./session");

function ownAppId() {
  try {
    const info =
      typeof wx.getAccountInfoSync === "function"
        ? wx.getAccountInfoSync()
        : null;
    return String((info && info.miniProgram && info.miniProgram.appId) || "");
  } catch (error) {
    return "";
  }
}

function park() {
  return session.getParkCode();
}

module.exports = {
  bootstrap() {
    return request({
      path: "/api/public/park/bootstrap",
      query: { park: park(), appId: ownAppId() },
    });
  },

  login(code) {
    return request({
      path: "/api/public/park/login",
      method: "POST",
      data: { park: park(), code },
    });
  },

  profile() {
    return request({ path: "/api/public/park/profile" });
  },

  updateProfile(body) {
    return request({
      path: "/api/public/park/profile/update",
      method: "POST",
      data: body || {},
    });
  },

  bindTenant(code) {
    return request({
      path: "/api/public/park/profile/bind",
      method: "POST",
      data: { code },
    });
  },

  activities() {
    return request({
      path: "/api/public/park/activities",
      query: { park: park(), appId: ownAppId() },
    });
  },

  activityDetail(id) {
    return request({
      path: "/api/public/park/activity/detail",
      query: { park: park(), appId: ownAppId(), id },
    });
  },

  activityMy() {
    return request({ path: "/api/public/park/activity/my" });
  },

  activitySignup(activityId, name, phone, note) {
    return request({
      path: "/api/public/park/activity/signup",
      method: "POST",
      data: { activityId, name, phone, note },
    });
  },

  activityCancel(activityId) {
    return request({
      path: "/api/public/park/activity/cancel",
      method: "POST",
      data: { activityId },
    });
  },

  invoices() {
    return request({ path: "/api/public/park/invoice/my" });
  },

  parking() {
    return request({ path: "/api/public/park/parking/my" });
  },

  applyParking(body) {
    return request({
      path: "/api/public/park/parking/apply",
      method: "POST",
      data: body || {},
    });
  },

  staffPatrolPlans() {
    return request({ path: "/api/public/park/staff/patrol/plans", staff: true });
  },

  staffPatrolRecord(body) {
    return request({
      path: "/api/public/park/staff/patrol/record",
      method: "POST",
      data: body || {},
      staff: true,
    });
  },

  bills() {
    return request({ path: "/api/public/park/bill/my" });
  },

  uploadImage(filePath, kind) {
    const token = session.getToken();
    return new Promise(function (resolve, reject) {
      wx.uploadFile({
        url: session.getApiBase() + "/api/public/park/upload?kind=" + (kind || "repair"),
        filePath: filePath,
        name: "file",
        header: token ? { Authorization: "Bearer " + token } : {},
        success: function (res) {
          var data = {};
          try {
            data = JSON.parse(res.data || "{}");
          } catch (error) {
            data = {};
          }
          // 401 由此处统一收口：清会话并抛出带 code=401 的错误，页面据此重登。
          if (res.statusCode === 401 || data.code === 401) {
            session.clear();
            var expired = new Error(data.message || "登录已过期，请重新进入小程序");
            expired.code = 401;
            reject(expired);
            return;
          }
          // 2xx 也可能是业务失败（code !== 0），且只有拿到直链才算上传成功。
          var payload = data.data || data;
          if (
            res.statusCode >= 200 &&
            res.statusCode < 300 &&
            (typeof data.code !== "number" || data.code === 0) &&
            payload.url
          ) {
            resolve(payload);
            return;
          }
          reject(new Error(data.message || "上传失败"));
        },
        fail: function () {
          reject(new Error("上传失败，请检查网络"));
        },
      });
    });
  },

  myApprovals() {
    return request({ path: "/api/public/park/approval/my" });
  },

  approvalAct(id, action, comment) {
    return request({
      path: "/api/public/park/approval/act",
      method: "POST",
      data: { id, action, comment: comment || "" },
    });
  },

  orders() {
    return request({ path: "/api/public/park/order/my" });
  },

  orderPayParams(orderId) {
    return request({
      path: "/api/public/park/order/pay-params",
      method: "POST",
      data: { orderId },
    });
  },

  resources() {
    return request({
      path: "/api/public/park/resources",
      query: { park: park(), appId: ownAppId() },
    });
  },

  resourceDetail(id) {
    return request({
      path: "/api/public/park/resource/detail",
      query: { park: park(), appId: ownAppId(), id },
    });
  },

  reservations() {
    return request({ path: "/api/public/park/reservation/my" });
  },

  createReservation(body) {
    return request({
      path: "/api/public/park/reservation/create",
      method: "POST",
      data: body || {},
    });
  },

  cancelReservation(id) {
    return request({
      path: "/api/public/park/reservation/cancel",
      method: "POST",
      data: { id },
    });
  },

  workOrders() {
    return request({ path: "/api/public/park/workorder/my" });
  },

  workOrderDetail(id) {
    return request({
      path: "/api/public/park/workorder/detail",
      query: { id },
    });
  },

  createWorkOrder(body) {
    return request({
      path: "/api/public/park/workorder/create",
      method: "POST",
      data: body || {},
    });
  },

  rateWorkOrder(id, rating, comment) {
    return request({
      path: "/api/public/park/workorder/rate",
      method: "POST",
      data: { id, rating, comment: comment || "" },
    });
  },

  staffBind(phone, staffCode) {
    return request({
      path: "/api/public/park/staff/bind",
      method: "POST",
      data: { park: park(), phone, staffCode },
    });
  },

  staffWorkbench() {
    return request({ path: "/api/public/park/staff/workbench", staff: true });
  },

  staffApprovals() {
    return request({ path: "/api/public/park/staff/approvals", staff: true });
  },

  staffApprovalAct(id, action, comment) {
    return request({
      path: "/api/public/park/staff/approval/act",
      method: "POST",
      data: { id, action, comment: comment || "" },
      staff: true,
    });
  },

  staffReservations() {
    return request({
      path: "/api/public/park/staff/reservations",
      query: { page: 1, pageSize: 50, kind: "", status: "", keyword: "" },
      staff: true,
    });
  },

  staffCheckin(code) {
    return request({
      path: "/api/public/park/staff/reservation/checkin",
      method: "POST",
      data: { code },
      staff: true,
    });
  },

  staffWorkOrders() {
    return request({
      path: "/api/public/park/staff/workorders",
      query: { page: 1, pageSize: 50, category: "", status: "", keyword: "" },
      staff: true,
    });
  },

  staffWorkOrderAct(id, action, note, result, feeAmount) {
    return request({
      path: "/api/public/park/staff/workorder/act",
      method: "POST",
      data: {
        id,
        action,
        note: note || "",
        result: result || "",
        images: [],
        feeAmount: Number(feeAmount) || 0,
      },
      staff: true,
    });
  },

  // 访客 AI 客服：公开通道只认 siteKey + 访客令牌。GET 的令牌走 x-desk-token 头
  // （request.js 按 options.deskToken 追加），POST 的令牌按后端契约放请求体。
  deskOpenSession(body) {
    return request({
      path: "/api/public/service-desk/open/session",
      method: "POST",
      data: body || {},
    });
  },

  deskMessages(conversationId, token, afterId) {
    return request({
      path: "/api/public/service-desk/open/messages/" + conversationId,
      query: { afterId: afterId || 0 },
      deskToken: token,
    });
  },

  deskSend(conversationId, token, content) {
    return request({
      path: "/api/public/service-desk/open/messages/" + conversationId,
      method: "POST",
      data: { token: token, content: content, contentType: "text" },
    });
  },
};
