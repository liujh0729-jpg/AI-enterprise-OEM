/**
 * 「镜头上下文」节点——插件化注册契约的活样例。
 *
 * 只依赖 `DP.registerNode` 与通用接口 `/api/drama/beat-context`：
 * 读取当前项目某集 / 某 Beat 的文案、场景、时间与身份提示，编辑后写回该 beat。
 * 其它节点文件可以照此结构新增，不需要改 core/canvas/config/events。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'beat-context'
  var LIST_SEPARATOR = '、'

  var SAVE_FIELDS = ['title', 'scene', 'timeOfDay', 'narration', 'imagePrompt', 'videoPrompt', 'dialogue', 'characters', 'props']

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.beatContext
    if (!current || typeof current !== 'object') {
      current = state.beatContext = { projectId: '', loadedFor: '', data: null, loading: false, saving: false, error: '', status: '' }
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

  /** 统一走 DP.storeNodeConfig，和画布其它节点共用同一份 configs 与去抖保存。 */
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

  function firstEpisodeIndex(project) {
    var episodes = project.episodes || []
    return episodes.length > 0 ? episodes[0].index : 1
  }

  function dialogueText(lines) {
    return (lines || []).map(function (line) {
      var speaker = line && line.speaker ? line.speaker : ''
      var text = line && line.text ? line.text : ''
      return speaker ? speaker + '：' + text : text
    }).filter(Boolean).join('\n')
  }

  /** 服务端读模型 → 配置层字段；用户改完再走保存接口回到 beat。 */
  function apply(context) {
    store('episode', context.episode)
    store('beat', context.beat)
    store('title', context.title || '')
    store('scene', context.scene || '')
    store('timeOfDay', context.timeOfDay || '')
    store('durationSec', context.durationSec)
    store('characters', (context.characters || []).join(LIST_SEPARATOR))
    store('props', (context.props || []).join(LIST_SEPARATOR))
    store('narration', context.narration || '')
    store('imagePrompt', context.imagePrompt || '')
    store('videoPrompt', context.videoPrompt || '')
    store('dialogue', dialogueText(context.dialogue))
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  /** 读取当前项目某集 / 某 Beat；force 用于「读取」按钮与保存后的刷新。 */
  function load(force) {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project || current.loading) return Promise.resolve()
    if (current.projectId !== project.id) {
      current.projectId = project.id
      current.data = null
      current.loadedFor = ''
      current.error = ''
      current.status = ''
      store('episode', firstEpisodeIndex(project))
      store('beat', 1)
    }
    var episode = configNumber('episode', 1)
    var beat = configNumber('beat', 1)
    var key = project.id + ':' + episode + ':' + beat
    if (!force && current.loadedFor === key) return Promise.resolve()
    // 先占位：body 在渲染期调用本函数，占位可挡住重入。
    current.loadedFor = key
    current.loading = true
    current.error = ''
    current.status = ''
    return DP.api('/beat-context?id=' + encodeURIComponent(project.id) + '&episode=' + episode + '&beat=' + beat)
      .then(function (payload) {
        current.loading = false
        if (payload && payload.beatContext) {
          current.data = payload.beatContext
          apply(payload.beatContext)
        } else {
          current.error = DP.t('node.beatEmpty')
        }
        render()
      })
      .catch(function (error) {
        current.loading = false
        current.error = error && error.message ? error.message : String(error)
        render()
      })
  }

  function selector() {
    var episode = Number(configValue('episode'))
    var beat = Number(configValue('beat'))
    if (!isFinite(episode) || episode < 1 || episode % 1 !== 0 || !isFinite(beat) || beat < 1 || beat % 1 !== 0) {
      throw new Error(DP.t('node.beatSelectorInvalid'))
    }
    return { episode: Math.round(episode), beat: Math.round(beat) }
  }

  function save() {
    var project = DP.projectOf ? DP.projectOf() : null
    var current = nodeState()
    if (!project) {
      current.error = DP.t('node.beatNeedProject')
      render()
      return
    }
    if (current.saving) return
    var target
    try {
      target = selector()
    } catch (error) {
      current.error = error && error.message ? error.message : String(error)
      render()
      return
    }
    var payload = { projectId: project.id, episode: target.episode, beat: target.beat }
    SAVE_FIELDS.forEach(function (key) { payload[key] = configValue(key) })
    var duration = configValue('durationSec').trim()
    if (duration) payload.durationSec = Number(duration)
    current.saving = true
    current.error = ''
    current.status = ''
    render()
    DP.api('/beat-context', payload).then(function (response) {
      current.saving = false
      if (response && response.beatContext) {
        apply(response.beatContext)
        current.data = response.beatContext
        current.loadedFor = project.id + ':' + response.beatContext.episode + ':' + response.beatContext.beat
        current.status = DP.t('node.beatSaved')
      } else {
        current.error = DP.t('node.beatEmpty')
      }
      render()
    }).catch(function (error) {
      current.saving = false
      current.error = error && error.message ? error.message : String(error)
      render()
    })
  }

  /** 预览只取前几行，节点高度有限；完整内容在配置层编辑。 */
  function previewOf(context) {
    var lines = []
    ;(context.dialogue || []).forEach(function (line) {
      if (lines.length < 2) lines.push(dialogueText([line]))
    })
    if (lines.length === 0 && context.narration) lines.push(context.narration)
    return lines.map(function (line) { return DP.esc(line) }).join('<br/>')
  }

  function body(project) {
    var current = nodeState()
    if (!project) return '<div class="cv-preview">' + DP.t('node.beatNeedProject') + '</div>'
    if (!current.loading && (current.projectId !== project.id || current.loadedFor !==
      project.id + ':' + configNumber('episode', 1) + ':' + configNumber('beat', 1))) {
      load(false)
    }
    var context = current.data
    var episode = context ? context.episode : configNumber('episode', 1)
    var beat = context ? context.beat : configNumber('beat', 1)
    var subtitle = context
      ? [context.episodeTitle, context.scene, context.timeOfDay].filter(Boolean).join(' · ')
      : DP.t('node.beatNoData')
    var identity = context && context.identityHints && context.identityHints.length
      ? context.identityHints.join(' / ')
      : (context ? DP.t('node.beatNoCharacters') : '')
    var preview = context ? previewOf(context) : ''
    var tone = current.error ? ' cv-hint-error' : ''
    var note = current.error || current.status || (current.loading ? DP.t('node.beatLoading') : '')
    return '<div class="big">' + DP.esc('E' + episode + ' · Beat ' + beat) + '</div>' +
      '<div class="line">' + DP.esc(subtitle) + '</div>' +
      '<div class="cv-preview">' + (preview || DP.esc(DP.t('node.beatPreviewEmpty'))) + '</div>' +
      (identity ? '<div class="cv-hint" title="' + DP.esc(identity) + '">' + DP.esc(identity) + '</div>' : '') +
      '<div class="actions">' +
      '<button class="btn small" data-act="node:beat-context:load"' + (current.loading ? ' disabled' : '') + '>' +
      DP.t('node.beatReload') + '</button>' +
      '<button class="btn small" data-act="node:beat-context:save"' + (current.loading || current.saving ? ' disabled' : '') + '>' +
      DP.t('node.beatSave') + '</button>' +
      '</div>' +
      (note ? '<div class="cv-hint' + tone + '" title="' + DP.esc(note) + '">' + DP.esc(note) + '</div>' : '')
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.beatContext',
      icon: NODE,
      x: 420,
      y: 900,
      w: 420,
      h: 360,
      surface: 'panel',
      order: 90
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/></svg>',
    body: body,
    fields: [
      { key: 'episode', type: 'number', label: 'node.beatEpisode', min: 1, max: 500 },
      { key: 'beat', type: 'number', label: 'node.beatIndex', min: 1, max: 500, note: 'node.beatSelectorHint' },
      { key: 'title', type: 'text', label: 'node.beatTitle' },
      { key: 'scene', type: 'text', label: 'node.beatScene' },
      { key: 'timeOfDay', type: 'text', label: 'node.beatTimeOfDay' },
      { key: 'durationSec', type: 'number', label: 'node.beatDuration', min: 1, max: 120 },
      { key: 'characters', type: 'text', label: 'node.beatCharacters', placeholder: 'node.beatListHint' },
      { key: 'props', type: 'text', label: 'node.beatProps', placeholder: 'node.beatListHint' },
      { key: 'narration', type: 'textarea', label: 'node.beatNarration' },
      { key: 'dialogue', type: 'textarea', label: 'node.beatDialogue', note: 'node.beatDialogueHint' },
      { key: 'imagePrompt', type: 'textarea', label: 'node.beatImagePrompt' },
      { key: 'videoPrompt', type: 'textarea', label: 'node.beatVideoPrompt' }
    ],
    actions: {
      load: function () { return load(true) },
      save: save
    },
    locales: {
      zh: {
        'node.beatContext': '镜头上下文',
        'node.beatEpisode': '集数',
        'node.beatIndex': 'Beat 序号',
        'node.beatSelectorHint': '改完集数或序号点「读取」',
        'node.beatTitle': '标题',
        'node.beatScene': '场景',
        'node.beatTimeOfDay': '时间',
        'node.beatDuration': '时长（秒）',
        'node.beatCharacters': '出场人物',
        'node.beatProps': '道具',
        'node.beatNarration': '旁白',
        'node.beatDialogue': '台词',
        'node.beatImagePrompt': '图片提示词',
        'node.beatVideoPrompt': '视频提示词',
        'node.beatListHint': '用顿号或逗号分隔',
        'node.beatDialogueHint': '每行一句，格式「角色：台词」',
        'node.beatNeedProject': '先选择一个项目，再读取镜头上下文',
        'node.beatNoData': '尚未读取，点「读取」获取该 Beat',
        'node.beatNoCharacters': '暂无人物卡身份提示',
        'node.beatPreviewEmpty': '这个 Beat 还没有台词或旁白',
        'node.beatReload': '读取',
        'node.beatSave': '保存到 Beat',
        'node.beatSaved': '已保存到该 Beat',
        'node.beatLoading': '读取中…',
        'node.beatEmpty': '响应里没有 beatContext',
        'node.beatSelectorInvalid': '请填写有效的集数与 Beat 序号'
      },
      en: {
        'node.beatContext': 'Shot context',
        'node.beatEpisode': 'Episode',
        'node.beatIndex': 'Beat number',
        'node.beatSelectorHint': 'Change episode or beat, then click Load',
        'node.beatTitle': 'Title',
        'node.beatScene': 'Scene',
        'node.beatTimeOfDay': 'Time of day',
        'node.beatDuration': 'Duration (s)',
        'node.beatCharacters': 'Characters',
        'node.beatProps': 'Props',
        'node.beatNarration': 'Narration',
        'node.beatDialogue': 'Dialogue',
        'node.beatImagePrompt': 'Image prompt',
        'node.beatVideoPrompt': 'Video prompt',
        'node.beatListHint': 'Separate with commas',
        'node.beatDialogueHint': 'One line per speech: "Speaker: line"',
        'node.beatNeedProject': 'Select a project to read its shot context',
        'node.beatNoData': 'Not loaded yet — click Load',
        'node.beatNoCharacters': 'No character identity hints',
        'node.beatPreviewEmpty': 'This beat has no dialogue or narration yet',
        'node.beatReload': 'Load',
        'node.beatSave': 'Save to beat',
        'node.beatSaved': 'Saved to the beat',
        'node.beatLoading': 'Loading…',
        'node.beatEmpty': 'Response has no beatContext',
        'node.beatSelectorInvalid': 'Enter a valid episode and beat number'
      }
    }
  })
})()
