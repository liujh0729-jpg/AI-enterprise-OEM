/**
 * 「宫格分镜生成」节点 —— 行列宫格 + 每格描述，逐格提交 image-generate。
 *
 * 只依赖 `DP.registerNode` 与 `/api/drama/tools/*` 接口（submit / task / cancel /
 * asset-link），不改 core/canvas/config/events 等共享文件：
 *   - 参数：行列 1–3（默认 2×2）、每格描述、图片模型、比例、尺寸、风格补充；
 *   - 生成：按格串行提交（避免并发限流），逐格轮询，状态 = 等待 / 生成 / 完成 / 失败；
 *   - 结果：点格子预览、设为参考图、复制分镜文案、导出 JSON / 文本清单；
 *   - 恢复：每格 taskId 存 configs，刷新后恢复最近一组；切项目清理运行时状态。
 *
 * 每格是独立的图片任务产物：本节点不做整张宫格合成（后端没有拼接接口），
 * 界面上明确说明，导出清单交给外部拼版。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'storyboard-grid'
  var TOOL_KIND = 'image-generate'
  var POLL_MS = 1500
  var POLL_SLOW_MS = 3000
  var MAX_POLL = 1200
  var LIMIT = 600
  var MAX_REFERENCES = 8
  var ACTIVE = { queued: 1, running: 1 }
  var RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4']
  var SIZE_BY_RATIO = {
    '16:9': '1536x1024',
    '9:16': '1024x1536',
    '1:1': '1024x1024',
    '4:3': '1024x768',
    '3:4': '768x1024'
  }
  var TEMPLATE_DIMS = {
    '4': { rows: 2, cols: 2 },
    '6': { rows: 2, cols: 3 },
    '9': { rows: 3, cols: 3 }
  }
  var TEMPLATE_PICK = {
    '4': [0, 2, 4, 8],
    '6': [0, 1, 2, 4, 5, 8],
    '9': [0, 1, 2, 3, 4, 5, 6, 7, 8]
  }
  var TEMPLATE_KEYS = [
    'node.storyboardGridT1', 'node.storyboardGridT2', 'node.storyboardGridT3',
    'node.storyboardGridT4', 'node.storyboardGridT5', 'node.storyboardGridT6',
    'node.storyboardGridT7', 'node.storyboardGridT8', 'node.storyboardGridT9'
  ]
  /** 运行时状态只服务本节点渲染；持久数据只走 configs（prompts / taskIds / 参数）。 */
  var S = {
    projectId: '',
    restoredFor: '',
    previewIndex: -1,
    running: false,
    cancelRequested: false,
    cells: [],
    error: '',
    note: '',
    template: '4'
  }
  var pollers = []
  var token = 0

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

  function readArray(key) {
    var value = configBag()[key]
    return Array.isArray(value) ? value.slice() : []
  }

  function render() {
    if (typeof DP.render !== 'function') return
    // 正在生成时用户仍可能在改描述：输入框聚焦期间不整页重绘，避免打断输入。
    var active = document.activeElement
    if (active && active.closest && active.closest('[data-grid-cell]')) return
    DP.render()
  }

  function errorText(value) {
    var text = value && value.message ? value.message : String(value || '')
    return DP.runtimeText ? DP.runtimeText(text) : text
  }

  function clampDim(value, fallback) {
    var number = Number(value)
    if (!isFinite(number)) return fallback
    number = Math.round(number)
    return number >= 1 && number <= 3 ? number : fallback
  }

  function dims() {
    var rows = clampDim(configValue('rows'), 2)
    var cols = clampDim(configValue('cols'), 2)
    return { rows: rows, cols: cols, count: rows * cols }
  }

  function ratioValue() {
    var ratio = configValue('ratio')
    return RATIOS.indexOf(ratio) === -1 ? RATIOS[0] : ratio
  }

  function sizeValue() {
    var size = configValue('size').trim()
    return size || SIZE_BY_RATIO[ratioValue()]
  }

  function modelValue() {
    return configValue('model').trim()
  }

  /** 每格描述：按当前格数补齐，缺省为空串；只读，不写配置。 */
  function prompts() {
    var total = dims().count
    var list = readArray('prompts')
    while (list.length < total) list.push('')
    if (list.length > total) list.length = total
    return list.map(function (item) { return item === undefined || item === null ? '' : String(item) })
  }

  function setPrompt(index, text) {
    var list = prompts()
    if (index < 0 || index >= list.length) return
    list[index] = text
    store('prompts', list)
  }

  function newCell() {
    return { status: '', taskId: '', task: null, error: '' }
  }

  /** 运行时格子数组与当前行列对齐：新增补空，缩小时截断（隐藏格不再展示）。 */
  function cellsNow() {
    var total = dims().count
    while (S.cells.length < total) S.cells.push(newCell())
    if (S.cells.length > total) S.cells.length = total
    return S.cells
  }

  function taskIds() {
    var total = dims().count
    var list = readArray('taskIds')
    while (list.length < total) list.push('')
    if (list.length > total) list.length = total
    return list.map(function (item) { return typeof item === 'string' ? item : '' })
  }

  function setTaskId(index, id) {
    var list = taskIds()
    if (index < 0 || index >= list.length) return
    list[index] = id || ''
    store('taskIds', list)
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

  function firstImage(task) {
    var files = resultImages(task)
    return files.length ? files[0] : null
  }

  /** 结果图可显示地址：优先结果自带 url，其次按项目拼 /drama-media。 */
  function imageUrlOf(projectId, file) {
    if (!file) return ''
    if (file.url) return file.url
    if (!file.relative) return ''
    if (/^\/drama-media\//.test(file.relative)) return file.relative
    return DP.mediaUrl ? DP.mediaUrl(projectId, file.relative) : ''
  }

  function progressText(task) {
    var progress = task && task.progress
    if (!progress) return ''
    var done = Number(progress.done) || 0
    var total = Number(progress.total) || 0
    var label = errorText(progress.label)
    var counter = total > 0 ? done + '/' + total : String(done)
    return label ? DP.t('node.storyboardGridProgress', { counter: counter, label: label }) : counter
  }

  function logTail(task) {
    var log = task && task.log
    if (!log || !log.length) return ''
    var line = log[log.length - 1]
    return line === undefined || line === null ? '' : errorText(String(line))
  }

  /** 停掉本节点所有轮询：换项目、重新生成、应用模板时统一走这里。 */
  function stopTimer() {
    token += 1
    pollers.forEach(function (poller) { poller.stop() })
    pollers = []
  }

  function currentProjectId() {
    return DP.state.currentId || S.projectId
  }

  /** 切项目：清掉上一项目的任务与结果；configs 本身按项目分开保存。 */
  function resetFor(project) {
    stopTimer()
    S.projectId = project.id
    S.restoredFor = ''
    S.previewIndex = -1
    S.running = false
    S.cancelRequested = false
    S.cells = []
    S.error = ''
    S.note = ''
    S.template = configValue('template') || '4'
    cellsNow()
  }

  function ensureProject(project) {
    if (!project) return false
    if (S.projectId !== project.id) resetFor(project)
    return true
  }

  /** 刷新后恢复：按 configs.taskIds 逐个读任务，运行中的继续轮询。 */
  function restore(project) {
    if (!project || S.restoredFor === project.id) return
    S.restoredFor = project.id
    cellsNow()
    var ids = taskIds()
    var hasTask = ids.some(function (id) { return Boolean(id) })
    if (!hasTask) return
    var index = 0
    function step() {
      if (S.projectId !== project.id || currentProjectId() !== project.id) return
      while (index < ids.length && !ids[index]) index += 1
      if (index >= ids.length) {
        S.note = DP.t('node.storyboardGridRestore')
        resumePolling(project.id)
        render()
        return
      }
      var i = index
      index += 1
      DP.api('/tools/task?id=' + encodeURIComponent(ids[i])).then(function (payload) {
        if (S.projectId !== project.id) return
        var cell = S.cells[i] || (S.cells[i] = newCell())
        var task = payload && payload.task
        if (!task) {
          cell.taskId = ''
          cell.status = ''
          cell.error = ''
          setTaskId(i, '')
        } else {
          cell.taskId = task.id
          cell.task = task
          cell.status = task.status || ''
          cell.error = task.status === 'failed' ? errorText(task.error) : ''
        }
        render()
        step()
      }).catch(function () {
        // 单个任务读不到时保持已存 taskId，下一次渲染或刷新再试。
        step()
      })
    }
    step()
  }

  /** 恢复出来的运行中任务：每格交给统一轮询，启动时间错开，避免一次打出多组请求。 */
  function resumePolling(projectId) {
    stopTimer()
    var mine = token
    S.cells.forEach(function (cell, index) {
      if (!cell || !cell.taskId || !ACTIVE[cell.status]) return
      var taskId = cell.taskId
      pollers.push(DP.pollToolTask(taskId, {
        delay: POLL_MS + index * 150,
        interval: POLL_MS,
        shouldStop: function () { return mine !== token || currentProjectId() !== projectId },
        onTask: function (task) {
          var current = S.cells[index]
          if (!current) return
          current.task = task
          current.status = task.status || ''
          current.error = task.status === 'failed' ? errorText(task.error) : ''
          render()
        },
        onMissing: function () {
          var current = S.cells[index]
          if (!current) return
          current.taskId = ''
          current.status = ''
          setTaskId(index, '')
          render()
        }
      }))
    })
  }

  function hasActive() {
    return S.cells.some(function (cell) {
      return Boolean(cell && cell.taskId && ACTIVE[cell.status])
    })
  }

  /** 每格提交内容：描述 + 风格补充；尺寸留空时按比例推导。 */
  function promptFor(index) {
    var text = prompts()[index] || ''
    var style = configValue('style').trim()
    return style ? text + '\n' + DP.t('node.storyboardGridStylePrefix') + style : text
  }

  /** 串行批次：一格进入终态后再提交下一格，避免并发触发限流。 */
  function runBatch(indices) {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.storyboardGridNeedProject')
      render()
      return
    }
    if (S.running) return
    if (hasActive()) {
      S.error = DP.t('node.storyboardGridBusy')
      render()
      return
    }
    var total = dims().count
    var queue = []
    indices.forEach(function (index) {
      if (index >= 0 && index < total && queue.indexOf(index) < 0) queue.push(index)
    })
    if (!queue.length) {
      S.error = DP.t('node.storyboardGridNoFailed')
      render()
      return
    }
    stopTimer()
    cellsNow()
    S.error = ''
    S.note = ''
    S.cancelRequested = false
    S.running = true
    var mine = token
    render()

    function finish() {
      if (mine !== token) return
      S.running = false
      if (S.cancelRequested) S.note = DP.t('node.storyboardGridCancelled')
      render()
    }

    function next() {
      if (mine !== token) return
      if (S.cancelRequested) {
        finish()
        return
      }
      if (currentProjectId() !== project.id) {
        finish()
        return
      }
      var index = queue.shift()
      if (index === undefined) {
        finish()
        return
      }
      submitCell(index, project, mine, next)
    }

    next()
  }

  function submitCell(index, project, mine, next) {
    var cell = S.cells[index] || (S.cells[index] = newCell())
    var prompt = promptFor(index).trim()
    if (!prompt) {
      cell.status = 'failed'
      cell.error = DP.t('node.storyboardGridNeedPrompt')
      render()
      next()
      return
    }
    cell.status = 'queued'
    cell.error = ''
    cell.task = null
    cell.taskId = ''
    render()
    DP.submitTool(TOOL_KIND, {
      prompt: prompt,
      model: modelValue(),
      size: sizeValue(),
      ratio: ratioValue()
    }, project.id).then(function (payload) {
      if (mine !== token) return
      var task = payload && payload.task
      if (!task || !task.id) throw new Error(DP.t('node.storyboardGridTaskMissing'))
      cell.taskId = task.id
      cell.task = task
      cell.status = task.status || 'queued'
      setTaskId(index, task.id)
      render()
      // 提交途中用户点了取消：新任务立即取消，不再往下排队。
      if (S.cancelRequested) {
        DP.cancelTool(task.id).catch(function () {})
        next()
        return
      }
      pollCell(index, task.id, project.id, mine, next)
    }).catch(function (error) {
      if (mine !== token) return
      cell.status = 'failed'
      cell.error = errorText(error)
      render()
      next()
    })
  }

  /** 单格任务交给统一轮询：终态后继续下一格，超时 / 缺任务按失败收尾。 */
  function pollCell(index, taskId, projectId, mine, next) {
    pollers.push(DP.pollToolTask(taskId, {
      delay: POLL_MS,
      interval: POLL_MS,
      slowInterval: POLL_SLOW_MS,
      maxAttempts: MAX_POLL,
      shouldStop: function () { return mine !== token || currentProjectId() !== projectId },
      onTask: function (task) {
        var cell = S.cells[index]
        if (!cell) return
        cell.task = task
        cell.status = task.status || ''
        cell.error = task.status === 'failed' ? errorText(task.error) : ''
        render()
      },
      onDone: function () {
        next()
      },
      onMissing: function () {
        var cell = S.cells[index]
        if (cell) {
          cell.status = 'failed'
          cell.taskId = ''
          cell.error = DP.t('node.storyboardGridTaskMissing')
          setTaskId(index, '')
          render()
        }
        next()
      },
      onTimeout: function () {
        var cell = S.cells[index]
        if (cell) {
          cell.status = 'failed'
          cell.error = DP.t('node.storyboardGridPollTimeout')
          render()
        }
        next()
      },
      onError: function (error) {
        var cell = S.cells[index]
        if (!cell) return
        cell.error = errorText(error)
        render()
      }
    }))
  }

  function generate() {
    var total = dims().count
    var list = []
    var arr = prompts()
    for (var i = 0; i < total; i += 1) {
      // 只为有描述的格子提交；空格保持「等待」，补完描述再点重试即可。
      if ((arr[i] || '').trim()) list.push(i)
    }
    if (!list.length) {
      S.error = DP.t('node.storyboardGridNoPrompt')
      render()
      return
    }
    runBatch(list)
  }

  function retryFailed() {
    var list = []
    S.cells.forEach(function (cell, index) {
      if (cell && cell.status === 'failed') list.push(index)
    })
    if (!list.length) {
      S.error = ''
      S.note = DP.t('node.storyboardGridNoFailed')
      render()
      return
    }
    runBatch(list)
  }

  function retryCell(index) {
    runBatch([index])
  }

  /** 取消：批次里未提交的格直接作废，正在跑的任务调 /tools/cancel 后轮询到终态。 */
  function cancel() {
    if (S.running) S.cancelRequested = true
    var actives = []
    S.cells.forEach(function (cell) {
      if (cell && cell.taskId && ACTIVE[cell.status]) actives.push(cell)
    })
    if (!actives.length) {
      render()
      return
    }
    actives.forEach(function (cell) {
      DP.cancelTool(cell.taskId).then(function (payload) {
        var task = payload && payload.task
        if (task) {
          cell.task = task
          cell.status = task.status || 'cancelled'
        }
        render()
      }).catch(function (error) {
        S.error = errorText(error)
        render()
      })
    })
    S.note = DP.t('node.storyboardGridCancelled')
    render()
  }

  function templateTexts(size) {
    var pick = TEMPLATE_PICK[size] || TEMPLATE_PICK['9']
    return pick.map(function (index) { return DP.t(TEMPLATE_KEYS[index]) })
  }

  /** 统一模板：4（2×2）/ 6（2×3）/ 9（3×3）条分镜描述，覆盖每格描述并清掉旧结果。 */
  function applyTemplate() {
    var size = TEMPLATE_DIMS[S.template] ? S.template : '4'
    var shape = TEMPLATE_DIMS[size]
    var hasResult = taskIds().some(function (id) { return Boolean(id) })
    var run = function () {
      if (S.running) {
        S.error = DP.t('node.storyboardGridBusy')
        render()
        return
      }
      stopTimer()
      S.running = false
      S.cancelRequested = false
      S.previewIndex = -1
      S.error = ''
      store('rows', String(shape.rows))
      store('cols', String(shape.cols))
      store('template', size)
      store('prompts', templateTexts(size))
      store('taskIds', [])
      S.cells = []
      cellsNow()
      S.note = DP.t('node.storyboardGridApplied', { count: size })
      render()
    }
    if (hasResult) {
      DP.confirm(DP.t('node.storyboardGridConfirmTemplate'), { confirmLabel: DP.t('action.apply') }).then(function (yes) {
        if (yes) run()
      })
      return
    }
    run()
  }

  function changeDim(key, value) {
    var next = clampDim(value, dims()[key])
    if (S.running) {
      S.error = DP.t('node.storyboardGridBusy')
      render()
      return
    }
    store(key, String(next))
    cellsNow()
    if (S.previewIndex >= dims().count) S.previewIndex = -1
    S.error = ''
    render()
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
        else reject(new Error(DP.t('node.storyboardGridCopyFailed')))
      } catch (error) {
        document.body.removeChild(area)
        reject(error)
      }
    })
  }

  function cellStatusText(status) {
    if (status === 'done') return DP.t('node.storyboardGridStatusDone')
    if (status === 'failed') return DP.t('node.storyboardGridStatusFailed')
    if (status === 'cancelled') return DP.t('node.storyboardGridStatusCancelled')
    if (status === 'running' || status === 'queued') return DP.t('node.storyboardGridStatusRunning')
    return DP.t('node.storyboardGridStatusWaiting')
  }

  function cellStatusTone(status) {
    if (status === 'done') return 'done'
    if (status === 'failed') return 'failed'
    if (status === 'cancelled') return 'blocked'
    if (status === 'running' || status === 'queued') return 'running'
    return ''
  }

  function manifestOf(project) {
    var shape = dims()
    var arr = prompts()
    var cells = []
    for (var i = 0; i < shape.count; i += 1) {
      var cell = S.cells[i] || {}
      var file = firstImage(cell.task)
      cells.push({
        index: i + 1,
        row: Math.floor(i / shape.cols) + 1,
        col: (i % shape.cols) + 1,
        prompt: arr[i] || '',
        status: cell.status || 'waiting',
        taskId: cell.taskId || '',
        image: file ? {
          relative: file.relative || '',
          url: imageUrlOf(project.id, file),
          name: file.name || ''
        } : null
      })
    }
    return {
      projectId: project.id,
      grid: { rows: shape.rows, cols: shape.cols },
      params: {
        model: modelValue(),
        ratio: ratioValue(),
        size: sizeValue(),
        style: configValue('style')
      },
      exportedAt: new Date().toISOString(),
      note: DP.t('node.storyboardGridNoMerge'),
      cells: cells
    }
  }

  function plainTextOf(project) {
    var shape = dims()
    var arr = prompts()
    var sep = DP.t('node.storyboardGridLabelSep')
    var list = [DP.t('node.storyboardGridExportTitle') + ' · ' + shape.rows + '×' + shape.cols]
    list.push(DP.t('node.storyboardGridExportProject') + sep + project.id)
    list.push(DP.t('node.storyboardGridModel') + sep + (modelValue() || DP.t('node.storyboardGridFollowSettings')) +
      ' · ' + ratioValue() + ' · ' + sizeValue())
    if (configValue('style').trim()) list.push(DP.t('node.storyboardGridStyle') + sep + configValue('style').trim())
    list.push(DP.t('node.storyboardGridNoMerge'))
    for (var i = 0; i < shape.count; i += 1) {
      var cell = S.cells[i] || {}
      var file = firstImage(cell.task)
      list.push('')
      list.push('#' + (i + 1) + ' · ' + cellStatusText(cell.status))
      list.push(DP.t('node.storyboardGridDescribe') + sep + (arr[i] || '—'))
      if (file) list.push(DP.t('node.storyboardGridImage') + sep + (file.relative || file.url || ''))
      if (cell.error) list.push(DP.t('node.storyboardGridStatusFailed') + sep + cell.error)
    }
    return list.join('\n')
  }

  function download(name, text, mime) {
    try {
      var blob = new Blob([text], { type: mime })
      var url = URL.createObjectURL(blob)
      var link = document.createElement('a')
      link.href = url
      link.download = name
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      return true
    } catch (error) {
      return false
    }
  }

  function fileStamp() {
    var date = new Date()
    var pad = function (number) { return (number < 10 ? '0' : '') + number }
    return '' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
      pad(date.getHours()) + pad(date.getMinutes())
  }

  function exportJson() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.storyboardGridNeedProject')
      render()
      return
    }
    var ok = download('storyboard-grid-' + fileStamp() + '.json', JSON.stringify(manifestOf(project), null, 2), 'application/json')
    S.note = ok ? DP.t('node.storyboardGridExported') : DP.t('node.storyboardGridExportEmpty')
    render()
  }

  function exportText() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.storyboardGridNeedProject')
      render()
      return
    }
    var ok = download('storyboard-grid-' + fileStamp() + '.txt', plainTextOf(project), 'text/plain;charset=utf-8')
    S.note = ok ? DP.t('node.storyboardGridExported') : DP.t('node.storyboardGridExportEmpty')
    render()
  }

  function copyStoryboard() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.storyboardGridNeedProject')
      render()
      return
    }
    copyText(plainTextOf(project)).then(function () {
      S.note = DP.t('node.storyboardGridCopied')
      S.error = ''
      render()
    }).catch(function (error) {
      S.error = DP.t('node.storyboardGridCopyFailed') + '：' + errorText(error)
      render()
    })
  }

  /** 设为参考图：写本节点 configs.references（最多 8 张），先换公网地址再退回预览地址。 */
  function addReference(index) {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.storyboardGridNeedProject')
      render()
      return
    }
    var cell = S.cells[index]
    var file = cell ? firstImage(cell.task) : null
    if (!file) {
      S.error = DP.t('node.storyboardGridPreviewMissing')
      render()
      return
    }
    var preview = imageUrlOf(project.id, file)
    function append(url) {
      if (!url) return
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
        S.note = DP.t('node.storyboardGridRefExists')
        render()
        return
      }
      if (list.length >= MAX_REFERENCES) {
        S.error = DP.t('node.storyboardGridRefFull')
        render()
        return
      }
      var name = file.name || (file.relative || url).split('/').pop()
      list.push({ url: url, name: name, relative: file.relative || '' })
      store('references', list.slice(0, MAX_REFERENCES))
      S.note = DP.t('node.storyboardGridReferenced')
      S.error = ''
      render()
    }
    if (!file.relative) {
      append(preview)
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
      append(preview)
    })
  }

  function selectOption(value, label, current) {
    return '<option value="' + DP.esc(value) + '"' + (value === current ? ' selected' : '') + '>' +
      DP.esc(label) + '</option>'
  }

  function dimSelect(key, current, labelKey) {
    var html = '<select data-grid-dim="' + key + '" title="' + DP.esc(DP.t(labelKey)) + '" class="cv-control" style="flex:0 0 58px"' +
      (S.running ? ' disabled' : '') + '>'
    ;['1', '2', '3'].forEach(function (value) {
      html += selectOption(value, DP.t(labelKey) + ' ' + value, String(current))
    })
    return html + '</select>'
  }

  function modelSelect() {
    var current = modelValue()
    var html = ''
    if (typeof DP.modelOptionsHtml === 'function') {
      // 画布已装 modelOptionsHtml 时直接复用（目录 + 跟随设置 + 历史值）。
      html = DP.modelOptionsHtml('image', current)
    } else {
      html = '<option value="">' + DP.esc(DP.t('canvas.modelFollowSettings')) + '</option>'
    }
    return '<select data-grid-field="model" title="' + DP.esc(DP.t('node.storyboardGridModel')) +
      '" class="cv-control" style="flex:1 1 0">' + html + '</select>'
  }

  function ratioSelect() {
    var current = ratioValue()
    var html = '<select data-grid-field="ratio" title="' + DP.esc(DP.t('node.storyboardGridRatio')) + '" class="cv-control" style="flex:0 0 74px">'
    RATIOS.forEach(function (ratio) {
      html += selectOption(ratio, ratio, current)
    })
    return html + '</select>'
  }

  function templateSelect() {
    var html = '<select data-grid-template title="' + DP.esc(DP.t('node.storyboardGridTemplate')) + '" class="cv-control" style="flex:1 1 0">'
    ;['4', '6', '9'].forEach(function (size) {
      html += selectOption(size, DP.t('node.storyboardGridTemplatePick', { count: size }), S.template)
    })
    return html + '</select>'
  }

  function cellHtml(project, index, arr) {
    var cell = S.cells[index] || {}
    var file = firstImage(cell.task)
    var url = imageUrlOf(project.id, file)
    var tone = cellStatusTone(cell.status)
    var toneClass = tone ? ' ' + tone : ''
    var label = DP.t('node.storyboardGridCellLabel', { index: index + 1 })
    var disabled = S.running ? ' disabled' : ''
    return '<div class="cv-grid-cell">' +
      '<div class="cv-row is-tight" style="justify-content:space-between">' +
      '<span class="muted is-xs cv-truncate" title="' +
      DP.esc(label) + '">' + DP.esc(label) + '</span>' +
      '<span class="chip' + toneClass + '" style="font-size:9px;padding:1px 6px">' +
      DP.esc(cellStatusText(cell.status)) + '</span></div>' +
      '<button type="button" class="btn small cv-grid-thumb" data-act="node:' + NODE + ':preview" data-index="' + index + '"' +
      ' title="' + DP.esc(url ? DP.t('node.storyboardGridPreview') : DP.t('node.storyboardGridPreviewMissing')) + '">' +
      (url
        ? '<img src="' + DP.esc(url) + '" alt="" loading="lazy" class="cv-img-cover" />'
        : '<span class="muted is-xs">' + DP.esc(DP.t('node.storyboardGridCellEmpty')) + '</span>') +
      '</button>' +
      '<textarea data-grid-cell="' + index + '" rows="2" maxlength="' + LIMIT + '" placeholder="' +
      DP.esc(DP.t('node.storyboardGridCellPlaceholder', { index: index + 1 })) +
      '" style="min-height:36px;height:36px;padding:4px 6px;font-size:11px;line-height:1.4">' +
      DP.esc(arr[index] || '') + '</textarea>' +
      '<div class="cv-row is-tight">' +
      '<button type="button" class="btn small cv-grid-btn" data-act="node:' + NODE + ':ref" data-index="' + index + '"' +
      (url ? '' : ' disabled') + ' title="' + DP.esc(DP.t('node.storyboardGridRef')) +
      '">' + DP.esc(DP.t('node.storyboardGridRef')) + '</button>' +
      '<button type="button" class="btn small cv-grid-btn" data-act="node:' + NODE + ':retry-cell" data-index="' + index + '"' +
      disabled + ' title="' + DP.esc(DP.t('node.storyboardGridRetryOne')) +
      '">' + DP.esc(DP.t('node.storyboardGridRetryOne')) + '</button>' +
      '</div>' +
      (cell.error
        ? '<div class="cv-hint cv-hint-error" title="' + DP.esc(cell.error) + '">' +
          DP.esc(cell.error) + '</div>'
        : '') +
      '</div>'
  }

  /** 节点内预览层：画布世界带 transform，fixed 会落到变换容器里，这里用节点自身定位。 */
  function previewOverlay(project) {
    if (S.previewIndex < 0) return ''
    var cell = S.cells[S.previewIndex]
    var file = cell ? firstImage(cell.task) : null
    var url = imageUrlOf(project.id, file)
    if (!url) return ''
    return '<div data-act="node:' + NODE + ':close-preview" class="cv-grid-overlay">' +
      '<img src="' + DP.esc(url) + '" alt="" class="cv-preview-full" />' +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':close-preview" style="position:absolute;' +
      'top:6px;right:6px">' + DP.esc(DP.t('node.storyboardGridClosePreview')) + '</button>' +
      '</div>'
  }

  /** 当前正在跑的格子的进度文案（没有就退回通用「生成中」）。 */
  function runningNote() {
    for (var i = 0; i < S.cells.length; i += 1) {
      var cell = S.cells[i]
      if (cell && ACTIVE[cell.status]) {
        return progressText(cell.task) || logTail(cell.task) || DP.t('node.storyboardGridGenerating')
      }
    }
    return S.running ? DP.t('node.storyboardGridGenerating') : ''
  }

  function body(project) {
    if (!project) return '<div class="cv-hint">' + DP.esc(DP.t('node.storyboardGridNeedProject')) + '</div>'
    ensureProject(project)
    restore(project)
    var shape = dims()
    var arr = prompts()
    var total = shape.count
    var cellsHtml = []
    for (var i = 0; i < total; i += 1) cellsHtml.push(cellHtml(project, i, arr))
    var done = 0
    var failed = 0
    var active = 0
    S.cells.forEach(function (cell) {
      if (!cell) return
      if (cell.status === 'done') done += 1
      else if (cell.status === 'failed') failed += 1
      else if (ACTIVE[cell.status]) active += 1
    })
    var headChips = '<div class="chips">' +
      '<span class="chip">' + DP.esc(shape.rows + '×' + shape.cols) + '</span>' +
      '<span class="chip' + (done === total ? ' done' : '') + '">' +
      DP.esc(DP.t('node.storyboardGridDoneCount', { done: done, total: total })) + '</span>' +
      (failed ? '<span class="chip failed">' + DP.esc(DP.t('node.storyboardGridFailedCount', { count: failed })) + '</span>' : '') +
      (S.running || active
        ? '<span class="chip running">' + DP.esc(DP.t('node.storyboardGridGenerating')) + '</span>'
        : '') +
      '</div>'
    var dimLine = '<div class="cv-row">' +
      dimSelect('rows', shape.rows, 'node.storyboardGridRows') +
      dimSelect('cols', shape.cols, 'node.storyboardGridCols') +
      templateSelect() +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':apply-template"' +
      (S.running ? ' disabled' : '') + '>' + DP.esc(DP.t('node.storyboardGridApplyTemplate')) + '</button>' +
      '</div>'
    var paramLine = '<div class="cv-row">' +
      modelSelect() + ratioSelect() +
      '<input data-grid-field="size" type="text" value="' + DP.esc(configValue('size')) + '" placeholder="' +
      DP.esc(sizeValue()) + '" title="' + DP.esc(DP.t('node.storyboardGridSizeHint')) +
      '" class="cv-control" style="flex:0 0 104px" />' +
      '</div>'
    var styleLine = '<input data-grid-field="style" type="text" value="' + DP.esc(configValue('style')) +
      '" placeholder="' + DP.esc(DP.t('node.storyboardGridStyleHint')) + '" title="' +
      DP.esc(DP.t('node.storyboardGridStyleHint')) + '" class="cv-control is-fill" />'
    var grid = '<div class="cv-scroll"><div style="display:grid;' +
      'grid-template-columns:repeat(' + shape.cols + ',minmax(0,1fr));gap:6px">' +
      cellsHtml.join('') + '</div></div>'
    var hasFailed = failed > 0
    var busy = S.running || active > 0
    var actions = '<div class="actions">' +
      '<button type="button" class="btn small primary" data-act="node:' + NODE + ':generate"' +
      (busy ? ' disabled' : '') + '>' +
      DP.esc(DP.t(busy ? 'node.storyboardGridGenerating' : 'node.storyboardGridGenerate')) + '</button>' +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':retry-failed"' +
      (hasFailed && !busy ? '' : ' disabled') + '>' + DP.esc(DP.t('node.storyboardGridRetryFailed')) + '</button>' +
      '<button type="button" class="btn small danger" data-act="node:' + NODE + ':cancel"' +
      (busy ? '' : ' disabled') + '>' + DP.esc(DP.t('node.storyboardGridCancel')) + '</button>' +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':copy">' +
      DP.esc(DP.t('node.storyboardGridCopy')) + '</button>' +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':export-json">' +
      DP.esc(DP.t('node.storyboardGridExportJson')) + '</button>' +
      '<button type="button" class="btn small" data-act="node:' + NODE + ':export-text">' +
      DP.esc(DP.t('node.storyboardGridExportText')) + '</button>' +
      '</div>'
    var note = S.error || S.note || (busy ? runningNote() : '') ||
      (!done && !failed && !busy && !arr.some(function (text) { return text.trim() })
        ? DP.t('node.storyboardGridEmpty')
        : '')
    var noteTone = S.error ? ' cv-hint-error' : ''
    var hint = '<div class="muted is-sm" style="line-height:1.45" title="' +
      DP.esc(DP.t('node.storyboardGridNoMerge')) + '">' + DP.esc(DP.t('node.storyboardGridNoMerge')) + '</div>'
    return headChips + dimLine + paramLine + styleLine + grid + actions +
      (note ? '<div class="cv-hint' + noteTone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '') +
      hint + previewOverlay(project)
  }

  /** 角标：已完成 / 总格数；有失败优先提示失败，运行中显示进度。 */
  function status(project) {
    if (!project || S.projectId !== project.id) return { text: '', tone: '' }
    var total = dims().count
    var done = 0
    var failed = 0
    var active = 0
    S.cells.forEach(function (cell) {
      if (!cell) return
      if (cell.status === 'done') done += 1
      else if (cell.status === 'failed') failed += 1
      else if (ACTIVE[cell.status]) active += 1
    })
    if (!done && !failed && !active && !S.running) return { text: '', tone: '' }
    var text = done + '/' + total
    if (S.running || active) return { status: 'running', text: text, tone: 'is-running', title: DP.t('node.storyboardGridGenerating') }
    if (failed) return { status: 'failed', text: text, tone: 'is-failed', title: DP.t('node.storyboardGridFailedCount', { count: failed }) }
    return { status: 'done', text: text, tone: 'is-done', title: '' }
  }

  if (DP.app) {
    // 每格描述直接写 configs；输入期间不重绘，避免丢焦点。
    DP.app.addEventListener('input', function (event) {
      var field = event.target && event.target.closest ? event.target.closest('[data-grid-cell]') : null
      if (field) {
        var index = Number(field.getAttribute('data-grid-cell'))
        var value = String(field.value || '')
        if (value.length > LIMIT) {
          value = value.slice(0, LIMIT)
          field.value = value
        }
        if (isFinite(index) && index >= 0) {
          setPrompt(index, value)
          S.error = ''
        }
        return
      }
      var input = event.target && event.target.closest ? event.target.closest('[data-grid-field]') : null
      if (input) store(input.getAttribute('data-grid-field'), String(input.value || ''))
    })
    DP.app.addEventListener('change', function (event) {
      var target = event.target
      if (!target || !target.closest) return
      var dim = target.closest('[data-grid-dim]')
      if (dim) {
        changeDim(dim.getAttribute('data-grid-dim'), dim.value)
        return
      }
      var template = target.closest('[data-grid-template]')
      if (template) {
        S.template = String(template.value || '4')
        store('template', S.template)
        render()
        return
      }
      var field = target.closest('[data-grid-field]')
      if (field) {
        store(field.getAttribute('data-grid-field'), String(field.value || ''))
        render()
      }
    })
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.storyboardGrid',
      icon: NODE,
      x: 60,
      y: 1900,
      w: 720,
      h: 560,
      surface: 'panel',
      order: 97
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    body: body,
    status: status,
    fields: [
      {
        key: 'rows', type: 'choice', label: 'node.storyboardGridRows',
        options: [{ value: '1', text: '1' }, { value: '2', text: '2' }, { value: '3', text: '3' }]
      },
      {
        key: 'cols', type: 'choice', label: 'node.storyboardGridCols',
        options: [{ value: '1', text: '1' }, { value: '2', text: '2' }, { value: '3', text: '3' }]
      },
      { key: 'model', type: 'model', modelKind: 'image', label: 'node.storyboardGridModel' },
      {
        key: 'ratio', type: 'choice', label: 'node.storyboardGridRatio',
        options: RATIOS.map(function (ratio) { return { value: ratio, text: ratio } })
      },
      { key: 'size', type: 'text', label: 'node.storyboardGridSize', placeholder: 'node.storyboardGridSizeHint' },
      { key: 'style', type: 'textarea', label: 'node.storyboardGridStyle', placeholder: 'node.storyboardGridStyleHint' }
    ],
    actions: {
      generate: generate,
      'retry-failed': retryFailed,
      'retry-cell': function (button) { retryCell(Number(button && button.getAttribute('data-index'))) },
      cancel: cancel,
      'apply-template': applyTemplate,
      preview: function (button) {
        var index = Number(button && button.getAttribute('data-index'))
        if (!isFinite(index) || index < 0) return
        var cell = S.cells[index]
        if (!firstImage(cell && cell.task)) {
          S.note = DP.t('node.storyboardGridPreviewMissing')
          S.previewIndex = -1
          render()
          return
        }
        S.previewIndex = index
        S.note = ''
        render()
      },
      'close-preview': function () {
        S.previewIndex = -1
        render()
      },
      ref: function (button) { addReference(Number(button && button.getAttribute('data-index'))) },
      copy: copyStoryboard,
      'export-json': exportJson,
      'export-text': exportText
    },
    locales: {
      zh: {
        'node.storyboardGrid': '宫格分镜生成',
        'node.storyboardGridRows': '行数',
        'node.storyboardGridCols': '列数',
        'node.storyboardGridModel': '图片模型',
        'node.storyboardGridFollowSettings': '跟随设置',
        'node.storyboardGridRatio': '比例',
        'node.storyboardGridSize': '尺寸',
        'node.storyboardGridSizeHint': '留空按比例自动选择，例如 1024x1024',
        'node.storyboardGridStyle': '风格补充',
        'node.storyboardGridStyleHint': '统一追加到每格提示词，例如「电影感、冷色调、胶片颗粒」',
        'node.storyboardGridStylePrefix': '画面风格：',
        'node.storyboardGridTemplate': '统一下拉模板',
        'node.storyboardGridTemplatePick': '{count} 格',
        'node.storyboardGridApplyTemplate': '套用模板',
        'node.storyboardGridApplied': '已套用 {count} 格模板',
        'node.storyboardGridConfirmTemplate': '套用模板会覆盖每格描述并清空已生成结果，继续？',
        'node.storyboardGridNeedProject': '先选择一个项目，再生成宫格分镜',
        'node.storyboardGridEmpty': '还没有分镜文案，先写描述或套用模板',
        'node.storyboardGridCellEmpty': '未生成',
        'node.storyboardGridCellLabel': '第 {index} 格',
        'node.storyboardGridCellPlaceholder': '第 {index} 格画面描述',
        'node.storyboardGridGenerate': '逐格生成',
        'node.storyboardGridGenerating': '生成中…',
        'node.storyboardGridRetryFailed': '仅重试失败格',
        'node.storyboardGridRetryOne': '重试',
        'node.storyboardGridCancel': '取消未完成',
        'node.storyboardGridCancelled': '已取消未完成的格子',
        'node.storyboardGridCopy': '复制分镜文案',
        'node.storyboardGridCopied': '分镜文案已复制到剪贴板',
        'node.storyboardGridCopyFailed': '复制失败',
        'node.storyboardGridExportJson': '导出 JSON',
        'node.storyboardGridExportText': '导出文本',
        'node.storyboardGridExported': '清单已下载',
        'node.storyboardGridExportEmpty': '导出失败：浏览器不允许下载',
        'node.storyboardGridExportTitle': '宫格分镜清单',
        'node.storyboardGridExportProject': '项目',
        'node.storyboardGridLabelSep': '：',
        'node.storyboardGridDescribe': '描述',
        'node.storyboardGridImage': '画面',
        'node.storyboardGridPreview': '预览',
        'node.storyboardGridPreviewMissing': '这一格还没有画面',
        'node.storyboardGridClosePreview': '关闭预览',
        'node.storyboardGridRef': '设为参考图',
        'node.storyboardGridReferenced': '已加入本节点参考图',
        'node.storyboardGridRefExists': '这张图已在参考图里',
        'node.storyboardGridRefFull': '参考图最多 8 张',
        'node.storyboardGridNeedPrompt': '这一格还没有描述',
        'node.storyboardGridNoPrompt': '至少填写一格描述再生成',
        'node.storyboardGridNoFailed': '没有失败的格子',
        'node.storyboardGridTaskMissing': '任务不存在或已被清理',
        'node.storyboardGridPollTimeout': '轮询超时，请重试',
        'node.storyboardGridProgress': '{counter} · {label}',
        'node.storyboardGridBusy': '有格子正在生成，先等待或取消',
        'node.storyboardGridRestore': '已恢复上一组分镜任务',
        'node.storyboardGridDoneCount': '完成 {done}/{total}',
        'node.storyboardGridFailedCount': '{count} 格失败',
        'node.storyboardGridStatusWaiting': '等待',
        'node.storyboardGridStatusRunning': '生成',
        'node.storyboardGridStatusDone': '完成',
        'node.storyboardGridStatusFailed': '失败',
        'node.storyboardGridStatusCancelled': '已取消',
        'node.storyboardGridNoMerge': '每格是独立的图片任务产物；本节点不合成整张宫格图（后端没有拼接接口），请按格使用或导出清单拼版。',
        'node.storyboardGridT1': '建立镜头：广角全景，交代环境与时间',
        'node.storyboardGridT2': '主要人物出场：中景，交代位置关系',
        'node.storyboardGridT3': '人物面部特写：交代情绪',
        'node.storyboardGridT4': '关键道具 / 细节特写',
        'node.storyboardGridT5': '对话过肩镜头：双人中景',
        'node.storyboardGridT6': '动作特写：表现人物意图',
        'node.storyboardGridT7': '转折镜头：意外元素进入画面',
        'node.storyboardGridT8': '情绪高潮：近景，侧光强调轮廓',
        'node.storyboardGridT9': '收尾镜头：留白环境空镜'
      },
      en: {
        'node.storyboardGrid': 'Storyboard grid',
        'node.storyboardGridRows': 'Rows',
        'node.storyboardGridCols': 'Columns',
        'node.storyboardGridModel': 'Image model',
        'node.storyboardGridFollowSettings': 'Follow settings',
        'node.storyboardGridRatio': 'Aspect ratio',
        'node.storyboardGridSize': 'Size',
        'node.storyboardGridSizeHint': 'Leave empty to derive from the ratio, e.g. 1024x1024',
        'node.storyboardGridStyle': 'Style note',
        'node.storyboardGridStyleHint': 'Appended to every cell prompt, e.g. "cinematic, cool tones, film grain"',
        'node.storyboardGridStylePrefix': 'Visual style: ',
        'node.storyboardGridTemplate': 'Shared template',
        'node.storyboardGridTemplatePick': '{count} cells',
        'node.storyboardGridApplyTemplate': 'Apply template',
        'node.storyboardGridApplied': 'Applied the {count}-cell template',
        'node.storyboardGridConfirmTemplate': 'Applying a template overwrites every cell description and clears generated results. Continue?',
        'node.storyboardGridNeedProject': 'Select a project to build a storyboard grid',
        'node.storyboardGridEmpty': 'No storyboard copy yet — write descriptions or apply a template',
        'node.storyboardGridCellEmpty': 'Not generated',
        'node.storyboardGridCellLabel': 'Cell {index}',
        'node.storyboardGridCellPlaceholder': 'Frame description for cell {index}',
        'node.storyboardGridGenerate': 'Generate cell by cell',
        'node.storyboardGridGenerating': 'Generating…',
        'node.storyboardGridRetryFailed': 'Retry failed cells',
        'node.storyboardGridRetryOne': 'Retry',
        'node.storyboardGridCancel': 'Cancel pending',
        'node.storyboardGridCancelled': 'Cancelled pending cells',
        'node.storyboardGridCopy': 'Copy storyboard copy',
        'node.storyboardGridCopied': 'Storyboard copy copied to the clipboard',
        'node.storyboardGridCopyFailed': 'Copy failed',
        'node.storyboardGridExportJson': 'Export JSON',
        'node.storyboardGridExportText': 'Export text',
        'node.storyboardGridExported': 'Manifest downloaded',
        'node.storyboardGridExportEmpty': 'Export failed: the browser blocked the download',
        'node.storyboardGridExportTitle': 'Storyboard grid manifest',
        'node.storyboardGridExportProject': 'Project',
        'node.storyboardGridLabelSep': ': ',
        'node.storyboardGridDescribe': 'Description',
        'node.storyboardGridImage': 'Image',
        'node.storyboardGridPreview': 'Preview',
        'node.storyboardGridPreviewMissing': 'This cell has no image yet',
        'node.storyboardGridClosePreview': 'Close preview',
        'node.storyboardGridRef': 'Use as reference',
        'node.storyboardGridReferenced': 'Added to this node\'s references',
        'node.storyboardGridRefExists': 'This image is already a reference',
        'node.storyboardGridRefFull': 'At most 8 references',
        'node.storyboardGridNeedPrompt': 'This cell has no description',
        'node.storyboardGridNoPrompt': 'Fill at least one cell description first',
        'node.storyboardGridNoFailed': 'No failed cells',
        'node.storyboardGridTaskMissing': 'Task missing or already cleaned up',
        'node.storyboardGridPollTimeout': 'Polling timed out; please retry',
        'node.storyboardGridProgress': '{counter} · {label}',
        'node.storyboardGridBusy': 'Cells are still generating — wait or cancel first',
        'node.storyboardGridRestore': 'Restored the previous storyboard batch',
        'node.storyboardGridDoneCount': '{done}/{total} done',
        'node.storyboardGridFailedCount': '{count} failed',
        'node.storyboardGridStatusWaiting': 'Waiting',
        'node.storyboardGridStatusRunning': 'Generating',
        'node.storyboardGridStatusDone': 'Done',
        'node.storyboardGridStatusFailed': 'Failed',
        'node.storyboardGridStatusCancelled': 'Cancelled',
        'node.storyboardGridNoMerge': 'Each cell is its own image task; this node does not composite one grid image (the backend has no stitching endpoint). Use cells individually or export the manifest for layout.',
        'node.storyboardGridT1': 'Establishing shot: wide angle, establish place and time',
        'node.storyboardGridT2': 'Lead enters: medium shot showing spatial relations',
        'node.storyboardGridT3': 'Face close-up: convey emotion',
        'node.storyboardGridT4': 'Key prop / detail close-up',
        'node.storyboardGridT5': 'Over-the-shoulder dialogue: two-shot medium',
        'node.storyboardGridT6': 'Action close-up: show the character\'s intent',
        'node.storyboardGridT7': 'Turning point: an unexpected element enters frame',
        'node.storyboardGridT8': 'Emotional peak: close shot with side light',
        'node.storyboardGridT9': 'Closing shot: empty frame with breathing room'
      }
    }
  })
})()
