/**
 * 「图片编辑」节点 —— 图生图 / 局部重绘：上传源图（可选蒙版）后提交 image-edit 任务。
 *
 * 只依赖 `DP.registerNode` 与 `/api/drama/tools/*` 接口（upload / submit / task /
 * tasks / cancel），不改 core/canvas/config/events 等共享文件。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'image-edit'
  var TOOL_KIND = 'image-edit'
  var POLL_MS = 1500
  var SIZES = ['1024x1024', '1024x1536', '1536x1024', 'auto']

  /** 轮询控制器与提交序号都放在闭包里：只认最后一次提交/恢复的任务。 */
  var poller = null
  var token = 0

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.imageEdit
    if (!current || typeof current !== 'object') {
      current = state.imageEdit = {
        projectId: '',
        restoredFor: '',
        taskId: '',
        task: null,
        submitting: false,
        uploading: '',
        error: ''
      }
    }
    return current
  }

  function configBag() {
    var configs = DP.state.configs || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function configValue(key) {
    var value = configBag()[key]
    return value === undefined || value === null ? '' : String(value)
  }

  /** 统一走 DP.storeNodeConfig，和画布其它节点共用同一份 configs 与去抖保存。 */
  function store(key, value) {
    if (DP.storeNodeConfig) {
      DP.storeNodeConfig(NODE, key, value)
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var nodeBag = configs[NODE] || (configs[NODE] = {})
    var values = nodeBag[NODE] || (nodeBag[NODE] = {})
    values[key] = value
  }

  function errorText(value) {
    var text = value === undefined || value === null ? '' : String(value)
    if (!text) return ''
    return DP.runtimeText ? DP.runtimeText(text) : text
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function isActive(task) {
    return DP.toolTaskActive(task)
  }

  function stopPolling() {
    token += 1
    if (poller) {
      poller.stop()
      poller = null
    }
  }

  /** 把用户填的值收成项目内相对路径：接受相对路径与 /drama-media/<id>/ 链接。 */
  function relativeOf(projectId, value) {
    var raw = String(value === undefined || value === null ? '' : value).trim().replace(/\\/g, '/')
    if (!raw) return ''
    if (/^(https?:|data:|blob:)/i.test(raw)) return ''
    if (raw.charAt(0) === '/') {
      var encoded = '/drama-media/' + encodeURIComponent(projectId) + '/'
      var plain = '/drama-media/' + projectId + '/'
      var rest = ''
      if (raw.indexOf(encoded) === 0) rest = raw.slice(encoded.length)
      else if (raw.indexOf(plain) === 0) rest = raw.slice(plain.length)
      else return ''
      try {
        return rest.split('/').map(decodeURIComponent).join('/')
      } catch (error) {
        return rest
      }
    }
    return raw
  }

  /** 源图/蒙版的预览地址：外链原样用，其余按项目拼 /drama-media。 */
  function previewUrl(projectId, value) {
    var raw = String(value === undefined || value === null ? '' : value).trim()
    if (!raw) return ''
    if (/^(https?:|data:|blob:)/i.test(raw)) return raw
    if (raw.charAt(0) === '/') return raw
    var relative = relativeOf(projectId, raw)
    return relative && DP.mediaUrl ? DP.mediaUrl(projectId, relative) : ''
  }

  function progressText(task) {
    var progress = task && task.progress
    if (!progress) return ''
    var done = Number(progress.done) || 0
    var total = Number(progress.total) || 0
    var label = errorText(progress.label)
    var counter = total > 0 ? done + '/' + total : String(done)
    return label ? DP.t('node.imageEditProgress', { counter: counter, label: label }) : counter
  }

  function logTail(task) {
    var log = task && task.log
    if (!log || !log.length) return ''
    var line = log[log.length - 1]
    return line === undefined || line === null ? '' : errorText(String(line))
  }

  function resultImages(task) {
    var result = task && task.result
    if (!result || typeof result !== 'object') return []
    var rows = Array.isArray(result.images) ? result.images : []
    var files = []
    rows.forEach(function (row) {
      if (typeof row === 'string' && row) {
        files.push({ relative: row, url: '', name: row.split('/').pop() || row })
        return
      }
      if (!row || typeof row !== 'object') return
      var relative = typeof row.relative === 'string' ? row.relative : ''
      var url = typeof row.url === 'string' ? row.url : ''
      if (!relative && !url) return
      files.push({
        relative: relative,
        url: url,
        name: typeof row.name === 'string' && row.name ? row.name : (relative || url).split('/').pop()
      })
    })
    return files
  }

  function imageUrlOf(projectId, file) {
    if (file.url) return file.url
    if (!file.relative) return ''
    if (/^\/drama-media\//.test(file.relative)) return file.relative
    return DP.mediaUrl ? DP.mediaUrl(projectId, file.relative) : ''
  }

  function startPolling(taskId) {
    stopPolling()
    var mine = token
    poller = DP.pollToolTask(taskId, {
      delay: POLL_MS,
      interval: POLL_MS,
      shouldStop: function () {
        if (mine !== token) return true
        var current = nodeState()
        return current.taskId !== taskId || DP.state.currentId !== current.projectId
      },
      onTask: function (task) {
        var current = nodeState()
        current.task = task
        current.error = task.status === 'failed' ? errorText(task.error) : ''
        if (isActive(task)) render()
      },
      onDone: function (task) {
        var current = nodeState()
        current.task = task
        current.error = task.status === 'failed' ? errorText(task.error) : ''
        render()
      },
      onMissing: function () {
        var current = nodeState()
        current.taskId = ''
        current.error = DP.t('node.imageEditTaskMissing')
        render()
      },
      onError: function (error) {
        var current = nodeState()
        current.error = error && error.message ? error.message : String(error)
        render()
      }
    })
  }

  /** 刷新后恢复：按项目取最近一条 image-edit 任务，运行中则继续轮询。 */
  function restore(project) {
    var current = nodeState()
    if (!project || current.restoredFor === project.id) return
    current.restoredFor = project.id
    if (current.taskId) return
    DP.api('/tools/tasks?projectId=' + encodeURIComponent(project.id)).then(function (payload) {
      var tasks = payload && Array.isArray(payload.tasks) ? payload.tasks : []
      var latest = null
      tasks.forEach(function (task) {
        if (!task || task.kind !== TOOL_KIND) return
        if (!latest || String(task.createdAt || '') > String(latest.createdAt || '')) latest = task
      })
      if (!latest || current.taskId || current.restoredFor !== project.id) return
      current.projectId = project.id
      current.taskId = latest.id
      current.task = latest
      current.error = latest.status === 'failed' ? errorText(latest.error) : ''
      if (isActive(latest)) startPolling(latest.id)
      render()
    }).catch(function () {
      // 任务列表不可用不影响新提交。
    })
  }

  function adoptProject(project) {
    var current = nodeState()
    if (!project || !current.projectId || current.projectId === project.id) return
    stopPolling()
    current.projectId = project.id
    current.taskId = ''
    current.task = null
    current.error = ''
  }

  /** 只接受图片：类型不支持时给出内联提示，不发请求。 */
  function acceptFile(file, accept) {
    if (!file) return null
    var type = String(file.type || '')
    var name = String(file.name || '')
    var allowImage = accept === 'image/*'
    if (allowImage && type && type.indexOf('image/') !== 0) return 'type'
    if (allowImage && !type && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name)) return 'type'
    return null
  }

  function pickFile(accept) {
    return new Promise(function (resolve) {
      var input = document.createElement('input')
      input.type = 'file'
      input.accept = accept || 'image/*'
      input.style.display = 'none'
      document.body.appendChild(input)
      function cleanup() {
        if (input.parentNode) input.parentNode.removeChild(input)
      }
      input.addEventListener('change', function () {
        var file = input.files && input.files[0] ? input.files[0] : null
        cleanup()
        resolve(file)
      })
      input.addEventListener('cancel', function () {
        cleanup()
        resolve(null)
      })
      input.click()
    })
  }

  /** 原始 body + x-file-name 上传到 /tools/upload，返回 {relative,url,name,bytes}。 */
  function uploadFile(file, projectId) {
    var name = file && file.name ? file.name : 'upload.png'
    return DP.upload('/tools/upload', file, {
      name: name,
      query: 'projectId=' + encodeURIComponent(projectId) + '&name=' + encodeURIComponent(name),
      contentType: 'application/octet-stream'
    })
  }

  /** 上传源图 / 蒙版：成功后把项目内相对路径写回同名字段。 */
  function upload(key) {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.error = DP.t('node.imageEditNeedProject')
      render()
      return
    }
    if (current.uploading) return
    current.uploading = key
    current.error = ''
    render()
    pickFile('image/*').then(function (file) {
      if (!file) {
        current.uploading = ''
        render()
        return null
      }
      if (acceptFile(file, 'image/*') === 'type') {
        current.uploading = ''
        current.error = DP.t('node.imageEditUnsupported', { name: DP.fileNameOf(file.name) })
        render()
        return null
      }
      return uploadFile(file, project.id).then(function (data) {
        current.uploading = ''
        var relative = data && typeof data.relative === 'string' ? data.relative : ''
        if (!relative) {
          current.error = DP.t('node.imageEditUploadFailed')
          render()
          return
        }
        store(key, relative)
        DP.notify('ok', key === 'mask' ? 'node.imageEditMaskReady' : 'node.imageEditSourceReady')
      })
    }).catch(function (error) {
      current.uploading = ''
      current.error = error && error.message ? error.message : String(error)
      render()
    })
  }

  function generate() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.error = DP.t('node.imageEditNeedProject')
      render()
      return
    }
    if (current.submitting || isActive(current.task)) return
    var prompt = configValue('prompt').trim()
    if (!prompt) {
      current.error = DP.t('node.imageEditNeedPrompt')
      render()
      return
    }
    var sourceRelative = relativeOf(project.id, configValue('source'))
    if (!sourceRelative) {
      current.error = DP.t('node.imageEditNeedSource')
      render()
      return
    }
    var maskRelative = relativeOf(project.id, configValue('mask'))
    var input = {
      prompt: prompt,
      model: configValue('model').trim(),
      size: configValue('size').trim() || SIZES[0],
      images: [{ relative: sourceRelative, name: sourceRelative.split('/').pop() || 'source.png' }]
    }
    if (maskRelative) input.mask = { relative: maskRelative, name: maskRelative.split('/').pop() || 'mask.png' }
    stopPolling()
    current.projectId = project.id
    current.submitting = true
    current.error = ''
    current.task = null
    current.taskId = ''
    render()
    DP.submitTool(TOOL_KIND, input, project.id).then(function (payload) {
      var task = payload && payload.task
      current.submitting = false
      if (!task || !task.id) {
        current.error = DP.t('node.imageEditTaskMissing')
        render()
        return
      }
      current.taskId = task.id
      current.task = task
      startPolling(task.id)
      render()
    }).catch(function (error) {
      current.submitting = false
      current.error = error && error.message ? error.message : String(error)
      render()
    })
  }

  function cancel() {
    var current = nodeState()
    if (!current.taskId || !isActive(current.task)) return
    DP.cancelTool(current.taskId).then(function () {
      startPolling(current.taskId)
    }).catch(function (error) {
      current.error = error && error.message ? error.message : String(error)
      render()
    })
  }

  function chipTone(status) {
    if (status === 'done') return 'done'
    if (status === 'failed') return 'failed'
    if (status === 'cancelled') return 'blocked'
    if (status === 'running' || status === 'queued') return 'running'
    return ''
  }

  function statusChip(status) {
    var tone = chipTone(status)
    // 排队与运行对用户是同一件事：都显示「进行中」。
    var text = tone ? DP.statusText(status === 'queued' ? 'running' : status) : DP.t('node.imageEditIdle')
    return '<span class="chip' + (tone ? ' ' + tone : '') + '">' + DP.esc(text) + '</span>'
  }

  function thumbsHtml(projectId, files) {
    return files.slice(0, 4).map(function (file) {
      var url = imageUrlOf(projectId, file)
      if (!url) return ''
      return '<figure class="cv-thumb-figure" data-metrics-scope>' +
        '<img src="' + DP.esc(url) + '" alt="' + DP.esc(file.name || '') + '" title="' + DP.esc(url) +
        '" class="cv-thumb" data-metrics />' +
        '<figcaption class="cv-thumb-meta" data-metrics-text></figcaption></figure>'
    }).join('')
  }

  /** 已选源图/蒙版的 chip：缩略图 + 文件名 + 移除（不显示任何本机路径）。 */
  function sourceChipsHtml(project) {
    var rows = [
      { key: 'source', labelKey: 'node.imageEditSource', value: configValue('source') },
      { key: 'mask', labelKey: 'node.imageEditMask', value: configValue('mask') }
    ]
    var chips = rows.map(function (row) {
      if (!row.value) return ''
      var url = previewUrl(project.id, row.value)
      var name = DP.fileNameOf(row.value) || row.value
      return '<span class="cv-ref-chip" title="' + DP.esc(name) + '">' +
        (url && row.key === 'source' ? '<img class="cv-ref-thumb" src="' + DP.esc(url) + '" alt="" data-metrics />' : '') +
        '<span class="cv-ref-name">' + DP.esc(DP.t(row.labelKey)) + ' · ' + DP.esc(name) + '</span>' +
        '<button type="button" class="cv-ref-remove" data-act="node:image-edit:clear" data-field="' + row.key +
        '" title="' + DP.esc(DP.t('node.referenceRemove')) + '">×</button></span>'
    }).join('')
    return chips ? '<div class="cv-ref-chips" data-ref-chips>' + chips + '</div>' : ''
  }

  function body(project) {
    var current = nodeState()
    if (!project) return '<div class="cv-preview">' + DP.esc(DP.t('node.imageEditNeedProject')) + '</div>'
    adoptProject(project)
    restore(project)
    var projectId = current.projectId || project.id
    var task = current.task
    var status = current.submitting ? 'running' : (task ? task.status : 'idle')
    var active = current.submitting || isActive(task)
    var sourceUrl = previewUrl(project.id, configValue('source'))
    var maskValue = configValue('mask')
    var maskUrl = previewUrl(project.id, maskValue)
    var results = thumbsHtml(projectId, resultImages(task))
    var preview = results || (sourceUrl
      ? '<div class="cv-thumb-grid" data-metrics-scope>' +
        '<figure class="cv-thumb-figure"><img src="' + DP.esc(sourceUrl) + '" alt="" title="' + DP.esc(sourceUrl) +
        '" class="cv-thumb" data-metrics style="max-width:' + (maskUrl ? '62%' : '100%') + '" />' +
        '<figcaption class="cv-thumb-meta" data-metrics-text></figcaption></figure>' +
        (maskUrl ? '<img src="' + DP.esc(maskUrl) + '" alt="" title="' + DP.esc(DP.t('node.imageEditMask')) +
          '" class="cv-thumb" style="max-width:32%;opacity:.85" />' : '') +
        '</div>'
      : DP.t('node.imageEditEmpty'))
    var stage = progressText(task)
    var note = current.error || stage || logTail(task) ||
      (active ? DP.t('node.imageEditGenerating') : '') ||
      (maskValue ? '' : DP.t('node.imageEditMaskHint'))
    var tone = current.error ? ' cv-hint-error' : ''
    var failure = current.error || (task && task.status === 'failed' ? errorText(task.error) : '')
    var failureHtml = task && task.status === 'failed'
      ? DP.errorBlockHtml(failure, { title: DP.t('node.errorSummary'), requestId: task.requestId })
      : ''
    var runningHtml = active ? DP.stillRunningHtml({ cancelAct: isActive(task) ? 'node:image-edit:cancel' : '' }) : ''
    var uploadLabel = function (key, idleKey) {
      return current.uploading === key ? DP.t('node.imageEditUploading') : DP.t(idleKey)
    }
    return '<div class="chips">' + statusChip(status) +
      '<span class="chip">' + DP.esc(configValue('size').trim() || SIZES[0]) + '</span>' +
      '<span class="chip' + (maskValue ? ' done' : '') + '">' +
      DP.esc(DP.t(maskValue ? 'node.imageEditMaskOn' : 'node.imageEditMaskOff')) + '</span>' +
      '</div>' +
      '<div class="cv-preview">' + preview + '</div>' +
      sourceChipsHtml(project) +
      '<div class="actions">' +
      '<button class="btn small" data-act="node:image-edit:upload-source"' +
      (current.uploading ? ' disabled' : '') + '>' + uploadLabel('source', 'node.imageEditUploadSource') + '</button>' +
      '<button class="btn small" data-act="node:image-edit:upload-mask"' +
      (current.uploading ? ' disabled' : '') + '>' + uploadLabel('mask', 'node.imageEditUploadMask') + '</button>' +
      '<button class="btn small primary" data-act="node:image-edit:generate"' + (active ? ' disabled' : '') + '>' +
      DP.t(active ? 'node.imageEditGenerating' : 'node.imageEditGenerate') + '</button>' +
      (isActive(task) ? '<button class="btn small" data-act="node:image-edit:cancel">' + DP.t('node.imageEditCancel') + '</button>' : '') +
      '</div>' +
      runningHtml +
      failureHtml +
      (note && !failureHtml ? '<div class="cv-hint' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.imageEdit',
      icon: NODE,
      x: 760,
      y: 1320,
      w: 620,
      h: 520,
      surface: 'panel',
      order: 94
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 16-5-5L5 20"/><path d="m15 4 2 2 3-3"/></svg>',
    body: body,
    fields: [
      { key: 'prompt', type: 'textarea', label: 'node.imageEditPrompt', placeholder: 'node.imageEditPromptHint' },
      { key: 'source', type: 'text', label: 'node.imageEditSource', placeholder: 'node.imageEditSourceHint' },
      { key: 'mask', type: 'text', label: 'node.imageEditMask', placeholder: 'node.imageEditMaskFieldHint' },
      { key: 'model', type: 'model', modelKind: 'image', label: 'node.imageEditModel' },
      { key: 'size', type: 'choice', label: 'node.imageEditSize', options: SIZES }
    ],
    actions: {
      'upload-source': function () {
        upload('source')
      },
      'upload-mask': function () {
        upload('mask')
      },
      clear: function (button) {
        var field = button && button.getAttribute ? button.getAttribute('data-field') : ''
        if (field !== 'source' && field !== 'mask') return
        store(field, '')
        render()
      },
      generate: generate,
      cancel: cancel
    },
    locales: {
      zh: {
        'node.imageEdit': '图片编辑',
        'node.imageEditIdle': '空闲',
        'node.imageEditPrompt': '编辑提示词',
        'node.imageEditPromptHint': '描述要保留什么、要改变什么',
        'node.imageEditSource': '源图',
        'node.imageEditSourceHint': '填项目内相对路径或 /drama-media 链接，也可直接上传',
        'node.imageEditMask': '蒙版（可选）',
        'node.imageEditMaskFieldHint': '填蒙版路径；白色区域会被修改，黑色区域保留',
        'node.imageEditMaskHint': '局部编辑需蒙版',
        'node.imageEditMaskOn': '已加蒙版',
        'node.imageEditMaskOff': '无蒙版',
        'node.imageEditModel': '图片模型',
        'node.imageEditSize': '尺寸',
        'node.imageEditEmpty': '选择一张图片',
        'node.imageEditGenerate': '生成',
        'node.imageEditGenerating': '生成中…',
        'node.imageEditCancel': '取消',
        'node.imageEditUploadSource': '上传源图',
        'node.imageEditUploadMask': '上传蒙版',
        'node.imageEditUploading': '上传中…',
        'node.imageEditProgress': '{counter} · {label}',
        'node.imageEditNeedProject': '先选择一个项目，再编辑图片',
        'node.imageEditNeedPrompt': '请先填写编辑提示词',
        'node.imageEditNeedSource': '请先选择或上传源图',
        'node.imageEditUploadFailed': '上传没有返回文件路径',
        'node.imageEditUnsupported': '不支持的文件类型：{name}（只接受图片）',
        'node.imageEditSourceReady': '源图已上传',
        'node.imageEditMaskReady': '蒙版已上传',
        'node.imageEditTaskMissing': '任务不存在或已被清理'
      },
      en: {
        'node.imageEdit': 'Image edit',
        'node.imageEditIdle': 'Idle',
        'node.imageEditPrompt': 'Edit prompt',
        'node.imageEditPromptHint': 'Describe what to keep and what to change',
        'node.imageEditSource': 'Source image',
        'node.imageEditSourceHint': 'Project-relative path or /drama-media link, or upload below',
        'node.imageEditMask': 'Mask (optional)',
        'node.imageEditMaskFieldHint': 'Mask path; white areas are edited, black areas kept',
        'node.imageEditMaskHint': 'Local edits need a mask',
        'node.imageEditMaskOn': 'Mask on',
        'node.imageEditMaskOff': 'No mask',
        'node.imageEditModel': 'Image model',
        'node.imageEditSize': 'Size',
        'node.imageEditEmpty': 'Pick an image',
        'node.imageEditGenerate': 'Generate',
        'node.imageEditGenerating': 'Generating…',
        'node.imageEditCancel': 'Cancel',
        'node.imageEditUploadSource': 'Upload source',
        'node.imageEditUploadMask': 'Upload mask',
        'node.imageEditUploading': 'Uploading…',
        'node.imageEditProgress': '{counter} · {label}',
        'node.imageEditNeedProject': 'Select a project to edit images',
        'node.imageEditNeedPrompt': 'Enter an edit prompt first',
        'node.imageEditNeedSource': 'Pick or upload a source image first',
        'node.imageEditUploadFailed': 'Upload returned no file path',
        'node.imageEditUnsupported': 'Unsupported file type: {name} (images only)',
        'node.imageEditSourceReady': 'Source uploaded',
        'node.imageEditMaskReady': 'Mask uploaded',
        'node.imageEditTaskMissing': 'Task missing or already cleaned up'
      }
    }
  })
})()
