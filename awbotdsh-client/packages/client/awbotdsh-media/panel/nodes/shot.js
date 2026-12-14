/**
 * 「镜头」节点——单镜头的上下文、文案写回与首帧 / 视频触发。
 *
 * 只依赖画布既有接口：
 *   GET  /project?id=       读取 episodes / beats（本镜台词、旁白、场景、画面、产物）
 *   GET  /beat-context      补充时间与可写回的文案（不可用时只读并提示「写回待接入」）
 *   POST /beat-context      写回台词 / 旁白 / 场景 / 提示词
 *   POST /media             生成首帧（kind=frames）或视频（kind=videos）
 *   GET  /status?jobId=     轮询生成作业
 *
 * 提示词覆盖只作为本次生成的 params 传给管线，接口按集生成，
 * 界面上如实说明覆盖范围；写回不可用时只存节点配置，不伪造写回。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'shot'
  var POLL_MS = 1500
  var MAX_POLL = 2400
  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.shot
    if (!current || typeof current !== 'object') {
      current = state.shot = {
        projectId: '',
        loadedFor: '',
        contextTried: '',
        context: null,
        loading: false,
        contextError: '',
        readOnly: false,
        saving: false,
        saveStatus: '',
        saveError: '',
        job: null,
        polling: false,
        pollId: 0,
        poller: null,
        mediaError: ''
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

  function configNumber(key, fallback) {
    var parsed = Number(configValue(key))
    return isFinite(parsed) && parsed >= 1 ? Math.round(parsed) : fallback
  }

  /** 视频分辨率默认：创作设置 videoResolution，缺省 720p；选择器永远有值，不出现“未设置”。 */
  function defaultVideoResolution() {
    var settings = (DP.state.data && DP.state.data.settings) || {}
    return settings.videoResolution === '1080p' ? '1080p' : '720p'
  }

  /** 本镜实际提交的分辨率：节点已选值 → 创作默认。 */
  function videoResolution() {
    var stored = configValue('resolution').trim()
    return stored === '720p' || stored === '1080p' ? stored : defaultVideoResolution()
  }

  /** 统一走 DP.storeNodeConfig，与画布其它节点共用同一份 configs 与去抖保存。 */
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

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function messageOf(error) {
    var text = error && error.message ? error.message : String(error || '')
    return DP.runtimeText ? DP.runtimeText(text) : text
  }

  /** 路由尚未落地时按「接口未就绪」处理，其它错误保留后端原因。 */
  function missingEndpoint(text) {
    return /HTTP 40[45]|not implemented|not found|接口不存在/i.test(String(text || ''))
  }

  function dialogueText(lines) {
    return (lines || []).map(function (line) {
      var speaker = line && line.speaker ? line.speaker : ''
      var text = line && line.text ? line.text : ''
      return speaker ? speaker + '：' + text : text
    }).filter(Boolean).join('\n')
  }

  /** 摊平所有分镜：上一镜 / 下一镜可以跨集移动。 */
  function beatRows(project) {
    var rows = []
    ;((project && project.episodes) || []).forEach(function (episode) {
      ;(episode.beats || []).forEach(function (beat) { rows.push({ episode: episode, beat: beat }) })
    })
    return rows
  }

  function indexOfRow(rows, episode, beat) {
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].episode.index === episode && rows[i].beat.index === beat) return i
    }
    return -1
  }

  /** 当前选中行：配置指向不存在时回落到第一镜，并把配置纠正回来。 */
  function selectedRow(project) {
    var rows = beatRows(project)
    if (!rows.length) return null
    var index = indexOfRow(rows, configNumber('episode', 0), configNumber('beat', 0))
    if (index < 0) {
      index = 0
      store('episode', rows[0].episode.index)
      store('beat', rows[0].beat.index)
    }
    return { index: index, row: rows[index], rows: rows }
  }

  /** 服务端读模型 → 配置层字段；用户改完再走保存接口回到 beat。 */
  function applyContext(context) {
    store('episode', context.episode)
    store('beat', context.beat)
    store('scene', context.scene || '')
    store('narration', context.narration || '')
    store('imagePrompt', context.imagePrompt || '')
    store('videoPrompt', context.videoPrompt || '')
    store('dialogue', dialogueText(context.dialogue))
  }

  /** 切换镜头时先用项目里的文案垫底，避免把上一镜的提示词带进本次生成或写回。 */
  function seedFromBeat(row) {
    var beat = row.beat || {}
    store('scene', beat.scene || '')
    store('narration', beat.narration || '')
    store('dialogue', dialogueText(beat.dialogue))
    store('imagePrompt', beat.imagePrompt || '')
    store('videoPrompt', beat.videoPrompt || '')
  }

  /** 上下文还没对齐到本镜时，先用项目文案同步一次配置。 */
  function ensureRowFields(project, row) {
    var current = nodeState()
    var key = project.id + ':' + row.episode.index + ':' + row.beat.index
    if (current.loadedFor === key || current.contextTried === key) return
    seedFromBeat(row)
  }

  function contextFor(project, row) {
    var current = nodeState()
    var context = current.context
    if (!context) return null
    if (context.episode !== row.episode.index || context.beat !== row.beat.index) return null
    if (project && context.projectId && context.projectId !== project.id) return null
    return context
  }

  /** 读取本镜上下文：补充时间与可写回文案，并探测写回接口是否可用。 */
  function loadContext(force) {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project || current.loading) return
    var picked = selectedRow(project)
    if (!picked) return
    var row = picked.row
    var key = project.id + ':' + row.episode.index + ':' + row.beat.index
    if (!force && current.loadedFor === key && current.context) return
    current.loadedFor = key
    current.contextTried = key
    current.loading = true
    current.contextError = ''
    DP.api('/beat-context?id=' + encodeURIComponent(project.id) + '&episode=' + row.episode.index + '&beat=' + row.beat.index)
      .then(function (payload) {
        current.loading = false
        var context = payload && payload.beatContext
        if (context && (context.episode !== row.episode.index || context.beat !== row.beat.index)) {
          // 响应与请求的镜头不一致时不写配置，避免把别的镜头文案套到当前镜头上。
          current.context = null
          current.contextError = DP.t('node.shotNoContext')
        } else if (context) {
          current.context = context
          current.readOnly = false
          applyContext(context)
        } else {
          current.context = null
          current.contextError = DP.t('node.shotNoContext')
        }
        render()
      })
      .catch(function (error) {
        current.loading = false
        current.context = null
        var text = messageOf(error)
        if (missingEndpoint(text)) {
          current.readOnly = true
          current.contextError = DP.t('node.shotWriteBackPending')
        } else {
          current.contextError = text
        }
        render()
      })
  }

  /** 模型下拉：目录 +「跟随创作默认」占位 + 目录外的历史值，和画布内置节点同一套规则。 */
  function modelOptionsHtml(kind, current) {
    if (DP.modelOptionsHtml) return DP.modelOptionsHtml(kind, current)
    var value = current === undefined || current === null ? '' : String(current)
    var ids = typeof DP.mediaModelIds === 'function' ? DP.mediaModelIds(kind) : []
    var seen = {}
    var html = '<option value="">' + DP.esc(DP.t('canvas.modelFollowSettings')) + '</option>'
    ids.forEach(function (id) {
      if (!id || seen[id]) return
      seen[id] = true
      html += '<option value="' + DP.esc(id) + '"' + (id === value ? ' selected' : '') + '>' + DP.esc(id) + '</option>'
    })
    if (value && !seen[value]) html += '<option value="' + DP.esc(value) + '" selected>' + DP.esc(value) + '</option>'
    return html
  }

  function modelSelect(key, kind, labelKey) {
    return '<select data-node-config="' + NODE + '" data-key="' + key + '" title="' + DP.esc(DP.t(labelKey)) +
      '" class="cv-control is-grow">' + modelOptionsHtml(kind, configValue(key)) + '</select>'
  }

  function lineHtml(labelKey, value, title) {
    var text = value === undefined || value === null || value === '' ? DP.t('node.shotNone') : String(value)
    return '<div class="line"><span>' + DP.esc(DP.t(labelKey)) + '</span><span title="' + DP.esc(title || text) + '">' +
      DP.esc(text) + '</span></div>'
  }

  function jobText(job) {
    if (!job) return ''
    if (job.status === 'failed') return DP.t('node.shotJobFailed', { error: DP.runtimeText(job.detail || '') })
    var status = DP.statusText ? DP.statusText(job.status) : String(job.status || '')
    return job.progress ? status + ' · ' + DP.runtimeText(job.progress) : status
  }

  /** 刷新项目详情以显示新产物；只换 detail，不覆盖本地 configs。 */
  function reloadDetail(projectId) {
    if (!projectId || DP.state.currentId !== projectId) return
    DP.api('/project?id=' + encodeURIComponent(projectId)).then(function (detail) {
      if (DP.state.currentId !== projectId) return
      DP.state.detail = detail
      render()
    }).catch(function () {})
  }

  /** 提交后自己盯住作业：重绘不重启轮询，新作业换 token 让旧循环退出。 */
  function startJobPoll(jobId, kind, projectId) {
    var current = nodeState()
    current.pollId += 1
    var token = current.pollId
    if (!jobId) {
      current.polling = false
      return
    }
    current.polling = true
    current.poller = DP.pollJob(jobId, {
      delay: 0,
      interval: POLL_MS,
      maxAttempts: MAX_POLL,
      shouldStop: function () {
        return current.pollId !== token ||
          Boolean(DP.state.currentId && projectId && DP.state.currentId !== projectId)
      },
      onTask: function (job) {
        current.job = job
        if (DP.jobActive(job)) render()
      },
      onDone: function (job) {
        current.polling = false
        current.job = job
        if (job.status === 'failed') current.mediaError = jobText(job)
        render()
        reloadDetail(projectId)
      },
      onMissing: function () {
        current.polling = false
        current.mediaError = DP.t('node.shotJobMissing')
        render()
      },
      onTimeout: function () {
        current.polling = false
        current.mediaError = DP.t('node.shotPollTimeout')
        render()
      },
      onError: function (error) {
        current.polling = false
        current.mediaError = messageOf(error)
        render()
      },
      retryOnError: false
    })
  }

  function save() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.saveError = DP.t('node.shotNeedProject')
      render()
      return
    }
    var picked = selectedRow(project)
    if (!picked) {
      current.saveError = DP.t('node.shotEmpty')
      render()
      return
    }
    if (current.saving) return
    var row = picked.row
    ensureRowFields(project, row)
    var payload = {
      projectId: project.id,
      episode: row.episode.index,
      beat: row.beat.index,
      scene: configValue('scene'),
      narration: configValue('narration'),
      dialogue: configValue('dialogue'),
      imagePrompt: configValue('imagePrompt'),
      videoPrompt: configValue('videoPrompt')
    }
    current.saveStatus = ''
    current.saveError = ''
    // 已知写回不可用：只保留节点配置，不伪造成功也不重复试探。
    if (current.readOnly) {
      current.saveStatus = DP.t('node.shotWriteBackPending')
      render()
      return
    }
    current.saving = true
    render()
    DP.api('/beat-context', payload).then(function (response) {
      current.saving = false
      var context = response && response.beatContext
      if (context && (context.episode !== payload.episode || context.beat !== payload.beat)) {
        current.context = null
        current.saveError = DP.t('node.shotNoContext')
      } else if (context) {
        current.context = context
        current.readOnly = false
        current.loadedFor = project.id + ':' + context.episode + ':' + context.beat
        current.contextTried = current.loadedFor
        applyContext(context)
        current.saveStatus = DP.t('node.shotSaved')
      } else {
        current.saveError = DP.t('node.shotNoContext')
      }
      render()
    }).catch(function (error) {
      current.saving = false
      var text = messageOf(error)
      if (missingEndpoint(text)) {
        current.readOnly = true
        current.saveStatus = DP.t('node.shotWriteBackPending')
      } else {
        current.saveError = text
      }
      render()
    })
  }

  function step(delta) {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) return
    var picked = selectedRow(project)
    if (!picked) return
    var next = picked.index + delta
    if (next < 0 || next >= picked.rows.length) {
      current.saveStatus = DP.t(delta < 0 ? 'node.shotFirstShot' : 'node.shotLastShot')
      render()
      return
    }
    var target = picked.rows[next]
    store('episode', target.episode.index)
    store('beat', target.beat.index)
    seedFromBeat(target)
    current.context = null
    current.loadedFor = ''
    current.contextTried = ''
    current.contextError = ''
    current.saveStatus = ''
    current.saveError = ''
    current.mediaError = ''
    render()
  }

  function generate(kind) {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.mediaError = DP.t('node.shotNeedProject')
      render()
      return
    }
    var picked = selectedRow(project)
    if (!picked) {
      current.mediaError = DP.t('node.shotEmpty')
      render()
      return
    }
    if (current.polling) return
    ensureRowFields(project, picked.row)
    var isFrames = kind === 'frames'
    var prompt = configValue(isFrames ? 'imagePrompt' : 'videoPrompt').trim()
    var model = configValue(isFrames ? 'imageModel' : 'videoModel').trim()
    var params = {}
    if (prompt) params.prompt = prompt
    if (model) params[isFrames ? 'imageModel' : 'videoModel'] = model
    // 首帧按图片尺寸生成，分辨率只对视频生效；视频永远提交确定的 720p / 1080p。
    if (!isFrames) params.resolution = videoResolution()
    var body = {
      projectId: project.id,
      kind: kind,
      episode: picked.row.episode.index,
      force: true
    }
    if (Object.keys(params).length) body.params = params
    current.mediaError = ''
    current.job = null
    current.polling = true
    render()
    DP.api('/media', body).then(function (data) {
      var job = data && data.job
      if (!job || !job.id) throw new Error(DP.t('node.shotJobMissing'))
      startJobPoll(job.id, kind, project.id)
      render()
    }).catch(function (error) {
      current.polling = false
      current.mediaError = messageOf(error)
      render()
    })
  }

  function body() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    var rows = beatRows(project)
    if (!project || !rows.length) {
      return '<div class="cv-preview">' + DP.esc(DP.t('node.shotEmpty')) + '</div>' +
        '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.shotEmptyHint')) + '</div>'
    }
    if (current.projectId !== project.id) {
      current.projectId = project.id
      current.context = null
      current.loadedFor = ''
      current.contextTried = ''
      current.contextError = ''
      current.saveStatus = ''
      current.saveError = ''
      current.mediaError = ''
      current.job = null
      current.polling = false
      current.pollId += 1
    }
    var picked = selectedRow(project)
    var row = picked.row
    var beat = row.beat
    var key = project.id + ':' + row.episode.index + ':' + beat.index
    if (!current.loading && current.contextTried !== key) loadContext(false)
    var context = contextFor(project, row)

    var dialogue = context ? context.dialogue : beat.dialogue
    var narration = context ? context.narration : beat.narration
    var scene = context ? context.scene : beat.scene
    var timeOfDay = context ? context.timeOfDay : ''
    var title = (beat.title || (context && context.title) || '')
    var frame = beat.frameFile || ''
    var video = beat.videoFile || ''
    var lines = (dialogue || []).slice(0, 3).map(function (line) {
      var speaker = line && line.speaker ? line.speaker + '：' : ''
      return DP.esc(speaker + (line && line.text ? line.text : ''))
    }).filter(Boolean)

    var head = '<div class="line"><span class="big">' +
      DP.esc('E' + row.episode.index + ' · Beat ' + beat.index + (title ? ' · ' + title : '')) + '</span><span>' +
      '<button class="btn small" data-act="node:' + NODE + ':prev">' + DP.esc(DP.t('node.shotPrev')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':next">' + DP.esc(DP.t('node.shotNext')) + '</button>' +
      '</span></div>'

    var info = '<div class="cv-preview is-text" style="padding:8px;min-height:0">' +
      lineHtml('node.shotScene', scene) +
      lineHtml('node.shotTime', timeOfDay) +
      (lines.length
        ? '<div class="line"><span>' + DP.esc(DP.t('node.shotDialogue')) + '</span><span></span></div>' +
          '<div class="muted is-sm" style="line-height:1.5">' + lines.join('<br/>') + '</div>'
        : lineHtml('node.shotDialogue', '')) +
      lineHtml('node.shotNarration', narration) +
      lineHtml('node.shotAction', beat.action || '') +
      (frame
        ? '<img src="' + DP.esc(DP.mediaUrl(project.id, frame)) + '" alt="" class="cv-frame-sm" />'
        : lineHtml('node.shotFrame', '')) +
      lineHtml('node.shotVideo', video ? DP.t('node.shotVideoReady') : DP.t('node.shotVideoEmpty')) +
      '</div>'

    var prompts = '<div class="muted is-sm" title="' + DP.esc(DP.t('node.shotPromptScope')) + '">' +
      DP.esc(DP.t('node.shotImagePrompt')) + '</div>' +
      '<textarea data-node-config="' + NODE + '" data-key="imagePrompt" rows="2" style="min-height:46px" placeholder="' +
      DP.esc(beat.imagePrompt || '') + '">' + DP.esc(configValue('imagePrompt')) + '</textarea>' +
      '<div class="muted is-sm" title="' + DP.esc(DP.t('node.shotPromptScope')) + '">' +
      DP.esc(DP.t('node.shotVideoPrompt')) + '</div>' +
      '<textarea data-node-config="' + NODE + '" data-key="videoPrompt" rows="2" style="min-height:46px" placeholder="' +
      DP.esc(beat.videoPrompt || '') + '">' + DP.esc(configValue('videoPrompt')) + '</textarea>'

    var resolution = videoResolution()
    var resolutionHtml = '<select data-node-config="' + NODE + '" data-key="resolution" title="' +
      DP.esc(DP.t('node.shotResolution')) + '" class="cv-control" style="flex:0 0 84px">' +
      '<option value="720p"' + (resolution === '720p' ? ' selected' : '') + '>720P</option>' +
      '<option value="1080p"' + (resolution === '1080p' ? ' selected' : '') + '>1080P</option>' +
      '</select>'
    var controls = '<div style="display:flex;gap:6px">' +
      modelSelect('imageModel', 'image', 'node.shotImageModel') +
      modelSelect('videoModel', 'video', 'node.shotVideoModel') + resolutionHtml +
      '</div>'

    var busy = current.saving || current.polling
    var note = current.saveError || current.mediaError || current.saveStatus ||
      (current.polling ? (jobText(current.job) || DP.t('node.shotGenerating')) : '') ||
      (current.loading ? DP.t('node.shotLoading') : '') ||
      (current.readOnly ? DP.t('node.shotWriteBackPending') : '') ||
      current.contextError
    var tone = current.saveError || current.mediaError ? ' cv-hint-error' : ''

    var actions = '<div class="actions">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':save"' + (busy ? ' disabled' : '') + '>' +
      DP.esc(DP.t(current.saving ? 'node.shotSaving' : 'node.shotSave')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':frames"' + (busy ? ' disabled' : '') + '>' +
      DP.esc(DP.t('node.shotFrames')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':videos"' + (busy ? ' disabled' : '') + '>' +
      DP.esc(DP.t('node.shotVideos')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':reload"' + (busy ? ' disabled' : '') + '>' +
      DP.esc(DP.t('node.shotReload')) + '</button>' +
      '</div>'

    return head + info + prompts + controls + actions +
      (note ? '<div class="cv-hint is-sm' + tone + '" title="' + DP.esc(note) + '">' +
        DP.esc(note) + '</div>' : '')
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.shot',
      icon: NODE,
      x: 320,
      y: 1320,
      w: 560,
      h: 520,
      surface: 'panel',
      order: 96
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9v10H4z"/><path d="m13 9 7-3v12l-7-3z"/><circle cx="8.5" cy="12" r="1.6"/></svg>',
    body: body,
    fields: [
      { key: 'episode', type: 'number', label: 'node.shotEpisode', min: 1, max: 500 },
      { key: 'beat', type: 'number', label: 'node.shotIndex', min: 1, max: 500, note: 'node.shotSelectorHint' },
      { key: 'scene', type: 'text', label: 'node.shotScene' },
      { key: 'narration', type: 'textarea', label: 'node.shotNarration' },
      { key: 'dialogue', type: 'textarea', label: 'node.shotDialogue', note: 'node.shotDialogueHint' },
      { key: 'imagePrompt', type: 'textarea', label: 'node.shotImagePrompt' },
      { key: 'videoPrompt', type: 'textarea', label: 'node.shotVideoPrompt' },
      { key: 'imageModel', type: 'model', modelKind: 'image', label: 'node.shotImageModel' },
      { key: 'videoModel', type: 'model', modelKind: 'video', label: 'node.shotVideoModel' },
      {
        key: 'resolution', type: 'choice', label: 'node.shotResolution',
        options: [{ value: '720p', text: '720P' }, { value: '1080p', text: '1080P' }]
      }
    ],
    actions: {
      prev: function () { step(-1) },
      next: function () { step(1) },
      save: save,
      frames: function () { generate('frames') },
      videos: function () { generate('videos') },
      reload: function () { loadContext(true) }
    },
    locales: {
      zh: {
        'node.shot': '镜头',
        'node.shotEpisode': '集数',
        'node.shotIndex': 'Beat 序号',
        'node.shotSelectorHint': '上一镜 / 下一镜会同步更新这里',
        'node.shotScene': '场景',
        'node.shotTime': '时间',
        'node.shotDialogue': '台词',
        'node.shotNarration': '旁白',
        'node.shotAction': '画面描述',
        'node.shotFrame': '首帧',
        'node.shotVideo': '视频状态',
        'node.shotImagePrompt': '提示词覆盖（图片）',
        'node.shotVideoPrompt': '提示词覆盖（视频）',
        'node.shotImageModel': '图片模型',
        'node.shotVideoModel': '视频模型',
        'node.shotResolution': '分辨率（视频）',
        'node.shotResolutionDefault': '默认',
        'node.shotNone': '—',
        'node.shotPrev': '上一镜',
        'node.shotNext': '下一镜',
        'node.shotSave': '保存文案',
        'node.shotSaving': '保存中…',
        'node.shotFrames': '生成首帧',
        'node.shotVideos': '生成视频',
        'node.shotReload': '读取',
        'node.shotEmpty': '还没有分镜，先去剧本节点',
        'node.shotEmptyHint': '剧本节点生成分集与 Beat 后，这里才能读取镜头上下文',
        'node.shotNeedProject': '先选择一个项目',
        'node.shotNoContext': '响应里没有 beatContext',
        'node.shotWriteBackPending': '写回待接入：仅保存节点配置，未写回 Beat',
        'node.shotSaved': '已写回该 Beat',
        'node.shotGenerating': '生成中…',
        'node.shotLoading': '读取镜头上下文…',
        'node.shotVideoReady': '已生成',
        'node.shotVideoEmpty': '未生成',
        'node.shotFirstShot': '已经是第一镜',
        'node.shotLastShot': '已经是最后一镜',
        'node.shotJobFailed': '失败：{error}',
        'node.shotJobMissing': '响应里没有任务',
        'node.shotPollTimeout': '轮询超时，请重试',
        'node.shotDialogueHint': '每行一句，格式「角色：台词」',
        'node.shotPromptScope': '提示词覆盖只用于本次生成；接口按集生成，本镜包含在内'
      },
      en: {
        'node.shot': 'Shot',
        'node.shotEpisode': 'Episode',
        'node.shotIndex': 'Beat number',
        'node.shotSelectorHint': 'Prev / next shot updates these fields',
        'node.shotScene': 'Scene',
        'node.shotTime': 'Time',
        'node.shotDialogue': 'Dialogue',
        'node.shotNarration': 'Narration',
        'node.shotAction': 'Action',
        'node.shotFrame': 'First frame',
        'node.shotVideo': 'Video',
        'node.shotImagePrompt': 'Image prompt override',
        'node.shotVideoPrompt': 'Video prompt override',
        'node.shotImageModel': 'Image model',
        'node.shotVideoModel': 'Video model',
        'node.shotResolution': 'Resolution (video)',
        'node.shotResolutionDefault': 'Default',
        'node.shotNone': '—',
        'node.shotPrev': 'Prev',
        'node.shotNext': 'Next',
        'node.shotSave': 'Save copy',
        'node.shotSaving': 'Saving…',
        'node.shotFrames': 'Generate frames',
        'node.shotVideos': 'Generate videos',
        'node.shotReload': 'Load',
        'node.shotEmpty': 'No shots yet — start from the script node',
        'node.shotEmptyHint': 'Shots appear after the script node plans episodes and beats',
        'node.shotNeedProject': 'Select a project first',
        'node.shotNoContext': 'Response has no beatContext',
        'node.shotWriteBackPending': 'Write-back pending: node config saved, beat not updated',
        'node.shotSaved': 'Written back to the beat',
        'node.shotGenerating': 'Generating…',
        'node.shotLoading': 'Loading shot context…',
        'node.shotVideoReady': 'Ready',
        'node.shotVideoEmpty': 'Not generated',
        'node.shotFirstShot': 'Already the first shot',
        'node.shotLastShot': 'Already the last shot',
        'node.shotJobFailed': 'Failed: {error}',
        'node.shotJobMissing': 'Response has no job',
        'node.shotPollTimeout': 'Polling timed out; please retry',
        'node.shotDialogueHint': 'One line per speech: "Speaker: line"',
        'node.shotPromptScope': 'Overrides apply to this run; the pipeline works per episode and includes this shot'
      }
    }
  })
})()
