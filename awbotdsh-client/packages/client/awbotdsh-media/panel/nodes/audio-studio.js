/**
 * 「音频工坊」节点——复用原生工具页的四条音频工具链（音乐生成 / 声线克隆 / 视频配音 / 动态字幕）。
 *
 * 只依赖 `DP.registerNode`、工具目录与任务接口：
 *   GET  /tools/catalog  工具清单与该工具的字段（以服务端执行器声明为准）
 *   GET  /tools/models   模型目录与默认值
 *   POST /tools/submit   提交任务
 *   GET  /tools/task     轮询单个任务
 *   POST /tools/upload   上传源视频 / 参考音频
 *   POST /api/drama/beats/patch  把音频结果写回某个 Beat 的 audioFile
 *
 * 生成结果默认是独立产物；用户填好集 / Beat 后点「设为分集配音」，
 * 用批量写回接口把项目内相对路径写进该 Beat。没有项目、任务未完成、
 * 产物不在当前项目或没有音频文件时按钮禁用并说明原因，不做假写回。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'audio-studio'
  /** 与 src/toolbox/spec.ts 对齐的音色工坊工具；目录里没有的 kind 不展示。 */
  var TOOL_KINDS = ['music-create', 'voice-clone', 'video-dubbing', 'dynamic-captions']
  var TOOLS_WORKSPACE = '__tools__'
  var POLL_MS = 1500
  var MAX_RESULT_FILES = 3
  var MEDIA_EXT = /\.(mp3|wav|opus|aac|flac|m4a|mp4|mov|webm|ogg)(?:[?#].*)?$/i
  /** 只有这些扩展名能作为分集配音写回 audioFile。 */
  var AUDIO_EXT = /\.(mp3|wav|opus|aac|flac|m4a|ogg)$/i
  /** 当前任务的轮询控制器：换任务时先停旧循环。 */
  var audioPoller = null

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.audioStudio
    if (!current || typeof current !== 'object') {
      current = state.audioStudio = {
        catalog: null,
        catalogAt: 0,
        catalogLoading: false,
        catalogTried: false,
        catalogError: '',
        models: null,
        modelsLoading: false,
        modelsTried: false,
        modelsError: '',
        taskId: '',
        task: null,
        polling: false,
        pollId: 0,
        submitting: false,
        uploading: '',
        dubbing: false,
        dubNote: '',
        error: '',
        status: ''
      }
    }
    return current
  }

  function configBag() {
    var configs = DP.state.configs || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function rawValue(key) {
    return configBag()[key]
  }

  function textValue(key) {
    var value = rawValue(key)
    return value === undefined || value === null ? '' : String(value)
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

  function fieldKey(kind, key) {
    return kind + '.' + key
  }

  function projectFor() {
    return DP.state.currentId || TOOLS_WORKSPACE
  }

  /** 目录里的文案是 {zh,en}，按当前界面语言取一条。 */
  function labelOf(label) {
    if (!label) return ''
    if (typeof label === 'string') return label
    var lang = DP.locale === 'en' ? 'en' : 'zh'
    return label[lang] || label.zh || label.en || ''
  }

  function loadCatalog(force) {
    var current = nodeState()
    if (current.catalogLoading) return
    if (!force && current.catalogTried && (current.catalog || current.catalogError)) return
    current.catalogLoading = true
    current.catalogTried = true
    current.catalogError = ''
    DP.api('/tools/catalog').then(function (data) {
      current.catalogLoading = false
      var tools = data && Array.isArray(data.tools) ? data.tools : []
      current.catalog = tools.filter(function (tool) {
        return tool && TOOL_KINDS.indexOf(tool.kind) >= 0
      })
      current.catalogAt = Date.now()
      render()
    }).catch(function (error) {
      current.catalogLoading = false
      current.catalogError = messageOf(error)
      render()
    })
  }

  function loadModels(force) {
    var current = nodeState()
    if (current.modelsLoading) return
    if (!force && current.modelsTried) return
    current.modelsLoading = true
    current.modelsTried = true
    current.modelsError = ''
    DP.api('/tools/models').then(function (data) {
      current.modelsLoading = false
      current.models = data && typeof data === 'object' ? data : null
      render()
    }).catch(function (error) {
      current.modelsLoading = false
      current.modelsError = messageOf(error)
      render()
    })
  }

  /** 已注册执行器的工具才可用；接口缺失或执行器未接入的 kind 直接不展示。 */
  function availableTools() {
    var tools = nodeState().catalog || []
    return tools.filter(function (tool) {
      return tool && typeof tool.kind === 'string' && tool.available !== false
    })
  }

  function activeKind(tools) {
    var tools0 = tools || availableTools()
    if (!tools0.length) return ''
    var saved = textValue('tool')
    for (var i = 0; i < tools0.length; i += 1) {
      if (tools0[i].kind === saved) return saved
    }
    return tools0[0].kind
  }

  function activeTool() {
    var tools = availableTools()
    var kind = activeKind(tools)
    for (var i = 0; i < tools.length; i += 1) {
      if (tools[i].kind === kind) return tools[i]
    }
    return null
  }

  function fieldsOf(tool) {
    return tool && Array.isArray(tool.fields) ? tool.fields.filter(function (field) {
      return field && typeof field.key === 'string' && field.type !== 'box' && field.type !== 'section'
    }) : []
  }

  function modelRows(kind) {
    var models = nodeState().models
    var rows = models && Array.isArray(models[kind]) ? models[kind] : []
    if (!rows.length && typeof DP.mediaModelIds === 'function' && (kind === 'image' || kind === 'video' || kind === 'audio')) {
      rows = DP.mediaModelIds(kind).map(function (id) { return { id: id } })
    }
    var fallback = models && models.defaults && typeof models.defaults[kind] === 'string' ? models.defaults[kind] : ''
    if (fallback && !rows.some(function (row) { return row && row.id === fallback })) {
      rows = [{ id: fallback }].concat(rows)
    }
    return { rows: rows, fallback: fallback }
  }

  /** 表单当前值：用户填过就用配置，否则用字段默认值；模型字段回落到目录默认模型。 */
  function effective(kind, field) {
    var key = fieldKey(kind, field.key)
    var bag = configBag()
    if (Object.prototype.hasOwnProperty.call(bag, key)) {
      var saved = bag[key]
      return saved === null ? undefined : saved
    }
    if (field.type === 'model') {
      var modelKind = field.modelKind === 'text' ? 'text' : field.modelKind
      return modelKind ? modelRows(modelKind).fallback : ''
    }
    return field.defaultValue
  }

  function effectiveText(kind, field) {
    var value = effective(kind, field)
    return value === undefined || value === null ? '' : String(value)
  }

  /** when 条件与工具页一致：equals 或 in 命中才展示。 */
  function fieldVisible(kind, field) {
    var condition = field.when
    if (!condition || typeof condition !== 'object') return true
    var source = null
    var fields = fieldsOf(activeTool())
    for (var i = 0; i < fields.length; i += 1) {
      if (fields[i].key === condition.key) { source = fields[i]; break }
    }
    if (!source) return true
    var value = effective(kind, source)
    if (Object.prototype.hasOwnProperty.call(condition, 'equals')) return value === condition.equals
    return Array.isArray(condition.in) && condition.in.indexOf(value) >= 0
  }

  function asFiles(value) {
    var rows = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
    return rows.filter(function (row) {
      return row && typeof row === 'object' && typeof row.relative === 'string' && row.relative
    }).map(function (row) {
      return {
        relative: row.relative,
        name: typeof row.name === 'string' && row.name ? row.name : row.relative.split('/').pop(),
        url: typeof row.url === 'string' ? row.url : '',
        bytes: typeof row.bytes === 'number' ? row.bytes : 0
      }
    })
  }

  function acceptOf(accept) {
    if (accept === 'image') return 'image/*'
    if (accept === 'video') return 'video/*'
    if (accept === 'audio') return 'audio/*'
    if (accept === 'video-or-image') return 'video/*,image/*'
    return ''
  }

  function optionRows(kind, field) {
    var current = effectiveText(kind, field)
    var html = ''
    if (field.type === 'model') {
      html += '<option value=""' + (current === '' ? ' selected' : '') + '>' + DP.esc(DP.t('node.audioModelFollow')) + '</option>'
      modelRows(field.modelKind).rows.forEach(function (row) {
        if (!row || typeof row.id !== 'string' || !row.id) return
        var name = typeof row.name === 'string' && row.name ? row.name : row.id
        html += '<option value="' + DP.esc(row.id) + '"' + (row.id === current ? ' selected' : '') + '>' + DP.esc(name) + '</option>'
      })
      return html
    }
    var options = Array.isArray(field.options) ? field.options : []
    var entries = options.map(function (option) {
      if (option && typeof option === 'object') {
        return { value: String(option.value), text: labelOf(option.label) || String(option.value) }
      }
      return { value: String(option), text: String(option) }
    })
    var values = entries.map(function (entry) { return entry.value })
    if (field.defaultValue !== undefined && field.defaultValue !== null && values.indexOf(String(field.defaultValue)) < 0) {
      entries = [{ value: String(field.defaultValue), text: String(field.defaultValue) }].concat(entries)
      values = [String(field.defaultValue)].concat(values)
    }
    // 未填写时按字段默认值展示，避免下拉看起来空着。
    var selected = current
    if (!selected && field.defaultValue !== undefined && field.defaultValue !== null) selected = String(field.defaultValue)
    if (!selected && values.length) selected = values[0]
    entries.forEach(function (entry) {
      html += '<option value="' + DP.esc(entry.value) + '"' + (entry.value === selected ? ' selected' : '') + '>' +
        DP.esc(entry.text) + '</option>'
    })
    return html
  }

  function fieldHtml(kind, field) {
    var key = fieldKey(kind, field.key)
    var label = '<div class="muted is-sm" title="' + DP.esc(labelOf(field.hint)) + '">' +
      DP.esc(labelOf(field.label) || field.key) + '</div>'
    var value = effective(kind, field)
    var text = effectiveText(kind, field)
    var control = ''
    if (field.type === 'textarea') {
      var placeholder = labelOf(field.placeholder)
      control = '<textarea data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" rows="2" style="min-height:52px"' +
        (placeholder ? ' placeholder="' + DP.esc(placeholder) + '"' : '') + '>' + DP.esc(text) + '</textarea>'
    } else if (field.type === 'select' || field.type === 'model') {
      var catalogError = field.type === 'model' ? nodeState().modelsError : ''
      control = '<select data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" class="cv-control is-fill"' +
        (catalogError ? ' title="' + DP.esc(catalogError) + '"' : '') + '>' + optionRows(kind, field) + '</select>'
    } else if (field.type === 'number') {
      control = '<input type="number" data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" value="' + DP.esc(text) + '"' +
        (field.min === undefined ? '' : ' min="' + DP.esc(field.min) + '"') +
        (field.max === undefined ? '' : ' max="' + DP.esc(field.max) + '"') +
        ' class="cv-control is-fill" />'
    } else if (field.type === 'switch') {
      var on = value === true || value === 'on' || value === 'true'
      control = '<button class="btn small' + (on ? ' primary' : '') + '" data-act="node:' + NODE + ':switch" data-tool="' +
        DP.esc(kind) + '" data-field="' + DP.esc(field.key) + '">' +
        DP.esc(DP.t(on ? 'node.audioSwitchOn' : 'node.audioSwitchOff')) + '</button>'
    } else if (field.type === 'upload') {
      var files = asFiles(value)
      var names = files.map(function (file) { return DP.esc(file.name) }).join('、')
      control = '<div class="line"><span class="muted is-sm">' + DP.esc(names || DP.t('node.audioNoFile')) + '</span>' +
        '<button class="btn small" data-act="node:' + NODE + ':upload" data-tool="' + DP.esc(kind) + '" data-field="' +
        DP.esc(field.key) + '">' + DP.esc(DP.t(nodeState().uploading === field.key ? 'node.audioUploading' : 'node.audioPickFile')) +
        '</button></div>'
      return label + control
    } else {
      var hint = labelOf(field.placeholder)
      control = '<input type="text" data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" value="' + DP.esc(text) + '"' +
        (hint ? ' placeholder="' + DP.esc(hint) + '"' : '') + ' class="cv-control is-fill" />'
    }
    return label + control
  }

  function mediaUrlOf(file, projectId) {
    if (file && typeof file.url === 'string' && file.url) return file.url
    if (file && typeof file.relative === 'string' && file.relative && DP.mediaUrl) return DP.mediaUrl(projectId, file.relative)
    return ''
  }

  /** 结果里可能嵌套单文件、文件数组或多阶段记录：深度有限地收集媒体地址。 */
  function collectMedia(value, out, depth) {
    if (!value || typeof value !== 'object' || depth > 4 || out.length >= MAX_RESULT_FILES) return out
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length && out.length < MAX_RESULT_FILES; i += 1) collectMedia(value[i], out, depth + 1)
      return out
    }
    var url = typeof value.url === 'string' ? value.url : ''
    var relative = typeof value.relative === 'string' ? value.relative : ''
    if ((url && MEDIA_EXT.test(url)) || (relative && MEDIA_EXT.test(relative))) {
      out.push({ url: url, relative: relative, name: typeof value.name === 'string' ? value.name : '' })
      return out
    }
    var keys = Object.keys(value)
    for (var k = 0; k < keys.length && out.length < MAX_RESULT_FILES; k += 1) {
      collectMedia(value[keys[k]], out, depth + 1)
    }
    return out
  }

  function resultHtml(task, kind) {
    if (!task || task.status !== 'done' || task.kind !== kind) return ''
    var files = collectMedia(task.result, [], 0)
    if (!files.length) return '<div class="cv-hint" title="' + DP.esc(DP.t('node.audioNoAudio')) + '">' + DP.esc(DP.t('node.audioNoAudio')) + '</div>'
    var projectId = task.projectId || projectFor()
    return '<div class="muted is-sm">' + DP.esc(DP.t('node.audioResult')) + '</div>' + files.map(function (file) {
      var src = mediaUrlOf(file, projectId)
      if (!src) return ''
      var isVideo = /\.(mp4|mov|webm|ogg)$/i.test(src)
      return isVideo
        ? '<video src="' + DP.esc(src) + '" controls playsinline preload="metadata" class="cv-video-sm"></video>'
        : '<audio src="' + DP.esc(src) + '" controls preload="none" class="cv-audio"></audio>'
    }).join('')
  }

  /* ── 写回：设为分集配音 ─────────────────────────────────── */

  /** 结果里第一个项目内相对路径的音频文件；视频（如动态字幕）不能当配音写回。 */
  function dubCandidate(task) {
    if (!task || task.status !== 'done') return null
    var files = collectMedia(task.result, [], 0)
    for (var i = 0; i < files.length; i += 1) {
      var rel = files[i] && typeof files[i].relative === 'string' ? files[i].relative : ''
      if (!rel || !AUDIO_EXT.test(rel)) continue
      if (/^\//.test(rel) || /^[a-zA-Z]:[\\/]/.test(rel)) continue
      return files[i]
    }
    return null
  }

  /** 集 / Beat 序号（可手填）；不合法时报可操作错误。 */
  function dubTarget() {
    var episode = Number(textValue('dub.episode') || 1)
    var beat = Number(textValue('dub.beat') || 1)
    if (!isFinite(episode) || episode < 1 || episode % 1 !== 0) {
      throw new Error(DP.t('node.audioDubInvalid', { field: DP.t('node.audioDubEpisode') }))
    }
    if (!isFinite(beat) || beat < 1 || beat % 1 !== 0) {
      throw new Error(DP.t('node.audioDubInvalid', { field: DP.t('node.audioDubBeat') }))
    }
    return { episode: Math.round(episode), beat: Math.round(beat) }
  }

  /** 写回按钮不可用的原因；空串表示可写回。 */
  function dubBlockedReason(project, task) {
    if (!project) return DP.t('node.audioDubNeedProject')
    if (!task) return DP.t('node.audioDubNeedTask')
    if (task.status !== 'done') return DP.t('node.audioDubNeedDone')
    if (task.projectId && task.projectId !== project.id) return DP.t('node.audioDubOtherProject')
    if (!dubCandidate(task)) return DP.t('node.audioDubNoAudio')
    return ''
  }

  /** 把结果音频写进所选 Beat 的 audioFile；只改这一条 Beat。 */
  function dubAudio() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (current.dubbing) return Promise.resolve()
    var task = current.task
    var blocked = dubBlockedReason(project, task)
    if (blocked) {
      current.error = blocked
      current.dubNote = ''
      render()
      return Promise.resolve()
    }
    var target
    try {
      target = dubTarget()
    } catch (error) {
      current.error = messageOf(error)
      current.dubNote = ''
      render()
      return Promise.resolve()
    }
    var file = dubCandidate(task)
    current.dubbing = true
    current.error = ''
    current.dubNote = ''
    render()
    return DP.api('/beats/patch', {
      projectId: project.id,
      patches: [{ episode: target.episode, beat: target.beat, fields: { audioFile: file.relative } }]
    }).then(function () {
      current.dubbing = false
      current.dubNote = DP.t('node.audioDubDone', { episode: target.episode, beat: target.beat })
      render()
    }).catch(function (error) {
      current.dubbing = false
      current.error = messageOf(error)
      render()
    })
  }

  /** 写回行：集 / Beat 输入 + 按钮；不可用时按钮禁用并展示原因。 */
  function dubHtml(project, task) {
    var current = nodeState()
    var episode = textValue('dub.episode') || '1'
    var beat = textValue('dub.beat') || '1'
    var blocked = dubBlockedReason(project, task)
    var note = current.error || current.dubNote || blocked
    var tone = current.error || blocked ? ' cv-hint-error' : ''
    return '<div class="actions" title="' + DP.esc(DP.t('node.audioDubHint')) + '">' +
      '<span class="muted is-sm">' + DP.esc(DP.t('node.audioDubTarget')) + '</span>' +
      '<input type="number" min="1" step="1" class="cv-control" style="width:64px;height:24px" data-node-config="' + NODE +
      '" data-key="dub.episode" value="' + DP.esc(episode) + '" title="' + DP.esc(DP.t('node.audioDubEpisode')) + '" />' +
      '<input type="number" min="1" step="1" class="cv-control" style="width:64px;height:24px" data-node-config="' + NODE +
      '" data-key="dub.beat" value="' + DP.esc(beat) + '" title="' + DP.esc(DP.t('node.audioDubBeat')) + '" />' +
      '<button class="btn small" data-act="node:' + NODE + ':dub"' + (current.dubbing || blocked ? ' disabled' : '') +
      ' title="' + DP.esc(blocked || DP.t('node.audioDubHint')) + '">' +
      DP.esc(DP.t(current.dubbing ? 'node.audioDubbing' : 'node.audioDub')) + '</button>' +
      '</div>' +
      (note ? '<div class="cv-hint is-sm' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  function taskText(task) {
    if (!task) return ''
    var progress = task.progress && typeof task.progress === 'object' ? task.progress : null
    if (task.status === 'done') return DP.t('node.audioDone')
    if (task.status === 'failed') return DP.t('node.audioFailed', { error: DP.runtimeText(task.error || '') })
    if (task.status === 'cancelled') return DP.t('node.audioCancelled')
    if (progress && progress.label) {
      return progress.label + (progress.total ? ' ' + progress.done + '/' + progress.total : '')
    }
    return DP.t(task.status === 'queued' ? 'node.audioQueued' : 'node.audioRunning')
  }

  /** 提交后自己盯住任务；页面重绘不重启轮询，只有新提交会换 token。 */
  function startPoll(taskId) {
    var current = nodeState()
    current.taskId = taskId || ''
    current.pollId += 1
    var token = current.pollId
    if (audioPoller) {
      audioPoller.stop()
      audioPoller = null
    }
    if (!taskId) {
      current.polling = false
      return
    }
    current.polling = true
    audioPoller = DP.pollToolTask(taskId, {
      delay: 0,
      interval: POLL_MS,
      shouldStop: function () { return current.pollId !== token },
      onTask: function (task) {
        current.task = task
        if (DP.toolTaskActive(task)) render()
      },
      onDone: function (task) {
        current.task = task
        current.polling = false
        render()
      },
      onMissing: function () {
        current.polling = false
        current.error = DP.t('node.audioTaskMissing')
        render()
      },
      onError: function (error) {
        current.polling = false
        current.error = messageOf(error)
        render()
      },
      retryOnError: false
    })
  }

  function submit() {
    var current = nodeState()
    if (current.submitting || current.polling) return
    var tool = activeTool()
    if (!tool) {
      current.error = DP.t('node.audioNoTools')
      render()
      return
    }
    var input
    try {
      input = buildInput(tool)
    } catch (error) {
      current.error = messageOf(error)
      render()
      return
    }
    current.submitting = true
    current.error = ''
    current.status = ''
    render()
    DP.submitTool(tool.kind, input, projectFor()).then(function (data) {
      current.submitting = false
      var task = data && data.task
      if (!task || !task.id) throw new Error(DP.t('node.audioTaskMissing'))
      current.task = task
      startPoll(task.id)
      render()
    }).catch(function (error) {
      current.submitting = false
      current.error = messageOf(error)
      render()
    })
  }

  function buildInput(tool) {
    var input = {}
    var fields = fieldsOf(tool)
    fields.forEach(function (field) {
      if (!fieldVisible(tool.kind, field)) return
      var value = effective(tool.kind, field)
      if (field.type === 'model') {
        var model = value === undefined || value === null ? '' : String(value).trim()
        // 模型目录还没读到时不下结论，交给执行器按自己的规则报错。
        if (!model && field.required !== false && nodeState().models) {
          throw new Error(DP.t('node.audioModelRequired', { field: labelOf(field.label) || field.key }))
        }
        if (model) input[field.key] = model
        return
      }
      if (field.type === 'switch') {
        input[field.key] = value === true || value === 'on' || value === 'true'
        return
      }
      if (field.type === 'upload') {
        var files = asFiles(value)
        if (files.length) input[field.key] = field.multiple ? files : files[0]
        return
      }
      if (value === undefined || value === null || value === '') return
      if (field.type === 'number') {
        var parsed = Number(value)
        if (isFinite(parsed)) input[field.key] = parsed
        return
      }
      input[field.key] = typeof value === 'string' ? value : String(value)
    })
    return input
  }

  function pickUpload(kind, field) {
    if (!field || typeof document === 'undefined') return
    var input = document.createElement('input')
    input.type = 'file'
    input.accept = acceptOf(field.accept)
    if (field.multiple) input.multiple = true
    input.style.display = 'none'
    input.addEventListener('change', function () {
      var files = input.files
      if (files && files.length) uploadFiles(kind, field, files)
      if (input.parentNode) input.parentNode.removeChild(input)
    })
    ;(document.body || document.head).appendChild(input)
    input.click()
  }

  function uploadFiles(kind, field, files) {
    var current = nodeState()
    var projectId = projectFor()
    var limit = field.maxFiles ? Number(field.maxFiles) : (field.multiple ? 60 : 1)
    var list = Array.prototype.slice.call(files).slice(0, Math.max(1, limit))
    current.uploading = field.key
    current.error = ''
    render()
    Promise.all(list.map(function (file) {
      return DP.upload('/tools/upload', file, {
        name: file.name,
        query: 'projectId=' + encodeURIComponent(projectId),
        contentType: 'application/octet-stream'
      })
    })).then(function (uploaded) {
      current.uploading = ''
      var key = fieldKey(kind, field.key)
      var rows = field.multiple ? asFiles(rawValue(key)).concat(uploaded) : uploaded.slice(0, 1)
      store(key, rows)
      render()
    }).catch(function (error) {
      current.uploading = ''
      current.error = messageOf(error)
      render()
    })
  }

  function body() {
    var current = nodeState()
    if (!current.catalogTried && !current.catalogLoading) loadCatalog(false)
    var tools = availableTools()
    var kind = activeKind(tools)
    var tool = activeTool()
    if (tool) loadModels(false)

    if (current.catalogLoading && !current.catalog) {
      return '<div class="cv-preview">' + DP.esc(DP.t('node.audioLoading')) + '</div>'
    }
    if (!tools.length) {
      var reason = current.catalogError
        ? DP.t('node.audioCatalogFailed', { error: current.catalogError })
        : DP.t('node.audioNoTools')
      return '<div class="cv-preview">' + DP.esc(reason) + '</div>' +
        '<div class="actions"><button class="btn small" data-act="node:' + NODE + ':reload">' +
        DP.esc(DP.t('node.audioRetry')) + '</button></div>'
    }

    var tabs = tools.map(function (item) {
      return '<button class="btn small' + (item.kind === kind ? ' primary' : '') + '" data-act="node:' + NODE +
        ':tool" data-tool="' + DP.esc(item.kind) + '">' + DP.esc(labelOf(item.title)) + '</button>'
    }).join('')

    var fields = fieldsOf(tool)
    var form = ''
    if (fields.length) {
      form = fields.filter(function (field) { return fieldVisible(kind, field) }).map(function (field) {
        return fieldHtml(kind, field)
      }).join('')
    }
    if (!form) form = '<div class="muted is-sm">' + DP.esc(DP.t('node.audioNoFields')) + '</div>'

    var polling = current.polling || current.submitting
    var task = current.task && current.task.kind === kind ? current.task : null
    var note = current.error || (task ? taskText(task) : '') || current.status
    var tone = current.error || (task && task.status === 'failed') ? ' cv-hint-error' : ''

    return '<div class="actions">' + tabs + '</div>' +
      '<div class="cv-scroll is-soft cv-stack">' + form + '</div>' +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':run"' + (polling ? ' disabled' : '') + '>' +
      DP.esc(DP.t(polling ? 'node.audioRunning' : 'node.audioRun')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':reload">' + DP.esc(DP.t('node.audioRetry')) + '</button>' +
      '</div>' +
      (note ? '<div class="cv-hint is-sm' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '') +
      resultHtml(task, kind) +
      dubHtml(DP.projectOf ? DP.projectOf() : null, task) +
      '<div class="cv-hint is-sm" title="' + DP.esc(DP.t('node.audioWriteBackNote')) + '">' +
      DP.esc(DP.t('node.audioWriteBackNote')) + '</div>'
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.audioStudio',
      icon: NODE,
      x: 940,
      y: 1320,
      w: 640,
      h: 520,
      surface: 'panel',
      order: 92
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>',
    body: body,
    fields: [],
    actions: {
      tool: function (button) {
        var kind = button && button.getAttribute ? button.getAttribute('data-tool') : ''
        if (!kind) return
        var tools = availableTools()
        var exists = tools.some(function (tool) { return tool.kind === kind })
        if (!exists) return
        store('tool', kind)
        var current = nodeState()
        current.error = ''
        current.status = ''
        render()
      },
      switch: function (button) {
        var kind = button && button.getAttribute ? button.getAttribute('data-tool') : ''
        var field = button && button.getAttribute ? button.getAttribute('data-field') : ''
        if (!kind || !field) return
        var key = fieldKey(kind, field)
        var value = rawValue(key)
        var on = value === true || value === 'on' || value === 'true'
        store(key, on ? '' : 'on')
        render()
      },
      upload: function (button) {
        var kind = button && button.getAttribute ? button.getAttribute('data-tool') : ''
        var fieldKeyName = button && button.getAttribute ? button.getAttribute('data-field') : ''
        var tool = activeTool()
        if (!tool || !fieldKeyName) return
        var fields = fieldsOf(tool)
        var field = null
        for (var i = 0; i < fields.length; i += 1) {
          if (fields[i].key === fieldKeyName) { field = fields[i]; break }
        }
        if (!field || field.type !== 'upload') return
        pickUpload(kind || tool.kind, field)
      },
      reload: function () {
        var current = nodeState()
        current.error = ''
        current.status = ''
        loadCatalog(true)
        loadModels(true)
        if (current.taskId) startPoll(current.taskId)
        render()
      },
      dub: dubAudio,
      run: submit
    },
    locales: {
      zh: {
        'node.audioStudio': '音频工坊',
        'node.audioLoading': '加载工具目录…',
        'node.audioNoTools': '还没有可用的音频工具（工具目录为空，或执行器未接入）',
        'node.audioCatalogFailed': '工具目录读取失败：{error}',
        'node.audioRetry': '重试',
        'node.audioNoFields': '该工具没有可填写的字段',
        'node.audioRun': '执行生成',
        'node.audioRunning': '生成中…',
        'node.audioQueued': '排队中…',
        'node.audioDone': '已完成',
        'node.audioFailed': '失败：{error}',
        'node.audioCancelled': '任务已取消',
        'node.audioTaskMissing': '任务不存在，可能已被清理',
        'node.audioResult': '最近产物',
        'node.audioNoAudio': '任务完成，但没有找到可播放的音频产物',
        'node.audioNoFile': '还没有上传文件',
        'node.audioPickFile': '选择文件',
        'node.audioUploading': '上传中…',
        'node.audioModelFollow': '跟随设置默认',
        'node.audioModelRequired': '请选择{field}',
        'node.audioSwitchOn': '已开启',
        'node.audioSwitchOff': '已关闭',
        'node.audioWriteBackNote': '生成独立音频文件；需要进成片时用「设为分集配音」写回某条 Beat 的 audioFile',
        'node.audioDubTarget': '写回目标（集 / Beat）',
        'node.audioDubEpisode': '集号',
        'node.audioDubBeat': 'Beat 序号',
        'node.audioDub': '设为分集配音',
        'node.audioDubbing': '写回中…',
        'node.audioDubHint': '把本次音频写进所选 Beat 的 audioFile（只改这一条 Beat）',
        'node.audioDubInvalid': '请填写有效的{field}（正整数）',
        'node.audioDubNeedProject': '先选择一个项目，再写回分集配音',
        'node.audioDubNeedTask': '先完成一次音频生成',
        'node.audioDubNeedDone': '任务还没完成，暂时不能写回',
        'node.audioDubOtherProject': '本次产物生成在工具工作区或别的项目，不能写回当前项目；请选中项目后重新生成',
        'node.audioDubNoAudio': '本次任务没有项目内的音频产物，无法写回',
        'node.audioDubDone': '已设为第 {episode} 集第 {beat} 个 Beat 的配音'
      },
      en: {
        'node.audioStudio': 'Audio studio',
        'node.audioLoading': 'Loading tool catalog…',
        'node.audioNoTools': 'No audio tools available (empty catalog or executors not wired)',
        'node.audioCatalogFailed': 'Tool catalog failed: {error}',
        'node.audioRetry': 'Retry',
        'node.audioNoFields': 'This tool has no fillable fields',
        'node.audioRun': 'Generate',
        'node.audioRunning': 'Generating…',
        'node.audioQueued': 'Queued…',
        'node.audioDone': 'Done',
        'node.audioFailed': 'Failed: {error}',
        'node.audioCancelled': 'Task cancelled',
        'node.audioTaskMissing': 'Task not found; it may have been cleaned up',
        'node.audioResult': 'Latest output',
        'node.audioNoAudio': 'Task finished with no playable audio output',
        'node.audioNoFile': 'No file uploaded yet',
        'node.audioPickFile': 'Choose file',
        'node.audioUploading': 'Uploading…',
        'node.audioModelFollow': 'Follow settings default',
        'node.audioModelRequired': '{field} is required',
        'node.audioSwitchOn': 'On',
        'node.audioSwitchOff': 'Off',
        'node.audioWriteBackNote': 'Writes an independent audio file; use "Set as episode dubbing" to write it to a beat\u2019s audioFile',
        'node.audioDubTarget': 'Write-back target (episode / beat)',
        'node.audioDubEpisode': 'Episode',
        'node.audioDubBeat': 'Beat number',
        'node.audioDub': 'Set as episode dubbing',
        'node.audioDubbing': 'Writing back…',
        'node.audioDubHint': 'Write this audio to the selected beat\u2019s audioFile (this beat only)',
        'node.audioDubInvalid': 'Enter a valid {field} (positive integer)',
        'node.audioDubNeedProject': 'Select a project before writing back dubbing',
        'node.audioDubNeedTask': 'Generate audio first',
        'node.audioDubNeedDone': 'The task is not finished yet',
        'node.audioDubOtherProject': 'This output belongs to the tools workspace or another project; regenerate it in this project',
        'node.audioDubNoAudio': 'This task produced no in-project audio to write back',
        'node.audioDubDone': 'Set as dubbing for beat {beat} of episode {episode}'
      }
    }
  })
})()
