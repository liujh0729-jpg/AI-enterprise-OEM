/**
 * 「视频拆解」节点：把一段参考视频反推成分镜剧本。
 *
 * 只依赖 `DP.registerNode` 与通用工具接口：
 * POST /api/drama/tools/submit {projectId, kind:'video-reverse-script', input}
 * GET  /api/drama/tools/task?id=   GET /api/drama/tools/tasks?projectId=
 * POST /api/drama/tools/upload?projectId=（原始字节 + x-file-name）
 * 源视频可从项目资产 / 历史结果选择，也可上传本机文件；任务轮询在本文件内自包含。
 * 写回某集故事仅在 /saveStory 可用时启用，接口不可用时降级为只读提示。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'video-breakdown'
  var KIND = 'video-reverse-script'
  var VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpe?g)$/i
  var POLL_MS = 1200

  /** 节点私有状态：任务、源列表与一次性提示都留在这里，不写共享 state。 */
  var st = {
    projectId: '',
    sources: null,
    listLoading: false,
    listError: '',
    task: null,
    polling: false,
    poller: null,
    busy: false,
    error: '',
    note: '',
    writeOk: true,
    writing: false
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
    list.push({ relative: rel, label: label || rel.split('/').pop() || rel })
  }

  /** 深挖历史任务结果里的视频相对路径（relative 键）；跳过项只有 source，不收录。 */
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

  /** 没有已记录的 taskId 时，回填本项目最近一次拆解任务，刷新页面后结果不丢。 */
  function adoptLatest(tasks) {
    // 已有 taskId 时以它为准（adoptConfiguredTask 负责恢复），不被更新的任务覆盖。
    if (cfg('taskId')) return
    var rows = tasks || []
    var latest = null
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i] && rows[i].kind === KIND) { latest = rows[i]; break }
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

  /* ── 任务轮询与状态 ─────────────────────────────────────────── */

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
    if (progress.label) parts.push(DP.t('node.vbProgressLabel', { label: progress.label }))
    if (Number.isFinite(Number(progress.total)) && Number(progress.total) > 0) {
      parts.push(DP.t('node.vbProgressCount', { done: Number(progress.done) || 0, total: Number(progress.total) }))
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
      // 轮询期间只改角标文本，不整页重绘，避免打断正在输入的补充要求。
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

  /** 轮询期间只改角标文本，不整页重绘，避免打断正在输入的补充要求。 */
  function paintProgress() {
    var status = statusOf()
    var chip = document.querySelector('[data-vb-state]')
    if (chip) {
      chip.className = 'cv-state cv-state-' + status.tone
      chip.textContent = status.text
      if (status.title) chip.title = status.title
      else chip.removeAttribute('title')
    }
    var progress = document.querySelector('[data-vb-progress]')
    if (progress) {
      var line = progressText()
      progress.textContent = line
      progress.title = line
    }
  }

  /* ── 提交 / 上传 / 写回 ─────────────────────────────────────── */

  function sourceValue() {
    var rel = cfg('source').trim()
    if (!rel) return null
    var rows = st.sources || []
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].relative === rel) return rows[i]
    }
    return { relative: rel, label: rel.split('/').pop() || rel }
  }

  /** 取消运行中的任务：停掉本地轮询并请求服务端取消。 */
  function cancel() {
    var task = st.task
    if (!task || !task.id) return
    if (st.poller) { st.poller.stop(); st.poller = null }
    st.polling = false
    DP.cancelTool(task.id).then(function () {
      st.note = DP.t('node.vbCancelled')
      render()
    }).catch(function (error) {
      st.error = textOf(error)
      render()
    })
  }

  function run() {    var project = DP.projectOf ? DP.projectOf() : null
    st.error = ''
    st.note = ''
    if (!project) { st.error = DP.t('node.vbNeedProject'); render(); return Promise.resolve() }
    if (st.busy || st.polling) return Promise.resolve()
    var source = sourceValue()
    if (!source) { st.error = DP.t('node.vbNeedSource'); render(); return Promise.resolve() }
    var input = { video: [{ relative: source.relative, name: source.label, url: DP.mediaUrl(project.id, source.relative) }] }
    var model = cfg('model').trim()
    if (model) input.model = model
    var prompt = cfg('prompt').trim()
    if (prompt) input.prompt = prompt
    st.busy = true
    render()
    return DP.submitTool(KIND, input, project.id).then(function (payload) {
      st.busy = false
      var task = payload && payload.task
      if (!task || !task.id) {
        st.error = DP.t('node.vbSubmitEmpty')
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
        st.error = DP.t('node.vbUploadEmpty')
        render()
        return
      }
      store('source', saved.relative)
      if (!st.sources) st.sources = []
      var exists = st.sources.some(function (row) { return row.relative === saved.relative })
      if (!exists) st.sources.unshift({ relative: saved.relative, label: saved.name || saved.relative.split('/').pop() })
      st.note = DP.t('node.vbUploaded', { name: saved.name || saved.relative.split('/').pop() })
      render()
    }).catch(function (error) {
      st.busy = false
      st.error = DP.t('node.vbUploadFailed', { error: textOf(error) })
      render()
    })
  }

  function scriptText() {
    var task = st.task
    var result = task && task.result
    if (!result) return ''
    if (typeof result === 'string') return result
    if (typeof result.script === 'string' && result.script.trim()) return result.script
    if (typeof result.text === 'string' && result.text.trim()) return result.text
    return ''
  }

  function writeStory() {
    var project = DP.projectOf ? DP.projectOf() : null
    var task = st.task
    if (!project || !task || task.status !== 'done') return Promise.resolve()
    if (!st.writeOk) return Promise.resolve()
    if (st.writing) return Promise.resolve()
    var script = scriptText().trim()
    if (!script) { st.error = DP.t('node.vbNoScript'); render(); return Promise.resolve() }
    var episode = Number(cfg('episode')) || 1
    return DP.confirm(DP.t('node.vbWriteConfirm', { episode: episode }), { confirmLabel: DP.t('action.continue') }).then(function (yes) {
      if (!yes) return
      st.writing = true
      st.error = ''
      st.note = ''
      render()
      return DP.api('/saveStory', { projectId: project.id, episode: episode, story: script }).then(function () {
        st.writing = false
        st.note = DP.t('node.vbWriteDone', { episode: episode })
        render()
      }).catch(function (error) {
        st.writing = false
        var message = textOf(error)
        // 路由未落地时降级为只读，避免按钮反复失败。
        if (/HTTP 40[45]|not implemented|接口不存在|不支持/i.test(message)) {
          st.writeOk = false
          st.note = DP.t('node.vbWriteUnavailable')
        } else {
          st.error = message
        }
        render()
      })
    })
  }

  /** 把拆解出的剧本交给 AI 剪映自动化：规划同款分镜，并跳到自动化页签。 */
  function planSameStyle() {
    var script = scriptText().trim()
    if (!script) { st.error = DP.t('node.vbNoScript'); render(); return Promise.resolve() }
    var auto = DP.state && DP.state.automation
    if (!auto) { st.error = DP.t('node.vbNeedAutomation'); render(); return Promise.resolve() }
    st.busy = true
    st.error = ''
    render()
    return DP.api('/vectcut/automation/plan', { brief: script, style: 'montage' })
      .then(function (data) {
        st.busy = false
        if (data && data.plan) auto.plan = data.plan
        auto.brief = script
        auto.style = 'montage'
        // 进制作工作区并停在模板库页签，方案与输入都已带好。
        auto.mode = auto.mode || 'create'
        auto.tab = 'library'
        st.note = DP.t('node.vbPlanDone')
        render()
      })
      .catch(function (error) {
        st.busy = false
        st.error = textOf(error)
        render()
      })
  }

  function reload() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) { st.error = DP.t('node.vbNeedProject'); render(); return Promise.resolve() }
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
    st.writeOk = true
    st.writing = false
    adoptConfiguredTask(project.id)
    loadSources(project)
  }

  function sourceSelectHtml() {
    var current = cfg('source')
    var rows = st.sources || []
    var seen = {}
    var options = ['<option value=""' + (current ? '' : ' selected') + '>' + DP.esc(DP.t('node.vbSourcePlaceholder')) + '</option>']
    rows.forEach(function (row) {
      if (!row || seen[row.relative]) return
      seen[row.relative] = true
      options.push('<option value="' + DP.esc(row.relative) + '"' + (row.relative === current ? ' selected' : '') + '>' +
        DP.esc(row.label || row.relative.split('/').pop()) + '</option>')
    })
    if (current && !seen[current]) {
      options.push('<option value="' + DP.esc(current) + '" selected>' + DP.esc(current.split('/').pop()) + '</option>')
    }
    return '<select id="vb-source" class="dp-field-input" data-node-config="' + NODE + '" data-key="source" title="' +
      DP.esc(DP.t('node.vbSource')) + '">' + options.join('') + '</select>'
  }

  function modelSelectHtml() {
    if (typeof DP.renderModelSelect !== 'function') {
      return '<input id="vb-model" class="dp-field-input" data-node-config="' + NODE + '" data-key="model" value="' +
        DP.esc(cfg('model')) + '" placeholder="' + DP.esc(DP.t('node.vbModelHint')) + '" />'
    }
    return DP.renderModelSelect({ node: NODE, key: 'model', kind: 'vision', value: cfg('model'), className: 'dp-field-input', title: DP.t('node.vbModel') })
  }

  function shotRows(script) {
    var lines = String(script || '').split(/\r?\n/)
    var rows = []
    var current = null
    lines.forEach(function (line) {
      var trimmed = line.trim()
      if (!trimmed) return
      var head = /^【\s*镜头\s*(\d+)\s*】(.*)$/.exec(trimmed)
      if (head) {
        current = { index: head[1], head: (head[2] || '').trim(), lines: [] }
        rows.push(current)
        return
      }
      if (current) current.lines.push(trimmed)
    })
    return rows
  }

  function resultHtml(project) {
    var task = st.task
    if (!task) {
      return '<div class="cv-empty" data-vb-empty>' +
        '<div class="cv-hint">' + DP.esc(DP.t('node.vbEmpty')) + '</div>' +
        '<div class="actions"><label class="btn small primary">' + DP.t('node.vbUpload') +
        '<input type="file" accept="video/*" data-vb-upload class="cv-file-hidden" /></label></div></div>'
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      var failure = task.status === 'cancelled'
        ? DP.t('canvas.stateCancelled')
        : DP.runtimeText(task.error || DP.t('node.vbTaskFailed'))
      return DP.errorBlockHtml(failure, { title: DP.t('node.errorSummary'), requestId: task.requestId }) +
        '<div class="actions"><button class="btn small" data-act="node:' + NODE + ':reload">' +
        DP.t('node.vbReload') + '</button></div>'
    }
    if (task.status !== 'done') {
      return DP.stillRunningHtml({ cancelAct: 'node:' + NODE + ':cancel' })
    }
    var script = scriptText()
    var result = task.result || {}
    var rows = shotRows(script)
    if (rows.length > 0) {
      var cards = rows.map(function (row) {
        var detail = row.lines.slice(0, 4).join(' · ')
        return '<div class="cv-card cv-card-dark" style="gap:2px">' +
          '<div class="cv-card-title">' + DP.esc(DP.t('node.vbShotTitle', { index: row.index }) + (row.head ? ' · ' + row.head : '')) + '</div>' +
          (detail ? '<div class="cv-card-meta" title="' + DP.esc(row.lines.join('\n')) + '">' + DP.esc(detail) + '</div>' : '') +
          '</div>'
      }).join('')
      return '<div class="cv-preview cv-storyboard-grid cv-preview-list">' + cards + '</div>'
    }
    if (script.trim()) {
      return '<div class="cv-preview is-text">' +
        '<div class="cv-wrap" style="font-size:12px">' + DP.esc(script) + '</div></div>'
    }
    var view = result && typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result || '')
    if (!view.trim()) return '<div class="cv-hint">' + DP.esc(DP.t('node.vbNoScript')) + '</div>'
    return '<div class="cv-preview is-text">' +
      '<pre class="cv-pre">' + DP.esc(view) + '</pre></div>'
  }

  function body(project) {
    if (!project) return '<div class="cv-preview">' + DP.esc(DP.t('node.vbNeedProject')) + '</div>'
    ensureProject(project)
    if (st.sources === null && !st.listLoading) loadSources(project)
    if (typeof DP.loadMediaModels === 'function') DP.loadMediaModels(false)
    var status = statusOf()
    var source = sourceValue()
    var result = st.task && st.task.result && typeof st.task.result === 'object' ? st.task.result : {}
    var meta = []
    if (result.frame_count) meta.push(DP.t('node.vbFrames', { count: result.frame_count }))
    if (result.duration_sec) meta.push(DP.t('node.vbDuration', { seconds: Number(result.duration_sec).toFixed(1) }))
    if (result.visual_class) meta.push(DP.t('node.vbVisualClass', { name: result.visual_class, confidence: Number(result.visual_class_confidence || 0).toFixed(2) }))
    if (result.txt_url) meta.push('<a href="' + DP.esc(result.txt_url) + '" target="_blank" rel="noopener">' + DP.esc(DP.t('node.vbDownloadTxt')) + '</a>')
    var writeRow = ''
    if (st.task && st.task.status === 'done' && scriptText().trim()) {
      if (st.writeOk) {
        writeRow = '<div class="actions">' +
          '<input id="vb-episode" class="dp-field-input" type="number" min="1" max="500" style="max-width:72px" data-node-config="' + NODE + '" data-key="episode" value="' + DP.esc(cfg('episode') || '1') + '" title="' + DP.esc(DP.t('node.vbEpisode')) + '" />' +
          '<button class="btn small" data-act="node:' + NODE + ':writeStory"' + (st.writing ? ' disabled' : '') + ' title="' + DP.esc(DP.t('node.vbWriteHint')) + '">' +
          DP.t('node.vbWriteStory') + '</button>' +
          '<button class="btn small" data-act="node:' + NODE + ':planSameStyle"' + (st.busy ? ' disabled' : '') + ' title="' + DP.esc(DP.t('node.vbPlanSameHint')) + '">' +
          DP.t('node.vbPlanSame') + '</button>' +
          '<span class="muted">' + DP.esc(DP.t('node.vbWriteNote')) + '</span></div>'
      } else {
        writeRow = '<div class="cv-hint">' + DP.esc(DP.t('node.vbWriteUnavailable')) + '</div>'
      }
    }
    var note = st.error || st.note || st.listError
    var tone = st.error || st.listError ? ' cv-hint-error' : ''
    return '<div class="cv-state cv-state-' + status.tone + '" data-vb-state' + (status.title ? ' title="' + DP.esc(status.title) + '"' : '') + '>' + DP.esc(status.text) + '</div>' +
      '<div class="muted" data-vb-progress title="' + DP.esc(progressText()) + '">' + DP.esc(progressText()) + '</div>' +
      '<div class="actions">' +
      '<label class="btn small" title="' + DP.esc(DP.t('node.vbUploadHint')) + '">' + DP.t('node.vbUpload') +
      '<input type="file" accept="video/*" data-vb-upload class="cv-file-hidden" /></label>' +
      (st.listLoading ? '<span class="muted">' + DP.esc(DP.t('node.vbLoadingSources')) + '</span>' : '') +
      '</div>' +
      sourceSelectHtml() +
      modelSelectHtml() +
      '<textarea id="vb-prompt" class="dp-field-input" rows="2" style="min-height:48px;resize:none" data-node-config="' + NODE + '" data-key="prompt" placeholder="' + DP.esc(DP.t('node.vbPromptPlaceholder')) + '">' + DP.esc(cfg('prompt')) + '</textarea>' +
      (meta.length ? '<div class="muted">' + meta.join(' · ') + '</div>' : '') +
      resultHtml(project) +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':run"' + (st.busy || st.polling || !source ? ' disabled' : '') + ' title="' +
      DP.esc(source ? DP.t('node.vbRunHint') : DP.t('node.vbNeedSource')) + '">' + DP.t('node.vbRun') + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':reload"' + (st.busy ? ' disabled' : '') + '>' + DP.t('node.vbReload') + '</button>' +
      '</div>' +
      writeRow +
      (note ? '<div class="cv-hint' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  /* ── 事件：上传选择与输入落盘（节点体每次重绘都会重建 DOM） ───── */

  document.addEventListener('change', function (event) {
    var target = event.target
    if (!target || !target.matches || !target.matches('input[data-vb-upload]')) return
    var file = target.files && target.files[0]
    target.value = ''
    if (!file) return
    // 只接受视频：类型或扩展名都不像视频时内联报错，不发上传。
    var type = String(file.type || '')
    var name = String(file.name || '')
    if ((type && type.indexOf('video/') !== 0) || (!type && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(name))) {
      st.error = DP.t('node.vbUnsupported', { name: DP.fileNameOf(name) })
      render()
      return
    }
    uploadFile(file)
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
      titleKey: 'node.videoBreakdown',
      icon: NODE,
      x: 1700,
      y: 700,
      w: 640,
      h: 520,
      surface: 'panel',
      order: 110
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="12" height="14" rx="2"/><path d="m15 10 6-3v10l-6-3"/><path d="M6 9h6M6 12h6M6 15h4"/></svg>',
    body: body,
    fields: [
      { key: 'source', type: 'text', label: 'node.vbSource', placeholder: 'node.vbSourcePlaceholder' },
      { key: 'model', type: 'model', modelKind: 'vision', label: 'node.vbModel' },
      { key: 'prompt', type: 'textarea', label: 'node.vbPrompt', placeholder: 'node.vbPromptPlaceholder' },
      { key: 'episode', type: 'number', label: 'node.vbEpisode', min: 1, max: 500, note: 'node.vbWriteNote' }
    ],
    actions: {
      run: run,
      reload: reload,
      cancel: cancel,
      writeStory: writeStory,
      planSameStyle: planSameStyle
    },
    locales: {
      zh: {
        'node.videoBreakdown': '视频拆解',
        'node.vbSource': '视频源',
        'node.vbSourcePlaceholder': '从项目资产 / 结果选择视频',
        'node.vbModel': '视觉模型',
        'node.vbModelHint': '留空使用网关默认视觉模型',
        'node.vbPrompt': '补充要求',
        'node.vbPromptPlaceholder': '可选：如「突出人物对白」「按短剧节奏拆分」',
        'node.vbEpisode': '目标集数',
        'node.vbNeedProject': '先在画布上选择一个项目',
        'node.vbNeedSource': '先选择或上传视频',
        'node.vbUpload': '上传视频',
        'node.vbUploadHint': '上传本机视频到当前项目（上限 100MB）',
        'node.vbUploaded': '已上传：{name}',
        'node.vbUploadFailed': '上传失败：{error}',
        'node.vbUploadEmpty': '上传响应里没有文件路径',
        'node.vbLoadingSources': '读取资产…',
        'node.vbEmpty': '选择或上传视频',
        'node.vbRunning': '正在拆解视频，结果出来会显示在这里',
        'node.vbRun': '解析',
        'node.vbRunHint': '抽取关键帧并调用视觉模型反推分镜剧本',
        'node.vbReload': '刷新状态',
        'node.vbCancelled': '已请求取消任务',
        'node.vbUnsupported': '不支持的文件类型：{name}（只接受视频）',
        'node.vbTaskFailed': '任务失败',
        'node.vbNoScript': '任务完成但没有返回剧本文本',
        'node.vbSubmitEmpty': '提交响应里没有任务',
        'node.vbProgressLabel': '当前：{label}',
        'node.vbProgressCount': '{done}/{total}',
        'node.vbShotTitle': '镜头 {index}',
        'node.vbFrames': '{count} 帧',
        'node.vbDuration': '{seconds} 秒',
        'node.vbVisualClass': '画面方式：{name}（置信度 {confidence}）',
        'node.vbDownloadTxt': '下载剧本 txt',
        'node.vbWriteStory': '写入故事',
        'node.vbWriteHint': '把拆解文本写进该集故事稿（会覆盖原故事）',
        'node.vbPlanSame': '同款续写',
        'node.vbPlanSameHint': '用拆解出的剧本让 AI 剪映自动化规划一条同款视频',
        'node.vbPlanDone': '已生成同款分镜，可在「AI 剪映自动化」页签查看',
        'node.vbNeedAutomation': '当前页面没有 AI 剪映自动化工作区',
        'node.vbWriteNote': '写回会覆盖该集故事',
        'node.vbWriteConfirm': '把拆解结果写入第 {episode} 集故事？该集原故事会被覆盖。',
        'node.vbWriteDone': '已写入第 {episode} 集故事',
        'node.vbWriteUnavailable': '暂只读，写回待接入'
      },
      en: {
        'node.videoBreakdown': 'Video breakdown',
        'node.vbSource': 'Video source',
        'node.vbSourcePlaceholder': 'Pick a project asset or result',
        'node.vbModel': 'Vision model',
        'node.vbModelHint': 'Leave empty to use the gateway default',
        'node.vbPrompt': 'Extra instructions',
        'node.vbPromptPlaceholder': 'Optional: emphasize dialogue, cut like a short drama',
        'node.vbEpisode': 'Target episode',
        'node.vbNeedProject': 'Select a project on the canvas first',
        'node.vbNeedSource': 'Select or upload a video first',
        'node.vbUpload': 'Upload video',
        'node.vbUploadHint': 'Upload a local video into this project (max 100MB)',
        'node.vbUploaded': 'Uploaded: {name}',
        'node.vbUploadFailed': 'Upload failed: {error}',
        'node.vbUploadEmpty': 'Upload response has no file path',
        'node.vbLoadingSources': 'Loading assets…',
        'node.vbEmpty': 'Select or upload a video',
        'node.vbRunning': 'Breaking down the video; results appear here',
        'node.vbRun': 'Analyze',
        'node.vbRunHint': 'Extract key frames and ask a vision model for a shot list',
        'node.vbReload': 'Refresh',
        'node.vbCancelled': 'Cancellation requested',
        'node.vbUnsupported': 'Unsupported file type: {name} (video only)',
        'node.vbTaskFailed': 'Task failed',
        'node.vbNoScript': 'Task finished without script text',
        'node.vbSubmitEmpty': 'Submit response has no task',
        'node.vbProgressLabel': '{label}',
        'node.vbProgressCount': '{done}/{total}',
        'node.vbShotTitle': 'Shot {index}',
        'node.vbFrames': '{count} frames',
        'node.vbDuration': '{seconds}s',
        'node.vbVisualClass': 'Made with: {name} (confidence {confidence})',
        'node.vbDownloadTxt': 'Download script txt',
        'node.vbWriteStory': 'Write to story',
        'node.vbWriteHint': 'Write the breakdown into that episode story (overwrites it)',
        'node.vbWriteNote': 'Write-back overwrites the episode story',
        'node.vbWriteConfirm': 'Write the breakdown into episode {episode}? Its current story will be overwritten.',
        'node.vbWriteDone': 'Written to episode {episode}',
        'node.vbWriteUnavailable': 'Read-only for now; write-back not connected yet'
      }
    }
  })
})()
