/**
 * 「3D 服装素材」节点——项目内 3D 服装设计产物的浏览、预览与打开。
 *
 * 数据来自 `/garment-list?id=` + 每个款式的 `/garment?id=&garmentId=`：
 * 列出每个款式的产物（GLB / GLTF / OBJ / STL / DXF / 版型 JSON / 3D 快照 / 预览视频），
 * 可直接预览图片与视频，或在新窗口打开文件。产物统一走
 * `/drama-media/<projectId>/<file>` 预览。
 *
 * 只消费 3D 服装设计（专业服务）生成的产物；不生成 3D。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'garment-assets'
  var IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i
  var VIDEO_EXT = /\.(?:mp4|webm|mov)$/i

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.garmentNode
    if (!current || typeof current !== 'object') {
      current = state.garmentNode = {
        projectId: '',
        items: null,
        loading: false,
        pending: null,
        loadedFor: '',
        error: '',
        previewFile: ''
      }
    }
    return current
  }

  function configValue(key) {
    var configs = DP.state.configs || {}
    var bag = configs[NODE] || {}
    var values = bag[NODE] || {}
    var value = values[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function storeConfig(key, value) {
    if (typeof DP.storeNodeConfig === 'function') {
      DP.storeNodeConfig(NODE, key, value)
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[NODE] || (configs[NODE] = {})
    var values = bag[NODE] || (bag[NODE] = {})
    values[key] = value
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function projects() {
    var data = DP.state.data || {}
    return Array.isArray(data.projects) ? data.projects : []
  }

  function projectTitle(id) {
    var found = projects().filter(function (item) { return item && item.id === id })[0]
    return found ? String(found.title || found.id) : String(id || '')
  }

  function resolveProject() {
    var state = nodeState()
    var list = projects()
    var id = state.projectId
    if (!id) id = configValue('projectId') || DP.state.currentId || ''
    if (list.length) {
      var exists = list.some(function (item) { return item && item.id === id })
      if (!id || !exists) id = list[0].id
    }
    if (id) {
      state.projectId = id
      if (configValue('projectId') !== id) storeConfig('projectId', id)
    }
    return id
  }

  function apiErrorText(error) {
    var text = String(error && error.message ? error.message : error || '')
    if (/HTTP 40[45]|not implemented|not found/i.test(text)) {
      return DP.t('node.garmentAssets.endpointMissing', { interface: '/garment-list' })
    }
    return DP.runtimeText(text)
  }

  /** 读取项目下全部款式与它们的产物；逐款式拉文档，单个失败只跳过。 */
  function load(force) {
    var state = nodeState()
    var id = resolveProject()
    if (!id) {
      state.items = null
      state.error = ''
      state.loadedFor = ''
      return Promise.resolve()
    }
    if (state.loading && state.pending && state.loadedFor === id) return state.pending
    if (!force && state.loadedFor === id && state.items !== null) return Promise.resolve()
    var token = (state.token || 0) + 1
    state.token = token
    state.loading = true
    state.error = ''
    if (state.loadedFor !== id) {
      state.items = null
      state.previewFile = ''
    }
    state.loadedFor = id
    var pending = DP.api('/garment-list?id=' + encodeURIComponent(id)).then(function (data) {
      if (state.token !== token) return null
      var garments = data && Array.isArray(data.garments) ? data.garments : []
      return Promise.all(garments.map(function (summary) {
        if (!summary || !summary.id) return Promise.resolve(null)
        return DP.api('/garment?id=' + encodeURIComponent(id) + '&garmentId=' + encodeURIComponent(summary.id)).then(function (document_) {
          var artifacts = document_ && Array.isArray(document_.artifacts) ? document_.artifacts : []
          var referenceModel = document_ && document_.referenceModel && typeof document_.referenceModel === 'object'
            ? document_.referenceModel
            : null
          return {
            id: summary.id,
            title: summary.title || summary.id,
            updatedAt: summary.updatedAt || '',
            artifacts: artifacts,
            referenceModel: referenceModel
          }
        }).catch(function () {
          return { id: summary.id, title: summary.title || summary.id, updatedAt: summary.updatedAt || '', artifacts: [], referenceModel: null }
        })
      })).then(function (rows) {
        if (state.token !== token) return
        state.items = rows.filter(Boolean)
      })
    }).catch(function (error) {
      if (state.token !== token) return
      state.items = null
      state.error = error && error.message ? error.message : String(error)
    }).then(function () {
      if (state.token !== token) return
      state.loading = false
      state.pending = null
      render()
    })
    state.pending = pending
    return pending
  }

  function chip(tone, text) {
    return '<span class="cv-state' + (tone ? ' cv-state-' + tone : '') + '">' + DP.esc(text) + '</span>'
  }

  function attr(button, name) {
    return button && typeof button.getAttribute === 'function' ? String(button.getAttribute(name) || '') : ''
  }

  /** 可展示项总数：各款式的产物数 + 有参考模型的款式数。 */
  function itemCount(state) {
    if (!Array.isArray(state.items)) return 0
    return state.items.reduce(function (total, item) {
      return total + (item.artifacts ? item.artifacts.length : 0) + (item.referenceModel ? 1 : 0)
    }, 0)
  }

  /** 整个项目是否没有任何可展示内容：产物为空且也没有参考模型。 */
  function isEmpty(state) {
    return itemCount(state) === 0
  }

  function statusOf(state, id) {
    if (!id) return chip('blocked', DP.t('node.garmentAssets.noProjects'))
    if (state.loading) return chip('running', DP.t('node.garmentAssets.loading'))
    if (state.error) return chip('failed', DP.t('node.garmentAssets.failed'))
    if (!state.items) return chip('', DP.t('node.garmentAssets.idle'))
    if (isEmpty(state)) return chip('blocked', DP.t('node.garmentAssets.emptyState'))
    return chip('ready', DP.t('node.garmentAssets.ready', { count: itemCount(state) }))
  }

  function projectChips(state, id) {
    var list = projects()
    if (list.length === 0) return ''
    return '<div class="cv-chip-row">' +
      list.map(function (item) {
        if (!item || !item.id) return ''
        var active = item.id === id
        return '<button class="btn small' + (active ? ' primary' : '') + '" data-act="node:' + NODE +
          ':select" data-project="' + DP.esc(item.id) + '" title="' + DP.esc(item.title || item.id) + '">' +
          DP.esc(String(item.title || item.id)) + '</button>'
      }).join('') + '</div>'
  }

  function kindLabel(format) {
    switch (String(format || '')) {
      case 'glb': return 'GLB'
      case 'gltf': return 'GLTF'
      case 'stl': return 'STL'
      case 'patternJson': return DP.t('node.garmentAssets.kindPattern')
      case 'obj': return 'OBJ'
      case 'dxf': return 'DXF'
      case 'snapshot': return DP.t('node.garmentAssets.kindSnapshot')
      case 'previewVideo': return DP.t('node.garmentAssets.kindVideo')
      default: return String(format || '')
    }
  }

  function isImage(artifact) {
    return artifact.format === 'snapshot' || IMAGE_EXT.test(String(artifact.file || ''))
  }

  function isVideo(artifact) {
    return artifact.format === 'previewVideo' || VIDEO_EXT.test(String(artifact.file || ''))
  }

  function mediaUrl(state, artifact) {
    if (artifact.url) return String(artifact.url)
    return DP.mediaUrl(state.projectId, artifact.file || '')
  }

  function artifactHtml(state, garment, artifact) {
    var key = garment.id + '::' + (artifact.file || '')
    var open = state.previewFile === key
    var previewable = isImage(artifact) || isVideo(artifact)
    var url = mediaUrl(state, artifact)
    return '<div class="cv-list-item" data-garment-artifact="' + DP.esc(artifact.file || '') + '">' +
      '<div class="cv-row is-clip">' +
      '<span class="cv-grow cv-truncate is-sm" title="' + DP.esc(String(artifact.file || '')) + '">' +
      DP.esc(garment.title || garment.id) + ' · ' + DP.esc(kindLabel(artifact.format)) + '</span>' +
      (previewable
        ? '<button class="btn small" data-act="node:' + NODE + ':preview" data-key="' + DP.esc(key) + '">' +
          DP.esc(DP.t(open ? 'node.garmentAssets.hidePreview' : 'node.garmentAssets.preview')) + '</button>'
        : '') +
      '<a class="btn small" href="' + DP.esc(url) + '" target="_blank" rel="noopener">' +
      DP.esc(DP.t('node.garmentAssets.openFile')) + '</a>' +
      '</div>' +
      '<div class="cv-hint" title="' + DP.esc(String(artifact.file || '')) + '">' +
      DP.esc(DP.t('node.garmentAssets.createdAt', { time: DP.fmtDate(artifact.createdAt) || '—' })) +
      (artifact.bytes ? ' · ' + DP.esc(DP.t('node.garmentAssets.size', { size: formatBytes(artifact.bytes) })) : '') +
      '</div>' +
      (open
        ? isImage(artifact)
          ? '<label class="cv-media-label"><img src="' + DP.esc(url) + '" alt="' + DP.esc(garment.title || garment.id) +
            '" style="width:100%;max-height:200px;object-fit:contain;border-radius:6px" /></label>'
          : '<label class="cv-media-label"><video src="' + DP.esc(url) +
            '" controls preload="metadata" playsinline class="cv-video-md" style="border-radius:6px"></video></label>'
        : '') +
      '</div>'
  }

  /**
   * 参考模型（图片生成 3D）：款式文档的 `referenceModel`。
   * 通常是 GLB / GLTF，不能作为 img/video 预览，只给「在新窗口打开」。
   */
  function referenceHtml(state, garment) {
    var reference = garment.referenceModel
    if (!reference || typeof reference !== 'object') return ''
    var url = mediaUrl(state, reference)
    var file = String(reference.file || '')
    return '<div class="cv-list-item" data-garment-reference="' + DP.esc(file) + '">' +
      '<div class="cv-row is-clip">' +
      '<span class="cv-grow cv-truncate is-sm" title="' + DP.esc(file) + '">' +
      DP.esc(DP.t('node.garmentAssets.referenceModel')) + (reference.format ? ' · ' + DP.esc(kindLabel(reference.format)) : '') +
      '</span>' +
      '<a class="btn small" href="' + DP.esc(url) + '" target="_blank" rel="noopener">' +
      DP.esc(DP.t('node.garmentAssets.openFile')) + '</a>' +
      '</div>' +
      '<div class="cv-hint" title="' + DP.esc(file) + '">' +
      (reference.source ? DP.esc(String(reference.source)) + ' · ' : '') +
      DP.esc(DP.t('node.garmentAssets.createdAt', { time: DP.fmtDate(reference.createdAt) || '—' })) +
      (reference.bytes ? ' · ' + DP.esc(DP.t('node.garmentAssets.size', { size: formatBytes(reference.bytes) })) : '') +
      '</div>' +
      '</div>'
  }

  function formatBytes(bytes) {
    var value = Number(bytes)
    if (!isFinite(value) || value <= 0) return ''
    if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
    return Math.ceil(value / 1024) + ' KB'
  }

  function body() {
    var state = nodeState()
    var id = resolveProject()
    if (id && state.loadedFor !== id) load(false)
    var rows = Array.isArray(state.items) ? state.items : null
    var hintText
    if (!id) hintText = DP.t('node.garmentAssets.noProjectsHint')
    else if (state.loading && rows === null) hintText = DP.t('node.garmentAssets.loadingHint')
    else if (state.error) hintText = DP.t('node.garmentAssets.loadFailed', { error: apiErrorText(state.error) })
    else if (rows && isEmpty(state)) hintText = DP.t('node.garmentAssets.emptyHint')
    else if (rows) hintText = DP.t('node.garmentAssets.nextHint')
    else hintText = DP.t('node.garmentAssets.idleHint')

    var listHtml
    if (!id) listHtml = '<div class="cv-hint">' + DP.esc(hintText) + '</div>'
    else if (state.loading && rows === null) listHtml = '<div class="cv-hint">' + DP.esc(DP.t('node.garmentAssets.loadingHint')) + '</div>'
    else if (state.error) listHtml = '<div class="cv-hint cv-hint-error" title="' + DP.esc(hintText) + '">' + DP.esc(hintText) + '</div>' +
      '<div class="actions"><button class="btn small" data-act="node:' + NODE + ':retry">' + DP.esc(DP.t('node.garmentAssets.retry')) + '</button></div>'
    else if (!rows || rows.length === 0) listHtml = '<div class="cv-hint">' + DP.esc(hintText) + '</div>'
    else listHtml = rows.map(function (garment) {
      var artifacts = Array.isArray(garment.artifacts) ? garment.artifacts : []
      var reference = garment.referenceModel && typeof garment.referenceModel === 'object' ? garment.referenceModel : null
      return '<div class="cv-row is-wrap" style="gap:4px">' +
        '<span class="cv-grow cv-truncate is-sm" title="' + DP.esc(garment.id) + '">' + DP.esc(garment.title || garment.id) + '</span>' +
        '<span class="cv-hint">' + DP.esc(DP.t('node.garmentAssets.count', { count: artifacts.length })) + '</span></div>' +
        referenceHtml(state, garment) +
        (artifacts.length === 0
          ? (reference ? '' : '<div class="cv-hint">' + DP.esc(DP.t('node.garmentAssets.garmentEmpty')) + '</div>')
          : artifacts.map(function (artifact) { return artifactHtml(state, garment, artifact) }).join(''))
    }).join('')

    return '<div class="cv-row is-wrap">' +
      statusOf(state, id) +
      '<span class="cv-hint cv-grow cv-truncate" title="' + DP.esc(projectTitle(id)) + '">' + DP.esc(projectTitle(id)) + '</span>' +
      '<button class="btn small" data-act="node:' + NODE + ':refresh"' + (state.loading ? ' disabled' : '') + '>' +
      DP.esc(DP.t('node.garmentAssets.refresh')) + '</button></div>' +
      '<div class="cv-hint is-block">' + DP.esc(DP.t('node.garmentAssets.envNote')) + '</div>' +
      projectChips(state, id) +
      '<div class="cv-scroll cv-stack" style="gap:4px">' + listHtml + '</div>'
  }

  /* ── 动作 ─────────────────────────────────────────────────── */

  function selectProject(button) {
    var id = attr(button, 'data-project')
    if (!id) return
    var state = nodeState()
    if (state.projectId === id) return
    state.projectId = id
    state.items = null
    state.loadedFor = ''
    state.error = ''
    state.previewFile = ''
    storeConfig('projectId', id)
    render()
    load(false)
  }

  function refresh() {
    if (!resolveProject()) {
      DP.notify('error', 'node.garmentAssets.needProject')
      return Promise.resolve()
    }
    return load(true)
  }

  function togglePreview(button) {
    var key = attr(button, 'data-key')
    if (!key) return
    var state = nodeState()
    state.previewFile = state.previewFile === key ? '' : key
    render()
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.garmentAssets.title',
      icon: NODE,
      x: 1480,
      y: 1240,
      w: 680,
      h: 460,
      surface: 'panel',
      order: 112
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6l4 4-3 3v11H8V10L5 7z"/><path d="M12 3v3"/></svg>',
    body: body,
    fields: [],
    actions: {
      select: selectProject,
      refresh: refresh,
      preview: togglePreview,
      retry: refresh
    },
    locales: {
      zh: {
        'node.garmentAssets.title': '3D 服装素材',
        'node.garmentAssets.loading': '读取中…',
        'node.garmentAssets.idle': '未读取',
        'node.garmentAssets.idleHint': '点「刷新」读取当前项目的 3D 服装设计产物',
        'node.garmentAssets.ready': '就绪 · {count} 项',
        'node.garmentAssets.emptyState': '空',
        'node.garmentAssets.failed': '读取失败',
        'node.garmentAssets.noProjects': '还没有项目',
        'node.garmentAssets.noProjectsHint': '先在影视画布新建项目，再回来查看 3D 服装素材',
        'node.garmentAssets.loadingHint': '正在读取 3D 服装素材…',
        'node.garmentAssets.loadFailed': '读取失败：{error}',
        'node.garmentAssets.emptyHint': '这个项目还没有 3D 服装设计产物：在「创作 → 专业服务 → 3D 服装设计」里导出后，这里会出现 GLB / 快照 / 预览视频',
        'node.garmentAssets.nextHint': '3D 服装素材可预览、在新窗口打开，并可用作 AI 图像创作与视频生成的参考',
        'node.garmentAssets.refresh': '刷新',
        'node.garmentAssets.retry': '重试',
        'node.garmentAssets.preview': '预览',
        'node.garmentAssets.hidePreview': '收起预览',
        'node.garmentAssets.openFile': '打开文件',
        'node.garmentAssets.createdAt': '生成于 {time}',
        'node.garmentAssets.size': '大小 {size}',
        'node.garmentAssets.count': '{count} 个产物',
        'node.garmentAssets.garmentEmpty': '这个款式还没有产物',
        'node.garmentAssets.referenceModel': '参考模型（图片生成 3D）',
        'node.garmentAssets.kindSnapshot': '3D 快照',
        'node.garmentAssets.kindVideo': '预览视频',
        'node.garmentAssets.envNote': '仅展示 3D 服装设计的产物与参考模型（GLB / GLTF / OBJ / STL / DXF / 版型 JSON / 快照 / 预览视频）',
        'node.garmentAssets.kindPattern': '版型 JSON',
        'node.garmentAssets.needProject': '先选择一个项目',
        'node.garmentAssets.endpointMissing': '服务端接口未就绪：{interface} 暂不可用，请更新插件后重试'
      },
      en: {
        'node.garmentAssets.title': '3D garment assets',
        'node.garmentAssets.loading': 'Loading…',
        'node.garmentAssets.idle': 'Not loaded',
        'node.garmentAssets.idleHint': 'Click Refresh to load this project’s 3D garment design outputs',
        'node.garmentAssets.ready': 'Ready · {count} items',
        'node.garmentAssets.emptyState': 'Empty',
        'node.garmentAssets.failed': 'Load failed',
        'node.garmentAssets.noProjects': 'No projects yet',
        'node.garmentAssets.noProjectsHint': 'Create a project on the canvas first, then come back to view 3D garment assets',
        'node.garmentAssets.loadingHint': 'Loading 3D garment assets…',
        'node.garmentAssets.loadFailed': 'Load failed: {error}',
        'node.garmentAssets.emptyHint': 'No 3D garment outputs in this project yet: export GLB, snapshots or preview videos in Create → Professional services → 3D garment design, and they appear here',
        'node.garmentAssets.nextHint': '3D garment outputs can be previewed, opened in a new window, and used as references in AI image creation and video generation',
        'node.garmentAssets.refresh': 'Refresh',
        'node.garmentAssets.retry': 'Retry',
        'node.garmentAssets.preview': 'Preview',
        'node.garmentAssets.hidePreview': 'Hide preview',
        'node.garmentAssets.openFile': 'Open file',
        'node.garmentAssets.createdAt': 'Created: {time}',
        'node.garmentAssets.size': 'Size: {size}',
        'node.garmentAssets.count': '{count} outputs',
        'node.garmentAssets.garmentEmpty': 'This style has no outputs yet',
        'node.garmentAssets.referenceModel': 'Reference model (image to 3D)',
        'node.garmentAssets.kindSnapshot': '3D snapshot',
        'node.garmentAssets.kindVideo': 'Preview video',
        'node.garmentAssets.envNote': 'Shows 3D garment design outputs and reference models only (GLB / GLTF / OBJ / STL / DXF / pattern JSON / snapshots / preview videos)',
        'node.garmentAssets.kindPattern': 'Pattern JSON',
        'node.garmentAssets.needProject': 'Choose a project first',
        'node.garmentAssets.endpointMissing': 'Server endpoint not ready: {interface} is unavailable, update the plugin and retry'
      }
    }
  })
})()
