const app = getApp();
const api = require("../../utils/api");
const session = require("../../utils/session");

// 建会话的最小间隔：失败重试或反复进入时，5 秒内不再重复请求。
const OPEN_THROTTLE_MS = 5000;

Page({
  data: {
    loading: true,
    error: "",
    siteName: "",
    messages: [],
    input: "",
    sending: false,
    conversationId: 0,
    token: "",
    lastId: 0,
    scrollInto: "",
  },

  onLoad() {
    app.ensureReady().then((bootstrap) => {
      const site = (bootstrap && bootstrap.site) || {};
      if (!site.deskSiteKey) {
        this.setData({
          loading: false,
          error: "园区尚未开通 AI 客服，请联系园区管理员",
        });
        return;
      }
      this.setData({ siteName: site.name || "园区客服" });
      this.open(site.deskSiteKey);
    });
  },

  onUnload() {
    this.stopPolling();
  },

  stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  open(siteKey) {
    // 客户端节流：距上次建会话尝试不足 OPEN_THROTTLE_MS 时直接返回，避免失败重试或反复进入时连打接口。
    const now = Date.now();
    if (this.lastOpenAt && now - this.lastOpenAt < OPEN_THROTTLE_MS) return;
    this.lastOpenAt = now;
    // 重试或重复触发时先停掉旧定时器并防重入，避免叠加多个轮询。
    this.stopPolling();
    if (this.opening) return;
    this.opening = true;
    const customer = session.getCustomer();
    api
      .deskOpenSession({
        siteKey,
        nickname: customer.nickname || "",
        contact: customer.phone || "",
        sourceUrl: "miniprogram://park",
      })
      .then((data) => {
        const payload = data || {};
        if (!payload.token || !payload.conversationId) {
          this.setData({
            loading: false,
            error: payload.message || "客服会话创建失败",
          });
          return;
        }
        const messages = Array.isArray(payload.messages) ? payload.messages : [];
        const lastId = messages.length ? messages[messages.length - 1].id : 0;
        this.setData({
          loading: false,
          token: payload.token,
          conversationId: payload.conversationId,
          messages,
          lastId,
          scrollInto: messages.length ? `msg-${lastId}` : "",
        });
        this.stopPolling();
        this.timer = setInterval(() => this.poll(), 3000);
      })
      .catch((error) => {
        this.setData({
          loading: false,
          error: (error && error.message) || "客服会话创建失败",
        });
      })
      .then(() => {
        this.opening = false;
      });
  },

  poll() {
    if (!this.data.token || !this.data.conversationId || this.polling) return;
    this.polling = true;
    api
      .deskMessages(this.data.conversationId, this.data.token, this.data.lastId)
      .then((data) => {
        const next = Array.isArray((data || {}).messages) ? data.messages : [];
        if (!next.length) return;
        const messages = this.data.messages.concat(next);
        const lastId = next[next.length - 1].id;
        this.setData({
          messages,
          lastId,
          scrollInto: `msg-${lastId}`,
        });
      })
      .catch((error) => {
        // 401 说明访客令牌已失效、且 core 已清会话：停止轮询并提示重新进入，而不是每 3 秒静默重试。
        if (error && error.code === 401) {
          this.stopPolling();
          this.setData({ error: "客服会话已过期，请退出后重新进入" });
        }
        // 其余网络错误不打断会话，下一个周期重试。
      })
      .then(() => {
        this.polling = false;
      });
  },

  onInput(event) {
    this.setData({ input: event.detail.value });
  },

  send() {
    const content = String(this.data.input || "").trim();
    if (!content || this.data.sending) return;
    this.setData({ sending: true });
    api
      .deskSend(this.data.conversationId, this.data.token, content)
      .then((message) => {
        const payload = message || {};
        const messages = payload.id
          ? this.data.messages.concat([payload])
          : this.data.messages;
        const lastId = payload.id || this.data.lastId;
        this.setData({
          sending: false,
          input: "",
          messages,
          lastId,
          scrollInto: `msg-${lastId}`,
        });
      })
      .catch((error) => {
        this.setData({ sending: false });
        wx.showToast({
          title: (error && error.message) || "发送失败",
          icon: "none",
        });
      });
  },
});
