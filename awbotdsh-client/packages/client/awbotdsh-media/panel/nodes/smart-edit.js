/**
 * 「智能剪辑」节点：按上游素材类型挑选工具目录里可用的剪辑/修复技能并执行。
 *
 * 只依赖 `DP.registerNode` 与原生工具接口：
 *   GET  /tools/catalog   工具清单与该工具的字段（以服务端执行器声明为准）
 *   GET  /tools/tasks     按项目恢复最近一次任务
 *   POST /tools/submit    提交任务
 *   GET  /tools/task      轮询单个任务
 *   POST /tools/upload    上传源素材 / 参考文件
 *   POST /tools/cancel    取消任务
 *
 * 技能只展示目录里 available 的 kind；素材类型（视频 / 音频 / 图片 / 无）
 * 由选中的源文件决定，没有素材时不给技能。产物是独立文件，写回分集待接入。
 * 轮询、源列表与提示都留在本文件内，不改共享文件。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'smart-edit'
  var POLL_MS = 1500
  var MAX_RESULT_FILES = 4
  var ACTIVE = { queued: 1, running: 1 }
  var VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|flv|wmv|mpe?g)(?:[?#].*)?$/i
  var AUDIO_EXT = /\.(mp3|wav|opus|aac|flac|m4a|ogg|amr)(?:[?#].*)?$/i
  var IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|heic)(?:[?#].*)?$/i
  var FILE_EXT = /\.(srt|ass|vtt|txt|md|json)(?:[?#].*)?$/i

  /**
   * 技能候选：kind 与 src/toolbox/spec.ts 对齐，labelKey 由本节点自注册。
   * 目录里没有或 available === false 的 kind 不展示；素材类型不匹配的也不展示。
   * 人声分离 / 转写 / 音频修复按目录实际提供的 kind 命中，未接入时自然不出现。
   */
  var SKILLS = [
    { kind: 'video-clone', materials: ['video'], labelKey: 'node.seSkillVideoClone' },
    { kind: 'video-mix', materials: ['video', 'image'], labelKey: 'node.seSkillVideoMix' },
    { kind: 'narration-smart-edit', materials: ['video'], labelKey: 'node.seSkillNarration' },
    { kind: 'dynamic-captions', materials: ['video'], labelKey: 'node.seSkillAsr' },
    { kind: 'video-restore', materials: ['video'], labelKey: 'node.seSkillVideoRestore' },
    { kind: 'video-watermark', materials: ['video'], labelKey: 'node.seSkillVideoWatermark' },
    { kind: 'video-subtitle-erase', materials: ['video'], labelKey: 'node.seSkillSubtitleErase' },
    { kind: 'video-smart-erase', materials: ['video'], labelKey: 'node.seSkillSmartErase' },
    { kind: 'image-restore', materials: ['image'], labelKey: 'node.seSkillImageRestore' },
    { kind: 'image-edit', materials: ['image'], labelKey: 'node.seSkillImageEdit' },
    { kind: 'image-watermark', materials: ['image'], labelKey: 'node.seSkillImageWatermark' },
    { kind: 'image-smart-erase', materials: ['image'], labelKey: 'node.seSkillImageSmartErase' },
    { kind: 'vocal-separation', materials: ['audio', 'video'], labelKey: 'node.seSkillVocalSplit' },
    { kind: 'vocal-split', materials: ['audio', 'video'], labelKey: 'node.seSkillVocalSplit' },
    { kind: 'vocal-remove', materials: ['audio', 'video'], labelKey: 'node.seSkillVocalSplit' },
    { kind: 'audio-separation', materials: ['audio', 'video'], labelKey: 'node.seSkillVocalSplit' },
    { kind: 'separate-vocals', materials: ['audio', 'video'], labelKey: 'node.seSkillVocalSplit' },
    { kind: 'asr-transcribe', materials: ['audio', 'video'], labelKey: 'node.seSkillAsr' },
    { kind: 'transcribe', materials: ['audio', 'video'], labelKey: 'node.seSkillAsr' },
    { kind: 'audio-restore', materials: ['audio'], labelKey: 'node.seSkillAudioRestore' },
    { kind: 'audio-denoise', materials: ['audio'], labelKey: 'node.seSkillAudioRestore' }
  ]

  /** 节点私有状态：目录、源列表、任务与上传提示都留在这里，不写共享 state。 */
  var st = {
    projectId: '',
    catalog: null,
    catalogTried: false,
    catalogLoading: false,
    catalogError: '',
    sources: null,
    sourcesLoading: false,
    sourcesError: '',
    task: null,
    polling: false,
    poller: null,
    token: 0,
    submitting: false,
    uploading: '',
    error: '',
    note: ''
  }

  function configBag() {
    var configs = DP.state.configs || {}
    var nodeBag = configs[NODE] || {}
    return nodeBag[NODE] || {}
  }

  function rawValue(key) {
    return configBag()[key]
  }

  function cfg(key) {
    var value = rawValue(key)
    return value === undefined || value === null ? '' : String(value)
  }

  /** 统一走 DP.storeNodeConfig，和画布其它节点共用同一份 configs 与去抖保存。 */
  function store(key, value) {
    if (typeof DP.storeNodeConfig === 'function') {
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
    return typeof DP.runtimeText === 'function' ? DP.runtimeText(text) : text
  }

  function fieldKey(kind, key) {
    return kind + '.' + key
  }

  function projectOf() {
    return typeof DP.projectOf === 'function' ? DP.projectOf() : null
  }

  function mediaKindOf(relative) {
    var rel = String(relative || '')
    if (!rel) return ''
    if (VIDEO_EXT.test(rel)) return 'video'
    if (AUDIO_EXT.test(rel)) return 'audio'
    if (IMAGE_EXT.test(rel)) return 'image'
    return ''
  }

  function mediaAccept() {
    return 'video/*,audio/*,image/*'
  }

  /* ── 工具目录 ─────────────────────────────────────────────── */

  function loadCatalog(force) {
    if (st.catalogLoading) return
    if (!force && st.catalogTried && (st.catalog || st.catalogError)) return
    st.catalogLoading = true
    st.catalogTried = true
    st.catalogError = ''
    DP.api('/tools/catalog').then(function (data) {
      st.catalogLoading = false
      st.catalog = data && Array.isArray(data.tools) ? data.tools : []
      render()
    }).catch(function (error) {
      st.catalogLoading = false
      st.catalogError = messageOf(error)
      render()
    })
  }

  function toolOf(kind) {
    var rows = st.catalog || []
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i] && rows[i].kind === kind) return rows[i]
    }
    return null
  }

  /** 当前素材类型下可用的技能：目录里 available 且素材类型匹配。 */
  function skillsFor(material) {
    var out = []
    var seen = {}
    SKILLS.forEach(function (skill) {
      if (skill.materials.indexOf(material) < 0) return
      if (seen[skill.kind]) return
      var tool = toolOf(skill.kind)
      if (!tool || tool.available === false) return
      seen[skill.kind] = true
      out.push({ kind: skill.kind, labelKey: skill.labelKey, tool: tool })
    })
    return out
  }

  function activeSkill(skills) {
    var rows = skills || []
    if (!rows.length) return null
    var saved = cfg('skill')
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].kind === saved) return rows[i]
    }
    return rows[0]
  }

  /* ── 源素材：项目资产 / 历史结果 ───────────────────────────── */

  function addSource(list, seen, relative, label) {
    var rel = String(relative || '')
    if (!rel || seen[rel] || !mediaKindOf(rel)) return
    seen[rel] = true
    list.push({ relative: rel, label: label || rel.split('/').pop() || rel, kind: mediaKindOf(rel) })
  }

  function collectResultSources(value, list, seen, depth) {
    if (depth > 5 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      value.forEach(function (row) { collectResultSources(row, list, seen, depth + 1) })
      return
    }
    Object.keys(value).forEach(function (key) {
      var item = value[key]
      if (key === 'relative' && typeof item === 'string') addSource(list, seen, item, '')
      else if (item !== null && typeof item === 'object') collectResultSources(item, list, seen, depth + 1)
    })
  }

  function buildSources(assets, tasks) {
    var list = []
    var seen = {}
    var media = (assets && assets.media) || {}
    ;(media.videos || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' · Beat ' + row.beat) })
    ;(media.finals || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 成片') })
    ;(media.enhanced || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 增强') })
    ;(media.compose || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' 合成') })
    ;(media.audios || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' · Beat ' + row.beat + ' 音频') })
    ;(media.frames || []).forEach(function (row) { addSource(list, seen, row && row.relative, 'E' + row.episode + ' · Beat ' + row.beat + ' 帧') })
    ;(media.portraits || []).forEach(function (row) { addSource(list, seen, row && row.relative, (row.name || '人物') + ' 立绘') })
    ;(media.scenes || []).forEach(function (row) { addSource(list, seen, row && row.relative, (row.name || '场景') + ' 场景图') })
    var entries = (assets && assets.library && assets.library.entries) || []
    entries.forEach(function (entry) {
      if (entry && entry.relative) addSource(list, seen, entry.relative, entry.name || '')
    })
    ;(tasks || []).forEach(function (task) {
      if (task && task.result) collectResultSources(task.result, list, seen, 0)
      if (task && task.input) collectResultSources(task.input, list, seen, 0)
    })
    return list
  }

  function loadSources(project) {
    if (!project || st.sourcesLoading) return
    st.sourcesLoading = true
    st.sourcesError = ''
    st.sources = null
    var projectId = project.id
    Promise.all([
      DP.api('/assets?id=' + encodeURIComponent(projectId)).catch(function () { return null }),
      DP.api('/tools/tasks?projectId=' + encodeURIComponent(projectId)).catch(function () { return { tasks: [] } })
    ]).then(function (rows) {
      st.sourcesLoading = false
      if (st.projectId !== projectId) return
      st.sources = buildSources(rows[0], (rows[1] && rows[1].tasks) || [])
      adoptLatest(rows[1] && rows[1].tasks)
      render()
    }).catch(function (error) {
      st.sourcesLoading = false
      st.sourcesError = messageOf(error)
      render()
    })
  }

  function isOurKind(kind) {
    return SKILLS.some(function (skill) { return skill.kind === kind })
  }

  /** 没有已记录的 taskId 时，回填本项目最近一次本节点技能任务，刷新页面后结果不丢。 */
  function adoptLatest(tasks) {
    if (cfg('taskId')) return
    var rows = tasks || []
    var latest = null
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i] && isOurKind(rows[i].kind)) { latest = rows[i]; break }
    }
    if (!latest || !latest.id) return
    if (st.task && st.task.id === latest.id) return
    st.task = latest
    store('taskId', latest.id)
    if (isOurKind(latest.kind)) store('skill', latest.kind)
    if (ACTIVE[latest.status]) startPolling()
  }

  function adoptConfiguredTask(projectId) {
    var wanted = cfg('taskId')
    if (!wanted || (st.task && st.task.id === wanted)) return
    DP.api('/tools/task?id=' + encodeURIComponent(wanted)).then(function (payload) {
      if (st.projectId !== projectId) return
      var task = payload && payload.task
      if (!task) return
      st.task = task
      if (ACTIVE[task.status]) startPolling()
      render()
    }).catch(function () {})
  }

  /* ── 任务轮询 ─────────────────────────────────────────────── */

  function stopPolling() {
    st.token += 1
    st.polling = false
    if (st.poller) {
      st.poller.stop()
      st.poller = null
    }
  }

  function pollOnce(token) {
    var task = st.task
    if (token !== st.token || !task || !task.id) { st.polling = false; return }
    var projectId = st.projectId
    var taskId = task.id
    st.poller = DP.pollToolTask(taskId, {
      delay: POLL_MS,
      interval: POLL_MS,
      shouldStop: function () {
        return token !== st.token || st.projectId !== projectId ||
          !st.task || st.task.id !== taskId
      },
      onTask: function (fresh) {
        st.task = fresh
        if (DP.toolTaskActive(fresh)) render()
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
        st.error = DP.t('node.seTaskMissing')
        render()
      },
      onError: function (error) {
        st.polling = false
        st.poller = null
        st.error = messageOf(error)
        render()
      },
      retryOnError: false
    })
  }

  function startPolling() {
    stopPolling()
    st.polling = true
    pollOnce(st.token)
  }

  /* ── 源素材选择与上传 ─────────────────────────────────────── */

  function sourceValue() {
    var rel = cfg('source').trim()
    if (!rel) return null
    var rows = st.sources || []
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].relative === rel) return rows[i]
    }
    return { relative: rel, label: rel.split('/').pop() || rel, kind: mediaKindOf(rel) }
  }

  function materialType() {
    var source = sourceValue()
    return source ? (source.kind || 'none') : 'none'
  }

  function sourceSelectHtml() {
    var current = cfg('source')
    var rows = st.sources || []
    var seen = {}
    var options = ['<option value=""' + (current ? '' : ' selected') + '>' + DP.esc(DP.t('node.seSourcePlaceholder')) + '</option>']
    rows.forEach(function (row) {
      if (!row || seen[row.relative]) return
      seen[row.relative] = true
      options.push('<option value="' + DP.esc(row.relative) + '"' + (row.relative === current ? ' selected' : '') + '>' +
        DP.esc(row.label || row.relative.split('/').pop()) + '</option>')
    })
    if (current && !seen[current]) {
      options.push('<option value="' + DP.esc(current) + '" selected>' + DP.esc(current.split('/').pop()) + '</option>')
    }
    return '<select id="se-source" class="dp-field-input" data-node-config="' + NODE + '" data-key="source" title="' +
      DP.esc(DP.t('node.seSource')) + '">' + options.join('') + '</select>'
  }

  function sourcePreviewHtml(project) {
    var source = sourceValue()
    if (!source || !project) return ''
    var url = DP.mediaUrl(project.id, source.relative)
    if (source.kind === 'video') {
      return '<video src="' + DP.esc(url) + '" controls playsinline preload="metadata" class="cv-video-sm" style="max-height:92px"></video>'
    }
    if (source.kind === 'audio') {
      return '<audio src="' + DP.esc(url) + '" controls preload="none" class="cv-audio"></audio>'
    }
    return '<img src="' + DP.esc(url) + '" alt="" class="cv-thumb-wide" style="max-height:92px" />'
  }

  function pickFile(accept) {
    if (typeof document === 'undefined') return Promise.resolve(null)
    return new Promise(function (resolve) {
      var input = document.createElement('input')
      input.type = 'file'
      input.accept = accept || ''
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

  /** 原始字节 + x-file-name 上传到 /tools/upload，返回 {relative,url,name,bytes}。 */
  function uploadFile(file, projectId) {
    return DP.upload('/tools/upload', file, {
      name: file && file.name ? file.name : 'upload',
      query: 'projectId=' + encodeURIComponent(projectId),
      contentType: 'application/octet-stream'
    })
  }

  function uploadSource() {
    var project = projectOf()
    if (!project) { st.error = DP.t('node.seNeedProject'); render(); return }
    if (st.uploading) return
    pickFile(mediaAccept()).then(function (file) {
      if (!file) return null
      if (unsupportedFile(file, 'video-or-image')) {
        st.error = DP.t('node.seUnsupportedFile', { name: DP.fileNameOf(file.name) })
        render()
        return null
      }
      st.uploading = 'source'
      st.error = ''
      st.note = ''
      render()
      return uploadFile(file, project.id).then(function (saved) {
        st.uploading = ''
        var relative = saved && typeof saved.relative === 'string' ? saved.relative : ''
        if (!relative) {
          st.error = DP.t('node.seUploadEmpty')
          render()
          return
        }
        store('source', relative)
        if (!st.sources) st.sources = []
        var exists = st.sources.some(function (row) { return row.relative === relative })
        if (!exists) {
          st.sources.unshift({ relative: relative, label: saved.name || relative.split('/').pop(), kind: mediaKindOf(relative) })
        }
        st.note = DP.t('node.seUploaded', { name: saved.name || relative.split('/').pop() })
        render()
      }).catch(function (error) {
        st.uploading = ''
        st.error = DP.t('node.seUploadFailed', { error: messageOf(error) })
        render()
      })
    })
  }

  /* ── 技能字段（按目录声明动态渲染） ────────────────────────── */

  function fieldsOf(tool) {
    return tool && Array.isArray(tool.fields) ? tool.fields.filter(function (field) {
      return field && typeof field.key === 'string' && field.type !== 'box' && field.type !== 'section'
    }) : []
  }

  function acceptMatches(accept, material) {
    if (!accept) return false
    if (accept === 'video-or-image') return material === 'video' || material === 'image'
    return accept === material
  }

  /** 文件是否不符合字段接受类型：只看 MIME 前缀与扩展名，不看本机路径。 */
  function unsupportedFile(file, accept) {
    if (!file) return false
    var type = String(file.type || '')
    var name = String(file.name || '')
    var imageExt = /\.(png|jpe?g|webp|gif|bmp|avif)$/i
    var videoExt = /\.(mp4|mov|webm|mkv|m4v)$/i
    var audioExt = /\.(mp3|wav|m4a|aac|flac|ogg)$/i
    if (accept === 'video-or-image') {
      if (type) return type.indexOf('video/') !== 0 && type.indexOf('image/') !== 0
      return !videoExt.test(name) && !imageExt.test(name)
    }
    if (accept === 'image') return type ? type.indexOf('image/') !== 0 : !imageExt.test(name)
    if (accept === 'video') return type ? type.indexOf('video/') !== 0 : !videoExt.test(name)
    if (accept === 'audio') return type ? type.indexOf('audio/') !== 0 : !audioExt.test(name)
    return false
  }

  /** 主素材字段：第一个能接收当前素材类型的上传字段。 */
  function primaryField(tool, material) {
    var fields = fieldsOf(tool)
    for (var i = 0; i < fields.length; i += 1) {
      if (fields[i].type === 'upload' && acceptMatches(fields[i].accept, material)) return fields[i]
    }
    return null
  }

  function modelIds(kind) {
    if (typeof DP.mediaModelIds !== 'function') return []
    return DP.mediaModelIds(kind) || []
  }

  function effective(kind, field) {
    var key = fieldKey(kind, field.key)
    var bag = configBag()
    if (Object.prototype.hasOwnProperty.call(bag, key)) {
      var saved = bag[key]
      return saved === null ? undefined : saved
    }
    if (field.type === 'model') return ''
    return field.defaultValue
  }

  function effectiveText(kind, field) {
    var value = effective(kind, field)
    return value === undefined || value === null ? '' : String(value)
  }

  function truthy(value) {
    return value === true || value === 'on' || value === 'true'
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

  function labelOf(label) {
    if (!label) return ''
    if (typeof label === 'string') return label
    var lang = DP.locale === 'en' ? 'en' : 'zh'
    return label[lang] || label.zh || label.en || ''
  }

  function acceptOf(accept) {
    if (accept === 'image') return 'image/*'
    if (accept === 'video') return 'video/*'
    if (accept === 'audio') return 'audio/*'
    if (accept === 'video-or-image') return 'video/*,image/*'
    return ''
  }

  function fieldVisible(kind, field) {
    var condition = field.when
    if (!condition || typeof condition !== 'object') return true
    var source = null
    var fields = fieldsOf(activeSkill(skillsFor(materialType())) ? activeSkill(skillsFor(materialType())).tool : null)
    for (var i = 0; i < fields.length; i += 1) {
      if (fields[i].key === condition.key) { source = fields[i]; break }
    }
    if (!source) return true
    var value = effective(kind, source)
    if (Object.prototype.hasOwnProperty.call(condition, 'equals')) return value === condition.equals
    return Array.isArray(condition.in) && condition.in.indexOf(value) >= 0
  }

  function optionsHtml(kind, field) {
    var current = effectiveText(kind, field)
    if (field.type === 'model') {
      var ids = modelIds(field.modelKind)
      var html = '<option value=""' + (current ? '' : ' selected') + '>' + DP.esc(DP.t('node.seModelFollow')) + '</option>'
      ids.forEach(function (id) {
        if (!id) return
        html += '<option value="' + DP.esc(id) + '"' + (id === current ? ' selected' : '') + '>' + DP.esc(id) + '</option>'
      })
      if (current && ids.indexOf(current) < 0) {
        html += '<option value="' + DP.esc(current) + '" selected>' + DP.esc(current) + '</option>'
      }
      return html
    }
    var entries = (Array.isArray(field.options) ? field.options : []).map(function (option) {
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
    var selected = current
    if (!selected && field.defaultValue !== undefined && field.defaultValue !== null) selected = String(field.defaultValue)
    if (!selected && values.length) selected = values[0]
    return entries.map(function (entry) {
      return '<option value="' + DP.esc(entry.value) + '"' + (entry.value === selected ? ' selected' : '') + '>' +
        DP.esc(entry.text) + '</option>'
    }).join('')
  }

  function fieldHtml(kind, field) {
    var key = fieldKey(kind, field.key)
    var label = '<div class="muted is-sm" title="' + DP.esc(labelOf(field.hint)) + '">' +
      DP.esc(labelOf(field.label) || field.key) + '</div>'
    var text = effectiveText(kind, field)
    var control = ''
    if (field.type === 'textarea') {
      var placeholder = labelOf(field.placeholder)
      control = '<textarea data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" rows="2" style="min-height:48px;resize:vertical;' +
        'border-radius:6px;border:1px solid rgba(255,255,255,.14);background-color:rgba(13,14,20,.85);color:var(--drama-text);' +
        'font-size:11px;padding:4px 6px"' + (placeholder ? ' placeholder="' + DP.esc(placeholder) + '"' : '') + '>' +
        DP.esc(text) + '</textarea>'
    } else if (field.type === 'select' || field.type === 'model') {
      control = '<select data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" class="cv-control is-fill">' +
        optionsHtml(kind, field) + '</select>'
    } else if (field.type === 'number') {
      control = '<input type="number" data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" value="' + DP.esc(text) + '"' +
        (field.min === undefined ? '' : ' min="' + DP.esc(field.min) + '"') +
        (field.max === undefined ? '' : ' max="' + DP.esc(field.max) + '"') +
        (field.step === undefined ? '' : ' step="' + DP.esc(field.step) + '"') +
        ' class="cv-control is-fill" />'
    } else if (field.type === 'switch') {
      var on = truthy(effective(kind, field))
      control = '<button class="btn small' + (on ? ' primary' : '') + '" data-act="node:' + NODE + ':switch" data-kind="' +
        DP.esc(kind) + '" data-field="' + DP.esc(field.key) + '">' +
        DP.esc(DP.t(on ? 'node.seSwitchOn' : 'node.seSwitchOff')) + '</button>'
    } else if (field.type === 'upload') {
      var files = asFiles(effective(kind, field))
      var names = files.map(function (file) { return DP.esc(file.name) }).join('、')
      control = '<div class="actions" style="gap:4px">' +
        '<span class="muted is-sm cv-grow cv-truncate" title="' +
        DP.esc(names) + '">' + DP.esc(names || DP.t('node.seNoFile')) + '</span>' +
        '<button class="btn small" data-act="node:' + NODE + ':upload" data-kind="' + DP.esc(kind) + '" data-field="' +
        DP.esc(field.key) + '">' + DP.esc(DP.t(st.uploading === key ? 'node.seUploading' : 'node.sePickFile')) + '</button></div>'
      return label + control
    } else {
      var hint = labelOf(field.placeholder)
      control = '<input type="text" data-node-config="' + NODE + '" data-key="' + DP.esc(key) + '" value="' + DP.esc(text) + '"' +
        (hint ? ' placeholder="' + DP.esc(hint) + '"' : '') + ' class="cv-control is-fill" />'
    }
    return '<div class="cv-field-col">' + label + control + '</div>'
  }

  function uploadField(button) {
    var kind = button && button.getAttribute ? button.getAttribute('data-kind') : ''
    var fieldName = button && button.getAttribute ? button.getAttribute('data-field') : ''
    var skill = activeSkill(skillsFor(materialType()))
    if (!skill || !fieldName || skill.kind !== kind) return
    var fields = fieldsOf(skill.tool)
    var field = null
    for (var i = 0; i < fields.length; i += 1) {
      if (fields[i].key === fieldName) { field = fields[i]; break }
    }
    if (!field || field.type !== 'upload') return
    var project = projectOf()
    if (!project) { st.error = DP.t('node.seNeedProject'); render(); return }
    var key = fieldKey(kind, field.key)
    pickFile(acceptOf(field.accept)).then(function (file) {
      if (!file) return null
      // 只接受该字段声明的类型：不支持时内联报错，不发上传。
      var wrong = unsupportedFile(file, field.accept)
      if (wrong) {
        st.error = DP.t('node.seUnsupportedFile', { name: DP.fileNameOf(file.name) })
        render()
        return null
      }
      st.uploading = key
      st.error = ''
      render()
      return uploadFile(file, project.id).then(function (saved) {
        st.uploading = ''
        if (!saved || !saved.relative) {
          st.error = DP.t('node.seUploadEmpty')
          render()
          return
        }
        var rows = field.multiple ? asFiles(rawValue(key)).concat([saved]) : [saved]
        store(key, rows)
        render()
      }).catch(function (error) {
        st.uploading = ''
        st.error = messageOf(error)
        render()
      })
    })
  }

  function buildInput(tool, source, project) {
    var material = mediaKindOf(source.relative)
    var primary = primaryField(tool, material)
    if (!primary) throw new Error(DP.t('node.seUnsupportedSource'))
    var file = {
      relative: source.relative,
      name: source.label || source.relative.split('/').pop() || source.relative,
      url: DP.mediaUrl(project.id, source.relative)
    }
    var input = {}
    input[primary.key] = primary.multiple ? [file] : file
    fieldsOf(tool).forEach(function (field) {
      if (field.key === primary.key) return
      if (!fieldVisible(tool.kind, field)) return
      var value = effective(tool.kind, field)
      if (field.type === 'switch') {
        input[field.key] = truthy(value)
        return
      }
      if (field.type === 'upload') {
        var files = asFiles(value)
        if (files.length) input[field.key] = field.multiple ? files : files[0]
        return
      }
      if (field.type === 'model') {
        var model = value === undefined || value === null ? '' : String(value).trim()
        if (model) input[field.key] = model
        return
      }
      if (value === undefined || value === null || value === '') return
      if (field.type === 'number') {
        var parsed = Number(value)
        if (isFinite(parsed)) input[field.key] = parsed
        return
      }
      input[field.key] = String(value)
    })
    return input
  }

  /* ── 提交 / 取消 / 刷新 ───────────────────────────────────── */

  function run() {
    var project = projectOf()
    st.error = ''
    st.note = ''
    if (!project) { st.error = DP.t('node.seNeedProject'); render(); return }
    if (st.submitting || st.polling) return
    var source = sourceValue()
    if (!source) { st.error = DP.t('node.seNeedSource'); render(); return }
    var skill = activeSkill(skillsFor(source.kind || 'none'))
    if (!skill) { st.error = DP.t('node.seNoSkills'); render(); return }
    var input
    try {
      input = buildInput(skill.tool, source, project)
    } catch (error) {
      st.error = messageOf(error)
      render()
      return
    }
    var projectId = project.id
    st.submitting = true
    stopPolling()
    st.task = null
    render()
    DP.submitTool(skill.kind, input, projectId).then(function (payload) {
      st.submitting = false
      if (st.projectId !== projectId) return
      var task = payload && payload.task
      if (!task || !task.id) {
        st.error = DP.t('node.seTaskMissing')
        render()
        return
      }
      st.task = task
      store('skill', skill.kind)
      store('taskId', task.id)
      startPolling()
      render()
    }).catch(function (error) {
      st.submitting = false
      st.error = messageOf(error)
      render()
    })
  }

  function cancel() {
    var task = st.task
    if (!task || !task.id || !ACTIVE[task.status]) return
    DP.cancelTool(task.id).then(function (payload) {
      if (payload && payload.task) st.task = payload.task
      startPolling()
      render()
    }).catch(function (error) {
      st.error = messageOf(error)
      render()
    })
  }

  function reload() {
    var project = projectOf()
    st.error = ''
    st.note = ''
    if (!project) { st.error = DP.t('node.seNeedProject'); render(); return }
    loadCatalog(true)
    st.sources = null
    loadSources(project)
    if (st.task && st.task.id) {
      DP.api('/tools/task?id=' + encodeURIComponent(st.task.id)).then(function (payload) {
        if (payload && payload.task) {
          st.task = payload.task
          if (ACTIVE[payload.task.status]) startPolling()
        }
        render()
      }).catch(function (error) {
        st.error = messageOf(error)
        render()
      })
    }
    render()
  }

  function openAutomation() {
    DP.state.view = 'vectcut-ai'
    render()
  }

  /* ── 结果 ─────────────────────────────────────────────────── */

  function mediaUrlOf(projectId, file) {
    if (file && typeof file.url === 'string' && file.url) return file.url
    if (file && typeof file.relative === 'string' && file.relative) return DP.mediaUrl(projectId, file.relative)
    return ''
  }

  /** 结果里可能嵌套单文件、数组或多阶段记录：深度有限地收集可预览文件。 */
  function collectFiles(value, out, depth) {
    if (!value || typeof value !== 'object' || depth > 5 || out.length >= MAX_RESULT_FILES) return out
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length && out.length < MAX_RESULT_FILES; i += 1) collectFiles(value[i], out, depth + 1)
      return out
    }
    var url = typeof value.url === 'string' ? value.url : ''
    var relative = typeof value.relative === 'string' ? value.relative : ''
    var path = url || relative
    if (path && (VIDEO_EXT.test(path) || AUDIO_EXT.test(path) || IMAGE_EXT.test(path) || FILE_EXT.test(path))) {
      out.push({ url: url, relative: relative, name: typeof value.name === 'string' ? value.name : '' })
      return out
    }
    var keys = Object.keys(value)
    for (var k = 0; k < keys.length && out.length < MAX_RESULT_FILES; k += 1) {
      collectFiles(value[keys[k]], out, depth + 1)
    }
    return out
  }

  function resultHtml(project) {
    var task = st.task
    if (!task) {
      return '<div class="cv-empty" data-se-empty>' +
        '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.seEmptyHint')) + '</div>' +
        '<div class="actions"><button class="btn small" data-act="node:' + NODE + ':upload-source">' +
        DP.esc(DP.t('node.seUploadSource')) + '</button></div></div>'
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      var failure = task.status === 'cancelled'
        ? DP.t('canvas.stateCancelled')
        : DP.runtimeText(task.error || DP.t('node.seTaskFailed'))
      return DP.errorBlockHtml(failure, { title: DP.t('node.errorSummary'), requestId: task.requestId })
    }
    if (task.status !== 'done') {
      return DP.stillRunningHtml({ cancelAct: 'node:' + NODE + ':cancel' })
    }
    var files = collectFiles(task.result, [], 0)
    if (!files.length) {
      return '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.seNoOutput')) + '</div>'
    }
    var projectId = task.projectId || (project && project.id) || st.projectId
    return '<div class="muted is-sm">' + DP.esc(DP.t('node.seResult')) + '</div>' + files.map(function (file) {
      var src = mediaUrlOf(projectId, file)
      if (!src) return ''
      if (VIDEO_EXT.test(src)) {
        return '<video src="' + DP.esc(src) + '" controls playsinline preload="metadata" class="cv-video-md"></video>'
      }
      if (AUDIO_EXT.test(src)) {
        return '<audio src="' + DP.esc(src) + '" controls preload="none" class="cv-audio"></audio>'
      }
      if (IMAGE_EXT.test(src)) {
        return '<a href="' + DP.esc(src) + '" target="_blank" rel="noopener"><img src="' + DP.esc(src) + '" alt="" ' +
          'class="cv-thumb-wide" /></a>'
      }
      return '<a class="muted is-sm" href="' + DP.esc(src) + '" target="_blank" rel="noopener">' +
        DP.esc(file.name || src.split('/').pop() || src) + '</a>'
    }).join('')
  }

  /* ── 状态与渲染 ───────────────────────────────────────────── */

  function statusOf() {
    var task = st.task
    if (!task) return { tone: 'empty', text: DP.t('canvas.stateEmpty'), title: '' }
    if (task.status === 'done') return { tone: 'ready', text: DP.t('canvas.stateReady'), title: '' }
    if (task.status === 'failed') return { tone: 'failed', text: DP.t('canvas.stateFailed'), title: task.error || '' }
    if (task.status === 'cancelled') return { tone: 'blocked', text: DP.t('canvas.stateCancelled'), title: task.error || '' }
    if (task.status === 'queued') return { tone: 'pending', text: DP.t('node.seQueued'), title: '' }
    return { tone: 'running', text: DP.t('canvas.stateRunning'), title: '' }
  }

  function progressText() {
    var task = st.task
    if (!task) return ''
    var progress = task.progress && typeof task.progress === 'object' ? task.progress : {}
    var parts = []
    if (progress.label) parts.push(DP.runtimeText(String(progress.label)))
    if (Number(progress.total) > 0) {
      parts.push(DP.t('node.seProgress', { done: Number(progress.done) || 0, total: Number(progress.total) }))
    }
    return parts.join(' · ')
  }

  function ensureProject(project) {
    if (st.projectId === project.id) return
    stopPolling()
    st.projectId = project.id
    st.sources = null
    st.sourcesLoading = false
    st.sourcesError = ''
    st.task = null
    st.submitting = false
    st.uploading = ''
    st.error = ''
    st.note = ''
    adoptConfiguredTask(project.id)
    loadSources(project)
  }

  function skillsTabsHtml(skills, active) {
    if (!skills.length) return ''
    return '<div class="actions" style="gap:4px">' + skills.map(function (skill) {
      return '<button class="btn small' + (skill.kind === active ? ' primary' : '') + '" data-act="node:' + NODE +
        ':skill" data-skill="' + DP.esc(skill.kind) + '">' + DP.esc(DP.t(skill.labelKey)) + '</button>'
    }).join('') + '</div>'
  }

  function body(project) {
    if (!project) return '<div class="cv-preview">' + DP.esc(DP.t('node.seNeedProject')) + '</div>'
    ensureProject(project)
    if (!st.catalogTried && !st.catalogLoading) loadCatalog(false)
    if (st.sources === null && !st.sourcesLoading && !st.sourcesError) loadSources(project)
    if (typeof DP.loadMediaModels === 'function') DP.loadMediaModels(false)
    var status = statusOf()
    var material = materialType()
    var skills = skillsFor(material)
    var skill = activeSkill(skills)
    var activeKind = skill ? skill.kind : ''
    var primary = skill ? primaryField(skill.tool, material) : null
    var fields = skill ? fieldsOf(skill.tool).filter(function (field) {
      return field.key !== (primary && primary.key) && fieldVisible(skill.kind, field)
    }) : []
    var form = fields.length ? fields.map(function (field) { return fieldHtml(skill.kind, field) }).join('') : ''
    if (skill && !form) form = '<div class="muted is-sm">' + DP.esc(DP.t('node.seNoFields')) + '</div>'
    var busy = st.submitting || st.polling
    var note = st.error || st.note || st.sourcesError
    var noteTone = st.error || st.sourcesError ? ' cv-hint-error' : ''
    var progress = progressText()
    var materialChip = DP.t(material === 'video' ? 'node.seMaterialVideo'
      : material === 'audio' ? 'node.seMaterialAudio'
        : material === 'image' ? 'node.seMaterialImage' : 'node.seMaterialNone')
    var catalogBlock = ''
    if (st.catalogLoading && !st.catalog) {
      catalogBlock = '<div class="cv-preview">' + DP.esc(DP.t('node.seLoadingCatalog')) + '</div>'
    } else if (!st.catalog && st.catalogError) {
      catalogBlock = '<div class="cv-preview cv-hint-error cv-wrap">' +
        DP.esc(DP.t('node.seCatalogFailed', { error: st.catalogError })) + '</div>'
    }
    return '<div class="cv-state cv-state-' + status.tone + '" data-se-state' +
      (status.title ? ' title="' + DP.esc(status.title) + '"' : '') + '>' + DP.esc(status.text) + '</div>' +
      '<div class="muted" data-se-progress title="' + DP.esc(progress) + '">' + DP.esc(progress) + '</div>' +
      '<div class="actions" style="gap:4px">' +
      '<span class="chip">' + DP.esc(materialChip) + '</span>' +
      (st.sourcesLoading ? '<span class="muted is-sm">' + DP.esc(DP.t('node.seLoadingSources')) + '</span>' : '') +
      '<button class="btn small" data-act="node:' + NODE + ':upload-source"' + (st.uploading === 'source' ? ' disabled' : '') + ' title="' +
      DP.esc(DP.t('node.seUploadHint')) + '">' + DP.esc(DP.t(st.uploading === 'source' ? 'node.seUploading' : 'node.seUpload')) + '</button>' +
      '</div>' +
      sourceSelectHtml() +
      catalogBlock +
      '<div class="cv-scroll is-soft cv-stack">' +
      skillsTabsHtml(skills, activeKind) +
      (material === 'none'
        ? '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.seNeedSource')) + '</div>'
        : (skills.length ? form : '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.seNoSkills')) + '</div>')) +
      sourcePreviewHtml(project) +
      resultHtml(project) +
      '</div>' +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:' + NODE + ':run"' + (busy || !skill ? ' disabled' : '') + ' title="' +
      DP.esc(skill ? DP.t('node.seRunHint') : DP.t('node.seNeedSource')) + '">' +
      DP.esc(DP.t(busy ? 'node.seRunning' : 'node.seRun')) + '</button>' +
      (busy ? '<button class="btn small danger" data-act="node:' + NODE + ':cancel">' + DP.esc(DP.t('node.seCancel')) + '</button>' : '') +
      '<button class="btn small" data-act="node:' + NODE + ':reload"' + (busy ? ' disabled' : '') + '>' + DP.esc(DP.t('node.seReload')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':open-automation" title="' + DP.esc(DP.t('node.seAutomationHint')) + '">' +
      DP.esc(DP.t('node.seOpenAutomation')) + '</button>' +
      '</div>' +
      (note ? '<div class="cv-hint is-sm' + noteTone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '') +
      '<div class="cv-hint is-sm">' + DP.esc(DP.t('node.seWriteBackNote')) + '</div>'
  }

  /* ── 事件：输入落盘（节点体每次重绘都会重建 DOM） ─────────── */

  document.addEventListener('input', function (event) {
    var target = event.target
    if (!target || !target.closest) return
    var field = target.closest('[data-node-config="' + NODE + '"]')
    if (!field) return
    var key = field.getAttribute('data-key') || ''
    if (key) store(key, field.value)
  })

  // 源素材/技能下拉切换后立即重绘：技能列表与字段随素材类型变化。
  document.addEventListener('change', function (event) {
    var target = event.target
    if (!target || !target.closest) return
    var field = target.closest('[data-node-config="' + NODE + '"]')
    if (!field) return
    var key = field.getAttribute('data-key') || ''
    if (!key) return
    store(key, field.value)
    if (key === 'source') {
      st.error = ''
      st.note = ''
      render()
    }
  })

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.smartEdit',
      icon: NODE,
      x: 1700,
      y: 1320,
      w: 640,
      h: 520,
      surface: 'panel',
      order: 125
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.6"/><circle cx="6" cy="18" r="2.6"/><path d="M8.4 7.6 20 18M8.4 16.4 20 6"/></svg>',
    body: body,
    fields: [],
    actions: {
      run: run,
      cancel: cancel,
      reload: reload,
      'open-automation': openAutomation,
      'upload-source': uploadSource,
      upload: uploadField,
      skill: function (button) {
        var kind = button && button.getAttribute ? button.getAttribute('data-skill') : ''
        if (!kind) return
        var skills = skillsFor(materialType())
        var exists = skills.some(function (skill) { return skill.kind === kind })
        if (!exists) return
        store('skill', kind)
        st.error = ''
        st.note = ''
        render()
      },
      switch: function (button) {
        var kind = button && button.getAttribute ? button.getAttribute('data-kind') : ''
        var field = button && button.getAttribute ? button.getAttribute('data-field') : ''
        if (!kind || !field) return
        var key = fieldKey(kind, field)
        store(key, truthy(rawValue(key)) ? '' : 'on')
        render()
      }
    },
    status: function (project) {
      if (!project || st.projectId !== project.id) return { text: '', tone: '' }
      var status = statusOf()
      if (status.tone === 'empty') return { text: '', tone: '' }
      var tone = status.tone === 'ready' ? 'is-done' : status.tone === 'running' ? 'is-running'
        : status.tone === 'failed' ? 'is-failed' : 'is-idle'
      return { text: status.text, tone: tone, title: status.title || '' }
    },
    locales: {
      zh: {
        'node.smartEdit': '智能剪辑',
        'node.seNeedProject': '先在画布上选择一个项目',
        'node.seNeedSource': '选择或上传源素材后显示可用技能',
        'node.seSource': '源素材',
        'node.seSourcePlaceholder': '从项目资产 / 结果选择素材',
        'node.seUpload': '上传素材',
        'node.seUploadHint': '上传本机视频 / 音频 / 图片到当前项目（上限 100MB）',
        'node.seUploading': '上传中…',
        'node.seUploaded': '已上传：{name}',
        'node.seUploadFailed': '上传失败：{error}',
        'node.seUploadEmpty': '上传响应里没有文件路径',
        'node.seLoadingSources': '读取资产…',
        'node.seLoadingCatalog': '读取技能目录…',
        'node.seCatalogFailed': '技能目录读取失败：{error}',
        'node.seNoSkills': '目录里没有可用于该素材的技能（执行器未接入）',
        'node.seNoFields': '该技能没有可填写的字段',
        'node.seEmptyHint': '选择或上传素材，挑选技能后执行',
        'node.seMaterialVideo': '素材：视频',
        'node.seMaterialAudio': '素材：音频',
        'node.seMaterialImage': '素材：图片',
        'node.seMaterialNone': '素材：无',
        'node.seRun': '执行',
        'node.seRunning': '执行中…',
        'node.seRunHint': '提交任务并在本节点内轮询结果',
        'node.seQueued': '排队中…',
        'node.seRunningHint': '正在处理，完成后产物显示在这里',
        'node.seCancel': '取消任务',
        'node.seReload': '刷新',
        'node.seTaskFailed': '任务失败',
        'node.seUnsupportedFile': '不支持的文件类型：{name}',
        'node.seTaskMissing': '任务不存在，可能已被清理',
        'node.seProgress': '{done}/{total}',
        'node.seResult': '最近产物',
        'node.seNoOutput': '任务完成，但没有找到可预览的产物',
        'node.seNoFile': '还没有上传文件',
        'node.sePickFile': '选择文件',
        'node.seSwitchOn': '已开启',
        'node.seSwitchOff': '已关闭',
        'node.seModelFollow': '跟随设置默认',
        'node.seUnsupportedSource': '该技能不支持当前素材类型',
        'node.seOpenAutomation': '打开 AI 剪映自动化',
        'node.seAutomationHint': '跳到「AI 剪映自动化」页，用素材生成剪辑草稿',
        'node.seWriteBackNote': '产物是独立文件，写回分集待接入',
        'node.seSkillVideoClone': '视频复刻',
        'node.seSkillVideoMix': '混剪',
        'node.seSkillNarration': '解说剪辑',
        'node.seSkillAsr': 'ASR / 转写字幕',
        'node.seSkillVideoRestore': '视频高清',
        'node.seSkillVideoWatermark': '视频去水印',
        'node.seSkillSubtitleErase': '去字幕',
        'node.seSkillSmartErase': '智能擦除',
        'node.seSkillImageRestore': '图片高清 / 修复',
        'node.seSkillImageEdit': '图片编辑',
        'node.seSkillImageWatermark': '图片去水印',
        'node.seSkillImageSmartErase': '图片智能擦除',
        'node.seSkillVocalSplit': '人声分离',
        'node.seSkillAudioRestore': '音频修复'
      },
      en: {
        'node.smartEdit': 'Smart edit',
        'node.seNeedProject': 'Select a project on the canvas first',
        'node.seNeedSource': 'Pick or upload a source to see available skills',
        'node.seSource': 'Source material',
        'node.seSourcePlaceholder': 'Pick a project asset or result',
        'node.seUpload': 'Upload',
        'node.seUploadHint': 'Upload a local video / audio / image into this project (max 100MB)',
        'node.seUploading': 'Uploading…',
        'node.seUploaded': 'Uploaded: {name}',
        'node.seUploadFailed': 'Upload failed: {error}',
        'node.seUploadEmpty': 'Upload response has no file path',
        'node.seLoadingSources': 'Loading assets…',
        'node.seLoadingCatalog': 'Loading tool catalog…',
        'node.seCatalogFailed': 'Tool catalog failed: {error}',
        'node.seNoSkills': 'No skill in the catalog accepts this material (executors not wired)',
        'node.seNoFields': 'This skill has no fillable fields',
        'node.seEmptyHint': 'Pick or upload material, choose a skill, then run',
        'node.seMaterialVideo': 'Material: video',
        'node.seMaterialAudio': 'Material: audio',
        'node.seMaterialImage': 'Material: image',
        'node.seMaterialNone': 'Material: none',
        'node.seRun': 'Run',
        'node.seRunning': 'Running…',
        'node.seRunHint': 'Submit the task and poll its result in this node',
        'node.seQueued': 'Queued…',
        'node.seRunningHint': 'Processing; outputs appear here when done',
        'node.seCancel': 'Cancel',
        'node.seReload': 'Refresh',
        'node.seTaskFailed': 'Task failed',
        'node.seUnsupportedFile': 'Unsupported file type: {name}',
        'node.seTaskMissing': 'Task not found; it may have been cleaned up',
        'node.seProgress': '{done}/{total}',
        'node.seResult': 'Latest output',
        'node.seNoOutput': 'Task finished with no previewable output',
        'node.seNoFile': 'No file uploaded yet',
        'node.sePickFile': 'Choose file',
        'node.seSwitchOn': 'On',
        'node.seSwitchOff': 'Off',
        'node.seModelFollow': 'Follow settings default',
        'node.seUnsupportedSource': 'This skill does not accept the current material type',
        'node.seOpenAutomation': 'Open AI VectCut',
        'node.seAutomationHint': 'Jump to the AI VectCut page and draft an edit from the material',
        'node.seWriteBackNote': 'Outputs are independent files; writing back to episodes is not wired yet',
        'node.seSkillVideoClone': 'Video clone',
        'node.seSkillVideoMix': 'Video mix',
        'node.seSkillNarration': 'Narration edit',
        'node.seSkillAsr': 'ASR / captions',
        'node.seSkillVideoRestore': 'Video upscale',
        'node.seSkillVideoWatermark': 'Remove video watermark',
        'node.seSkillSubtitleErase': 'Remove subtitles',
        'node.seSkillSmartErase': 'Smart erase',
        'node.seSkillImageRestore': 'Image upscale / restore',
        'node.seSkillImageEdit': 'Image edit',
        'node.seSkillImageWatermark': 'Remove image watermark',
        'node.seSkillImageSmartErase': 'Image smart erase',
        'node.seSkillVocalSplit': 'Vocal separation',
        'node.seSkillAudioRestore': 'Audio restore'
      }
    }
  })
})()
