/**
 * 新媒体矩阵运营（CreatorHub 复刻）的模块注册表与共享 UI 原语。
 *
 * 营销面板是单文件 IIFE；本文件与 marketing-app.js 及 hub-*.js 各模块共享同一个
 * window 全局，通过 window.__AWBHUB__ 协作：
 * - core：由 marketing-app.js 在启动时注入（h、t、api、状态 S、通用组件、刷新）。
 * - views：各模块自注册的视图（function (ctx) -> DOM）。子页面的 key 形如
 *   'overview'、'ai'、'accounts'、'collections'、'monitor'、'hub'、'growth'、
 *   'publish'、'queue'、'download'、'risk'、'notify'、'settings'、'talent'（达人建联）、
 *   'balcony'（空置平台）等；同一 key 可注册多个，按注册顺序全部渲染。
 *
 * 无构建步骤，保持 ES5 风格（var / function）。
 */
;(function (window) {
  'use strict'

  var hub = window.__AWBHUB__ || (window.__AWBHUB__ = {
    core: null,
    views: {},
    // 视图模块自带的文案：key -> 中文文案（英文可选 AWBHUB_TEXT.en）。
    text: {},
    // 导航：分组与条目由本文件维护，营销面板负责渲染。
    nav: [],
    register: function (key, render) {
      (this.views[key] = this.views[key] || []).push(render)
      return render
    },
    render: function (key, ctx) {
      var self = window.__AWBHUB__
      return (self.views[key] || []).map(function (render) { return render(ctx || self.core) }, self)
    },
    has: function (key) {
      return Boolean(this.views[key] && this.views[key].length)
    }
  })

  // 当前这版复刻支持的 11 个平台（与 CreatorHub 一致）。
  hub.PLATFORMS = [
    { key: 'douyin', label: '抖音', color: '#fe2c55' },
    { key: 'xhs', label: '小红书', color: '#ff2442' },
    { key: 'rednote', label: '海外小红书', color: '#e11d48' },
    { key: 'kuaishou', label: '快手', color: '#ff7902' },
    { key: 'channels', label: '视频号', color: '#07c160' },
    { key: 'tiktok', label: 'TikTok', color: '#00b8b2' },
    { key: 'bilibili', label: '哔哩哔哩', color: '#00aeec' },
    { key: 'instagram', label: 'Instagram', color: '#e1306c' },
    { key: 'twitter', label: 'Twitter', color: '#1d9bf0' },
    { key: 'facebook', label: 'Facebook', color: '#1877f2' },
    { key: 'youtube', label: 'YouTube', color: '#ff0000' }
  ]

  // 左侧导航：分组 → 条目（key 对应 views 注册 key）。
  hub.NAV_GROUPS = [
    { key: 'main', label: '', items: [
      { key: 'overview', label: '指挥概览', icon: '●' },
      { key: 'ai', label: 'AI 助手', icon: '✦' },
      { key: 'media-hub', label: '汇总预览库', icon: '▦' },
      { key: 'accounts', label: '账号矩阵', icon: '▣', badge: '11' }
    ] },    { key: 'collect', label: '采集与监控', items: [
      { key: 'feed', label: '首页推荐流', icon: '✧', badge: '1' },
      { key: 'collect', label: '关键词采集', icon: '⌕' },
      { key: 'monitor', label: '主页作品监控', icon: '◫' },
      { key: 'comments', label: '评论监控', icon: '❝' },
      { key: 'danmaku', label: '弹幕监控', icon: '☵' }
    ] },
    { key: 'operate', label: '运营与分发', items: [
      { key: 'pick', label: '选品', icon: '★' },
      { key: 'hub', label: '矩阵数据与私信', icon: '≡' },
      { key: 'analytics', label: '数据分析', icon: '◔' },
      { key: 'matrix-plan', label: '矩阵计划', icon: '▤' },
      { key: 'engagement', label: '互动', icon: '♡' },
      { key: 'growth', label: '增长监控', icon: '↗', badge: '2' },
      { key: 'publish', label: '矩阵群发', icon: '➤', badge: '1' },
      { key: 'publish-records', label: '发布记录', icon: '☰' },
      { key: 'autocomment', label: '自动评论', icon: '✎' },
      { key: 'queue', label: '任务队列', icon: '☷', badge: '11' },
      { key: 'download', label: '链接下载', icon: '⤓' },
      { key: 'ytdlp', label: '链接解析下载', icon: '⇣' },
      { key: 'sniffer', label: '资源嗅探', icon: '⛶' },
      { key: 'resource', label: '资源下载', icon: '⇩' },
      { key: 'link-convert', label: '链接转化', icon: '⇄' },
      { key: 'report', label: '报表与洞察', icon: '◫' }
    ] },
    { key: 'security', label: '安全与系统', items: [
      { key: 'credentials', label: '平台授权', icon: '⚿' },
      { key: 'risk', label: '风控中心', icon: '◇' },
      { key: 'notify', label: '通知渠道', icon: '♫' },
      { key: 'skills', label: '技能库', icon: '⌘' },
      { key: 'settings', label: '系统设置', icon: '⚙' },
      { key: 'talent', label: '达人建联', icon: '◎' }
    ] }
  ]

  hub.navItems = function () {
    var out = []
    for (var i = 0; i < hub.NAV_GROUPS.length; i += 1) {
      for (var j = 0; j < hub.NAV_GROUPS[i].items.length; j += 1) out.push(hub.NAV_GROUPS[i].items[j])
    }
    return out
  }

  hub.platform = function (key) {
    for (var i = 0; i < hub.PLATFORMS.length; i += 1) if (hub.PLATFORMS[i].key === key) return hub.PLATFORMS[i]
    return null
  }
})(window)
