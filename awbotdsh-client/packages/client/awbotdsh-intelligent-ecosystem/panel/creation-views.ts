// 日常工作·创作：创作域设置与创作项目（数据根 $DSH_HOME/awbotdsh-ecosystem/creations）。
// 接口走 /api/intelligent-work/daily/creation/*；以 window 命名空间挂到 daily-views，保持单文件 IIFE 结构。
if (!(window as any).AwbotdshInsightCreationViews) (function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    var api = function (action: string, body?: unknown) { return kit.api('daily/' + action, body) }
    var apiGet = function (action: string, params?: Record<string, unknown>) { return kit.apiGet('daily/' + action, params) }
    var table = kit.table
    var toast = kit.toast
    var confirmDialog = kit.confirmDialog
    var formatTime = kit.formatTime
    var render = kit.render

    /** 创作域页面状态：设置、项目列表与当前打开的项目详情。 */
    var C: any = {
      status: null,
      loading: false,
      loadPromise: null,
      busy: false,
      error: '',
      projects: null,
      projectsWarnings: [],
      project: null,
      projectSource: '',
      projectBusy: false,
      advancedOpen: false,
      /** 创作页的「默认设置」折叠区是否展开（重绘后恢复）。 */
      settingsOpen: false,
      // 原生工具箱
      toolboxCatalog: null,
      toolboxError: '',
      toolboxKind: '',
      toolboxResult: null,
      toolboxRunning: false,
      // 故事与分镜、提示词预设
      storyEpisode: 1,
      storyPrompt: null,
      storyBusy: false,
      storyRaw: '',
      storySaving: false,
      episodes: null,
      prompts: null,
      promptsError: '',
      // ComfyUI
      comfy: null,
      comfyStatus: '',
      comfyBusy: false,
      // 剪辑草稿
      cut: null,
      cutBusy: false,
      // 图片生成
      imageCatalog: null,
      imageList: null,
      imageBusy: false,
    }

    function errorText (error: any): string {
      return error && error.message ? String(error.message) : String(error)
    }

    function field (label, id, control, opts?) {
      var options = opts || {}
      return h('div', { class: 'field' + (options.full ? ' full' : '') },
        h('label', { for: id }, label, options.required ? ' *' : null),
        control,
        options.hint ? h('div', { class: 'hint' }, options.hint) : null)
    }

    /** 无绑定控件的字段分组（用于一组复选框等，避免 label for 指向不存在的 id）。 */
    function fieldGroup (label, control, opts?) {
      var options = opts || {}
      return h('div', { class: 'field' + (options.full ? ' full' : '') },
        h('div', { class: 'field-label' }, label),
        control,
        options.hint ? h('div', { class: 'hint' }, options.hint) : null)
    }

    /** 导入阶段等流水线状态映射为界面文案，不透出后端英文原值。 */
    function stageLabel (value) {
      var key = String(value || 'pending')
      if (['pending', 'running', 'done', 'failed', 'blocked'].indexOf(key) < 0) return key
      return t('daily.creationStage.' + key)
    }

    /** 清掉当前停留的项目详情，回到创作页项目列表。 */
    function reset () {
      C.project = null
      C.projectSource = ''
      C.storyPrompt = null
      C.storyRaw = ''
      C.episodes = null
      C.prompts = null
      C.promptsError = ''
    }

    function renderKeepScroll () {
      var container = document.getElementById('app')
      var top = container ? container.scrollTop : 0
      render()
      requestAnimationFrame(function () { if (container) container.scrollTop = top })
    }

    /* ------------------------------------------------ 数据 */

    /**
     * 读取创作域状态与项目列表。
     * 外部加载（进入创作页、重试、保存后刷新）默认回到项目列表；正在加载时复用同一个 Promise，避免重复并发请求。
     */
    function load (options?) {
      if (C.loading && C.loadPromise) return C.loadPromise
      var opts = options || {}
      if (C.project && !opts.keepProject) reset()
      C.error = ''
      C.loading = true
      var finish = function () {
        C.loading = false
        C.loadPromise = null
      }
      C.loadPromise = Promise.all([
        apiGet('creation/status').then(function (status) { C.status = status || null }),
        loadProjects(),
        loadToolbox(),
        loadComfy(),
        loadImages(),
        loadCut(),
      ]).then(function () {
        finish()
        if (C.comfy && C.comfy.settings && C.comfy.settings.autoConnect === true) void probeComfy()
        if (opts.keepScroll) renderKeepScroll()
        else render()
      }).catch(function (error) {
        finish()
        C.error = errorText(error)
        if (opts.keepScroll) renderKeepScroll()
        else render()
      })
      return C.loadPromise
    }

    /** 读取创作项目列表（摘要）；失败时只记录警告，不影响设置表单。 */
    function loadProjects () {
      return apiGet('creation/projects').then(function (result) {
        C.projects = (result && result.projects) || []
        C.projectsWarnings = (result && result.warnings) || []
      }).catch(function (error) {
        C.projects = []
        C.projectsWarnings = [errorText(error)]
      })
    }

    /** 读取一个创作项目详情（含当前原文），进入项目详情视图。 */
    function openProject (id) {
      C.projectBusy = true
      C.error = ''
      render()
      return apiGet('creation/project', { id: id }).then(function (result) {
        C.projectBusy = false
        C.project = (result && result.detail) || null
        C.projectSource = (result && result.source) || ''
        C.storyPrompt = null
        C.storyRaw = ''
        C.episodes = null
        if (C.project) {
          var projectId = C.project.id
          void Promise.all([loadPrompts(projectId), loadEpisodes(projectId)]).then(function () {
            if (C.project && C.project.id === projectId) renderKeepScroll()
          })
        }
        render()
      }).catch(function (error) {
        C.projectBusy = false
        C.error = errorText(error)
        render()
      })
    }

    /** 新建创作项目：标题为空时提示；成功后进入详情。 */
    function createProject () {
      if (C.projectBusy) return
      var titleInput = document.getElementById('creation-new-title') as HTMLInputElement | null
      var title = titleInput ? titleInput.value.trim() : ''
      if (!title) {
        C.error = t('daily.creationTitleRequired')
        renderKeepScroll()
        return
      }
      var sourceInput = document.getElementById('creation-new-source') as HTMLTextAreaElement | null
      C.projectBusy = true
      C.error = ''
      render()
      api('creation/project/create', { title: title, source: sourceInput ? sourceInput.value : '' }).then(function (project) {
        C.projectBusy = false
        toast(t('daily.creationProjectCreated'))
        if (project && project.id) return openProject(project.id)
        return load()
      }).catch(function (error) {
        C.projectBusy = false
        C.error = errorText(error)
        render()
      })
    }

    /** 保存项目原文，刷新章节计数；项目已有分集时先确认（新正文会清空已生成的分集与实体）。 */
    function saveProjectSource (id) {
      if (C.projectBusy) return
      var textarea = document.getElementById('creation-project-source') as HTMLTextAreaElement | null
      var text = textarea ? textarea.value : ''
      var episodeCount = C.project && Array.isArray(C.project.episodes) ? C.project.episodes.length : 0
      var proceed = episodeCount > 0
        ? confirmDialog(t('daily.creationProjectSourceConfirm', { count: episodeCount }), { confirmLabel: t('common.save') })
        : Promise.resolve(true)
      proceed.then(function (ok) {
        if (!ok) return
        C.projectBusy = true
        C.error = ''
        renderKeepScroll()
        api('creation/project/source', { id: id, text: text }).then(function () {
          C.projectBusy = false
          toast(t('daily.creationProjectSaved'))
          return openProject(id)
        }).catch(function (error) {
          C.projectBusy = false
          C.error = errorText(error)
          render()
        })
      })
    }

    /** 保存项目风格（画幅 / 集数 / 分镜数 / 题材 / 基调）。 */
    function saveProjectStyle (id) {
      if (C.projectBusy) return
      var read = function (id: string) {
        var node = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null
        return node ? node.value : ''
      }
      // 后端会对越界值静默 clamp，这里先校验，避免用户误以为输入已生效。
      var episodesRaw = read('creation-project-episodes')
      var beatsRaw = read('creation-project-beats')
      var targetEpisodes = Number(episodesRaw)
      var targetBeats = Number(beatsRaw)
      if (!episodesRaw.trim() || !beatsRaw.trim()
        || !Number.isInteger(targetEpisodes) || targetEpisodes < 1 || targetEpisodes > 200
        || !Number.isInteger(targetBeats) || targetBeats < 4 || targetBeats > 80) {
        C.error = t('daily.creationProjectNumberInvalid')
        renderKeepScroll()
        return
      }
      C.projectBusy = true
      C.error = ''
      renderKeepScroll()
      api('creation/project/style', {
        id: id,
        aspectRatio: read('creation-project-aspect'),
        targetEpisodes: targetEpisodes,
        targetBeats: targetBeats,
        genre: read('creation-project-genre'),
        tone: read('creation-project-tone'),
      }).then(function () {
        C.projectBusy = false
        toast(t('daily.creationProjectSaved'))
        return openProject(id)
      }).catch(function (error) {
        C.projectBusy = false
        C.error = errorText(error)
        render()
      })
    }

    /** 删除创作项目：需确认；成功后回到创作页并刷新列表。 */
    function removeProject (id) {
      if (C.projectBusy) return
      confirmDialog(t('daily.creationProjectDeleteConfirm'), { confirmLabel: t('common.delete') }).then(function (ok) {
        if (!ok) return
        C.projectBusy = true
        C.error = ''
        renderKeepScroll()
        api('creation/project/remove', { id: id }).then(function () {
          C.projectBusy = false
          C.project = null
          C.projectSource = ''
          toast(t('daily.creationProjectRemoved'))
          return load()
        }).catch(function (error) {
          C.projectBusy = false
          C.error = errorText(error)
          render()
        })
      })
    }

    /** 导出项目到它自己的 export/ 目录并提示路径。 */
    function exportProject (id) {
      if (C.projectBusy) return
      C.projectBusy = true
      C.error = ''
      renderKeepScroll()
      api('creation/project/export', { id: id }).then(function (result) {
        C.projectBusy = false
        toast(t('daily.creationProjectExported', { dir: result && result.dir ? String(result.dir) : '' }))
        render()
      }).catch(function (error) {
        C.projectBusy = false
        C.error = errorText(error)
        render()
      })
    }

    /** 收集创作设置表单的值，保存后重新读取状态。 */
    function saveSettings () {
      if (C.busy) return
      var read = function (id: string) {
        var node = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null
        return node ? node.value : undefined
      }
      var selection = function (id: string) {
        var provider = read(id + '-provider') || ''
        var model = read(id + '-model') || ''
        return provider && model ? { provider: provider, model: model } : null
      }
      var bool = function (id: string) {
        var node = document.getElementById(id) as HTMLInputElement | null
        return node ? node.checked : false
      }
      var patch: any = {
        appearance: read('creation-appearance'),
        workspaceDir: read('creation-workspace-dir'),
        aipddcutDir: read('creation-aipddcut-dir'),
        // 空串表示取消模型选择。
        textSelection: selection('creation-text-selection'),
        repairSelection: selection('creation-repair-selection'),
        visionSelection: selection('creation-vision-selection'),
        imageModel: read('creation-image-model'),
        videoModel: read('creation-video-model'),
        ttsModel: read('creation-tts-model'),
        ttsVoice: read('creation-tts-voice'),
        musicModel: read('creation-music-model'),
        embeddingModel: read('creation-embedding-model'),
        embeddingDimension: Number(read('creation-embedding-dimension')),
        enhanceModel: read('creation-enhance-model'),
        model3dModel: read('creation-model3d-model'),
        aspectRatio: read('creation-aspect-ratio'),
        videoResolution: read('creation-video-resolution'),
        stageFps: Number(read('creation-stage-fps')),
        stageDurationSeconds: Number(read('creation-stage-duration')),
        stageFocalLength: Number(read('creation-stage-focal')),
        stageAspectRatio: read('creation-stage-aspect'),
        mediaConcurrency: Number(read('creation-media-concurrency')),
        targetEpisodes: Number(read('creation-target-episodes')),
        targetBeats: Number(read('creation-target-beats')),
        embedUrl: read('creation-embed-url'),
        tosEnabled: bool('creation-tos-enabled'),
        tosRegion: read('creation-tos-region'),
        tosBucket: read('creation-tos-bucket'),
        tosEndpoint: read('creation-tos-endpoint'),
        tosPrefix: read('creation-tos-prefix'),
        tosPublicBaseUrl: read('creation-tos-public-base-url'),
        tosUseForVideoFrame: bool('creation-tos-use-video-frame'),
        assetChannel: read('creation-asset-channel'),
        assetPublicBaseUrl: read('creation-asset-public-base-url'),
        aliyunOssRegion: read('creation-aliyun-oss-region'),
        aliyunOssBucket: read('creation-aliyun-oss-bucket'),
        aliyunOssEndpoint: read('creation-aliyun-oss-endpoint'),
        aliyunOssPrefix: read('creation-aliyun-oss-prefix'),
        tencentCosRegion: read('creation-tencent-cos-region'),
        tencentCosBucket: read('creation-tencent-cos-bucket'),
        tencentCosPrefix: read('creation-tencent-cos-prefix'),
        artifactSync: {
          project: bool('creation-sync-project'),
          local: bool('creation-sync-local'),
          cloud: bool('creation-sync-cloud'),
        },
      }
      // 记住高级区展开状态：load() 整页重绘时会按此恢复，避免保存后被收起。
      var advanced = document.querySelector('.creation-settings-advanced') as HTMLDetailsElement | null
      if (advanced) C.advancedOpen = advanced.open === true
      C.busy = true
      C.error = ''
      render()
      api('creation/save', patch).then(function () {
        C.busy = false
        toast(t('daily.creationSaved'))
        return load({ keepScroll: true })
      }).catch(function (error) {
        C.busy = false
        C.error = errorText(error)
        render()
      })
    }

    /* ------------------------------------------------ 创作能力：工具箱 / 故事 / 提示词 / ComfyUI / 剪辑 / 图片 */

    /** 工具箱目录；失败只记录错误，不影响其他区块。 */
    function loadToolbox () {
      return apiGet('creation/toolbox/catalog').then(function (result) {
        C.toolboxCatalog = result || null
        C.toolboxError = ''
        if (C.toolboxCatalog && C.toolboxCatalog.tools && !C.toolboxKind) {
          var first = C.toolboxCatalog.tools.find(function (item) { return item.available }) || C.toolboxCatalog.tools[0]
          if (first) C.toolboxKind = first.kind
        }
      }).catch(function (error) {
        C.toolboxCatalog = null
        C.toolboxError = t('daily.creationToolboxCatalogFailed', { message: errorText(error) })
      })
    }

    /** 运行选中的工具箱工具：读取主题与额外要求，结果保存在 C.toolboxResult。 */
    function runToolbox () {
      if (C.toolboxRunning) return
      if (!C.toolboxKind) { toast(t('daily.creationToolboxKindRequired')); return }
      var topicInput = document.getElementById('creation-toolbox-topic') as HTMLTextAreaElement | null
      var requirementInput = document.getElementById('creation-toolbox-requirement') as HTMLInputElement | null
      var topic = topicInput ? topicInput.value.trim() : ''
      if (!topic) {
        C.error = t('daily.creationToolboxNeedTopic')
        renderKeepScroll()
        return
      }
      C.toolboxRunning = true
      C.error = ''
      C.toolboxResult = null
      renderKeepScroll()
      api('creation/toolbox/run', {
        kind: C.toolboxKind,
        input: { topic: topic, requirement: requirementInput ? requirementInput.value.trim() : '' },
      }).then(function (result) {
        C.toolboxRunning = false
        C.toolboxResult = result || null
        renderKeepScroll()
      }).catch(function (error) {
        C.toolboxRunning = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 复制工具箱结果到剪贴板；不支持剪贴板时提示失败原因。 */
    function copyToolboxResult () {
      var content = C.toolboxResult && C.toolboxResult.content ? String(C.toolboxResult.content) : ''
      if (!content) return
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(content).then(function () { toast(t('daily.creationToolboxCopied')) }).catch(function (error) {
          C.error = errorText(error)
          renderKeepScroll()
        })
      } else {
        C.error = t('daily.creationToolboxEmpty')
        renderKeepScroll()
      }
    }

    /** 读取 ComfyUI 配置与探测结果（不自动探测，只有点击按钮才探测）。 */
    function loadComfy () {
      return apiGet('creation/comfyui/settings').then(function (result) {
        C.comfy = result || null
      }).catch(function (error) {
        C.comfy = null
        C.comfyStatus = errorText(error)
      })
    }

    /** 保存 ComfyUI 配置并重新读取。 */
    function saveComfy () {
      if (C.comfyBusy) return
      var read = function (id: string) {
        var node = document.getElementById(id) as HTMLInputElement | null
        return node ? node.value : ''
      }
      var autoConnect = document.getElementById('creation-comfy-autoconnect') as HTMLInputElement | null
      // 先取值再触发重绘：重绘会用已保存的设置重建输入框，乘掉用户刚改的值。
      var patch = {
        serverUrl: read('creation-comfy-server'),
        autoConnect: autoConnect ? autoConnect.checked : true,
        timeoutMs: Number(read('creation-comfy-timeout')),
      }
      C.comfyBusy = true
      C.error = ''
      renderKeepScroll()
      api('creation/comfyui/save', patch).then(function (settings) {
        C.comfyBusy = false
        if (C.comfy) C.comfy.settings = settings
        toast(t('daily.creationComfySaved'))
        renderKeepScroll()
      }).catch(function (error) {
        C.comfyBusy = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 探测 ComfyUI 连通性并保存可读结果。 */
    function probeComfy () {
      if (C.comfyBusy) return
      C.comfyBusy = true
      C.comfyStatus = t('daily.creationComfyProbing')
      renderKeepScroll()
      apiGet('creation/comfyui/probe').then(function (result) {
        C.comfyBusy = false
        C.comfyStatus = result && result.detail ? String(result.detail) : ''
        renderKeepScroll()
      }).catch(function (error) {
        C.comfyBusy = false
        C.comfyStatus = errorText(error)
        renderKeepScroll()
      })
    }

    /** 读取剪辑草稿列表。 */
    function loadCut () {
      C.cutBusy = true
      return apiGet('creation/aipddcut/drafts').then(function (result) {
        C.cutBusy = false
        C.cut = result || null
      }).catch(function (error) {
        C.cutBusy = false
        C.cut = { root: '', exists: false, drafts: [], error: errorText(error) }
      })
    }

    /** 重新读取剪辑草稿并刷新界面。 */
    function refreshCut () {
      loadCut().then(function () { renderKeepScroll() })
    }

    /** 读取图片创作目录与图片库。 */
    function loadImages () {
      return Promise.all([
        apiGet('creation/image/catalog').then(function (result) { C.imageCatalog = result || null }).catch(function () { C.imageCatalog = null }),
        apiGet('creation/image/list').then(function (result) {
          C.imageList = result && Array.isArray(result.items) ? result.items : (Array.isArray(result) ? result : [])
        }).catch(function () { C.imageList = [] }),
      ])
    }

    /** 生成图片：提示词必填；成功后刷新图片库并提示文件名。 */
    function generateImage () {
      if (C.imageBusy) return
      var promptInput = document.getElementById('creation-image-prompt') as HTMLTextAreaElement | null
      var prompt = promptInput ? promptInput.value.trim() : ''
      if (!prompt) {
        C.error = t('daily.creationImageNeedPrompt')
        renderKeepScroll()
        return
      }
      var nameInput = document.getElementById('creation-image-name') as HTMLInputElement | null
      var name = nameInput ? nameInput.value.trim() : ''
      C.imageBusy = true
      C.error = ''
      renderKeepScroll()
      api('creation/image/generate', name ? { prompt: prompt, name: name } : { prompt: prompt }).then(function (result) {
        C.imageBusy = false
        var artifact = result && result.artifact ? result.artifact : {}
        toast(t('daily.creationImageDone', { name: artifact.title || artifact.id || '' }))
        return loadImages().then(function () { renderKeepScroll() })
      }).catch(function (error) {
        C.imageBusy = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 读取某一集的故事与分镜提示词（纯本地）。 */
    function loadStoryPrompt (id) {
      var episodeInput = document.getElementById('creation-story-episode') as HTMLInputElement | null
      var episode = Number(episodeInput ? episodeInput.value : C.storyEpisode)
      if (!Number.isInteger(episode) || episode < 1) {
        C.error = t('daily.creationStoryNeedEpisode')
        renderKeepScroll()
        return
      }
      C.storyEpisode = episode
      C.storyBusy = true
      C.error = ''
      renderKeepScroll()
      Promise.all([
        apiGet('creation/story/prompt', { id: id, episode: episode }),
        apiGet('creation/script/prompt', { id: id, episode: episode }),
      ]).then(function (results) {
        C.storyBusy = false
        C.storyPrompt = {
          episode: (results[0] && results[0].episode) || null,
          storyPrompt: (results[0] && results[0].prompt) || null,
          scriptPrompt: (results[1] && results[1].prompt) || null,
        }
        renderKeepScroll()
      }).catch(function (error) {
        C.storyBusy = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 经宿主模型网关生成某一集故事稿。 */
    function writeStory (id) {
      var episodeInput = document.getElementById('creation-story-episode') as HTMLInputElement | null
      var episode = Number(episodeInput ? episodeInput.value : C.storyEpisode)
      if (!Number.isInteger(episode) || episode < 1) {
        C.error = t('daily.creationStoryNeedEpisode')
        renderKeepScroll()
        return
      }
      C.storyEpisode = episode
      C.storyBusy = true
      C.error = ''
      C.storyRaw = ''
      renderKeepScroll()
      api('creation/story/write', { id: id, episode: episode }).then(function (result) {
        C.storyBusy = false
        C.storyRaw = result && result.raw ? String(result.raw) : ''
        renderKeepScroll()
      }).catch(function (error) {
        C.storyBusy = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 读取项目的分集列表；失败只清空列表。 */
    function loadEpisodes (id) {
      return apiGet('creation/episodes', { id: id }).then(function (result) {
        C.episodes = result && Array.isArray(result.episodes) ? result.episodes : []
      }).catch(function () {
        C.episodes = []
      })
    }

    /** 把生成的故事稿保存回该集（episode/story）。 */
    function saveStory (id) {
      if (C.storySaving) return
      if (!C.storyRaw) return
      C.storySaving = true
      C.error = ''
      renderKeepScroll()
      api('creation/episode/story', { id: id, episode: C.storyEpisode, story: C.storyRaw }).then(function () {
        C.storySaving = false
        toast(t('daily.creationStorySaved'))
        return loadEpisodes(id).then(function () { renderKeepScroll() })
      }).catch(function (error) {
        C.storySaving = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /** 读取项目的提示词预设。 */
    function loadPrompts (id) {
      C.promptsError = ''
      return apiGet('creation/prompts', { id: id }).then(function (result) {
        C.prompts = result || null
      }).catch(function (error) {
        C.prompts = null
        C.promptsError = errorText(error)
      })
    }

    /** 保存一个提示词预设（reset 为 true 时重置为默认）。 */
    function savePrompt (id, key, reset) {
      var textarea = document.getElementById('creation-prompt-' + key) as HTMLTextAreaElement | null
      var value = textarea ? textarea.value : ''
      if (!reset && !value.trim()) {
        C.error = t('daily.creationPromptsEmpty')
        renderKeepScroll()
        return
      }
      C.storyBusy = true
      C.error = ''
      renderKeepScroll()
      api('creation/prompts/save', { id: id, key: key, value: value, reset: reset === true }).then(function (result) {
        C.storyBusy = false
        C.prompts = result || null
        toast(t(reset ? 'daily.creationPromptsResetDone' : 'daily.creationPromptsSaved'))
        renderKeepScroll()
      }).catch(function (error) {
        C.storyBusy = false
        C.error = errorText(error)
        renderKeepScroll()
      })
    }

    /* ------------------------------------------------ 创作能力的视图 */

    /** 原生工具箱面板：工具下拉、主题 / 额外要求、运行与结果。 */
    function toolboxPanel () {
      var catalog = C.toolboxCatalog
      var tools = catalog && Array.isArray(catalog.tools) ? catalog.tools : []
      var selected = tools.find(function (item) { return item.kind === C.toolboxKind }) || null
      var result = C.toolboxResult
      return h('div', { class: 'panel creation-toolbox' },
        h('h3', null, t('daily.creationToolboxTitle')),
        h('p', { class: 'muted' }, t('daily.creationToolboxHint')),
        C.toolboxError ? h('div', { class: 'notice warn' }, C.toolboxError) : null,
        tools.length
          ? h('div', { class: 'form-grid' },
            field(t('daily.creationToolboxPick'), 'creation-toolbox-kind',
              h('select', {
                id: 'creation-toolbox-kind', disabled: C.toolboxRunning,
                onchange: function (event) { C.toolboxKind = (event.target as HTMLSelectElement).value; renderKeepScroll() },
              }, tools.map(function (item) {
                var status = t(item.available ? 'daily.creationToolboxAvailable' : 'daily.creationToolboxUnavailable')
                return h('option', { value: item.kind, selected: item.kind === C.toolboxKind },
                  t('daily.creationToolboxOption', { title: item.title, status: status }))
              })), { full: true }),
            selected
              ? field(t('daily.creationToolboxTopic'), 'creation-toolbox-topic',
                h('textarea', {
                  id: 'creation-toolbox-topic', rows: 4, disabled: C.toolboxRunning,
                  placeholder: selected.desc || '',
                }), { full: true })
              : null,
            field(t('daily.creationToolboxRequirement'), 'creation-toolbox-requirement',
              textInput('creation-toolbox-requirement', '', 'text', { disabled: C.toolboxRunning }), { full: true }))
          : h('div', { class: 'muted' }, C.toolboxError ? t('daily.creationToolboxEmptyCatalog') : t('common.loading')),
        selected ? h('div', { class: 'muted' }, t('daily.creationToolboxDesc') + '：' + (selected.desc || '')) : null,
        h('div', { class: 'toolbar mt-12' },
          h('button', {
            class: 'btn primary', disabled: C.toolboxRunning || !selected || !selected.available,
            onclick: function () { runToolbox() },
          }, C.toolboxRunning ? t('daily.creationToolboxRunning') : t('daily.creationToolboxRun'))),
        result
          ? h('div', { class: 'creation-toolbox-result' },
            h('div', { class: 'toolbar' },
              h('h4', null, t('daily.creationToolboxResult')),
              h('button', { class: 'btn small', onclick: function () { copyToolboxResult() } }, t('daily.creationToolboxCopy'))),
            h('pre', { class: 'creation-output' }, String(result.content || '')))
          : null)
    }

    /** ComfyUI 连接面板：地址 / 自动连接 / 超时，保存与探测。 */
    function comfyPanel () {
      var settings = (C.comfy && C.comfy.settings) || {}
      return h('div', { class: 'panel creation-comfy' },
        h('h3', null, t('daily.creationComfyTitle')),
        h('p', { class: 'muted' }, t('daily.creationComfyHint')),
        C.comfy
          ? h('div', { class: 'form-grid' },
            field(t('daily.creationComfyServer'), 'creation-comfy-server',
              textInput('creation-comfy-server', settings.serverUrl || '', 'text', { disabled: C.comfyBusy }), { full: true }),
            field(t('daily.creationComfyTimeout'), 'creation-comfy-timeout',
              textInput('creation-comfy-timeout', settings.timeoutMs === undefined ? 30000 : settings.timeoutMs, 'number',
                { min: '1000', max: '120000', disabled: C.comfyBusy })),
            field(t('daily.creationComfyAutoConnect'), 'creation-comfy-autoconnect',
              h('div', { class: 'check' }, h('input', {
                id: 'creation-comfy-autoconnect', type: 'checkbox',
                checked: settings.autoConnect !== false, disabled: C.comfyBusy,
              }))),
            h('div', { class: 'kv-row' },
              h('span', { class: 'muted' }, t('daily.creationComfyFile')),
              h('code', null, String(C.comfy.file || ''))))
          : h('div', { class: 'muted' }, t('daily.creationComfyUnconfigured')),
        C.comfyStatus ? h('div', { class: 'notice' }, C.comfyStatus) : null,
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn primary', disabled: C.comfyBusy, onclick: function () { saveComfy() } }, t('daily.creationComfySave')),
          h('button', { class: 'btn', disabled: C.comfyBusy, onclick: function () { probeComfy() } }, t('daily.creationComfyProbe'))))
    }

    /** 剪辑草稿面板：只读列出 AIPDDCut 草稿目录。 */
    function cutPanel () {
      var cut = C.cut
      var drafts = cut && Array.isArray(cut.drafts) ? cut.drafts : []
      var columns = [
        { title: t('daily.creationCutName'), key: 'name' },
        { title: t('daily.creationCutKind'), render: function (row) {
          return t(row.kind === 'dir' ? 'daily.creationCutKindDir' : 'daily.creationCutKindFile')
        } },
        { title: t('daily.creationCutSize'), render: function (row) { return String(row.bytes || 0) } },
        { title: t('daily.creationCutUpdated'), render: function (row) { return formatTime(row.updatedAt) } },
      ]
      return h('div', { class: 'panel creation-cut' },
        h('h3', null, t('daily.creationCutTitle')),
        h('p', { class: 'muted' }, t('daily.creationCutHint')),
        cut
          ? h('div', null,
            h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationCutRoot')), h('code', null, String(cut.root || ''))),
            h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationCutCount')), h('span', null, String(drafts.length))),
            cut.exists === false ? h('div', { class: 'notice warn' }, t('daily.creationCutMissing')) : null,
            cut.error ? h('div', { class: 'notice error', role: 'alert' }, String(cut.error)) : null)
          : null,
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn', disabled: C.cutBusy, onclick: function () { refreshCut() } }, t('daily.creationCutList'))),
        cut && cut.exists !== false
          ? table(columns, drafts, t('daily.creationCutEmpty'))
          : null)
    }

    /** 图片来源标记映射为可读文案；未知来源原样显示。 */
    function imageSourceLabel (value: any): string {
      var key = String(value || '').trim()
      if (!key) return ''
      if (key === 'generate' || key === 'annotate' || key === 'upload') return t('daily.creationImageSource.' + key)
      return key
    }

    /** 字节数格式化为 B / KB / MB；非法值返回空串。 */
    function formatBytes (value: any): string {
      var bytes = Number(value) || 0
      if (bytes <= 0) return ''
      if (bytes < 1024) return bytes + ' B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
      return (bytes / 1024 / 1024).toFixed(1) + ' MB'
    }

    /** 在产物工作台打开一张图片（通过 daily-views 暴露的公共入口；独立打开面板时退化为提示）。 */
    function openImageArtifact (item) {
      var api = (window as any).__awbotdshDailyViews
      if (api && typeof api.openArtifact === 'function') {
        api.openArtifact('image', item && item.rawId !== undefined ? item.rawId : '')
        return
      }
      toast(t('daily.creationImageUnavailable'), 'error')
    }

    /** 图片生成面板：目录（模型 / 尺寸 / 可用性）、提示词表单与图片库列表。 */
    function imagePanel () {
      var catalog = C.imageCatalog
      var images = C.imageList || []
      var columns = [
        { title: t('daily.creationImageName'), render: function (row) {
          return h('a', {
            class: 'link', href: '#',
            onclick: function (event) { event.preventDefault(); openImageArtifact(row) },
          }, row.title || row.id || '')
        } },
        { title: t('daily.creationImageSource'), render: function (row) { return imageSourceLabel(row.source) } },
        { title: t('daily.creationImageSize'), render: function (row) { return formatBytes(row.size) } },
        { title: t('daily.creationImageCreated'), render: function (row) { return formatTime(row.createdAt || row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', {
            class: 'btn small', type: 'button',
            onclick: function () { openImageArtifact(row) },
          }, t('daily.creationImageOpen'))
        } },
      ]
      return h('div', { class: 'panel creation-image' },
        h('h3', null, t('daily.creationImageTitle')),
        h('p', { class: 'muted' }, t('daily.creationImageHint')),
        catalog
          ? h('div', { class: 'kv-row' },
            h('span', { class: 'muted' }, t('daily.creationImageCatalog')),
            h('span', null,
              t('daily.creationImageModel') + '：' + (catalog.imageModel || t('common.none')) + ' · ' +
              t('daily.creationImageSize') + '：' + (catalog.size || '') + ' · ' +
              (catalog.mediaAvailable ? t('daily.creationImageMediaReady') : t('daily.creationImageMediaMissing'))))
          : null,
        h('div', { class: 'form-grid' },
          field(t('daily.creationImagePrompt'), 'creation-image-prompt',
            h('textarea', { id: 'creation-image-prompt', rows: 3, disabled: C.imageBusy }), { full: true }),
          field(t('daily.creationImageName'), 'creation-image-name',
            textInput('creation-image-name', '', 'text', { disabled: C.imageBusy }), { full: true })),
        h('div', { class: 'toolbar mt-12' },
          h('button', {
            class: 'btn primary', disabled: C.imageBusy || (catalog && !catalog.mediaAvailable),
            onclick: function () { generateImage() },
          }, C.imageBusy ? t('daily.creationImageGenerating') : t('daily.creationImageGenerate'))),
        h('h4', null, t('daily.creationImageList')),
        table(columns, images, t('daily.creationImageListEmpty')))
    }

    /** 故事与分镜面板：按集读取提示词、生成故事稿、保存故事稿，并列出已有分集。 */
    function storyPanel (project) {
      var story = C.storyPrompt
      var episodes = C.episodes || []
      var episodeColumns = [
        { title: t('daily.creationStoryEpisode'), key: 'index' },
        { title: t('daily.creationStoryTitle'), key: 'title' },
        { title: t('daily.creationStoryRaw'), render: function (row) { return String(row.story || '') } },
        { title: t('daily.creationStoryBeats'), render: function (row) { return String((row.beats || []).length) } },
      ]
      return h('div', { class: 'panel creation-story' },
        h('h3', null, t('daily.creationStoryTitle')),
        h('p', { class: 'muted' }, t('daily.creationStoryHint')),
        h('div', { class: 'form-grid' },
          field(t('daily.creationStoryEpisode'), 'creation-story-episode',
            h('input', {
              type: 'number', id: 'creation-story-episode', min: '1', max: '200',
              value: String(C.storyEpisode || 1), disabled: C.storyBusy,
            }))),
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn', disabled: C.storyBusy, onclick: function () { loadStoryPrompt(project.id) } }, t('daily.creationStoryLoadPrompt')),
          h('button', { class: 'btn primary', disabled: C.storyBusy, onclick: function () { writeStory(project.id) } },
            C.storyBusy ? t('daily.creationStoryWriting') : t('daily.creationStoryWrite'))),
        story && story.storyPrompt
          ? h('div', { class: 'creation-story-prompts' },
            h('h4', null, t('daily.creationStoryStoryPrompt')),
            h('div', { class: 'muted' }, t('daily.creationStorySystem')),
            h('pre', { class: 'creation-output' }, String(story.storyPrompt.system || '')),
            h('div', { class: 'muted' }, t('daily.creationStoryUser')),
            h('pre', { class: 'creation-output' }, String(story.storyPrompt.user || '')),
            story.scriptPrompt
              ? h('div', null,
                h('h4', null, t('daily.creationStoryScriptPrompt')),
                h('div', { class: 'muted' }, t('daily.creationStorySystem')),
                h('pre', { class: 'creation-output' }, String(story.scriptPrompt.system || '')),
                h('div', { class: 'muted' }, t('daily.creationStoryUser')),
                h('pre', { class: 'creation-output' }, String(story.scriptPrompt.user || '')))
              : null)
          : null,
        C.storyRaw
          ? h('div', { class: 'creation-story-raw' },
            h('h4', null, t('daily.creationStoryRaw')),
            h('pre', { class: 'creation-output' }, C.storyRaw),
            h('div', { class: 'toolbar mt-12' },
              h('button', {
                class: 'btn primary', disabled: C.storySaving,
                onclick: function () { saveStory(project.id) },
              }, t('daily.creationStorySave'))))
          : null,
        h('h4', null, t('daily.creationStoryEpisodes')),
        table(episodeColumns, episodes, t('daily.creationStoryEpisodesEmpty')))
    }

    /** 提示词预设面板：每个预设一个可编辑文本域，可保存或重置。 */
    function promptsPanel (project) {
      var payload = C.prompts
      var items = payload && Array.isArray(payload.items) ? payload.items : []
      return h('div', { class: 'panel creation-prompts' },
        h('h3', null, t('daily.creationPromptsTitle')),
        h('p', { class: 'muted' }, t('daily.creationPromptsHint')),
        C.promptsError ? h('div', { class: 'notice error', role: 'alert' }, C.promptsError) : null,
        items.length
          ? h('div', null, items.map(function (item) {
            return h('div', { class: 'creation-prompt-item' },
              h('label', { for: 'creation-prompt-' + item.key }, item.key + (item.isOverridden ? ' *' : '')),
              h('textarea', {
                id: 'creation-prompt-' + item.key, rows: 3, disabled: C.storyBusy,
              }, item.value || ''),
              h('div', { class: 'toolbar mt-12' },
                h('button', {
                  class: 'btn small primary', disabled: C.storyBusy,
                  onclick: function () { savePrompt(project.id, item.key, false) },
                }, t('daily.creationPromptsSave')),
                h('button', {
                  class: 'btn small', disabled: C.storyBusy || !item.isOverridden,
                  onclick: function () { savePrompt(project.id, item.key, true) },
                }, t('daily.creationPromptsReset'))))
          }))
          : h('div', { class: 'muted' }, C.promptsError ? t('daily.creationPromptsEmptyList') : t('common.loading')))
    }

    /* ------------------------------------------------ 视图 */

    /** 设置页：只渲染创作设置表单（日常工作设置里的「创作」分区使用），不重复项目列表与 hero。 */
    function settingsPage () {
      var status = C.status
      if (C.error && !status) {
        // 首次加载失败：只给错误与重试，不渲染可编辑表单，避免用户在默认值上保存覆盖配置。
        return h('div', { class: 'panel' },
          h('div', { class: 'notice error has-actions', role: 'alert' },
            h('div', { class: 'notice-text' }, C.error),
            h('div', { class: 'notice-actions' },
              h('button', { class: 'btn small', onclick: function () { load() } }, t('common.retry')))))
      }
      if (!status) return h('div', { class: 'panel' }, h('div', { class: 'muted' }, t('common.loading')))
      return h('div', { class: 'panel creation-settings-page' },
        C.error ? h('div', { class: 'notice error', role: 'alert' }, C.error) : null,
        status.importedFromLegacy ? h('div', { class: 'notice' }, t('daily.creationImported')) : null,
        (status.warnings && status.warnings.length)
          ? h('div', { class: 'notice warn' }, status.warnings.map(function (line: unknown) { return h('div', null, String(line)) }))
          : null,
        settingsForm(status.settings || {}),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.creationDataTitle')),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationRootLabel')), h('code', null, String(status.root || ''))),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationSettingsFile')), h('code', null, String(status.settingsFile || ''))),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationProjectsDir')), h('code', null, String(status.projectsDir || '')))))
    }

    function page () {
      var status = C.status
      if (status && C.project) return projectPage(C.project)
      if (C.error && !status) {
        // 首次加载失败：只给错误与重试，不渲染可编辑表单，避免用户在默认值上保存覆盖配置。
        return h('div', { class: 'page' },
          h('div', { class: 'notice error has-actions', role: 'alert' },
            h('div', { class: 'notice-text' }, C.error),
            h('div', { class: 'notice-actions' },
              h('button', { class: 'btn small', onclick: function () { load() } }, t('common.retry')))))
      }
      if (!status) {
        return h('div', { class: 'page' },
          h('div', { class: 'panel' }, h('div', { class: 'muted' }, t('common.loading'))))
      }
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.creationTitle')),
          h('p', null, t('daily.creationDesc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, t('daily.creationRootLabel') + '：' + String(status.root || '')))),
        C.error ? h('div', { class: 'notice error', role: 'alert' }, C.error) : null,
        status.importedFromLegacy ? h('div', { class: 'notice' }, t('daily.creationImported')) : null,
        (status.warnings && status.warnings.length)
          ? h('div', { class: 'notice warn' }, status.warnings.map(function (line: unknown) { return h('div', null, String(line)) }))
          : null,
        projectsPanel(),
        toolboxPanel(),
        imagePanel(),
        comfyPanel(),
        cutPanel(),
        h('details', {
          class: 'creation-settings-advanced creation-page-settings',
          open: C.settingsOpen === true,
          ontoggle: function (event) { C.settingsOpen = Boolean((event.target as HTMLDetailsElement).open) },
        },
        h('summary', null, t('daily.creationSettingsPageHint')),
        settingsForm(status.settings || {})),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.creationDataTitle')),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationRootLabel')), h('code', null, String(status.root || ''))),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationSettingsFile')), h('code', null, String(status.settingsFile || ''))),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationProjectsDir')), h('code', null, String(status.projectsDir || '')))),
        h('div', { class: 'panel' },
          h('p', { class: 'muted' }, t('daily.creationNextHint'))))
    }

    /** 创作项目区：新建表单 + 项目列表（点击进入详情）。 */
    function projectsPanel () {
      var projects = C.projects || []
      var warnings = C.projectsWarnings || []
      var columns = [
        { title: t('daily.creationProjectTitle'), render: function (row) {
          return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openProject(row.id) } }, row.title || row.id)
        } },
        { title: t('daily.creationFieldAspectRatio'), render: function (row) { return row.aspectRatio || '' } },
        { title: t('daily.creationProjectStats'), render: function (row) {
          return t('daily.creationProjectStatsValue', { chapters: row.chapters || 0, episodes: row.episodes || 0, characters: row.characters || 0 })
        } },
        { title: t('daily.creationProjectSourceChars'), render: function (row) { return String(row.sourceChars || 0) } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small', onclick: function () { openProject(row.id) } }, t('daily.creationProjectOpen'))
        } },
      ]
      return h('div', { class: 'panel creation-projects' },
        h('h3', null, t('daily.creationProjectsTitle')),
        h('p', { class: 'muted' }, t('daily.creationProjectsHint')),
        warnings.length
          ? h('div', { class: 'notice warn' }, warnings.map(function (line: unknown) { return h('div', null, String(line)) }))
          : null,
        h('div', { class: 'form-grid' },
          field(t('daily.creationProjectTitle'), 'creation-new-title',
            h('input', {
              type: 'text', id: 'creation-new-title', placeholder: t('daily.creationProjectTitlePlaceholder'),
              disabled: C.projectBusy,
            }), { required: true }),
          field(t('daily.creationProjectSource'), 'creation-new-source',
            h('textarea', {
              id: 'creation-new-source', rows: 3, placeholder: t('daily.creationProjectSourceHint'), disabled: C.projectBusy,
            }), { full: true })),
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn primary', disabled: C.projectBusy, onclick: function () { createProject() } },
            C.projectBusy ? t('daily.creationSaving') : t('daily.creationProjectCreate'))),
        C.projects === null
          ? h('div', { class: 'muted' }, t('common.loading'))
          : table(columns, projects, t('daily.creationProjectsEmpty')))
    }

    /** 单个创作项目详情：风格、原文、阶段与导出/删除入口。 */
    function projectPage (project) {
      var stages = project.stages || {}
      var style = project.style || {}
      var ratios = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
      return h('div', { class: 'page creation-project' },
        h('section', { class: 'hero' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { reset(); C.error = ''; render() } }, '← ' + t('daily.creationBackToProjects'))),
          h('h2', null, project.title || project.id),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, t('daily.creationProjectIdLabel') + '：' + String(project.id || '')),
            h('span', { class: 'pill' }, t('daily.creationFieldAspectRatio') + '：' + String(style.aspectRatio || '')),
            h('span', { class: 'pill' }, t('daily.creationProjectStats') + '：' + t('daily.creationProjectStatsValue', {
              chapters: (project.chapters || []).length,
              episodes: (project.episodes || []).length,
              characters: (project.characters || []).length,
            })))),
        C.error ? h('div', { class: 'notice error', role: 'alert' }, C.error) : null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.creationProjectStyle')),
          h('div', { class: 'form-grid' },
            field(t('daily.creationFieldAspectRatio'), 'creation-project-aspect',
              h('select', { id: 'creation-project-aspect', disabled: C.projectBusy }, ratios.map(function (item) {
                return h('option', { value: item, selected: item === (style.aspectRatio || '9:16') }, item)
              }))),
            field(t('daily.creationFieldTargetEpisodes'), 'creation-project-episodes',
              h('input', {
                type: 'number', id: 'creation-project-episodes', min: '1', max: '200',
                value: String(style.targetEpisodes || 12), disabled: C.projectBusy,
              })),
            field(t('daily.creationFieldTargetBeats'), 'creation-project-beats',
              h('input', {
                type: 'number', id: 'creation-project-beats', min: '4', max: '80',
                value: String(style.targetBeats || 18), disabled: C.projectBusy,
              })),
            field(t('daily.creationProjectGenre'), 'creation-project-genre',
              h('input', { type: 'text', id: 'creation-project-genre', value: String(style.genre || ''), disabled: C.projectBusy })),
            field(t('daily.creationProjectTone'), 'creation-project-tone',
              h('input', { type: 'text', id: 'creation-project-tone', value: String(style.tone || ''), disabled: C.projectBusy }))),
          h('div', { class: 'toolbar mt-12' },
            h('button', { class: 'btn primary', disabled: C.projectBusy, onclick: function () { saveProjectStyle(project.id) } }, t('daily.creationSaveStyle')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.creationProjectSourceTitle')),
          h('div', { class: 'muted' }, t('daily.creationProjectSourceChars') + '：' + String(project.sourceChars || 0)),
          h('textarea', { id: 'creation-project-source', rows: 10, disabled: C.projectBusy }, C.projectSource || ''),
          h('div', { class: 'toolbar mt-12' },
            h('button', { class: 'btn primary', disabled: C.projectBusy, onclick: function () { saveProjectSource(project.id) } }, t('daily.creationSaveSource')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.creationProjectStages')),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationProjectUpdated')), h('span', null, formatTime(project.updatedAt))),
          h('div', { class: 'kv-row' }, h('span', { class: 'muted' }, t('daily.creationProjectIngest')), h('span', null, stageLabel(stages.ingest))),
          h('div', { class: 'toolbar mt-12' },
            h('button', { class: 'btn', disabled: C.projectBusy, onclick: function () { exportProject(project.id) } }, t('daily.creationProjectExport')),
            h('button', { class: 'btn danger', disabled: C.projectBusy, onclick: function () { removeProject(project.id) } }, t('common.delete')))),
        storyPanel(project),
        promptsPanel(project))
    }

    function selectInput (id: string, value: string, choices: Array<{ value: string; label: string }>) {
      return h('select', { id: id, disabled: C.busy }, choices.map(function (choice) {
        return h('option', { value: choice.value, selected: choice.value === value }, choice.label)
      }))
    }

    function textInput (id: string, value: unknown, type?, extra?) {
      return h('input', Object.assign({
        id: id,
        type: type || 'text',
        value: value === undefined || value === null ? '' : String(value),
        disabled: C.busy,
      }, extra || {}))
    }

    /** 一组模型选择：provider + model 两个输入框（均为空表示不选择）。 */
    function selectionFields (prefix: string, label: string, value: any) {
      var current = value && typeof value === 'object' ? value : {}
      return field(label, prefix + '-provider',
        h('div', { class: 'toolbar' },
          textInput(prefix + '-provider', current.provider || '', 'text', { placeholder: t('daily.creationFieldProvider'), 'aria-label': t('daily.creationFieldProvider') }),
          textInput(prefix + '-model', current.model || '', 'text', { placeholder: t('daily.creationFieldModel'), 'aria-label': t('daily.creationFieldModel') })),
        { full: true, hint: t('daily.creationFieldSelectionHint') })
    }

    /** 创作设置表单：覆盖 `src/creations/settings.ts` 的 CreationSettings 全部字段，按用途分组。 */
    function settingsForm (settings) {
      var value = settings || {}
      var ratios = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
      var resolutions = ['720p', '1080p']
      var appearances = ['follow', 'light', 'dark']
      var stageFps = [24, 25, 30]
      var channels = ['local', 'aliyun', 'tencent', 'tos']
      var sync = value.artifactSync || {}
      return h('div', { class: 'panel creation-settings' },
        h('h3', null, t('daily.creationSettingsTitle')),
        h('p', { class: 'muted' }, t('daily.creationSettingsHint')),
        h('h4', null, t('daily.creationSettingsBasic')),
        h('div', { class: 'form-grid' },
          field(t('daily.creationFieldAppearance'), 'creation-appearance',
            selectInput('creation-appearance', value.appearance || 'follow', appearances.map(function (item) {
              return { value: item, label: t('daily.creationAppearance.' + item) }
            }))),
          field(t('daily.creationFieldAspectRatio'), 'creation-aspect-ratio',
            selectInput('creation-aspect-ratio', value.aspectRatio || '9:16', ratios.map(function (item) {
              return { value: item, label: item }
            }))),
          field(t('daily.creationFieldVideoResolution'), 'creation-video-resolution',
            selectInput('creation-video-resolution', value.videoResolution || '720p', resolutions.map(function (item) {
              return { value: item, label: item }
            }))),
          field(t('daily.creationFieldMediaConcurrency'), 'creation-media-concurrency',
            textInput('creation-media-concurrency', value.mediaConcurrency === undefined ? 2 : value.mediaConcurrency, 'number', { min: '1', max: '8' })),
          field(t('daily.creationFieldTargetEpisodes'), 'creation-target-episodes',
            textInput('creation-target-episodes', value.targetEpisodes === undefined ? 12 : value.targetEpisodes, 'number', { min: '1', max: '200' })),
          field(t('daily.creationFieldTargetBeats'), 'creation-target-beats',
            textInput('creation-target-beats', value.targetBeats === undefined ? 18 : value.targetBeats, 'number', { min: '4', max: '80' })),
          field(t('daily.creationFieldWorkspaceDir'), 'creation-workspace-dir',
            textInput('creation-workspace-dir', value.workspaceDir || ''), { full: true }),
          field(t('daily.creationFieldAipddcutDir'), 'creation-aipddcut-dir',
            textInput('creation-aipddcut-dir', value.aipddcutDir || ''), { full: true, hint: t('daily.creationFieldAipddcutHint') })),
        h('h4', null, t('daily.creationSettingsModels')),
        h('div', { class: 'form-grid' },
          selectionFields('creation-text-selection', t('daily.creationFieldTextSelection'), value.textSelection),
          selectionFields('creation-repair-selection', t('daily.creationFieldRepairSelection'), value.repairSelection),
          selectionFields('creation-vision-selection', t('daily.creationFieldVisionSelection'), value.visionSelection),
          field(t('daily.creationFieldImageModel'), 'creation-image-model',
            textInput('creation-image-model', value.imageModel || ''), { full: true }),
          field(t('daily.creationFieldVideoModel'), 'creation-video-model',
            textInput('creation-video-model', value.videoModel || ''), { full: true }),
          field(t('daily.creationFieldTtsModel'), 'creation-tts-model',
            textInput('creation-tts-model', value.ttsModel || '')),
          field(t('daily.creationFieldTtsVoice'), 'creation-tts-voice',
            textInput('creation-tts-voice', value.ttsVoice || 'alloy')),
          field(t('daily.creationFieldMusicModel'), 'creation-music-model',
            textInput('creation-music-model', value.musicModel || '')),
          field(t('daily.creationFieldEmbeddingModel'), 'creation-embedding-model',
            textInput('creation-embedding-model', value.embeddingModel || '')),
          field(t('daily.creationFieldEmbeddingDimension'), 'creation-embedding-dimension',
            textInput('creation-embedding-dimension', value.embeddingDimension === undefined ? 0 : value.embeddingDimension, 'number', { min: '0', max: '8192' })),
          field(t('daily.creationFieldEnhanceModel'), 'creation-enhance-model',
            textInput('creation-enhance-model', value.enhanceModel || '')),
          field(t('daily.creationFieldModel3dModel'), 'creation-model3d-model',
            textInput('creation-model3d-model', value.model3dModel || '')),
          field(t('daily.creationFieldEmbedUrl'), 'creation-embed-url',
            textInput('creation-embed-url', value.embedUrl || ''), { full: true })),
        h('details', {
          class: 'creation-settings-advanced',
          open: C.advancedOpen === true,
          ontoggle: function (event) { C.advancedOpen = Boolean((event.target as HTMLDetailsElement).open) },
        },
        h('summary', null, t('daily.creationSettingsAdvanced')),
        h('h4', null, t('daily.creationSettingsStage')),
        h('div', { class: 'form-grid' },
          field(t('daily.creationFieldStageFps'), 'creation-stage-fps',
            selectInput('creation-stage-fps', String(value.stageFps === undefined ? 24 : value.stageFps), stageFps.map(function (item) {
              return { value: String(item), label: String(item) }
            }))),
          field(t('daily.creationFieldStageDuration'), 'creation-stage-duration',
            textInput('creation-stage-duration', value.stageDurationSeconds === undefined ? 15 : value.stageDurationSeconds, 'number', { min: '1', max: '60' })),
          field(t('daily.creationFieldStageFocal'), 'creation-stage-focal',
            textInput('creation-stage-focal', value.stageFocalLength === undefined ? 42 : value.stageFocalLength, 'number', { min: '18', max: '120' })),
          field(t('daily.creationFieldStageAspect'), 'creation-stage-aspect',
            textInput('creation-stage-aspect', value.stageAspectRatio || '16:9'))),
        h('h4', null, t('daily.creationSettingsStorage')),
        h('div', { class: 'form-grid' },
          field(t('daily.creationFieldAssetChannel'), 'creation-asset-channel',
            selectInput('creation-asset-channel', value.assetChannel || 'local', channels.map(function (item) {
              return { value: item, label: t('daily.creationChannel.' + item) }
            }))),
          field(t('daily.creationFieldAssetPublicBaseUrl'), 'creation-asset-public-base-url',
            textInput('creation-asset-public-base-url', value.assetPublicBaseUrl || '')),
          field(t('daily.creationFieldTosEnabled'), 'creation-tos-enabled',
            h('div', { class: 'check' }, h('input', { id: 'creation-tos-enabled', type: 'checkbox', checked: value.tosEnabled === true, disabled: C.busy }))),
          field(t('daily.creationFieldTosUseVideoFrame'), 'creation-tos-use-video-frame',
            h('div', { class: 'check' }, h('input', { id: 'creation-tos-use-video-frame', type: 'checkbox', checked: value.tosUseForVideoFrame !== false, disabled: C.busy }))),
          field(t('daily.creationFieldTosRegion'), 'creation-tos-region',
            textInput('creation-tos-region', value.tosRegion || 'cn-beijing')),
          field(t('daily.creationFieldTosBucket'), 'creation-tos-bucket',
            textInput('creation-tos-bucket', value.tosBucket || '')),
          field(t('daily.creationFieldTosEndpoint'), 'creation-tos-endpoint',
            textInput('creation-tos-endpoint', value.tosEndpoint || '')),
          field(t('daily.creationFieldTosPrefix'), 'creation-tos-prefix',
            textInput('creation-tos-prefix', value.tosPrefix || 'drama/')),
          field(t('daily.creationFieldTosPublicBaseUrl'), 'creation-tos-public-base-url',
            textInput('creation-tos-public-base-url', value.tosPublicBaseUrl || '')),
          field(t('daily.creationFieldAliyunRegion'), 'creation-aliyun-oss-region',
            textInput('creation-aliyun-oss-region', value.aliyunOssRegion || 'cn-hangzhou')),
          field(t('daily.creationFieldAliyunBucket'), 'creation-aliyun-oss-bucket',
            textInput('creation-aliyun-oss-bucket', value.aliyunOssBucket || '')),
          field(t('daily.creationFieldAliyunEndpoint'), 'creation-aliyun-oss-endpoint',
            textInput('creation-aliyun-oss-endpoint', value.aliyunOssEndpoint || '')),
          field(t('daily.creationFieldAliyunPrefix'), 'creation-aliyun-oss-prefix',
            textInput('creation-aliyun-oss-prefix', value.aliyunOssPrefix || 'drama-assets/')),
          field(t('daily.creationFieldTencentRegion'), 'creation-tencent-cos-region',
            textInput('creation-tencent-cos-region', value.tencentCosRegion || 'ap-guangzhou')),
          field(t('daily.creationFieldTencentBucket'), 'creation-tencent-cos-bucket',
            textInput('creation-tencent-cos-bucket', value.tencentCosBucket || '')),
          field(t('daily.creationFieldTencentPrefix'), 'creation-tencent-cos-prefix',
            textInput('creation-tencent-cos-prefix', value.tencentCosPrefix || 'drama-assets/')),
          fieldGroup(t('daily.creationFieldSyncTargets'),
            h('div', { class: 'toolbar' },
              h('label', { class: 'check-row' }, h('input', { id: 'creation-sync-project', type: 'checkbox', checked: sync.project !== false, disabled: C.busy }), t('daily.creationSync.project')),
              h('label', { class: 'check-row' }, h('input', { id: 'creation-sync-local', type: 'checkbox', checked: sync.local !== false, disabled: C.busy }), t('daily.creationSync.local')),
              h('label', { class: 'check-row' }, h('input', { id: 'creation-sync-cloud', type: 'checkbox', checked: sync.cloud !== false, disabled: C.busy }), t('daily.creationSync.cloud'))),
            { full: true }))),
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn primary', disabled: C.busy, onclick: function () { saveSettings() } },
            C.busy ? t('daily.creationSaving') : t('common.save')),
          h('button', { class: 'btn', disabled: C.busy, onclick: function () { load() } }, t('common.refresh'))))
    }

    return {
      page: page,
      settingsPage: settingsPage,
      load: load,
      reset: reset,
      openProject: openProject,
      loaded: function () { return Boolean(C.status) },
      state: function () { return C },
    }
  }

  ;(window as any).AwbotdshInsightCreationViews = { install: install }
})()
