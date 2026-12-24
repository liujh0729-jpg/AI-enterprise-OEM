/**
 * 「AI 图片」节点 —— 文生图：提交 image-generate 工具任务并轮询展示进度与结果。
 *
 * 只依赖 `DP.registerNode` 与 `/api/drama/tools/*` 接口（submit / task / tasks /
 * cancel / asset-link），不改 core/canvas/config/events 等共享文件。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'ai-image'
  var TOOL_KIND = 'image-generate'
  var POLL_MS = 1500
  var MAX_REFERENCES = 8
  var RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4']
  var SIZE_BY_RATIO = {
    '16:9': '1536x1024',
    '9:16': '1024x1536',
    '1:1': '1024x1024',
    '4:3': '1024x768',
    '3:4': '768x1024'
  }

  /** 轮询控制器与提交序号都放在闭包里：只认最后一次提交/恢复的任务。 */
  var poller = null
  var token = 0

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.aiImage
    if (!current || typeof current !== 'object') {
      current = state.aiImage = {
        projectId: '',
        restoredFor: '',
        taskId: '',
        task: null,
        submitting: false,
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

  function progressText(task) {
    var progress = task && task.progress
    if (!progress) return ''
    var done = Number(progress.done) || 0
    var total = Number(progress.total) || 0
    var label = errorText(progress.label)
    var counter = total > 0 ? done + '/' + total : String(done)
    return label ? DP.t('node.aiImageProgress', { counter: counter, label: label }) : counter
  }

  function logTail(task) {
    var log = task && task.log
    if (!log || !log.length) return ''
    var line = log[log.length - 1]
    return line === undefined || line === null ? '' : errorText(String(line))
  }

  /** 任务结果里的图片：`{relative,url,name}`，兼容字符串路径。 */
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

  /** 结果图在本机的可显示地址：优先结果自带 url，其次按项目拼 /drama-media。 */
  function imageUrlOf(projectId, file) {
    if (file.url) return file.url
    if (!file.relative) return ''
    if (/^\/drama-media\//.test(file.relative)) return file.relative
    return DP.mediaUrl ? DP.mediaUrl(projectId, file.relative) : ''
  }

  /** 一次任务交给统一轮询：终态停止，运行中按 POLL_MS 再查。 */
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
        current.error = DP.t('node.aiImageTaskMissing')
        render()
      },
      onError: function (error) {
        var current = nodeState()
        current.error = error && error.message ? error.message : String(error)
        render()
      }
    })
  }

  /** 刷新后恢复：按项目取最近一条同名工具任务，运行中则继续轮询。 */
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

  /** 切项目时清空上一项目的任务，避免旧结果挂在新项目上。 */
  function adoptProject(project) {
    var current = nodeState()
    if (!project || !current.projectId || current.projectId === project.id) return
    stopPolling()
    current.projectId = project.id
    current.taskId = ''
    current.task = null
    current.error = ''
  }

  function ratioValue() {
    var ratio = configValue('ratio')
    return RATIOS.indexOf(ratio) === -1 ? RATIOS[0] : ratio
  }

  function sizeValue() {
    var size = configValue('size').trim()
    if (size) return size
    // 目录声明了尺寸时优先用声明的首项，再退回比例映射。
    var sizes = catalogSizes()
    if (sizes.length) return sizes[0].id
    return SIZE_BY_RATIO[ratioValue()]
  }

  function generate() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.error = DP.t('node.aiImageNeedProject')
      render()
      return
    }
    if (current.submitting || isActive(current.task)) return
    var prompt = configValue('prompt').trim()
    if (!prompt) {
      current.error = DP.t('node.aiImageNeedPrompt')
      render()
      return
    }
    stopPolling()
    current.projectId = project.id
    current.submitting = true
    current.error = ''
    current.task = null
    current.taskId = ''
    render()
    var input = {
      prompt: prompt,
      model: configValue('model').trim(),
      size: sizeValue(),
      ratio: ratioValue()
    }
    // 画质只在目录声明过时才提交；未声明的模型不传该参数。
    if (catalogQualities().length && configValue('quality')) input.quality = configValue('quality')
    DP.submitTool(TOOL_KIND, input, project.id).then(function (payload) {
      var task = payload && payload.task
      current.submitting = false
      if (!task || !task.id) {
        current.error = DP.t('node.aiImageTaskMissing')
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

  /**
   * 设为参考图：写本节点 configs.references（最多 8 张）。
   * 先按 /asset-link 换公网可读地址，换不到时退回 /drama-media 预览地址。
   */
  function addReference(index) {
    var current = nodeState()
    var files = resultImages(current.task)
    var file = files[Number(index)]
    if (!file) return
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      DP.notify('error', 'node.aiImageNeedProject')
      return
    }
    var preview = imageUrlOf(project.id, file)
    var append = function (url) {
      var configs = DP.state.configs || (DP.state.configs = {})
      var nodeBag = configs[NODE] || (configs[NODE] = {})
      var fields = nodeBag[NODE] || (nodeBag[NODE] = {})
      var list = Array.isArray(fields.references) ? fields.references.slice() : []
      var exists = list.some(function (ref) {
        if (!ref) return false
        if (typeof ref === 'string') return ref === url
        return (ref.relative && ref.relative === file.relative) || ref.url === url
      })
      if (exists) {
        DP.notify('ok', 'node.aiImageRefExists')
        return
      }
      if (list.length >= MAX_REFERENCES) {
        DP.notify('error', 'node.aiImageRefFull')
        return
      }
      list.push({ url: url, name: file.name || (file.relative || url).split('/').pop(), relative: file.relative })
      store('references', list.slice(0, MAX_REFERENCES))
      DP.notify('ok', 'node.aiImageReferenced')
    }
    if (!file.relative) {
      if (preview) append(preview)
      return
    }
    DP.api('/asset-link', {
      projectId: project.id,
      relative: file.relative,
      name: file.name,
      kind: 'uploads',
      allowLocal: true
    }).then(function (data) {
      append(data && data.url ? data.url : preview)
    }).catch(function () {
      // 公网通道不可用时仍可作预览参考。
      if (preview) append(preview)
    })
  }

  /** 目录声明的尺寸/画质：未声明（空数组）时控件整段不出现。 */
  function catalogSizes() {
    return DP.catalogOptions ? DP.catalogOptions('imageSizeOptions') : []
  }

  function catalogQualities() {
    return DP.catalogOptions ? DP.catalogOptions('qualityOptions') : []
  }

  /** 画幅网格：纯 DOM 分段控件，点击写 configs.ratio。 */
  function ratioHtml() {
    var current = ratioValue()
    return DP.segmentedHtml({
      label: 'node.aiImageRatio',
      grid: true,
      act: 'node:ai-image:ratio',
      attr: 'data-ratio',
      value: current,
      options: RATIOS.map(function (ratio) {
        return { value: ratio, label: ratio, title: 'node.aiImageRatio' }
      })
    })
  }

  /** 尺寸/画质分段：只在模型目录声明过时渲染。 */
  function sizeHtml() {
    var sizes = catalogSizes()
    if (!sizes.length) return ''
    return DP.segmentedHtml({
      label: 'node.aiImageSize',
      act: 'node:ai-image:size',
      attr: 'data-size',
      value: configValue('size') || sizes[0].id,
      options: sizes
    })
  }

  function qualityHtml() {
    var qualities = catalogQualities()
    if (!qualities.length) return ''
    return DP.segmentedHtml({
      label: 'node.aiImageQuality',
      act: 'node:ai-image:quality',
      attr: 'data-quality',
      value: configValue('quality') || qualities[0].id,
      options: qualities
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
    var text = tone ? DP.statusText(status === 'queued' ? 'running' : status) : DP.t('node.aiImageIdle')
    return '<span class="chip' + (tone ? ' ' + tone : '') + '">' + DP.esc(text) + '</span>'
  }

  /** 结果缩略图：图片加载后由 core 的 load 委托写入真实像素与画幅。 */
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

  function body(project) {
    var current = nodeState()
    if (!project) return '<div class="cv-preview">' + DP.esc(DP.t('node.aiImageNeedProject')) + '</div>'
    adoptProject(project)
    restore(project)
    var task = current.task
    var status = current.submitting ? 'running' : (task ? task.status : 'idle')
    var active = current.submitting || isActive(task)
    var files = resultImages(task)
    var thumbs = thumbsHtml(current.projectId || project.id, files)
    var prompt = configValue('prompt').trim()
    var empty = !thumbs
    var stage = progressText(task)
    var note = current.error || stage || logTail(task) ||
      (active ? DP.t('node.aiImageGenerating') : '')
    var tone = current.error ? ' cv-hint-error' : ''
    var refButtons = files.slice(0, 4).map(function (_, index) {
      return '<button class="btn small" data-act="node:ai-image:ref" data-index="' + index + '">' +
        DP.t('node.aiImageRef') + '</button>'
    }).join('')
    // 失败任务：错误三段（摘要 / 详情 / requestId）可一键复制；运行中另给「仍在运行」。
    var failure = current.error || (task && task.status === 'failed' ? errorText(task.error) : '')
    var failureHtml = task && task.status === 'failed'
      ? DP.errorBlockHtml(failure, { title: DP.t('node.errorSummary'), requestId: task.requestId })
      : ''
    var runningHtml = active ? DP.stillRunningHtml({ cancelAct: isActive(task) ? 'node:ai-image:cancel' : '' }) : ''
    var refChips = DP.referenceChipsHtml(configBag(), {
      limit: MAX_REFERENCES,
      nodeId: NODE,
      preview: function (ref) {
        if (ref.url) return ref.url
        return DP.mediaUrl ? DP.mediaUrl(current.projectId || project.id, ref.relative) : ''
      }
    })
    return '<div class="chips">' + statusChip(status) +
      '<span class="chip">' + DP.esc(ratioValue() + ' · ' + sizeValue()) + '</span>' +
      (configValue('quality') ? '<span class="chip">' + DP.esc(configValue('quality')) + '</span>' : '') +
      '</div>' +
      '<div class="cv-preview">' + (empty
        ? (prompt ? DP.t('node.aiImageReady') : DP.t('node.aiImageEmpty'))
        : '<div class="cv-thumb-grid">' + thumbs + '</div>') +
      '</div>' +
      refChips +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:ai-image:generate"' + (active ? ' disabled' : '') + '>' +
      DP.t(active ? 'node.aiImageGenerating' : 'node.aiImageGenerate') + '</button>' +
      (isActive(task) ? '<button class="btn small" data-act="node:ai-image:cancel">' + DP.t('node.aiImageCancel') + '</button>' : '') +
      refButtons +
      '</div>' +
      ratioHtml() + sizeHtml() + qualityHtml() +
      '<div class="muted">' + DP.esc(DP.t('node.aiImageCountNote')) + '</div>' +
      runningHtml +
      failureHtml +
      (note && !failureHtml ? '<div class="cv-hint' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.aiImage',
      icon: NODE,
      x: 60,
      y: 1320,
      w: 620,
      h: 480,
      surface: 'panel',
      order: 91
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 16-5-5L5 20"/><path d="M17 3v4M15 5h4"/></svg>',
    body: body,
    fields: [
      { key: 'prompt', type: 'textarea', label: 'node.aiImagePrompt', placeholder: 'node.aiImagePromptHint' },
      { key: 'model', type: 'model', modelKind: 'image', label: 'node.aiImageModel' }
    ],
    actions: {
      generate: generate,
      cancel: cancel,
      ratio: function (button) {
        var ratio = button && button.getAttribute ? button.getAttribute('data-ratio') : ''
        if (RATIOS.indexOf(ratio) < 0) return
        store('ratio', ratio)
        render()
      },
      size: function (button) {
        var size = button && button.getAttribute ? button.getAttribute('data-size') : ''
        if (!size) return
        store('size', size)
        render()
      },
      quality: function (button) {
        var quality = button && button.getAttribute ? button.getAttribute('data-quality') : ''
        if (!quality) return
        store('quality', quality)
        render()
      },
      unref: function (button) {
        var index = Number(button && button.getAttribute ? button.getAttribute('data-index') : -1)
        var fields = configBag()
        var list = Array.isArray(fields.references) ? fields.references.slice() : []
        if (index < 0 || index >= list.length) return
        list.splice(index, 1)
        store('references', list)
        render()
      },
      ref: function (button) {
        if (!button) return
        addReference(button.getAttribute('data-index') || '0')
      }
    },
    locales: {
      zh: {
        'node.aiImage': 'AI 图片',
        'node.aiImageIdle': '空闲',
        'node.aiImagePrompt': '提示词',
        'node.aiImagePromptHint': '主体、场景、光线、构图与画风',
        'node.aiImageModel': '图片模型',
        'node.aiImageRatio': '比例',
        'node.aiImageSize': '尺寸',
        'node.aiImageQuality': '画质',
        'node.aiImageSizeHint': '留空按比例自动选择，例如 1024x1024',
        'node.aiImageGenerate': '生成',
        'node.aiImageGenerating': '生成中…',
        'node.aiImageCancel': '取消',
        'node.aiImageEmpty': '输入提示词开始',
        'node.aiImageReady': '提示词已就绪，点「生成」开始',
        'node.aiImageNeedProject': '先选择一个项目，再生成图片',
        'node.aiImageNeedPrompt': '请先填写提示词',
        'node.aiImageProgress': '{counter} · {label}',
        'node.aiImageRef': '设为参考图',
        'node.aiImageReferenced': '已加入本节点参考图',
        'node.aiImageRefExists': '这张图已在参考图里',
        'node.aiImageRefFull': '参考图最多 8 张',
        'node.aiImageCountNote': '图片生成工具一次只出一张，数量选择暂未接入',
        'node.aiImageTaskMissing': '任务不存在或已被清理'
      },
      en: {
        'node.aiImage': 'AI image',
        'node.aiImageIdle': 'Idle',
        'node.aiImagePrompt': 'Prompt',
        'node.aiImagePromptHint': 'Subject, scene, lighting, composition and style',
        'node.aiImageModel': 'Image model',
        'node.aiImageRatio': 'Aspect ratio',
        'node.aiImageSize': 'Size',
        'node.aiImageQuality': 'Quality',
        'node.aiImageSizeHint': 'Leave empty to derive from the ratio, e.g. 1024x1024',
        'node.aiImageGenerate': 'Generate',
        'node.aiImageGenerating': 'Generating…',
        'node.aiImageCancel': 'Cancel',
        'node.aiImageEmpty': 'Enter a prompt to start',
        'node.aiImageReady': 'Prompt ready — click Generate',
        'node.aiImageNeedProject': 'Select a project to generate images',
        'node.aiImageNeedPrompt': 'Enter a prompt first',
        'node.aiImageProgress': '{counter} · {label}',
        'node.aiImageRef': 'Use as reference',
        'node.aiImageReferenced': 'Added to this node\'s references',
        'node.aiImageRefExists': 'This image is already a reference',
        'node.aiImageRefFull': 'At most 8 references',
        'node.aiImageCountNote': 'The image tool returns one image per run; batch count is not wired yet',
        'node.aiImageTaskMissing': 'Task missing or already cleaned up'
      }
    }
  })
})()
