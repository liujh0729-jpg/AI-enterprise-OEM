/** 画布节点操作区与资产库：对齐原项目的节点内浮层交互。
 * 选中图片/视频节点后，操作区浮在节点正下方（随画布缩放），提示词就地编辑；
 * 资产库从操作区打开为独立弹窗，素材可插入提示词。
 * 所在容器 #config-layer 位于 #app 之外，整页重绘不会抹掉正在输入的字段。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP) return

  var SAVE_DEBOUNCE_MS = 400
  var mounted = null
  var saveTimer = null
  var assetCache = null
  var assetOpen = false
  var assetFolder = 'all'
  var assetQuery = ''
  var assetPicked = null
  var assetNodeId = ''

  var NODE_FIELDS = {
    image: [
      { key: 'prompt', type: 'textarea', label: 'canvas.fieldPrompt', hint: 'canvas.fieldPromptHint' },
      { key: 'imageModel', type: 'model', modelKind: 'image', label: 'canvas.fieldImageModel' },
      {
        key: 'ratio', type: 'choice', label: 'canvas.fieldRatio',
        options: ['16:9', '9:16', '1:1', '4:3', '3:4']
      },
      { key: 'size', type: 'text', label: 'canvas.fieldSize', placeholder: 'canvas.fieldSizeHint' }
    ],
    video: [
      { key: 'prompt', type: 'textarea', label: 'canvas.fieldPrompt', hint: 'canvas.fieldPromptHint' },
      { key: 'videoModel', type: 'model', modelKind: 'video', label: 'canvas.fieldVideoModel' },
      {
        key: 'resolution', type: 'choice', label: 'canvas.fieldResolution',
        options: [{ value: '720p', text: '720P' }, { value: '1080p', text: '1080P' }]
      },
      {
        key: 'superResolution', type: 'choice', label: 'canvas.fieldSuperResolution',
        options: [{ value: '', text: 'canvas.superResolutionOff' }, { value: 'on', text: 'canvas.superResolutionOn' }]
      },
      {
        key: 'ratio', type: 'choice', label: 'canvas.fieldRatio',
        options: ['16:9', '9:16', '1:1', '4:3', '3:4']
      },
      { key: 'durationSec', type: 'number', label: 'canvas.fieldDuration', min: 2, max: 30 }
    ]
  }

  var TARGETS = {
    image: [
      { kind: 'portraits', label: 'canvas.portraits' },
      { kind: 'scenes', label: 'canvas.scenes' },
      { kind: 'frames', label: 'canvas.frames' }
    ],
    video: [{ kind: 'videos', label: 'canvas.generateVideos' }]
  }

  function fieldsOf(nodeId) { return NODE_FIELDS[nodeId] || [] }

  function selectedDef() {
    var defs = DP.NODE_DEFS || []
    return defs.filter(function (def) { return def.id === DP.state.selectedNode })[0]
  }

  function configOf(nodeId) {
    var all = DP.state.configs || {}
    var bag = all[nodeId] || {}
    return bag[nodeId] || {}
  }

  function referencesOf(fields) {
    var list = Array.isArray(fields && fields.references) ? fields.references : []
    return list.map(function (ref) {
      if (typeof ref === 'string') return { url: ref, name: ref.split('/').pop() || ref }
      return ref && ref.url ? { url: ref.url, name: ref.name || ref.url.split('/').pop() || ref.url } : null
    }).filter(Boolean)
  }

  function persistConfigs() {
    var configs = DP.state.configs || {}
    if (saveTimer !== null) clearTimeout(saveTimer)
    saveTimer = setTimeout(function () {
      saveTimer = null
      DP.api('/configs', { projectId: DP.state.currentId, configs: configs }).catch(function () {})
    }, SAVE_DEBOUNCE_MS)
  }

  function positionOf(nodeId) {
    var def = DP.NODE_MAP && DP.NODE_MAP[nodeId]
    if (!def) return { x: 0, y: 0, w: 380, h: 320 }
    var pos = DP.nodePos ? DP.nodePos(def) : { x: def.x, y: def.y }
    return { x: pos.x, y: pos.y, w: def.w, h: def.h }
  }

  function optionParts(option) {
    if (typeof option === 'string') return { value: option, text: option }
    return { value: String(option.value), text: option.text || String(option.value) }
  }

  function el(tag, className) {
    var node = document.createElement(tag)
    if (className) node.className = className
    return node
  }

  function fieldNode(field, value) {
    var wrap = el('div', 'dp-field dp-field-' + field.key)
    var name = el('div', 'dp-field-label')
    name.textContent = DP.t(field.label)
    wrap.appendChild(name)

    if (field.type === 'choice') {
      var group = el('div', 'dp-field-choices')
      var currentValue = value === undefined || value === null ? '' : String(value)
      ;(field.options || []).forEach(function (option) {
        var parts = optionParts(option)
        var chip = el('button', 'dp-choice' + (parts.value === currentValue ? ' is-on' : ''))
        chip.type = 'button'
        chip.dataset.key = field.key
        chip.dataset.value = parts.value
        chip.textContent = DP.t(parts.text)
        chip.title = DP.t(field.label) + ' ' + DP.t(parts.text)
        group.appendChild(chip)
      })
      wrap.appendChild(group)
      return wrap
    }

    if (field.type === 'model') {
      var select = el('select', 'dp-field-input')
      select.dataset.key = field.key
      select.setAttribute('aria-label', DP.t(field.label))
      var current = value === undefined || value === null ? '' : String(value)
      var ids = DP.mediaModelIds ? DP.mediaModelIds(field.modelKind) : []
      var seen = {}
      var placeholder = el('option')
      placeholder.value = ''
      placeholder.textContent = DP.t('canvas.modelFollowSettings')
      select.appendChild(placeholder)
      ids.forEach(function (id) {
        if (seen[id]) return
        seen[id] = true
        var option = el('option')
        option.value = id
        option.textContent = id
        select.appendChild(option)
      })
      // Keep a saved value the catalog no longer lists so it is not silently dropped.
      if (current && !seen[current]) {
        var legacy = el('option')
        legacy.value = current
        legacy.textContent = current
        select.appendChild(legacy)
      }
      select.value = current
      wrap.appendChild(select)
      return wrap
    }

    var input
    if (field.type === 'textarea') {
      input = el('textarea', 'dp-field-input dp-prompt-input')
      input.rows = 4
      input.placeholder = DP.t('canvas.promptPlaceholder')
    } else if (field.type === 'number') {
      input = el('input', 'dp-field-input')
      input.type = 'number'
      input.placeholder = DP.t('canvas.fieldDurationPlaceholder')
      if (field.min !== undefined) input.min = String(field.min)
      if (field.max !== undefined) input.max = String(field.max)
    } else {
      input = el('input', 'dp-field-input')
      input.type = 'text'
      var hint = field.placeholder ? DP.t(field.placeholder) : ''
      if (hint) input.placeholder = hint
    }
    input.value = value === undefined || value === null ? '' : String(value)
    input.dataset.key = field.key
    input.setAttribute('aria-label', DP.t(field.label))
    wrap.appendChild(input)
    return wrap
  }

  function targetOf(nodeId) {
    var key = 'mediaTarget:' + nodeId
    return DP.state[key] || (TARGETS[nodeId] && TARGETS[nodeId][0] ? TARGETS[nodeId][0].kind : 'frames')
  }

  function targetRow(def) {
    var targets = TARGETS[def.id]
    if (!targets || targets.length < 2) return ''
    var active = targetOf(def.id)
    return '<div class="dp-targets">' + targets.map(function (target) {
      return '<button type="button" class="dp-target' + (target.kind === active ? ' is-on' : '') +
        '" data-target="' + target.kind + '">' + DP.t(target.label) + '</button>'
    }).join('') + '</div>'
  }

  function build(def, fields) {
    var layer = DP.configLayer
    layer.innerHTML = ''
    layer.className = 'dp-config dp-ops'
    layer.dataset.node = def.id

    var top = el('div', 'dp-ops-top')
    var library = el('button', 'dp-chip')
    library.type = 'button'
    library.dataset.assetLibrary = '1'
    library.innerHTML = '<span class="dp-chip-icon">▤</span>' + DP.t('canvas.assetLibrary')
    top.appendChild(library)
    var reference = el('button', 'dp-chip')
    reference.type = 'button'
    reference.dataset.referenceUpload = '1'
    reference.innerHTML = '<span class="dp-chip-icon">＋</span>' + DP.t('canvas.referenceFile')
    top.appendChild(reference)
    var picker = el('input', 'dp-ref-file')
    picker.type = 'file'
    picker.hidden = true
    top.appendChild(picker)
    var spacer = el('span', 'dp-ops-spacer')
    top.appendChild(spacer)
    var expand = el('button', 'dp-icon-btn')
    expand.type = 'button'
    expand.dataset.expand = '1'
    expand.title = DP.t('canvas.expandPanel')
    expand.textContent = '⤢'
    top.appendChild(expand)
    var close = el('button', 'dp-icon-btn')
    close.type = 'button'
    close.dataset.close = '1'
    close.title = DP.t('canvas.closePanel')
    close.textContent = '×'
    top.appendChild(close)
    layer.appendChild(top)

    var saved = configOf(def.id)
    var body = el('div', 'dp-ops-body')
    var refs = referencesOf(saved)
    if (refs.length) {
      var refsRow = el('div', 'dp-refs')
      refs.forEach(function (ref, index) {
        var chip = el('span', 'dp-ref-chip')
        chip.title = ref.url
        var label = el('span', 'dp-ref-name')
        label.textContent = ref.name
        chip.appendChild(label)
        var remove = el('button', 'dp-ref-remove')
        remove.type = 'button'
        remove.dataset.refRemove = String(index)
        remove.textContent = '×'
        chip.appendChild(remove)
        refsRow.appendChild(chip)
      })
      body.appendChild(refsRow)
    }
    fields.forEach(function (field) {
      body.appendChild(fieldNode(field, saved[field.key]))
    })
    layer.appendChild(body)

    var foot = el('div', 'dp-ops-foot')
    var targets = el('div', 'dp-ops-targets')
    targets.innerHTML = targetRow(def)
    foot.appendChild(targets)
    var generate = el('button', 'dp-generate')
    generate.type = 'button'
    generate.dataset.act = 'media'
    generate.dataset.kind = targetOf(def.id)
    generate.textContent = DP.t('canvas.generate')
    foot.appendChild(generate)
    layer.appendChild(foot)
  }

  function placeLayer(def) {
    var pos = positionOf(def.id)
    var layer = DP.configLayer
    layer.style.left = (pos.x + pos.w / 2) + 'px'
    layer.style.top = (pos.y + pos.h + 12) + 'px'
    layer.style.width = (def.id === 'video' ? 400 : 380) + 'px'
  }

  function ensureInWorld() {
    var world = document.getElementById('cv-world')
    if (!world) return false
    if (DP.configLayer.parentNode !== world) world.appendChild(DP.configLayer)
    return true
  }

  DP.renderConfig = function () {
    var layer = DP.configLayer
    if (!layer) return
    var def = selectedDef()
    var fields = def ? fieldsOf(def.id) : []
    if (!def || fields.length === 0 || DP.state.locked || !ensureInWorld()) {
      layer.classList.remove('is-on')
      layer.style.display = 'none'
      layer.innerHTML = ''
      mounted = null
      return
    }
    // Model fields need the media catalog; loading it re-renders once it arrives.
    var hasModel = fields.some(function (field) { return field.type === 'model' })
    if (hasModel && DP.loadMediaModels) DP.loadMediaModels(false)
    // The catalog stamp is part of the signature so options fill in when it arrives.
    var signature = def.id + ':' + fields.map(function (field) { return field.key }).join(',') +
      (hasModel ? ':m' + (DP.state.mediaModelsAt || 0) : '')
    if (mounted !== signature) {
      build(def, fields)
      mounted = signature
    }
    placeLayer(def)
    layer.style.display = 'flex'
    layer.classList.add('is-on')
  }

  DP.hideConfig = function () {
    mounted = null
    var layer = DP.configLayer
    if (!layer) return
    layer.classList.remove('is-on')
    layer.style.display = 'none'
    layer.innerHTML = ''
  }

  function store(nodeId, key, value) {
    if (!nodeId || !key) return
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[nodeId] || (configs[nodeId] = {})
    var fields = bag[nodeId] || (bag[nodeId] = {})
    fields[key] = value
    persistConfigs()
  }

  function removeReference(nodeId, index) {
    var fields = configOf(nodeId)
    var list = referencesOf(fields).filter(function (_, i) { return i !== index })
    if (list.length) fields.references = list
    else delete fields.references
    persistConfigs()
    mounted = null
    DP.renderConfig()
  }

  function promptInput() {
    return DP.configLayer ? DP.configLayer.querySelector('.dp-prompt-input') : null
  }

  /* ── 资产库 ─────────────────────────────────────────────── */

  function libraryOf(data) {
    return (data && data.library) || { entries: [], folders: [] }
  }

  function unifiedRows(data) {
    var media = (data && data.media) || {}
    var lib = libraryOf(data)
    var rows = []
    var seen = {}
    function push(group, row, name) {
      if (!row || !row.relative || seen[row.relative]) return
      seen[row.relative] = true
      rows.push({
        group: group,
        name: name || row.name || ('E' + row.episode + ' · ' + row.beat),
        relative: row.relative,
        folderId: row.folderId || null,
        id: row.id || '',
        externalUrl: row.externalUrl || ''
      })
    }
    ;(media.portraits || []).forEach(function (row) { push('portraits', row, row.name) })
    ;(media.scenes || []).forEach(function (row) { push('scenes', row, row.name) })
    ;(media.frames || []).forEach(function (row) { push('frames', row) })
    ;(media.videos || []).forEach(function (row) { push('videos', row) })
    ;(media.audios || []).forEach(function (row) { push('audios', row) })
    ;(media.finals || []).forEach(function (row) { push('finals', row, 'E' + row.episode + ' · 成片') })
    ;(lib.entries || []).forEach(function (row) {
      var group = row.kind === 'references' ? 'references' : row.kind === 'uploads' ? 'uploads' : row.kind
      rows.push({
        group: group,
        name: row.name || row.relative,
        relative: row.relative,
        folderId: row.folderId || null,
        id: row.id || '',
        externalUrl: row.externalUrl || ''
      })
    })
    return rows
  }

  function assetGroups(data) {
    var rows = unifiedRows(data)
    var labels = {
      all: 'canvas.assetAll', portraits: 'canvas.assetPeople', scenes: 'canvas.assetScenes',
      frames: 'canvas.assetFrames', videos: 'canvas.assetVideos', audios: 'canvas.assetAudios',
      finals: 'canvas.assetFinals', uploads: 'canvas.assetUploads', references: 'canvas.assetReferences'
    }
    return Object.keys(labels).map(function (key) {
      return { key: key, label: labels[key], rows: key === 'all' ? rows : rows.filter(function (row) { return row.group === key }) }
    })
  }

  function visibleAssets(groups) {
    var rows
    if (assetFolder.indexOf('folder:') === 0) {
      var folderId = assetFolder.slice(7)
      rows = allAssets(groups).filter(function (row) { return row.folderId === folderId })
    } else {
      rows = assetFolder === 'all' ? allAssets(groups) : (groups.filter(function (g) { return g.key === assetFolder })[0] || {}).rows || []
    }
    var query = assetQuery.trim().toLowerCase()
    if (!query) return rows
    return rows.filter(function (row) { return String(row.name || '').toLowerCase().indexOf(query) >= 0 })
  }

  function allAssets(groups) {
    return (groups.filter(function (group) { return group.key === 'all' })[0] || { rows: [] }).rows || []
  }

  function mediaPreview(item, group) {
    var src = DP.mediaUrl(DP.state.currentId, item.relative)
    if (group === 'videos' || group === 'finals') return '<video src="' + src + '" muted playsinline preload="metadata"></video>'
    if (group === 'audios') return '<span class="dp-asset-audio">♪</span>'
    return '<img src="' + src + '" alt="" loading="lazy" />'
  }

  function folderButton(key, label, count) {
    return '<button type="button" class="dp-asset-folder' + (assetFolder === key ? ' is-on' : '') + '" data-folder="' + DP.esc(key) + '">' +
      '<span class="dp-asset-folder-icon">▤</span><span class="dp-asset-folder-name">' + label + '</span>' +
      '<span class="dp-asset-folder-count">' + count + '</span></button>'
  }

  function renderAssetModal() {
    var mask = document.getElementById('drama-asset-modal')
    if (!mask) return
    var groups = assetGroups(assetCache)
    var lib = libraryOf(assetCache)
    var active = assetFolder.indexOf('folder:') === 0
      ? { label: (lib.folders.filter(function (f) { return 'folder:' + f.id === assetFolder })[0] || {}).name || 'canvas.assetAll' }
      : groups.filter(function (g) { return g.key === assetFolder })[0]
    var items = visibleAssets(groups)
    var dialog = mask.querySelector('.dp-asset-dialog')
    if (!dialog) return
    var aside = dialog.querySelector('.dp-asset-aside')
    aside.innerHTML = folderButton('all', DP.t('canvas.assetAll'), allAssets(groups).length) +
      '<div class="dp-asset-folder-title">' + DP.t('canvas.assetFolders') + '</div>' +
      groups.filter(function (g) { return g.key !== 'all' && g.rows.length > 0 }).map(function (group) {
        return folderButton(group.key, DP.t(group.label), group.rows.length)
      }).join('') +
      (lib.folders.length ? '<div class="dp-asset-folder-title">' + DP.t('canvas.assetCustomFolders') + '</div>' +
        lib.folders.map(function (folder) {
          return '<div class="dp-asset-folder-row">' +
            folderButton('folder:' + folder.id, DP.esc(folder.name), allAssets(groups).filter(function (row) { return row.folderId === folder.id }).length) +
            '<button type="button" class="dp-asset-folder-del" data-folder-delete="' + DP.esc(folder.id) + '" title="' + DP.esc(DP.t('canvas.assetDeleteFolder')) + '">×</button></div>'
        }).join('') : '')
    var title = dialog.querySelector('.dp-asset-scope')
    title.textContent = active ? DP.t(active.label) : DP.t('canvas.assetAll')
    var count = dialog.querySelector('.dp-asset-count')
    count.textContent = DP.t('canvas.assetItemCount', { count: items.length })
    var grid = dialog.querySelector('.dp-asset-grid')
    if (items.length === 0) {
      grid.innerHTML = '<div class="dp-asset-empty">' + DP.t('canvas.assetEmpty') + '</div>'
    } else {
      grid.innerHTML = items.map(function (item) {
        return '<button type="button" class="dp-asset-card' + (assetPicked === item.relative ? ' is-on' : '') + '" data-asset="' + DP.esc(item.relative) + '">' +
          '<span class="dp-asset-thumb">' + mediaPreview(item, item.group) + '</span>' +
          '<span class="dp-asset-name">' + DP.esc(item.name) + '</span></button>'
      }).join('')
    }
    var insert = dialog.querySelector('.dp-asset-insert')
    insert.disabled = !assetPicked || !(assetNodeId || DP.state.selectedNode)
    var useRef = dialog.querySelector('.dp-asset-reference')
    useRef.disabled = insert.disabled
  }

  function reloadAssets() {
    assetCache = null
    var mask = document.getElementById('drama-asset-modal')
    var grid = mask && mask.querySelector('.dp-asset-grid')
    if (grid) grid.innerHTML = '<div class="dp-asset-empty">' + DP.t('canvas.loading') + '</div>'
    return DP.api('/assets?id=' + encodeURIComponent(DP.state.currentId)).then(function (data) {
      assetCache = data
      renderAssetModal()
    }).catch(function (error) {
      assetCache = { media: {}, library: { entries: [], folders: [] } }
      if (grid) grid.innerHTML = '<div class="dp-asset-empty">' + DP.esc(error.message) + '</div>'
    })
  }

  function closeAssetModal() {
    var mask = document.getElementById('drama-asset-modal')
    if (mask) mask.parentNode.removeChild(mask)
    assetOpen = false
    assetPicked = null
    if (DP.renderConfig) DP.renderConfig()
  }

  DP.openAssetLibrary = function (nodeId) {
    if (assetOpen) closeAssetModal()
    if (assetCache && assetCache.project && assetCache.project.id !== DP.state.currentId) assetCache = null
    assetNodeId = nodeId || DP.state.selectedNode || ''
    assetOpen = true
    assetFolder = 'all'
    assetQuery = ''
    assetPicked = null
    var mask = el('div', 'dp-asset-mask')
    mask.id = 'drama-asset-modal'
    mask.innerHTML = '<div class="dp-asset-dialog" role="dialog" aria-modal="true" aria-label="' + DP.esc(DP.t('canvas.assetLibrary')) + '">' +
      '<div class="dp-asset-head"><div><h2>' + DP.t('canvas.assetLibrary') + '</h2>' +
      '<p>' + DP.t('canvas.assetSubtitle') + '</p></div>' +
      '<div class="dp-asset-head-actions">' +
      '<button type="button" class="dp-asset-sync">' + DP.t('canvas.assetSync') + '</button>' +
      '<button type="button" class="dp-asset-newfolder">' + DP.t('canvas.assetNewFolder') + '</button>' +
      '<button type="button" class="dp-asset-upload">' + DP.t('canvas.assetUpload') + '</button>' +
      '<button type="button" class="dp-asset-refresh">' + DP.t('canvas.assetRefresh') + '</button>' +
      '<label class="dp-asset-search"><span>⌕</span><input type="search" placeholder="' + DP.esc(DP.t('canvas.assetSearch')) + '" /></label>' +
      '<button type="button" class="dp-asset-close" aria-label="' + DP.esc(DP.t('canvas.assetClose')) + '">×</button>' +
      '<input type="file" class="dp-asset-file" multiple hidden />' +
      '</div></div>' +
      '<div class="dp-asset-main">' +
      '<aside class="dp-asset-aside"></aside>' +
      '<section class="dp-asset-section"><div class="dp-asset-scope-row"><div><h3 class="dp-asset-scope"></h3>' +
      '<p class="dp-asset-count"></p></div></div>' +
      '<div class="dp-asset-grid"></div>' +
      '<div class="dp-asset-foot"><button type="button" class="dp-asset-insert" disabled>' + DP.t('canvas.assetInsert') + '</button>' +
      '<button type="button" class="dp-asset-reference" disabled>' + DP.t('canvas.assetUseReference') + '</button></div>' +
      '</section></div></div>'
    document.body.appendChild(mask)
    if (!assetCache) reloadAssets()
    else renderAssetModal()
  }

  function currentFolderId() {
    return assetFolder.indexOf('folder:') === 0 ? assetFolder.slice(7) : ''
  }

  function insertAsset(relative, name) {
    var nodeId = assetNodeId || DP.state.selectedNode
    if (!nodeId) return
    var input = promptInput()
    var token = '@' + name
    if (input) {
      input.value = input.value ? input.value.replace(/\s+$/, '') + ' ' + token : token
      store(nodeId, 'prompt', input.value)
    } else {
      var saved = configOf(nodeId)
      store(nodeId, 'prompt', (saved.prompt ? saved.prompt + ' ' : '') + token)
    }
    closeAssetModal()
  }

  function addReference(nodeId, url, name) {
    if (!nodeId || !url) return
    if (url.charAt(0) === '/') {
      DP.setMessage('error', DP.t('canvas.assetPublicUrlRequired'))
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[nodeId] || (configs[nodeId] = {})
    var fields = bag[nodeId] || (bag[nodeId] = {})
    var list = Array.isArray(fields.references) ? fields.references.slice() : []
    if (list.some(function (ref) { return ref.url === url })) return
    list.push({ url: url, name: name || url.split('/').pop() || url })
    fields.references = list.slice(0, 8)
    persistConfigs()
    mounted = null
    if (DP.renderConfig) DP.renderConfig()
  }

  function usePickedAsReference() {
    if (!assetPicked) return
    var item = visibleAssets(assetGroups(assetCache)).filter(function (row) { return row.relative === assetPicked })[0]
    if (!item) return
    var nodeId = assetNodeId || DP.state.selectedNode
    if (!nodeId) return
    DP.api('/asset-link', {
      projectId: DP.state.currentId,
      relative: item.relative,
      name: item.name,
      kind: item.group,
      ...(item.folderId ? { folderId: item.folderId } : {})
    }).then(function (data) {
      addReference(nodeId, data.url, item.name)
      closeAssetModal()
    }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  function uploadFiles(files) {
    var list = Array.prototype.slice.call(files || [])
    if (!list.length) return
    var folder = currentFolderId()
    var chain = Promise.resolve()
    list.forEach(function (file) {
      chain = chain.then(function () {
        return fetch('/api/drama/asset-upload?projectId=' + encodeURIComponent(DP.state.currentId) + (folder ? '&folder=' + encodeURIComponent(folder) : ''), {
          method: 'POST',
          headers: { 'x-file-name': encodeURIComponent(file.name) },
          body: file
        }).then(function (response) {
          return response.json().catch(function () { return {} }).then(function (data) {
            if (!response.ok || data.error) throw new Error(data.error || ('HTTP ' + response.status))
            return data
          })
        })
      })
    })
    chain.then(function () { return reloadAssets() }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  function insertPicked() {
    if (!assetPicked) return
    var item = visibleAssets(assetGroups(assetCache)).filter(function (row) { return row.relative === assetPicked })[0]
    if (item) insertAsset(item.relative, item.name)
  }

  /* ── 事件 ───────────────────────────────────────────────── */

  document.addEventListener('input', function (event) {
    var layer = DP.configLayer
    var target = event.target
    if (layer && layer.contains(target)) {
      var key = target.dataset && target.dataset.key
      if (key) store(DP.state.selectedNode, key, target.value)
      return
    }
    var modal = document.getElementById('drama-asset-modal')
    if (modal && modal.contains(target) && target.type === 'search') {
      assetQuery = target.value
      renderAssetModal()
    }
  })

  document.addEventListener('change', function (event) {
    var layer = DP.configLayer
    var target = event.target
    // Selects only emit change; text fields are handled by the input listener.
    if (layer && layer.contains(target) && target.tagName === 'SELECT') {
      var key = target.dataset && target.dataset.key
      if (key) store(DP.state.selectedNode, key, target.value)
      return
    }
    var modal = document.getElementById('drama-asset-modal')
    if (!modal || !modal.contains(event.target)) return
    if (target && target.classList && target.classList.contains('dp-asset-file')) {
      uploadFiles(target.files)
      target.value = ''
      return
    }
    if (target && target.classList && target.classList.contains('dp-ref-file')) {
      var file = target.files && target.files[0]
      target.value = ''
      if (!file) return
      fetch('/api/drama/reference-upload?projectId=' + encodeURIComponent(DP.state.currentId), {
        method: 'POST',
        headers: { 'x-file-name': encodeURIComponent(file.name) },
        body: file
      }).then(function (response) {
        return response.json().catch(function () { return {} }).then(function (data) {
          if (!response.ok || data.error) throw new Error(data.error || ('HTTP ' + response.status))
          addReference(DP.state.selectedNode, data.url, (data.entry && data.entry.name) || file.name)
        })
      }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
    }
  })

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return
    if (document.getElementById('drama-asset-modal')) { closeAssetModal(); return }
    if (DP.state.selectedNode) {
      DP.state.selectedNode = ''
      if (DP.hideConfig) DP.hideConfig()
    }
  })

  document.addEventListener('click', function (event) {
    var target = event.target
    var layer = DP.configLayer
    if (layer && layer.contains(target)) {
      if (target.closest('[data-close]')) {
        DP.state.selectedNode = ''
        DP.hideConfig()
        Array.prototype.forEach.call(document.querySelectorAll('.cv-node.selected'), function (node) {
          node.classList.remove('selected')
        })
        return
      }
      if (target.closest('[data-expand]')) {
        layer.classList.toggle('is-wide')
        return
      }
      if (target.closest('[data-asset-library]')) {
        DP.openAssetLibrary(DP.state.selectedNode)
        return
      }
      if (target.closest('[data-reference-upload]')) {
        var picker = layer.querySelector('.dp-ref-file')
        if (picker) picker.click()
        return
      }
      var removeRef = target.closest('[data-ref-remove]')
      if (removeRef) {
        removeReference(DP.state.selectedNode, Number(removeRef.getAttribute('data-ref-remove')))
        return
      }
      var targetChip = target.closest('[data-target]')
      if (targetChip) {
        DP.state['mediaTarget:' + DP.state.selectedNode] = targetChip.dataset.target
        Array.prototype.forEach.call(targetChip.parentNode.children, function (row) {
          row.classList.toggle('is-on', row === targetChip)
        })
        var generate = layer.querySelector('.dp-generate')
        if (generate) generate.dataset.kind = targetChip.dataset.target
        return
      }
      var chip = target.closest('.dp-choice')
      if (chip) {
        store(DP.state.selectedNode, chip.dataset.key, chip.dataset.value)
        Array.prototype.forEach.call(chip.parentNode.children, function (row) {
          row.classList.toggle('is-on', row === chip)
        })
      }
      return
    }

    var modal = document.getElementById('drama-asset-modal')
    if (!modal) return
    if (target === modal) { closeAssetModal(); return }
    if (target.closest('.dp-asset-close')) { closeAssetModal(); return }
    if (target.closest('.dp-asset-refresh')) {
      assetCache = null
      var grid = modal.querySelector('.dp-asset-grid')
      if (grid) grid.innerHTML = '<div class="dp-asset-empty">' + DP.t('canvas.loading') + '</div>'
      DP.api('/assets?id=' + encodeURIComponent(DP.state.currentId)).then(function (data) {
        assetCache = data
        renderAssetModal()
      }).catch(function (error) {
        assetCache = { media: {} }
        if (grid) grid.innerHTML = '<div class="dp-asset-empty">' + DP.esc(error.message) + '</div>'
      })
      return
    }
    var folder = target.closest('[data-folder]')
    if (folder) {
      assetFolder = folder.dataset.folder
      assetPicked = null
      renderAssetModal()
      return
    }
    if (target.closest('.dp-asset-sync')) {
      DP.api('/asset-sync', { projectId: DP.state.currentId }).then(function () { return reloadAssets() }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
      return
    }
    if (target.closest('.dp-asset-newfolder')) {
      var name = window.prompt(DP.t('canvas.assetNewFolderPrompt'))
      if (!name || !name.trim()) return
      DP.api('/asset-folders', { projectId: DP.state.currentId, name: name.trim() }).then(function () { return reloadAssets() }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
      return
    }
    if (target.closest('.dp-asset-upload')) {
      var picker = modal.querySelector('.dp-asset-file')
      if (picker) picker.click()
      return
    }
    if (target.closest('.dp-asset-file')) return
    var deleteFolder = target.closest('[data-folder-delete]')
    if (deleteFolder) {
      if (!window.confirm(DP.t('canvas.assetDeleteFolderConfirm'))) return
      DP.api('/asset-folders/delete', { projectId: DP.state.currentId, id: deleteFolder.getAttribute('data-folder-delete') }).then(function () { return reloadAssets() }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
      return
    }
    var card = target.closest('[data-asset]')
    if (card) {
      assetPicked = card.dataset.asset
      renderAssetModal()
      return
    }
    if (target.closest('.dp-asset-insert')) { insertPicked(); return }
    if (target.closest('.dp-asset-reference')) { usePickedAsReference(); return }
  })
})()