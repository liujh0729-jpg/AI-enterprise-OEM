const api = require("../../utils/api");
const auth = require("../../utils/auth");

Page({
  data: {
    categories: ["报修", "投诉建议", "保洁", "其他"],
    categoryValues: ["REPAIR", "COMPLAINT", "CLEANING", "OTHER"],
    categoryIndex: 0,
    urgency: ["普通", "紧急", "不急"],
    urgencyValues: ["NORMAL", "HIGH", "LOW"],
    urgencyIndex: 0,
    title: "",
    description: "",
    location: "",
    images: [],
    failedImages: [],
    uploading: false,
    submitting: false,
  },

  onLoad() {
    this.dirty = false;
  },

  onUnload() {
    this.clearDirty();
  },

  markDirty() {
    if (this.dirty) return;
    this.dirty = true;
    if (typeof wx.enableAlertBeforeUnload === "function") {
      wx.enableAlertBeforeUnload({ message: "离开后已填写的内容不会保存，确定离开吗？" });
    }
  },

  clearDirty() {
    if (!this.dirty) return;
    this.dirty = false;
    if (typeof wx.disableAlertBeforeUnload === "function") {
      wx.disableAlertBeforeUnload();
    }
  },

  onCategoryChange(event) {
    this.setData({ categoryIndex: Number(event.detail.value) });
    this.markDirty();
  },

  onUrgencyChange(event) {
    this.setData({ urgencyIndex: Number(event.detail.value) });
    this.markDirty();
  },

  onInput(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [field]: event.detail.value });
    this.markDirty();
  },

  goList() {
    wx.navigateTo({ url: "/pages/repair/list" });
  },

  chooseImages() {
    if (this.data.uploading) {
      wx.showToast({ title: "图片上传中，请稍候", icon: "none" });
      return;
    }
    const remain = 9 - this.data.images.length - this.data.failedImages.length;
    if (remain <= 0) return;
    wx.chooseMedia({
      count: remain,
      mediaType: ["image"],
      success: (res) => {
        const files = (res.tempFiles || []).map((item) => item.tempFilePath);
        this.uploadFiles(files);
      },
    });
  },

  uploadFiles(files) {
    if (!files.length || this.data.uploading) return;
    this.setData({ uploading: true });
    // 逐张容错：单张失败不丢弃其它已成功图片，失败项留待重试或移除。
    const tasks = files.map((file) =>
      api.uploadImage(file, "repair").then(
        (item) => ({ ok: !!(item && item.url), url: (item && item.url) || "", file: file }),
        () => ({ ok: false, url: "", file: file }),
      ),
    );
    Promise.all(tasks)
      .then((results) => {
        const urls = [];
        const failed = [];
        results.forEach((result) => {
          if (result.ok) urls.push(result.url);
          else failed.push(result.file);
        });
        const patch = { uploading: false };
        if (urls.length) patch.images = this.data.images.concat(urls);
        if (failed.length) patch.failedImages = this.data.failedImages.concat(failed);
        this.setData(patch);
        if (urls.length) this.markDirty();
        if (failed.length) {
          wx.showToast({
            title: failed.length + " 张图片上传失败，可点击失败图片重试或移除",
            icon: "none",
          });
        }
      })
      .catch(() => {
        this.setData({ uploading: false });
        wx.showToast({ title: "上传失败，请重试", icon: "none" });
      });
  },

  onFailedImageTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!this.data.failedImages[index]) return;
    wx.showActionSheet({
      itemList: ["重试上传", "移除"],
      success: (res) => {
        if (res.tapIndex === 0) this.retryFailedImage(index);
        else if (res.tapIndex === 1) this.removeFailedImage(index);
      },
    });
  },

  retryFailedImage(index) {
    const file = this.data.failedImages[index];
    if (!file) return;
    if (this.data.uploading) {
      wx.showToast({ title: "图片上传中，请稍候", icon: "none" });
      return;
    }
    this.setData({ uploading: true });
    api
      .uploadImage(file, "repair")
      .then((item) => {
        const failedImages = this.data.failedImages.slice();
        failedImages.splice(index, 1);
        const patch = { uploading: false, failedImages: failedImages };
        if (item && item.url) patch.images = this.data.images.concat([item.url]);
        this.setData(patch);
        if (item && item.url) this.markDirty();
      })
      .catch((error) => {
        this.setData({ uploading: false });
        wx.showToast({
          title: (error && error.message) || "仍上传失败，请稍后重试",
          icon: "none",
        });
      });
  },

  removeFailedImage(index) {
    const failedImages = this.data.failedImages.slice();
    failedImages.splice(index, 1);
    this.setData({ failedImages: failedImages });
  },

  removeImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    const images = this.data.images.slice();
    images.splice(index, 1);
    this.setData({ images });
    this.markDirty();
  },

  submit() {
    if (this.data.submitting) return;
    if (this.data.uploading) {
      wx.showToast({ title: "图片上传中，请稍候", icon: "none" });
      return;
    }
    if (!this.data.title.trim()) {
      wx.showToast({ title: "请填写问题标题", icon: "none" });
      return;
    }
    this.setData({ submitting: true });
    auth
      .ensureLogin()
      .then(() =>
        api.createWorkOrder({
          category: this.data.categoryValues[this.data.categoryIndex],
          title: this.data.title,
          description: this.data.description,
          location: this.data.location,
          urgency: this.data.urgencyValues[this.data.urgencyIndex],
          images: this.data.images,
        }),
      )
      .then(() => {
        this.clearDirty();
        wx.showToast({ title: "已提交", icon: "success" });
        this.setData({
          title: "",
          description: "",
          location: "",
          images: [],
          submitting: false,
        });
        setTimeout(() => wx.navigateTo({ url: "/pages/repair/list" }), 600);
      })
      .catch((error) => {
        this.setData({ submitting: false });
        wx.showToast({
          title: (error && error.message) || "提交失败",
          icon: "none",
        });
      });
  },
});
