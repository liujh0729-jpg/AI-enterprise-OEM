(function () {
  'use strict'

  var DP = window.DramaPanel = {}
  // 内部主名 Creation；DramaLocales 仅为兼容旧面板脚本保留。
  var LOCALES = window.CreationLocales || window.DramaLocales || { zh: {}, en: {} }
  /* ── postMessage 协议 ───────────────────────────────────────
   * 面板运行时的唯一消息名表：core.js 与 events.js 只读 DP.PROTOCOL，不手写
   * 字面量。DP.PROTOCOL 由 scripts/generate-panel-protocol.mjs 从
   * src/client/protocol.ts 的 PANEL_MESSAGES 生成（下方生成块，请勿手改）；
   * 改名只改源文件并重新生成，tests/protocol-panel.client.spec.ts 防止腐烂。
   */
  // @generated protocol:start（scripts/generate-panel-protocol.mjs 生成，请勿手改）
  DP.PROTOCOL = {
    ready: 'awbotdsh-media:ready',
    openTools: 'awbotdsh-media:open-tools',
    openComfyUI: 'awbotdsh-media:open-comfyui',
    openComfyMarket: 'awbotdsh-media:open-comfy-market',
    comfyProbe: 'awbotdsh-media:comfyui-probe',
    openComputeSettings: 'awbotdsh-media:open-compute-settings',
    openImageEditor: 'awbotdsh-media:open-image-editor',
    openStage: 'awbotdsh-media:open-stage',
    openGarment: 'awbotdsh-media:open-garment',
    pickDirectory: 'awbotdsh-media:pick-directory',
    pickDirectoryResult: 'awbotdsh-media:picked-directory',
    locale: 'awbotdsh-media:locale',
    theme: 'awbotdsh:theme',
    comfyOpenStatus: 'awbotdsh-media:comfyui-status',
    comfyReadiness: 'awbotdsh-media:comfyui-readiness'
  }
  // @generated protocol:end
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
    '生成分镜': 'runtime.progress.script',
    'Generate storyboard': 'runtime.progress.script',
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
    '分镜没有返回任何镜头，请重试或换用能力更强的文本模型': 'runtime.error.noBeats',
    '还没有分镜，无法规划场景': 'runtime.error.noScenesScript',
    '场景规划没有返回任何场景': 'runtime.error.noScenesResult',
    '还没有分镜，无法规划道具': 'runtime.error.noPropsScript',
    '还没有分镜，无法生成分镜提示词': 'runtime.error.noPromptScript',
    '项目还没完成小说解析，请先解析小说': 'runtime.error.bibleMissing',
    '小说解析没有识别人物；请确认正文完整，或换用能力更强的文本模型': 'runtime.error.noCharacters',
    '还没有人物卡：先规划人物卡再生成定妆照': 'runtime.error.noPortraits',
    '还没有场景：先规划场景再生成场景图': 'runtime.error.noScenes',
    '还没有分镜，无法生成首帧': 'runtime.error.noFramesScript',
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
    { re: /^第 (\d+) 集分镜$/, key: 'runtime.progress.episodeScript', params: ['episode'] },
    { re: /^第 (\d+) 集分镜完成$/, key: 'runtime.progress.episodeScriptDone', params: ['episode'] },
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
    { re: /^第 (\d+) 集没有故事或大纲，无法生成分镜$/, key: 'runtime.error.scriptSourceMissing', params: ['episode'] },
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

  /* ── 稳定错误码 ─────────────────────────────────────────────
   * 服务端诊断文案会改，面板不拿完整文案当唯一判据：这里把已知诊断（含中英文
   * 措辞变体）归到稳定码，再用 HTTP 状态兜底，认不出返回 ''（文案原样显示）。
   * 精确文案的翻译仍由上面的 RUNTIME_TEXT / RUNTIME_PATTERNS 负责，保留下文
   * 案的细微差别（例如「任务已取消」与「用户取消」）；错误码只补充措辞变体与
   * 只有状态码的失败，不会覆盖既有精确翻译。
   */
  var ERROR_CODE_TEXT = [
    { re: /^(?:未授权|未登录|登录已过期|登录状态已失效|会话已过期)|^(?:Unauthorized|Sign-?in required|Session expired)/i, code: 'unauthorized' },
    { re: /^(?:没有权限|无权限|没有访问权限|仅宿主所有者可访问)|^(?:Forbidden|Permission denied|Not allowed)/i, code: 'forbidden' },
    { re: /^(?:接口不存在|资源不存在|接口未找到)|^(?:Not found|Endpoint not found)/i, code: 'notFound' },
    { re: /^(?:操作冲突|状态冲突|版本冲突|幂等冲突)|^Conflict/i, code: 'conflict' },
    { re: /^(?:尚未配置|未配置|没有可用的|未绑定)文本模型|^文本模型缺失|^(?:No text model configured|Text model missing)/i, code: 'modelMissing' },
    { re: /^(?:媒体网关未接入|媒体网关尚未接入|媒体网关不可用)|^Media gateway (?:not connected|unavailable)/i, code: 'gatewayNotConnected' },
    { re: /^(?:操作已取消|任务已取消|任务 .+ 已取消|用户取消|已取消|取消|插件卸载|进程重启，任务已中断)[。.！!]?$|^(?:Operation cancelled|Job cancelled|Cancelled by user|Plugin unloaded)[.!]?$/i, code: 'cancelled' },
    { re: /超时|timed out|timeout/i, code: 'timeout' }
  ]
  var ERROR_CODE_STATUS = { 401: 'unauthorized', 403: 'forbidden', 404: 'notFound', 409: 'conflict', 408: 'timeout', 504: 'timeout' }
  var ERROR_CODE_KEYS = {
    unauthorized: 'runtime.error.code.unauthorized',
    forbidden: 'runtime.error.code.forbidden',
    notFound: 'runtime.error.code.notFound',
    conflict: 'runtime.error.code.conflict',
    modelMissing: 'runtime.error.code.modelMissing',
    gatewayNotConnected: 'runtime.error.code.gatewayNotConnected',
    cancelled: 'runtime.error.code.cancelled',
    timeout: 'runtime.error.code.timeout'
  }

  /**
   * 诊断文案 + HTTP 状态 → 稳定错误码。
   * @param message - 服务端诊断文案，可为任意值。
   * @param status - 失败的 HTTP 状态；没有传输状态时省略。
   * @returns 已知错误码之一；认不出（未知文案且状态未归类）返回 ''。
   */
  DP.errorCodeOf = function (message, status) {
    var text = message == null ? '' : String(message).trim()
    if (text) {
      for (var i = 0; i < ERROR_CODE_TEXT.length; i += 1) {
        if (ERROR_CODE_TEXT[i].re.test(text)) return ERROR_CODE_TEXT[i].code
      }
    }
    var numeric = Number(status)
    if (Number.isFinite(numeric) && ERROR_CODE_STATUS[numeric]) return ERROR_CODE_STATUS[numeric]
    return ''
  }

  DP.t = function (key, params) {
    var current = LOCALES[DP.locale] || {}
    var english = LOCALES.en || {}
    var text = current[key] || english[key] || key
    if (!params) return text
    return text.replace(/\{([^{}]+)\}/g, function (match, name) {
      return params[name] == null ? match : String(params[name])
    })
  }

  DP.runtimeText = function (value, status) {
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
    // 精确文案与已知格式都没命中时，改用稳定错误码取 i18n；都认不出才原样显示。
    var code = DP.errorCodeOf(text, status)
    if (code && ERROR_CODE_KEYS[code]) return DP.t(ERROR_CODE_KEYS[code])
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

  /* ── 提示词即时检查（与宿主 creation_prompt_check 同一套规则，纯文本） ── */

  var ABSTRACT_ACTING = ['开心', '高兴', '快乐', '难过', '悲伤', '愤怒', '生气', '震惊', '震撼', '惊讶', '紧张',
    '自信', '兴奋', '感动', '优雅', '酷炫', '高级感', '氛围感',
    'happy', 'sad', 'angry', 'excited', 'surprised', 'shocked', 'confident', 'emotional', 'cool', 'amazing']
  var PACKAGING = ['字幕', '花字', '贴纸', '角标', '水印', '标题字', '文字叠加',
    'subtitle', 'subtitles', 'caption', 'captions', 'sticker', 'watermark', 'lower third', 'text overlay']
  var PROMPT_RULE_TITLES = {
    'abstract-acting': { zh: '抽象表演词', en: 'Abstract acting words' },
    'packaging-in-prompt': { zh: '包装层混入提示词', en: 'Packaging inside the prompt' },
    'repeated-static-detail': { zh: '首帧已给仍重复静态描述', en: 'Repeats static detail of the first frame' }
  }

  function hits (text, words) {
    var lower = text.toLowerCase()
    return words.filter(function (word) { return lower.indexOf(word.toLowerCase()) >= 0 })
  }

  /**
   * 检查一段提示词，返回中文/英文的简短建议。
   * 与宿主 src/reverse/guard-helpers.ts 的规则一致：只提示，不改写。
   * @param {string} text 提示词
   * @param {{ hasFirstFrame?: boolean }} [options]
   * @returns {Array<{rule: string, title: string, detail: string, fix: string}>}
   */
  DP.checkPromptText = function (text, options) {
    var settings = options || {}
    var value = String(text || '').trim()
    var found = []
    var title = function (rule) {
      var entry = PROMPT_RULE_TITLES[rule]
      return entry ? (DP.locale === 'zh' ? entry.zh : entry.en) : rule
    }
    if (!value) return found
    var abstract = hits(value, ABSTRACT_ACTING)
    if (abstract.length) {
      found.push({ rule: 'abstract-acting', title: title('abstract-acting'), detail: abstract.join('、'),
        fix: DP.locale === 'zh' ? '改写成看得见的微表情与动作，例如「嘴角上扬、右手抬起」' : 'Rewrite as visible micro-expression and action' })
    }
    var packaging = hits(value, PACKAGING)
    if (packaging.length) {
      found.push({ rule: 'packaging-in-prompt', title: title('packaging-in-prompt'), detail: packaging.join('、'),
        fix: DP.locale === 'zh' ? '字幕、贴纸等后期叠加不要写进生成提示词' : 'Keep subtitles and stickers out of the generation prompt' })
    }
    if (settings.hasFirstFrame) {
      var statics = hits(value, ['背景是', '穿着', '服装是', '发型是', 'background is', 'wearing', 'outfit'])
      if (statics.length) {
        found.push({ rule: 'repeated-static-detail', title: title('repeated-static-detail'), detail: statics.join('、'),
          fix: DP.locale === 'zh' ? '首帧已提供：删掉重复的静态描述，只写运动、运镜与表情变化' : 'A first frame is supplied: drop repeated static detail' })
      }
    }
    return found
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
  // generate 是节点自己的生成声明：配置层只在声明了 kinds 的节点上渲染生成按钮，
  // 未声明的节点（含所有扩展节点）不出现生成动作，避免固定发 frames。
  DP.NODE_DEFS = [
    { id: 'upload', titleKey: 'node.upload', icon: 'upload', x: 60, y: 60, w: 320, h: 350, surface: 'input' },
    { id: 'style', titleKey: 'node.style', icon: 'style', x: 60, y: 460, w: 220, h: 124, surface: 'input' },
    { id: 'screenplay', titleKey: 'node.screenplay', icon: 'screenplay', x: 420, y: 60, w: 480, h: 320, surface: 'panel' },
    { id: 'script', titleKey: 'node.script', icon: 'script', x: 940, y: 60, w: 480, h: 320, surface: 'panel' },
    { id: 'storyboard', titleKey: 'node.storyboard', icon: 'storyboard', x: 1460, y: 60, w: 800, h: 600, surface: 'panel' },
    {
      id: 'image', titleKey: 'node.image', icon: 'image', x: 320, y: 460, w: 580, h: 360, surface: 'input',
      generate: { kinds: ['portraits', 'scenes', 'frames'], default: 'portraits' }
    },
    {
      id: 'video', titleKey: 'node.video', icon: 'video', x: 940, y: 720, w: 580, h: 380, surface: 'input',
      generate: { kinds: ['videos'], default: 'videos' }
    },
    {
      id: 'audio', titleKey: 'node.audio', icon: 'audio', x: 940, y: 460, w: 480, h: 210, surface: 'panel',
      generate: { kinds: ['audio'], default: 'audio' }
    },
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

  /* ── 插件化节点注册 ─────────────────────────────────────────
   * 后续节点只需 panel/nodes/<id>.js 调一次 DP.registerNode；
   * 内置 9 节点是顺序基准，扩展节点只追加在后面，不改动它们的行为。
   */
  var BUILTIN_NODE_DEFS = DP.NODE_DEFS.slice()
  var NODE_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/
  var DEFAULT_NODE_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 4v16M16 4v16"/></svg>'
  var nodeSeq = 0

  DP.NODE_EXTENSIONS = {}
  DP.NODE_BODIES = {}
  DP.NODE_FIELDS_EXT = {}
  DP.NODE_ACTIONS = {}
  /** 扩展节点的表头状态函数：status(project) -> 'pending'|'running'|'done'|'failed'|'blocked' 或 {text,tone,title}。 */
  DP.NODE_STATUSES = {}

  function nodeWarn(message) {
    if (window.console && typeof window.console.warn === 'function') window.console.warn('[drama] ' + message)
  }

  function numeric(value, fallback) {
    var parsed = Number(value)
    return isFinite(parsed) ? parsed : fallback
  }

  function mergeNodeLocales(locales) {
    if (!locales || typeof locales !== 'object') return
    ;['zh', 'en'].forEach(function (code) {
      var bag = locales[code]
      if (!bag || typeof bag !== 'object') return
      var target = LOCALES[code] || (LOCALES[code] = {})
      Object.keys(bag).forEach(function (key) {
        if (typeof bag[key] === 'string') target[key] = bag[key]
      })
    })
  }

  function isBuiltinNode(id) {
    return BUILTIN_NODE_DEFS.some(function (def) { return def.id === id })
  }

  /** 生成声明归一：只保留有 kinds 的声明，缺省动作必须落在 kinds 里。 */
  function normalizeGenerate(generate) {
    if (!generate || typeof generate !== 'object') return null
    var kinds = Array.isArray(generate.kinds) ? generate.kinds.filter(function (kind) {
      return typeof kind === 'string' && kind
    }) : []
    if (!kinds.length) return null
    var labels = {}
    if (generate.labels && typeof generate.labels === 'object') {
      Object.keys(generate.labels).forEach(function (kind) {
        if (typeof generate.labels[kind] === 'string') labels[kind] = generate.labels[kind]
      })
    }
    return {
      kinds: kinds,
      default: kinds.indexOf(generate.default) >= 0 ? generate.default : kinds[0],
      labels: labels
    }
  }

  /**
   * 合并内置与扩展节点：内置顺序固定，扩展按 def.order（缺省按注册顺序）追加。
   * order 必须唯一：同值节点的先后依赖脚本加载顺序（按文件名字典序），并不稳定。
   */
  function rebuildNodeDefs() {
    var extras = []
    Object.keys(DP.NODE_EXTENSIONS).forEach(function (id) {
      var entry = DP.NODE_EXTENSIONS[id]
      if (entry && !entry.builtin) extras.push(entry)
    })
    extras.sort(function (left, right) {
      return left.order === right.order ? left.seq - right.seq : left.order - right.order
    })
    DP.NODE_DEFS.length = 0
    BUILTIN_NODE_DEFS.forEach(function (def) { DP.NODE_DEFS.push(def) })
    extras.forEach(function (entry) { DP.NODE_DEFS.push(entry.def) })
    DP.NODE_MAP = {}
    DP.NODE_DEFS.forEach(function (def) { DP.NODE_MAP[def.id] = def })
  }

  mergeNodeLocales({
    zh: {
      'node.actionFailed': '节点操作失败：{error}',
      'node.actionUnknown': '节点「{node}」没有操作「{action}」',
      'node.actionMissing': '节点操作缺少名称'
    },
    en: {
      'node.actionFailed': 'Node action failed: {error}',
      'node.actionUnknown': 'Node "{node}" has no action "{action}"',
      'node.actionMissing': 'Node action name is missing'
    }
  })

  /**
   * 注册一个画布节点。
   * @param {object} spec - { def, body, fields, actions, locales, icon, status }
   *   def: { id, titleKey, icon, x, y, w, h, surface, order? }；body(project, def) -> HTML；
   *   fields: 配置层字段数组（同 NODE_FIELDS 结构）；actions: { name: fn(button, state) }，
   *   通过 data-act="node:<id>:<name>" 分派；locales 合并进 DP.t；icon 是 SVG 字符串。
   * @returns {boolean} 注册是否成功；非法 id 只告警，不影响内置节点。
   */
  DP.registerNode = function (spec) {
    if (!spec || typeof spec !== 'object' || !spec.def || typeof spec.def !== 'object') {
      nodeWarn('registerNode 需要 { def } 配置，已忽略')
      return false
    }
    var def = spec.def
    var id = String(def.id || '')
    if (!NODE_ID_PATTERN.test(id)) {
      nodeWarn('节点 id 不合法（小写字母开头，只含小写字母、数字与连字符）：' + id)
      return false
    }
    var previous = DP.NODE_EXTENSIONS[id]
    var builtin = isBuiltinNode(id)
    if (previous || builtin) nodeWarn('节点 id 重复注册，以最后一次为准：' + id)
    var iconKey = typeof def.icon === 'string' && def.icon ? def.icon : id
    if (typeof spec.icon === 'string' && spec.icon.trim()) DP.ICONS[iconKey] = spec.icon.trim()
    if (!DP.ICONS[iconKey]) DP.ICONS[iconKey] = DEFAULT_NODE_ICON
    var seq = previous ? previous.seq : (nodeSeq += 1)
    var normalized = {
      id: id,
      titleKey: typeof def.titleKey === 'string' && def.titleKey ? def.titleKey : 'node.' + id,
      icon: iconKey,
      x: numeric(def.x, 60),
      y: numeric(def.y, 60),
      w: Math.max(180, numeric(def.w, 360)),
      h: Math.max(120, numeric(def.h, 280)),
      surface: def.surface === 'input' ? 'input' : 'panel',
      generate: normalizeGenerate(def.generate)
    }
    DP.NODE_EXTENSIONS[id] = {
      // 覆写内置 id 时保留内置的坐标与顺序，只替换行为（body/fields/actions）。
      def: builtin ? BUILTIN_NODE_DEFS.filter(function (item) { return item.id === id })[0] : normalized,
      order: numeric(def.order, 1000 + seq),
      seq: seq,
      builtin: builtin
    }
    DP.NODE_BODIES[id] = typeof spec.body === 'function' ? spec.body : null
    DP.NODE_FIELDS_EXT[id] = Array.isArray(spec.fields)
      ? spec.fields.filter(function (field) { return field && field.key })
      : []
    DP.NODE_ACTIONS[id] = spec.actions && typeof spec.actions === 'object' ? spec.actions : {}
    DP.NODE_STATUSES[id] = typeof spec.status === 'function' ? spec.status : null
    mergeNodeLocales(spec.locales)
    rebuildNodeDefs()
    if (DP.state && DP.state.detail && typeof DP.render === 'function') DP.render()
    return true
  }

  /** 注册在面板内渲染的工作区视图（如视频剪辑），按 id 索引，供 tab 渲染与事件挂载。 */
  DP.VIEW_EXTENSIONS = {}

  /**
   * 注册一个工作区视图。
   * @param {object} spec - { id, render(), mount(root)?, unmount(root)?, locales? }
   *   id: 视图标识（小写字母开头，只含小写字母、数字与连字符）；render() -> HTML；
   *   mount/unmount 在视图进入/离开时对根节点调用，用于挂事件；locales 合并进 DP.t。
   * @returns {boolean} 注册是否成功；非法 id 只告警。
   */
  DP.registerView = function (spec) {
    if (!spec || typeof spec !== 'object' || typeof spec.id !== 'string' || !NODE_ID_PATTERN.test(spec.id) || typeof spec.render !== 'function') {
      nodeWarn('registerView 需要 { id, render }，已忽略')
      return false
    }
    DP.VIEW_EXTENSIONS[spec.id] = {
      id: spec.id,
      render: spec.render,
      mount: typeof spec.mount === 'function' ? spec.mount : null,
      unmount: typeof spec.unmount === 'function' ? spec.unmount : null
    }
    mergeNodeLocales(spec.locales)
    if (DP.state && typeof DP.render === 'function') DP.render()
    return true
  }

  /**
   * 渲染并挂载一个已注册视图到容器。
   * 同一个容器上切换视图时先卸载上一个视图，避免事件重复绑定。
   * @param {HTMLElement} root - 视图容器。
   * @param {string} id - 视图标识。
   * @returns {boolean} 视图是否存在并完成渲染。
   */
  DP.renderView = function (root, id) {
    var view = DP.VIEW_EXTENSIONS[id]
    if (!root || !view) return false
    // 整页重绘会替换 root 节点：上一次挂载在旧节点上的视图必须先卸载，
    // 否则挂在 window/document 上的监听器（如 keydown）会随每次重绘不断累积。
    var previous = DP.__mountedView
    if (previous && previous.view.unmount) previous.view.unmount(previous.root)
    else if (root.__dpView && root.__dpView.unmount) root.__dpView.unmount(root)
    root.__dpView = view
    root.innerHTML = view.render()
    if (view.mount) view.mount(root)
    DP.__mountedView = { root: root, view: view }
    return true
  }

  DP.state = {
    view: (function () {
      try {
        var q = new URLSearchParams(location.search).get('view')
        if (q === 'projects' || q === 'aipddcut-ai' || q === 'pro3d' || q === 'garment' || q === 'settings') return q
      } catch (error) { /* 无 URLSearchParams 时退回路径判断 */ }
      return location.pathname.indexOf('/drama/settings') === 0 ? 'settings' : 'home'
    })(),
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
    // 画布合成分辨率：最近一次点击的 720p / 1080p，只做重绘后的高亮记忆。
    composeResolution: '',
    openEpisode: 0,
    settingsSection: 'production',
    settingsModelTab: 'image',
    automation: {
      tab: 'library',
      // mode：'' 模板库 / 'create' 创建模板 / 'featured' 用精选模板 / 'custom' 用自建模板。
      mode: '',
      templateId: '',
      customTemplateId: '',
      templateType: 'voiceover',
      templateName: '',
      // 模板封面：'video' / 'image' 二选一，空表示不设封面。
      templateCoverKind: '',
      templateCoverPath: '',
      templateSections: '',
      // AI 创建模板：需求、用户自选模型（provider|model）、草稿与进行中状态。
      aiRequest: '',
      aiModel: '',
      aiDraft: null,
      aiBusy: false,
      aiError: '',
      libraryFilter: 'all',
      libraryCategory: '',
      brief: '',
      media: '',
      aspect: '',
      style: 'voiceover',
      duration: '30',
      plan: null,
      automationId: '',
      record: null,
      error: '',
      busy: false,
      library: { drafts: [], presets: [], templates: [], customTemplates: [] },
      libraryError: '',
      libraryErrors: {},
      libraryLoading: false,
      automations: [],
      automationsLoading: false,
      presetApplyId: ''
    },
    showCreate: false,
    createMode: 'simple',
    importOpen: false,
    positions: {},
    // 连线：null = 从未编辑过，沿用内置主链 DP.EDGES；数组 = 用户编辑后的完整边表。
    // edgesDirty 为真时，即使回到默认态也随保存显式发送 edges:null，撤销才能落盘。
    edges: null,
    edgesDirty: false,
    selectedEdge: null,
    edgeDraft: null,
    viewport: { x: 40, y: 80, z: 0.8 },
    selectedNode: '',
    // 画布多选与布局撤销：selection 是选中集合，selectedNode 仍是配置层的主选中；
    // canvasHistory 只记录 positions，节点配置与任务状态永不入栈。
    selection: [],
    boxSelect: false,
    marquee: null,
    shortcutHelp: false,
    // 画布右上角「制作帮助」浮层：从小说到成片的分步指引。
    guideOpen: false,
    clipboard: null,
    canvasHistory: { undo: [], redo: [] },
    // style 节点就地编辑：styleEdit 展开表单，styleDraft 保存未提交的输入。
    styleEdit: false,
    styleDraft: null,
    styleStatus: '',
    styleError: '',
    addPanel: false,
    // 首页板块折叠状态（本机记忆）：key 是板块 id。
    homeCollapsed: (function () {
      try { return JSON.parse(window.localStorage.getItem('media.home.collapsed') || '{}') || {} } catch (error) { return {} }
    })(),
    // ComfyUI 卡片：comfyOpening 打开中（opening/starting），comfyReady 由宿主探测是否已安装/设置好。
    comfyOpening: false,
    comfyOpeningPhase: '',
    comfyReady: false,
    locked: false,
    drag: null,
    pan: null,
    loadedFor: '',
    fittedFor: '',
    saveTimer: null,
    // 3D 导演台入口：只记当前选中的项目，编辑在父窗口的全屏导演台里进行。
    pro3d: {
      projectId: ''
    },
    // 3D 服装设计入口：选中项目、运行环境报告与已请求过的项目（避免重复请求/死循环）。
    garment: {
      projectId: '',
      env: null,
      envLoading: false,
      envError: '',
      envFor: null,
      busy: false,
      styles: [],
      stylesLoading: false,
      stylesError: '',
      stylesFor: null
    }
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

  /**
   * 统一样式的确认框：复用 .modal-mask / .modal 样式，替代浏览器原生 confirm。
   * 返回 Promise<boolean>：确认 true；取消、关闭按钮、遮罩或 Esc 均为 false。
   * options: { title?, confirmLabel?, cancelLabel?, danger?: 默认 true 使用危险色 }
   */
  DP.confirm = function (message, options) {
    var opts = options || {}
    return new Promise(function (resolve) {
      var existing = document.getElementById('dp-confirm-modal')
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
      var previous = document.activeElement
      var settled = false
      var mask = null
      var onKeydown = function (event) {
        if (event.key === 'Escape') { event.preventDefault(); finish(false) }
      }
      var finish = function (value) {
        if (settled) return
        settled = true
        document.removeEventListener('keydown', onKeydown, true)
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask)
        if (previous && typeof previous.focus === 'function') previous.focus()
        resolve(value)
      }
      mask = document.createElement('div')
      mask.id = 'dp-confirm-modal'
      mask.className = 'modal-mask'
      var dialog = document.createElement('div')
      dialog.className = 'modal'
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      var title = document.createElement('h2')
      title.textContent = opts.title || DP.t('action.confirm')
      var body = document.createElement('div')
      body.className = 'confirm-body'
      body.textContent = String(message == null ? '' : message)
      var actions = document.createElement('div')
      actions.className = 'actions'
      var cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'btn'
      cancel.textContent = opts.cancelLabel || DP.t('action.cancel')
      cancel.addEventListener('click', function () { finish(false) })
      var ok = document.createElement('button')
      ok.type = 'button'
      ok.className = 'btn ' + (opts.danger === false ? 'primary' : 'danger')
      ok.textContent = opts.confirmLabel || DP.t('action.confirm')
      ok.addEventListener('click', function () { finish(true) })
      actions.appendChild(cancel)
      actions.appendChild(ok)
      dialog.appendChild(title)
      dialog.appendChild(body)
      dialog.appendChild(actions)
      mask.appendChild(dialog)
      mask.addEventListener('click', function (event) { if (event.target === mask) finish(false) })
      document.body.appendChild(mask)
      document.addEventListener('keydown', onKeydown, true)
      ok.focus()
    })
  }

  /**
   * 统一样式的输入弹窗：替代浏览器原生 prompt（宿主 iframe 里原生 prompt 常被禁用）。
   * 返回 Promise<string|null>：确认返回输入文本（原样，不 trim）；取消、关闭按钮、遮罩或 Esc 返回 null。
   * options: { title?, placeholder?, confirmLabel?, cancelLabel?, multiline? }
   */
  DP.prompt = function (message, defaultValue, options) {
    var opts = options || {}
    return new Promise(function (resolve) {
      var existing = document.getElementById('dp-prompt-modal')
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
      var previous = document.activeElement
      var settled = false
      var mask = null
      var finish = function (value) {
        if (settled) return
        settled = true
        document.removeEventListener('keydown', onKeydown, true)
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask)
        if (previous && typeof previous.focus === 'function') previous.focus()
        resolve(value)
      }
      var onKeydown = function (event) {
        if (event.key === 'Escape') { event.preventDefault(); finish(null) }
      }
      mask = document.createElement('div')
      mask.id = 'dp-prompt-modal'
      mask.className = 'modal-mask'
      var dialog = document.createElement('div')
      dialog.className = 'modal dp-prompt-dialog'
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-modal', 'true')
      var title = document.createElement('h2')
      title.textContent = opts.title || DP.t('action.input')
      var body = document.createElement('div')
      body.className = 'confirm-body'
      body.textContent = String(message == null ? '' : message)
      var field = document.createElement(opts.multiline ? 'textarea' : 'input')
      field.className = 'dp-prompt-input'
      if (!opts.multiline) field.setAttribute('type', 'text')
      else field.rows = 4
      field.value = defaultValue == null ? '' : String(defaultValue)
      if (opts.placeholder) field.setAttribute('placeholder', String(opts.placeholder))
      var actions = document.createElement('div')
      actions.className = 'actions'
      var cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'btn'
      cancel.textContent = opts.cancelLabel || DP.t('action.cancel')
      cancel.addEventListener('click', function () { finish(null) })
      var ok = document.createElement('button')
      ok.type = 'button'
      ok.className = 'btn primary'
      ok.textContent = opts.confirmLabel || DP.t('action.confirm')
      ok.addEventListener('click', function () { finish(field.value) })
      field.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !opts.multiline) { event.preventDefault(); finish(field.value) }
      })
      actions.appendChild(cancel)
      actions.appendChild(ok)
      dialog.appendChild(title)
      dialog.appendChild(body)
      dialog.appendChild(field)
      dialog.appendChild(actions)
      mask.appendChild(dialog)
      mask.addEventListener('click', function (event) { if (event.target === mask) finish(null) })
      document.body.appendChild(mask)
      document.addEventListener('keydown', onKeydown, true)
      field.focus()
      if (typeof field.select === 'function') field.select()
    })
  }

  DP.fmtDate = function (value) {
    if (!value) return ''
    var date = new Date(value)
    if (isNaN(date.getTime())) return String(value)
    var pad = function (n) { return String(n).padStart(2, '0') }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
  }

  /* ── 节点共享的展示辅助 ────────────────────────────────────
   * 像素/画幅/时长、文件名脱敏、错误三段、参考素材 chip、复制按钮都在这里，
   * 节点只拼 HTML 并注册动作，避免各写一份。样式类名集中在此，便于补 CSS。
   */

  /** 像素文本：`1920×1080`；任一值非正数返回空串。 */
  DP.pixelText = function (width, height) {
    var w = Math.round(Number(width) || 0)
    var h = Math.round(Number(height) || 0)
    return w > 0 && h > 0 ? w + '×' + h : ''
  }

  /** 画幅：按最大公约数约分（1920×1080 → 16:9）；无效尺寸返回空串。 */
  DP.aspectOf = function (width, height) {
    var w = Math.round(Number(width) || 0)
    var h = Math.round(Number(height) || 0)
    if (w <= 0 || h <= 0) return ''
    var a = w
    var b = h
    while (b) {
      var rest = a % b
      a = b
      b = rest
    }
    return Math.round(w / a) + ':' + Math.round(h / a)
  }

  /** 时长文本：不足一分钟保留一位小数（3.2s），更长给 分:秒。 */
  DP.durationText = function (ms) {
    var seconds = Number(ms) / 1000
    if (!isFinite(seconds) || seconds <= 0) return ''
    if (seconds < 60) return String(Math.round(seconds * 10) / 10) + 's'
    var whole = Math.round(seconds)
    var pad = function (n) { return String(n).padStart(2, '0') }
    return Math.floor(whole / 60) + ':' + pad(whole % 60)
  }

  /** 媒体元信息：像素 + 画幅 + 时长，缺项跳过。 */
  DP.mediaMetaText = function (width, height, durationMs) {
    var parts = []
    var pixels = DP.pixelText(width, height)
    if (pixels) parts.push(pixels)
    var aspect = DP.aspectOf(width, height)
    if (aspect) parts.push(aspect)
    var duration = DP.durationText(durationMs)
    if (duration) parts.push(duration)
    return parts.join(' · ')
  }

  /**
   * 文件名：只保留最后一段，去掉盘符、反斜杠目录与查询串。
   * 节点一律用它显示用户文件，绝不显示本机绝对路径。
   */
  DP.fileNameOf = function (value) {
    var text = String(value === undefined || value === null ? '' : value).trim()
    if (!text) return ''
    text = text.replace(/[?#].*$/, '').replace(/\\/g, '/')
    var parts = text.split('/').filter(Boolean)
    var name = parts.length ? parts[parts.length - 1] : ''
    return name.replace(/^[A-Za-z]:/, '')
  }

  /** 文件是否疑似本机绝对路径（盘符、UNC、/home、/Users、/tmp 等）。 */
  DP.isAbsolutePath = function (value) {
    var text = String(value === undefined || value === null ? '' : value).trim()
    if (!text) return false
    return /^[A-Za-z]:[\\/]/.test(text) || /^\\\\/.test(text) ||
      /^\/(?:home|Users|tmp|var|mnt|opt|root|private)\//.test(text)
  }

  /**
   * 错误三段：摘要、详情、请求 id。
   * request id 从 `request_id=<id>`（也接受 `requestId: <id>`）里取出并单独展示，
   * 详情保留完整原因便于复制排障。
   * @param value - 任意错误值（Error / 字符串 / 对象）。
   * @returns {{summary: string, details: string, requestId: string}}
   */
  DP.errorParts = function (value) {
    var raw = value instanceof Error ? String(value.message || '') : (value === undefined || value === null ? '' : String(value))
    var text = raw.trim()
    var requestId = ''
    var match = /request[_\s-]?id\s*[=:]\s*([^;,\s]+)/i.exec(text)
    if (match) requestId = match[1]
    var details = text.replace(/request[_\s-]?id\s*[=:]\s*[^;,\s]+;?/gi, '').replace(/\s{2,}/g, ' ').trim()
    var firstLine = details.split(/\r?\n/)[0] || ''
    var summary = firstLine.length > 120 ? firstLine.slice(0, 117) + '…' : firstLine
    return { summary: summary, details: details, requestId: requestId }
  }

  /**
   * 错误块：摘要（红色语义）+ 详情 + requestId + 一键复制。
   * 复制按钮只带 `data-copy`，由 core 的委托监听完成，节点无需注册动作。
   * @param value - 错误值。
   * @param options - { title?: 标题文案, requestId?: 显式 request id }
   * @returns HTML 字符串；没有错误文本时为空串。
   */
  DP.errorBlockHtml = function (value, options) {
    var parts = DP.errorParts(value)
    var extra = options && options.requestId ? String(options.requestId) : ''
    if (extra && !parts.requestId) parts.requestId = extra
    if (!parts.summary && !parts.requestId) return ''
    var copyText = [parts.summary, parts.details, parts.requestId ? 'requestId: ' + parts.requestId : '']
      .filter(Boolean).join('\n')
    return '<div class="cv-error" data-error-block>' +
      (options && options.title ? '<div class="cv-error-title">' + DP.esc(options.title) + '</div>' : '') +
      '<div class="cv-error-summary">' + DP.esc(parts.summary || DP.t('node.errorUnknown')) + '</div>' +
      (parts.details && parts.details !== parts.summary
        ? '<div class="cv-error-detail" title="' + DP.esc(parts.details) + '">' + DP.esc(parts.details) + '</div>'
        : '') +
      (parts.requestId
        ? '<div class="cv-error-request"><span class="cv-error-request-label">' + DP.esc(DP.t('node.errorRequestId')) + '</span>' +
          '<code class="cv-error-request-id" data-request-id>' + DP.esc(parts.requestId) + '</code></div>'
        : '') +
      '<div class="cv-error-actions"><button type="button" class="btn small" data-copy="' +
      DP.esc(copyText) + '">' + DP.esc(DP.t('node.errorCopy')) + '</button></div></div>'
  }

  /** 任务仍在运行的提示（带可选的取消按钮）。 */
  DP.stillRunningHtml = function (options) {
    var config = options || {}
    return '<div class="cv-running" data-running><span class="cv-running-dot"></span>' +
      DP.esc(DP.t('node.stillRunning')) +
      (config.cancelAct ? '<button type="button" class="btn small" data-act="' + DP.esc(config.cancelAct) + '">' +
        DP.esc(DP.t('node.cancelRun')) + '</button>' : '') + '</div>'
  }

  /** 参考素材列表归一：字符串或 `{url,relative,name}` 都转成对象，丢掉空项。 */
  DP.referencesOf = function (fields) {
    var list = Array.isArray(fields && fields.references) ? fields.references : []
    return list.map(function (ref, index) {
      if (typeof ref === 'string') return { url: ref, relative: '', name: DP.fileNameOf(ref), index: index }
      if (!ref || typeof ref !== 'object') return null
      var url = typeof ref.url === 'string' ? ref.url : ''
      var relative = typeof ref.relative === 'string' ? ref.relative : ''
      if (!url && !relative) return null
      return {
        url: url,
        relative: relative,
        name: typeof ref.name === 'string' && ref.name ? DP.fileNameOf(ref.name) : DP.fileNameOf(relative || url),
        index: index
      }
    }).filter(Boolean)
  }

  /**
   * 已选参考素材 chip：缩略图 + 名称 + 单个移除，右上角显示 `已选/上限`。
   * 超过上限时追加红色内联提示。
   * @param fields - 节点配置（读 `references`）。
   * @param options - { limit, nodeId, action?: 移除动作名，缺省 unref, preview?: function(ref) }
   * @returns HTML 字符串；没有参考素材时为空串。
   */
  DP.referenceChipsHtml = function (fields, options) {
    var config = options || {}
    var refs = DP.referencesOf(fields)
    if (!refs.length) return ''
    var limit = Math.max(0, Number(config.limit) || refs.length)
    var nodeId = config.nodeId || ''
    var action = config.action || 'unref'
    var preview = typeof config.preview === 'function' ? config.preview : function (ref) { return ref.url || ref.relative }
    var chips = refs.map(function (ref) {
      var src = preview(ref) || ''
      var title = ref.name || DP.fileNameOf(ref.relative || ref.url)
      return '<span class="cv-ref-chip" title="' + DP.esc(title) + '">' +
        (src ? '<img class="cv-ref-thumb" src="' + DP.esc(src) + '" alt="" data-metrics />' : '<span class="cv-ref-thumb is-empty"></span>') +
        '<span class="cv-ref-name">' + DP.esc(title) + '</span>' +
        (nodeId ? '<button type="button" class="cv-ref-remove" data-act="node:' + DP.esc(nodeId) + ':' + DP.esc(action) +
          '" data-index="' + ref.index + '" title="' + DP.esc(DP.t('node.referenceRemove')) + '">×</button>' : '') +
        '</span>'
    }).join('')
    var count = DP.t('node.referenceCount', { count: refs.length, limit: limit })
    var over = limit > 0 && refs.length > limit
      ? '<div class="cv-hint cv-hint-error">' + DP.esc(DP.t('node.referenceOverLimit', { count: refs.length, limit: limit })) + '</div>'
      : ''
    return '<div class="cv-ref-chips" data-ref-chips>' + chips +
      '<span class="cv-ref-count">' + DP.esc(count) + '</span></div>' + over
  }

  /**
   * 目录声明过的选项才返回：读统一目录里的数组字段（如 imageSizeOptions）。
   * 未声明（缺字段、空数组或非数组）一律返回空数组，调用方据此不渲染控件。
   */
  DP.catalogOptions = function (key) {
    var catalog = DP.state && DP.state.mediaModels
    var rows = catalog && Array.isArray(catalog[key]) ? catalog[key] : []
    return rows.map(function (row) {
      if (typeof row === 'string') return { id: row, label: row }
      if (!row || typeof row !== 'object' || !row.id) return null
      return { id: String(row.id), label: String(row.label || row.id) }
    }).filter(Boolean)
  }

  /** 分段控件：纯 DOM 按钮组，选中项 `is-on`；选项为空时返回空串。 */
  DP.segmentedHtml = function (options) {
    var config = options || {}
    var rows = Array.isArray(config.options) ? config.options : []
    if (!rows.length) return ''
    var current = String(config.value === undefined || config.value === null ? '' : config.value)
    var attr = config.attr || 'data-value'
    var act = config.act || ''
    var items = rows.map(function (row) {
      var value = String(row.value !== undefined ? row.value : row.id)
      var label = String(row.label !== undefined ? row.label : value)
      var title = row.title ? ' title="' + DP.esc(DP.t(row.title)) + '"' : ''
      return '<button type="button" class="cv-seg-item' + (value === current ? ' is-on' : '') + '"' +
        (act ? ' data-act="' + DP.esc(act) + '"' : '') + ' ' + attr + '="' + DP.esc(value) + '"' +
        (row.disabled ? ' disabled' : '') + title + '>' + DP.esc(label) + '</button>'
    }).join('')
    return '<div class="cv-seg' + (config.grid ? ' cv-seg-grid' : '') + '" role="group"' +
      (config.label ? ' aria-label="' + DP.esc(DP.t(config.label)) + '"' : '') + '>' + items + '</div>'
  }

  /* ── 共享交互：复制按钮与图片真实尺寸 ───────────────────── */

  /**
   * 复制文本：优先 Clipboard API，旧浏览器退回隐藏 textarea + execCommand。
   * @param text - 要复制的文本。
   * @returns Promise，失败时 reject。
   */
  DP.copyText = function (text) {
    var value = String(text === undefined || text === null ? '' : text)
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value)
    }
    return new Promise(function (resolve, reject) {
      if (typeof document === 'undefined') { reject(new Error('clipboard unavailable')); return }
      var area = document.createElement('textarea')
      area.value = value
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (error) { ok = false }
      document.body.removeChild(area)
      if (ok) resolve()
      else reject(new Error('clipboard unavailable'))
    })
  }

  // 一键复制按钮（错误块等）走委托：节点只写 data-copy，不各自绑事件。
  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('[data-copy]') : null
    if (!button) return
    DP.copyText(button.getAttribute('data-copy') || '').then(function () {
      DP.notify('ok', 'node.errorCopied')
    }, function () {
      DP.notify('error', 'node.errorCopyFailed')
    })
  })

  // 图片加载后把真实像素与画幅写进同容器内的 `[data-metrics-text]`：
  // 关闭图片只发宽松的 load 事件，必须用捕获阶段监听。
  document.addEventListener('load', function (event) {
    var img = event.target
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-metrics')) return
    var width = img.naturalWidth
    var height = img.naturalHeight
    if (!width || !height) return
    var scope = img.closest('[data-metrics-scope]') || img.parentNode
    var text = scope ? scope.querySelector('[data-metrics-text]') : null
    if (!text) return
    var meta = DP.mediaMetaText(width, height, 0)
    text.textContent = meta
    text.setAttribute('data-width', String(width))
    text.setAttribute('data-height', String(height))
    text.setAttribute('data-aspect', DP.aspectOf(width, height))
  }, true)

  /**
   * 打开设置页并切到指定分区（节点「打开设置」按钮与剪映界面设置入口共用）。
   * 记住来源视图：设置页点「返回首页」时回到原视图（如 AI 剪映自动化）。
   */
  DP.openSettings = function (section) {
    if (DP.state.view !== 'settings') DP.state.settingsReturnView = DP.state.view
    DP.state.view = 'settings'
    DP.state.settingsSection = section || 'directory'
    DP.state.currentId = ''
    DP.state.detail = null
    DP.state.selectedNode = ''
    DP.state.addPanel = false
    DP.state.message = null
    if (typeof DP.render === 'function') DP.render()
  }

  mergeNodeLocales({
    zh: {
      'node.errorUnknown': '未知错误',
      'node.errorSummary': '错误',
      'node.errorRequestId': '请求 ID',
      'node.errorCopy': '复制错误信息',
      'node.errorCopied': '已复制错误信息',
      'node.errorCopyFailed': '复制失败，请手动选择文本',
      'node.stillRunning': '任务仍在运行…',
      'node.cancelRun': '取消任务',
      'node.referenceCount': '{count}/{limit}',
      'node.referenceRemove': '移除',
      'node.referenceOverLimit': '已选 {count} 个，超过上限 {limit}：请先移除多余素材'
    },
    en: {
      'node.errorUnknown': 'Unknown error',
      'node.errorSummary': 'Error',
      'node.errorRequestId': 'Request ID',
      'node.errorCopy': 'Copy error report',
      'node.errorCopied': 'Error report copied',
      'node.errorCopyFailed': 'Copy failed; select the text manually',
      'node.stillRunning': 'Still running…',
      'node.cancelRun': 'Cancel task',
      'node.referenceCount': '{count}/{limit}',
      'node.referenceRemove': 'Remove',
      'node.referenceOverLimit': '{count} selected, over the limit of {limit}: remove some first'
    }
  })

  /* ── 网络出口 ───────────────────────────────────────────────
   * panel 里只有这里出现 fetch：JSON 命令、原始字节上传、节点清单都走同一套
   * 响应读取与错误形状，节点和配置层不再各写一份解析。
   */

  function dramaUrl(path) {
    return '/api/drama' + path
  }

  /** 统一响应：非 2xx 或带 error 一律抛错，错误上带 status 供调用方分类。 */
  function readJson(response) {
    return response.text().then(function (text) {
      var data = {}
      if (text) {
        try {
          data = JSON.parse(text)
        } catch (error) {
          data = { error: DP.t('runtime.error.invalidJsonResponse', { status: response.status }) }
        }
      }
      if (!response.ok || (data && data.error)) {
        var failure = new Error((data && data.error) || ('HTTP ' + response.status))
        failure.status = response.status
        throw failure
      }
      return data
    })
  }

  DP.requestJson = function (url, options) {
    return fetch(url, options).then(readJson)
  }

  DP.api = function (path, body) {
    var options = { credentials: 'same-origin', headers: { accept: 'application/json' } }
    if (body !== undefined) {
      options.method = 'POST'
      options.headers['content-type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
    return DP.requestJson(dramaUrl(path), options)
  }

  /**
   * 规范前缀 `/api/creation/v1` 的只读 GET：解包 `{ data }`，失败时把契约错误
   * `{ error: { code, message, requestId, retryable } }` 映射到 Error 的 status/code/retryable，
   * 节点据此区分「接口未就绪」「无权限」「参数错误」并给出可操作提示。
   */
  DP.creationApi = function (path, query) {
    var url = '/api/creation/v1' + path + (query ? '?' + query : '')
    return fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } }).then(function (response) {
      return response.text().then(function (text) {
        var payload = null
        if (text) {
          try { payload = JSON.parse(text) } catch (error) { payload = null }
        }
        if (!response.ok) {
          var detail = payload && payload.error
          var message = detail && typeof detail === 'object'
            ? String(detail.message || detail.code || '')
            : String(detail || '')
          var failure = new Error(message || ('HTTP ' + response.status))
          failure.status = response.status
          failure.code = detail && typeof detail === 'object' ? String(detail.code || '') : ''
          failure.retryable = Boolean(detail && typeof detail === 'object' && detail.retryable)
          throw failure
        }
        return payload && payload.data !== undefined ? payload.data : payload
      })
    })
  }

  /** 原始字节上传：文件名走 x-file-name，其余参数进 query。 */
  DP.upload = function (path, file, options) {
    var settings = options || {}
    var headers = { accept: 'application/json' }
    var name = settings.name || (file && file.name) || ''
    if (name) headers['x-file-name'] = encodeURIComponent(name)
    if (settings.contentType) headers['content-type'] = settings.contentType
    var request = { method: 'POST', credentials: 'same-origin', headers: headers, body: file }
    if (settings.signal) request.signal = settings.signal
    return DP.requestJson(dramaUrl(path) + (settings.query ? '?' + settings.query : ''), request)
  }

  /** JSON 命令：需要 AbortSignal 的调用方走这里，语义与 DP.api 相同。 */
  DP.postJson = function (path, body, options) {
    var settings = options || {}
    var request = {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }
    if (settings.signal) request.signal = settings.signal
    return DP.requestJson(dramaUrl(path), request)
  }

  /* ── 任务状态机 ─────────────────────────────────────────────
   * 工具任务与生成作业共用一套轮询：一个任务一个定时器，终态即停。
   * 节点只声明“怎么取、怎么记”，不再自己 setTimeout 与复制终态判断。
   */
  var TASK_ACTIVE = { queued: 1, running: 1 }
  var TASK_TERMINAL = { done: 1, failed: 1, cancelled: 1 }
  var JOB_ACTIVE = { queued: 1, running: 1, stopping: 1 }
  DP.POLL_MS = 1500
  DP.POLL_SLOW_MS = 3000

  DP.toolTaskActive = function (task) { return Boolean(task && TASK_ACTIVE[task.status]) }
  DP.toolTaskTerminal = function (task) { return Boolean(task && TASK_TERMINAL[task.status]) }
  DP.jobActive = function (job) { return Boolean(job && JOB_ACTIVE[job.status]) }

  /**
   * 统一轮询状态机。
   * @param {object} options - {
   *   request(): Promise<payload>，一次查询；
   *   pick(payload): object，从响应里取任务，缺省取 payload.task；
   *   active(task): boolean，还在跑？缺省按工具任务状态；
   *   shouldStop(): boolean，外部已失效（换任务 / 切项目）时静默停止；
   *   onTask / onDone / onMissing / onTimeout / onError，各自的界面状态；
   *   interval / slowInterval / delay / maxAttempts / retryOnError
   * }
   * @returns {{ stop(): void }} 调用方换任务时主动停掉旧循环。
   */
  DP.pollTask = function (options) {
    var config = options || {}
    var stopped = false
    var attempts = 0
    var timer = null
    var interval = config.interval || DP.POLL_MS
    var slowInterval = config.slowInterval || DP.POLL_SLOW_MS
    var pick = config.pick || function (payload) { return payload && payload.task }
    var active = config.active || DP.toolTaskActive

    function clear() {
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
    function stop() {
      stopped = true
      clear()
    }
    function stale() {
      return stopped || Boolean(config.shouldStop && config.shouldStop())
    }
    function schedule(ms) {
      if (stopped) return
      clear()
      timer = setTimeout(tick, ms)
    }
    function giveUp() {
      stop()
      if (config.onTimeout) config.onTimeout()
    }
    function tick() {
      timer = null
      if (stale()) { stop(); return }
      attempts += 1
      if (config.maxAttempts && attempts > config.maxAttempts) { giveUp(); return }
      config.request().then(function (payload) {
        if (stale()) { stop(); return }
        var task = pick(payload)
        if (!task) {
          stop()
          if (config.onMissing) config.onMissing()
          return
        }
        if (config.onTask) config.onTask(task)
        if (active(task)) {
          schedule(interval)
          return
        }
        stop()
        if (config.onDone) config.onDone(task)
      }).catch(function (error) {
        if (stale()) { stop(); return }
        attempts += 1
        // 网络抖动不算终态：慢一点重试，任务本身仍在跑。
        if (config.maxAttempts && attempts > config.maxAttempts) { giveUp(); return }
        if (config.retryOnError === false) {
          stop()
          if (config.onError) config.onError(error)
          return
        }
        if (config.onError) config.onError(error)
        schedule(slowInterval)
      })
    }
    schedule(config.delay === undefined ? interval : config.delay)
    return { stop: stop }
  }

  /** 提交 / 取消工具任务：kind + input 的写入口只有这一个。 */
  DP.submitTool = function (kind, input, projectId) {
    return DP.api('/tools/submit', { projectId: projectId, kind: kind, input: input || {} })
  }

  DP.cancelTool = function (taskId) {
    return DP.api('/tools/cancel', { id: taskId })
  }

  /** 工具任务轮询：GET /tools/task?id=，终态交给 onDone。 */
  DP.pollToolTask = function (taskId, handlers) {
    var config = handlers || {}
    return DP.pollTask({
      request: function () { return DP.api('/tools/task?id=' + encodeURIComponent(taskId)) },
      pick: function (payload) { return payload && payload.task },
      active: DP.toolTaskActive,
      interval: config.interval,
      slowInterval: config.slowInterval,
      delay: config.delay === undefined ? 0 : config.delay,
      maxAttempts: config.maxAttempts,
      retryOnError: config.retryOnError,
      shouldStop: config.shouldStop,
      onTask: config.onTask,
      onDone: config.onDone,
      onMissing: config.onMissing,
      onTimeout: config.onTimeout,
      onError: config.onError
    })
  }

  /* ── 作业事件流 ─────────────────────────────────────────────
   * 生成作业优先订阅 `/api/creation/v1/jobs/{id}/events`（SSE），浏览器不支持、
   * 打开前被拒（404）或连接彻底断开时降级到原有 `GET /status?jobId=` 轮询。
   * 两条通道共用同一个终态闸门：终态只回调一次；事件流自身的错误不额外弹错，
   * 交给降级轮询按既有策略处理（见 docs/ARCHITECTURE.md §4.4、§5.1）。
   */
  var JOB_EVENT_STATUS = { queued: 1, running: 1, succeeded: 1, failed: 1, cancelled: 1 }
  var JOB_EVENT_TERMINAL = { succeeded: 1, failed: 1, cancelled: 1 }
  var JOB_EVENT_NAMES = [
    'job.queued',
    'job.started',
    'job.progressed',
    'job.succeeded',
    'job.failed',
    'job.cancelled'
  ]

  DP.jobTerminal = function (job) { return Boolean(job && JOB_EVENT_TERMINAL[job.status]) }

  DP.jobEventsUrl = function (jobId) {
    return '/api/creation/v1/jobs/' + encodeURIComponent(jobId) + '/events'
  }

  /**
   * 事件载荷 → 与 `/status` 任务视图一致的字段。
   * 节点只读 status / progress / detail，这里按同一形状补齐，避免两套展示。
   */
  DP.jobFromEvent = function (jobId, frame) {
    if (!frame || typeof frame !== 'object' || !JOB_EVENT_STATUS[frame.status]) return null
    var error = frame.error && typeof frame.error.message === 'string' ? frame.error.message : ''
    return {
      id: jobId,
      status: frame.status,
      progress: typeof frame.progress === 'string' ? frame.progress : '',
      detail: error
    }
  }

  /**
   * 订阅作业事件流；只在流不可用时回调一次 onFallback，让调用方启动降级轮询。
   * `onUpdate` 会收到含终态在内的每一帧，终态去重由调用方统一负责。
   * @param {string} jobId - 作业 id。
   * @param {object} handlers - { onUpdate(job), onFallback(reason), shouldStop() }
   * @returns {{ stop(): void }} 关闭连接；重复调用无副作用。
   */
  DP.subscribeJobEvents = function (jobId, handlers) {
    var config = handlers || {}
    var stopped = false
    var fellBack = false
    var opened = false
    var source = null
    var guard = null

    function closeSource() {
      var stream = source
      source = null
      if (stream) {
        try { stream.close() } catch (error) { /* 连接已在断开路径上，关闭失败无需恢复 */ }
      }
    }
    function stop() {
      if (stopped) return
      stopped = true
      closeSource()
      if (guard !== null && typeof clearInterval === 'function') clearInterval(guard)
      guard = null
    }
    function fallback(reason) {
      if (stopped || fellBack) return
      fellBack = true
      stop()
      if (config.onFallback) config.onFallback(reason)
    }
    function consume(event) {
      if (stopped) return
      if (config.shouldStop && config.shouldStop()) { stop(); return }
      var frame
      try {
        frame = JSON.parse(event && typeof event.data === 'string' ? event.data : '')
      } catch (error) {
        // 坏帧只丢弃，不影响后续事件与降级判断。
        return
      }
      var job = DP.jobFromEvent(jobId, frame)
      if (job === null) return
      opened = true
      if (config.onUpdate) config.onUpdate(job)
    }

    if (config.shouldStop && config.shouldStop()) { stop(); return { stop: stop } }
    if (config.shouldStop && typeof setInterval === 'function') {
      // 事件流没有轮询节拍：切项目 / 换任务时靠这个本地检查收掉旧连接（不发请求）。
      guard = setInterval(function () {
        if (stopped) return
        if (config.shouldStop()) stop()
      }, DP.POLL_MS)
    }
    var Stream = window.EventSource
    if (typeof Stream !== 'function') { fallback(); return { stop: stop } }
    try {
      source = new Stream(DP.jobEventsUrl(jobId))
    } catch (error) {
      fallback(error)
      return { stop: stop }
    }
    JOB_EVENT_NAMES.forEach(function (name) { source.addEventListener(name, consume) })
    source.addEventListener('error', function () {
      if (stopped || fellBack) return
      // 打开前失败（404 / 被拒）或已彻底关闭才降级；其余交给 EventSource 自己重连。
      if (!opened || source.readyState === 2) fallback()
    })
    return { stop: stop }
  }

  /** 生成作业：优先 SSE，终态/断连/不支持/404 降级原有 `/status` 轮询，终态只处理一次。 */
  DP.pollJob = function (jobId, handlers) {
    var config = handlers || {}
    var stopped = false
    var settled = false
    var stream = null
    var poller = null

    function stop() {
      if (stopped) return
      stopped = true
      if (stream) stream.stop()
      if (poller) poller.stop()
    }
    function settle(job) {
      if (settled || stopped) return
      settled = true
      stop()
      if (config.onDone) config.onDone(job)
    }
    function update(job) {
      if (stopped || settled) return
      if (config.shouldStop && config.shouldStop()) { stop(); return }
      if (config.onTask) config.onTask(job)
      if (DP.jobTerminal(job)) settle(job)
    }
    function startFallback() {
      if (stopped || settled) return
      poller = DP.pollTask({
        request: function () { return DP.api('/status?jobId=' + encodeURIComponent(jobId)) },
        pick: function (payload) { return payload && payload.job },
        active: DP.jobActive,
        interval: config.interval,
        slowInterval: config.slowInterval,
        delay: config.delay === undefined ? 0 : config.delay,
        maxAttempts: config.maxAttempts,
        retryOnError: config.retryOnError,
        shouldStop: config.shouldStop,
        onTask: update,
        onDone: settle,
        onMissing: config.onMissing,
        onTimeout: config.onTimeout,
        onError: config.onError
      })
    }

    stream = DP.subscribeJobEvents(jobId, {
      shouldStop: config.shouldStop,
      onUpdate: update,
      onFallback: startFallback
    })
    return { stop: stop }
  }

  DP.render = function () {}
  /** 配置层默认实现：config.js 会覆盖 renderConfig；缺它时画布照常工作。 */
  DP.renderConfig = function () {}

  DP.notify = function (kind, key, params) {
    DP.state.message = { kind: kind, key: key, params: params || {} }
    DP.render()
  }

  DP.setMessage = function (kind, text, status) {
    var message = { kind: kind, text: text }
    if (typeof status === 'number') message.status = status
    DP.state.message = text ? message : null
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
    return DP.mediaModelOptions(kind).map(function (model) { return model.id })
  }

  /**
   * 模型下拉选项：id 用于提交，label 带渠道名（宿主目录的 name 已含「渠道 / 模型」）。
   * 同一模型多渠道时仍按 id 去重，保留目录顺序。
   */
  DP.mediaModelOptions = function (kind) {
    var catalog = DP.state.mediaModels || {}
    var groups = (catalog.media && catalog.media.groups) || {}
    var seen = {}
    return (groups[kind] || []).map(function (model) {
      if (!model || !model.id) return null
      var id = String(model.id)
      if (seen[id]) return null
      seen[id] = true
      var name = model.name ? String(model.name) : ''
      var channel = model.channel ? String(model.channel) : ''
      var label = name || (channel ? channel + ' / ' + id : id)
      return { id: id, label: label, channel: channel }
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
      // 深链 `?view=garment` 或刷新后：补齐默认项目，并按需拉取运行环境与款式列表。
      if (DP.state.view === 'garment' && typeof DP.ensureGarmentProject === 'function') DP.ensureGarmentProject()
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
          // 连线：服务端返回 null（旧项目/从未编辑）时沿用内置主链默认边；数组即用户边表。
          DP.state.edges = Array.isArray(detail.canvasEdges) ? detail.canvasEdges.map(function (edge) {
            return [String(edge[0]), String(edge[1])]
          }) : null
          DP.state.edgesDirty = false
          DP.state.selectedEdge = null
          DP.state.edgeDraft = null
          DP.state.loadedFor = DP.state.currentId
          DP.state.fittedFor = ''
          DP.state.selectedNode = ''
          // 切换项目：撤销历史与多选都属于上一个项目的布局，必须清空。
          if (DP.clearCanvasHistory) DP.clearCanvasHistory()
          if (DP.clearCanvasSelection) DP.clearCanvasSelection()
          DP.state.boxSelect = false
          DP.state.shortcutHelp = false
          DP.state.marquee = null
          DP.state.styleEdit = false
          DP.state.styleDraft = null
          DP.state.styleStatus = ''
          DP.state.styleError = ''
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
    DP.pollJob(jobId, {
      delay: 1000,
      interval: 1200,
      maxAttempts: 900,
      shouldStop: function () { return DP.state.currentId !== projectId },
      onDone: function (job) {
        if (job.status === 'failed') {
          DP.state.message = {
            kind: 'error',
            key: 'message.jobFailed',
            params: { type: DP.runtimeText(type || jobTypeText(job)), error: DP.runtimeText(job.detail || '') }
          }
        }
        DP.refresh()
      }
    })
  }

  /** 盯住 AI 剪映自动化任务：记录有变化时重绘，运行中继续轮询。 */
  DP.watchAutomation = function (id) {
    if (!id) return
    var seen = ''
    DP.pollTask({
      delay: 600,
      interval: 1500,
      slowInterval: 3000,
      request: function () { return DP.api('/aipddcut/automation?id=' + encodeURIComponent(id)) },
      pick: function (payload) { return payload && payload.automation },
      active: function (record) { return record.status === 'running' },
      shouldStop: function () { return DP.state.automation.automationId !== id },
      onTask: function (record) {
        if (DP.state.automation.automationId !== id) return
        DP.state.automation.record = record
        if (record.plan) DP.state.automation.plan = record.plan
        DP.state.automation.error = record.error || ''
        var key = (record.status || '') + '|' + (record.phase || '') + '|' + ((record.progress && record.progress.label) || '') + '|' + (record.previewPath || '')
        if (key !== seen) {
          seen = key
          DP.render()
        }
      }
    })
  }

  /** 创作 → AI 剪映自动化：一次拉齐精选模板、草稿库和预设库。 */
  DP.loadAipddCutLibrary = function () {
    var auto = DP.state.automation
    if (!auto || auto.libraryLoading) return Promise.resolve()
    auto.libraryLoading = true
    auto.libraryError = ''
    DP.api('/aipddcut/library').then(function (data) {
      auto.library = {
        drafts: (data && Array.isArray(data.drafts)) ? data.drafts : [],
        trashed: (data && Array.isArray(data.trashed)) ? data.trashed : [],
        presets: (data && Array.isArray(data.presets)) ? data.presets : [],
        templates: (data && Array.isArray(data.templates)) ? data.templates : [],
        customTemplates: (data && Array.isArray(data.customTemplates)) ? data.customTemplates : []
      }
      // 分项失败单独保留原因：一部分库坏掉时不至于整页空掉。
      auto.libraryErrors = (data && data.errors && typeof data.errors === 'object') ? data.errors : {}
      auto.libraryLoading = false
      DP.render()
    }).catch(function (error) {
      auto.libraryLoading = false
      auto.libraryError = error.message || String(error)
      DP.render()
    })
    return Promise.resolve()
  }

  /** 预设库「从最近生成创建」的来源：只读记录列表，没有 id 时不轮询。 */
  DP.loadAipddCutAutomations = function () {
    var auto = DP.state.automation
    if (!auto || auto.automationsLoading) return Promise.resolve()
    auto.automationsLoading = true
    DP.api('/aipddcut/automation').then(function (data) {
      auto.automations = (data && Array.isArray(data.automations)) ? data.automations : []
      auto.automationsLoading = false
      DP.render()
    }).catch(function (error) {
      auto.automations = []
      auto.automationsLoading = false
      auto.libraryError = error.message || String(error)
      DP.render()
    })
    return Promise.resolve()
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
      DP.state.message = { kind: 'error', text: error.message, status: error.status }
      DP.render()
      return null
    })
  }

  DP.messageText = function (message) {
    if (!message.key) return DP.runtimeText(message.text, message.status)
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

  /** 规范前缀的产物/分组只读地址；与 src/client/api/paths.ts#API_PATHS.artifacts 一致。 */
  DP.artifactsPath = function (projectId) {
    return '/projects/' + encodeURIComponent(projectId) + '/artifacts'
  }

  DP.savePositions = function (layoutVersion) {
    if (!DP.state.currentId) return
    if (DP.state.saveTimer) clearTimeout(DP.state.saveTimer)
    var version = Number(layoutVersion)
    DP.state.saveTimer = setTimeout(function () {
      DP.state.saveTimer = null
      var body = {
        projectId: DP.state.currentId,
        positions: DP.state.positions
      }
      // 未编辑过连线时不带 edges：服务端保留磁盘上的显式边（或旧项目的默认态）。
      if (DP.state.edgesDirty) body.edges = Array.isArray(DP.state.edges) ? DP.state.edges : null
      if (Number.isFinite(version) && version >= 2) body.layoutVersion = version
      DP.api('/canvas', body).catch(function () {})
    }, 450)
  }

  /** 宿主回传 ComfyUI 打开阶段：更新首页卡片按钮状态，失败时在页面顶部给出提示。 */
  DP.handleComfyOpenStatus = function (message) {
    var status = message && message.status
    if (status === 'opening' || status === 'starting') {
      DP.state.comfyOpening = true
      DP.state.comfyOpeningPhase = status
      DP.state.message = null
      DP.render()
      return
    }
    if (status !== 'done' && status !== 'error') return
    DP.state.comfyOpening = false
    DP.state.comfyOpeningPhase = ''
    if (status === 'error') {
      var code = message.code || 'failed'
      var key = 'home.comfyOpenError.' + code
      var text = DP.t(key)
      if (text === key) text = code === 'failed' && message.message ? message.message : DP.t('home.comfyOpenError.failed')
      DP.setMessage('error', text)
      return
    }
    DP.render()
  }

  /** 宿主回传 ComfyUI 就绪状态：决定首页「启动」按钮是否可用。 */
  DP.handleComfyReadiness = function (ready) {
    var next = ready === true
    if (DP.state.comfyReady === next) return
    DP.state.comfyReady = next
    DP.render()
  }

  /**
   * 3D 服装设计：向宿主查询内置引擎（版型引擎 / 3D 试衣视口 / 布料模拟）状态。
   * 只在进入该视图或切换项目时调用，不在 render 里调用，避免反复请求。
   * 失败时保留可操作错误文本（error.message），不吞掉。
   */
  DP.requestGarmentEnv = function () {
    var garment = DP.state.garment
    var projectId = garment.projectId || ''
    garment.envFor = projectId
    garment.envLoading = true
    garment.envError = ''
    if (DP.state.view === 'garment') DP.render()
    return DP.api('/garment-env?id=' + encodeURIComponent(projectId)).then(function (data) {
      if (garment.projectId !== projectId) return data
      garment.env = data && typeof data === 'object' ? data : null
      garment.envError = ''
      garment.envLoading = false
      if (DP.state.view === 'garment') DP.render()
      return data
    }).catch(function (error) {
      if (garment.projectId !== projectId) return null
      garment.env = null
      garment.envError = (error && error.message) || DP.t('node.errorUnknown')
      garment.envLoading = false
      if (DP.state.view === 'garment') DP.render()
      return null
    })
  }

  /**
   * 3D 服装设计：读取当前项目已有的款式列表。
   * 没有选中项目时清空列表，不发请求。
   */
  DP.requestGarmentList = function () {
    var garment = DP.state.garment
    var projectId = garment.projectId || ''
    garment.stylesFor = projectId
    if (!projectId) {
      garment.styles = []
      garment.stylesError = ''
      garment.stylesLoading = false
      if (DP.state.view === 'garment') DP.render()
      return Promise.resolve([])
    }
    garment.stylesLoading = true
    garment.stylesError = ''
    if (DP.state.view === 'garment') DP.render()
    return DP.api('/garment-list?id=' + encodeURIComponent(projectId)).then(function (data) {
      if (garment.projectId !== projectId) return data
      garment.styles = data && Array.isArray(data.garments) ? data.garments : []
      garment.stylesError = ''
      garment.stylesLoading = false
      if (DP.state.view === 'garment') DP.render()
      return garment.styles
    }).catch(function (error) {
      if (garment.projectId !== projectId) return null
      garment.styles = []
      garment.stylesError = (error && error.message) || DP.t('node.errorUnknown')
      garment.stylesLoading = false
      if (DP.state.view === 'garment') DP.render()
      return null
    })
  }

  /**
   * 3D 服装设计：深链 `?view=garment` 或刷新后补齐默认项目，并只在项目变化时请求一次
   * 运行环境与款式列表（envFor / stylesFor 记住已请求的项目，避免每次刷新都发请求）。
   */
  DP.ensureGarmentProject = function () {
    var garment = DP.state.garment
    var projects = (DP.state.data && DP.state.data.projects) || []
    var alive = projects.some(function (project) { return project.id === garment.projectId })
    if (!alive) garment.projectId = projects.length > 0 ? projects[0].id : ''
    if (garment.envFor !== garment.projectId && typeof DP.requestGarmentEnv === 'function') DP.requestGarmentEnv()
    if (garment.stylesFor !== garment.projectId && typeof DP.requestGarmentList === 'function') DP.requestGarmentList()
  }

  DP.requestComfyProbe = function () {
    try {
      window.parent.postMessage({ type: DP.PROTOCOL.comfyProbe }, location.origin)
    } catch (error) { /* 独立打开面板时没有宿主 */ }
  }

  /* ── 本机文件夹选择：面板 → 宿主原生目录选择器 ──────────────────
   * 面板发 `DP.PROTOCOL.pickDirectory`，宿主（src/client/index.ts 的 connectFrame）调用
   * `ctx.uiWorkspace.pickDirectory()` 后用 `DP.PROTOCOL.pickDirectoryResult` 回传路径。
   * 独立用浏览器打开面板时没有宿主，返回 null，调用方仍可手动输入路径。
   */
  var pendingPickDirectory = null

  DP.pickDirectory = function () {
    return new Promise(function (resolve) {
      try {
        if (!window.parent || window.parent === window) { resolve(null); return }
        if (pendingPickDirectory) { pendingPickDirectory(null) }
        var timer = setTimeout(function () {
          if (pendingPickDirectory === settle) pendingPickDirectory = null
          resolve(null)
        }, 120000)
        var done = false
        function settle(path) {
          if (done) return
          done = true
          clearTimeout(timer)
          if (pendingPickDirectory === settle) pendingPickDirectory = null
          resolve(typeof path === 'string' && path !== '' ? path : null)
        }
        pendingPickDirectory = settle
        window.parent.postMessage({ type: DP.PROTOCOL.pickDirectory }, location.origin)
      } catch (error) {
        pendingPickDirectory = null
        resolve(null)
      }
    })
  }

  DP.setLocale('zh')
  window.addEventListener('message', function (event) {
    if (event.origin !== location.origin || event.source !== window.parent) return
    if (!event.data) return
    if (event.data.type === DP.PROTOCOL.locale && typeof event.data.locale === 'string') {
      DP.setLocale(event.data.locale)
      return
    }
    if (event.data.type === DP.PROTOCOL.theme && (event.data.appearance === 'light' || event.data.appearance === 'dark')) {
      DP.state.hostTheme = event.data.appearance
      DP.applyTheme()
      return
    }
    if (event.data.type === DP.PROTOCOL.comfyOpenStatus) {
      DP.handleComfyOpenStatus(event.data)
      return
    }
    if (event.data.type === DP.PROTOCOL.comfyReadiness) {
      DP.handleComfyReadiness(event.data.ready)
      return
    }
    if (event.data.type === DP.PROTOCOL.pickDirectoryResult) {
      var pending = pendingPickDirectory
      if (pending) pending(typeof event.data.path === 'string' ? event.data.path : '')
      return
    }
  })
  /* ── 面板 → 宿主 AI Agent 的提示词桥 ──────────────────────────
   * 宿主（src/client/index.ts 的 connectFrame）监听 `awbotdsh-media:ai-prompt` 消息，
   * 收到后调用 `ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })`，
   * 把提示词交给左侧对话里的 AI Agent（由模型调用 aipddcut / drama_* 等 MCP 工具）。
   * 独立用浏览器打开面板时 window.parent === window，调用返回 false。
   */
  DP.AI_PROMPT_MESSAGE = 'awbotdsh-media:ai-prompt'

  /** 把一段提示词交给 AI Agent；成功投递返回 true。 */
  DP.askAi = function (prompt, title) {
    var text = String(prompt == null ? '' : prompt).trim()
    if (text === '') return false
    try {
      if (!window.parent || window.parent === window) return false
      window.parent.postMessage({
        type: DP.AI_PROMPT_MESSAGE,
        prompt: text,
        title: String(title || '')
      }, window.location.origin)
      return true
    } catch (error) {
      return false
    }
  }

  /** 把提示词交给 AI Agent，并请求宿主先打开右侧 AI Agent 三栏（kind 见 src/client/index.ts 的 pageList）。 */
  DP.askAiWithPage = function (prompt, kind, title) {
    var text = String(prompt == null ? '' : prompt).trim()
    if (text === '') return false
    try {
      if (!window.parent || window.parent === window) return false
      if (kind) {
        window.parent.postMessage({
          type: 'awbotdsh-ai-surface:open',
          kind: String(kind),
          title: String(title || '')
        }, window.location.origin)
      }
      window.parent.postMessage({
        type: DP.AI_PROMPT_MESSAGE,
        prompt: text,
        title: String(title || '')
      }, window.location.origin)
      return true
    } catch (error) {
      return false
    }
  }

  /** 只请求宿主打开右侧 AI Agent 三栏，不发送提示词。 */
  DP.openAiSide = function (kind, title) {
    try {
      if (!window.parent || window.parent === window) return false
      window.parent.postMessage({
        type: 'awbotdsh-ai-surface:open',
        kind: String(kind || 'media-aipddcut'),
        title: String(title || '')
      }, window.location.origin)
      return true
    } catch (error) {
      return false
    }
  }

  window.addEventListener('focus', function () {
    if (DP.state.view === 'home') DP.requestComfyProbe()
  })
  window.parent.postMessage({ type: DP.PROTOCOL.ready }, location.origin)
  DP.requestComfyProbe()
})()
