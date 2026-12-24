/** 佣金提现：银行卡或收款码，提交即冻结对应佣金，等待站点审核打款。 */
const api = require("../../utils/api");
const auth = require("../../utils/auth");
const format = require("../../utils/format");
const upload = require("../../utils/upload");

Page({
  data: {
    themeStyle: "",
    balanceText: "",
    minWithdrawText: "",
    amount: "",
    method: "bank",
    accountName: "",
    accountNo: "",
    bankName: "",
    qrUrl: "",
    submitting: false,
    list: [],
    page: 1,
    hasMore: true,
  },

  onShow() {
    const app = getApp();
    this.setData({ themeStyle: app.globalData.themeStyle });
    app.ensureReady().then(() => this.reload());
  },

  onReachBottom() {
    if (this.data.hasMore) this.loadList(this.data.page + 1);
  },

  reload() {
    return auth
      .ensureMember()
      .then((member) => {
        this.setData({
          balanceText: format.money(member.commissionBalance),
          minWithdrawText: this.data.minWithdrawText || "",
        });
        return api.promoterCenter();
      })
      .then((center) => {
        this.setData({ minWithdrawText: format.money(center.minWithdrawCents) });
        return this.loadList(1);
      })
      .catch(auth.showError);
  },

  loadList(page) {
    return api
      .withdraws({ page: page, pageSize: 10 })
      .then((result) => {
        const rows = (result && result.list ? result.list : []).map((row) => ({
          id: row.id,
          amountText: format.money(row.amountCents),
          methodText: row.method === "qrcode" ? "收款码" : "银行卡",
          statusText: format.withdrawStatus(row.status),
          rejectReason: row.rejectReason,
          createdAt: format.dateTime(row.createdAt),
        }));
        const total = (result && result.total) || 0;
        const merged = page === 1 ? rows : this.data.list.concat(rows);
        this.setData({
          list: merged,
          page: page,
          hasMore: rows.length > 0 && merged.length < total,
        });
      })
      .catch(() => undefined);
  },

  onAmount(event) {
    this.setData({ amount: String(event.detail.value || "") });
  },

  onField(event) {
    const key = event.currentTarget.dataset.key;
    const patch = {};
    patch[key] = String(event.detail.value || "");
    this.setData(patch);
  },

  switchMethod(event) {
    this.setData({ method: event.currentTarget.dataset.method });
  },

  uploadQr() {
    upload
      .chooseImage()
      .then((path) => upload.upload(path))
      .then((result) => {
        this.setData({ qrUrl: result.url });
        wx.showToast({ title: "收款码已上传" });
      })
      .catch((error) => {
        if (error && error.message !== "已取消选择") auth.showError(error);
      });
  },

  submit() {
    if (this.data.submitting) return;
    const yuan = Number(this.data.amount || 0);
    if (!(yuan > 0)) {
      wx.showToast({ title: "请输入提现金额", icon: "none" });
      return;
    }
    const payload = {
      amountCents: Math.round(yuan * 100),
      method: this.data.method,
    };
    let targetText = "";
    if (this.data.method === "bank") {
      payload.accountName = this.data.accountName;
      payload.accountNo = this.data.accountNo;
      payload.bankName = this.data.bankName;
      const parts = [];
      if (payload.bankName) parts.push(payload.bankName);
      if (payload.accountName) parts.push("收款人 " + payload.accountName);
      if (payload.accountNo) parts.push("卡号 " + payload.accountNo);
      targetText = parts.join("，");
    } else {
      payload.qrUrl = this.data.qrUrl;
      targetText = payload.qrUrl ? "已上传收款码" : "尚未上传收款码";
    }
    const methodText = payload.method === "bank" ? "银行卡" : "收款码";
    const content =
      "提现金额：" +
      format.money(payload.amountCents) +
      "\n收款方式：" +
      methodText +
      (targetText ? "（" + targetText + "）" : "") +
      "\n提交后对应佣金立即冻结，需等待站点审核通过后打款；提交后不可撤销，请核对金额与收款信息。";
    wx.showModal({
      title: "确认提现申请",
      content: content,
      confirmText: "确认提交",
      cancelText: "再检查",
      success: (res) => {
        if (!res.confirm) return;
        this.setData({ submitting: true });
        api
          .withdrawApply(payload)
          .then(() => {
            this.setData({ submitting: false, amount: "" });
            wx.showToast({ title: "已提交，等待审核" });
            return this.reload();
          })
          .catch((error) => {
            this.setData({ submitting: false });
            auth.showError(error);
          });
      },
    });
  },
});
