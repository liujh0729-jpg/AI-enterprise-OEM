/**
 * 新媒体矩阵运营（CreatorHub 复刻）的模块注册表与共享 UI 原语。
 *
 * 营销面板是单文件 IIFE；本文件与 marketing-app.js 及 hub-*.js 各模块共享同一个
 * window 全局，通过 window.__AWBHUB__ 协作：
 * - core：由 marketing-app.js 在启动时注入（h、t、api、状态 S、通用组件、刷新）。
 * - views：各模块自注册的视图（function (ctx) -> DOM）。子页面的 key 形如
 *   'overview'、'accounts'、'collections'、'monitor'、'hub'、'growth'、
 *   'publish'、'queue'、'download'、'risk'、'notify'、'settings'、'talent'（达人建联）、
 *   'balcony'（空置平台）等；同一 key 可注册多个，按注册顺序全部渲染。
 *   AI 助手不在这里实现：统一走宿主 DSH 的 AI Agent 右栏（页顶 ✦ AI Agent 按钮）。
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

  // 新媒体矩阵支持的平台（CreatorHub 平台 + GEO 渠道账号来源平台）。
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
    { key: 'youtube', label: 'YouTube', color: '#ff0000' },
    { key: 'toutiao', label: '今日头条', color: '#f85959' },
    { key: 'wechat_mp', label: '微信公众号', color: '#07c160' },
    { key: 'zhihu', label: '知乎', color: '#0066ff' },
    { key: 'baijiahao', label: '百家号', color: '#2932e1' },
    { key: 'sohu', label: '搜狐号', color: '#f60' },
    { key: 'netease', label: '网易号', color: '#d92b2b' },
    { key: 'baidu_baike', label: '百度百科', color: '#2932e1' },
    { key: 'wechat_channels', label: '微信视频号', color: '#fa9d3b' },
    { key: 'xiaohongshu', label: '小红书', color: '#ff2442' }
  ]

  // 导航条目的中英文文案（key 与 NAV_GROUPS 的 item.key 对应；label 保留中文兼容旧引用）。
  hub.text['hub.nav.item.overview'] = { zh: '指挥概览', en: 'Command overview' }
  hub.text['hub.nav.item.media-hub'] = { zh: '汇总预览库', en: 'Media library' }
  hub.text['hub.nav.item.accounts'] = { zh: '账号矩阵', en: 'Account matrix' }
  hub.text['hub.nav.item.publish'] = { zh: '矩阵群发', en: 'Matrix publish' }
  hub.text['hub.nav.item.queue'] = { zh: '任务队列', en: 'Task queue' }
  hub.text['hub.nav.item.publish-records'] = { zh: '发布记录', en: 'Publish records' }
  hub.text['hub.nav.item.autocomment'] = { zh: '自动评论', en: 'Auto-comment' }
  hub.text['hub.nav.item.pick'] = { zh: '选品', en: 'Content picks' }
  hub.text['hub.nav.item.drafts'] = { zh: '草稿箱', en: 'Draft box' }
  hub.text['hub.nav.item.transcript'] = { zh: '文案提取', en: 'Transcript' }
  hub.text['hub.nav.item.video-package'] = { zh: '短视频制作包', en: 'Video package' }
  hub.text['hub.nav.item.production-plan'] = { zh: '制作方案', en: 'Production plan' }
  hub.text['hub.nav.item.lead-pool'] = { zh: '线索池', en: 'Lead pool' }
  hub.text['hub.nav.item.hub'] = { zh: '矩阵数据与私信', en: 'Matrix data & DMs' }
  hub.text['hub.nav.item.analytics'] = { zh: '数据分析', en: 'Analytics' }
  hub.text['hub.nav.item.matrix-plan'] = { zh: '矩阵计划', en: 'Matrix plan' }
  hub.text['hub.nav.item.engagement'] = { zh: '互动', en: 'Engagement' }
  hub.text['hub.nav.item.growth'] = { zh: '增长监控', en: 'Growth monitor' }
  hub.text['hub.nav.item.local-geo'] = { zh: 'AI 搜索可见度', en: 'AI search visibility' }
  hub.text['hub.nav.item.report'] = { zh: '报表与洞察', en: 'Reports & insights' }
  hub.text['hub.nav.item.download'] = { zh: '链接下载', en: 'Link download' }
  hub.text['hub.nav.item.ytdlp'] = { zh: '链接解析下载', en: 'yt-dlp download' }
  hub.text['hub.nav.item.sniffer'] = { zh: '资源嗅探', en: 'Resource sniffer' }
  hub.text['hub.nav.item.resource'] = { zh: '资源下载', en: 'Resource download' }
  hub.text['hub.nav.item.link-convert'] = { zh: '链接转化', en: 'Link convert' }
  hub.text['hub.nav.item.content-engine'] = { zh: 'GEO 内容引擎', en: 'GEO content engine' }
  hub.text['hub.nav.item.compliance'] = { zh: '合规扫描', en: 'Compliance scan' }
  hub.text['hub.nav.item.growth-playbook'] = { zh: '增长方法', en: 'Growth playbook' }
  hub.text['hub.nav.item.trade'] = { zh: '外贸线索', en: 'Trade leads' }
  hub.text['hub.nav.item.project-sales'] = { zh: '项目商机', en: 'Project opportunities' }
  hub.text['hub.nav.item.credentials'] = { zh: '平台授权', en: 'Credentials' }
  hub.text['hub.nav.item.capabilities'] = { zh: '渠道连接', en: 'Channel connections' }
  hub.text['hub.nav.item.risk'] = { zh: '风控中心', en: 'Risk center' }
  hub.text['hub.nav.item.notify'] = { zh: '通知渠道', en: 'Notifications' }
  hub.text['hub.nav.item.skills'] = { zh: '技能库', en: 'Skills' }
  hub.text['hub.nav.item.settings'] = { zh: '系统设置', en: 'Settings' }
  hub.text['hub.nav.item.talent'] = { zh: '达人建联', en: 'Creator outreach' }
  hub.text['hub.nav.group.operate'] = { zh: '运营与分发', en: 'Operate & distribute' }
  hub.text['hub.nav.group.playbook'] = { zh: '方法与合规', en: 'Methods & compliance' }
  hub.text['hub.nav.group.security'] = { zh: '安全与系统', en: 'Security & system' }
  // 导航子分组标题的文案（中英文），由 marketing-app.js 经 t() 渲染。
  hub.text['hub.nav.sub.publish'] = { zh: '发布与分发', en: 'Publish & distribute' }
  hub.text['hub.nav.sub.content'] = { zh: '内容与运营', en: 'Content & operations' }
  hub.text['hub.nav.sub.insight'] = { zh: '数据与增长', en: 'Data & growth' }
  hub.text['hub.nav.sub.download'] = { zh: '下载与资源', en: 'Download & resources' }

  // 左侧导航：分组 → 条目（key 对应 views 注册 key）。
  // 组内可用 { type: 'subheader', label } 插入子分组标题（label 为 hub.text 的键）；
  // 它只是视觉分隔，没有 key，hub.navItems() 会跳过，不会成为可导航的视图。
  // badge 保留渲染能力（见 marketing-app.js），但这里不写死任何数字：
  // 真实计数应由视图按接口数据写入，没有数据时不显示。
  hub.NAV_GROUPS = [
    { key: 'main', label: '', items: [
      { key: 'overview', label: '指挥概览', labelKey: 'hub.nav.item.overview', icon: '●' },
      { key: 'media-hub', label: '汇总预览库', labelKey: 'hub.nav.item.media-hub', icon: '▦' },
      { key: 'accounts', label: '账号矩阵', labelKey: 'hub.nav.item.accounts', icon: '▣' }
    ] },
    // 「采集与监控」已迁到「智慧分析 → 数据采集」（panel/collect-views.ts），这里不再列出。
    { key: 'operate', label: '运营与分发', labelKey: 'hub.nav.group.operate', items: [
      { type: 'subheader', label: 'hub.nav.sub.publish' },
      { key: 'publish', label: '矩阵群发', labelKey: 'hub.nav.item.publish', icon: '➤' },
      { key: 'queue', label: '任务队列', labelKey: 'hub.nav.item.queue', icon: '☷' },
      { key: 'publish-records', label: '发布记录', labelKey: 'hub.nav.item.publish-records', icon: '☰' },
      { key: 'autocomment', label: '自动评论', labelKey: 'hub.nav.item.autocomment', icon: '✎' },
      { type: 'subheader', label: 'hub.nav.sub.content' },
      { key: 'pick', label: '选品', labelKey: 'hub.nav.item.pick', icon: '★' },
      { key: 'drafts', label: '草稿箱', labelKey: 'hub.nav.item.drafts', icon: '▤' },
      { key: 'transcript', label: '文案提取', labelKey: 'hub.nav.item.transcript', icon: '❞' },
      { key: 'video-package', label: '短视频制作包', labelKey: 'hub.nav.item.video-package', icon: '▷' },
      { key: 'production-plan', label: '制作方案', labelKey: 'hub.nav.item.production-plan', icon: '▥' },
      { type: 'subheader', label: 'hub.nav.sub.insight' },
      { key: 'lead-pool', label: '线索池', labelKey: 'hub.nav.item.lead-pool', icon: '◎' },
      { key: 'hub', label: '矩阵数据与私信', labelKey: 'hub.nav.item.hub', icon: '≡' },
      { key: 'analytics', label: '数据分析', labelKey: 'hub.nav.item.analytics', icon: '◔' },
      { key: 'matrix-plan', label: '矩阵计划', labelKey: 'hub.nav.item.matrix-plan', icon: '▤' },
      { key: 'engagement', label: '互动', labelKey: 'hub.nav.item.engagement', icon: '♡' },
      { key: 'growth', label: '增长监控', labelKey: 'hub.nav.item.growth', icon: '↗' },
      { key: 'local-geo', label: 'AI 搜索可见度', labelKey: 'hub.nav.item.local-geo', icon: '◉' },
      { key: 'report', label: '报表与洞察', labelKey: 'hub.nav.item.report', icon: '◫' },
      { type: 'subheader', label: 'hub.nav.sub.download' },
      { key: 'download', label: '链接下载', labelKey: 'hub.nav.item.download', icon: '⤓' },
      { key: 'ytdlp', label: '链接解析下载', labelKey: 'hub.nav.item.ytdlp', icon: '⇣' },
      { key: 'sniffer', label: '资源嗅探', labelKey: 'hub.nav.item.sniffer', icon: '⛶' },
      { key: 'resource', label: '资源下载', labelKey: 'hub.nav.item.resource', icon: '⇩' },
      { key: 'link-convert', label: '链接转化', labelKey: 'hub.nav.item.link-convert', icon: '⇄' }
    ] },
    { key: 'playbook', label: '方法与合规', labelKey: 'hub.nav.group.playbook', items: [
      { key: 'content-engine', label: 'GEO 内容引擎', labelKey: 'hub.nav.item.content-engine', icon: '✎' },
      { key: 'compliance', label: '合规扫描', labelKey: 'hub.nav.item.compliance', icon: '⚠' },
      { key: 'growth-playbook', label: '增长方法', labelKey: 'hub.nav.item.growth-playbook', icon: '↗' },
      { key: 'trade', label: '外贸线索', labelKey: 'hub.nav.item.trade', icon: '⇆' },
      { key: 'project-sales', label: '项目商机', labelKey: 'hub.nav.item.project-sales', icon: '◈' }
    ] },
    { key: 'security', label: '安全与系统', labelKey: 'hub.nav.group.security', items: [
      { key: 'credentials', label: '平台授权', labelKey: 'hub.nav.item.credentials', icon: '⚿' },
      { key: 'capabilities', label: '渠道连接', labelKey: 'hub.nav.item.capabilities', icon: '⇄' },
      { key: 'risk', label: '风控中心', labelKey: 'hub.nav.item.risk', icon: '◇' },
      { key: 'notify', label: '通知渠道', labelKey: 'hub.nav.item.notify', icon: '♫' },
      { key: 'skills', label: '技能库', labelKey: 'hub.nav.item.skills', icon: '⌘' },
      { key: 'settings', label: '系统设置', labelKey: 'hub.nav.item.settings', icon: '⚙' },
      { key: 'talent', label: '达人建联', labelKey: 'hub.nav.item.talent', icon: '◎' }
    ] }
  ]

  // 是否为导航条目（子分组标题只是分隔，没有 key）。
  hub.isNavItem = function (entry) {
    return Boolean(entry && entry.key && entry.type !== 'subheader')
  }

  // 扁平化所有可导航条目；子分组标题（type: 'subheader'）不计入。
  hub.navItems = function () {
    var out = []
    for (var i = 0; i < hub.NAV_GROUPS.length; i += 1) {
      for (var j = 0; j < hub.NAV_GROUPS[i].items.length; j += 1) {
        if (hub.isNavItem(hub.NAV_GROUPS[i].items[j])) out.push(hub.NAV_GROUPS[i].items[j])
      }
    }
    return out
  }

  // 某个导航 key 的定位：分组名、所属子分组名与条目本身（面包屑用）。
  hub.locate = function (key) {
    for (var i = 0; i < hub.NAV_GROUPS.length; i += 1) {
      var group = hub.NAV_GROUPS[i]
      var subheader = ''
      for (var j = 0; j < group.items.length; j += 1) {
        var entry = group.items[j]
        if (entry.type === 'subheader') { subheader = entry.label || ''; continue }
        if (entry.key === key) return { group: group, subheader: subheader, item: entry }
      }
    }
    return null
  }

  hub.platform = function (key) {
    for (var i = 0; i < hub.PLATFORMS.length; i += 1) if (hub.PLATFORMS[i].key === key) return hub.PLATFORMS[i]
    return null
  }
})(window)
