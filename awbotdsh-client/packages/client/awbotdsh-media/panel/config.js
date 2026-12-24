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
  var pendingSave = null
  var saveVersion = 0
  var savedVersion = 0
  var configDirty = false
  var configSaveError = ''
  var configRetrying = false
  var saveInFlight = 0
  var saveErrorNode = null
  var assetCache = null
  var assetOpen = false
  var assetFolder = 'all'
  var assetQuery = ''
  var assetPicked = null
  var assetNodeId = ''
  var assetLoadError = ''
  var assetUploadError = ''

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
    audio: [
      { key: 'ttsModel', type: 'model', modelKind: 'audio', label: 'settings.ttsModel' },
      { key: 'voice', type: 'text', label: 'settings.ttsVoice', note: 'canvas.voiceNote' }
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
        options: [{ value: '', text: 'canvas.superResolutionOff' }, { value: 'on', text: 'canvas.superResolutionOn' }],
        note: 'canvas.superResolutionNote'
      },
      {
        key: 'ratio', type: 'choice', label: 'canvas.fieldRatio',
        options: ['16:9', '9:16', '1:1', '4:3', '3:4']
      },
      { key: 'durationSec', type: 'number', label: 'canvas.fieldDuration', min: 2, max: 30 }
    ]
  }

  // 生成动作的默认文案：节点生成声明只给 kind，特殊节点可在 generate.labels 覆盖。
  var KIND_LABELS = {
    portraits: 'canvas.portraits',
    scenes: 'canvas.scenes',
    frames: 'canvas.frames',
    videos: 'canvas.generateVideos',
    audio: 'canvas.generateAudio'
  }

  /** 缺文案时先显示中文兜底：locales 补齐后自动生效，不出现裸 key。 */
  function tr(key, fallback, params) {
    var text = DP.t(key, params)
    if (text === key) text = String(fallback)
    return text.replace(/\{([^{}]+)\}/g, function (match, name) {
      return params && params[name] != null ? String(params[name]) : match
    })
  }

  var GROUP_TITLES = {
    generate: 'canvas.groupGenerate',
    frame: 'canvas.groupFrame',
    audio: 'canvas.groupAudio',
    output: 'canvas.groupOutput',
    content: 'canvas.groupContent',
    source: 'canvas.groupSource',
    advanced: 'canvas.groupAdvanced'
  }
  var GROUP_FALLBACKS = {
    generate: '生成',
    frame: '画面',
    audio: '音频',
    output: '输出',
    content: '内容',
    source: '素材',
    advanced: '高级'
  }

  /**
   * 节点类型 → 字段分组。分组是编辑器的一等结构：不同节点给不同分组，
   * 没列出的字段按语义归组，扩展节点也不会退回一张平铺表。
   */
  var NODE_GROUPS = {
    image: [
      { id: 'generate', keys: ['prompt', 'imageModel'] },
      { id: 'frame', keys: ['ratio', 'size'] }
    ],
    video: [
      { id: 'generate', keys: ['prompt', 'videoModel'] },
      { id: 'frame', keys: ['resolution', 'superResolution', 'ratio'] },
      { id: 'output', keys: ['durationSec'] }
    ],
    audio: [
      { id: 'generate', keys: ['ttsModel'] },
      { id: 'audio', keys: ['voice'] }
    ],
    'ai-image': [
      { id: 'generate', keys: ['prompt', 'model'] },
      { id: 'frame', keys: ['ratio', 'size'] }
    ],
    'image-edit': [
      { id: 'source', keys: ['source', 'mask'] },
      { id: 'generate', keys: ['prompt', 'model', 'size'] }
    ],
    'storyboard-grid': [
      { id: 'frame', keys: ['rows', 'cols', 'ratio', 'size'] },
      { id: 'generate', keys: ['model'] },
      { id: 'content', keys: ['style'] }
    ],
    'video-breakdown': [
      { id: 'source', keys: ['source', 'model'] },
      { id: 'content', keys: ['prompt', 'episode'] }
    ],
    'post-pack': [
      { id: 'source', keys: ['source'] },
      { id: 'content', keys: ['kind', 'box', 'scope', 'intervalSec', 'resolution', 'mode', 'prompt'] },
      { id: 'advanced', keys: ['beat.episode', 'beat.beat'] }
    ],
    shot: [
      { id: 'content', keys: ['episode', 'beat', 'scene', 'narration', 'dialogue'] },
      { id: 'generate', keys: ['imagePrompt', 'imageModel', 'resolution'] },
      { id: 'output', keys: ['videoPrompt', 'videoModel'] }
    ],
    'beat-context': [
      { id: 'content', keys: ['episode', 'beat', 'title', 'scene', 'timeOfDay', 'durationSec'] },
      { id: 'source', keys: ['characters', 'props'] },
      { id: 'generate', keys: ['narration', 'dialogue', 'imagePrompt', 'videoPrompt'] }
    ]
  }

  var REQUIRED_FIELDS = {
    image: ['prompt'],
    video: ['prompt'],
    'ai-image': ['prompt'],
    'image-edit': ['prompt'],
    'video-breakdown': ['source'],
    'post-pack': ['source']
  }

  /** 需要按 URL / 路径校验形状的字段。 */
  var PATH_KEYS = { source: true, mask: true }

  function guessGroup(field) {
    var key = field.key
    if (/^(prompt|ttsModel|imageModel|videoModel|model)$/.test(key)) return 'generate'
    if (/^(ratio|size|resolution|superResolution|style|rows|cols)$/.test(key)) return 'frame'
    if (/^(voice|audio|bgm)/.test(key)) return 'audio'
    if (/^(durationSec|intervalSec|output|format|fps|bitrate)/.test(key)) return 'output'
    if (/^(episode|beat|scene|narration|dialogue|title|characters|props|imagePrompt|videoPrompt)/.test(key)) return 'content'
    if (/^(source|mask|reference|file|path|url)/.test(key)) return 'source'
    return 'advanced'
  }

  function groupPlan(nodeId, fields) {
    var declared = NODE_GROUPS[nodeId] || []
    var used = {}
    var groups = []
    declared.forEach(function (group) {
      var list = fields.filter(function (field) {
        return group.keys.indexOf(field.key) >= 0 && !used[field.key]
      })
      if (!list.length) return
      list.forEach(function (field) { used[field.key] = true })
      groups.push({ id: group.id, fields: list })
    })
    fields.forEach(function (field) {
      if (used[field.key]) return
      var id = guessGroup(field)
      var existing = groups.filter(function (group) { return group.id === id })[0]
      if (existing) existing.fields.push(field)
      else groups.push({ id: id, fields: [field] })
    })
    return groups
  }

  function isRequired(nodeId, field) {
    if (field.required === true) return true
    if (field.required === false) return false
    return (REQUIRED_FIELDS[nodeId] || []).indexOf(field.key) >= 0
  }

  /** 字段级校验：必填、数字区间、URL/路径形状、尺寸格式；返回空串表示通过。 */
  function validateField(nodeId, field, value) {
    var required = isRequired(nodeId, field)
    var text = value === undefined || value === null ? '' : String(value)
    if (field.type === 'choice') {
      return required && !text ? tr('canvas.fieldRequiredError', '请选择一项') : ''
    }
    if (!text.trim()) {
      if (!required) return ''
      return field.key === 'prompt'
        ? tr('canvas.fieldPromptRequired', '请填写提示词')
        : tr('canvas.fieldRequiredError', '此项不能为空')
    }
    if (field.type === 'number') {
      var num = Number(text)
      if (!isFinite(num)) return tr('canvas.fieldNumberInvalid', '请输入数字')
      if (field.min !== undefined && num < field.min) {
        return tr('canvas.fieldNumberRange', '需在 {min}–{max} 之间', {
          min: field.min,
          max: field.max === undefined ? '∞' : field.max
        })
      }
      if (field.max !== undefined && num > field.max) {
        return tr('canvas.fieldNumberRange', '需在 {min}–{max} 之间', {
          min: field.min === undefined ? '0' : field.min,
          max: field.max
        })
      }
      return ''
    }
    if (field.key === 'size') {
      return /^\d{1,5}\s*[x×]\s*\d{1,5}$/i.test(text)
        ? ''
        : tr('canvas.fieldSizeInvalid', '尺寸格式为 宽x高，例如 1024x1024')
    }
    if (PATH_KEYS[field.key]) {
      if (/\s/.test(text)) return tr('canvas.fieldPathInvalid', '路径或链接不能包含空格')
      var scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)
      if (scheme && !/^https?$/i.test(scheme[1])) {
        return tr('canvas.fieldPathScheme', '只支持 http(s) 链接或项目内路径')
      }
    }
    return ''
  }

  function requestIdOf(text) {
    var match = /(?:request[ _-]?id|请求\s*id)\s*[:=：]?\s*([A-Za-z0-9._:-]{4,})/i.exec(String(text || ''))
    return match ? match[1] : ''
  }

  /** 扩展节点优先用自己的字段；内置字段表仍是回退。 */
  function fieldsOf(nodeId) {
    var ext = DP.NODE_FIELDS_EXT && DP.NODE_FIELDS_EXT[nodeId]
    if (Array.isArray(ext) && ext.length > 0) return ext
    return NODE_FIELDS[nodeId] || []
  }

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
      if (!ref || !ref.url) return null
      return {
        url: ref.url,
        name: ref.name || ref.url.split('/').pop() || ref.url,
        ...(ref.relative ? { relative: ref.relative } : {})
      }
    }).filter(Boolean)
  }

  /** 保存失败时常驻在页面顶部的可关闭错误条；复用面板的 message/btn 样式，不随整页重绘消失。 */
  function ensureSaveErrorBar() {
    if (saveErrorNode) return saveErrorNode
    if (typeof document === 'undefined' || !document.body) return null
    var bar = document.createElement('div')
    bar.className = 'message error'
    bar.setAttribute('role', 'alert')
    bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:120;display:flex;align-items:center;gap:8px;max-width:min(680px,80vw);padding:8px 10px;box-shadow:0 8px 24px rgba(0,0,0,.35)'
    var text = document.createElement('span')
    text.setAttribute('data-save-error-text', '')
    var retry = document.createElement('button')
    retry.type = 'button'
    retry.className = 'btn small'
    retry.setAttribute('data-save-retry', '')
    retry.textContent = tr('canvas.assetRetry', '重试')
    var dismiss = document.createElement('button')
    dismiss.type = 'button'
    dismiss.className = 'btn small'
    dismiss.setAttribute('data-save-dismiss', '')
    dismiss.textContent = '×'
    dismiss.setAttribute('aria-label', tr('canvas.assetClose', '关闭'))
    bar.appendChild(text)
    bar.appendChild(retry)
    bar.appendChild(dismiss)
    bar.hidden = true
    bar.style.display = 'none'
    bar.addEventListener('click', function (event) {
      var target = event.target
      if (!target || !target.closest) return
      if (target.closest('[data-save-retry]')) { retryConfigSave(); return }
      if (target.closest('[data-save-dismiss]')) {
        configSaveError = ''
        paintSaveBar()
      }
    })
    document.body.appendChild(bar)
    saveErrorNode = bar
    return bar
  }

  function paintSaveBar() {
    if (!configSaveError) {
      if (saveErrorNode) {
        saveErrorNode.hidden = true
        saveErrorNode.style.display = 'none'
      }
      return
    }
    var bar = ensureSaveErrorBar()
    if (!bar) return
    bar.hidden = false
    bar.style.display = 'flex'
    var text = bar.querySelector('[data-save-error-text]')
    if (text) text.textContent = configSaveError
    var retry = bar.querySelector('[data-save-retry]')
    if (retry) {
      retry.disabled = configRetrying
      retry.textContent = configRetrying ? tr('canvas.styleSaving', '保存中…') : tr('canvas.assetRetry', '重试')
    }
  }

  function saveFailureText(error) {
    var message = error && error.message ? error.message : (error === undefined || error === null ? '' : String(error))
    if (DP.runtimeText) message = DP.runtimeText(message)
    return tr('canvas.styleSaveFailed', '保存失败：{error}', { error: message })
  }

  function showConfigSaveError(error) {
    configSaveError = saveFailureText(error)
    paintSaveBar()
  }

  function hideConfigSaveError() {
    configSaveError = ''
    configRetrying = false
    paintSaveBar()
  }

  function createSaveBatch(projectId) {
    var batch = { projectId: projectId || DP.state.currentId || '', sent: false, version: 0 }
    batch.promise = new Promise(function (resolve, reject) {
      batch.resolve = resolve
      batch.reject = reject
    })
    // 保存结果在此统一落到常驻错误条；调用方不接结果时也兜住未处理的 rejection。
    batch.promise.then(function (result) {
      if (batch.version > savedVersion) savedVersion = batch.version
      configRetrying = false
      if (savedVersion >= saveVersion) {
        configDirty = false
        hideConfigSaveError()
      } else paintSaveBar()
      return result
    }, function (error) {
      configRetrying = false
      if (batch.version >= savedVersion) {
        configDirty = true
        showConfigSaveError(error)
      } else paintSaveBar()
    })
    return batch
  }

  function sendSaveBatch(batch) {
    if (!batch || batch.sent) return
    batch.sent = true
    var projectId = batch.projectId || DP.state.currentId || ''
    if (!projectId) {
      configDirty = false
      configRetrying = false
      hideConfigSaveError()
      batch.resolve(null)
      return
    }
    batch.version = saveVersion
    saveInFlight += 1
    DP.api('/configs', { projectId: projectId, configs: batch.configs || DP.state.configs || {} }).then(function (result) {
      saveInFlight -= 1
      batch.resolve(result)
    }, function (error) {
      saveInFlight -= 1
      batch.reject(error)
    })
  }

  /** 立即发送挂起批次；页面隐藏时调用，避免去抖窗口里的修改随关窗丢失。 */
  function flushConfigsNow() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    if (pendingSave) {
      var batch = pendingSave
      pendingSave = null
      sendSaveBatch(batch)
      return true
    }
    if (configDirty && saveInFlight === 0) {
      sendSaveBatch(createSaveBatch(DP.state.currentId))
      return true
    }
    return false
  }

  /** 常驻错误条上的「重试」：立即写入当前 configs，成功后收条。 */
  function retryConfigSave() {
    if (configRetrying) return
    if (!configDirty && !configSaveError) return
    configRetrying = true
    paintSaveBar()
    if (!flushConfigsNow()) {
      configRetrying = false
      paintSaveBar()
    }
  }

  function hasUnflushedConfigs() {
    return configDirty || saveTimer !== null || pendingSave !== null
  }

  /** 配置层之外的兜底直写失败时也接入同一条错误条；重试会经统一入口重写当前 configs。 */
  DP.reportConfigSaveFailure = function (error) {
    configDirty = true
    showConfigSaveError(error)
  }

  /**
   * 画布节点配置的唯一落盘入口：所有调用方只改本地 state，
   * 由这里合并成一次去抖的全量 /configs 写入。失败时统一展示常驻错误条与重试，
   * 并在关窗/卸载前对未落盘批次给出提示。
   * @returns {Promise} 本批写入的结果；只关心提示的节点可以接上 then / catch。
   */
  function persistConfigs() {
    var projectId = DP.state.currentId || ''
    if (pendingSave && pendingSave.projectId && projectId && pendingSave.projectId !== projectId) {
      // 项目已切换：旧项目的挂起批次先立即落盘，避免新项目的 configs 写到旧项目。
      if (saveTimer !== null) {
        clearTimeout(saveTimer)
        saveTimer = null
      }
      var previous = pendingSave
      pendingSave = null
      sendSaveBatch(previous)
    } else if (saveTimer !== null) clearTimeout(saveTimer)
    saveVersion += 1
    configDirty = true
    if (!pendingSave) pendingSave = createSaveBatch(projectId)
    var batch = pendingSave
    batch.configs = DP.state.configs || {}
    saveTimer = setTimeout(function () {
      saveTimer = null
      pendingSave = null
      sendSaveBatch(batch)
    }, SAVE_DEBOUNCE_MS)
    return batch.promise
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', function (event) {
      if (!hasUnflushedConfigs()) return
      event.preventDefault()
      event.returnValue = ''
    })
    window.addEventListener('pagehide', flushConfigsNow)
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (typeof document.hidden === 'boolean' && document.hidden && hasUnflushedConfigs()) flushConfigsNow()
    })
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

  /** 没有画布脚本时的模型选项回退：占位 + 目录 + 目录外的历史值，规则与画布一致。 */
  function appendFallbackOptions(select, kind, current) {
    var ids = DP.mediaModelIds ? DP.mediaModelIds(kind) : []
    var seen = {}
    var placeholder = el('option')
    placeholder.value = ''
    placeholder.textContent = DP.t('canvas.modelFollowSettings')
    select.appendChild(placeholder)
    ids.forEach(function (id) {
      if (!id || seen[id]) return
      seen[id] = true
      var option = el('option')
      option.value = id
      option.textContent = id
      select.appendChild(option)
    })
    if (current && !seen[current]) {
      var legacy = el('option')
      legacy.value = current
      legacy.textContent = current
      select.appendChild(legacy)
    }
  }

  /** 空值字段的可见默认：视频分辨率跟随创作设置（默认 720p），界面不出现“未设置”的档位。 */
  function fallbackOf(field) {
    if (field.type === 'choice' && field.key === 'resolution' && DP.videoResolutionDefault) return DP.videoResolutionDefault()
    return ''
  }

  function fieldNode(field, value, options) {
    var settings = options || {}
    var wrap = el('div', 'dp-field dp-field-' + field.key)
    wrap.dataset.field = field.key
    var head = el('div', 'dp-field-head')
    var name = el('label', 'dp-field-label')
    name.textContent = DP.t(field.label)
    var controlId = 'dp-field-' + field.key
    name.setAttribute('for', controlId)
    head.appendChild(name)
    var required = isRequired(settings.nodeId, field)
    var badge = el('span', 'dp-field-badge' + (required ? ' is-required' : ' is-optional'))
    badge.textContent = required
      ? tr('canvas.fieldRequired', '必填')
      : tr('canvas.fieldOptional', '可选')
    head.appendChild(badge)
    wrap.appendChild(head)
    if (field.hint) {
      var hintText = el('span', 'dp-field-hint')
      hintText.textContent = DP.t(field.hint)
      hintText.title = hintText.textContent
      wrap.appendChild(hintText)
    }
    var errorText = ''
    var errorNode = el('span', 'dp-field-error')
    errorNode.hidden = true
    errorNode.setAttribute('role', 'alert')

    function paintError(message) {
      errorText = message
      errorNode.textContent = message
      errorNode.hidden = !message
      wrap.classList.toggle('has-error', Boolean(message))
      var input = wrap.querySelector('[data-key]')
      if (input) {
        if (message) input.setAttribute('aria-invalid', 'true')
        else input.removeAttribute('aria-invalid')
      }
    }
    wrap.paintError = paintError
    wrap.validate = function () {
      var current = value
      if (field.type === 'choice') {
        var on = wrap.querySelector('.dp-choice.is-on')
        current = on ? on.dataset.value : ''
      } else {
        var input = wrap.querySelector('[data-key]')
        if (input) current = input.value
      }
      paintError(validateField(settings.nodeId, field, current))
      return errorText
    }

    if (field.type === 'choice') {
      var group = el('div', 'dp-field-choices')
      var currentValue = value === undefined || value === null || value === '' ? fallbackOf(field) : String(value)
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
      if (field.note) {
        var choiceNote = el('span', 'dp-field-source')
        choiceNote.textContent = DP.t(field.note)
        choiceNote.title = choiceNote.textContent
        wrap.appendChild(choiceNote)
      }
      wrap.appendChild(errorNode)
      return wrap
    }

    if (field.type === 'model') {
      var select = el('select', 'dp-field-input')
      select.dataset.key = field.key
      select.id = controlId
      select.setAttribute('aria-label', DP.t(field.label))
      var current = value === undefined || value === null ? '' : String(value)
      // 选项规则只有一份（canvas.js 的 DP.modelOptionsHtml）；配置层单测只装配
      // locales/core/config，没有画布脚本时按同一套规则就地补一份。
      if (DP.modelOptionsHtml) {
        select.innerHTML = DP.modelOptionsHtml(field.modelKind, current)
      } else {
        appendFallbackOptions(select, field.modelKind, current)
      }
      select.value = current
      var modelRow = el('div', 'dp-field-inline')
      modelRow.appendChild(select)
      var sourceText = DP.modelInheritText ? DP.modelInheritText(field.modelKind, current) : ''
      if (sourceText) {
        var source = el('span', 'dp-field-source')
        source.textContent = sourceText
        source.title = sourceText
        modelRow.appendChild(source)
      }
      wrap.appendChild(modelRow)
      wrap.appendChild(errorNode)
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
    input.id = controlId
    input.setAttribute('aria-label', DP.t(field.label))
    wrap.appendChild(input)
    // 提示词框旁的即时检查：只提示、不拦截，绝不清空用户输入。
    if (field.type === 'textarea' && typeof DP.checkPromptText === 'function') {
      var advice = el('div', 'dp-prompt-advice')
      advice.hidden = true
      var updateAdvice = function () {
        var findings = DP.checkPromptText(input.value)
        advice.hidden = findings.length === 0
        advice.textContent = ''
        findings.forEach(function (finding) {
          var row = el('div', 'dp-prompt-advice-row')
          row.dataset.rule = finding.rule
          row.textContent = '· ' + finding.title + '：' + finding.detail
          row.title = finding.fix
          advice.appendChild(row)
        })
      }
      input.addEventListener('input', updateAdvice)
      updateAdvice()
      wrap.appendChild(advice)
    }
    if (field.note) {
      var note = el('span', 'dp-field-source')
      var liveSettings = (DP.state.data && DP.state.data.settings) || {}
      note.textContent = DP.t(field.note, { voice: liveSettings.ttsVoice || '' })
      note.title = note.textContent
      wrap.appendChild(note)
    }
    wrap.appendChild(errorNode)
    return wrap
  }

  function generateOf(def) {
    var generate = def && def.generate
    if (!generate || typeof generate !== 'object') return null
    var kinds = Array.isArray(generate.kinds) ? generate.kinds.filter(function (kind) {
      return typeof kind === 'string' && kind
    }) : []
    if (!kinds.length) return null
    var fallback = kinds.indexOf(generate.default) >= 0 ? generate.default : kinds[0]
    return { kinds: kinds, fallback: fallback, labels: generate.labels || {} }
  }

  function targetLabel(generate, kind) {
    var key = generate.labels[kind] || KIND_LABELS[kind] || ''
    return key ? DP.t(key) : kind
  }

  function targetOf(def) {
    var generate = generateOf(def)
    if (!generate) return ''
    var saved = DP.state['mediaTarget:' + def.id]
    return generate.kinds.indexOf(saved) >= 0 ? saved : generate.fallback
  }

  function targetRow(def) {
    var generate = generateOf(def)
    if (!generate || generate.kinds.length < 2) return ''
    var active = targetOf(def)
    return '<div class="dp-targets">' + generate.kinds.map(function (kind) {
      return '<button type="button" class="dp-target' + (kind === active ? ' is-on' : '') +
        '" data-target="' + kind + '">' + targetLabel(generate, kind) + '</button>'
    }).join('') + '</div>'
  }

  function build(def, fields) {
    var layer = DP.configLayer
    layer.innerHTML = ''
    layer.className = 'dp-config dp-ops'
    layer.dataset.node = def.id
    // 宽屏是居中模态，窄屏仍是贴着节点的抽屉：语义由 applyLayerSemantics 按宽度切换。
    layer.tabIndex = -1

    var top = el('div', 'dp-ops-top')
    var title = el('div', 'dp-ops-title')
    title.textContent = DP.t(def.titleKey || def.id)
    top.appendChild(title)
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
    expand.setAttribute('aria-expanded', layer.classList.contains('is-wide') ? 'true' : 'false')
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
    // 按节点类型分组；组标题带语义 class，样式由后续统一补。
    groupPlan(def.id, fields).forEach(function (group) {
      var section = el('section', 'dp-field-group dp-group-' + group.id)
      section.dataset.group = group.id
      var heading = el('h3', 'dp-group-title')
      var titleKey = GROUP_TITLES[group.id]
      heading.textContent = titleKey ? tr(titleKey, GROUP_FALLBACKS[group.id]) : (GROUP_FALLBACKS[group.id] || group.id)
      section.appendChild(heading)
      group.fields.forEach(function (field) {
        section.appendChild(fieldNode(field, saved[field.key], { nodeId: def.id }))
      })
      body.appendChild(section)
    })
    layer.appendChild(body)

    var foot = el('div', 'dp-ops-foot')
    var status = el('div', 'dp-config-status')
    status.hidden = true
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    foot.appendChild(status)
    var targets = el('div', 'dp-ops-targets')
    targets.innerHTML = targetRow(def)
    foot.appendChild(targets)
    // 只有声明了 generate 的节点才有生成按钮：扩展节点用自己的节点内动作。
    if (generateOf(def)) {
      var generate = el('button', 'dp-generate')
      generate.type = 'button'
      // 配置层自己处理提交（校验 + 结果回显），不带 data-act，避免与画布动作重复触发。
      generate.dataset.generate = '1'
      generate.dataset.kind = targetOf(def)
      generate.textContent = DP.t('canvas.generate')
      foot.appendChild(generate)
    }
    layer.appendChild(foot)
  }

  /** 提交前校验：标记全部字段错误，并聚焦第一个出错控件。 */
  function validateAll() {
    var layer = DP.configLayer
    if (!layer) return true
    var fields = Array.prototype.slice.call(layer.querySelectorAll('.dp-field'))
    var first = null
    fields.forEach(function (field) {
      if (typeof field.validate !== 'function') return
      var message = field.validate()
      if (message && !first) first = field
    })
    var summary = layer.querySelector('.dp-config-status')
    if (summary) {
      if (first) {
        summary.hidden = false
        summary.className = 'dp-config-status is-error'
        summary.textContent = tr('canvas.fieldErrorsSummary', '有 {count} 个字段需要修正', { count: fields.filter(function (field) { return field.classList.contains('has-error') }).length })
      } else {
        summary.hidden = true
        summary.textContent = ''
      }
    }
    if (first) {
      var target = first.querySelector('[data-key]')
      if (target && target.focus) target.focus()
      if (target && target.scrollIntoView) target.scrollIntoView({ block: 'nearest' })
      return false
    }
    return true
  }

  /** 生成结果留在配置层：成功/失败、错误摘要、详情、requestId，可复制。 */
  function showResult(kind, payload) {
    var layer = DP.configLayer
    if (!layer) return
    var box = layer.querySelector('.dp-config-result')
    if (!box) {
      box = el('div', 'dp-config-result')
      var body = layer.querySelector('.dp-ops-body')
      if (body && body.parentNode) body.parentNode.insertBefore(box, body.nextSibling)
      else layer.appendChild(box)
    }
    box.className = 'dp-config-result is-' + kind
    box.innerHTML = ''
    var head = el('div', 'dp-result-head')
    var title = el('strong', 'dp-result-title')
    title.textContent = kind === 'ok'
      ? tr('canvas.resultOk', '已提交生成')
      : tr('canvas.resultFailed', '生成失败')
    head.appendChild(title)
    if (payload && payload.requestId) {
      var rid = el('span', 'dp-result-request')
      rid.textContent = tr('canvas.resultRequestId', '请求 ID：{id}', { id: payload.requestId })
      head.appendChild(rid)
    }
    var copy = el('button', 'dp-result-copy')
    copy.type = 'button'
    copy.dataset.copyResult = '1'
    copy.textContent = tr('canvas.resultCopy', '复制')
    head.appendChild(copy)
    box.appendChild(head)
    if (payload && payload.summary) {
      var summary = el('p', 'dp-result-summary')
      summary.textContent = payload.summary
      box.appendChild(summary)
    }
    if (payload && payload.detail && payload.detail !== payload.summary) {
      var details = el('details', 'dp-result-details')
      var label = el('summary', 'dp-result-details-title')
      label.textContent = tr('canvas.resultDetail', '详情')
      details.appendChild(label)
      var pre = el('pre', 'dp-result-detail')
      pre.textContent = payload.detail
      details.appendChild(pre)
      box.appendChild(details)
    }
    box.dataset.report = JSON.stringify({ kind: kind, summary: (payload && payload.summary) || '', detail: (payload && payload.detail) || '', requestId: (payload && payload.requestId) || '' })
    box.hidden = false
  }

  function resultReport() {
    var box = DP.configLayer && DP.configLayer.querySelector('.dp-config-result')
    return box && box.dataset.report ? box.dataset.report : ''
  }

  function copyText(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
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
        else reject(new Error('copy failed'))
      } catch (error) {
        document.body.removeChild(area)
        reject(error)
      }
    })
  }

  /**
   * 提交生成：先校验，再提交一次，并把整个作业生命周期写回配置层
   * （成功 / 失败摘要、详情与 requestId），不只依赖顶部 toast。
   */
  function submitGenerate(button) {
    var layer = DP.configLayer
    var nodeId = layer ? (layer.getAttribute('data-node') || '') : ''
    if (!nodeId || !DP.state.currentId) return
    if (!validateAll()) return
    var kind = (button && button.getAttribute('data-kind')) || ''
    var nodeBag = (((DP.state.configs || {})[nodeId] || {})[nodeId]) || {}
    if (button) button.disabled = true
    showResult('pending', { summary: tr('canvas.resultPending', '正在提交…') })
    DP.api('/media', {
      projectId: DP.state.currentId,
      kind: kind,
      ...(Object.keys(nodeBag).length ? { params: nodeBag } : {})
    }).then(function (data) {
      if (button) button.disabled = false
      var job = data && data.job
      if (DP.refresh) DP.refresh()
      if (!job || !job.id) {
        showResult('ok', { summary: tr('canvas.resultOk', '已提交生成') })
        return
      }
      showResult('pending', { summary: tr('canvas.resultRunning', '任务运行中：{id}', { id: job.id }) })
      if (!DP.pollJob) return
      DP.pollJob(job.id, {
        delay: 1000,
        interval: 1500,
        shouldStop: function () { return DP.state.selectedNode !== nodeId },
        onTask: function (task) {
          if (task && task.status === 'running' && task.progress) {
            showResult('pending', { summary: tr('canvas.resultRunning', '任务运行中：{id}', { id: job.id }) + ' · ' + task.progress })
          }
        },
        onDone: function (task) {
          if (task && task.status === 'failed') {
            var detail = task.detail || ''
            showResult('error', { summary: detail || tr('canvas.resultFailed', '生成失败'), detail: detail, requestId: requestIdOf(detail) })
          } else {
            showResult('ok', { summary: tr('canvas.resultDone', '生成完成') })
          }
          if (DP.refresh) DP.refresh()
        }
      })
    }).catch(function (error) {
      if (button) button.disabled = false
      var status = error && error.status ? ' (HTTP ' + error.status + ')' : ''
      var message = (error && error.message) || String(error)
      var body = error && error.body
      var detail = body ? JSON.stringify(body, null, 2) : message
      var requestId = (error && error.requestId) || requestIdOf(message) || requestIdOf(detail)
      showResult('error', { summary: message + status, detail: detail, requestId: requestId })
    })
  }

  function placeLayer(def) {
    var pos = positionOf(def.id)
    var layer = DP.configLayer
    layer.style.left = (pos.x + pos.w / 2) + 'px'
    layer.style.top = (pos.y + pos.h + 12) + 'px'
    layer.style.width = (def.id === 'video' ? 400 : 380) + 'px'
  }

  /**
   * 三种形态：展开的宽屏配置层是居中模态（dialog + aria-modal + 焦点陷阱），
   * 窄屏是底部/侧边抽屉，其余宽度保持贴着节点的浮层（complementary）。
   * 样式由 CSS 按 is-modal / is-drawer 补齐。
   */
  function layerMode() {
    var layer = DP.configLayer
    if (layer && layer.classList.contains('is-wide')) return 'modal'
    var width = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1024
    return width < 720 ? 'drawer' : 'popover'
  }

  function applyLayerSemantics() {
    var layer = DP.configLayer
    if (!layer) return
    var mode = layerMode()
    layer.classList.toggle('is-modal', mode === 'modal')
    layer.classList.toggle('is-drawer', mode === 'drawer')
    if (mode === 'modal') {
      layer.setAttribute('role', 'dialog')
      layer.setAttribute('aria-modal', 'true')
    } else {
      layer.setAttribute('role', 'complementary')
      layer.removeAttribute('aria-modal')
    }
    if (layer.dataset.node) {
      var def = DP.NODE_MAP && DP.NODE_MAP[layer.dataset.node]
      layer.setAttribute('aria-label', DP.t(def ? (def.titleKey || def.id) : 'canvas.configTitle'))
    }
  }

  /** 模态时的焦点陷阱：Tab / Shift+Tab 只在配置层内循环。 */
  function trapFocus(event) {
    var layer = DP.configLayer
    if (!layer || !layer.classList.contains('is-modal') || event.key !== 'Tab') return false
    var focusable = Array.prototype.filter.call(
      layer.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      function (node) { return !node.disabled && !node.hidden && node.getAttribute('aria-hidden') !== 'true' }
    )
    if (!focusable.length) { layer.focus(); return true }
    var first = focusable[0]
    var last = focusable[focusable.length - 1]
    var active = document.activeElement
    if (event.shiftKey) {
      if (active === first || active === layer || !layer.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || !layer.contains(active)) {
      event.preventDefault()
      first.focus()
    }
    return false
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
      layer.classList.remove('is-on', 'is-modal', 'is-drawer')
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
    applyLayerSemantics()
    layer.style.display = 'flex'
    layer.classList.add('is-on')
  }

  DP.hideConfig = function () {
    mounted = null
    var layer = DP.configLayer
    if (!layer) return
    layer.classList.remove('is-on', 'is-modal', 'is-drawer')
    layer.style.display = 'none'
    layer.innerHTML = ''
  }

  /** 画布节点配置的唯一写入口：内联控件与配置层都走这里，避免旧快照互相覆盖。 */
  DP.storeNodeConfig = function (nodeId, key, value) {
    if (!nodeId || !key) return null
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[nodeId] || (configs[nodeId] = {})
    var fields = bag[nodeId] || (bag[nodeId] = {})
    fields[key] = value
    return persistConfigs()
  }

  /** 批量恢复节点配置（粘贴）：本地 state 合并后仍走同一个去抖写入口。 */
  DP.storeNodeConfigs = function (entries) {
    if (Array.isArray(entries)) {
      var configs = DP.state.configs || (DP.state.configs = {})
      entries.forEach(function (entry) {
        if (!entry || !entry.id) return
        configs[entry.id] = entry.config ? JSON.parse(JSON.stringify(entry.config)) : {}
      })
    }
    return persistConfigs()
  }

  function store(nodeId, key, value) {
    DP.storeNodeConfig(nodeId, key, value)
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
        externalUrl: row.externalUrl || '',
        createdAt: row.createdAt || ''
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
        externalUrl: row.externalUrl || '',
        createdAt: row.createdAt || ''
      })
    })
    return rows
  }

  /** 有 createdAt 的行按时间从新到旧，其余保持原有剧集顺序：不额外请求接口。 */
  function sortRows(rows) {
    var timed = []
    var pending = []
    rows.forEach(function (row) {
      if (row.createdAt) timed.push(row)
      else pending.push(row)
    })
    timed.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)) })
    return timed.concat(pending)
  }

  function assetGroups(data) {
    var rows = sortRows(unifiedRows(data))
    var labels = {
      all: 'canvas.assetAll', portraits: 'canvas.assetPeople', scenes: 'canvas.assetScenes',
      frames: 'canvas.assetFrames', videos: 'canvas.assetVideos', audios: 'canvas.assetAudios',
      finals: 'canvas.assetFinals', uploads: 'canvas.assetUploads', references: 'canvas.assetReferences'
    }
    return Object.keys(labels).map(function (key) {
      return { key: key, label: labels[key], rows: key === 'all' ? rows : sortRows(rows.filter(function (row) { return row.group === key })) }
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

  /** 空态与读取失败都给下一步：重试或到设置里检查目录，而不是只剩一句提示。 */
  function emptySpaceHtml() {
    if (assetLoadError) {
      return '<div class="dp-asset-empty"><div>' + DP.esc(DP.t('canvas.assetLoadFailed', { error: DP.runtimeText(assetLoadError) })) + '</div>' +
        '<div class="dp-asset-empty-actions">' +
        '<button type="button" class="dp-asset-refresh" data-asset-retry="1">' + DP.esc(DP.t('canvas.assetRetry')) + '</button>' +
        '<button type="button" class="dp-asset-refresh" data-asset-settings="1">' + DP.esc(DP.t('canvas.assetOpenSettings')) + '</button></div></div>'
    }
    return '<div class="dp-asset-empty"><div>' + DP.esc(DP.t('canvas.assetEmpty')) + '</div>' +
      '<div class="dp-asset-empty-hint">' + DP.esc(DP.t('canvas.assetEmptyHint')) + '</div>' +
      '<div class="dp-asset-empty-actions">' +
      '<button type="button" class="dp-asset-upload">' + DP.esc(DP.t('canvas.assetUpload')) + '</button>' +
      '<button type="button" class="dp-asset-refresh" data-asset-settings="1">' + DP.esc(DP.t('canvas.assetOpenSettings')) + '</button></div></div>'
  }

  /** 媒体网关未接入时提示生成产物需要先配置，并给出直达设置的入口。 */
  function renderAssetNotice(dialog) {
    var notice = dialog.querySelector('.dp-asset-notice')
    if (!notice) return
    var media = DP.mediaStatus ? DP.mediaStatus() : { available: true }
    notice.hidden = Boolean(media.available)
    if (media.available) {
      notice.innerHTML = ''
      return
    }
    notice.innerHTML = '<span>' + DP.esc(DP.t('canvas.assetNoMedia')) + '</span>' +
      '<button type="button" class="dp-asset-refresh" data-asset-settings="1">' + DP.esc(DP.t('canvas.assetOpenSettings')) + '</button>'
    notice.title = DP.runtimeText(media.detail || '')
  }

  function renderAssetAlert(dialog) {
    var alert = dialog.querySelector('.dp-asset-alert')
    if (!alert) return
    alert.hidden = !assetUploadError
    alert.textContent = assetUploadError || ''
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
    renderAssetAlert(dialog)
    renderAssetNotice(dialog)
    if (items.length === 0) {
      grid.innerHTML = emptySpaceHtml()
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
    assetLoadError = ''
    assetUploadError = ''
    var mask = document.getElementById('drama-asset-modal')
    var grid = mask && mask.querySelector('.dp-asset-grid')
    var alert = mask && mask.querySelector('.dp-asset-alert')
    if (alert) {
      alert.hidden = true
      alert.textContent = ''
    }
    if (grid) grid.innerHTML = '<div class="dp-asset-empty">' + DP.t('canvas.loading') + '</div>'
    return DP.api('/assets?id=' + encodeURIComponent(DP.state.currentId)).then(function (data) {
      assetCache = data
      renderAssetModal()
    }).catch(function (error) {
      assetCache = { media: {}, library: { entries: [], folders: [] } }
      assetLoadError = error.message
      renderAssetModal()
    })
  }

  /** 资产库里的「打开设置」：按设置页导航语义离开项目，落到媒体目录分区。 */
  function openSettingsFromAssets() {
    closeAssetModal()
    DP.state.view = 'settings'
    DP.state.settingsSection = 'directory'
    DP.state.currentId = ''
    DP.state.detail = null
    DP.state.selectedNode = ''
    DP.state.addPanel = false
    DP.state.message = null
    DP.render()
  }

  function closeAssetModal() {
    var mask = document.getElementById('drama-asset-modal')
    if (mask) mask.parentNode.removeChild(mask)
    assetOpen = false
    assetPicked = null
    assetLoadError = ''
    assetUploadError = ''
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
    assetLoadError = ''
    assetUploadError = ''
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
      '<div class="dp-asset-alert" hidden></div>' +
      '<div class="dp-asset-notice" hidden></div>' +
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

  /** 参考地址是否可用：公网 http(s) 或本机媒体地址（生成时自动上传换取公网地址），其它相对/协议地址拒绝。 */
  function referenceUrlUsable(url) {
    if (/^https?:\/\//i.test(url)) return true
    if (/^\/drama-(asset|media)\//i.test(url)) return true
    return false
  }

  function addReference(nodeId, url, name, relative) {
    if (!nodeId || !url) return
    if (!referenceUrlUsable(url)) {
      DP.setMessage('error', DP.t('canvas.assetPublicUrlRequired'))
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[nodeId] || (configs[nodeId] = {})
    var fields = bag[nodeId] || (bag[nodeId] = {})
    var list = Array.isArray(fields.references) ? fields.references.slice() : []
    if (list.some(function (ref) { return ref.url === url })) return
    var entry = { url: url, name: name || url.split('/').pop() || url }
    if (relative) entry.relative = relative
    list.push(entry)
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
      allowLocal: true,
      ...(item.folderId ? { folderId: item.folderId } : {})
    }).then(function (data) {
      addReference(nodeId, data.url, item.name, data.relative || item.relative)
      closeAssetModal()
    }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  function uploadFiles(files) {
    var list = Array.prototype.slice.call(files || [])
    if (!list.length) return
    var folder = currentFolderId()
    assetUploadError = ''
    var failures = []
    var chain = Promise.resolve()
    list.forEach(function (file) {
      chain = chain.then(function () {
        var query = 'projectId=' + encodeURIComponent(DP.state.currentId) +
          (folder ? '&folder=' + encodeURIComponent(folder) : '')
        return DP.upload('/asset-upload', file, { query: query }).catch(function (error) {
          // 单个文件失败不拖垮整批：收齐原因，成功后仍刷新列表展示已上传的部分。
          failures.push(file.name + DP.t('canvas.assetFailSeparator') + error.message)
        })
      })
    })
    chain.then(function () { return reloadAssets() }).then(function () {
      if (!failures.length) return
      assetUploadError = DP.t('canvas.assetUploadFailed', { error: failures.join(DP.t('canvas.assetFailSeparator')) })
      renderAssetModal()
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
      var field = target.closest ? target.closest('.dp-field') : null
      if (field && typeof field.validate === 'function' && field.classList.contains('has-error')) field.validate()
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
      var field = target.closest ? target.closest('.dp-field') : null
      if (field && typeof field.validate === 'function' && field.classList.contains('has-error')) field.validate()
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
      DP.upload('/reference-upload', file, { query: 'projectId=' + encodeURIComponent(DP.state.currentId) }).then(function (data) {
        addReference(DP.state.selectedNode, data.url, (data.entry && data.entry.name) || file.name, data.entry && data.entry.relative)
      }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
    }
  })

  document.addEventListener('keydown', function (event) {
    if (trapFocus(event)) return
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
        var expandButton = target.closest('[data-expand]')
        expandButton.setAttribute('aria-expanded', layer.classList.contains('is-wide') ? 'true' : 'false')
        applyLayerSemantics()
        if (layer.classList.contains('is-modal')) layer.focus()
        return
      }
      if (target.closest('[data-copy-result]')) {
        var report = resultReport()
        if (report) {
          copyText(report).then(function () {
            var copyButton = layer.querySelector('[data-copy-result]')
            if (copyButton) copyButton.textContent = tr('canvas.resultCopied', '已复制')
          }).catch(function () {
            DP.setMessage('error', tr('canvas.resultCopyFailed', '复制失败，请手动选择错误文本'))
          })
        }
        return
      }
      var generateButton = target.closest('.dp-generate')
      if (generateButton) {
        submitGenerate(generateButton)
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
        var targetGenerate = layer.querySelector('.dp-generate')
        if (targetGenerate) targetGenerate.dataset.kind = targetChip.dataset.target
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
    if (target.closest('[data-asset-retry]')) { reloadAssets(); return }
    if (target.closest('[data-asset-settings]')) { openSettingsFromAssets(); return }
    if (target.closest('.dp-asset-refresh')) {
      reloadAssets()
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
      DP.prompt(DP.t('canvas.assetNewFolderPrompt'), '').then(function (name) {
        if (!name || !String(name).trim()) return
        return DP.api('/asset-folders', { projectId: DP.state.currentId, name: String(name).trim() }).then(function () { return reloadAssets() }).catch(function (error) {
          DP.setMessage('error', error.message)
        })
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
      DP.confirm(DP.t('canvas.assetDeleteFolderConfirm'), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
        if (!yes) return
        DP.api('/asset-folders/delete', { projectId: DP.state.currentId, id: deleteFolder.getAttribute('data-folder-delete') }).then(function () { return reloadAssets() }).catch(function (error) {
          DP.setMessage('error', error.message)
        })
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