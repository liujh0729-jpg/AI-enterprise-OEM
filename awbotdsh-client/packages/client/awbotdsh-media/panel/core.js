(function () {
  'use strict'

  var DP = window.DramaPanel = {}
  var LOCALES = window.DramaLocales || { zh: {}, en: {} }
  var JOB_TEXT = {
    '一键生产': 'runtime.job.oneClick',
    'One-click production': 'runtime.job.oneClick',
    '小说解析': 'runtime.job.ingest',
    'Parse novel': 'runtime.job.ingest',
    '分集规划': 'runtime.job.episodes',
    'Plan episodes': 'runtime.job.episodes',
    '故事生成': 'runtime.job.story',
    'Generate stories': 'runtime.job.story',
    '故事优化': 'runtime.job.optimizeStory',
    'Optimize story': 'runtime.job.optimizeStory',
    '剧本生成': 'runtime.job.script',
    'Generate script': 'runtime.job.script',
    '人物规划': 'runtime.job.characters',
    'Plan characters': 'runtime.job.characters',
    '场景规划': 'runtime.job.scenes',
    'Plan scenes': 'runtime.job.scenes',
    '道具规划': 'runtime.job.props',
    'Plan props': 'runtime.job.props',
    '分镜提示词': 'runtime.job.prompts',
    'Storyboard prompts': 'runtime.job.prompts',
    '人物定妆照': 'runtime.job.portraits',
    'Character portraits': 'runtime.job.portraits',
    '场景图': 'runtime.job.sceneImages',
    'Scene images': 'runtime.job.sceneImages',
    '首帧': 'runtime.job.frames',
    'First frames': 'runtime.job.frames',
    '视频片段': 'runtime.job.videos',
    'Video clips': 'runtime.job.videos',
    '配音': 'runtime.job.audio',
    'Speech': 'runtime.job.audio',
    '合成成片': 'runtime.job.compose',
    'Compose film': 'runtime.job.compose',
    '成片增强': 'runtime.job.enhance',
    'Enhance film': 'runtime.job.enhance'
  }
  var PROGRESS_TEXT = {
    '准备中': 'runtime.progress.preparing',
    'Preparing': 'runtime.progress.preparing',
    '进行中': 'job.running',
    'In progress': 'job.running',
    '完成': 'status.done',
    'Done': 'status.done',
    '解析小说片段': 'runtime.progress.ingest',
    'Parse novel passages': 'runtime.progress.ingest',
    '小说解析完成': 'runtime.progress.ingestDone',
    'Novel parsed': 'runtime.progress.ingestDone',
    '规划分集': 'runtime.progress.episodes',
    'Plan episodes': 'runtime.progress.episodes',
    '分集完成': 'runtime.progress.episodesDone',
    'Episodes planned': 'runtime.progress.episodesDone',
    '生成故事': 'runtime.progress.story',
    'Generate stories': 'runtime.progress.story',
    '生成剧本': 'runtime.progress.script',
    'Generate script': 'runtime.progress.script',
    '人物卡规划': 'runtime.progress.characters',
    'Plan character cards': 'runtime.progress.characters',
    '人物卡完成': 'runtime.progress.charactersDone',
    'Character cards completed': 'runtime.progress.charactersDone',
    '场景规划': 'runtime.progress.scenes',
    'Plan scenes': 'runtime.progress.scenes',
    '场景完成': 'runtime.progress.scenesDone',
    'Scenes completed': 'runtime.progress.scenesDone',
    '道具规划': 'runtime.progress.props',
    'Plan props': 'runtime.progress.props',
    '道具完成': 'runtime.progress.propsDone',
    'Props completed': 'runtime.progress.propsDone',
    '生成人物定妆照': 'runtime.progress.portraits',
    'Generate character portraits': 'runtime.progress.portraits',
    '生成场景图': 'runtime.progress.sceneImages',
    'Generate scene images': 'runtime.progress.sceneImages',
    '生成首帧': 'runtime.progress.frames',
    'Generate first frames': 'runtime.progress.frames',
    '生成视频片段': 'runtime.progress.videos',
    'Generate video clips': 'runtime.progress.videos',
    '生成配音': 'runtime.progress.audio',
    'Generate speech': 'runtime.progress.audio',
    '合成成片': 'runtime.progress.compose',
    'Compose film': 'runtime.progress.compose',
    '成片增强': 'runtime.progress.enhance',
    'Enhance film': 'runtime.progress.enhance'
  }
  var RUNTIME_TEXT = {
    '媒体网关未接入': 'runtime.error.mediaNotConnected',
    '未启用': 'option.disabled',
    '已接入': 'gateway.connected',
    'AWBotDSH AIPDD 多模态': 'gateway.aipddBackend',
    '火山 AI MediaKit': 'gateway.volcBackend',
    'Media gateway not connected': 'runtime.error.mediaNotConnected',
    '操作已取消': 'runtime.error.cancelled',
    '任务已取消': 'runtime.error.jobCancelled',
    '进程重启，任务已中断；请重新发起': 'runtime.error.restarted',
    '用户取消': 'runtime.error.userCancelled',
    '插件卸载': 'runtime.error.pluginUnloaded',
    '尚未配置文本模型：请到 Harness「设置 → 模型」选择一个默认模型，或在「创作」设置里绑定文本模型': 'runtime.error.noTextModel',
    '模型返回为空，无法解析 JSON': 'runtime.error.emptyReply',
    '还没有分集，请先规划分集': 'runtime.error.noEpisodes',
    '项目还没有小说正文：先在画布或项目页「从小说导入」，再解析小说': 'runtime.error.emptySource',
    '小说正文为空': 'runtime.error.emptyNovel',
    '分集规划没有返回任何剧集，请重试或换用能力更强的文本模型': 'runtime.error.noPlannedEpisodes',
    '故事生成没有返回正文': 'runtime.error.emptyStory',
    '故事正文为空': 'runtime.error.emptyStoryText',
    '故事优化没有返回正文': 'runtime.error.storyOptimizationEmpty',
    '剧本没有返回任何 beat，请重试或换用能力更强的文本模型': 'runtime.error.noBeats',
    '还没有剧本，无法规划场景': 'runtime.error.noScenesScript',
    '场景规划没有返回任何场景': 'runtime.error.noScenesResult',
    '还没有剧本，无法规划道具': 'runtime.error.noPropsScript',
    '还没有剧本，无法生成分镜提示词': 'runtime.error.noPromptScript',
    '项目还没完成小说解析，请先解析小说': 'runtime.error.bibleMissing',
    '小说解析没有识别人物；请确认正文完整，或换用能力更强的文本模型': 'runtime.error.noCharacters',
    '还没有人物卡：先规划人物卡再生成定妆照': 'runtime.error.noPortraits',
    '还没有场景：先规划场景再生成场景图': 'runtime.error.noScenes',
    '还没有剧本，无法生成首帧': 'runtime.error.noFramesScript',
    '还没有分镜，无法生成视频': 'runtime.error.noVideoScript',
    '还没有台词或旁白，无法生成配音': 'runtime.error.noDialogue',
    '还没有视频片段，无法合成': 'runtime.error.noVideos',
    'ffmpeg 混流失败': 'runtime.error.ffmpegMux',
    '没有可合成的视频片段': 'runtime.error.noComposeVideos',
    'ffmpeg 拼接失败': 'runtime.error.ffmpegConcat',
    'ffmpeg 增强失败': 'runtime.error.ffmpegEnhance',
    '还没有合成成片，无法增强：先跑 drama_media(compose) 或 drama_run(through=final)': 'runtime.error.noFinal',
    '未安装 AIPDD 多模态插件，无法使用火山 MediaKit。': 'runtime.error.volcPluginMissing',
    '火山 MediaKit 没有返回 task_id': 'runtime.error.volcTaskMissing',
    'AIPDD 语音响应没有音频地址或 base64': 'runtime.error.aipddAudioMissing',
    'TOS 未启用。启用后可上传首帧/素材，生成可公网访问的预签名 URL。': 'runtime.error.tosDisabled',
    '还没有填写 TOS 桶名。': 'runtime.error.tosBucketMissing',
    '还没有填写 TOS Access Key / Secret Key。': 'runtime.error.tosKeysMissing',
    'TOS 配置不完整。': 'runtime.error.tosIncomplete',
    'TOS 未配置或未启用：请到「设置 → 创作 → 火山 TOS」填写桶名与 AK/SK': 'runtime.error.tosNotConfigured',
    'TOS 未配置或未启用：请填写桶名与 AK/SK': 'runtime.error.tosNotConfiguredShort',
    '已上传并删除测试对象': 'runtime.error.tosTestNote',
    '请提供小说文件绝对路径': 'runtime.error.sourcePathRequired',
    '删除项目需要显式传 confirm=true': 'runtime.error.deleteConfirmRequired',
    '媒体路径越界': 'runtime.error.mediaPathEscaped',
    '媒体文件不存在': 'runtime.error.mediaFileMissing',
    '请提供 projectId': 'runtime.error.projectIdRequired',
    'kind 只能是 portraits / scenes / frames / videos / audio / compose / enhance': 'runtime.error.invalidMediaKind',
    '未找到 AIPDD 多模态插件：请启用 dsh-awbotdsh-aipdd 后再做成片增强': 'runtime.error.volcEnhancePluginMissing',
    'AIPDD 多模态插件已安装，但还没有配置 AIPDD_API_KEY：请到「通用设置 → API 聚合设置」（或 设置 → 模型 → AIPDD）配置。': 'runtime.error.aipddKeyMissing',
    '未绑定 VOLCENGINE_MEDIAKIT_API_KEY / VOLCENGINE_API_KEY：到「设置 → 创作 → 火山 MediaKit」填写后即可增强成片。': 'runtime.error.volcKeyMissing',
    '请求内容超过 12MB': 'runtime.error.requestTooLarge',
    '请求 JSON 无效': 'runtime.error.requestJsonInvalid'
  }
  var RUNTIME_PATTERNS = [
    { re: /^解析片段 (\d+)\/(\d+)$/, key: 'runtime.progress.chunk', params: ['done', 'total'] },
    { re: /^第 (\d+) 集故事$/, key: 'runtime.progress.episodeStory', params: ['episode'] },
    { re: /^第 (\d+) 集故事完成$/, key: 'runtime.progress.episodeStoryDone', params: ['episode'] },
    { re: /^优化第 (\d+) 集故事$/, key: 'runtime.progress.optimizeStory', params: ['episode'] },
    { re: /^第 (\d+) 集剧本$/, key: 'runtime.progress.episodeScript', params: ['episode'] },
    { re: /^第 (\d+) 集剧本完成$/, key: 'runtime.progress.episodeScriptDone', params: ['episode'] },
    { re: /^已补齐 (\d+) 个镜头提示词$/, key: 'runtime.progress.promptsDone', params: ['count'] },
    { re: /^跳过 (.+)$/, key: 'runtime.progress.skipItem', params: ['name'] },
    { re: /^定妆照 (\d+)\/(\d+)$/, key: 'runtime.progress.portraitsItem', params: ['done', 'total'] },
    { re: /^场景图 (\d+)\/(\d+)$/, key: 'runtime.progress.sceneImageItem', params: ['done', 'total'] },
    { re: /^跳过第 (\d+) 集 Beat (\d+)$/, key: 'runtime.progress.skipBeat', params: ['episode', 'beat'] },
    { re: /^跳过 E(\d+) Beat (\d+)$/, key: 'runtime.progress.skipEnglishBeat', params: ['episode', 'beat'] },
    { re: /^首帧 (\d+)\/(\d+)$/, key: 'runtime.progress.frameItem', params: ['done', 'total'] },
    { re: /^视频 (\d+)\/(\d+)$/, key: 'runtime.progress.videoItem', params: ['done', 'total'] },
    { re: /^配音 (\d+)\/(\d+)$/, key: 'runtime.progress.audioItem', params: ['done', 'total'] },
    { re: /^合成第 (\d+) 集$/, key: 'runtime.progress.composeEpisode', params: ['episode'] },
    { re: /^增强第 (\d+) 集$/, key: 'runtime.progress.enhanceEpisode', params: ['episode'] },
    { re: /^TOS 首帧已上传：(.+)$/, key: 'runtime.tosUploaded', params: ['key'] },
    { re: /^TOS 首帧上传失败，回退 data URL：([\s\S]*)$/, key: 'runtime.tosUploadFailed', params: ['error'], runtime: ['error'] },
    { re: /^响应不是 JSON（HTTP (\d+)）$/, key: 'runtime.error.invalidJsonResponse', params: ['status'] },
    { re: /^文本模型未正常完成：([\s\S]*)$/, key: 'runtime.error.streamInterrupted', params: ['detail'] },
    { re: /^文本模型 (.+) 返回了空内容$/, key: 'runtime.error.emptyModelReply', params: ['model'] },
    { re: /^模型没有返回合法 JSON。原始内容前 400 字：([\s\S]*)$/, key: 'runtime.error.invalidModelJson', params: ['raw'] },
    { re: /^项目 (.+) 正在执行「(.+)」，请等它结束或先取消$/, key: 'runtime.error.activeJob', params: ['id', 'type'], runtime: ['type'] },
    { re: /^第 (\d+) 集还没有故事稿，先生成或保存故事$/, key: 'runtime.error.storyMissing', params: ['episode'] },
    { re: /^第 (\d+) 集没有故事或大纲，无法生成剧本$/, key: 'runtime.error.scriptSourceMissing', params: ['episode'] },
    { re: /^第 (\d+) 集不存在。当前已规划：(.+)$/, key: 'runtime.error.episodeMissing', params: ['episode', 'available'] },
    { re: /^(ffmpeg|ffprobe) 超时$/, key: 'runtime.error.ffmpegTimeout', params: ['command'] },
    { re: /^ffmpeg 合成失败：([\s\S]*)$/, key: 'runtime.error.composeFailed', params: ['detail'] },
    { re: /^火山 MediaKit 未就绪：([\s\S]*)$/, key: 'runtime.error.volcNotReady', params: ['detail'], runtime: ['detail'] },
    { re: /^成片增强未就绪：火山 MediaKit 不可用（([\s\S]*)），本机也没有 ffmpeg 可用。$/, key: 'runtime.error.enhanceNotReady', params: ['detail'], runtime: ['detail'] },
    { re: /^第 (\d+) 集成片文件不存在：(.+)$/, key: 'runtime.error.finalMissing', params: ['episode', 'file'] },
    { re: /^未找到 AIPDD 多模态插件：请启用 dsh-awbotdsh-aipdd（([\s\S]*)）$/, key: 'runtime.error.aipddPluginMissing', params: ['detail'] },
    { re: /^图片 \/ 视频 \/ 语音走 AIPDD 多模态插件网关（(.+)），文本走 DSH 模型网关。$/, key: 'runtime.error.aipddGateway', params: ['url'] },
    { re: /^参考图片超过 20MB：(.+)$/, key: 'runtime.error.referenceTooLarge', params: ['path'] },
    { re: /^下载产物失败（HTTP (\d+)）：([\s\S]*)$/, key: 'runtime.error.downloadFailed', params: ['status', 'url'] },
    { re: /^AIPDD 任务 (.+) (failed|error|cancelled|canceled|expired)$/, key: 'runtime.error.aipddTaskFailed', params: ['id', 'status'] },
    { re: /^AIPDD 任务 (.+) 超时，可稍后用 aipdd_task_status 继续查询$/, key: 'runtime.error.aipddTaskTimeout', params: ['id'] },
    { re: /^AIPDD 图片响应没有图片或任务 ID：([\s\S]*)$/, key: 'runtime.error.aipddImageMissing', params: ['keys'] },
    { re: /^AIPDD 视频响应没有任务 ID：([\s\S]*)$/, key: 'runtime.error.aipddVideoMissing', params: ['keys'] },
    { re: /^AIPDD 语音合成失败（HTTP (\d+)）$/, key: 'runtime.error.aipddSpeechFailed', params: ['status'] },
    { re: /^已绑定 VOLCENGINE_MEDIAKIT_API_KEY，可用于成片画质增强（(.+)）。$/, key: 'runtime.error.volcKeyBound', params: ['url'] },
    { re: /^火山 MediaKit 任务 (.+) 完成但没有产物地址（状态 ([^）]+)）$/, key: 'runtime.error.volcProductMissing', params: ['id', 'status'] },
    { re: /^下载增强成片失败（HTTP (\d+)）$/, key: 'runtime.error.volcDownloadFailed', params: ['status'] },
    { re: /^TOS 已就绪：(.+)（(.+)）$/, key: 'runtime.error.tosReady', params: ['bucket', 'region'] },
    { re: /^TOS (PUT|DELETE) (.+?) 失败（HTTP (\d+)）(?:：([\s\S]*))?$/, key: 'runtime.error.tosRequestFailed', params: ['method', 'key', 'status', 'detail'], prefixDetail: true },
    { re: /^文本主链已完成；媒体阶段未执行：([\s\S]*)$/, key: 'runtime.error.mediaStageSkipped', params: ['detail'], runtime: ['detail'] },
    { re: /^文件不存在：(.+)$/, key: 'runtime.error.sourceFileMissing', params: ['path'] },
    { re: /^文件超过 (\d+)MB，请先拆分$/, key: 'runtime.error.sourceTooLarge', params: ['size'] },
    { re: /^请提供 relative（项目内相对路径）或 path（本机绝对路径）$/, key: 'runtime.error.mediaPathRequired' },
    { re: /^任务 (.+) 不存在$/, key: 'runtime.error.jobMissing', params: ['id'] },
  ]

  DP.app = document.getElementById('app')
  DP.configLayer = document.getElementById('config-layer')
  DP.locale = 'zh'

  DP.t = function (key, params) {
    var current = LOCALES[DP.locale] || {}
    var english = LOCALES.en || {}
    var text = current[key] || english[key] || key
    if (!params) return text
    return text.replace(/\{([^{}]+)\}/g, function (match, name) {
      return params[name] == null ? match : String(params[name])
    })
  }

  DP.runtimeText = function (value) {
    if (value == null) return ''
    var text = String(value)
    var key = JOB_TEXT[text] || PROGRESS_TEXT[text] || RUNTIME_TEXT[text]
    if (key) return DP.t(key)
    var failures = /^(人物定妆照|场景图|首帧|视频|配音)有 (\d+) 项失败：([\s\S]*)$/.exec(text)
    if (failures) {
      var kinds = { '人物定妆照': 'runtime.job.portraits', '场景图': 'runtime.job.sceneImages', '首帧': 'runtime.job.frames', '视频': 'runtime.job.videos', '配音': 'runtime.job.audio' }
      var details = failures[3].split('；').map(function (item) {
        var split = /^([^：:]+)[：:]([\s\S]*)$/.exec(item)
        return split ? split[1] + DP.t('runtime.errorItemSeparator') + DP.runtimeText(split[2]) : item
      }).join(DP.t('runtime.errorListSeparator'))
      return DP.t('runtime.error.mediaFailures', { kind: DP.t(kinds[failures[1]]), count: failures[2], detail: details })
    }
    for (var i = 0; i < RUNTIME_PATTERNS.length; i += 1) {
      var pattern = RUNTIME_PATTERNS[i]
      var match = pattern.re.exec(text)
      if (!match) continue
      var params = {}
      pattern.params.forEach(function (name, index) {
        var part = match[index + 1]
        if (pattern.runtime && pattern.runtime.indexOf(name) !== -1 && part) part = DP.runtimeText(part)
        if (pattern.prefixDetail && name === 'detail' && part) part = DP.t('runtime.errorItemSeparator') + part
        params[name] = part || ''
      })
      var rendered = DP.t(pattern.key, params)
      if (pattern.suffix) return rendered + params[pattern.suffix]
      return rendered
    }
    return text
  }

  function captureForm() {
    var fields = []
    var active = document.activeElement
    var selection = null
    if (active && /^(INPUT|TEXTAREA)$/.test(active.tagName) && active.type !== 'file') {
      selection = {
        start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
        end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
        direction: active.selectionDirection || 'none'
      }
    }
    ;(DP.app ? DP.app.querySelectorAll('input[id],textarea[id],select[id]') : []).forEach(function (field) {
      if (field.type === 'file') return
      fields.push({ id: field.id, value: field.value })
    })
    return {
      fields: fields,
      focus: active && active.id && fields.some(function (field) { return field.id === active.id }) ? active.id : '',
      selection: selection
    }
  }

  function restoreForm(saved) {
    saved.fields.forEach(function (field) {
      var node = document.getElementById(field.id)
      if (node && node.type !== 'file') node.value = field.value
    })
    if (!saved.focus) return
    var node = document.getElementById(saved.focus)
    if (!node) return
    try { node.focus({ preventScroll: true }) } catch (error) { node.focus() }
    if (saved.selection && typeof node.setSelectionRange === 'function' && saved.selection.start !== null) {
      try { node.setSelectionRange(saved.selection.start, saved.selection.end, saved.selection.direction) } catch (error) { return }
    }
  }

  function refreshLabels() {
    DP.STAGE_LABELS = {
      ingest: DP.t('stage.ingest'), episodes: DP.t('stage.episodes'), plan: DP.t('stage.plan'),
      prompts: DP.t('stage.prompts'), media: DP.t('stage.media'), compose: DP.t('stage.compose'), export: DP.t('stage.export')
    }
    DP.EPISODE_LABELS = { story: DP.t('episodeStage.story'), script: DP.t('episodeStage.script'), media: DP.t('episodeStage.media'), compose: DP.t('episodeStage.compose') }
    DP.STATUS_TEXT = { pending: DP.t('status.pending'), running: DP.t('status.running'), done: DP.t('status.done'), failed: DP.t('status.failed'), blocked: DP.t('status.blocked'), cancelled: DP.t('status.cancelled') }
  }

  DP.setLocale = function (locale) {
    var saved = captureForm()
    DP.locale = typeof locale === 'string' && /^zh/i.test(locale) ? 'zh' : 'en'
    document.documentElement.lang = DP.locale === 'zh' ? 'zh-CN' : 'en'
    document.title = DP.t('document.title')
    refreshLabels()
    DP.render()
    restoreForm(saved)
  }

  DP.ICONS = {
    upload: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m6 10 6-6 6 6"/><path d="M4 20h16"/></svg>',
    screenplay: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v16H4z"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>',
    script: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v5M16 4v5"/></svg>',
    storyboard: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    image: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="m21 16-5-5L5 20"/></svg>',
    video: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-2v8l-4-2"/></svg>',
    audio: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"/></svg>',
    compose: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h7"/><path d="m16 15 4 3-4 3z"/></svg>',
    style: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16"/></svg>'
  }

  // 默认布局两两不重叠：节点按钮都在节点内部，重叠会让下层按钮点不到。
  DP.NODE_DEFS = [
    { id: 'upload', titleKey: 'node.upload', icon: 'upload', x: 60, y: 60, w: 320, h: 350, surface: 'input' },
    { id: 'style', titleKey: 'node.style', icon: 'style', x: 60, y: 460, w: 220, h: 124, surface: 'input' },
    { id: 'screenplay', titleKey: 'node.screenplay', icon: 'screenplay', x: 420, y: 60, w: 480, h: 320, surface: 'panel' },
    { id: 'script', titleKey: 'node.script', icon: 'script', x: 940, y: 60, w: 480, h: 320, surface: 'panel' },
    { id: 'storyboard', titleKey: 'node.storyboard', icon: 'storyboard', x: 1460, y: 60, w: 800, h: 600, surface: 'panel' },
    { id: 'image', titleKey: 'node.image', icon: 'image', x: 320, y: 460, w: 580, h: 360, surface: 'input' },
    { id: 'video', titleKey: 'node.video', icon: 'video', x: 940, y: 720, w: 580, h: 380, surface: 'input' },
    { id: 'audio', titleKey: 'node.audio', icon: 'audio', x: 940, y: 460, w: 480, h: 210, surface: 'panel' },
    { id: 'compose', titleKey: 'node.compose', icon: 'compose', x: 1560, y: 720, w: 240, h: 136, surface: 'input' }
  ]
  DP.NODE_MAP = {}
  DP.NODE_DEFS.forEach(function (def) { DP.NODE_MAP[def.id] = def })
  /** 画布布局版本：3 起布局只记录用户添加的节点。 */
  DP.CANVAS_LAYOUT_VERSION = 3
  DP.EDGES = [
    ['upload', 'screenplay'], ['screenplay', 'script'], ['script', 'storyboard'],
    ['screenplay', 'image'], ['image', 'video'], ['storyboard', 'video'],
    ['script', 'audio'], ['video', 'compose'], ['audio', 'compose'], ['style', 'image'], ['style', 'video']
  ]

  DP.state = {
    view: location.pathname.indexOf('/drama/settings') === 0 ? 'settings' : 'home',
    currentId: '',
    data: null,
    detail: null,
    models: null,
    hostTheme: 'dark',
    mediaModels: null,
    mediaModelsAt: 0,
    mediaModelsLoading: false,
    mediaModelsPending: null,
    message: null,
    projectTab: 'canvas',
    promptLibrary: null,
    promptLibraryFor: '',
    promptLibraryError: '',
    promptLibraryLoading: false,
    configs: {},
    openEpisode: 0,
    settingsSection: 'production',
    showCreate: false,
    createMode: 'simple',
    importOpen: false,
    positions: {},
    viewport: { x: 40, y: 80, z: 0.8 },
    selectedNode: '',
    addPanel: false,
    locked: false,
    drag: null,
    pan: null,
    loadedFor: '',
    fittedFor: '',
    saveTimer: null,
  }

  /** 作业标签带 `[项目 id]` 前缀，展示时去掉。 */
  function jobTypeText(job) {
    var label = String((job && (job.label || job.type)) || '')
    return label.replace(/^\[[^\]]+\]\s*/, '')
  }

  DP.esc = function (value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }

  DP.fmtDate = function (value) {
    if (!value) return ''
    var date = new Date(value)
    if (isNaN(date.getTime())) return String(value)
    var pad = function (n) { return String(n).padStart(2, '0') }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  }

  DP.api = function (path, body) {
    var options = { credentials: 'same-origin', headers: { accept: 'application/json' } }
    if (body !== undefined) {
      options.method = 'POST'
      options.headers['content-type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
    return fetch('/api/drama' + path, options).then(function (response) {
      return response.json().catch(function () { return { error: DP.t('runtime.error.invalidJsonResponse', { status: response.status }) } }).then(function (data) {
        if (!response.ok || (data && data.error)) throw new Error((data && data.error) || ('HTTP ' + response.status))
        return data
      })
    })
  }

  DP.render = function () {}
  /** 配置层默认实现：config.js 会覆盖 renderConfig；缺它时画布照常工作。 */
  DP.renderConfig = function () {}

  DP.notify = function (kind, key, params) {
    DP.state.message = { kind: kind, key: key, params: params || {} }
    DP.render()
  }

  DP.setMessage = function (kind, text) {
    DP.state.message = text ? { kind: kind, text: text } : null
    DP.render()
  }

  /** 插件外观：跟随客户端，或由本插件设置强制浅/深。 */
  DP.applyTheme = function () {
    var settings = (DP.state.data && DP.state.data.settings) || {}
    var mode = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'follow'
    var effective = mode === 'follow' ? (DP.state.hostTheme === 'light' ? 'light' : 'dark') : mode
    document.documentElement.dataset.theme = effective
  }

  /** 媒体网关的模型目录（图片/视频/语音）：设置页与画布节点都用下拉选择，不让人手输。 */
  DP.loadMediaModels = function (force) {
    var now = Date.now()
    if (!force && DP.state.mediaModels !== null && now - DP.state.mediaModelsAt < 60_000) {
      return Promise.resolve(DP.state.mediaModels)
    }
    if (DP.state.mediaModelsLoading && DP.state.mediaModelsPending) return DP.state.mediaModelsPending
    DP.state.mediaModelsLoading = true
    var pending = DP.api('/media-models').then(function (data) {
      DP.state.mediaModels = data || { media: { groups: {} } }
      DP.state.mediaModelsAt = Date.now()
    }).catch(function (error) {
      DP.state.mediaModels = { media: { groups: {} }, error: error.message }
      DP.state.mediaModelsAt = Date.now()
    }).then(function () {
      DP.state.mediaModelsLoading = false
      DP.state.mediaModelsPending = null
      // 设置页与画布（视频节点模型下拉）都依赖这份目录。
      if (DP.state.view === 'settings' || DP.state.currentId) DP.render()
      else if (DP.renderConfig) DP.renderConfig()
      return DP.state.mediaModels
    })
    DP.state.mediaModelsPending = pending
    return pending
  }

  /** 模型目录里某一能力的模型 id（image / video / audio），没有目录时为空数组。 */
  DP.mediaModelIds = function (kind) {
    var catalog = DP.state.mediaModels || {}
    var groups = (catalog.media && catalog.media.groups) || {}
    return (groups[kind] || []).map(function (model) {
      return model && model.id ? String(model.id) : ''
    }).filter(Boolean)
  }

  /** 项目级提示词预设：进入「提示词预设」tab 时按项目读取一次。 */
DP.loadPromptLibrary = function (projectId, force) {
  var id = projectId || DP.state.currentId
  if (!id) return
  if (DP.state.promptLibraryLoading) return
  if (DP.state.promptLibrary && DP.state.promptLibrary.projectId === id) return
  if (!force && DP.state.promptLibraryFor === id) return
  DP.state.promptLibraryFor = id
  DP.state.promptLibraryLoading = true
  DP.state.promptLibraryError = ''
  DP.api('/prompt-presets?id=' + encodeURIComponent(id)).then(function (data) {
    DP.state.promptLibrary = data && typeof data === 'object'
      ? data
      : { projectId: id, items: [] }
    DP.state.promptLibrary.projectId = id
  }).catch(function (error) {
    DP.state.promptLibraryError = error.message
  }).then(function () {
    DP.state.promptLibraryLoading = false
    if (DP.state.currentId === id && DP.state.projectTab === 'prompts') DP.render()
  })
}

DP.refresh = function () {
    return Promise.all([DP.api('/state'), DP.api('/models').catch(function () { return null })]).then(function (rows) {
      DP.state.data = rows[0]
      DP.applyTheme()
      if (rows[1]) DP.state.models = rows[1]
      if (!DP.state.currentId) {
        DP.state.detail = null
        return DP.render()
      }
      return DP.api('/project?id=' + encodeURIComponent(DP.state.currentId)).then(function (detail) {
        DP.state.detail = detail
        DP.state.configs = detail.configs || {}
        if (DP.state.loadedFor !== DP.state.currentId) {
          DP.state.positions = {}
          var layoutVersion = detail.project && detail.project.canvasLayoutVersion
          if (layoutVersion === DP.CANVAS_LAYOUT_VERSION) {
            // 节点只由用户「添加节点」产生：布局里没有位置的节点不画。
            var saved = detail.canvas || {}
            DP.NODE_DEFS.forEach(function (def) {
              var point = saved[def.id]
              if (point) DP.state.positions[def.id] = { x: Number(point.x), y: Number(point.y) }
            })
          } else {
            // v2 及更早版本把整套默认节点写进了布局，那是系统初始化而不是用户添加，升级时清空。
            DP.savePositions(DP.CANVAS_LAYOUT_VERSION)
          }
          DP.state.loadedFor = DP.state.currentId
          DP.state.fittedFor = ''
          DP.state.selectedNode = ''
          DP.state.projectTab = 'canvas'
          DP.state.promptLibrary = null
          DP.state.promptLibraryFor = ''
          DP.state.promptLibraryError = ''
        }
        DP.render()
      }).catch(function (error) {
        DP.state.currentId = ''
        DP.state.detail = null
        DP.setMessage('error', error.message)
      })
    }).catch(function (error) {
      DP.setMessage('error', error.message)
    })
  }

  /** 盯住刚启动的作业：结束时刷新并直接显示失败原因（画布没有作业失败区）。 */
  DP.watchJob = function (jobId, type) {
    if (!jobId) return
    var projectId = DP.state.currentId
    var attempts = 0
    function tick() {
      if (DP.state.currentId !== projectId) return
      attempts += 1
      if (attempts > 900) return
      DP.api('/status?jobId=' + encodeURIComponent(jobId)).then(function (data) {
        var job = data && data.job
        if (!job) return
        if (job.status === 'running' || job.status === 'stopping') {
          setTimeout(tick, 1200)
          return
        }
        if (job.status === 'failed') {
          DP.state.message = {
            kind: 'error',
            key: 'message.jobFailed',
            params: { type: DP.runtimeText(type || jobTypeText(job)), error: DP.runtimeText(job.detail || '') }
          }
        }
        DP.refresh()
      }).catch(function () {
        setTimeout(tick, 3000)
      })
    }
    setTimeout(tick, 1000)
  }

  DP.act = function (path, body, okKey, okParams) {
    DP.state.message = null
    DP.render()
    return DP.api('/' + path, body).then(function (data) {
      var job = data && data.job
      DP.state.message = job
        ? { kind: 'ok', key: 'message.jobStarted', params: { type: data.job.type, id: data.job.id } }
        : { kind: 'ok', key: okKey || 'message.done', params: okParams || {} }
      if (job && job.id) DP.watchJob(job.id, job.type || jobTypeText(job))
      return DP.refresh().then(function () { return data })
    }).catch(function (error) {
      DP.state.message = { kind: 'error', text: error.message }
      DP.render()
      return null
    })
  }

  DP.messageText = function (message) {
    if (!message.key) return DP.runtimeText(message.text)
    var params = message.params || {}
    if (message.key === 'message.jobStarted') {
      params = { type: DP.runtimeText(params.type), id: params.id }
    }
    return DP.t(message.key, params)
  }

  DP.statusText = function (status) {
    var key = 'status.' + status
    return DP.t(key) === key ? (status || '') : DP.t(key)
  }

  DP.chip = function (label, status) {
    var text = DP.statusText(status)
    return '<span class="chip ' + DP.esc(status) + '">' + DP.esc(label) + (status && status !== 'pending' ? ' · ' + DP.esc(text) : '') + '</span>'
  }

  DP.stageChips = function (stages) {
    return Object.keys(DP.STAGE_LABELS).map(function (key) {
      return DP.chip(DP.t('stage.' + key), (stages || {})[key] || 'pending')
    }).join('')
  }

  DP.projectOf = function () {
    return DP.state.detail && DP.state.detail.detail ? DP.state.detail.detail : null
  }

  DP.mediaStatus = function () {
    var status = (DP.state.detail && DP.state.detail.media) || (DP.state.data && DP.state.data.media)
    return status || { available: false, detail: DP.t('runtime.error.mediaNotConnected') }
  }

  DP.totalBeats = function (project) {
    return (project.episodes || []).reduce(function (total, episode) { return total + (episode.beats || []).length }, 0)
  }

  DP.nodePos = function (def) {
    return DP.state.positions[def.id] || { x: def.x, y: def.y }
  }

  DP.mediaUrl = function (projectId, rel) {
    if (!rel) return ''
    var parts = String(rel).split(/[\\/]/).filter(Boolean).map(encodeURIComponent)
    return '/drama-media/' + encodeURIComponent(projectId) + '/' + parts.join('/')
  }

  DP.savePositions = function (layoutVersion) {
    if (!DP.state.currentId) return
    if (DP.state.saveTimer) clearTimeout(DP.state.saveTimer)
    var version = Number(layoutVersion)
    DP.state.saveTimer = setTimeout(function () {
      DP.state.saveTimer = null
      DP.api('/canvas', {
        projectId: DP.state.currentId,
        positions: DP.state.positions,
        ...(Number.isFinite(version) && version >= 2 ? { layoutVersion: version } : {})
      }).catch(function () {})
    }, 450)
  }

  DP.setLocale('zh')
  window.addEventListener('message', function (event) {
    if (event.origin !== location.origin || event.source !== window.parent) return
    if (!event.data) return
    if (event.data.type === 'awbotdsh-media:locale' && typeof event.data.locale === 'string') {
      DP.setLocale(event.data.locale)
      return
    }
    if (event.data.type === 'awbotdsh:theme' && (event.data.appearance === 'light' || event.data.appearance === 'dark')) {
      DP.state.hostTheme = event.data.appearance
      DP.applyTheme()
      return
    }
  })
  window.parent.postMessage({ type: 'awbotdsh-media:ready' }, location.origin)
})()
