/**
 * 「白模素材」节点——项目内白模 / Previz 视频的导入、预览与删除。
 *
 * 接口：`GET /white-model/list?id=`、`POST /white-model/import {projectId,path,name?,note?}`、
 * `POST /white-model/remove {projectId,id}`；预览走 `/drama-media/<projectId>/<file>`。
 * 只做素材管理与预览，不生成 3D：3D / Previz 渲染需要本机 Blender / ComfyUI 环境，
 * 由用户在外部工具导出视频后再导入。接口 404/405 显示「服务端接口未就绪」，不抛异常。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'white-model'
  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.whiteModelNode
    if (!current || typeof current !== 'object') {
      current = state.whiteModelNode = {
        projectId: '',
        items: null,
        loading: false,
        pending: null,
        loadedFor: '',
        error: '',
        previewId: '',
        removingId: '',
        importing: false,
        importError: '',
        draft: { path: '', name: '', note: '' }
      }
    }
    if (!current.draft || typeof current.draft !== 'object') current.draft = { path: '', name: '', note: '' }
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
    // 配置层缺席时只保留本地状态，不自己发 /configs。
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
    var list = projects()
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id === id) return String(list[i].title || list[i].id)
    }
    return id || ''
  }

  /** 选中的项目：记住上次选择；项目被删或未选时回落到画布项目 / 第一个项目。 */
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

  function apiErrorText(error, interfacePath) {
    var text = String(error && error.message ? error.message : error || '')
    if (/HTTP 40[45]|not implemented|not found/i.test(text)) {
      return DP.t('node.whiteModel.endpointMissing', { interface: interfacePath || '/white-model' })
    }
    return DP.runtimeText(text)
  }

  /** 列表读取：失败后不自动重试（避免渲染 ↔ 请求死循环），切换项目时用 token 丢弃旧响应。 */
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
      state.previewId = ''
    }
    state.loadedFor = id
    var pending = DP.api('/white-model/list?id=' + encodeURIComponent(id)).then(function (data) {
      if (state.token !== token) return
      state.items = data && Array.isArray(data.whiteModels) ? data.whiteModels : []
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

  function draftOf() {
    var state = nodeState()
    var draft = state.draft
    ;['path', 'name', 'note'].forEach(function (key) {
      var node = document.querySelector('[data-wm-field="' + key + '"]')
      if (node && typeof node.value === 'string') draft[key] = node.value
    })
    return draft
  }

  function statusOf(state, id) {
    if (!id) return chip('blocked', DP.t('node.whiteModel.noProjects'))
    if (state.loading) return chip('running', DP.t('node.whiteModel.loading'))
    if (state.error) return chip('failed', DP.t('node.whiteModel.failed'))
    if (!state.items) return chip('', DP.t('node.whiteModel.idle'))
    if (state.items.length === 0) return chip('blocked', DP.t('node.whiteModel.emptyState'))
    return chip('ready', DP.t('node.whiteModel.ready', { count: state.items.length }))
  }

  function hintOf(state, id) {
    if (!id) return { text: DP.t('node.whiteModel.noProjectsHint'), error: false }
    if (state.loading) return { text: DP.t('node.whiteModel.loadingHint'), error: false }
    if (state.error) return { text: DP.t('node.whiteModel.loadFailed', { error: apiErrorText(state.error, '/white-model/list') }), error: true }
    if (!state.items) return { text: DP.t('node.whiteModel.idleHint'), error: false }
    if (state.items.length === 0) return { text: DP.t('node.whiteModel.emptyHint'), error: false }
    return { text: DP.t('node.whiteModel.nextHint'), error: false }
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

  function formHtml(state, id) {
    var draft = state.draft
    var disabled = state.importing || !id
    return '<div class="cv-row">' +
      '<input id="wm-path" data-wm-field="path" type="text" class="cv-control is-quiet" style="flex:1"' +
      ' value="' + DP.esc(draft.path) + '" placeholder="' + DP.esc(DP.t('node.whiteModel.pathPlaceholder')) + '"' +
      ' aria-label="' + DP.esc(DP.t('node.whiteModel.pathLabel')) + '"' + (disabled ? ' disabled' : '') + ' />' +
      '<button class="btn small primary" data-act="node:' + NODE + ':import"' + (disabled ? ' disabled' : '') + '>' +
      DP.esc(DP.t(state.importing ? 'node.whiteModel.importing' : 'node.whiteModel.import')) + '</button></div>' +
      '<div class="cv-row">' +
      '<input id="wm-name" data-wm-field="name" type="text" class="cv-control is-quiet" style="flex:1"' +
      ' value="' + DP.esc(draft.name) + '" placeholder="' + DP.esc(DP.t('node.whiteModel.nameLabel')) + '"' +
      ' aria-label="' + DP.esc(DP.t('node.whiteModel.nameLabel')) + '"' + (disabled ? ' disabled' : '') + ' />' +
      '<input id="wm-note" data-wm-field="note" type="text" class="cv-control is-quiet" style="flex:1"' +
      ' value="' + DP.esc(draft.note) + '" placeholder="' + DP.esc(DP.t('node.whiteModel.noteInputLabel')) + '"' +
      ' aria-label="' + DP.esc(DP.t('node.whiteModel.noteInputLabel')) + '"' + (disabled ? ' disabled' : '') + ' />' +
      '</div>'
  }

  /** 预览只用原生 video，外面套 label：画布跳过 label 上的拖拽，控件不会被整页重绘打断。 */
  function itemHtml(state, item) {
    var id = String(item.id || '')
    var open = id && state.previewId === id
    var removing = id && state.removingId === id
    return '<div class="cv-list-item">' +
      '<div class="cv-row is-clip">' +
      '<span class="cv-grow cv-truncate is-sm" title="' +
      DP.esc(String(item.name || id)) + '">' + DP.esc(String(item.name || id)) + '</span>' +
      '<button class="btn small" data-act="node:' + NODE + ':preview" data-id="' + DP.esc(id) + '">' +
      DP.esc(DP.t(open ? 'node.whiteModel.hidePreview' : 'node.whiteModel.preview')) + '</button>' +
      '<button class="btn small danger" data-act="node:' + NODE + ':remove" data-id="' + DP.esc(id) +
      '" data-name="' + DP.esc(String(item.name || id)) + '"' + (removing ? ' disabled' : '') + '>' +
      DP.esc(DP.t(removing ? 'node.whiteModel.removing' : 'node.whiteModel.remove')) + '</button></div>' +
      '<div class="cv-hint" title="' + DP.esc(String(item.file || '')) + '">' +
      DP.esc(DP.t('node.whiteModel.createdAt', { time: DP.fmtDate(item.createdAt) || '—' })) +
      (item.note ? ' · ' + DP.esc(DP.t('node.whiteModel.note', { note: item.note })) : '') + '</div>' +
      (open
        ? '<label class="cv-media-label"><video src="' + DP.esc(DP.mediaUrl(state.projectId, item.file)) +
          '" controls preload="metadata" playsinline class="cv-video-md" style="border-radius:6px"></video></label>'
        : '') + '</div>'
  }

  function body() {
    var state = nodeState()
    var id = resolveProject()
    if (id && state.loadedFor !== id) load(false)
    var hint = hintOf(state, id)
    var listHtml
    if (!id) listHtml = '<div class="cv-hint">' + DP.esc(hint.text) + '</div>'
    else if (state.loading && state.items === null) listHtml = '<div class="cv-hint">' + DP.esc(DP.t('node.whiteModel.loadingHint')) + '</div>'
    else if (state.error) listHtml = '<div class="cv-hint cv-hint-error" title="' + DP.esc(hint.text) + '">' +
      DP.esc(hint.text) + '</div><div class="actions"><button class="btn small" data-act="node:' + NODE +
      ':retry">' + DP.esc(DP.t('node.whiteModel.retry')) + '</button></div>'
    else if (state.items && state.items.length === 0) listHtml = '<div class="cv-hint">' + DP.esc(hint.text) + '</div>'
    else listHtml = (state.items || []).map(function (item) { return itemHtml(state, item) }).join('')
    return '<div class="cv-row is-wrap">' +
      statusOf(state, id) +
      '<span class="cv-hint cv-grow cv-truncate" title="' +
      DP.esc(projectTitle(id)) + '">' + DP.esc(projectTitle(id)) + '</span>' +
      '<button class="btn small" data-act="node:' + NODE + ':refresh"' + (state.loading ? ' disabled' : '') + '>' +
      DP.esc(DP.t('node.whiteModel.refresh')) + '</button></div>' +
      '<div class="cv-hint is-block">' + DP.esc(DP.t('node.whiteModel.envNote')) + '</div>' +
      projectChips(state, id) +
      formHtml(state, id) +
      (state.importError
        ? '<div class="cv-hint cv-hint-error" title="' + DP.esc(state.importError) + '">' +
          DP.esc(DP.t('node.whiteModel.importFailed', { error: apiErrorText(state.importError) })) + '</div>'
        : '') +
      '<div class="cv-scroll cv-stack" style="gap:4px">' + listHtml + '</div>' +
      (hint.error ? '' : '<div class="cv-hint" title="' + DP.esc(hint.text) + '">' + DP.esc(hint.text) + '</div>')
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
    state.previewId = ''
    state.importError = ''
    storeConfig('projectId', id)
    render()
    load(false)
  }

  function refresh() {
    if (!resolveProject()) {
      DP.notify('error', 'node.whiteModel.needProject')
      return Promise.resolve()
    }
    return load(true)
  }

  function importOne() {
    var state = nodeState()
    var id = resolveProject()
    if (!id) {
      DP.notify('error', 'node.whiteModel.needProject')
      return
    }
    if (state.importing) return
    var draft = draftOf()
    var path = String(draft.path || '').trim()
    if (!path) {
      DP.notify('error', 'node.whiteModel.needPath')
      return
    }
    var body = { projectId: id, path: path }
    var name = String(draft.name || '').trim()
    var note = String(draft.note || '').trim()
    if (name) body.name = name
    if (note) body.note = note
    state.importing = true
    state.importError = ''
    render()
    DP.api('/white-model/import', body).then(function (data) {
      state.importing = false
      state.draft = { path: '', name: '', note: '' }
      var duplicated = Boolean(data && data.duplicated)
      DP.setMessage('ok', DP.t(duplicated ? 'node.whiteModel.importDuplicated' : 'node.whiteModel.importDone'))
      return load(true)
    }).catch(function (error) {
      state.importing = false
      state.importError = error && error.message ? error.message : String(error)
      render()
    })
  }

  function togglePreview(button) {
    var id = attr(button, 'data-id')
    if (!id) return
    var state = nodeState()
    state.previewId = state.previewId === id ? '' : id
    render()
  }

  function removeOne(button) {
    var state = nodeState()
    var id = resolveProject()
    var assetId = attr(button, 'data-id')
    if (!id || !assetId || state.removingId) return
    var name = attr(button, 'data-name') || assetId
    DP.confirm(DP.t('node.whiteModel.confirmDelete', { name: name }), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
      if (!yes) return
      state.removingId = assetId
      state.error = ''
      render()
      DP.api('/white-model/remove', { projectId: id, id: assetId }).then(function () {
        state.removingId = ''
        DP.setMessage('ok', DP.t('node.whiteModel.removeDone'))
        return load(true)
      }).catch(function (error) {
        state.removingId = ''
        state.error = error && error.message ? error.message : String(error)
        render()
      })
    })
  }

  // 导入表单在画布重绘后由记录里的草稿恢复；输入时同步草稿，避免路径丢失。
  document.addEventListener('input', function (event) {
    var field = event.target && event.target.closest ? event.target.closest('[data-wm-field]') : null
    if (!field) return
    var key = field.getAttribute('data-wm-field')
    if (!key) return
    var state = nodeState()
    state.draft[key] = field.value
  })

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.whiteModel.title',
      icon: NODE,
      x: 820,
      y: 1240,
      w: 620,
      h: 420,
      surface: 'panel',
      order: 111
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 8v8l9 5 9-5V8z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg>',
    body: body,
    fields: [],
    actions: {
      select: selectProject,
      refresh: refresh,
      import: importOne,
      preview: togglePreview,
      remove: removeOne,
      retry: refresh
    },
    locales: {
      zh: {
        'node.whiteModel.title': '白模素材',
        'node.whiteModel.loading': '读取中…',
        'node.whiteModel.idle': '未读取',
        'node.whiteModel.idleHint': '点「刷新」读取当前项目的白模视频',
        'node.whiteModel.ready': '就绪 · {count} 项',
        'node.whiteModel.emptyState': '空',
        'node.whiteModel.failed': '读取失败',
        'node.whiteModel.envNote': '仅素材管理与预览，不生成 3D，3D 需 Blender/ComfyUI 环境',
        'node.whiteModel.nextHint': '下一步：用 Blender/ComfyUI 导出 Previz 视频后，在上方填写本机绝对路径导入',
        'node.whiteModel.loadingHint': '正在读取白模视频…',
        'node.whiteModel.loadFailed': '读取失败：{error}',
        'node.whiteModel.emptyHint': '这个项目还没有白模视频，填写绝对路径后点「导入」',
        'node.whiteModel.noProjects': '还没有项目',
        'node.whiteModel.noProjectsHint': '先在影视画布新建项目，再回来导入白模视频',
        'node.whiteModel.needProject': '先选择一个项目',
        'node.whiteModel.needPath': '请填写白模视频的本机绝对路径',
        'node.whiteModel.refresh': '刷新',
        'node.whiteModel.retry': '重试',
        'node.whiteModel.import': '导入',
        'node.whiteModel.importing': '导入中…',
        'node.whiteModel.importDone': '已导入白模视频',
        'node.whiteModel.importDuplicated': '该路径已导入过，列表已刷新',
        'node.whiteModel.importFailed': '导入失败：{error}',
        'node.whiteModel.pathLabel': '本机绝对路径',
        'node.whiteModel.pathPlaceholder': 'D:\\videos\\previz-shot.mp4',
        'node.whiteModel.nameLabel': '名称（可选）',
        'node.whiteModel.noteInputLabel': '备注（可选）',
        'node.whiteModel.preview': '预览',
        'node.whiteModel.hidePreview': '收起预览',
        'node.whiteModel.remove': '删除',
        'node.whiteModel.removing': '删除中…',
        'node.whiteModel.removeDone': '已删除白模视频',
        'node.whiteModel.confirmDelete': '确定删除白模视频「{name}」？项目内的副本会一并删除',
        'node.whiteModel.createdAt': '导入于 {time}',
        'node.whiteModel.note': '备注：{note}',
        'node.whiteModel.endpointMissing': '服务端接口未就绪：{interface} 暂不可用，请更新插件后重试'
      },
      en: {
        'node.whiteModel.title': 'White-model assets',
        'node.whiteModel.loading': 'Loading…',
        'node.whiteModel.idle': 'Not loaded',
        'node.whiteModel.idleHint': 'Click Refresh to load this project’s white-model videos',
        'node.whiteModel.ready': 'Ready · {count} items',
        'node.whiteModel.emptyState': 'Empty',
        'node.whiteModel.failed': 'Load failed',
        'node.whiteModel.envNote': 'Asset management and preview only; no 3D generation — 3D needs a Blender/ComfyUI environment',
        'node.whiteModel.nextHint': 'Next: export a previz video with Blender/ComfyUI, then import it above by absolute path',
        'node.whiteModel.loadingHint': 'Loading white-model videos…',
        'node.whiteModel.loadFailed': 'Load failed: {error}',
        'node.whiteModel.emptyHint': 'No white-model videos yet; enter an absolute path and click Import',
        'node.whiteModel.noProjects': 'No projects yet',
        'node.whiteModel.noProjectsHint': 'Create a project on the canvas first, then come back to import white-model videos',
        'node.whiteModel.needProject': 'Choose a project first',
        'node.whiteModel.needPath': 'Enter the absolute local path of the white-model video',
        'node.whiteModel.refresh': 'Refresh',
        'node.whiteModel.retry': 'Retry',
        'node.whiteModel.import': 'Import',
        'node.whiteModel.importing': 'Importing…',
        'node.whiteModel.importDone': 'White-model video imported',
        'node.whiteModel.importDuplicated': 'This path was already imported; the list was refreshed',
        'node.whiteModel.importFailed': 'Import failed: {error}',
        'node.whiteModel.pathLabel': 'Absolute local path',
        'node.whiteModel.pathPlaceholder': 'D:\\videos\\previz-shot.mp4',
        'node.whiteModel.nameLabel': 'Name (optional)',
        'node.whiteModel.noteInputLabel': 'Note (optional)',
        'node.whiteModel.preview': 'Preview',
        'node.whiteModel.hidePreview': 'Hide preview',
        'node.whiteModel.remove': 'Delete',
        'node.whiteModel.removing': 'Deleting…',
        'node.whiteModel.removeDone': 'White-model video deleted',
        'node.whiteModel.confirmDelete': 'Delete white-model video “{name}”? The project copy is removed too',
        'node.whiteModel.createdAt': 'Imported: {time}',
        'node.whiteModel.note': 'Note: {note}',
        'node.whiteModel.endpointMissing': 'Server endpoint not ready: {interface} is unavailable, update the plugin and retry'
      }
    }
  })
})()
