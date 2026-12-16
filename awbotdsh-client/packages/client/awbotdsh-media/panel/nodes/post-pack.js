/**
 * 「后期包装」节点：在一条视频上做去水印 / 修复超清 / 智能消除 / 去字幕。
 *
 * 只依赖 `DP.registerNode` 与通用工具接口（kind 取自 src/toolbox/spec.ts）：
 * video-watermark（box）、video-restore（resolution/mode）、
 * video-smart-erase（scope/intervalSec/model/prompt）、video-subtitle-erase（box）。
 * 源视频可从项目资产 / 历史结果选择，也可上传本机文件；轮询在本文件内自包含。
 * 结果视频可「替换本镜视频」：`POST /api/drama/beats/patch` 写回所选 Beat 的 videoFile，
 * 只改这一条 Beat，不影响其它 Beat 与其它集；未选项目 / 产物不属于本项目时按钮禁用并说明。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'post-pack'
  var VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpe?g)$/i
  var POLL_MS = 1200

  var KINDS = [
    { kind: 'video-watermark', labelKey: 'node.ppKindWatermark' },
    { kind: 'video-restore', labelKey: 'node.ppKindRestore' },
    { kind: 'video-smart-erase', labelKey: 'node.ppKindSmartErase' },
    { kind: 'video-subtitle-erase', labelKey: 'node.ppKindSubtitleErase' }
  ]
  var KIND_IDS = KINDS.map(function (entry) { return entry.kind })

  var st = {
    projectId: '',
    sources: null,
    listLoading: false,
    listError: '',
    task: null,
    polling: false,
    poller: null,
    busy: false,
    replacing: false,
    error: '',
    note: ''
  }

  function bag() {
    var configs = (DP.state && DP.state.configs) || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function cfg(key) {
    var value = bag()[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function store(key, value) {
    if (typeof DP.storeNodeConfig === 'function') DP.storeNodeConfig(NODE, key, value)
  }

  function kindValue() {
    var current = cfg('kind')
    return KIND_IDS.indexOf(current) >= 0 ? current : KIND_IDS[0]
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function textOf(error) {
    return error && error.message ? error.message : String(error)
  }

  /* ── 源视频：项目资产 / 分集产物 / 历史工具结果 ───────────────── */

  function addSource(list, seen, relative, label) {
    var rel = String(relative || '')
    if (!rel || !VIDEO_EXT.test(rel) || seen[rel]) return
    seen[rel] = true
    list.push({ relative: rel, name: label || rel.split('/').pop() || rel })
  }

  function collectResultVideos(value, list, seen, depth) {
    if (depth > 6 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(function (row) { collectResultVideos(row, list, seen, depth + 1) })
      return
    }
    Object.keys(value).forEach(function (key) {
      var item = value[key]
      if (key === 'relative' && typeof item === 'string') addSource(list, seen, item, '')
      else if (item !== null && typeof item === 'object') collectResultVideos(item, list, seen, depth + 1)
    })
  }

  function buildSources(assets, tasks) {
    var list = []
    var seen = {}
    var media = (assets && assets.media) || {}
    ;(media.videos || []).forEach(function (row) {
      addSource(list, seen, row && row.relative, 'E' + row.episode + ' · Beat ' + row.beat)
    })
    ;(media.finals || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 成片') })
    ;(media.enhanced || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 增强') })
    ;(media.compose || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 合成') })
    var entries = (assets && assets.library && assets.library.entries) || []
    entries.forEach(function (entry) {
      if (entry && entry.relative) addSource(list, seen, entry.relative, entry.name || entry.relative.split('/').pop())
    })
    ;(tasks || []).forEach(function (task) {
      if (task && task.result) collectResultVideos(task.result, list, seen, 0)
      if (task && task.input) collectResultVideos(task.input, list, seen, 0)
    })
    return list
  }

  function loadSources(project) {
    if (!project || st.listLoading) return
    st.listLoading = true
    st.listError = ''
    st.sources = null
    var projectId = project.id
    Promise.all([
      DP.api('/assets?id=' + encodeURIComponent(projectId)).catch(function () { return null }),
      DP.api('/tools/tasks?projectId=' + encodeURIComponent(projectId)).catch(function () { return { tasks: [] } })
    ]).then(function (rows) {
      st.listLoading = false
      if (st.projectId !== projectId) return
      st.sources = buildSources(rows[0], (rows[1] && rows[1].tasks) || [])
      adoptLatest(rows[1] && rows[1].tasks)
      render()
    }).catch(function (error) {
      st.listLoading = false
      st.listError = textOf(error)
      render()
    })
  }

  /** 没有已记录的 taskId 时，回填本项目最近一次后期包装任务。 */
  function adoptLatest(tasks) {
    if (cfg('taskId')) return
    var rows = tasks || []
    var latest = null
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i] && KIND_IDS.indexOf(rows[i].kind) >= 0) { latest = rows[i]; break }
    }
    if (!latest || !latest.id) return
    if (st.task && st.task.id === latest.id) return
    st.task = latest
    store('taskId', latest.id)
    if (latest.status === 'queued' || latest.status === 'running') startPolling()
  }

  function adoptConfiguredTask(projectId) {
    var wanted = cfg('taskId')
    if (!wanted || (st.task && st.task.id === wanted)) return
    DP.api('/tools/task?id=' + encodeURIComponent(wanted)).then(function (payload) {
      if (st.projectId !== projectId) return
      var task = payload && payload.task
      if (!task) return
      st.task = task
      if (task.status === 'queued' || task.status === 'running') startPolling()
      render()
    }).catch(function () {})
  }

  /* ── 轮询与状态 ─────────────────────────────────────────────── */

  function statusOf() {
    var task = st.task
    if (!task) return { tone: 'empty', text: DP.t('canvas.stateEmpty'), title: '' }
    if (task.status === 'done') return { tone: 'ready', text: DP.t('canvas.stateReady'), title: '' }
    if (task.status === 'failed') return { tone: 'failed', text: DP.t('canvas.stateFailed'), title: task.error || '' }
    if (task.status === 'cancelled') return { tone: 'blocked', text: DP.t('canvas.stateCancelled'), title: task.error || '' }
    if (task.status === 'queued') return { tone: 'pending', text: DP.t('canvas.statePending'), title: '' }
    return { tone: 'running', text: DP.t('canvas.stateRunning'), title: '' }
  }

  function progressText() {
    var task = st.task
    if (!task) return ''
    var progress = task.progress || {}
    var parts = []
    if (progress.label) parts.push(DP.t('node.ppProgressLabel', { label: progress.label }))
    if (Number.isFinite(Number(progress.total)) && Number(progress.total) > 0) {
      parts.push(DP.t('node.ppProgressCount', { done: Number(progress.done) || 0, total: Number(progress.total) }))
    }
    return parts.join(' · ')
  }

  function pollOnce() {
    var task = st.task
    if (!task || !task.id) { st.polling = false; return }
    var projectId = st.projectId
    var taskId = task.id
    st.poller = DP.pollToolTask(taskId, {
      delay: POLL_MS,
      interval: POLL_MS,
      // 轮询期间只更新角标与进度，不整页重绘，避免打断正在输入的参数。
      onTask: function (fresh) {
        st.task = fresh
        paintProgress()
      },
      onDone: function (fresh) {
        st.task = fresh
        st.polling = false
        st.poller = null
        render()
      },
      onMissing: function () {
        st.polling = false
        st.poller = null
        render()
      },
      onError: function (error) {
        st.polling = false
        st.poller = null
        st.error = textOf(error)
        render()
      },
      retryOnError: false,
      shouldStop: function () {
        return st.projectId !== projectId || !st.task || st.task.id !== taskId
      }
    })
  }

  function startPolling() {
    if (st.polling) return
    st.polling = true
    if (st.poller) {
      st.poller.stop()
      st.poller = null
    }
    pollOnce()
  }

  /** 轮询期间只更新角标与进度，不整页重绘，避免打断正在输入的参数。 */
  function paintProgress() {
    var status = statusOf()
    var chip = document.querySelector('[data-pp-state]')
    if (chip) {
      chip.className = 'cv-state cv-state-' + status.tone
      chip.textContent = status.text
      if (status.title) chip.title = status.title
      else chip.removeAttribute('title')
    }
    var progress = document.querySelector('[data-pp-progress]')
    if (progress) {
      var line = progressText()
      progress.textContent = line
      progress.title = line
    }
  }

  /* ── 提交 / 上传 ────────────────────────────────────────────── */

  function sourceValue() {
    var rel = cfg('source').trim()
    if (!rel) return null
    var rows = st.sources || []
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].relative === rel) return rows[i]
    }
    return { relative: rel, name: rel.split('/').pop() || rel }
  }

  /* ── 写回：把结果视频替换到所选 Beat ───────────────────────── */

  /** 集 / Beat 序号：手填正整数；不合法时报可操作错误。 */
  function beatTarget() {
    var episode = Number(cfg('beat.episode'))
    var beat = Number(cfg('beat.beat'))
    if (!isFinite(episode) || episode < 1 || episode % 1 !== 0) {
      throw new Error(DP.t('node.ppBeatInvalid', { field: DP.t('node.ppBeatEpisode') }))
    }
    if (!isFinite(beat) || beat < 1 || beat % 1 !== 0) {
      throw new Error(DP.t('node.ppBeatInvalid', { field: DP.t('node.ppBeatIndex') }))
    }
    return { episode: Math.round(episode), beat: Math.round(beat) }
  }

  /** 结果里第一个项目内相对路径的视频；没有时返回 null。 */
  function replaceCandidate() {
    var items = resultItems(st.task)
    for (var i = 0; i < items.length; i += 1) {
      var row = items[i]
      var rel = row && typeof row.relative === 'string' ? row.relative : ''
      if (rel && VIDEO_EXT.test(rel) && !/^\//.test(rel) && !/^[a-zA-Z]:[\\/]/.test(rel)) return row
    }
    return null
  }

  /** 替换按钮不可用的原因；空串表示可写回。 */
  function replaceBlockedReason(project) {
    if (!project) return DP.t('node.ppNeedProject')
    var task = st.task
    if (!task) return DP.t('node.ppReplaceNeedTask')
    if (task.status !== 'done') return DP.t('node.ppReplaceNeedDone')
    if (task.projectId && task.projectId !== project.id) return DP.t('node.ppReplaceOtherProject')
    if (!replaceCandidate()) return DP.t('node.ppReplaceNoVideo')
    return ''
  }

  /** 只写回所选 Beat 的 videoFile；响应丢弃，界面上只提示目标集 / Beat。 */
  function replaceVideo() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (st.replacing || st.busy) return Promise.resolve()
    var blocked = replaceBlockedReason(project)
    if (blocked) {
      st.error = blocked
      st.note = ''
      render()
      return Promise.resolve()
    }
    var target
    try {
      target = beatTarget()
    } catch (error) {
      st.error = textOf(error)
      st.note = ''
      render()
      return Promise.resolve()
    }
    var row = replaceCandidate()
    st.replacing = true
    st.error = ''
    st.note = ''
    render()
    return DP.api('/beats/patch', {
      projectId: project.id,
      patches: [{ episode: target.episode, beat: target.beat, fields: { videoFile: row.relative } }]
    }).then(function () {
      st.replacing = false
      st.note = DP.t('node.ppReplaceDone', { episode: target.episode, beat: target.beat })
      render()
    }).catch(function (error) {
      st.replacing = false
      st.error = DP.t('node.ppReplaceFailed', { error: textOf(error) })
      render()
    })
  }

  function numberOr(value, fallback) {
    var raw = String(value === undefined || value === null ? '' : value).trim()
    if (!raw) return fallback
    var parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  function inputOf(project, source) {
    var kind = kindValue()
    var input = { videos: [{ relative: source.relative, name: source.name, url: DP.mediaUrl(project.id, source.relative) }] }
    if (kind === 'video-restore') {
      input.resolution = cfg('resolution') || '1080p'
      input.mode = cfg('mode') || 'auto'
    } else if (kind === 'video-smart-erase') {
      input.scope = cfg('scope') || 'all'
      input.intervalSec = Math.min(5, Math.max(0.5, numberOr(cfg('intervalSec'), 1)))
      var model = cfg('model').trim()
      if (model) input.model = model
      var prompt = cfg('prompt').trim()
      if (prompt) input.prompt = prompt
    } else {
      input.box = cfg('box').trim()
    }
    return input
  }

  function run() {
    var project = DP.projectOf ? DP.projectOf() : null
    st.error = ''
    st.note = ''
    if (!project) { st.error = DP.t('node.ppNeedProject'); render(); return Promise.resolve() }
    if (st.busy || st.polling) return Promise.resolve()
    var source = sourceValue()
    if (!source) { st.error = DP.t('node.ppNeedSource'); render(); return Promise.resolve() }
    var kind = kindValue()
    var needsBox = kind === 'video-watermark' || kind === 'video-subtitle-erase'
    if (needsBox && !cfg('box').trim()) { st.error = DP.t('node.ppNeedBox'); render(); return Promise.resolve() }
    st.busy = true
    render()
    return DP.submitTool(kind, inputOf(project, source), project.id).then(function (payload) {
      st.busy = false
      var task = payload && payload.task
      if (!task || !task.id) {
        st.error = DP.t('node.ppSubmitEmpty')
        render()
        return
      }
      st.task = task
      store('taskId', task.id)
      startPolling()
      render()
    }).catch(function (error) {
      st.busy = false
      st.error = textOf(error)
      render()
    })
  }

  function uploadFile(file) {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project || !file) return
    st.busy = true
    st.error = ''
    st.note = ''
    render()
    DP.upload('/tools/upload', file, {
      name: file.name || 'video.mp4',
      query: 'projectId=' + encodeURIComponent(project.id),
      contentType: 'application/octet-stream'
    }).then(function (saved) {
      st.busy = false
      if (!saved || !saved.relative) {
        st.error = DP.t('node.ppUploadEmpty')
        render()
        return
      }
      store('source', saved.relative)
      if (!st.sources) st.sources = []
      var exists = st.sources.some(function (row) { return row.relative === saved.relative })
      if (!exists) st.sources.unshift({ relative: saved.relative, name: saved.name || saved.relative.split('/').pop() })
      st.note = DP.t('node.ppUploaded', { name: saved.name || saved.relative.split('/').pop() })
      render()
    }).catch(function (error) {
      st.busy = false
      st.error = DP.t('node.ppUploadFailed', { error: textOf(error) })
      render()
    })
  }

  function reload() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) { st.error = DP.t('node.ppNeedProject'); render(); return Promise.resolve() }
    st.sources = null
    st.error = ''
    st.note = ''
    loadSources(project)
    if (st.task && st.task.id) {
      return DP.api('/tools/task?id=' + encodeURIComponent(st.task.id)).then(function (payload) {
        if (payload && payload.task) {
          st.task = payload.task
          if (payload.task.status === 'queued' || payload.task.status === 'running') startPolling()
        }
        render()
      }).catch(function (error) {
        st.error = textOf(error)
        render()
      })
    }
    render()
    return Promise.resolve()
  }

  /* ── 渲染 ───────────────────────────────────────────────────── */

  function ensureProject(project) {
    if (st.projectId === project.id) return
    st.projectId = project.id
    st.sources = null
    st.listLoading = false
    st.listError = ''
    st.task = null
    st.polling = false
    if (st.poller) { st.poller.stop(); st.poller = null }
    st.busy = false
    st.error = ''
    st.note = ''
    adoptConfiguredTask(project.id)
    loadSources(project)
  }

  function sourceSelectHtml() {
    var current = cfg('source')
    var rows = st.sources || []
    var seen = {}
    var options = ['<option value=""' + (current ? '' : ' selected') + '>' + DP.esc(DP.t('node.ppSourcePlaceholder')) + '</option>']
    rows.forEach(function (row) {
      if (!row || seen[row.relative]) return
      seen[row.relative] = true
      options.push('<option value="' + DP.esc(row.relative) + '"' + (row.relative === current ? ' selected' : '') + '>' +
        DP.esc(row.name || row.relative.split('/').pop()) + '</option>')
    })
    if (current && !seen[current]) {
      options.push('<option value="' + DP.esc(current) + '" selected>' + DP.esc(current.split('/').pop()) + '</option>')
    }
    return '<select id="pp-source" class="dp-field-input" data-node-config="' + NODE + '" data-key="source" title="' +
      DP.esc(DP.t('node.ppSource')) + '">' + options.join('') + '</select>'
  }

  function kindSelectHtml() {
    var current = kindValue()
    var options = KINDS.map(function (entry) {
      return '<option value="' + DP.esc(entry.kind) + '"' + (entry.kind === current ? ' selected' : '') + '>' +
        DP.esc(DP.t(entry.labelKey)) + '</option>'
    })
    return '<select id="pp-kind" class="dp-field-input" data-node-config="' + NODE + '" data-key="kind" data-pp-kind="1" title="' +
      DP.esc(DP.t('node.ppKind')) + '">' + options.join('') + '</select>'
  }

  function boxFieldHtml() {
    return '<input id="pp-box" class="dp-field-input" type="text" data-node-config="' + NODE + '" data-key="box" value="' +
      DP.esc(cfg('box')) + '" placeholder="' + DP.esc(DP.t('node.ppBoxPlaceholder')) + '" title="' + DP.esc(DP.t('node.ppBox')) + '" />'
  }

  function selectFieldHtml(key, options, fallback, titleKey) {
    var current = cfg(key) || fallback
    var html = options.map(function (option) {
      return '<option value="' + DP.esc(option.value) + '"' + (option.value === current ? ' selected' : '') + '>' +
        DP.esc(DP.t(option.labelKey)) + '</option>'
    }).join('')
    return '<select class="dp-field-input" data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" title="' +
      DP.esc(DP.t(titleKey)) + '">' + html + '</select>'
  }

  function kindFieldsHtml() {
    var kind = kindValue()
    if (kind === 'video-restore') {
      return '<div class="actions">' +
        selectFieldHtml('resolution', [
          { value: '720p', labelKey: 'node.ppRes720' },
          { value: '1080p', labelKey: 'node.ppRes1080' },
          { value: '2k', labelKey: 'node.ppRes2k' }
        ], '1080p', 'node.ppResolution') +
        selectFieldHtml('mode', [
          { value: 'auto', labelKey: 'node.ppModeAuto' },
          { value: 'ai', labelKey: 'node.ppModeAi' },
          { value: 'local', labelKey: 'node.ppModeLocal' }
        ], 'auto', 'node.ppMode') +
        '</div>'
    }
    if (kind === 'video-smart-erase') {
      var modelHtml = typeof DP.renderModelSelect === 'function'
        ? DP.renderModelSelect({ node: NODE, key: 'model', kind: 'image', value: cfg('model'), className: 'dp-field-input', title: DP.t('node.ppModel') })
        : '<input id="pp-model" class="dp-field-input" data-node-config="' + NODE + '" data-key="model" value="' + DP.esc(cfg('model')) + '" placeholder="' + DP.esc(DP.t('node.ppModelHint')) + '" />'
      return '<div class="actions">' +
        selectFieldHtml('scope', [
          { value: 'subtitle', labelKey: 'node.ppScopeSubtitle' },
          { value: 'overlay', labelKey: 'node.ppScopeOverlay' },
          { value: 'all', labelKey: 'node.ppScopeAll' }
        ], 'all', 'node.ppScope') +
        '<input id="pp-interval" class="dp-field-input" type="number" min="0.5" max="5" step="0.5" style="max-width:96px" data-node-config="' + NODE + '" data-key="intervalSec" value="' +
        DP.esc(cfg('intervalSec') || '1') + '" title="' + DP.esc(DP.t('node.ppInterval')) + '" />' +
        '</div>' +
        modelHtml +
        '<input id="pp-prompt" class="dp-field-input" type="text" data-node-config="' + NODE + '" data-key="prompt" value="' +
        DP.esc(cfg('prompt')) + '" placeholder="' + DP.esc(DP.t('node.ppPromptPlaceholder')) + '" title="' + DP.esc(DP.t('node.ppPrompt')) + '" />'
    }
    return boxFieldHtml()
  }

  function resultItems(task) {
    var result = task && task.result
    if (!result || typeof result !== 'object') return []
    var rows = Array.isArray(result.videos) ? result.videos : []
    return rows.filter(function (row) { return row && typeof row === 'object' })
  }

  function resultHtml(project) {
    var task = st.task
    if (!task) {
      return '<div class="cv-empty" data-pp-empty>' +
        '<div class="cv-hint">' + DP.esc(DP.t('node.ppEmpty')) + '</div>' +
        '<div class="actions"><label class="btn small primary">' + DP.t('node.ppUpload') +
        '<input type="file" accept="video/*" data-pp-upload class="cv-file-hidden" /></label></div></div>'
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      var failure = task.status === 'cancelled'
        ? DP.t('canvas.stateCancelled')
        : DP.runtimeText(task.error || DP.t('node.ppTaskFailed'))
      return DP.errorBlockHtml(failure, { title: DP.t('node.errorSummary'), requestId: task.requestId })
    }
    if (task.status !== 'done') return DP.stillRunningHtml({})
    var items = resultItems(task)
    var ready = items.filter(function (row) { return typeof row.relative === 'string' && row.relative })
    if (items.length === 0) {
      var raw = task.result === undefined ? '' : JSON.stringify(task.result, null, 2)
      if (!raw) return '<div class="cv-hint">' + DP.esc(DP.t('node.ppNoOutput')) + '</div>'
      return '<div class="cv-preview is-text">' +
        '<pre class="cv-pre">' + DP.esc(raw) + '</pre></div>'
    }
    var first = ready[0]
    var preview = first
      ? '<div class="cv-preview is-text" style="padding:0;min-height:120px">' +
        '<video src="' + DP.esc(DP.mediaUrl(project.id, first.relative)) + '" controls preload="metadata"></video></div>'
      : '<div class="cv-hint">' + DP.esc(DP.t('node.ppNoOutput')) + '</div>'
    var links = ready.map(function (row, index) {
      var url = DP.mediaUrl(project.id, row.relative)
      var extra = []
      if (row.from && row.to) extra.push(row.from + ' → ' + row.to)
      if (row.frames) extra.push(DP.t('node.ppFrames', { count: row.frames }))
      return '<div class="actions" style="justify-content:space-between">' +
        '<span class="muted" title="' + DP.esc(row.relative) + '">' + DP.esc(DP.t('node.ppItem', { index: index + 1 })) +
        (extra.length ? ' · ' + DP.esc(extra.join(' · ')) : '') + '</span>' +
        '<a class="btn small" href="' + DP.esc(url) + '" target="_blank" rel="noopener" download>' + DP.esc(DP.t('node.ppDownload')) + '</a>' +
        '</div>'
    }).join('')
    var skipped = items.filter(function (row) { return row.skipped === true })
    var notes = skipped.map(function (row) {
      return '<div class="cv-hint" title="' + DP.esc(row.note || '') + '">' + DP.esc(row.note || DP.t('node.ppSkipped')) + '</div>'
    }).join('')
    return preview + links + notes
  }

  function body(project) {
    if (!project) return '<div class="cv-preview">' + DP.esc(DP.t('node.ppNeedProject')) + '</div>'
    ensureProject(project)
    if (st.sources === null && !st.listLoading) loadSources(project)
    if (typeof DP.loadMediaModels === 'function') DP.loadMediaModels(false)
    var status = statusOf()
    var source = sourceValue()
    var kind = kindValue()
    var needsBox = kind === 'video-watermark' || kind === 'video-subtitle-erase'
    var blocked = !source ? DP.t('node.ppNeedSource') : needsBox && !cfg('box').trim() ? DP.t('node.ppNeedBox') : ''
    var replaceBlocked = replaceBlockedReason(project)
    var note = st.error || st.note || st.listError
    var tone = st.error || st.listError ? ' cv-hint-error' : ''
    return '<div class="cv-state cv-state-' + status.tone + '" data-pp-state' + (status.title ? ' title="' + DP.esc(status.title) + '"' : '') + '>' + DP.esc(status.text) + '</div>' +
      '<div class="muted" data-pp-progress title="' + DP.esc(progressText()) + '">' + DP.esc(progressText()) + '</div>' +
      '<div class="actions">' +
      '<label class="btn small" title="' + DP.esc(DP.t('node.ppUploadHint')) + '">' + DP.t('node.ppUpload') +
      '<input type="file" accept="video/*" data-pp-upload class="cv-file-hidden" /></label>' +
      '<span class="muted">' + DP.esc(st.listLoading ? DP.t('node.ppLoadingSources') : DP.t('node.ppSourceHint')) + '</span>' +
      '</div>' +
      sourceSelectHtml() +
      kindSelectHtml() +
      kindFieldsHtml() +
      '<div class="actions" title="' + DP.esc(DP.t('node.ppBeatTargetHint')) + '">' +
      '<span class="muted">' + DP.esc(DP.t('node.ppBeatTarget')) + '</span>' +
      '<input class="dp-field-input" type="number" min="1" step="1" style="max-width:72px" data-node-config="' + NODE +
      '" data-key="beat.episode" value="' + DP.esc(cfg('beat.episode') || '1') + '" title="' + DP.esc(DP.t('node.ppBeatEpisode')) + '" />' +
      '<input class="dp-field-input" type="number" min="1" step="1" style="max-width:72px" data-node-config="' + NODE +
      '" data-key="beat.beat" value="' + DP.esc(cfg('beat.beat') || '1') + '" title="' + DP.esc(DP.t('node.ppBeatIndex')) + '" />' +
      '</div>' +
      '<div class="cv-scroll cv-stack">' + resultHtml(project) + '</div>' +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':run"' + (st.busy || st.polling || blocked ? ' disabled' : '') + ' title="' +
      DP.esc(blocked || DP.t('node.ppRunHint')) + '">' + DP.t('node.ppRun') + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':replace"' + (st.replacing || replaceBlocked ? ' disabled' : '') + ' title="' +
      DP.esc(replaceBlocked || DP.t('node.ppReplaceHint')) + '">' +
      DP.esc(DP.t(st.replacing ? 'node.ppReplacing' : 'node.ppReplace')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':reload"' + (st.busy ? ' disabled' : '') + '>' + DP.t('node.ppReload') + '</button>' +
      '</div>' +
      '<div class="cv-hint" title="' + DP.esc(DP.t('node.ppIsolatedNote')) + '">' + DP.esc(DP.t('node.ppIsolatedNote')) + '</div>' +
      (note ? '<div class="cv-hint' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  /* ── 事件：工具切换、上传、输入落盘 ─────────────────────────── */

  document.addEventListener('change', function (event) {
    var target = event.target
    if (!target || !target.matches) return
    if (target.matches('input[data-pp-upload]')) {
      var file = target.files && target.files[0]
      target.value = ''
      if (!file) return
      // 只接受视频：类型或扩展名都不像视频时内联报错，不发上传。
      var type = String(file.type || '')
      var name = String(file.name || '')
      if ((type && type.indexOf('video/') !== 0) || (!type && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(name))) {
        st.error = DP.t('node.ppUnsupported', { name: DP.fileNameOf(name) })
        render()
        return
      }
      uploadFile(file)
      return
    }
    // 切换 kind 需要重绘字段；events.js 只负责把值写进 configs。
    if (target.matches('select[data-pp-kind]')) render()
  })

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
      titleKey: 'node.postPack',
      icon: NODE,
      x: 1700,
      y: 1260,
      w: 640,
      h: 520,
      surface: 'panel',
      order: 120
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6"/><path d="m15 16 3 2-3 2z"/></svg>',
    body: body,
    fields: [
      { key: 'source', type: 'text', label: 'node.ppSource', placeholder: 'node.ppSourcePlaceholder' },
      { key: 'kind', type: 'choice', label: 'node.ppKind', options: [
        { value: 'video-watermark', text: 'node.ppKindWatermark' },
        { value: 'video-restore', text: 'node.ppKindRestore' },
        { value: 'video-smart-erase', text: 'node.ppKindSmartErase' },
        { value: 'video-subtitle-erase', text: 'node.ppKindSubtitleErase' }
      ] },
      { key: 'box', type: 'text', label: 'node.ppBox', placeholder: 'node.ppBoxPlaceholder' },
      { key: 'scope', type: 'choice', label: 'node.ppScope', options: [
        { value: 'subtitle', text: 'node.ppScopeSubtitle' },
        { value: 'overlay', text: 'node.ppScopeOverlay' },
        { value: 'all', text: 'node.ppScopeAll' }
      ] },
      { key: 'intervalSec', type: 'number', label: 'node.ppInterval', min: 0.5, max: 5 },
      { key: 'resolution', type: 'choice', label: 'node.ppResolution', options: ['720p', '1080p', '2k'] },
      { key: 'mode', type: 'choice', label: 'node.ppMode', options: [
        { value: 'auto', text: 'node.ppModeAuto' },
        { value: 'ai', text: 'node.ppModeAi' },
        { value: 'local', text: 'node.ppModeLocal' }
      ] },
      { key: 'prompt', type: 'textarea', label: 'node.ppPrompt', placeholder: 'node.ppPromptPlaceholder' },
      { key: 'beat.episode', type: 'number', label: 'node.ppBeatEpisode', min: 1 },
      { key: 'beat.beat', type: 'number', label: 'node.ppBeatIndex', min: 1, note: 'node.ppBeatTargetHint' }
    ],
    actions: {
      run: run,
      replace: replaceVideo,
      reload: reload
    },
    locales: {
      zh: {
        'node.postPack': '后期包装',
        'node.ppSource': '源视频',
        'node.ppSourcePlaceholder': '从项目资产 / 结果选择视频',
        'node.ppSourceHint': '选择或上传视频',
        'node.ppKind': '处理方式',
        'node.ppKindWatermark': '去水印',
        'node.ppKindRestore': '视频修复 / 超清',
        'node.ppKindSmartErase': '智能消除',
        'node.ppKindSubtitleErase': '去字幕',
        'node.ppBox': '擦除区域',
        'node.ppBoxPlaceholder': '0.05,0.8,0.9,0.15（归一化 x,y,宽,高）',
        'node.ppNeedBox': '请先填写擦除区域：x,y,width,height（0–1 归一化）',
        'node.ppScope': '清理范围',
        'node.ppScopeSubtitle': '字幕 / 文字',
        'node.ppScopeOverlay': '图标 / 角标 / 水印',
        'node.ppScopeAll': '全部叠加层',
        'node.ppInterval': '抽帧间隔（秒）',
        'node.ppResolution': '目标清晰度',
        'node.ppRes720': '720P',
        'node.ppRes1080': '1080P',
        'node.ppRes2k': '2K',
        'node.ppMode': '处理方式',
        'node.ppModeAuto': '自动',
        'node.ppModeAi': 'AI 优先',
        'node.ppModeLocal': '仅本地',
        'node.ppModel': '图像模型',
        'node.ppModelHint': '留空自动选择支持图生图的模型',
        'node.ppPrompt': '补充指令',
        'node.ppPromptPlaceholder': '可选：如「保留底部台标」',
        'node.ppNeedProject': '先在画布上选择一个项目',
        'node.ppNeedSource': '先选择或上传视频',
        'node.ppUpload': '上传视频',
        'node.ppUploadHint': '上传本机视频到当前项目（上限 100MB）',
        'node.ppUploaded': '已上传：{name}',
        'node.ppUploadFailed': '上传失败：{error}',
        'node.ppUploadEmpty': '上传响应里没有文件路径',
        'node.ppLoadingSources': '读取资产…',
        'node.ppEmpty': '选择或上传视频',
        'node.ppRunning': '正在处理视频，结果出来会显示在这里',
        'node.ppRun': '执行',
        'node.ppRunHint': '按当前处理方式提交任务',
        'node.ppReload': '刷新状态',
        'node.ppTaskFailed': '任务失败',
        'node.ppUnsupported': '不支持的文件类型：{name}（只接受视频）',
        'node.ppSubmitEmpty': '提交响应里没有任务',
        'node.ppProgressLabel': '当前：{label}',
        'node.ppProgressCount': '{done}/{total}',
        'node.ppNoOutput': '任务完成但没有返回产物',
        'node.ppItem': '产物 {index}',
        'node.ppFrames': '{count} 帧',
        'node.ppDownload': '下载',
        'node.ppSkipped': '已跳过',
        'node.ppBeatTarget': '写回目标（集 / Beat）',
        'node.ppBeatTargetHint': '只把结果写回这一条 Beat 的 videoFile；手填当前项目的集号与 Beat 序号',
        'node.ppBeatEpisode': '集号',
        'node.ppBeatIndex': 'Beat 序号',
        'node.ppBeatInvalid': '请填写有效的{field}（正整数）',
        'node.ppReplace': '替换本镜视频',
        'node.ppReplacing': '写回中…',
        'node.ppReplaceHint': '把第一个结果视频写回所选 Beat 的 videoFile（仅当前 Beat，不动其它集）',
        'node.ppReplaceNeedTask': '先完成一次后期包装任务',
        'node.ppReplaceNeedDone': '任务还没完成，暂时不能写回',
        'node.ppReplaceOtherProject': '本次产物生成在别的项目或工具工作区，不能写回当前项目；请重新生成',
        'node.ppReplaceNoVideo': '本次任务没有项目内的视频产物，无法写回',
        'node.ppReplaceDone': '已替换第 {episode} 集第 {beat} 个 Beat 的视频（其它集未动）',
        'node.ppReplaceFailed': '替换失败：{error}',
        'node.ppIsolatedNote': '产物是独立文件；需要进成片时点「替换本镜视频」写回当前 Beat（不改其它集）'
      },
      en: {
        'node.postPack': 'Post pack',
        'node.ppSource': 'Source video',
        'node.ppSourcePlaceholder': 'Pick a project asset or result',
        'node.ppSourceHint': 'Select or upload a video',
        'node.ppKind': 'Operation',
        'node.ppKindWatermark': 'Remove watermark',
        'node.ppKindRestore': 'Repair / upscale',
        'node.ppKindSmartErase': 'Smart erase',
        'node.ppKindSubtitleErase': 'Remove subtitles',
        'node.ppBox': 'Erase region',
        'node.ppBoxPlaceholder': '0.05,0.8,0.9,0.15 (normalized x,y,w,h)',
        'node.ppNeedBox': 'Fill the erase region: x,y,width,height (0–1 normalized)',
        'node.ppScope': 'Scope',
        'node.ppScopeSubtitle': 'Subtitles / text',
        'node.ppScopeOverlay': 'Icons / badges / watermark',
        'node.ppScopeAll': 'All overlays',
        'node.ppInterval': 'Frame interval (s)',
        'node.ppResolution': 'Target resolution',
        'node.ppRes720': '720P',
        'node.ppRes1080': '1080P',
        'node.ppRes2k': '2K',
        'node.ppMode': 'Mode',
        'node.ppModeAuto': 'Auto',
        'node.ppModeAi': 'AI first',
        'node.ppModeLocal': 'Local only',
        'node.ppModel': 'Image model',
        'node.ppModelHint': 'Leave empty to auto-pick an image-to-image model',
        'node.ppPrompt': 'Extra instruction',
        'node.ppPromptPlaceholder': 'Optional: keep the bottom logo',
        'node.ppNeedProject': 'Select a project on the canvas first',
        'node.ppNeedSource': 'Select or upload a video first',
        'node.ppUpload': 'Upload video',
        'node.ppUploadHint': 'Upload a local video into this project (max 100MB)',
        'node.ppUploaded': 'Uploaded: {name}',
        'node.ppUploadFailed': 'Upload failed: {error}',
        'node.ppUploadEmpty': 'Upload response has no file path',
        'node.ppLoadingSources': 'Loading assets…',
        'node.ppEmpty': 'Select or upload a video',
        'node.ppRunning': 'Processing the video; results appear here',
        'node.ppRun': 'Run',
        'node.ppRunHint': 'Submit a task with the current operation',
        'node.ppReload': 'Refresh',
        'node.ppTaskFailed': 'Task failed',
        'node.ppUnsupported': 'Unsupported file type: {name} (video only)',
        'node.ppSubmitEmpty': 'Submit response has no task',
        'node.ppProgressLabel': '{label}',
        'node.ppProgressCount': '{done}/{total}',
        'node.ppNoOutput': 'Task finished without an output file',
        'node.ppItem': 'Output {index}',
        'node.ppFrames': '{count} frames',
        'node.ppDownload': 'Download',
        'node.ppSkipped': 'Skipped',
        'node.ppBeatTarget': 'Write-back target (episode / beat)',
        'node.ppBeatTargetHint': 'Writes the result to this beat\u2019s videoFile only; enter the episode and beat numbers',
        'node.ppBeatEpisode': 'Episode',
        'node.ppBeatIndex': 'Beat number',
        'node.ppBeatInvalid': 'Enter a valid {field} (positive integer)',
        'node.ppReplace': 'Replace this shot',
        'node.ppReplacing': 'Writing back…',
        'node.ppReplaceHint': 'Write the first result video to the selected beat\u2019s videoFile (this beat only)',
        'node.ppReplaceNeedTask': 'Run a post-pack task first',
        'node.ppReplaceNeedDone': 'The task is not finished yet',
        'node.ppReplaceOtherProject': 'This output belongs to another project or the tools workspace; regenerate it in this project',
        'node.ppReplaceNoVideo': 'This task produced no in-project video to write back',
        'node.ppReplaceDone': 'Replaced beat {beat} of episode {episode} (other episodes untouched)',
        'node.ppReplaceFailed': 'Replace failed: {error}',
        'node.ppIsolatedNote': 'Outputs are standalone files; use "Replace this shot" to write one back to the current beat (other episodes untouched)'
      }
    }
  })
})()
