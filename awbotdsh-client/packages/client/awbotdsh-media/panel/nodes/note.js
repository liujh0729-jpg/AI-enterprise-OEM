/**
 * 「文本 / 备注」节点：画布内的自由文本块。
 *
 * 只依赖 DP.registerNode 与通用写入接口：
 * 文本存 `configs.note.note.text`（沿用 storeNodeConfig 的去抖保存到 /configs），
 * 支持复制、清空，以及把文本追加到当前选中节点（图片 / 视频等）的提示词。
 * 不改 core/canvas/config/events。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'note'
  var LIMIT = 4000
  var INSERT_SEPARATOR = '\n'

  // 节点内状态只影响提示文案；正文始终以 configs 为准。
  var ui = { statusKey: '', statusText: '', tone: '' }

  function configValue() {
    var bag = ((DP.state.configs || {})[NODE] || {})[NODE] || {}
    return bag.text === undefined || bag.text === null ? '' : String(bag.text)
  }

  /** 正文只改本地 state；落盘统一由 DP.storeNodeConfig 去抖完成。 */
  function store(value) {
    if (DP.storeNodeConfig) return DP.storeNodeConfig(NODE, 'text', value)
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[NODE] || (configs[NODE] = {})
    bag[NODE] = bag[NODE] || {}
    bag[NODE].text = value
    return null
  }

  /** 保存结果只影响节点内提示：保存提示不再自己发一次 /configs。 */
  function trackSave(pending) {
    if (!pending || typeof pending.then !== 'function') return
    pending.then(function () {
      ui.statusKey = 'node.noteSaved'
      ui.statusText = ''
      ui.tone = ''
      paintStatus()
    }).catch(function (error) {
      ui.statusKey = ''
      ui.statusText = DP.t('node.noteSaveFailed', { error: error && error.message ? error.message : String(error) })
      ui.tone = ' cv-hint-error'
      paintStatus()
    })
  }

  /** 直接改 DOM，避免输入过程中整页重绘打断焦点。 */
  function paintStatus() {
    var text = ui.statusKey ? DP.t(ui.statusKey) : ui.statusText
    ;(DP.app ? DP.app.querySelectorAll('[data-note-status]') : []).forEach(function (el) {
      el.className = 'cv-hint' + (ui.tone || '')
      el.textContent = text || ''
      el.title = text || ''
    })
  }

  function paintCount() {
    var count = String(configValue().length)
    ;(DP.app ? DP.app.querySelectorAll('[data-note-count]') : []).forEach(function (el) {
      el.textContent = count + ' / ' + LIMIT
    })
  }

  /** 当前选中节点是否真的接收提示词：内置图片/视频，或扩展节点声明了 prompt 字段。 */
  function promptTarget() {
    var id = DP.state.selectedNode || ''
    if (!id) return ''
    if (!DP.NODE_MAP || !DP.NODE_MAP[id]) return ''
    if (id === 'image' || id === 'video') return id
    var fields = (DP.NODE_FIELDS_EXT && DP.NODE_FIELDS_EXT[id]) || []
    return fields.some(function (field) { return field && field.key === 'prompt' }) ? id : ''
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text)
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', 'readonly')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      try {
        var ok = document.execCommand('copy')
        document.body.removeChild(area)
        if (ok) resolve()
        else reject(new Error(DP.t('node.noteCopyFailed')))
      } catch (error) {
        document.body.removeChild(area)
        reject(error)
      }
    })
  }

  function setStatus(key, text, tone) {
    ui.statusKey = key || ''
    ui.statusText = text || ''
    ui.tone = tone || ''
    if (typeof DP.render === 'function') DP.render()
  }

  function doCopy() {
    var text = configValue()
    if (!text) {
      setStatus('node.noteEmpty', '', '')
      return Promise.resolve()
    }
    return copyText(text).then(function () {
      setStatus('node.noteCopied', '', '')
    }).catch(function (error) {
      setStatus('', DP.t('node.noteCopyFailed') + '：' + (error && error.message ? error.message : String(error)), ' cv-hint-error')
    })
  }

  function doClear() {
    if (!configValue()) {
      setStatus('node.noteEmpty', '', '')
      return
    }
    DP.confirm(DP.t('node.noteConfirmClear'), { confirmLabel: DP.t('action.clear') }).then(function (yes) {
      if (!yes) return
      trackSave(store(''))
      setStatus('node.noteCleared', '', '')
    })
  }

  function doInsert() {
    var text = configValue()
    if (!text.trim()) {
      setStatus('node.noteEmpty', '', '')
      return
    }
    var target = promptTarget()
    if (!target) {
      setStatus('', DP.t('node.noteNeedTarget'), ' cv-hint-error')
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[target] || (configs[target] = {})
    var fields = bag[target] || (bag[target] = {})
    var existing = fields.prompt === undefined || fields.prompt === null ? '' : String(fields.prompt)
    var next = existing ? existing + INSERT_SEPARATOR + text : text
    DP.storeNodeConfig(target, 'prompt', next)
    // 若配置层正开着，同步可见的提示词输入框，避免显示旧值。
    var input = DP.configLayer ? DP.configLayer.querySelector('.dp-prompt-input') : null
    if (input) input.value = next
    configs[target][target] = fields
    setStatus('node.noteInserted', '', '')
  }

  function body() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) return '<div class="cv-hint">' + DP.t('node.noteNeedProject') + '</div>'
    var text = configValue()
    var status = ui.statusKey ? DP.t(ui.statusKey) : ui.statusText
    return '<textarea class="cv-fill-y" data-note-text maxlength="' + LIMIT + '" placeholder="' + DP.esc(DP.t('node.notePlaceholder')) +
      '">' + DP.esc(text) + '</textarea>' +
      '<div class="actions">' +
      '<button class="btn small" data-act="node:note:copy">' + DP.t('node.noteCopy') + '</button>' +
      '<button class="btn small" data-act="node:note:insert">' + DP.t('node.noteInsert') + '</button>' +
      '<button class="btn small danger" data-act="node:note:clear">' + DP.t('node.noteClear') + '</button>' +
      '<span class="muted" data-note-count>' + text.length + ' / ' + LIMIT + '</span>' +
      '</div>' +
      '<div class="cv-hint' + (ui.tone || '') + '" data-note-status>' + DP.esc(status || '') + '</div>'
  }

  // 输入直接写 configs；计数与保存提示就地刷新，不触发整页重绘。
  if (DP.app) {
    DP.app.addEventListener('input', function (event) {
      var area = event.target && event.target.closest ? event.target.closest('[data-note-text]') : null
      if (!area) return
      var value = String(area.value || '')
      if (value.length > LIMIT) {
        value = value.slice(0, LIMIT)
        area.value = value
      }
      trackSave(store(value))
      ui.statusKey = ''
      ui.statusText = ''
      ui.tone = ''
      paintStatus()
      paintCount()
    })
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.note',
      icon: NODE,
      x: 60,
      y: 960,
      w: 360,
      h: 300,
      surface: 'panel',
      order: 93
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
    body: body,
    fields: [],
    actions: {
      copy: doCopy,
      clear: doClear,
      insert: doInsert
    },
    locales: {
      zh: {
        'node.note': '文本 / 备注',
        'node.notePlaceholder': '写下导演意图 / 镜头备注',
        'node.noteNeedProject': '先选择一个项目，再写备注',
        'node.noteCopy': '复制',
        'node.noteClear': '清空',
        'node.noteInsert': '插入提示词',
        'node.noteCopied': '已复制到剪贴板',
        'node.noteCopyFailed': '复制失败',
        'node.noteEmpty': '还没有内容',
        'node.noteCleared': '已清空',
        'node.noteConfirmClear': '确认清空这条备注？',
        'node.noteInserted': '已插入到选中节点的提示词',
        'node.noteNeedTarget': '先选中图片 / 视频节点',
        'node.noteSaved': '已保存',
        'node.noteSaveFailed': '保存失败：{error}'
      },
      en: {
        'node.note': 'Text / Note',
        'node.notePlaceholder': 'Director notes / shot remarks',
        'node.noteNeedProject': 'Select a project to write notes',
        'node.noteCopy': 'Copy',
        'node.noteClear': 'Clear',
        'node.noteInsert': 'Insert prompt',
        'node.noteCopied': 'Copied to clipboard',
        'node.noteCopyFailed': 'Copy failed',
        'node.noteEmpty': 'Nothing here yet',
        'node.noteCleared': 'Cleared',
        'node.noteConfirmClear': 'Clear this note?',
        'node.noteInserted': 'Inserted into the selected node prompt',
        'node.noteNeedTarget': 'Select an image / video node first',
        'node.noteSaved': 'Saved',
        'node.noteSaveFailed': 'Save failed: {error}'
      }
    }
  })
})()
