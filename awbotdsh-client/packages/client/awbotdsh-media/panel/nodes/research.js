/**
 * 「选题参考」节点：按关键词搜索公开平台内容，给选题 / 故事 / 台词找参考。
 *
 * 只依赖 `DP.registerNode` 与选题接口：
 *   POST /api/drama/research { platform, keyword, maxResults }
 * 平台按 src/media-research.ts 支持的范围给：小红书 / 抖音 / 微信公众号；
 * 接口未落地时（404/405）显示「接口未就绪」，不崩溃、不重试。
 * 只读公开内容，不下载素材；计费提示若由后端返回则原样展示。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'research'
  var MAX_COUNT = 10
  var PLATFORMS = [
    { value: 'dy', label: '抖音' },
    { value: 'xhs', label: '小红书' },
    { value: 'wx', label: '微信公众号' }
  ]

  /** 节点私有状态：请求结果与提示都留在这里，不写共享 state。 */
  var st = {
    loading: false,
    result: null,
    error: '',
    note: '',
    controller: null,
    token: 0
  }

  function configBag() {
    var configs = DP.state.configs || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function cfg(key) {
    var value = configBag()[key]
    return value === undefined || value === null ? '' : String(value)
  }

  /** 统一走 DP.storeNodeConfig，和画布其它节点共用同一份 configs 与去抖保存。 */
  function store(key, value) {
    if (typeof DP.storeNodeConfig === 'function') {
      DP.storeNodeConfig(NODE, key, value)
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var nodeBag = configs[NODE] || (configs[NODE] = {})
    var values = nodeBag[NODE] || (nodeBag[NODE] = {})
    values[key] = value
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function messageOf(error) {
    var text = error && error.message ? error.message : String(error || '')
    return typeof DP.runtimeText === 'function' ? DP.runtimeText(text) : text
  }

  function platformValue() {
    var saved = cfg('platform')
    for (var i = 0; i < PLATFORMS.length; i += 1) {
      if (PLATFORMS[i].value === saved) return saved
    }
    return PLATFORMS[0].value
  }

  function platformLabel(value) {
    for (var i = 0; i < PLATFORMS.length; i += 1) {
      if (PLATFORMS[i].value === value) return PLATFORMS[i].label
    }
    return value
  }

  function countValue() {
    var parsed = Number(cfg('count'))
    if (!isFinite(parsed) || parsed < 1) return 5
    return Math.min(MAX_COUNT, Math.max(1, Math.round(parsed)))
  }

  function textOf(value) {
    return typeof value === 'string' ? value.trim() : ''
  }

  /** 路由缺失或方法不支持时给固定文案，其它错误保留后端原因。 */
  function friendly(error) {
    var status = error && error.status ? Number(error.status) : 0
    var message = error && error.message ? error.message : String(error || '')
    if (status === 404 || status === 405 || /HTTP 40[45]|not implemented|接口不存在|not found/i.test(message)) {
      return DP.t('node.researchNotReady')
    }
    return messageOf(error)
  }

  /* ── 结果归一（后端可能直出或包在 result 里） ─────────────── */

  function normalize(data) {
    var raw = data && typeof data === 'object' ? data : {}
    var root = raw.result && typeof raw.result === 'object' ? raw.result : raw
    var items = Array.isArray(root.items) ? root.items : Array.isArray(raw.items) ? raw.items : []
    var notices = Array.isArray(root.notices) ? root.notices : []
    return {
      platform: textOf(root.platform) || platformValue(),
      platformLabel: textOf(root.platformLabel) || textOf(raw.platformLabel) || platformLabel(textOf(root.platform) || platformValue()),
      keyword: textOf(root.keyword) || cfg('keyword').trim(),
      items: items.filter(function (item) { return item && typeof item === 'object' && !Array.isArray(item) }),
      costNote: textOf(root.costNote) || textOf(root.cost_note),
      notices: notices.filter(function (line) { return typeof line === 'string' && line.trim() }).slice(0, 4)
    }
  }

  function run() {
    if (st.loading) return
    var keyword = cfg('keyword').trim()
    st.note = ''
    if (!keyword) {
      st.error = DP.t('node.researchNeedKeyword')
      st.result = null
      render()
      return
    }
    var platform = platformValue()
    var count = countValue()
    st.token += 1
    var token = st.token
    st.loading = true
    st.error = ''
    st.result = null
    try {
      st.controller = typeof AbortController === 'function' ? new AbortController() : null
    } catch (error) {
      st.controller = null
    }
    render()
    DP.postJson('/research', { platform: platform, keyword: keyword, maxResults: count }, { signal: st.controller ? st.controller.signal : null })
      .then(function (data) {
        if (token !== st.token) return
        st.loading = false
        st.result = normalize(data)
        render()
      })
      .catch(function (error) {
        if (token !== st.token) return
        st.loading = false
        if (error && error.name === 'AbortError') return
        st.error = friendly(error)
        render()
      })
  }

  /* ── 条目字段：按常见键取值，取不到就留空，不编造 ─────────── */

  function textField(item, keys, max) {
    for (var i = 0; i < keys.length; i += 1) {
      var value = item[keys[i]]
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, max)
      if (typeof value === 'number' && isFinite(value)) return String(value)
    }
    return ''
  }

  function numberField(item, keys) {
    for (var i = 0; i < keys.length; i += 1) {
      var value = item[keys[i]]
      if (typeof value === 'number' && isFinite(value)) return Math.round(value)
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value)
    }
    return 0
  }

  function titleOf(item) {
    return textField(item, ['title', 'display_title', 'desc', 'text', 'content', 'name'], 200) || DP.t('node.researchUntitled')
  }

  function authorOf(item) {
    return textField(item, ['author', 'nickname', 'author_name', 'authorName', 'userName', 'user_name', 'name'], 80)
  }

  function summaryOf(item, title) {
    var summary = textField(item, ['summary', 'description', 'desc', 'content', 'text'], 240)
    return summary && summary !== title ? summary : ''
  }

  function urlOf(item) {
    var raw = textField(item, ['url', 'share_url', 'shareUrl', 'link'], 2000)
    return /^https?:\/\//i.test(raw) ? raw : ''
  }

  function publishedOf(item) {
    var raw = item.publishedAt || item.publish_time || item.publishTime || item.create_time || item.createTime || item.date
    if (typeof raw === 'string' && raw.trim()) {
      if (typeof DP.fmtDate === 'function') {
        var formatted = DP.fmtDate(raw.trim())
        if (formatted && formatted !== raw.trim()) return formatted
      }
      return raw.trim().slice(0, 40)
    }
    return ''
  }

  function copyText(text) {
    var value = String(text || '')
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value)
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea')
      area.value = value
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (error) { ok = false }
      document.body.removeChild(area)
      if (ok) resolve()
      else reject(new Error('copy-unsupported'))
    })
  }

  function itemHtml(item, index) {
    var title = titleOf(item)
    var author = authorOf(item)
    var summary = summaryOf(item, title)
    var url = urlOf(item)
    var date = publishedOf(item)
    var metrics = []
    var likes = numberField(item, ['likes', 'like_count', 'liked_count', 'digg_count', 'attitudes_count', 'praise_count'])
    var comments = numberField(item, ['comments', 'comment_count', 'comments_count'])
    var shares = numberField(item, ['shares', 'share_count', 'shared_count', 'forward_count'])
    var views = numberField(item, ['views', 'view_count', 'play_count', 'read_count', 'read_num', 'play'])
    if (likes) metrics.push(DP.t('node.researchLikes', { count: likes }))
    if (comments) metrics.push(DP.t('node.researchComments', { count: comments }))
    if (shares) metrics.push(DP.t('node.researchShares', { count: shares }))
    if (views) metrics.push(DP.t('node.researchViews', { count: views }))
    var meta = [author, date].filter(Boolean).concat(metrics).join(' · ')
    return '<div class="cv-card cv-card-dark">' +
      '<div class="cv-card-title">' + (url
        ? '<a href="' + DP.esc(url) + '" target="_blank" rel="noopener noreferrer">' + DP.esc(title) + '</a>'
        : DP.esc(title)) + '</div>' +
      (meta ? '<div class="cv-card-meta" title="' + DP.esc(meta) + '">' + DP.esc(meta) + '</div>' : '') +
      (summary ? '<div class="cv-card-meta cv-wrap">' + DP.esc(summary) + '</div>' : '') +
      '<div class="actions" style="gap:4px">' +
      '<button class="btn small" data-act="node:' + NODE + ':copy" data-index="' + index + '">' +
      DP.esc(DP.t('node.researchCopyTitle')) + '</button>' +
      (url ? '<a class="btn small" href="' + DP.esc(url) + '" target="_blank" rel="noopener noreferrer">' +
        DP.esc(DP.t('node.researchOpen')) + '</a>' : '') +
      '</div></div>'
  }

  /* ── 渲染 ─────────────────────────────────────────────────── */

  function stateOf() {
    if (st.loading) return { tone: 'running', text: DP.t('node.researchLoading') }
    if (st.error) return { tone: 'failed', text: st.error }
    if (st.result) return { tone: 'ready', text: DP.t('node.researchReady') }
    return { tone: 'empty', text: DP.t('node.researchIdle') }
  }

  function resultsHtml() {
    if (st.loading) {
      return '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.researchLoadingHint')) + '</div>'
    }
    if (st.error) {
      return '<div class="cv-preview is-text cv-hint-error" style="max-height:120px;overflow:auto">' +
        '<div class="cv-pre">' + DP.esc(st.error) + '</div></div>'
    }
    var result = st.result
    if (!result) {
      return '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.researchEmptyHint')) + '</div>'
    }
    var items = result.items || []
    var header = '<div class="muted is-sm">' +
      DP.esc(result.platformLabel || platformLabel(result.platform)) + ' · ' +
      DP.esc(result.keyword || cfg('keyword')) + ' · ' +
      DP.esc(DP.t('node.researchCount', { count: items.length })) + '</div>'
    if (!items.length) {
      return header + '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.researchNoResults')) + '</div>'
    }
    var cards = items.map(function (item, index) { return itemHtml(item, index) }).join('')
    var notices = (result.notices || []).map(function (line) {
      return '<div class="cv-hint is-sm">' + DP.esc(line) + '</div>'
    }).join('')
    var cost = result.costNote
      ? '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.researchCostNote', { note: result.costNote })) + '</div>'
      : ''
    return header + '<div class="cv-stack">' + cards + '</div>' + cost + notices
  }

  function body() {
    var state = stateOf()
    var loading = st.loading
    var platform = platformValue()
    var options = PLATFORMS.map(function (item) {
      return '<option value="' + DP.esc(item.value) + '"' + (item.value === platform ? ' selected' : '') + '>' +
        DP.esc(item.label) + '</option>'
    }).join('')
    return '<div class="cv-state cv-state-' + state.tone + '">' + DP.esc(state.text) + '</div>' +
      '<div class="cv-row">' +
      '<select class="dp-field-input" style="flex:0 0 112px" data-node-config="' + NODE + '" data-key="platform" title="' +
      DP.esc(DP.t('node.researchPlatform')) + '">' + options + '</select>' +
      '<input class="dp-field-input" style="flex:1 1 auto;min-width:0" data-node-config="' + NODE + '" data-key="keyword" value="' +
      DP.esc(cfg('keyword')) + '" maxlength="60" placeholder="' + DP.esc(DP.t('node.researchKeywordHint')) + '" title="' +
      DP.esc(DP.t('node.researchKeyword')) + '" />' +
      '<input class="dp-field-input" type="number" min="1" max="' + MAX_COUNT + '" step="1" style="flex:0 0 58px" data-node-config="' +
      NODE + '" data-key="count" value="' + DP.esc(cfg('count') || '5') + '" title="' + DP.esc(DP.t('node.researchCountLabel')) + '" />' +
      '<button class="btn small primary" data-act="node:' + NODE + ':run"' + (loading ? ' disabled' : '') + '>' +
      DP.esc(DP.t(loading ? 'node.researchSearching' : 'node.researchSearch')) + '</button>' +
      '</div>' +
      '<div class="cv-scroll is-soft cv-stack">' + resultsHtml() + '</div>' +
      (st.note ? '<div class="cv-hint is-sm">' + DP.esc(st.note) + '</div>' : '') +
      '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.researchReadOnlyNote')) + '</div>'
  }

  /* ── 事件：输入落盘（节点体每次重绘都会重建 DOM） ─────────── */

  document.addEventListener('input', function (event) {
    var target = event.target
    if (!target || !target.closest) return
    var field = target.closest('[data-node-config="' + NODE + '"]')
    if (!field) return
    var key = field.getAttribute('data-key') || ''
    if (key) store(key, field.value)
  })

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.research',
      icon: NODE,
      x: 60,
      y: 60,
      w: 640,
      h: 480,
      surface: 'panel',
      order: 126
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m20 20-4.2-4.2"/><path d="M8 8.5h5M8 11h5M8 13.5h3"/></svg>',
    body: body,
    fields: [],
    actions: {
      run: run,
      copy: function (button) {
        var index = Number(button && button.getAttribute ? button.getAttribute('data-index') : NaN)
        var items = st.result && Array.isArray(st.result.items) ? st.result.items : []
        var item = isFinite(index) ? items[index] : null
        if (!item) return
        st.note = ''
        copyText(titleOf(item)).then(function () {
          st.note = DP.t('node.researchCopied')
          render()
        }).catch(function (error) {
          st.error = DP.t('node.researchCopyFailed', { error: messageOf(error) })
          render()
        })
      }
    },
    status: function () {
      if (st.loading) return { text: DP.t('node.researchStateRunning'), tone: 'is-running' }
      if (st.error) return { text: DP.t('node.researchStateFailed'), tone: 'is-failed', title: st.error }
      if (st.result) return { text: DP.t('canvas.stateReady'), tone: 'is-done' }
      return { text: '', tone: '' }
    },
    locales: {
      zh: {
        'node.research': '选题参考',
        'node.researchPlatform': '平台',
        'node.researchKeyword': '关键词',
        'node.researchKeywordHint': '如：都市爽剧 逆袭',
        'node.researchCountLabel': '数量（1-10）',
        'node.researchCount': '共 {count} 条',
        'node.researchSearch': '搜索',
        'node.researchSearching': '搜索中…',
        'node.researchIdle': '输入关键词，搜索公开内容做选题参考',
        'node.researchLoading': '正在搜索公开内容…',
        'node.researchReady': '已获取选题参考',
        'node.researchEmptyHint': '先选平台、填关键词，再点「搜索」',
        'node.researchLoadingHint': '正在请求选题接口，结果出来会显示在这里',
        'node.researchNoResults': '没有找到相关公开内容',
        'node.researchNeedKeyword': '请先填写关键词',
        'node.researchNotReady': '接口未就绪：选题接口还不存在，后端接入后重试',
        'node.researchUntitled': '（无标题）',
        'node.researchLikes': '赞 {count}',
        'node.researchComments': '评 {count}',
        'node.researchShares': '转 {count}',
        'node.researchViews': '播 {count}',
        'node.researchOpen': '打开原文',
        'node.researchCopyTitle': '复制标题',
        'node.researchCopied': '标题已复制',
        'node.researchCopyFailed': '复制失败：{error}',
        'node.researchCostNote': '计费提示（后端原文）：{note}',
        'node.researchReadOnlyNote': '只读取公开内容，不下载素材，不扣创作积分；计费提示以返回为准',
        'node.researchStateRunning': '搜索中',
        'node.researchStateFailed': '查询失败'
      },
      en: {
        'node.research': 'Topic research',
        'node.researchPlatform': 'Platform',
        'node.researchKeyword': 'Keyword',
        'node.researchKeywordHint': 'e.g. urban revenge drama',
        'node.researchCountLabel': 'Count (1-10)',
        'node.researchCount': '{count} results',
        'node.researchSearch': 'Search',
        'node.researchSearching': 'Searching…',
        'node.researchIdle': 'Enter a keyword to search public content for topic ideas',
        'node.researchLoading': 'Searching public content…',
        'node.researchReady': 'Topic references loaded',
        'node.researchEmptyHint': 'Pick a platform, enter a keyword, then search',
        'node.researchLoadingHint': 'Requesting the research endpoint; results appear here',
        'node.researchNoResults': 'No matching public content found',
        'node.researchNeedKeyword': 'Enter a keyword first',
        'node.researchNotReady': 'Endpoint not ready: the research API is not wired yet; retry after backend support lands',
        'node.researchUntitled': '(untitled)',
        'node.researchLikes': '{count} likes',
        'node.researchComments': '{count} comments',
        'node.researchShares': '{count} shares',
        'node.researchViews': '{count} views',
        'node.researchOpen': 'Open',
        'node.researchCopyTitle': 'Copy title',
        'node.researchCopied': 'Title copied',
        'node.researchCopyFailed': 'Copy failed: {error}',
        'node.researchCostNote': 'Billing notice (as returned): {note}',
        'node.researchReadOnlyNote': 'Read-only public content; no asset download, no creation credits charged; billing notices follow the response',
        'node.researchStateRunning': 'Searching',
        'node.researchStateFailed': 'Search failed'
      }
    }
  })
})()
