(function () {
  'use strict'

  var DP = window.DramaPanel
  var state = DP.state

  function readValue(id) {
    var node = document.getElementById(id)
    return node ? String(node.value || '') : ''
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

  DP.app.addEventListener('click', function (event) {
    var button = event.target.closest('[data-act]')
    if (!button) return
    var action = button.getAttribute('data-act')
    var id = button.getAttribute('data-id') || state.currentId
    var episode = Number(button.getAttribute('data-episode') || 0)
    var kind = button.getAttribute('data-kind') || ''
    var job = button.getAttribute('data-job') || ''

    if (action === 'close-import') {
      if (event.target.closest('[data-no-close]') && event.target !== button) return
      state.importOpen = false
      DP.render()
      return
    }
    if (action === 'nav') {
      state.view = button.getAttribute('data-view') || 'home'
      state.currentId = ''
      state.detail = null
      state.message = null
      state.selectedNode = ''
      state.promptLibrary = null
      state.promptLibraryFor = ''
      DP.render()
      return
    }
    if (action === 'open-tools') {
      window.parent.postMessage({ type: 'awbotdsh-media:open-tools', projectId: '', category: 'video' }, window.location.origin)
      return
    }
    if (action === 'open-image-tools') {
      window.parent.postMessage({ type: 'awbotdsh-media:open-tools', projectId: '', category: 'image' }, window.location.origin)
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
      window.parent.postMessage({ type: 'awbotdsh-media:open-comfyui' }, window.location.origin)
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
      state.selectedNode = ''
      state.addPanel = false
      state.promptLibrary = null
      state.promptLibraryFor = ''
      DP.hideConfig()
      DP.render()
      return
    }
    if (action === 'export') { DP.act('export', { projectId: id }, 'message.exported'); return }
    if (action === 'delete') {
      if (!window.confirm(DP.t('confirm.deleteProject'))) return
      DP.act('delete', { projectId: id, confirm: true }, 'message.projectDeleted').then(function (data) {
        if (data) { state.currentId = ''; state.detail = null; state.view = 'projects'; DP.refresh() }
      })
      return
    }
    if (action === 'tab') {
      var tab = button.getAttribute('data-tab') || 'canvas'
      state.projectTab = tab
      if (tab !== 'canvas') {
        state.selectedNode = ''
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
      if (!window.confirm(DP.t('prompts.confirmReset', { label: promptLabelOf(resetKey) }))) return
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
      // 节点 id 与生成动作对应：图像类动作由 image 节点触发，视频与音频各自对应。
      var mediaKind = button.getAttribute('data-kind') || ''
      var nodeId = mediaKind === 'videos' ? 'video' : (mediaKind === 'audio' ? 'audio' : 'image')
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
    if (action === 'add-node') {
      var nodeId = button.getAttribute('data-node') || ''
      var def = DP.NODE_MAP[nodeId]
      state.addPanel = false
      state.selectedNode = nodeId
      // 加入画布 = 在布局里落下位置；已存在的节点只定位，不重置坐标。
      if (def && !state.positions[nodeId]) {
        state.positions[nodeId] = DP.placeNode(def)
        DP.savePositions()
      }
      DP.render()
      // 添加后把视图对准新节点；同时标记已适配，避免随后的 fitView 把视图缩回全局。
      DP.state.fittedFor = DP.state.currentId
      DP.centerNode(nodeId)
      return
    }
    if (action === 'zoom-in') { DP.zoomBy(1.15); return }
    if (action === 'zoom-out') { DP.zoomBy(0.87); return }
    if (action === 'fit') { DP.fitView(); return }
    if (action === 'organize') { DP.organize(); return }
    if (action === 'toggle-lock') { state.locked = !state.locked; DP.render(); return }
    if (action === 'cancel-job') { DP.act('cancel', { jobId: job }); return }
    if (action === 'save-tos') {
      DP.act('tos', {
        tosEnabled: readValue('set-tos-enabled') === '1',
        tosRegion: readValue('set-tos-region'),
        tosBucket: readValue('set-tos-bucket'),
        tosEndpoint: readValue('set-tos-endpoint'),
        tosPrefix: readValue('set-tos-prefix'),
        tosPublicBaseUrl: readValue('set-tos-public'),
        tosUseForVideoFrame: readValue('set-tos-frame') === '1',
        accessKeyId: readValue('set-tos-ak'),
        secretAccessKey: readValue('set-tos-sk'),
        sessionToken: readValue('set-tos-token')
      }, 'message.tosSaved')
      return
    }
    if (action === 'save-asset-channel') {
      DP.act('asset-channel', {
        assetChannel: readValue('set-asset-channel') || 'local',
        assetPublicBaseUrl: readValue('set-asset-public'),
        aliyunOssRegion: readValue('set-aliyun-region'),
        aliyunOssBucket: readValue('set-aliyun-bucket'),
        aliyunOssEndpoint: readValue('set-aliyun-endpoint'),
        aliyunOssPrefix: readValue('set-aliyun-prefix'),
        aliyunAccessKeyId: readValue('set-aliyun-ak'),
        aliyunAccessKeySecret: readValue('set-aliyun-sk'),
        aliyunSecurityToken: readValue('set-aliyun-token'),
        tencentCosRegion: readValue('set-tencent-region'),
        tencentCosBucket: readValue('set-tencent-bucket'),
        tencentCosPrefix: readValue('set-tencent-prefix'),
        tencentSecretId: readValue('set-tencent-id'),
        tencentSecretKey: readValue('set-tencent-key'),
        tencentSessionToken: readValue('set-tencent-token')
      }, 'message.assetChannelSaved')
      return
    }
    if (action === 'test-asset-channel') { DP.act('asset-channel-test', {}, 'message.assetChannelTested'); return }
    if (action === 'save-mediakit') {
      var mediakitKey = readValue('set-mediakit-key').trim()
      if (!mediakitKey) return DP.notify('error', 'message.mediakitKeyRequired')
      DP.act('saveMediaKit', { key: mediakitKey }, 'message.mediakitSaved')
      return
    }
    if (action === 'clear-mediakit') {
      if (!window.confirm(DP.t('confirm.clearMediaKit'))) return
      DP.act('clearMediaKit', {}, 'message.mediakitCleared')
      return
    }
    if (action === 'test-tos') { DP.act('tos-test', {}, 'message.tosTested'); return }
    if (action === 'clear-tos') {
      if (!window.confirm(DP.t('confirm.clearTos'))) return
      DP.act('tos', { clearSecrets: true }, 'message.tosCleared')
      return
    }
    if (action === 'settings-section') {
      state.settingsSection = button.getAttribute('data-section') || 'production'
      DP.render()
      return
    }
    if (action === 'save-settings') {
      var picked = readValue('set-model')
      var selection = null
      if (picked && picked !== 'auto') {
        var parts = picked.split('|')
        selection = { provider: parts[0], model: parts.slice(1).join('|') }
      }
      DP.act('settings', {
        workspaceDir: readValue('set-workspace'),
        vectcutDir: readValue('set-vectcut-dir'),
        textSelection: selection,
        aspectRatio: readValue('set-aspect'),
        targetEpisodes: numberValue('set-episodes'),
        targetBeats: numberValue('set-beats'),
        embedUrl: readValue('set-embed'),
        appearance: readValue('set-appearance') || 'follow',
        imageModel: readValue('set-image-model'),
        videoModel: readValue('set-video-model'),
        ttsModel: readValue('set-tts-model'),
        ttsVoice: readValue('set-tts-voice'),
        mediaConcurrency: numberValue('set-media-concurrency'),
        artifactSync: {
          project: checkedValue('set-sync-project'),
          local: checkedValue('set-sync-local'),
          cloud: checkedValue('set-sync-cloud')
        }
      }, 'message.settingsSaved')
    }
  })

  // 画布节点内的轻量控件（视频模型 / 超清）：与配置层写同一份 configs。
  DP.app.addEventListener('change', function (event) {
    var field = event.target.closest('[data-node-config]')
    if (!field) return
    var nodeId = field.getAttribute('data-node-config') || ''
    var key = field.getAttribute('data-key') || ''
    if (!nodeId || !key) return
    var configs = DP.state.configs || {}
    configs[nodeId] = configs[nodeId] || {}
    configs[nodeId][nodeId] = configs[nodeId][nodeId] || {}
    configs[nodeId][nodeId][key] = field.value
    DP.state.configs = configs
    DP.api('/configs', { projectId: state.currentId, configs: configs }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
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
