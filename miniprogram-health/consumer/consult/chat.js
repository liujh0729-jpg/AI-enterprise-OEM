const api = require("../../utils/api");
const auth = require("../../utils/auth");
const format = require("../../utils/format");
const request = require("../../utils/request");

const POLL_MS = 3000;

Page({
  data: {
    loading: true,
    error: "",
    notice: "",
    messages: [],
    input: "",
    sending: false,
    scrollTo: "",
    consulting: false,
  },

  onLoad(options) {
    this.consultId = Number(options && options.id) || 0;
    this.lastId = 0;
  },

  onShow() {
    this.start();
  },

  onHide() {
    this.stop();
  },

  onUnload() {
    this.stop();
  },

  async start() {
    if (this.timer) return;
    try {
      await auth.requireLogin();
      const session = (await api.consultSession(this.consultId)) || {};
      this.token = session.accessToken || "";
      this.conversationId = session.conversationId || 0;
      if (!this.token || !this.conversationId) {
        throw new Error("会话未建立，请稍后重试");
      }
      this.setData({
        loading: false,
        error: "",
        consulting: true,
        notice: session.message || "",
      });
      await this.pull(true);
      // 只保留一个定时器：并发 onShow / 重试时先清旧的，避免叠加轮询。
      this.stop();
      this.timer = setInterval(() => {
        if (!this.data.sending) this.pull(false);
      }, POLL_MS);
    } catch (error) {
      this.setData({
        loading: false,
        error: error.message || "无法进入问诊会话",
      });
    }
  },

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  pull(reset) {
    // 上一次请求未返回时跳过，慢网络下避免请求叠加。
    if (this.pulling) return Promise.resolve();
    this.pulling = true;
    return request({
      path: "/api/public/service-desk/open/messages/" + this.conversationId,
      // 问诊令牌放请求头（x-desk-token），不进查询串与访问日志；后端 GET 路由头优先。
      query: { afterId: reset ? 0 : this.lastId },
      deskToken: this.token,
    })
      .then((data) => {
        const rows = ((data && data.messages) || []).map((row) => ({
          id: row.id,
          mine: row.senderType === "visitor",
          senderName: row.senderType === "visitor" ? "我" : row.senderName || "客服",
          contentType: row.contentType,
          content: row.content,
          attachmentName: row.attachmentName,
          timeText: format.shortTime(row.createdAt),
        }));
        if (!rows.length && !reset) return;
        const known = new Set(this.data.messages.map((item) => item.id));
        const fresh = reset ? rows : rows.filter((row) => !known.has(row.id));
        if (!fresh.length && !reset) return;
        const messages = reset ? rows : this.data.messages.concat(fresh);
        const last = messages[messages.length - 1];
        this.lastId = last ? last.id : this.lastId;
        this.setData({
          messages,
          scrollTo: last ? "m" + last.id : "",
        });
      })
      .catch((error) => {
        // 401：core 已清会话，令牌不会再恢复，继续轮询只会每 3 秒重复失败。
        if (error && error.code === 401) {
          this.stop();
          this.setData({
            consulting: false,
            error: "问诊会话已过期，请退出后重新进入",
          });
          return;
        }
        if (reset) {
          this.setData({
            error: error.message || "会话消息加载失败，请稍后重试",
          });
          this.stop();
        }
      })
      .then(() => {
        this.pulling = false;
      });
  },

  onInput(e) {
    this.setData({ input: e.detail.value });
  },

  async onSend() {
    const content = this.data.input.trim();
    if (!content || this.data.sending) return;
    this.setData({ sending: true, input: "" });
    try {
      const view = await request({
        path: "/api/public/service-desk/open/messages/" + this.conversationId,
        method: "POST",
        data: {
          token: this.token,
          content,
          contentType: "text",
          clientMsgId: "mp-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        },
      });
      if (view && view.id && view.id > this.lastId) {
        const message = {
          id: view.id,
          mine: true,
          senderName: "我",
          contentType: view.contentType,
          content: view.content,
          attachmentName: view.attachmentName,
          timeText: format.shortTime(view.createdAt),
        };
        this.lastId = view.id;
        const exists = this.data.messages.some((item) => item.id === view.id);
        this.setData({
          messages: exists ? this.data.messages : this.data.messages.concat(message),
          scrollTo: "m" + view.id,
          sending: false,
        });
        return;
      }
      this.setData({ sending: false });
    } catch (error) {
      this.setData({ sending: false, input: content });
      wx.showToast({ title: error.message || "发送失败", icon: "none" });
    }
  },
});
