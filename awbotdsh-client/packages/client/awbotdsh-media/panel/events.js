(function () {
  'use strict'

  var DP = window.DramaPanel
  var state = DP.state

  /** 离开画布时同时清掉多选与撤销入口，避免带进另一个项目的布局。 */
  function resetCanvasSelection() {
    if (DP.clearCanvasSelection) DP.clearCanvasSelection()
    else {
      state.selection = []
      state.selectedNode = ''
    }
    state.marquee = null
  }

  function readValue(id) {
    var node = document.getElementById(id)
    return node ? String(node.value || '') : ''
  }

  /* ── 项目风格就地编辑 ───────────────────────────────────── */

  function styleStartEdit() {
    var project = DP.projectOf()
    if (!project) return
    var style = project.style || {}
    state.styleEdit = true
    state.styleStatus = ''
    state.styleError = ''
    // 草稿初值是项目当前 style：未改动的字段不会误标成未保存。
    state.styleDraft = {
      aspectRatio: style.aspectRatio || '',
      targetEpisodes: style.targetEpisodes,
      targetBeats: style.targetBeats,
      genre: style.genre || ''
    }
  }

  function styleStopEdit() {
    state.styleEdit = false
    state.styleDraft = null
    state.styleStatus = ''
    state.styleError = ''
  }

  function styleSaveError(key) {
    state.styleStatus = 'error'
    state.styleError = DP.t(key)
    DP.render()
  }

  function applyStyleDraftField(field) {
    var key = field && field.getAttribute ? field.getAttribute('data-style-field') : ''
    if (!key) return false
    var draft = state.styleDraft || (state.styleDraft = {})
    draft[key] = field.value
    if (DP.syncStyleDraftStatus) DP.syncStyleDraftStatus()
    return true
  }

  /* ── 任务中心：复制报告 / 跳回节点 ───────────────────────── */

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text)
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea')
      area.value = text
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (error) { ok = false }
      document.body.removeChild(area)
      if (ok) resolve()
      // 无剪贴板权限时给调用方一个可识别的标记，避免把提示语再包一层「复制失败」。
      else reject(new Error('copy-unsupported'))
    })
  }

  function copyFailureText(error) {
    var message = error && error.message ? error.message : ''
    if (!message || message === 'copy-unsupported') return DP.t('tasks.copyUnsupported')
    return DP.t('tasks.copyFailed', { error: message })
  }

  /* ── 画布 → 图片编辑器入口 ─────────────────────────────────
   * 消息只带类型，目标项目与可选图片先写入 localStorage，由编辑器挂载时读取
   * 并删除。键名与 src/client/editor/entry-context.ts 的常量必须一致。
   */
  var IMAGE_EDITOR_ENTRY_KEY = 'awbotdsh-media:image-editor-entry'

  function storeImageEditorEntry(projectId, relative) {
    try {
      if (!projectId) {
        window.localStorage.removeItem(IMAGE_EDITOR_ENTRY_KEY)
        return
      }
      window.localStorage.setItem(IMAGE_EDITOR_ENTRY_KEY, JSON.stringify({
        projectId: projectId,
        relative: relative || '',
        at: Date.now()
      }))
    } catch (error) {
      // 存储不可用（隐私模式/配额）时仍打开编辑器，只是没有入口上下文。
    }
  }

  /** 记住入口上下文再请宿主切到图片编辑器；没有项目上下文时清掉旧入口。 */
  function openImageEditorWith(projectId, relative) {
    storeImageEditorEntry(projectId, relative)
    window.parent.postMessage({ type: DP.PROTOCOL.openImageEditor }, window.location.origin)
  }

  function jobById(id) {
    var jobs = (state.data && state.data.jobs) || []
    for (var i = 0; i < jobs.length; i += 1) {
      if (jobs[i] && jobs[i].id === id) return jobs[i]
    }
    return null
  }

  /* ── 通用节点动作分派 ───────────────────────────────────────
   * 节点文件只声明 actions，按钮写 data-act="node:<nodeId>:<action>"；
   * 失败转成可操作提示，不让单个节点把画布打崩。
   */
  function nodeActionError(error) {
    var message = error && error.message ? error.message : String(error || '')
    if (DP.setMessage) DP.setMessage('error', DP.t('node.actionFailed', { error: message }))
    else if (window.console) window.console.error('[drama] node action failed:', error)
  }

  function dispatchNodeAction(action, button) {
    if (!action || action.indexOf('node:') !== 0) return false
    var parts = action.slice('node:'.length).split(':')
    var nodeId = parts.shift() || ''
    var name = parts.join(':')
    if (!nodeId || !name) {
      if (DP.setMessage) DP.setMessage('error', DP.t('node.actionMissing'))
      return true
    }
    var handlers = DP.NODE_ACTIONS && DP.NODE_ACTIONS[nodeId]
    var handler = handlers && handlers[name]
    if (typeof handler !== 'function') {
      if (DP.setMessage) DP.setMessage('error', DP.t('node.actionUnknown', { node: nodeId, action: name }))
      return true
    }
    try {
      var result = handler(button, state)
      if (result && typeof result.catch === 'function') result.catch(nodeActionError)
    } catch (error) {
      nodeActionError(error)
    }
    return true
  }

  /** 失败任务跳回画布对应节点；节点不存在时返回 false，由调用方只复制报告。 */
  function focusJobNode(nodeId) {
    var def = DP.NODE_MAP && DP.NODE_MAP[nodeId]
    if (!def) return false
    state.projectTab = 'canvas'
    if (!state.positions[nodeId]) {
      var beforeFocus = DP.canvasSnapshot ? DP.canvasSnapshot() : null
      state.positions[nodeId] = DP.placeNode(def)
      if (DP.recordCanvasHistory) DP.recordCanvasHistory(beforeFocus)
      DP.savePositions()
    }
    if (DP.setCanvasSelection) DP.setCanvasSelection([nodeId], nodeId)
    else state.selectedNode = nodeId
    DP.render()
    // 标记已适配，避免随后的 fitView 把视图缩回全局。
    DP.state.fittedFor = DP.state.currentId
    if (DP.centerNode) DP.centerNode(nodeId)
    return true
  }

  function numberValue(id) {
    var value = Number(readValue(id))
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined
  }

  function checkedValue(id) {
    var node = document.getElementById(id)
    return node ? node.checked === true : false
  }

  function promptInputOf(key) {
    return document.querySelector('[data-prompt-input="' + key + '"]')
  }

  function promptStatusOf(key, text, isError) {
    var node = document.querySelector('[data-prompt-item="' + key + '"] [data-prompt-status]')
    if (!node) return
    node.textContent = text
    node.className = 'hint prompt-status' + (isError ? ' bad' : '')
  }

  function promptBadgeOf(key, overridden) {
    var node = document.querySelector('[data-prompt-item="' + key + '"] [data-prompt-badge]')
    if (!node) return
    node.style.display = overridden ? '' : 'none'
  }

  function promptItemOf(payload, key) {
    var items = (payload && payload.items) || []
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].key === key) return items[i]
    }
    return null
  }

  function promptLabelOf(key) {
    var label = DP.t('prompts.item.' + key + '.label')
    return label === 'prompts.item.' + key + '.label' ? key : label
  }

  function doImport(autoIngest) {
    var text = readValue('import-source')
    if (!text.trim()) { DP.notify('error', 'message.sourceRequired'); return }
    DP.api('/saveSource', { projectId: state.currentId, text: text }).then(function () {
      state.importOpen = false
      if (autoIngest) return DP.api('/ingest', { projectId: state.currentId })
      return null
    }).then(function (data) {
      DP.notify('ok', data && data.job ? 'message.sourceSavedWithJob' : 'message.sourceSaved', data && data.job ? { id: data.job.id } : {})
      DP.refresh()
    }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  DP.app.addEventListener('change', function (event) {
    var target = event.target
    if (!target) return
    if ((target.id === 'new-file' || target.id === 'import-file') && target.files && target.files[0]) {
      var file = target.files[0]
      file.text().then(function (text) {
        var area = document.getElementById(target.id === 'new-file' ? 'new-source' : 'import-source')
        if (area) area.value = text
        if (target.id === 'new-file') {
          var title = document.getElementById('new-title')
          if (title && !title.value) title.value = file.name.replace(/\.[^.]+$/, '')
        }
      }).catch(function (error) { DP.setMessage('error', error.message) })
    }
  })

  /** AI 剪映自动化表单：把输入写回 state，并折成服务端入参。 */
  function automationPayload() {
    var auto = DP.state.automation
    auto.brief = readValue('vcai-brief')
    auto.media = readValue('vcai-media')
    auto.aspect = readValue('vcai-aspect') || auto.aspect
    auto.style = readValue('vcai-style') || auto.style
    auto.duration = readValue('vcai-duration') || auto.duration
    var nameInput = document.getElementById('vcai-template-name')
    if (nameInput) auto.templateName = String(nameInput.value || '').trim()
    var mediaPaths = String(auto.media || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean)
    return {
      brief: auto.brief,
      aspect: auto.aspect,
      style: auto.style,
      targetDurationSec: Number(auto.duration) || 30,
      mediaPaths: mediaPaths,
      templateId: auto.templateId || '',
      generatePreview: readValue('vcai-preview') !== '0',
      openEditor: readValue('vcai-open') === '1'
    }
  }

  /** 保存当前制作表单输入，切换页签或套模板时不丢内容。 */
  function captureAutomationForm() {
    var auto = DP.state.automation
    var brief = document.getElementById('vcai-brief')
    var media = document.getElementById('vcai-media')
    var aspect = document.getElementById('vcai-aspect')
    var style = document.getElementById('vcai-style')
    var duration = document.getElementById('vcai-duration')
    var templateName = document.getElementById('vcai-template-name')
    var coverPath = document.getElementById('vcai-cover-path')
    if (brief) auto.brief = brief.value
    if (media) auto.media = media.value
    if (aspect && aspect.value) auto.aspect = aspect.value
    if (style && style.value) auto.style = style.value
    if (duration && duration.value) auto.duration = duration.value
    if (templateName) auto.templateName = String(templateName.value || '').trim()
    if (coverPath) auto.templateCoverPath = String(coverPath.value || '').trim()
  }

  /** 选中精选模板：回填画幅/风格/时长，空主题时用模板示例，并进入深度制作。 */
  function chooseAipddCutTemplate(id) {
    captureAutomationForm()
    var auto = DP.state.automation
    var templates = (auto.library && auto.library.templates) || []
    var template = null
    for (var i = 0; i < templates.length; i += 1) {
      if (templates[i].id === id) { template = templates[i]; break }
    }
    auto.templateId = template ? template.id : ''
    auto.customTemplateId = ''
    if (template) {
      auto.aspect = template.aspect
      auto.style = template.style
      auto.duration = String(template.targetDurationSec || 30)
      if (!auto.brief) auto.brief = template.exampleBrief || ''
    }
    auto.mode = 'featured'
    auto.tab = 'library'
    DP.render()
  }

  /** 使用自建模板：回填类型/风格/画幅/时长/口播稿，模板本身不再上传 templateId。 */
  function useCustomAipddCutTemplate(id) {
    captureAutomationForm()
    var auto = DP.state.automation
    var templates = (auto.library && auto.library.customTemplates) || []
    var template = null
    for (var i = 0; i < templates.length; i += 1) {
      if (templates[i].id === id) { template = templates[i]; break }
    }
    if (!template) return
    auto.templateId = ''
    auto.customTemplateId = template.id
    auto.templateType = template.type || 'voiceover'
    auto.style = template.style || template.type || auto.style
    auto.aspect = template.aspect || auto.aspect
    auto.duration = String(template.targetDurationSec || auto.duration || 30)
    if (template.brief) auto.brief = template.brief
    // 熔炼进模板的参考材料（方法与工作流要点）注入简介，规划时一并使用。
    var reference = template.sections && template.sections.length
      ? template.sections.map(function (section) { return '## ' + section.title + '\n' + section.body }).join('\n\n')
      : ''
    if (reference) auto.brief = [auto.brief, reference].filter(Boolean).join('\n\n')
    if (template.mediaHint) auto.media = template.mediaHint
    if (template.cover) auto.templateCoverKind = template.cover.kind
    auto.mode = 'custom'
    auto.tab = 'library'
    DP.render()
  }

  /** 创建模板 / 保存为我的模板共用：把当前输入折成自建模板载荷。 */
  function customTemplatePayload(name) {
    var auto = DP.state.automation
    var coverKind = auto.templateCoverKind || ''
    var coverPath = readValue('vcai-cover-path') || auto.templateCoverPath || ''
    return {
      action: 'create',
      name: name,
      type: auto.templateType || auto.style || 'voiceover',
      brief: readValue('vcai-brief') || auto.brief || '',
      aspect: readValue('vcai-aspect') || auto.aspect || '',
      targetDurationSec: Number(readValue('vcai-duration')) || Number(auto.duration) || 30,
      mediaHint: readValue('vcai-media') || auto.media || '',
      ...(readValue('vcai-sections').trim() ? { sections: readValue('vcai-sections') } : {}),
      ...(coverKind && coverPath.trim() ? { coverKind: coverKind, coverPath: coverPath.trim() } : {})
    }
  }

  /** 同名自建模板只保留一份：分镜与生成都会触发保存，避免重复建模板。 */
  function customTemplateByName(name) {
    var templates = (DP.state.automation.library && DP.state.automation.library.customTemplates) || []
    var wanted = String(name || '').trim()
    for (var i = 0; i < templates.length; i += 1) {
      if (String(templates[i].name || '').trim() === wanted) return templates[i]
    }
    return null
  }

  /** 生成前先存自建模板；失败只提示，不阻断后面的分镜与草稿。 */
  function saveCustomTemplateBeforeRun() {
    var auto = DP.state.automation
    if (auto.mode !== 'create') return Promise.resolve(null)
    var label = document.getElementById('vcai-template-name')
    if (label) auto.templateName = String(label.value || '').trim()
    var name = String(auto.templateName || '').trim()
    if (!name) return Promise.resolve(null)
    var existing = customTemplateByName(name)
    if (existing) {
      auto.customTemplateId = existing.id
      return Promise.resolve(null)
    }
    return DP.api('/aipddcut/templates', customTemplatePayload(name)).then(function (data) {
      if (data && data.template && data.template.id) auto.customTemplateId = data.template.id
      DP.loadAipddCutLibrary()
      return data
    }).catch(function (error) {
      DP.notify('error', 'vc.templateSaveFailed', { error: error && error.message ? error.message : String(error) })
      return null
    })
  }

  /** 结果区「保存为我的模板」：名字取模板名，未填时退回当前主题首行。 */
  function saveCurrentAsTemplate() {
    var auto = DP.state.automation
    var label = document.getElementById('vcai-template-name')
    if (label) auto.templateName = String(label.value || '').trim()
    var name = String(auto.templateName || '').trim() || String(auto.brief || '').split(/\r?\n/)[0].slice(0, 20)
    if (!name) { DP.notify('error', 'vc.templateNameRequired'); return }
    DP.api('/aipddcut/templates', customTemplatePayload(name)).then(function () {
      DP.notify('ok', 'vc.templateSaved')
      DP.loadAipddCutLibrary()
    }).catch(function (error) { DP.setMessage('error', error.message) })
  }

  /** AI 创建模板：需求 + 用户自选的文本模型 → 草稿（不保存，确认后回填）。 */
  function planTemplateWithAi() {
    var auto = DP.state.automation
    var request = readValue('vcai-ai-request').trim()
    var model = readValue('vcai-ai-model')
    auto.aiRequest = request
    auto.aiModel = model
    if (!request) { DP.notify('error', 'vc.aiCreateRequestRequired'); DP.render(); return }
    auto.aiBusy = true
    auto.aiError = ''
    DP.render()
    DP.api('/aipddcut/templates', { action: 'ai-plan', request: request, model: model }).then(function (data) {
      auto.aiBusy = false
      auto.aiDraft = data && data.draft ? data.draft : null
      DP.render()
    }).catch(function (error) {
      auto.aiBusy = false
      auto.aiError = error && error.message ? error.message : String(error)
      DP.render()
    })
  }

  /** 把 AI 草稿回填到表单字段，用户仍可修改后再保存。 */
  function applyAiTemplateDraft() {
    var auto = DP.state.automation
    var draft = auto.aiDraft
    if (!draft) return
    auto.templateName = draft.name || auto.templateName
    auto.templateType = draft.type || auto.templateType
    auto.style = draft.type || auto.style
    auto.aspect = draft.aspect || auto.aspect
    auto.duration = String(draft.targetDurationSec || auto.duration)
    auto.brief = draft.brief || auto.brief
    auto.media = draft.mediaHint || auto.media
    DP.notify('ok', 'vc.aiApplied')
    DP.render()
  }

  /** 结果区「保存为预设」：直接拿这条生成记录的 id 回存成可复用结构。 */
  function saveRecordAsPreset(recordId) {
    var id = recordId || DP.state.automation.automationId || ''
    if (!id) return
    DP.prompt(DP.t('vc.presetNamePrompt'), '', { title: DP.t('vc.presetNamePrompt') }).then(function (name) {
      if (name === null) return
      var title = String(name || '').trim()
      return DP.api('/aipddcut/presets', {
        action: 'create_from_automation',
        automationId: id,
        ...(title ? { name: title } : {})
      }).then(function () {
        DP.notify('ok', 'vc.presetCreated')
        DP.loadAipddCutLibrary()
      }).catch(function (error) { DP.setMessage('error', error.message) })
    })
  }

  function promptInputOf(key) {
    return document.querySelector('[data-prompt-input="' + key + '"]')
  }

  function promptStatusOf(key, text, isError) {
    var node = document.querySelector('[data-prompt-item="' + key + '"] [data-prompt-status]')
    if (!node) return
    node.textContent = text
    node.className = 'hint prompt-status' + (isError ? ' bad' : '')
  }

  function promptBadgeOf(key, overridden) {
    var node = document.querySelector('[data-prompt-item="' + key + '"] [data-prompt-badge]')
    if (!node) return
    node.style.display = overridden ? '' : 'none'
  }

  function promptItemOf(payload, key) {
    var items = (payload && payload.items) || []
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].key === key) return items[i]
    }
    return null
  }

  function promptLabelOf(key) {
    var label = DP.t('prompts.item.' + key + '.label')
    return label === 'prompts.item.' + key + '.label' ? key : label
  }

  function doImport(autoIngest) {
    var text = readValue('import-source')
    if (!text.trim()) { DP.notify('error', 'message.sourceRequired'); return }
    DP.api('/saveSource', { projectId: state.currentId, text: text }).then(function () {
      state.importOpen = false
      if (autoIngest) return DP.api('/ingest', { projectId: state.currentId })
      return null
    }).then(function (data) {
      DP.notify('ok', data && data.job ? 'message.sourceSavedWithJob' : 'message.sourceSaved', data && data.job ? { id: data.job.id } : {})
      DP.refresh()
    }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  DP.app.addEventListener('click', function (event) {
    var button = event.target.closest('[data-act]')
    if (!button) return
    var action = button.getAttribute('data-act')
    var id = button.getAttribute('data-id') || state.currentId
    var episode = Number(button.getAttribute('data-episode') || 0)
    var kind = button.getAttribute('data-kind') || ''
    var job = button.getAttribute('data-job') || ''

    // 页内 AI Agent 按钮：通知宿主把当前功能页移入右栏三栏。
    if (action === 'ai-agent') {
      var aiKind = button.getAttribute('data-kind') || ''
      var aiTitle = button.getAttribute('data-title') || ''
      if (aiKind) {
        try {
          window.parent.postMessage({ type: 'awbotdsh-ai-surface:open', kind: aiKind, title: aiTitle }, window.location.origin)
        } catch (error) { /* 独立打开面板时没有宿主 */ }
      }
      return
    }

    // 通用节点动作最先分派，避免落到具体节点的 if 链里被误吞。
    if (dispatchNodeAction(action, button)) return

    // 剪辑草稿目录：宿主原生文件夹选择器，选完回填输入框（也可手动输入路径）。
    if (action === 'pick-aipddcut-dir') {
      var dirInput = document.getElementById('set-aipddcut-dir')
      if (typeof DP.pickDirectory === 'function') {
        DP.pickDirectory().then(function (picked) {
          if (typeof picked !== 'string' || picked === '') return
          var current = document.getElementById('set-aipddcut-dir') || dirInput
          if (current) current.value = picked
        })
      }
      return
    }

    if (action === 'close-import') {
      if (event.target.closest('[data-no-close]') && event.target !== button) return
      state.importOpen = false
      DP.render()
      return
    }
    if (action === 'nav') {
      var targetView = button.getAttribute('data-view') || 'home'
      // 从设置页返回首页时，如果是从 AI 剪映自动化等整屏视图进来的，回到原视图。
      if (state.view === 'settings' && targetView === 'home' && state.settingsReturnView) {
        targetView = state.settingsReturnView
        state.settingsReturnView = ''
      }
      var previousView = state.view
      state.view = targetView
      state.currentId = ''
      state.detail = null
      state.message = null
      resetCanvasSelection()
      state.promptLibrary = null
      state.promptLibraryFor = ''
      DP.render()
      if (state.view === 'home') DP.requestComfyProbe()
      // 深链或「返回首页」回到 3D 服装设计视图时，补齐项目选择并拉取环境与款式。
      if (state.view === 'garment') {
        var navProjects = (state.data && state.data.projects) || []
        var navAlive = navProjects.some(function (project) { return project.id === state.garment.projectId })
        if (!navAlive) state.garment.projectId = navProjects.length > 0 ? navProjects[0].id : ''
        var enterGarment = previousView !== 'garment'
        if (enterGarment || state.garment.envFor !== state.garment.projectId) {
          if (DP.requestGarmentEnv) DP.requestGarmentEnv()
        }
        if (enterGarment || state.garment.stylesFor !== state.garment.projectId) {
          if (DP.requestGarmentList) DP.requestGarmentList()
        }
      }
      return
    }
    if (action === 'open-tools') {
      window.parent.postMessage({ type: DP.PROTOCOL.openTools, projectId: '', category: 'video' }, window.location.origin)
      return
    }
    // 兼容旧深链：首页已不再有「图像创作工具」卡片，图片能力并入编辑器的「AI图像工具」。
    if (action === 'open-image-tools') {
      window.parent.postMessage({ type: DP.PROTOCOL.openTools, projectId: '', category: 'image' }, window.location.origin)
      return
    }
    if (action === 'open-canvas') {
      state.view = 'projects'
      state.currentId = ''
      state.detail = null
      state.message = null
      DP.render()
      return
    }
    if (action === 'open-comfyui') {
      if (state.comfyOpening || !state.comfyReady) return
      state.comfyOpening = true
      state.comfyOpeningPhase = 'opening'
      state.message = null
      DP.render()
      window.parent.postMessage({ type: DP.PROTOCOL.openComfyUI }, window.location.origin)
      return
    }
    if (action === 'open-comfy-market') {
      window.parent.postMessage({ type: DP.PROTOCOL.openComfyMarket }, window.location.origin)
      return
    }
    if (action === 'open-compute-settings') {
      window.parent.postMessage({ type: DP.PROTOCOL.openComputeSettings }, window.location.origin)
      return
    }
    if (action === 'open-stage') {
      // 合并页的导演台入口：用 3D 页里选中的项目；项目视图的旧入口仍回退 currentId。
      var stageProject = state.pro3d.projectId || state.currentId || ''
      window.parent.postMessage({ type: DP.PROTOCOL.openStage, projectId: stageProject }, window.location.origin)
      return
    }
    if (action === 'open-stage-garment') {
      // 3D 服装设计入口：用服装页里选中的项目；项目视图的旧入口仍回退 currentId。
      var garmentProject = state.garment.projectId || state.currentId || ''
      window.parent.postMessage({ type: DP.PROTOCOL.openGarment, projectId: garmentProject }, window.location.origin)
      return
    }
    if (action === 'open-garment') {
      state.view = 'garment'
      state.currentId = ''
      state.detail = null
      state.message = null
      resetCanvasSelection()
      var garmentProjects = (state.data && state.data.projects) || []
      var garmentAlive = garmentProjects.some(function (project) { return project.id === state.garment.projectId })
      if (!garmentAlive) state.garment.projectId = garmentProjects.length > 0 ? garmentProjects[0].id : ''
      DP.render()
      if (DP.requestGarmentEnv) DP.requestGarmentEnv()
      if (DP.requestGarmentList) DP.requestGarmentList()
      return
    }
    if (action === 'garment-env-refresh') {
      if (DP.requestGarmentEnv) DP.requestGarmentEnv()
      return
    }
    if (action === 'garment-create') {
      var garment = state.garment
      var garmentId = garment.projectId || ''
      if (!garmentId || garment.busy) return
      var askTitle = typeof DP.prompt === 'function'
        ? DP.prompt(DP.t('garment.newPrompt'), '', { title: DP.t('garment.new'), confirmLabel: DP.t('garment.new') })
        : Promise.resolve(window.prompt ? window.prompt(DP.t('garment.newPrompt'), '') : null)
      askTitle.then(function (input) {
        if (input === null) return
        var title = String(input || '').trim() || DP.t('garment.titleDefault')
        garment.busy = true
        state.message = null
        DP.render()
        return DP.api('/garment-create', { projectId: garmentId, title: title }).then(function (data) {
          garment.busy = false
          var created = data && data.garment ? data.garment : null
          state.message = { kind: 'ok', key: 'garment.newCreated', params: { title: created && created.title ? created.title : title } }
          DP.render()
          if (DP.requestGarmentList) return DP.requestGarmentList()
          return null
        }).catch(function (error) {
          garment.busy = false
          DP.setMessage('error', DP.t('garment.createError', { error: (error && error.message) || DP.t('node.errorUnknown') }))
        })
      })
      return
    }
    if (action === 'open-image-editor') {
      openImageEditorWith(button.getAttribute('data-project') || '', button.getAttribute('data-relative') || '')
      return
    }
    if (action === 'home-section-toggle') {
      var groupId = button.getAttribute('data-group') || ''
      if (!groupId) return
      state.homeCollapsed[groupId] = !state.homeCollapsed[groupId]
      try { window.localStorage.setItem('media.home.collapsed', JSON.stringify(state.homeCollapsed)) } catch (error) { /* 隐私模式下只影响记忆 */ }
      DP.render()
      return
    }
    if (action === 'open-aipddcut-ai') {
      state.view = 'aipddcut-ai'
      state.currentId = ''
      state.detail = null
      state.message = null
      state.automation.mode = ''
      state.automation.tab = 'library'
      DP.render()
      DP.loadAipddCutLibrary()
      return
    }
    if (action === 'open-pro3d') {
      state.view = 'pro3d'
      state.currentId = ''
      state.detail = null
      state.message = null
      resetCanvasSelection()
      var pro3dProjects = (state.data && state.data.projects) || []
      var projectAlive = pro3dProjects.some(function (project) { return project.id === state.pro3d.projectId })
      if (!projectAlive) state.pro3d.projectId = pro3dProjects.length > 0 ? pro3dProjects[0].id : ''
      DP.render()
      return
    }
    if (action === 'aipddcut-plan') {
      var autoPlan = state.automation
      var planBody = automationPayload()
      autoPlan.busy = true
      autoPlan.error = ''
      autoPlan.plan = null
      autoPlan.record = null
      autoPlan.automationId = ''
      DP.render()
      saveCustomTemplateBeforeRun().then(function () {
        return DP.api('/aipddcut/automation/plan', planBody)
      }).then(function (data) {
        autoPlan.plan = data && data.plan ? data.plan : null
        autoPlan.busy = false
        DP.render()
      }).catch(function (error) {
        autoPlan.busy = false
        autoPlan.error = error.message
        DP.render()
      })
      return
    }
    if (action === 'aipddcut-run') {
      var autoRun = state.automation
      var runBody = automationPayload()
      if (autoRun.plan) runBody.plan = autoRun.plan
      autoRun.busy = true
      autoRun.error = ''
      DP.render()
      saveCustomTemplateBeforeRun().then(function () {
        return DP.api('/aipddcut/automation/run', runBody)
      }).then(function (data) {
        autoRun.busy = false
        autoRun.automationId = data && data.automationId ? data.automationId : ''
        autoRun.record = autoRun.automationId
          ? { id: autoRun.automationId, status: 'running', phase: 'planning', progress: { done: 0, total: 4, label: '' }, log: [] }
          : null
        DP.watchAutomation(autoRun.automationId)
        DP.render()
      }).catch(function (error) {
        autoRun.busy = false
        autoRun.error = error.message
        DP.render()
      })
      return
    }
    if (action === 'aipddcut-run-batch') {
      var autoBatch = state.automation
      var batchBody = automationPayload()
      // 批量：主题框每行一个主题（或逗号/顿号分隔），逐条各出一条；不足两个时报错提示。
      var briefLines = String(autoBatch.brief || '').split(/[\r\n,，、]+/).map(function (line) { return line.trim() }).filter(Boolean)
      if (briefLines.length < 2) {
        autoBatch.error = DP.t('auto.batchNeedLines')
        DP.render()
        return
      }
      autoBatch.busy = true
      autoBatch.error = ''
      DP.render()
      DP.api('/aipddcut/automation/batch', Object.assign({}, batchBody, { briefs: briefLines, plan: autoBatch.plan || undefined })).then(function (data) {
        autoBatch.busy = false
        autoBatch.batchIds = (data && data.automationIds) || []
        DP.notify('ok', 'auto.batchStarted')
        DP.render()
      }).catch(function (error) {
        autoBatch.busy = false
        autoBatch.error = error.message
        DP.render()
      })
      return
    }
    if (action === 'aipddcut-replan-segment') {
      var autoSeg = state.automation
      var segIndex = Number(button.getAttribute('data-index')) || 0
      DP.prompt(DP.t('auto.segmentPrompt'), '', { title: DP.t('auto.rewriteSegment') }).then(function (reply) {
        if (reply === null || !String(reply).trim() || !autoSeg.plan) return
        autoSeg.busy = true
        autoSeg.error = ''
        DP.render()
        var segInput = automationPayload()
        return DP.api('/aipddcut/automation/replan', {
          plan: autoSeg.plan,
          segmentIndex: segIndex,
          instruction: String(reply).trim().slice(0, 500),
          brief: String(autoSeg.brief || autoSeg.plan.title || ''),
          templateId: autoSeg.templateId || '',
          aspect: segInput.aspect,
          style: segInput.style,
          targetDurationSec: Number(autoSeg.plan.totalDurationMs || 0) / 1000 || segInput.targetDurationSec
        }).then(function (data) {
          autoSeg.busy = false
          if (data && data.plan) autoSeg.plan = data.plan
          DP.render()
        }).catch(function (error) {
          autoSeg.busy = false
          autoSeg.error = error.message
          DP.render()
        })
      })
      return
    }
    if (action === 'aipddcut-refresh') {
      var autoRefresh = state.automation
      if (!autoRefresh.automationId) { DP.refresh(); return }
      DP.api('/aipddcut/automation?id=' + encodeURIComponent(autoRefresh.automationId)).then(function (data) {
        autoRefresh.record = data && data.automation ? data.automation : autoRefresh.record
        if (autoRefresh.record && autoRefresh.record.plan) autoRefresh.plan = autoRefresh.record.plan
        DP.render()
      }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
      return
    }
    if (action === 'aipddcut-cancel') {
      var autoCancel = state.automation
      var cancelId = autoCancel.automationId || (autoCancel.record && autoCancel.record.id) || ''
      if (!cancelId || autoCancel.cancelling) return
      autoCancel.cancelling = true
      autoCancel.error = ''
      DP.render()
      DP.api('/aipddcut/automation/cancel', { id: cancelId }).then(function (data) {
        autoCancel.cancelling = false
        if (data && data.automation) autoCancel.record = data.automation
        DP.notify('ok', 'auto.cancelled')
        // 后台任务同样被停止，重拉状态让任务页签立即同步。
        DP.refresh()
      }).catch(function (error) {
        autoCancel.cancelling = false
        autoCancel.error = DP.runtimeText(error.message || String(error), error.status)
        DP.render()
      })
      return
    }
    if (action === 'aipddcut-resume') {
      var autoResume = state.automation
      var resumeId = button.getAttribute('data-id') || autoResume.automationId || ''
      if (!resumeId || autoResume.resuming) return
      autoResume.resuming = true
      autoResume.error = ''
      DP.render()
      DP.api('/aipddcut/automation/resume', { id: resumeId }).then(function (data) {
        autoResume.resuming = false
        autoResume.automationId = (data && data.automationId) || resumeId
        DP.notify('ok', 'auto.resuming')
        DP.render()
        // 恢复会复用同一条记录，轮询即可把阶段与结果接回来。
        DP.watchAutomation(autoResume.automationId)
        DP.refresh()
      }).catch(function (error) {
        autoResume.resuming = false
        autoResume.error = DP.runtimeText(error.message || String(error), error.status)
        DP.render()
      })
      return
    }
    if (action === 'aipddcut-open-editor') {
      var editor = button.getAttribute('data-editor') || 'auto'
      DP.api('/aipddcut/automation/open-editor', { editor: editor }).then(function (data) {
        DP.notify('ok', 'auto.opened', { name: (data && data.name) || editor })
      }).catch(function (error) {
        DP.setMessage('error', error.message)
      })
      return
    }
    if (action === 'vc-tab') {
      captureAutomationForm()
      state.automation.tab = button.getAttribute('data-tab') || 'create'
      DP.render()
      if (state.automation.tab === 'drafts' || state.automation.tab === 'presets') DP.loadAipddCutLibrary()
      if (state.automation.tab === 'presets') DP.loadAipddCutAutomations()
      return
    }
    if (action === 'vc-library-filter') {
      state.automation.libraryFilter = button.getAttribute('data-filter') || 'all'
      DP.render()
      return
    }
    if (action === 'vc-library-category') {
      state.automation.libraryCategory = button.getAttribute('data-category') || ''
      DP.render()
      return
    }
    if (action === 'vc-template-create') {
      captureAutomationForm()
      state.automation.mode = 'create'
      state.automation.tab = 'library'
      // 创建模板不复用上一轮选中的模板，避免 plan 仍带着旧的 templateId。
      state.automation.templateId = ''
      state.automation.customTemplateId = ''
      if (!state.automation.templateName) state.automation.templateName = ''
      DP.render()
      return
    }
    if (action === 'vc-back-library') {
      captureAutomationForm()
      state.automation.mode = ''
      state.automation.tab = 'library'
      DP.render()
      return
    }
    if (action === 'vc-template-type') {
      var nextType = button.getAttribute('data-type') || 'voiceover'
      state.automation.templateType = nextType
      state.automation.style = nextType
      DP.render()
      return
    }
    if (action === 'vc-template-cover-kind') {
      captureAutomationForm()
      // 视频/图片二选一：选同一项再次点击即取消封面。
      var kind = button.getAttribute('data-kind') || ''
      state.automation.templateCoverKind = state.automation.templateCoverKind === kind ? '' : kind
      DP.render()
      return
    }
    if (action === 'vc-template-use') {
      chooseAipddCutTemplate(button.getAttribute('data-template') || '')
      return
    }
    if (action === 'vc-custom-use') {
      useCustomAipddCutTemplate(button.getAttribute('data-template') || '')
      return
    }
    if (action === 'vc-custom-delete') {
      var customId = button.getAttribute('data-template') || ''
      var customName = button.getAttribute('data-name') || customId
      DP.confirm(DP.t('vc.customDeleteConfirm', { name: customName }), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
        if (!yes) return
        return DP.api('/aipddcut/templates', { action: 'delete', id: customId }).then(function () {
          DP.loadAipddCutLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message) })
      })
      return
    }
    if (action === 'vc-save-template') {
      saveCurrentAsTemplate()
      return
    }
    if (action === 'vc-template-ai-plan') {
      planTemplateWithAi()
      return
    }
    if (action === 'vc-template-ai-apply') {
      applyAiTemplateDraft()
      return
    }
    if (action === 'vc-save-preset') {
      saveRecordAsPreset(button.getAttribute('data-id') || '')
      return
    }
    if (action === 'vc-library-refresh') {
      DP.loadAipddCutLibrary()
      return
    }
    if (action === 'vc-draft-install') {
      var installId = button.getAttribute('data-id') || ''
      DP.api('/aipddcut/drafts', { action: 'install', id: installId, overwrite: true }).then(function (data) {
        var installed = data && data.installed ? data.installed : null
        DP.notify('ok', 'vc.draftInstalled', { dir: (installed && installed.draftDir) || '' })
        DP.loadAipddCutLibrary()
      }).catch(function (error) { DP.setMessage('error', error.message) })
      return
    }
    if (action === 'vc-draft-rename') {
      var renameId = button.getAttribute('data-id') || ''
      var oldName = button.getAttribute('data-name') || ''
      DP.prompt(DP.t('vc.draftRenamePrompt'), oldName).then(function (nextName) {
        if (nextName === null) return
        return DP.api('/aipddcut/drafts', { action: 'rename', id: renameId, name: String(nextName).trim() }).then(function () {
          DP.loadAipddCutLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message) })
      })
      return
    }
    if (action === 'vc-draft-duplicate') {
      var dupId = button.getAttribute('data-id') || ''
      DP.api('/aipddcut/drafts', { action: 'duplicate', id: dupId }).then(function () {
        DP.notify('ok', 'vc.draftDuplicated', {})
        DP.loadAipddCutLibrary()
      }).catch(function (error) { DP.setMessage('error', error.message) })
      return
    }
    if (action === 'vc-draft-delete') {
      var deleteId = button.getAttribute('data-id') || ''
      var deleteName = button.getAttribute('data-name') || deleteId
      DP.confirm(DP.t('vc.draftDeleteConfirm', { name: deleteName }), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
        if (!yes) return
        return DP.api('/aipddcut/drafts', { action: 'delete', id: deleteId }).then(function () {
          DP.loadAipddCutLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message) })
      })
      return
    }
    if (action === 'vc-draft-import') {
      DP.prompt(DP.t('vc.draftImportPrompt'), '').then(function (sourceDir) {
        if (sourceDir === null || String(sourceDir).trim() === '') return
        return DP.api('/aipddcut/drafts', { action: 'import', sourceDir: String(sourceDir).trim() }).then(function () {
          DP.notify('ok', 'vc.draftImported', {})
          DP.loadAipddCutLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message) })
      })
      return
    }
    if (action === 'vc-preset-create') {
      var automationId = readValue('vcai-preset-automation')
      if (!automationId) { DP.setMessage('error', DP.t('vc.presetNeedAutomation')); return }
      var presetBody = { action: 'create_from_automation', automationId: automationId }
      var presetTitle = String(readValue('vcai-preset-name') || '').trim()
      var presetCategory = String(readValue('vcai-preset-category') || '').trim()
      if (presetTitle) presetBody.name = presetTitle
      if (presetCategory) presetBody.category = presetCategory
      DP.api('/aipddcut/presets', presetBody).then(function () {
        DP.notify('ok', 'vc.presetCreated', {})
        DP.loadAipddCutLibrary()
      }).catch(function (error) { DP.setMessage('error', error.message) })
      return
    }
    if (action === 'vc-preset-apply') {
      state.automation.presetApplyId = button.getAttribute('data-id') || ''
      DP.render()
      // 套用表单放在预设库顶部；点击卡片后滚回表单，避免用户以为没有响应。
      var applyPanel = document.querySelector('.vcai-apply')
      if (applyPanel && typeof applyPanel.scrollIntoView === 'function') {
        try { applyPanel.scrollIntoView({ behavior: 'smooth', block: 'start' }) } catch (error) { applyPanel.scrollIntoView() }
      }
      return
    }
    if (action === 'vc-preset-cancel') {
      state.automation.presetApplyId = ''
      DP.render()
      return
    }
    if (action === 'vc-preset-delete') {
      var presetId = button.getAttribute('data-id') || ''
      var presetName = button.getAttribute('data-name') || presetId
      DP.confirm(DP.t('vc.presetDeleteConfirm', { name: presetName }), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
        if (!yes) return
        return DP.api('/aipddcut/presets', { action: 'delete', presetId: presetId }).then(function () {
          DP.loadAipddCutLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message) })
      })
      return
    }
    if (action === 'vc-preset-run') {
      var runPresetId = state.automation.presetApplyId
      if (!runPresetId) return
      var raw = readValue('vcai-preset-replacements')
      var replacements = {}
      if (String(raw || '').trim() !== '') {
        try {
          var parsed = JSON.parse(raw)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('replacements must be an object')
          Object.keys(parsed).forEach(function (key) { replacements[key] = String(parsed[key] == null ? '' : parsed[key]) })
        } catch (error) {
          DP.setMessage('error', DP.t('vc.presetBadJson'))
          return
        }
      }
      DP.api('/aipddcut/presets', {
        action: 'apply_draft',
        presetId: runPresetId,
        projectName: readValue('vcai-preset-project-name'),
        draftName: readValue('vcai-preset-draft-name'),
        targetStartMs: Number(readValue('vcai-preset-start')) || 0,
        replacements: replacements,
        install: readValue('vcai-preset-install') !== '0'
      }).then(function (data) {
        var draft = data && data.draft ? data.draft : null
        DP.notify('ok', 'vc.presetApplied', {
          dir: (draft && draft.draftDir) || '',
          count: (data && data.added) || 0
        })
        state.automation.presetApplyId = ''
        DP.loadAipddCutLibrary()
      }).catch(function (error) { DP.setMessage('error', error.message) })
      return
    }
    if (action === 'new') { state.showCreate = true; state.createMode = 'simple'; DP.render(); return }
    if (action === 'cancel-new') { state.showCreate = false; DP.render(); return }
    if (action === 'create-mode') { state.createMode = button.getAttribute('data-mode') || 'simple'; DP.render(); return }
    if (action === 'create') {
      var simple = state.createMode !== 'novel'
      var source = simple ? '' : readValue('new-source')
      if (!simple && !source.trim()) return DP.notify('error', 'message.sourceRequired')
      DP.api('/create', {
        title: readValue('new-title'),
        projectId: readValue('new-id'),
        source: source,
        aspectRatio: readValue('new-aspect') || undefined,
        targetEpisodes: numberValue('new-episodes')
      }).then(function (data) {
        state.showCreate = false
        state.currentId = data.project.id
        state.loadedFor = ''
        state.projectTab = 'canvas'
        DP.refresh()
      }).catch(function (error) { DP.setMessage('error', error.message) })
      return
    }
    if (action === 'open') {
      state.currentId = id
      state.loadedFor = ''
      state.projectTab = 'canvas'
      state.openEpisode = 0
      state.message = null
      DP.refresh()
      return
    }
    if (action === 'back') {
      state.currentId = ''
      state.detail = null
      state.view = 'projects'
      state.projectTab = 'canvas'
      resetCanvasSelection()
      state.addPanel = false
      state.promptLibrary = null
      state.promptLibraryFor = ''
      DP.hideConfig()
      DP.render()
      return
    }
    if (action === 'export') { DP.act('export', { projectId: id }, 'message.exported'); return }
    if (action === 'delete') {
      DP.confirm(DP.t('confirm.deleteProject'), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
        if (!yes) return
        DP.act('delete', { projectId: id, confirm: true }, 'message.projectDeleted').then(function (data) {
          if (data) { state.currentId = ''; state.detail = null; state.view = 'projects'; DP.refresh() }
        })
      })
      return
    }
    if (action === 'tab') {
      var tab = button.getAttribute('data-tab') || 'canvas'
      state.projectTab = tab
      if (tab !== 'canvas') {
        resetCanvasSelection()
        DP.hideConfig()
      }
      if (tab === 'prompts') DP.loadPromptLibrary(state.currentId)
      if (tab === 'tasks') DP.refresh()
      DP.render()
      return
    }
    if (action === 'prompts-retry') {
      state.promptLibraryFor = ''
      state.promptLibraryError = ''
      DP.loadPromptLibrary(state.currentId, true)
      DP.render()
      return
    }
    if (action === 'prompt-save') {
      var promptKey = button.getAttribute('data-key') || ''
      var promptInput = promptInputOf(promptKey)
      if (!promptInput) return
      button.disabled = true
      promptStatusOf(promptKey, '', false)
      DP.api('/prompt-presets', { projectId: state.currentId, key: promptKey, value: promptInput.value }).then(function (data) {
        state.promptLibrary = data
        var saved = promptItemOf(data, promptKey)
        if (saved) {
          promptInput.value = saved.value
          promptBadgeOf(promptKey, saved.isOverridden)
        }
        promptStatusOf(promptKey, DP.t('prompts.saved'), false)
      }).catch(function (error) {
        promptStatusOf(promptKey, DP.t('prompts.saveFailed', { error: error.message }), true)
      }).then(function () {
        button.disabled = false
      })
      return
    }
    if (action === 'prompt-reset') {
      var resetKey = button.getAttribute('data-key') || ''
      DP.confirm(DP.t('prompts.confirmReset', { label: promptLabelOf(resetKey) }), { confirmLabel: DP.t('action.reset') }).then(function (yes) {
        if (!yes) return
        button.disabled = true
        promptStatusOf(resetKey, '', false)
        DP.api('/prompt-presets', { projectId: state.currentId, key: resetKey, reset: true }).then(function (data) {
          state.promptLibrary = data
          var fresh = promptItemOf(data, resetKey)
          var input = promptInputOf(resetKey)
          if (fresh && input) input.value = fresh.value
          promptBadgeOf(resetKey, false)
          promptStatusOf(resetKey, DP.t('prompts.resetDone'), false)
        }).catch(function (error) {
          promptStatusOf(resetKey, DP.t('prompts.saveFailed', { error: error.message }), true)
        }).then(function () {
          button.disabled = false
        })
      })
      return
    }
    if (action === 'open-import') { state.importOpen = true; DP.render(); return }
    if (action === 'import-save') { doImport(false); return }
    if (action === 'import-parse') { doImport(true); return }
    if (action === 'ingest') { state.projectTab = 'canvas'; DP.act('ingest', { projectId: id }); return }
    if (action === 'episodes') { state.projectTab = 'canvas'; DP.act('episodes', { projectId: id }); return }
    if (action === 'story-all') { state.projectTab = 'canvas'; DP.act('story', { projectId: id }); return }
    if (action === 'script-all') { state.projectTab = 'canvas'; DP.act('script', { projectId: id }); return }
    if (action === 'prompts') { DP.act('prompts', { projectId: id }); return }
    if (action === 'media') {
      state.projectTab = 'canvas'
      // 配置层的生成按钮属于当前节点（kind 来自该节点的 generate 声明），参数取它自己的
      // configs；画布与项目卡片的媒体按钮没有节点上下文，仍按 kind 对应内置节点。
      var mediaKind = button.getAttribute('data-kind') || ''
      var layer = DP.configLayer
      var layerNode = layer && layer.contains && layer.contains(button) ? (layer.getAttribute('data-node') || '') : ''
      var nodeId = layerNode || (mediaKind === 'videos' ? 'video' : (mediaKind === 'audio' ? 'audio' : 'image'))
      var nodeBag = (((DP.state.configs || {})[nodeId] || {})[nodeId]) || {}
      DP.act('media', {
        projectId: id,
        kind: mediaKind,
        ...(Object.keys(nodeBag).length ? { params: nodeBag } : {}),
        ...(episode ? { episode: episode } : {}),
        ...(button.getAttribute('data-force') === 'true' ? { force: true } : {}),
        ...(button.getAttribute('data-resolution') ? { resolution: button.getAttribute('data-resolution') } : {})
      })
      return
    }
    if (action === 'story-gen') { DP.act('story', { projectId: id, episode: episode }); return }
    if (action === 'story-opt') { DP.act('story', { projectId: id, episode: episode, notes: readValue('opt-notes-' + episode) }); return }
    if (action === 'script-gen') { DP.act('script', { projectId: id, episode: episode }); return }
    if (action === 'save-story') { DP.act('saveStory', { projectId: id, episode: episode, story: readValue('story-' + episode) }, 'message.storySaved'); return }
    if (action === 'plan' || action === 'plan-characters' || action === 'plan-scenes') {
      var planKind = action === 'plan-characters' ? 'characters' : action === 'plan-scenes' ? 'scenes' : kind
      state.projectTab = 'canvas'
      DP.act('plan', { projectId: id, kind: planKind })
      return
    }
    if (action === 'toggle-ep') { state.openEpisode = state.openEpisode === episode ? 0 : episode; DP.render(); return }
    if (action === 'tab-episodes') { state.projectTab = 'episodes'; DP.render(); return }
    if (action === 'toggle-add') { state.addPanel = !state.addPanel; DP.render(); return }
    if (action === 'asset-library') { if (DP.openAssetLibrary) DP.openAssetLibrary(state.selectedNode); return }
    if (action === 'canvas-undo') { if (DP.canvasUndo) DP.canvasUndo(); return }
    if (action === 'canvas-redo') { if (DP.canvasRedo) DP.canvasRedo(); return }
    if (action === 'menu-add') { state.contextMenu = null; state.addPanel = true; DP.render(); return }
    if (action === 'menu-upload') { state.contextMenu = null; state.importOpen = true; DP.render(); return }
    if (action === 'menu-copy') { state.contextMenu = null; DP.copyCanvasSelection(); DP.render(); return }
    if (action === 'menu-paste') {
      var pastePoint = state.contextMenu
      state.contextMenu = null
      // 菜单粘贴对齐到右键点；没有坐标上下文时退回落点偏移的普通粘贴。
      DP.pasteCanvasClipboard(pastePoint && DP.clientToWorld ? DP.clientToWorld(pastePoint.clientX, pastePoint.clientY) : undefined)
      return
    }
    if (action === 'menu-delete') {
      state.contextMenu = null
      if (!DP.deleteCanvasSelection()) DP.render()
      return
    }
    if (action === 'menu-center') {
      var centerId = (state.contextMenu && state.contextMenu.node) || state.selectedNode
      state.contextMenu = null
      if (centerId && DP.centerNode) DP.centerNode(centerId)
      else DP.render()
      return
    }
    if (action === 'menu-select-all') { state.contextMenu = null; DP.selectAllCanvasNodes(); return }
    if (action === 'toggle-box-select') {
      state.boxSelect = !state.boxSelect
      DP.render()
      return
    }
    if (action === 'toggle-shortcuts') {
      state.shortcutHelp = !state.shortcutHelp
      DP.render()
      return
    }
    if (action === 'toggle-guide') {
      state.guideOpen = !state.guideOpen
      DP.render()
      return
    }
    if (action === 'clear-selection') {
      if (DP.clearCanvasSelection) DP.clearCanvasSelection()
      if (DP.hideConfig) DP.hideConfig()
      DP.render()
      return
    }
    if (action === 'add-node') {
      var nodeId = button.getAttribute('data-node') || ''
      var def = DP.NODE_MAP[nodeId]
      state.addPanel = false
      // 加入画布 = 在布局里落下位置；已存在的节点只定位，不重置坐标。
      if (def && !state.positions[nodeId]) {
        var beforeAdd = DP.canvasSnapshot ? DP.canvasSnapshot() : null
        state.positions[nodeId] = DP.placeNode(def)
        if (DP.recordCanvasHistory) DP.recordCanvasHistory(beforeAdd)
        DP.savePositions()
      }
      if (DP.setCanvasSelection) DP.setCanvasSelection([nodeId], nodeId)
      else state.selectedNode = nodeId
      DP.render()
      // 添加后把视图对准新节点；同时标记已适配，避免随后的 fitView 把视图缩回全局。
      DP.state.fittedFor = DP.state.currentId
      DP.centerNode(nodeId)
      return
    }
    if (action === 'zoom-in') { DP.zoomBy(1.15); return }
    if (action === 'zoom-out') { DP.zoomBy(0.87); return }
    if (action === 'fit') { DP.state.zoomMenu = false; DP.fitView(); return }
    if (action === 'zoom-menu') {
      // 缩放条上的百分比按钮：展开/收起预设档位，不改变比例。
      state.zoomMenu = !state.zoomMenu
      DP.render()
      return
    }
    if (action === 'zoom-preset') {
      var presetPercent = Number(button.getAttribute('data-percent') || 0)
      state.zoomMenu = false
      if (presetPercent > 0) DP.setZoom(presetPercent / 100)
      else DP.render()
      return
    }
    if (action === 'organize') { DP.organize(); return }
    if (action === 'toggle-lock') { state.locked = !state.locked; DP.render(); return }
    if (action === 'cancel-job') { DP.act('cancel', { jobId: job }); return }
    if (action === 'tasks-refresh') { DP.refresh(); return }
    if (action === 'task-copy') {
      var copyJob = jobById(button.getAttribute('data-job') || job)
      if (!copyJob) return
      copyText(DP.taskReport(copyJob)).then(function () {
        DP.setMessage('ok', DP.t('tasks.copied'))
      }).catch(function (error) {
        DP.setMessage('error', copyFailureText(error))
      })
      return
    }
    if (action === 'task-node') {
      if (focusJobNode(button.getAttribute('data-node') || '')) return
      // 无法映射到节点时只复制报告，保证仍能把错误带出去。
      var fallbackJob = jobById(button.getAttribute('data-job') || '')
      if (!fallbackJob) return
      copyText(DP.taskReport(fallbackJob)).then(function () {
        DP.setMessage('ok', DP.t('tasks.copyOnly'))
      }).catch(function (error) {
        DP.setMessage('error', copyFailureText(error))
      })
      return
    }
    if (action === 'style-toggle') {
      if (state.styleEdit) styleStopEdit()
      else styleStartEdit()
      DP.render()
      return
    }
    if (action === 'style-save') {
      if (state.styleStatus === 'saving') return
      var nextEpisodes = numberValue('style-episodes')
      var nextBeats = numberValue('style-beats')
      // 先在本地拦一次，避免把明显越界的值发给服务端。
      if (!nextEpisodes || nextEpisodes < 1 || nextEpisodes > 200) { styleSaveError('canvas.styleEpisodesInvalid'); return }
      if (!nextBeats || nextBeats < 4 || nextBeats > 80) { styleSaveError('canvas.styleBeatsInvalid'); return }
      state.styleStatus = 'saving'
      state.styleError = ''
      DP.render()
      DP.api('/style', {
        projectId: state.currentId,
        aspectRatio: readValue('style-aspect'),
        targetEpisodes: nextEpisodes,
        targetBeats: nextBeats,
        genre: String(readValue('style-genre') || '').slice(0, 40)
      }).then(function () {
        state.styleStatus = 'saved'
        state.styleDraft = null
        state.message = { kind: 'ok', key: 'canvas.styleSaved' }
        return DP.refresh()
      }).catch(function (error) {
        state.styleStatus = 'error'
        state.styleError = error.message
        DP.render()
      })
      return
    }
    if (action === 'save-asset-channel') {
      // 两个开关映射到既有的本地通道：IPv6 直连地址只在勾选时提交；
      // 数字资产管理是否优先由宿主按绑定状态判定，这里不再提交对象存储字段。
      var assetOptions = state.assetOptions || {}
      var assetIpv6 = assetOptions.ipv6 !== false
      var assetPlatform = assetOptions.platform !== false
      if (!assetIpv6 && !assetPlatform) {
        DP.setMessage('error', DP.t('assetChannel.atLeastOne'))
        return
      }
      DP.act('asset-channel', {
        assetChannel: 'local',
        assetPublicBaseUrl: assetIpv6 ? readValue('set-asset-public') : ''
      }, 'message.assetChannelSaved')
      return
    }
    if (action === 'test-asset-channel') {
      // 测试结果直接回写到资产区的状态行：成功给出通道与地址，失败给出详情。
      state.assetTestResult = { ok: null }
      DP.render()
      DP.api('/asset-channel-test', {}).then(function (data) {
        var result = data || {}
        state.assetTestResult = {
          ok: result.ok !== false,
          text: result.ok === false
            ? DP.runtimeText(result.detail || '')
            : DP.t('assetChannel.testOk', { channel: DP.esc(String(result.channel || '')), url: DP.esc(String(result.url || '')) })
        }
        DP.render()
      }).catch(function (error) {
        state.assetTestResult = { ok: false, text: error && error.message ? String(error.message) : String(error) }
        DP.render()
      })
      return
    }
    if (action === 'settings-section') {
      state.settingsSection = button.getAttribute('data-section') || 'production'
      DP.render()
      return
    }
    if (action === 'settings-model-tab') {
      state.settingsModelTab = button.getAttribute('data-tab') || 'image'
      DP.render()
      return
    }
    if (action === 'set-default-model') {
      var category = button.getAttribute('data-category') || ''
      var provider = button.getAttribute('data-provider') || ''
      var model = button.getAttribute('data-model') || ''
      if (!model) return
      var modelPatch = null
      if (category === 'text') modelPatch = { textSelection: { provider: provider, model: model } }
      else if (category === 'vision') modelPatch = { visionSelection: { provider: provider, model: model } }
      else if (category === 'repair') modelPatch = { repairSelection: { provider: provider, model: model } }
      else if (category === 'image') modelPatch = { imageModel: model }
      else if (category === 'video') modelPatch = { videoModel: model }
      else if (category === 'audio') modelPatch = { ttsModel: model }
      else if (category === 'music') modelPatch = { musicModel: model }
      else if (category === 'embedding') {
        modelPatch = { embeddingModel: model }
        if (document.getElementById('set-embedding-dimension')) modelPatch.embeddingDimension = numberValue('set-embedding-dimension') || 0
      }
      else if (category === 'enhance') modelPatch = { enhanceModel: model }
      else if (category === 'threeD') modelPatch = { model3dModel: model }
      if (!modelPatch) return
      DP.act('settings', modelPatch, 'message.settingsSaved')
      return
    }
    if (action === 'restore-inherit-model') {
      // 恢复继承只清插件自己的字段，全局「设置 → 模型」的默认不动。
      var inheritCategory = button.getAttribute('data-category') || ''
      var inheritPatch = null
      if (inheritCategory === 'text') inheritPatch = { textSelection: null }
      else if (inheritCategory === 'vision') inheritPatch = { visionSelection: null }
      else if (inheritCategory === 'repair') inheritPatch = { repairSelection: null }
      else if (inheritCategory === 'image') inheritPatch = { imageModel: '' }
      else if (inheritCategory === 'video') inheritPatch = { videoModel: '' }
      else if (inheritCategory === 'audio') inheritPatch = { ttsModel: '' }
      else if (inheritCategory === 'music') inheritPatch = { musicModel: '' }
      else if (inheritCategory === 'embedding') inheritPatch = { embeddingModel: '' }
      else if (inheritCategory === 'enhance') inheritPatch = { enhanceModel: '' }
      else if (inheritCategory === 'threeD') inheritPatch = { model3dModel: '' }
      if (!inheritPatch) return
      DP.act('settings', inheritPatch, 'message.settingsSaved')
      return
    }
    if (action === 'save-settings') {
      // 每张卡片只提交自己渲染出来的字段，避免切换卡片后互相清空。
      var patch = {}
      var present = function (id) { return document.getElementById(id) !== null }
      if (present('set-workspace')) patch.workspaceDir = readValue('set-workspace')
      if (present('set-aipddcut-dir')) patch.aipddcutDir = readValue('set-aipddcut-dir')
      if (present('set-aspect')) patch.aspectRatio = readValue('set-aspect')
      if (present('set-episodes')) patch.targetEpisodes = numberValue('set-episodes')
      if (present('set-beats')) patch.targetBeats = numberValue('set-beats')
      if (present('set-embed')) patch.embedUrl = readValue('set-embed')
      if (present('set-appearance')) patch.appearance = readValue('set-appearance') || 'follow'
      if (present('set-tts-voice')) patch.ttsVoice = readValue('set-tts-voice')
      if (present('set-media-concurrency')) patch.mediaConcurrency = numberValue('set-media-concurrency')
      if (present('set-sync-project')) {
        patch.artifactSync = {
          project: checkedValue('set-sync-project'),
          local: checkedValue('set-sync-local'),
          cloud: checkedValue('set-sync-cloud')
        }
      }
      DP.act('settings', patch, 'message.settingsSaved')
    }
  })

  // style 节点表单边输入边写草稿：整页重绘后输入不丢，也不打断当前焦点。
  DP.app.addEventListener('input', function (event) {
    var field = event.target && event.target.closest ? event.target.closest('[data-style-field]') : null
    if (field) applyStyleDraftField(field)
  })

  // 3D 导演台项目选择：切换项目后重绘，入口面板立即指向新项目。
  DP.app.addEventListener('change', function (event) {
    var select = event.target && event.target.closest ? event.target.closest('[data-pro3d-project]') : null
    if (!select) return
    state.pro3d.projectId = String(select.value || '')
    DP.render()
  })

  // 3D 服装设计项目选择：切换项目后重新检测运行环境并读取该项目的款式列表。
  DP.app.addEventListener('change', function (event) {
    var select = event.target && event.target.closest ? event.target.closest('[data-garment-project]') : null
    if (!select) return
    state.garment.projectId = String(select.value || '')
    state.garment.env = null
    state.garment.styles = []
    state.message = null
    DP.render()
    if (DP.requestGarmentEnv) DP.requestGarmentEnv()
    if (DP.requestGarmentList) DP.requestGarmentList()
  })

  // 设置 → 资产：IPv6 地址边输入边存草稿，保存触发重绘后输入不丢。
  DP.app.addEventListener('input', function (event) {
    if (event.target && event.target.id === 'set-asset-public') state.assetPublicDraft = String(event.target.value || '')
  })

  // 设置 → 资产：两个开关只切显隐与保存按钮可用性，不重绘，
  // 避免冲掉同面板里还没保存的 IPv6 地址输入。
  DP.app.addEventListener('change', function (event) {
    var box = event.target && event.target.getAttribute ? event.target.getAttribute('data-asset-option') : null
    if (!box) return
    var options = state.assetOptions || (state.assetOptions = { ipv6: true, platform: true })
    options[box] = Boolean(event.target.checked)
    var ipv6Field = document.querySelector('[data-asset-ipv6-field]')
    if (ipv6Field) ipv6Field.hidden = options.ipv6 === false
    var none = document.querySelector('[data-asset-none]')
    if (none) none.hidden = !(options.ipv6 === false && options.platform === false)
    var save = document.querySelector('[data-act="save-asset-channel"]')
    if (save) save.disabled = options.ipv6 === false && options.platform === false
  })

  // 画布节点内的轻量控件（视频模型 / 超清）：与配置层写同一份 configs。
  DP.app.addEventListener('change', function (event) {
    var styleField = event.target && event.target.closest ? event.target.closest('[data-style-field]') : null
    if (styleField) { applyStyleDraftField(styleField); return }
    var field = event.target.closest('[data-node-config]')
    if (!field) return
    var nodeId = field.getAttribute('data-node-config') || ''
    var key = field.getAttribute('data-key') || ''
    if (!nodeId || !key) return
    // 写配置只有一个入口；配置层缺席时也只更新本地 state，不自己发 /configs。
    if (DP.storeNodeConfig) {
      DP.storeNodeConfig(nodeId, key, field.value)
      return
    }
    var configs = DP.state.configs || {}
    configs[nodeId] = configs[nodeId] || {}
    configs[nodeId][nodeId] = configs[nodeId][nodeId] || {}
    configs[nodeId][nodeId][key] = field.value
    DP.state.configs = configs
  })

  setInterval(function () {
    if (document.hidden) return
    if (!state.data) return
    if (state.drag || state.pan) return
    var active = (state.data.jobs || []).some(function (job) { return job.status === 'running' })
    if (!active) return
    var focused = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)
    if (focused) return
    DP.refresh()
  }, 2000)

  DP.refresh()
})()
