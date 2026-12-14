(function () {
  'use strict'

  var DP = window.DramaPanel
  var WORLD_W = 2500
  var WORLD_H = 1400
  var MINI_W = 176
  var MINI_H = 108

  function statusOf(project, key) {
    return ((project.stages || {})[key]) || 'pending'
  }

  /** 一个节点的多个阶段合并成一个状态：失败/进行中优先，全部完成才算完成。 */
  function combineStatus(list) {
    var statuses = (list || []).filter(Boolean)
    if (statuses.indexOf('failed') >= 0) return 'failed'
    if (statuses.indexOf('running') >= 0) return 'running'
    if (statuses.indexOf('blocked') >= 0) return 'blocked'
    if (statuses.indexOf('cancelled') >= 0) return 'cancelled'
    if (statuses.length && statuses.every(function (status) { return status === 'done' })) return 'done'
    return 'pending'
  }

  function episodeStatuses(project, key) {
    return (project.episodes || []).map(function (episode) {
      return ((episode.stages || {})[key]) || 'pending'
    })
  }

  /** 已有产物时把 pending 抬成「就绪」，但绝不掩盖失败/进行中。 */
  function readyIf(hasOutput, status) {
    if (!hasOutput) return status
    return status === 'failed' || status === 'running' ? status : 'done'
  }

  /** 最近一次带原因的失败任务：节点失败原因只读已有任务详情，不新增后端字段。 */
  function failedJob() {
    var jobs = (DP.state.detail && DP.state.detail.jobs) || []
    for (var i = jobs.length - 1; i >= 0; i -= 1) {
      var job = jobs[i] || {}
      if (job.status === 'failed' && String(job.detail || '').trim()) return job
    }
    return null
  }

  function failureReason() {
    var job = failedJob()
    if (!job) return DP.t('canvas.failureUnknown')
    var label = String(job.label || '').replace(/^\[[^\]]+\]\s*/, '')
    return DP.t('canvas.failureReason', { job: DP.runtimeText(label), error: DP.runtimeText(job.detail) })
  }

  /** 空态 / 待开始 / 加载 / 失败 / 就绪：角标与节点体共用同一套判断。 */
  function stateTextOf(status, empty) {
    if (empty) return DP.t('canvas.stateEmpty')
    if (status === 'done') return DP.t('canvas.stateReady')
    if (status === 'running') return DP.t('canvas.stateRunning')
    if (status === 'failed') return DP.t('canvas.stateFailed')
    if (status === 'blocked') return DP.t('canvas.stateBlocked')
    if (status === 'cancelled') return DP.t('canvas.stateCancelled')
    return DP.t('canvas.statePending')
  }

  function stateToneOf(status, empty) {
    if (empty) return 'empty'
    if (status === 'done') return 'ready'
    if (status === 'running') return 'running'
    if (status === 'failed') return 'failed'
    if (status === 'blocked' || status === 'cancelled') return 'blocked'
    return 'pending'
  }

  function stateRowHtml(status, empty) {
    return '<div class="cv-state cv-state-' + DP.esc(stateToneOf(status, empty)) + '">' +
      DP.esc(stateTextOf(status, empty)) + '</div>'
  }

  function hintRowHtml(text, tone, extraClass) {
    if (!text) return ''
    var className = 'cv-hint' + (tone ? ' cv-hint-' + tone : '') + (extraClass ? ' ' + extraClass : '')
    return '<div class="' + className + '" title="' + DP.esc(text) + '">' + DP.esc(text) + '</div>'
  }

  /** 分类的全局默认（宿主/平台）与创作默认（设置 → 创作）。 */
  function inheritedModelOf(kind) {
    var map = (DP.state.data && DP.state.data.modelDefaults) || {}
    var row = map[kind] || {}
    return {
      model: typeof row.model === 'string' ? row.model : '',
      provider: typeof row.provider === 'string' ? row.provider : '',
      inheritable: row.inheritable === true
    }
  }

  function creationModelOf(kind) {
    var settings = (DP.state.data && DP.state.data.settings) || {}
    var key = kind === 'image' ? 'imageModel' : kind === 'video' ? 'videoModel' : kind === 'audio' ? 'ttsModel' : ''
    var value = key ? settings[key] : ''
    return typeof value === 'string' ? value : ''
  }

  /** 下拉旁的一行来源说明：已覆盖 / 跟随设置 / 继承全局默认 / 都没有。 */
  DP.modelInheritText = function (kind, value) {
    var current = value === undefined || value === null ? '' : String(value)
    if (current) return DP.t('canvas.modelOverridden', { model: current })
    var creation = creationModelOf(kind)
    if (creation) return DP.t('canvas.modelFollowCreation', { model: creation })
    var inherited = inheritedModelOf(kind)
    if (inherited.model) {
      return DP.t('canvas.modelFollowGlobal', { model: inherited.provider ? inherited.provider + ' / ' + inherited.model : inherited.model })
    }
    if (inherited.inheritable) return DP.t('canvas.modelFollowNone')
    return DP.t('canvas.modelFollowUnsupported')
  }

  /** 模型下拉选项：目录 +「跟随设置」占位 + 目录外的历史值；内联下拉与配置层共用一份。 */
  DP.modelOptionsHtml = function (kind, current) {
    var value = current === undefined || current === null ? '' : String(current)
    var ids = DP.mediaModelIds ? DP.mediaModelIds(kind) : []
    var seen = {}
    var html = '<option value="">' + DP.esc(DP.t('canvas.modelFollowSettings')) + '</option>'
    ids.forEach(function (id) {
      if (!id || seen[id]) return
      seen[id] = true
      html += '<option value="' + DP.esc(id) + '"' + (id === value ? ' selected' : '') + '>' + DP.esc(id) + '</option>'
    })
    // 目录里已下架的旧值也要保留，避免一打开就静默清空已选模型。
    if (value && !seen[value]) html += '<option value="' + DP.esc(value) + '" selected>' + DP.esc(value) + '</option>'
    return html
  }

  /** 节点内联的模型下拉：配置层与画布共用同一套 data 属性。 */
  DP.renderModelSelect = function (spec) {
    var value = spec.value === undefined || spec.value === null ? '' : String(spec.value)
    var title = spec.title ? DP.esc(spec.title) : ''
    return '<select class="' + DP.esc(spec.className || '') + '" data-node-config="' + DP.esc(spec.node) + '" data-key="' + DP.esc(spec.key) + '"' +
      (title ? ' title="' + title + '"' : '') + '>' + DP.modelOptionsHtml(spec.kind, value) + '</select>'
  }

  function mediaButton(label, kind, force, disabled, title) {
    return '<button class="btn small" data-act="media" data-kind="' + kind + '"' + (force ? ' data-force="true"' : '') +
      (disabled ? ' disabled' : '') + (title ? ' title="' + DP.esc(title) + '"' : '') + '>' + label + '</button>'
  }

  function framesOf(project) {
    var rows = []
    ;(project.episodes || []).forEach(function (episode) {
      ;(episode.beats || []).forEach(function (beat) { if (beat.frameFile) rows.push({ episode: episode, beat: beat }) })
    })
    return rows
  }

  function videosOf(project) {
    var rows = []
    ;(project.episodes || []).forEach(function (episode) {
      ;(episode.beats || []).forEach(function (beat) { if (beat.videoFile) rows.push({ episode: episode, beat: beat }) })
    })
    return rows
  }

  function audiosOf(project) {
    var rows = []
    ;(project.episodes || []).forEach(function (episode) {
      ;(episode.beats || []).forEach(function (beat) { if (beat.audioFile) rows.push({ episode: episode, beat: beat }) })
    })
    return rows
  }

  /** 全部分镜按集顺序摊平，分镜板与首 4 条预览共用。 */
  function beatRowsOf(project) {
    var rows = []
    ;(project.episodes || []).forEach(function (episode) {
      ;(episode.beats || []).forEach(function (beat) { rows.push({ episode: episode, beat: beat }) })
    })
    return rows
  }

  function portraitsOf(project) {
    return (project.characters || []).filter(function (item) { return item.portraitFile })
  }

  function sceneImagesOf(project) {
    return (project.scenes || []).filter(function (item) { return item.imageFile })
  }

  function mediaImg(project, rel) {
    return '<img src="' + DP.mediaUrl(project.id, rel) + '" alt="" class="cv-figure is-cover" />'
  }

  function firstOf(rows, field) {
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].beat[field]) return rows[i].beat[field]
    }
    return ''
  }

  /** 节点内动作按钮的标签与禁用态由调用方给出；`data-act` 交给事件层分派。 */
  function actionButton(label, action, disabled, title) {
    return '<button class="btn small" data-act="' + action + '"' + (disabled ? ' disabled' : '') +
      (title ? ' title="' + DP.esc(title) + '"' : '') + '>' + label + '</button>'
  }

  /* ── 项目风格：节点内就地编辑 ─────────────────────────────── */
  // 展开编辑时节点变大，收起后回到默认紧凑尺寸；画布连线与小地图共用同一尺寸。
  var STYLE_EDIT_SIZE = { w: 320, h: 392 }
  var STYLE_RATIOS = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
  var STYLE_KEYS = ['aspectRatio', 'targetEpisodes', 'targetBeats', 'genre']

  function nodeSizeOf(def) {
    return def.id === 'style' && DP.state.styleEdit ? STYLE_EDIT_SIZE : { w: def.w, h: def.h }
  }

  /** 表单展示值：编辑中用草稿，草稿缺字段时回落到项目 style。 */
  function styleValueOf(project, key) {
    var style = project.style || {}
    var draft = DP.state.styleDraft
    var value = draft && draft[key] !== undefined ? draft[key] : style[key]
    return value === undefined || value === null ? '' : String(value)
  }

  var STYLE_FIELD_LABELS = {
    aspectRatio: 'canvas.styleFieldAspect',
    targetEpisodes: 'canvas.styleFieldEpisodes',
    targetBeats: 'canvas.styleFieldBeats',
    genre: 'canvas.styleFieldGenre'
  }

  function styleFieldText(key) {
    return DP.t(STYLE_FIELD_LABELS[key] || ('canvas.styleField' + key))
  }

  /** 项目 style 与「设置 → 创作」默认值的差异；没有基准值时视为继承。 */
  function styleDiffsOf(project) {
    var style = project.style || {}
    var settings = (DP.state.data && DP.state.data.settings) || {}
    var rows = []
    if (!settings.aspectRatio) return rows
    function diff(key, value, base) {
      rows.push(DP.t('canvas.styleDiffItem', {
        label: styleFieldText(key),
        value: value === undefined || value === null ? '' : String(value),
        base: base === undefined || base === null ? '' : String(base)
      }))
    }
    if (String(style.aspectRatio || '') !== String(settings.aspectRatio)) diff('aspectRatio', style.aspectRatio, settings.aspectRatio)
    if (Number(style.targetEpisodes) !== Number(settings.targetEpisodes)) diff('targetEpisodes', style.targetEpisodes, settings.targetEpisodes)
    if (Number(style.targetBeats) !== Number(settings.targetBeats)) diff('targetBeats', style.targetBeats, settings.targetBeats)
    return rows
  }

  function styleDraftDirty(project) {
    var draft = DP.state.styleDraft
    if (!draft) return false
    var style = project.style || {}
    return STYLE_KEYS.some(function (key) {
      // 草稿只记录已改过的字段：没出现的 key 仍按项目当前值算，不能当作清空。
      if (draft[key] === undefined || draft[key] === null) return false
      var base = style[key] === undefined || style[key] === null ? '' : String(style[key])
      return String(draft[key]) !== base
    })
  }

  function styleStatusHtml(project) {
    var status = DP.state.styleStatus
    if (status === 'saving') {
      return '<div class="cv-style-status" data-style-status>' + DP.esc(DP.t('canvas.styleSaving')) + '</div>'
    }
    if (status === 'error') {
      var error = DP.state.styleError ? DP.runtimeText(DP.state.styleError) : ''
      return '<div class="cv-style-status is-error" data-style-status title="' + DP.esc(error) + '">' +
        DP.esc(DP.t('canvas.styleSaveFailed', { error: error })) + '</div>'
    }
    if (status === 'saved') {
      return '<div class="cv-style-status is-saved" data-style-status>' + DP.esc(DP.t('canvas.styleSaved')) + '</div>'
    }
    if (styleDraftDirty(project)) {
      return '<div class="cv-style-status" data-style-status>' + DP.esc(DP.t('canvas.styleUnsaved')) + '</div>'
    }
    return '<div class="cv-style-status" data-style-status></div>'
  }

  function styleFormHtml(project) {
    var aspect = styleValueOf(project, 'aspectRatio')
    var saving = DP.state.styleStatus === 'saving'
    var disabled = saving ? ' disabled' : ''
    var options = ''
    // 目录外的历史画幅也保留，避免一打开就被静默改掉。
    if (aspect && STYLE_RATIOS.indexOf(aspect) < 0) {
      options += '<option value="' + DP.esc(aspect) + '" selected>' + DP.esc(aspect) + '</option>'
    }
    options += STYLE_RATIOS.map(function (value) {
      return '<option value="' + value + '"' + (value === aspect ? ' selected' : '') + '>' + value + '</option>'
    }).join('')
    return '<div class="cv-style-form">' +
      '<label>' + DP.esc(DP.t('canvas.styleFieldAspect')) +
      '<select id="style-aspect" data-style-field="aspectRatio"' + disabled + '>' + options + '</select></label>' +
      '<div class="row2">' +
      '<label>' + DP.esc(DP.t('canvas.styleFieldEpisodes')) +
      '<input id="style-episodes" data-style-field="targetEpisodes" type="number" min="1" max="200" value="' + DP.esc(styleValueOf(project, 'targetEpisodes')) + '"' + disabled + ' /></label>' +
      '<label>' + DP.esc(DP.t('canvas.styleFieldBeats')) +
      '<input id="style-beats" data-style-field="targetBeats" type="number" min="4" max="80" value="' + DP.esc(styleValueOf(project, 'targetBeats')) + '"' + disabled + ' /></label>' +
      '</div>' +
      '<label>' + DP.esc(DP.t('canvas.styleFieldGenre')) +
      '<input id="style-genre" data-style-field="genre" maxlength="40" value="' + DP.esc(styleValueOf(project, 'genre')) + '" placeholder="' + DP.esc(DP.t('canvas.styleGenrePlaceholder')) + '"' + disabled + ' /></label>' +
      styleStatusHtml(project) +
      '<div class="cv-style-actions">' +
      '<button class="btn small primary" data-act="style-save"' + (saving ? ' disabled' : '') + '>' +
      DP.esc(DP.t(saving ? 'canvas.styleSaving' : 'canvas.styleSave')) + '</button>' +
      '<button class="btn small" data-act="style-toggle">' + DP.esc(DP.t('action.cancel')) + '</button>' +
      '<button class="btn small" data-act="nav" data-view="settings" title="' + DP.esc(DP.t('canvas.editStyleHint')) + '">' +
      DP.esc(DP.t('canvas.styleMoreSettings')) + '</button>' +
      '</div></div>'
  }

  function styleNodeBody(project) {
    if (DP.state.styleEdit) return styleFormHtml(project)
    var style = project.style || {}
    var diffs = styleDiffsOf(project)
    var source = diffs.length
      ? DP.t('canvas.styleCustomLabel') + DP.t('canvas.styleDiffSeparator') + diffs.join(DP.t('canvas.styleDiffSeparator'))
      : DP.t('canvas.styleInheritSettings')
    return '<div class="cv-style-face">' +
      '<div class="cv-style-aspect">' + DP.esc(style.aspectRatio) + '</div>' +
      '<div class="cv-style-meta">' + DP.t('canvas.defaultEpisodes', { count: DP.esc(style.targetEpisodes) }) + ' · ' + DP.t('canvas.defaultBeats', { count: DP.esc(style.targetBeats) }) + '</div>' +
      '<div class="cv-style-genre">' + DP.esc(style.genre || DP.t('canvas.genreMissing')) + '</div>' +
      '<div class="cv-style-source" title="' + DP.esc(source) + '">' + DP.esc(source) + '</div>' +
      '<div class="cv-style-actions">' +
      '<button class="cv-style-edit" data-act="style-toggle" title="' + DP.esc(DP.t('canvas.editStyleHint')) + '">' + DP.esc(DP.t('canvas.styleEditProject')) + '</button>' +
      '<button class="cv-style-edit is-ghost" data-act="nav" data-view="settings" title="' + DP.esc(DP.t('canvas.editStyleHint')) + '">' + DP.esc(DP.t('canvas.styleMoreSettings')) + '</button>' +
      '</div></div>'
  }

  /** 编辑中改字段不重绘整个画布：只刷新节点内的未保存/已保存提示。 */
  DP.syncStyleDraftStatus = function () {
    var project = DP.projectOf()
    var node = document.querySelector('[data-style-status]')
    if (!project || !node) return
    if (DP.state.styleStatus === 'saving') return
    var dirty = styleDraftDirty(project)
    DP.state.styleStatus = ''
    DP.state.styleError = ''
    node.className = 'cv-style-status'
    node.textContent = dirty ? DP.t('canvas.styleUnsaved') : ''
    node.removeAttribute('title')
  }

  function nodeBody(def, project) {
    // 扩展节点自带 body；没有 body 时回落到内置分支（未知 id 最终显示「等待」）。
    var ext = DP.NODE_BODIES && DP.NODE_BODIES[def.id]
    if (typeof ext === 'function') {
      var html = ext(project, def)
      if (typeof html === 'string' && html) return html
    }
    var episodes = project.episodes || []
    var beats = DP.totalBeats(project)
    if (def.id === 'upload') {
      var hasSource = project.sourceChars > 0
      var parsed = Boolean(project.bible)
      var ingest = statusOf(project, 'ingest')
      var uploadHint = !hasSource ? DP.t('canvas.uploadEmptyHint')
        : ingest === 'failed' ? DP.t('canvas.uploadFailedHint', { error: failureReason() })
          : ingest === 'running' ? DP.t('canvas.uploadRunningHint')
            : parsed ? DP.t('canvas.uploadReadyHint') : DP.t('canvas.uploadParseHint')
      return '<div class="big">' + (hasSource ? DP.t('projects.sourceCharsUnit', { count: DP.esc(project.sourceChars) }) : DP.t('projects.emptyProject')) + '</div>' +
        '<div class="line">' + DP.t('canvas.chapters', { count: DP.esc((project.chapters || []).length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.parsed', { status: DP.esc(DP.statusText(ingest)) }) + '</div>' +
        stateRowHtml(ingest, !hasSource) +
        '<div class="cv-preview">' + (hasSource
          ? DP.esc(parsed ? (project.bible.logline || project.bible.title || DP.t('canvas.bibleReady')) : DP.t('canvas.sourceReady'))
          : DP.t('canvas.sourceHint')) + '</div>' +
        hintRowHtml(uploadHint, ingest === 'failed' ? 'error' : '') +
        '<div class="actions">' + actionButton(DP.t(hasSource ? 'canvas.replaceSource' : 'canvas.importSource'), 'open-import') +
        (hasSource ? actionButton(DP.t('canvas.ingest'), 'ingest', ingest === 'running', DP.t('canvas.ingestHint')) : '') + '</div>'
    }
    if (def.id === 'style') return styleNodeBody(project)
    if (def.id === 'screenplay') {
      var withStory = episodes.filter(function (episode) { return episode.story }).length
      var bibleReady = Boolean(project.bible) && project.sourceChars > 0
      var screenplayStatus = nodeStatusOf(def, project)
      var preview = episodes.slice(0, 3).map(function (episode) {
        return DP.esc(DP.t('canvas.episodePreview', { index: episode.index, title: episode.title }))
      }).join('<br/>') || DP.t('canvas.noEpisodes')
      var screenplayHint = !bibleReady ? DP.t('canvas.screenplayNeedsSource')
        : screenplayStatus === 'failed' ? DP.t('canvas.screenplayFailedHint', { error: failureReason() })
          : episodes.length === 0 ? DP.t('canvas.screenplayEmptyHint')
            : withStory < episodes.length ? DP.t('canvas.screenplayStoryHint', { count: episodes.length - withStory })
              : DP.t('canvas.screenplayReadyHint')
      return '<div class="big">' + DP.t('canvas.episodeCount', { count: DP.esc(episodes.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.storiesWritten', { done: DP.esc(withStory), total: DP.esc(episodes.length) }) + '</div>' +
        stateRowHtml(screenplayStatus, episodes.length === 0 && !project.bible) +
        '<div class="cv-preview">' + preview + '</div>' +
        hintRowHtml(screenplayHint, !bibleReady || screenplayStatus === 'failed' ? 'error' : '') +
        '<div class="actions">' + actionButton(DP.t('canvas.planEpisodes'), 'episodes', !bibleReady, DP.t('canvas.screenplayNeedsSource')) +
        actionButton(DP.t('canvas.allStories'), 'story-all', !bibleReady || episodes.length === 0, DP.t('canvas.screenplayNeedsSource')) +
        actionButton(DP.t('canvas.viewEpisodes'), 'tab-episodes') + '</div>'
    }
    if (def.id === 'script') {
      var withScript = episodes.filter(function (episode) { return (episode.beats || []).length > 0 }).length
      var beatRows = beatRowsOf(project)
      var scriptStatus = nodeStatusOf(def, project)
      var first = beatRows.slice(0, 4).map(function (row) {
        return DP.esc('E' + row.episode.index + ' · ' + row.beat.title + ' · ' + row.beat.scene)
      })
      var scriptHint = episodes.length === 0 ? DP.t('canvas.scriptNeedsEpisodes')
        : scriptStatus === 'failed' ? DP.t('canvas.scriptFailedHint', { error: failureReason() })
          : beatRows.length === 0 ? DP.t('canvas.scriptEmptyHint')
            : withScript < episodes.length ? DP.t('canvas.scriptPartialHint', { count: episodes.length - withScript })
              : DP.t('canvas.scriptReadyHint')
      return '<div class="big">' + DP.t('canvas.beatCount', { count: DP.esc(beats) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.scriptsReady', { done: DP.esc(withScript), total: DP.esc(episodes.length) }) + '</div>' +
        stateRowHtml(scriptStatus, beatRows.length === 0) +
        '<div class="cv-preview">' + (first.join('<br/>') || DP.t('canvas.noScript')) + '</div>' +
        hintRowHtml(scriptHint, episodes.length === 0 || scriptStatus === 'failed' ? 'error' : '') +
        '<div class="actions">' + actionButton(DP.t('canvas.allScripts'), 'script-all', episodes.length === 0, DP.t('canvas.scriptNeedsEpisodes')) +
        actionButton(DP.t('canvas.viewStoryboard'), 'tab-episodes') + '</div>'
    }
    if (def.id === 'storyboard') {
      var boardRows = beatRowsOf(project)
      var cards = boardRows.slice(0, 12).map(function (row) {
        var beat = row.beat
        function flag(on, label) {
          return '<span class="cv-card-flag' + (on ? ' is-on' : ' is-off') + '" title="' +
            DP.esc(DP.t(on ? 'canvas.cardFlagReady' : 'canvas.cardFlagMissing')) + '">' + DP.t(label) + '</span>'
        }
        return '<div class="cv-card">' +
          (beat.frameFile
            ? '<div class="cv-card-thumb">' + mediaImg(project, beat.frameFile) + '</div>'
            : '<div class="cv-card-thumb is-empty">' + DP.esc(DP.t('canvas.cardFrameMissing')) + '</div>') +
          '<div class="cv-card-title">E' + DP.esc(row.episode.index) + ' · ' + DP.esc(beat.title) + '</div>' +
          '<div class="cv-card-meta">' + DP.t('beat.duration', { scene: DP.esc(beat.scene), seconds: DP.esc(beat.durationSec) }) + '</div>' +
          '<div class="cv-card-flags">' + flag(Boolean(beat.imagePrompt), 'canvas.cardPrompt') +
          flag(Boolean(beat.frameFile), 'canvas.cardFrame') + flag(Boolean(beat.videoFile), 'canvas.cardVideo') + '</div></div>'
      })
      var frameCount = framesOf(project).length
      var videoCount = videosOf(project).length
      var noPrompt = boardRows.filter(function (row) { return !row.beat.imagePrompt }).length
      var boardStatus = nodeStatusOf(def, project)
      var boardHint = boardRows.length === 0 ? DP.t('canvas.waitingForScript')
        : boardStatus === 'failed' ? DP.t('canvas.boardFailedHint', { error: failureReason() })
          : noPrompt > 0 ? DP.t('canvas.boardNeedPrompts', { count: noPrompt })
            : frameCount === 0 ? DP.t('canvas.boardNeedFrames')
              : videoCount < boardRows.length ? DP.t('canvas.boardNeedVideos')
                : DP.t('canvas.boardReadyHint')
      return '<div class="big">' + DP.t('canvas.boardCount', { count: DP.esc(frameCount) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.boardReady', { frames: DP.esc(frameCount), videos: DP.esc(videoCount), total: DP.esc(boardRows.length) }) + '</div>' +
        stateRowHtml(boardStatus, boardRows.length === 0) +
        '<div class="cv-preview cv-storyboard-grid">' + (cards.join('') || DP.t('canvas.waitingForScript')) + '</div>' +
        hintRowHtml(boardHint, noPrompt > 0 || boardStatus === 'failed' ? 'error' : '') +
        '<div class="muted">' + DP.esc(DP.mediaStatus().available
          ? DP.t('canvas.boardParamsHint')
          : DP.t('canvas.boardParamsHint') + ' · ' + DP.runtimeText(DP.mediaStatus().detail)) + '</div>' +
        '<div class="actions">' + actionButton(DP.t('canvas.fillPrompts'), 'prompts', boardRows.length === 0, DP.t('canvas.waitingForScript')) +
        mediaButton(DP.t('canvas.generateFrames'), 'frames', false, boardRows.length === 0, DP.t('canvas.boardNeedPrompts', { count: noPrompt })) +
        mediaButton(DP.t('canvas.generateVideos'), 'videos', false, boardRows.length === 0, DP.t('canvas.waitingForScript')) + '</div>'
    }
    if (def.id === 'image') {
      var portraits = portraitsOf(project)
      var sceneImages = sceneImagesOf(project)
      var frames = framesOf(project)
      var thumbs = []
      portraits.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.portraitFile)) })
      sceneImages.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.imageFile)) })
      frames.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.beat.frameFile)) })
      var imageTotal = portraits.length + sceneImages.length + frames.length
      var imageRows = beatRowsOf(project)
      var noImagePrompt = imageRows.filter(function (row) { return !row.beat.imagePrompt }).length
      var imageStatus = nodeStatusOf(def, project)
      var imageHint = imageStatus === 'failed' ? DP.t('canvas.imageFailedHint', { error: failureReason() })
        : imageTotal === 0 && imageRows.length === 0 ? DP.t('canvas.imageEmptyHint')
          : noImagePrompt > 0 && frames.length === 0 ? DP.t('canvas.imageNeedPrompts', { count: noImagePrompt })
            : frames.length === 0 ? DP.t('canvas.imageNeedFrames') : ''
      var imageGateway = DP.mediaStatus().available ? DP.t('canvas.imageGateway') : DP.runtimeText(DP.mediaStatus().detail)
      return '<div class="cv-media-body">' +
        '<div class="cv-media-meta">' + DP.t('canvas.imageCount', { portraits: DP.esc(portraits.length), scenes: DP.esc(sceneImages.length), frames: DP.esc(frames.length) }) + '</div>' +
        '<div class="cv-media-gateway">' + DP.esc(stateTextOf(imageStatus, imageTotal === 0) + ' · ' + imageGateway) + '</div>' +
        '<div class="cv-media-preview cv-image-preview">' +
        (thumbs.length ? thumbs.join('') : '<div class="cv-media-empty">' + DP.t('canvas.noImages') + '</div>') + '</div>' +
        hintRowHtml(imageHint, imageStatus === 'failed' ? 'error' : '', 'cv-media-hint') +
        '<div class="cv-media-actions">' +
        mediaButton(DP.t('canvas.generatePortraits'), 'portraits') +
        mediaButton(DP.t('canvas.generateScenes'), 'scenes') +
        mediaButton(DP.t('canvas.generateFrames'), 'frames') + '</div>' +
        '</div>'
    }
    if (def.id === 'video') {
      var videos = videosOf(project)
      var firstVideo = firstOf(videos, 'videoFile')
      var videoRows = beatRowsOf(project)
      var videoStatus = nodeStatusOf(def, project)
      var superOn = nodeConfigValue('video', 'superResolution') === 'on'
      var videoHint = videoStatus === 'failed' ? DP.t('canvas.videoFailedHint', { error: failureReason() })
        : videoRows.length === 0 ? DP.t('canvas.needsShots')
          : superOn ? '' : DP.t('canvas.superResolutionStandard')
      var videoGateway = DP.mediaStatus().available ? DP.t('canvas.videoGateway') : DP.runtimeText(DP.mediaStatus().detail)
      return '<div class="cv-media-body">' +
        '<div class="cv-media-meta">' + DP.t('canvas.videoCount', { count: DP.esc(videos.length) }) + ' · ' + DP.t('canvas.shots', { count: DP.esc(beats) }) + '</div>' +
        '<div class="cv-media-gateway">' + DP.esc(stateTextOf(videoStatus, videoRows.length === 0) + ' · ' + videoGateway) + '</div>' +
        '<div class="cv-media-preview cv-video-preview">' + (firstVideo
          ? '<video src="' + DP.mediaUrl(project.id, firstVideo) + '" controls playsinline preload="metadata"></video>'
          : '<div class="cv-media-empty">' + DP.esc(videoHint || DP.t('canvas.videoHint')) + '</div>') + '</div>' +
        (firstVideo ? hintRowHtml(videoHint, videoStatus === 'failed' ? 'error' : '', 'cv-media-hint') : '') +
        '<div class="cv-media-actions cv-video-controls">' +
        videoModelField() + videoResolutionField() + superResolutionField() +
        mediaButton(DP.t('canvas.generateVideos'), 'videos', false, videoRows.length === 0, DP.t('canvas.needsShots')) +
        '</div>' +
        '</div>'
    }
    if (def.id === 'audio') {
      var audios = audiosOf(project)
      var firstAudio = firstOf(audios, 'audioFile')
      var audioRows = beatRowsOf(project)
      var dialogueRows = audioRows.filter(function (row) { return (row.beat.dialogue || []).length > 0 })
      var audioStatus = nodeStatusOf(def, project)
      var audioHint = audioStatus === 'failed' ? DP.t('canvas.audioFailedHint', { error: failureReason() })
        : audioRows.length === 0 ? DP.t('canvas.needsShots')
          : dialogueRows.length === 0 ? DP.t('canvas.audioNoDialogue') : ''
      return '<div class="big">' + DP.t('canvas.audioCount', { count: DP.esc(audios.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.dialogueShots', { count: DP.esc(dialogueRows.length) }) + '<span>' + DP.esc(stateTextOf(audioStatus, audioRows.length === 0)) + '</span></div>' +
        '<div class="cv-preview audio-preview">' + (firstAudio
          ? '<audio src="' + DP.mediaUrl(project.id, firstAudio) + '" controls class="cv-audio"></audio>'
          : DP.esc(audioHint || DP.t('canvas.audioHint'))) + '</div>' +
        hintRowHtml(firstAudio ? audioHint : '', audioStatus === 'failed' ? 'error' : '') +
        '<div class="actions">' + mediaButton(DP.t('canvas.generateAudio'), 'audio', false, dialogueRows.length === 0, DP.t('canvas.audioNoDialogue')) +
        (audios.length ? mediaButton(DP.t('action.redo'), 'audio', true) : '') + '</div>'
    }
    if (def.id === 'compose') {
      var finals = episodes.filter(function (episode) { return episode.finalFile })
      var enhanceable = episodes.filter(function (episode) { return episode.finalFile && !episode.enhancedFile })
      var composeVideos = videosOf(project)
      var composeAudios = audiosOf(project)
      var resolution = DP.state.composeResolution || ''
      var composeStatus = nodeStatusOf(def, project)
      var composeHint = composeStatus === 'failed' ? DP.t('canvas.composeFailedHint', { error: failureReason() })
        : episodes.length === 0 ? DP.t('canvas.composeNeedsEpisodes')
          : composeVideos.length === 0 ? DP.t('canvas.composeNeedsVideo')
            : composeAudios.length === 0 ? DP.t('canvas.composeNoAudio')
              : resolution ? DP.t('canvas.composeResolution', { resolution: resolution }) : DP.t('canvas.composeDefaultResolution')
      return '<div class="cv-compose-face">' +
        '<div class="cv-compose-count">' + DP.t('canvas.finalCount', { count: DP.esc(finals.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.episodes', { count: DP.esc(episodes.length) }) + '<span>' + DP.esc(stateTextOf(composeStatus, episodes.length === 0)) + '</span></div>' +
        '<div class="actions">' + mediaButton(DP.t('canvas.compose'), 'compose', false, composeVideos.length === 0, DP.t('canvas.composeNeedsVideo')) +
        '<button class="btn small cv-res' + (resolution === '720p' ? ' is-on' : '') + '" data-act="media" data-kind="compose" data-resolution="720p"' +
        (composeVideos.length ? '' : ' disabled') + ' title="' + DP.esc(DP.t('canvas.composeResolution', { resolution: '720p' })) + '">720P</button>' +
        '<button class="btn small cv-res' + (resolution === '1080p' ? ' is-on' : '') + '" data-act="media" data-kind="compose" data-resolution="1080p"' +
        (composeVideos.length ? '' : ' disabled') + ' title="' + DP.esc(DP.t('canvas.composeResolution', { resolution: '1080p' })) + '">1080P</button>' +
        (enhanceable.length ? '<button class="btn small" data-act="media" data-kind="enhance" data-resolution="1080p" title="' +
          DP.esc(DP.t('canvas.enhanceHint')) + '">' + DP.t('canvas.enhance') + '</button>' : '') +
        '</div>' +
        hintRowHtml(composeHint, composeStatus === 'failed' || composeVideos.length === 0 ? 'error' : '', 'cv-compose-hint') +
        '</div>'
    }
    return '<div class="cv-preview">' + DP.t('canvas.waiting') + '</div>'
  }

  function nodeHtml(def, project) {
    var pos = DP.nodePos(def)
    var size = nodeSizeOf(def)
    var badge = badgeOf(def, project)
    var selected = DP.isNodeSelected(def.id)
    var primary = selected && DP.state.selectedNode === def.id
    var multi = selected && selectionState().length > 1
    return '<div class="cv-node cv-node-' + DP.esc(def.id) + ' surface-' + DP.esc(def.surface || 'panel') +
      (selected ? ' selected' : '') + (primary ? ' is-primary' : '') + (multi ? ' is-multi' : '') + '" data-node="' + DP.esc(def.id) + '"' +
      ' style="left:' + pos.x + 'px;top:' + pos.y + 'px;width:' + size.w + 'px;height:' + size.h + 'px">' +
      '<div class="cv-node-head"><span class="icon">' + DP.ICONS[def.icon] + '</span>' +
      '<span class="title">' + DP.esc(DP.t(def.titleKey)) + '</span>' +
      (badge.text ? '<span class="badge ' + DP.esc(badge.tone) + '"' + (badge.title ? ' title="' + DP.esc(badge.title) + '"' : '') + '>' + DP.esc(badge.text) + '</span>' : '') +
      '</div>' +
      '<div class="cv-node-body">' + nodeBody(def, project) + '</div></div>'
  }

  /** 画布上存在的节点：只有已在布局里有位置的节点才画出来，新项目就是空画布。 */
  DP.visibleDefs = function () {
    return DP.NODE_DEFS.filter(function (def) { return Boolean(DP.state.positions[def.id]) })
  }

  /** 新节点的落点：优先当前视口中心，逐圈外扩到不与已放置节点重叠的空位。 */
  DP.placeNode = function (def) {
    var root = document.getElementById('cv-root')
    var view = DP.state.viewport
    var cx = def.x + def.w / 2
    var cy = def.y + def.h / 2
    if (root && root.clientWidth > 0) {
      cx = (root.clientWidth / 2 - view.x) / view.z
      cy = (root.clientHeight / 2 - view.y) / view.z
    }
    var gap = 24
    var placed = DP.visibleDefs()
    function free(x, y) {
      return placed.every(function (other) {
        var p = DP.state.positions[other.id]
        if (!p) return true
        return x >= p.x + other.w + gap || x + def.w + gap <= p.x ||
          y >= p.y + other.h + gap || y + def.h + gap <= p.y
      })
    }
    for (var ring = 0; ring <= 8; ring += 1) {
      var ringCells = []
      for (var dx = -ring; dx <= ring; dx += 1) {
        for (var dy = -ring; dy <= ring; dy += 1) {
          if (ring > 0 && Math.abs(dx) !== ring && Math.abs(dy) !== ring) continue
          ringCells.push([dx, dy])
        }
      }
      // 同一圈内优先右/下，避免新节点一路往左上漂。
      ringCells.sort(function (a, b) { return (b[0] + b[1]) - (a[0] + a[1]) })
      for (var cell = 0; cell < ringCells.length; cell += 1) {
        var x = Math.round(cx - def.w / 2 + ringCells[cell][0] * 96)
        var y = Math.round(cy - def.h / 2 + ringCells[cell][1] * 96)
        if (free(x, y)) return { x: x, y: y }
      }
    }
    return { x: Math.round(cx - def.w / 2), y: Math.round(cy - def.h / 2) }
  }

  /* ── 多选 / 布局撤销 / 批量操作 ──────────────────────────────
   * 撤销栈只记 positions：拖动结束、添加/删除、批量拖动、整理布局、粘贴。
   * 节点配置与任务状态永不入栈，避免撤销误删正在跑的任务。
   */
  var HISTORY_LIMIT = 50
  var PASTE_OFFSET = 28

  function clonePositions(source) {
    var out = {}
    Object.keys(source || {}).forEach(function (id) {
      var point = source[id]
      if (!point) return
      var x = Number(point.x)
      var y = Number(point.y)
      out[id] = { x: isFinite(x) ? x : 0, y: isFinite(y) ? y : 0 }
    })
    return out
  }

  function positionsEqual(left, right) {
    var ids = Object.keys(left || {})
    if (ids.length !== Object.keys(right || {}).length) return false
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i]
      var a = left[id]
      var b = right[id]
      if (!b || a.x !== b.x || a.y !== b.y) return false
    }
    return true
  }

  function historyStore() {
    var store = DP.state.canvasHistory
    if (!store || !Array.isArray(store.undo) || !Array.isArray(store.redo)) {
      store = { undo: [], redo: [] }
      DP.state.canvasHistory = store
    }
    return store
  }

  function selectionState() {
    if (!Array.isArray(DP.state.selection)) DP.state.selection = []
    return DP.state.selection
  }

  /** 选中集合只保留仍在画布上的节点，顺序即用户加选顺序。 */
  function normalizeSelection(ids) {
    var visible = {}
    DP.visibleDefs().forEach(function (def) { visible[def.id] = true })
    var out = []
    ;(ids || []).forEach(function (id) {
      if (!id || !visible[id] || out.indexOf(id) >= 0) return
      out.push(id)
    })
    return out
  }

  DP.canvasSelection = function () {
    return selectionState().slice()
  }

  /** 主选中（配置层目标）也算选中，兼容 nodes/* 直接写 selectedNode 的路径。 */
  DP.isNodeSelected = function (id) {
    if (!id) return false
    if (DP.state.selectedNode === id) return true
    return selectionState().indexOf(id) >= 0
  }

  function paintSelection(ids, primary) {
    var wanted = {}
    ;(ids || []).forEach(function (id) { wanted[id] = true })
    if (primary) wanted[primary] = true
    var multi = Object.keys(wanted).length > 1
    var nodes = document.querySelectorAll('.cv-node[data-node]')
    Array.prototype.forEach.call(nodes, function (node) {
      var id = node.getAttribute('data-node')
      var on = Boolean(wanted[id])
      node.classList.toggle('selected', on)
      node.classList.toggle('is-primary', on && id === primary)
      node.classList.toggle('is-multi', on && multi)
    })
  }

  DP.setCanvasSelection = function (ids, primary) {
    var list = normalizeSelection(ids)
    DP.state.selection = list
    var next = primary && list.indexOf(primary) >= 0 ? primary : (list.length ? list[list.length - 1] : '')
    DP.state.selectedNode = next || ''
    paintSelection(list, DP.state.selectedNode)
    return list
  }

  DP.clearCanvasSelection = function () {
    DP.state.selection = []
    DP.state.selectedNode = ''
    paintSelection([], '')
  }

  DP.toggleCanvasSelection = function (id) {
    if (!id) return false
    var list = normalizeSelection(selectionState())
    var index = list.indexOf(id)
    if (index >= 0) list.splice(index, 1)
    else list.push(id)
    DP.setCanvasSelection(list, index >= 0 ? (list[list.length - 1] || '') : id)
    if (DP.renderConfig) DP.renderConfig(DP.state.detail)
    return index < 0
  }

  DP.selectAllCanvasNodes = function () {
    var ids = normalizeSelection(DP.visibleDefs().map(function (def) { return def.id }))
    if (!ids.length) return false
    var current = DP.state.selectedNode
    DP.setCanvasSelection(ids, ids.indexOf(current) >= 0 ? current : '')
    DP.render()
    if (DP.renderConfig) DP.renderConfig(DP.state.detail)
    return true
  }

  /* ── 撤销 / 重做（仅布局） ───────────────────────────────── */

  DP.canvasPositionsSnapshot = function () {
    return clonePositions(DP.state.positions)
  }

  DP.clearCanvasHistory = function () {
    DP.state.canvasHistory = { undo: [], redo: [] }
  }

  DP.canvasCanUndo = function () {
    return historyStore().undo.length > 0
  }

  DP.canvasCanRedo = function () {
    return historyStore().redo.length > 0
  }

  /** before 是操作开始前的 positions 快照；无变化时不产生多余的历史步。 */
  DP.recordCanvasHistory = function (before) {
    if (!before) return false
    var store = historyStore()
    var after = clonePositions(DP.state.positions)
    if (positionsEqual(before, after)) return false
    store.undo.push({ from: before, to: after })
    while (store.undo.length > HISTORY_LIMIT) store.undo.shift()
    store.redo.length = 0
    return true
  }

  function afterHistoryChange() {
    var kept = normalizeSelection(selectionState())
    DP.setCanvasSelection(kept, DP.state.selectedNode)
    if (!DP.state.selectedNode && DP.hideConfig) DP.hideConfig()
    DP.savePositions()
    DP.render()
    if (DP.renderConfig) DP.renderConfig(DP.state.detail)
  }

  DP.canvasUndo = function () {
    var store = historyStore()
    var entry = store.undo.pop()
    if (!entry) {
      DP.notify('error', 'canvas.undoEmpty')
      return false
    }
    DP.state.positions = clonePositions(entry.from)
    store.redo.push(entry)
    afterHistoryChange()
    return true
  }

  DP.canvasRedo = function () {
    var store = historyStore()
    var entry = store.redo.pop()
    if (!entry) {
      DP.notify('error', 'canvas.redoEmpty')
      return false
    }
    DP.state.positions = clonePositions(entry.to)
    store.undo.push(entry)
    afterHistoryChange()
    return true
  }

  /* ── 批量操作：删除 / 复制 / 粘贴 ─────────────────────────── */

  DP.deleteCanvasSelection = function () {
    if (DP.state.locked) return false
    var ids = normalizeSelection(selectionState())
    if (!ids.length) return false
    var before = clonePositions(DP.state.positions)
    ids.forEach(function (id) { delete DP.state.positions[id] })
    DP.clearCanvasSelection()
    if (DP.hideConfig) DP.hideConfig()
    DP.savePositions()
    DP.recordCanvasHistory(before)
    DP.notify('ok', 'canvas.deleteDone', { count: ids.length })
    return true
  }

  DP.copyCanvasSelection = function () {
    var ids = normalizeSelection(selectionState())
    if (!ids.length) {
      DP.notify('error', 'canvas.copyEmpty')
      return false
    }
    var nodes = ids.map(function (id) {
      var pos = DP.state.positions[id] || {}
      var bag = (DP.state.configs || {})[id]
      return {
        id: id,
        x: Number(pos.x) || 0,
        y: Number(pos.y) || 0,
        config: bag ? JSON.parse(JSON.stringify(bag)) : null
      }
    })
    DP.state.clipboard = { nodes: nodes, pastes: 0 }
    DP.notify('ok', 'canvas.copyDone', { count: nodes.length })
    return true
  }

  /** 粘贴复制布局与 configs；节点 id 由类型决定，已在画布上的跳过并提示。 */
  DP.pasteCanvasClipboard = function () {
    if (DP.state.locked) return false
    var clip = DP.state.clipboard
    if (!clip || !Array.isArray(clip.nodes) || !clip.nodes.length) {
      DP.notify('error', 'canvas.pasteEmpty')
      return false
    }
    var shift = PASTE_OFFSET * ((Number(clip.pastes) || 0) + 1)
    var before = clonePositions(DP.state.positions)
    var placed = []
    var skipped = 0
    var pasted = []
    clip.nodes.forEach(function (row) {
      if (!row || !DP.NODE_MAP[row.id]) return
      if (DP.state.positions[row.id]) {
        skipped += 1
        return
      }
      DP.state.positions[row.id] = { x: row.x + shift, y: row.y + shift }
      if (row.config) pasted.push({ id: row.id, config: row.config })
      placed.push(row.id)
    })
    if (!placed.length) {
      DP.notify('error', 'canvas.pasteSingle')
      return false
    }
    // configs 与其它写入共用配置层的唯一落盘入口；配置层缺席时只保留本地状态。
    if (pasted.length) {
      if (DP.storeNodeConfigs) {
        DP.storeNodeConfigs(pasted)
      } else {
        var configs = DP.state.configs || (DP.state.configs = {})
        pasted.forEach(function (entry) { configs[entry.id] = JSON.parse(JSON.stringify(entry.config)) })
      }
    }
    clip.pastes = (Number(clip.pastes) || 0) + 1
    DP.setCanvasSelection(placed, placed[0])
    DP.savePositions()
    DP.recordCanvasHistory(before)
    DP.notify('ok', skipped ? 'canvas.pasteDoneSkipped' : 'canvas.pasteDone', { count: placed.length, skipped: skipped })
    if (DP.renderConfig) DP.renderConfig(DP.state.detail)
    return true
  }

  function nodeByDomId(id) {
    if (!id) return null
    var nodes = document.querySelectorAll('.cv-node[data-node]')
    for (var i = 0; i < nodes.length; i += 1) {
      if (nodes[i].getAttribute('data-node') === id) return nodes[i]
    }
    return null
  }

  /* ── 框选 ───────────────────────────────────────────────── */

  function rootBox() {
    var root = document.getElementById('cv-root')
    return root ? { root: root, rect: root.getBoundingClientRect() } : null
  }

  function marqueeEl() {
    var box = rootBox()
    if (!box) return null
    var el = box.root.querySelector('.cv-marquee')
    if (!el) {
      el = document.createElement('div')
      el.className = 'cv-marquee'
      box.root.appendChild(el)
    }
    return el
  }

  function marqueeWorldRect(m) {
    var box = rootBox()
    if (!box) return { x: 0, y: 0, w: 0, h: 0 }
    var view = DP.state.viewport
    var left = (Math.min(m.startX, m.curX) - box.rect.left - view.x) / view.z
    var top = (Math.min(m.startY, m.curY) - box.rect.top - view.y) / view.z
    var right = (Math.max(m.startX, m.curX) - box.rect.left - view.x) / view.z
    var bottom = (Math.max(m.startY, m.curY) - box.rect.top - view.y) / view.z
    return { x: left, y: top, w: right - left, h: bottom - top }
  }

  function startMarquee(event) {
    DP.state.marquee = {
      startX: event.clientX,
      startY: event.clientY,
      curX: event.clientX,
      curY: event.clientY,
      base: event.shiftKey ? normalizeSelection(selectionState()) : [],
      moved: false,
      ids: []
    }
    updateMarquee()
  }

  function updateMarquee() {
    var m = DP.state.marquee
    var box = rootBox()
    if (!m || !box) return
    var el = marqueeEl()
    if (el) {
      el.style.left = (Math.min(m.startX, m.curX) - box.rect.left) + 'px'
      el.style.top = (Math.min(m.startY, m.curY) - box.rect.top) + 'px'
      el.style.width = Math.abs(m.curX - m.startX) + 'px'
      el.style.height = Math.abs(m.curY - m.startY) + 'px'
    }
    if (!m.moved) return
    var rect = marqueeWorldRect(m)
    var hits = []
    DP.visibleDefs().forEach(function (def) {
      var r = rectOf(def)
      var overlap = r.x < rect.x + rect.w && r.x + r.w > rect.x && r.y < rect.y + rect.h && r.y + r.h > rect.y
      if (overlap) hits.push(def.id)
    })
    m.ids = hits
    var preview = m.base.slice()
    hits.forEach(function (id) { if (preview.indexOf(id) < 0) preview.push(id) })
    paintSelection(preview, DP.state.selectedNode)
  }

  function endMarquee() {
    var m = DP.state.marquee
    DP.state.marquee = null
    var box = rootBox()
    if (box) {
      var el = box.root.querySelector('.cv-marquee')
      if (el) el.remove()
    }
    if (!m) return
    if (!m.moved) {
      // 空白处单击等价于取消选择，不覆盖“平移”的手感。
      DP.clearCanvasSelection()
      if (DP.hideConfig) DP.hideConfig()
      DP.render()
      return
    }
    var final = m.base.slice()
    m.ids.forEach(function (id) { if (final.indexOf(id) < 0) final.push(id) })
    DP.setCanvasSelection(final, final[final.length - 1] || '')
    DP.render()
    if (DP.renderConfig) DP.renderConfig(DP.state.detail)
  }

  /** 读取某节点的已存配置值：configs 里是 `configs[nodeId][nodeId][key]`。 */
  function nodeConfigValue(nodeId, key) {
    var all = DP.state.configs || {}
    var value = ((all[nodeId] && all[nodeId][nodeId]) || {})[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function videoModelField() {
    var current = nodeConfigValue('video', 'videoModel')
    return DP.renderModelSelect({
      node: 'video',
      key: 'videoModel',
      kind: 'video',
      value: current,
      title: DP.t('canvas.fieldVideoModel') + ' · ' + DP.modelInheritText('video', current)
    })
  }

  /** 视频分辨率默认：创作设置 videoResolution，缺省 720p；节点未选时也显示这个值，界面不出现“未设置”。 */
  DP.videoResolutionDefault = function () {
    var settings = (DP.state.data && DP.state.data.settings) || {}
    return settings.videoResolution === '1080p' ? '1080p' : '720p'
  }

  /** 节点实际使用的分辨率：已存配置 → 创作默认；下拉永远有值，用户能直接看见本次档位。 */
  function videoResolutionValue() {
    var stored = nodeConfigValue('video', 'resolution')
    if (stored === '720p' || stored === '1080p') return stored
    return DP.videoResolutionDefault()
  }

  function videoResolutionField() {
    var value = videoResolutionValue()
    return '<select data-node-config="video" data-key="resolution" title="' + DP.esc(DP.t('canvas.fieldResolution')) + '">' +
      '<option value="720p"' + (value === '720p' ? ' selected' : '') + '>720P</option>' +
      '<option value="1080p"' + (value === '1080p' ? ' selected' : '') + '>1080P</option>' +
      '</select>'
  }

  function superResolutionField() {
    var on = nodeConfigValue('video', 'superResolution') === 'on'
    return '<select data-node-config="video" data-key="superResolution" title="' + DP.esc(DP.t('canvas.fieldSuperResolution')) + '">' +
      '<option value=""' + (on ? '' : ' selected') + '>' + DP.t('canvas.superResolutionOff') + '</option>' +
      '<option value="on"' + (on ? ' selected' : '') + '>' + DP.t('canvas.superResolutionOn') + '</option>' +
      '</select>'
  }

  /** 节点状态：有产物即就绪，否则按阶段状态；失败/进行中优先。 */
  function nodeStatusOf(def, project) {
    var id = def.id
    var extension = DP.NODE_STATUSES && DP.NODE_STATUSES[id]
    if (typeof extension === 'function') {
      try {
        var value = extension(project)
        if (typeof value === 'string') return value
        if (value && typeof value === 'object' && typeof value.status === 'string') return value.status
      } catch (error) {
        DP.setMessage('error', error && error.message ? error.message : String(error))
      }
      return 'pending'
    }
    var episodes = project.episodes || []
    if (id === 'upload') return readyIf(Boolean(project.bible), statusOf(project, 'ingest'))
    if (id === 'style') return project.bible ? 'done' : 'pending'
    if (id === 'screenplay') return readyIf(episodes.length > 0, statusOf(project, 'episodes'))
    if (id === 'script') {
      return readyIf(beatRowsOf(project).length > 0,
        combineStatus([statusOf(project, 'episodes')].concat(episodeStatuses(project, 'story'), episodeStatuses(project, 'script'))))
    }
    if (id === 'storyboard') {
      return readyIf(framesOf(project).length > 0,
        combineStatus([statusOf(project, 'prompts')].concat(episodeStatuses(project, 'script'), episodeStatuses(project, 'media'))))
    }
    if (id === 'image') {
      return readyIf(portraitsOf(project).length + sceneImagesOf(project).length + framesOf(project).length > 0,
        statusOf(project, 'plan'))
    }
    if (id === 'video') {
      return readyIf(videosOf(project).length > 0,
        combineStatus([statusOf(project, 'media')].concat(episodeStatuses(project, 'media'))))
    }
    if (id === 'audio') {
      return readyIf(audiosOf(project).length > 0,
        combineStatus([statusOf(project, 'media')].concat(episodeStatuses(project, 'media'))))
    }
    if (id === 'compose') {
      var finals = episodes.filter(function (episode) { return episode.finalFile }).length
      return readyIf(finals > 0, combineStatus([statusOf(project, 'compose')].concat(episodeStatuses(project, 'compose'))))
    }
    return 'pending'
  }

  /** 角标：与节点体同一套状态，失败时角标变红并把失败原因挂在 title 上。 */
  function badgeOf(def, project) {
    if (def.id === 'style') return { text: '', tone: '' }
    if (DP.NODE_EXTENSIONS && DP.NODE_EXTENSIONS[def.id]) {
      var extension = DP.NODE_STATUSES && DP.NODE_STATUSES[def.id]
      if (typeof extension !== 'function') return { text: '', tone: '' }
      try {
        var custom = extension(project)
        if (custom && typeof custom === 'object') {
          return {
            text: custom.text == null ? '' : String(custom.text),
            tone: typeof custom.tone === 'string' ? custom.tone : '',
            title: custom.title == null ? '' : String(custom.title)
          }
        }
      } catch (error) {
        return { text: '', tone: '' }
      }
    }
    var status = nodeStatusOf(def, project)
    var empty = status === 'pending'
    var tone = empty ? 'is-empty' : status === 'done' ? 'is-done' : status === 'failed' ? 'is-failed'
      : status === 'running' ? 'is-running' : 'is-idle'
    return {
      text: stateTextOf(status, empty),
      tone: tone,
      title: status === 'failed' ? failureReason() : ''
    }
  }

  /** 多选数量提示：只在真正多选时出现，单击单个节点不打扰。 */
  function selectionBarHtml() {
    var ids = normalizeSelection(selectionState())
    if (ids.length < 2) return ''
    return '<div class="cv-selbar" role="status">' +
      '<span class="cv-selbar-count">' + DP.esc(DP.t('canvas.selectionCount', { count: ids.length })) + '</span>' +
      '<span class="cv-selbar-hint">' + DP.esc(DP.t('canvas.selectionEsc')) + '</span>' +
      '<button class="cv-selbar-clear" data-act="clear-selection">' + DP.esc(DP.t('canvas.clearSelection')) + '</button>' +
      '</div>'
  }

  var SHORTCUT_ROWS = [
    ['canvas.shortcutUndo', 'Ctrl/⌘ + Z'],
    ['canvas.shortcutRedo', 'Ctrl/⌘ + ⇧Z'],
    ['canvas.shortcutMulti', 'Ctrl/⌘ + Click'],
    ['canvas.shortcutBox', 'Shift + Drag'],
    ['canvas.shortcutSelectAll', 'Ctrl/⌘ + A'],
    ['canvas.shortcutCopy', 'Ctrl/⌘ + C'],
    ['canvas.shortcutPaste', 'Ctrl/⌘ + V'],
    ['canvas.shortcutDelete', 'Delete'],
    ['canvas.shortcutFit', 'F'],
    ['canvas.shortcutZoomReset', '0'],
    ['canvas.shortcutZoom', '+ / −'],
    ['canvas.shortcutEscape', 'Esc']
  ]

  function shortcutsHtml() {
    if (!DP.state.shortcutHelp) return ''
    var rows = SHORTCUT_ROWS.map(function (row) {
      return '<div class="cv-shortcut-row"><span>' + DP.esc(DP.t(row[0])) + '</span><kbd>' + DP.esc(row[1]) + '</kbd></div>'
    }).join('')
    return '<div class="cv-shortcuts" role="dialog" aria-label="' + DP.esc(DP.t('canvas.shortcutTitle')) + '">' +
      '<div class="cv-shortcuts-head"><strong>' + DP.esc(DP.t('canvas.shortcutTitle')) + '</strong>' +
      '<button class="cv-shortcuts-close" data-act="toggle-shortcuts" title="' + DP.esc(DP.t('action.cancel')) + '">×</button></div>' +
      rows +
      '<div class="cv-shortcuts-foot">' + DP.esc(DP.t('canvas.shortcutFoot')) + '</div>' +
      '</div>'
  }

  DP.renderCanvas = function (project) {
    if (DP.loadMediaModels) DP.loadMediaModels()
    var visible = DP.visibleDefs()
    var nodes = visible.map(function (def) {
      return nodeHtml(def, project)
    }).join('')
    var addItems = DP.NODE_DEFS.map(function (def) {
      return '<button class="cv-add-item" data-act="add-node" data-node="' + DP.esc(def.id) + '">' +
        '<span class="icon">' + DP.ICONS[def.icon] + '</span><span>' + DP.esc(DP.t(def.titleKey)) + '</span></button>'
    }).join('')
    return '<div class="cv-root' + (DP.state.boxSelect ? ' box-select' : '') + '" id="cv-root">' +
      '<div class="cv-viewport" id="cv-viewport">' +
      '<div class="cv-world" id="cv-world">' +
      '<svg class="cv-edges" id="cv-edges" width="' + WORLD_W + '" height="' + WORLD_H + '"></svg>' +
      nodes + '</div></div>' +
      '<div class="cv-toolbar">' +
      '<button class="tool" data-act="asset-library" title="' + DP.esc(DP.t('canvas.assetLibrary')) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="6" height="16" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg></button>' +
      '<button class="tool primary" data-act="toggle-add"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>' + DP.t('canvas.addNode') + '</button>' +
      '<span class="divider"></span>' +
      '<button class="tool" data-act="zoom-in" title="' + DP.esc(DP.t('canvas.zoomIn')) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/></svg></button>' +
      '<button class="tool" data-act="zoom-out" title="' + DP.esc(DP.t('canvas.zoomOut')) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/></svg></button>' +
      '<button class="tool" data-act="fit" title="' + DP.esc(DP.t('canvas.fit')) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>' +
      '<span class="divider"></span>' +
      '<button class="tool" data-act="toggle-lock" title="' + DP.esc(DP.t(DP.state.locked ? 'canvas.unlock' : 'canvas.lock')) + '">' +
      (DP.state.locked
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7-2"/></svg>') + '</button>' +
      '<button class="tool danger" data-act="organize" title="' + DP.esc(DP.t('canvas.resetLayout')) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M4 12h16M4 17h10"/></svg></button>' +
      '<span class="divider"></span>' +
      '<button class="tool" data-act="canvas-undo" title="' + DP.esc(DP.t('canvas.undoHint')) + '"' + (DP.canvasCanUndo() ? '' : ' disabled') +
      '><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7 4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 6 6"/></svg></button>' +
      '<button class="tool" data-act="canvas-redo" title="' + DP.esc(DP.t('canvas.redoHint')) + '"' + (DP.canvasCanRedo() ? '' : ' disabled') +
      '><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 7 5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0-6 6"/></svg></button>' +
      '<button class="tool' + (DP.state.boxSelect ? ' is-on' : '') + '" data-act="toggle-box-select" title="' + DP.esc(DP.t(DP.state.boxSelect ? 'canvas.boxSelectOn' : 'canvas.boxSelectOff')) +
      '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="3 2"><rect x="3" y="3" width="18" height="18" rx="2"/></svg></button>' +
      '<button class="tool' + (DP.state.shortcutHelp ? ' is-on' : '') + '" data-act="toggle-shortcuts" title="' + DP.esc(DP.t('canvas.shortcuts')) +
      '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg></button>' +
      '</div>' +
      (DP.state.addPanel ? '<div class="cv-add"><h4>' + DP.t('canvas.addOrLocate') + '</h4><div class="cv-add-grid">' + addItems + '</div></div>' : '') +
      '<div class="cv-minimap" id="cv-minimap"></div>' +
      '<div class="cv-zoombar"><button data-act="zoom-out" title="' + DP.esc(DP.t('canvas.zoomOut')) + '">−</button><button class="cv-zoom-pct" data-act="fit" title="' + DP.esc(DP.t('canvas.fit')) + '">100%</button><button data-act="zoom-in" title="' + DP.esc(DP.t('canvas.zoomIn')) + '">+</button></div>' +
      selectionBarHtml() +
      shortcutsHtml() +
      (visible.length === 0 ? '<div class="cv-empty-hint">' + DP.t('canvas.emptyHint') + '</div>' : '') +
      '</div>'
  }

  DP.applyViewport = function () {
    var viewport = document.getElementById('cv-viewport')
    if (!viewport) return
    viewport.style.transform = 'translate(' + DP.state.viewport.x + 'px,' + DP.state.viewport.y + 'px) scale(' + DP.state.viewport.z + ')'
    var pct = document.querySelector('.cv-zoom-pct')
    if (pct) pct.textContent = Math.round(DP.state.viewport.z * 100) + '%'
    drawMinimap()
  }

  function rectOf(def) {
    var pos = DP.nodePos(def)
    var size = nodeSizeOf(def)
    return { x: pos.x, y: pos.y, w: size.w, h: size.h }
  }

  DP.drawEdges = function () {
    var svg = document.getElementById('cv-edges')
    if (!svg) return
    var paths = DP.EDGES.map(function (pair) {
      var from = DP.NODE_MAP[pair[0]]
      var to = DP.NODE_MAP[pair[1]]
      if (!from || !to) return ''
      if (!DP.state.positions[from.id] || !DP.state.positions[to.id]) return ''
      var a = rectOf(from)
      var b = rectOf(to)
      var x1 = a.x + a.w
      var y1 = a.y + a.h / 2
      var x2 = b.x
      var y2 = b.y + b.h / 2
      var dx = Math.max(60, Math.abs(x2 - x1) * 0.45)
      var d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2
      var active = DP.isNodeSelected(pair[0]) || DP.isNodeSelected(pair[1])
      var dotClass = 'cv-port' + (active ? ' active' : '')
      return '<path class="cv-edge' + (active ? ' active' : '') + '" d="' + d + '"></path>' +
        '<circle class="' + dotClass + '" cx="' + x1 + '" cy="' + y1 + '" r="4"></circle>' +
        '<circle class="' + dotClass + '" cx="' + x2 + '" cy="' + y2 + '" r="4"></circle>'
    }).join('')
    svg.innerHTML = paths
  }

  function minimapRect() {
    var scale = Math.min(MINI_W / WORLD_W, MINI_H / WORLD_H)
    return { scale: scale, dx: (MINI_W - WORLD_W * scale) / 2, dy: (MINI_H - WORLD_H * scale) / 2 }
  }

  function drawMinimap() {
    var box = document.getElementById('cv-minimap')
    if (!box) return
    var map = minimapRect()
    var html = ''
    DP.visibleDefs().forEach(function (def) {
      var rect = rectOf(def)
      html += '<div class="cv-mini-node" style="left:' + (map.dx + rect.x * map.scale) + 'px;top:' + (map.dy + rect.y * map.scale) + 'px;width:' + (rect.w * map.scale) + 'px;height:' + (rect.h * map.scale) + 'px"></div>'
    })
    var root = document.getElementById('cv-root')
    if (root) {
      var z = DP.state.viewport.z || 1
      var visibleX = -DP.state.viewport.x / z
      var visibleY = -DP.state.viewport.y / z
      html += '<div class="cv-mini-view" style="left:' + (map.dx + visibleX * map.scale) + 'px;top:' + (map.dy + visibleY * map.scale) + 'px;width:' + (root.clientWidth / z * map.scale) + 'px;height:' + (root.clientHeight / z * map.scale) + 'px"></div>'
    }
    box.innerHTML = html
  }

  DP.fitView = function () {
    var root = document.getElementById('cv-root')
    if (!root || root.clientWidth === 0) return
    var defs = DP.visibleDefs()
    if (defs.length === 0) {
      DP.state.viewport = { x: 40, y: 80, z: 0.8 }
      DP.applyViewport()
      return
    }
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    defs.forEach(function (def) {
      var rect = rectOf(def)
      minX = Math.min(minX, rect.x)
      minY = Math.min(minY, rect.y)
      maxX = Math.max(maxX, rect.x + rect.w)
      maxY = Math.max(maxY, rect.y + rect.h)
    })
    var padding = 64
    var width = maxX - minX
    var height = maxY - minY
    var z = Math.min((root.clientWidth - padding * 2) / width, (root.clientHeight - padding * 2) / height, 1.05)
    z = Math.max(0.7, Math.min(1.6, z))
    DP.state.viewport = {
      x: (root.clientWidth - width * z) / 2 - minX * z,
      y: (root.clientHeight - height * z) / 2 - minY * z,
      z: z
    }
    DP.applyViewport()
  }

  DP.zoomBy = function (factor, clientX, clientY) {
    var root = document.getElementById('cv-root')
    if (!root) return
    var viewport = DP.state.viewport
    var next = Math.max(0.2, Math.min(2.2, viewport.z * factor))
    var rect = root.getBoundingClientRect()
    var px = clientX == null ? rect.width / 2 : clientX - rect.left
    var py = clientY == null ? rect.height / 2 : clientY - rect.top
    var worldX = (px - viewport.x) / viewport.z
    var worldY = (py - viewport.y) / viewport.z
    DP.state.viewport = { x: px - worldX * next, y: py - worldY * next, z: next }
    DP.applyViewport()
  }

  /** 缩放到指定比例，保持视口中心的世界坐标不动（0 → 100%）。 */
  DP.setZoom = function (value) {
    var root = document.getElementById('cv-root')
    if (!root) return
    var viewport = DP.state.viewport
    var next = Math.max(0.2, Math.min(2.2, Number(value) || 1))
    var px = root.clientWidth / 2
    var py = root.clientHeight / 2
    var worldX = (px - viewport.x) / viewport.z
    var worldY = (py - viewport.y) / viewport.z
    DP.state.viewport = { x: px - worldX * next, y: py - worldY * next, z: next }
    DP.applyViewport()
  }

  DP.centerNode = function (id) {
    var def = DP.NODE_MAP[id]
    var root = document.getElementById('cv-root')
    if (!def || !root) return
    var rect = rectOf(def)
    var z = Math.max(0.9, DP.state.viewport.z)
    DP.state.viewport = {
      x: root.clientWidth / 2 - (rect.x + rect.w / 2) * z,
      y: root.clientHeight / 2 - (rect.y + rect.h / 2) * z,
      z: z
    }
    DP.setCanvasSelection([id], id)
    DP.applyViewport()
    DP.renderConfig(DP.state.detail)
  }

  DP.renderCanvasAfter = function () {
    if (!DP.projectOf()) return
    DP.applyViewport()
    DP.drawEdges()
    drawMinimap()
    if (DP.state.fittedFor !== DP.state.currentId) {
      var root = document.getElementById('cv-root')
      if (root && root.clientWidth > 0) {
        DP.state.fittedFor = DP.state.currentId
        DP.fitView()
      }
    }
    bindRoot()
  }

  function bindRoot() {
    var root = document.getElementById('cv-root')
    if (!root) return
    root.addEventListener('wheel', function (event) {
      event.preventDefault()
      DP.zoomBy(event.deltaY < 0 ? 1.08 : 0.92, event.clientX, event.clientY)
    }, { passive: false })
    root.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return
      if (event.target.closest('[data-act]')) return
      var node = event.target.closest('[data-node]')
      if (node) {
        if (event.target.closest('button,input,textarea,select,a,label')) return
        if (DP.state.locked) return
        var id = node.getAttribute('data-node')
        if (!DP.NODE_MAP[id]) return
        // ⌘/Ctrl + 点击切换选中，不启动拖动（与桌面画布一致）。
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault()
          DP.toggleCanvasSelection(id)
          return
        }
        var current = normalizeSelection(selectionState())
        var ids = current.indexOf(id) >= 0 && current.length > 1 ? current.slice() : [id]
        DP.setCanvasSelection(ids, id)
        DP.renderConfig(DP.state.detail)
        // 记下每个待拖节点的起点：批量拖动按同一增量移动，相对位置不变。
        var origins = {}
        ids.forEach(function (nid) {
          var point = DP.state.positions[nid]
          if (point) origins[nid] = { x: point.x, y: point.y }
        })
        DP.state.drag = {
          ids: ids,
          origins: origins,
          before: clonePositions(DP.state.positions),
          startX: event.clientX,
          startY: event.clientY,
          moved: false
        }
        ids.forEach(function (nid) {
          var target = nodeByDomId(nid)
          if (target) target.classList.add('dragging')
        })
        return
      }
      // 框选优先于平移：Shift + 拖拽或工具栏框选模式；否则保持原有平移手感。
      if (event.shiftKey || DP.state.boxSelect) {
        event.preventDefault()
        startMarquee(event)
        return
      }
      if (selectionState().length || DP.state.selectedNode) {
        DP.clearCanvasSelection()
        if (DP.hideConfig) DP.hideConfig()
      }
      DP.state.pan = { startX: event.clientX, startY: event.clientY, x: DP.state.viewport.x, y: DP.state.viewport.y, moved: false }
      root.classList.add('panning')
    })
    var minimap = document.getElementById('cv-minimap')
    if (minimap) {
      minimap.addEventListener('pointerdown', function (event) {
        event.stopPropagation()
        var box = minimap.getBoundingClientRect()
        var map = minimapRect()
        var worldX = (event.clientX - box.left - map.dx) / map.scale
        var worldY = (event.clientY - box.top - map.dy) / map.scale
        var root2 = document.getElementById('cv-root')
        if (!root2) return
        DP.state.viewport = {
          x: root2.clientWidth / 2 - worldX * DP.state.viewport.z,
          y: root2.clientHeight / 2 - worldY * DP.state.viewport.z,
          z: DP.state.viewport.z
        }
        DP.applyViewport()
      })
    }
  }

  document.addEventListener('pointermove', function (event) {
    if (DP.state.marquee) {
      var marquee = DP.state.marquee
      if (Math.abs(event.clientX - marquee.startX) + Math.abs(event.clientY - marquee.startY) > 3) marquee.moved = true
      marquee.curX = event.clientX
      marquee.curY = event.clientY
      updateMarquee()
      return
    }
    if (DP.state.drag) {
      var drag = DP.state.drag
      var dx = (event.clientX - drag.startX) / DP.state.viewport.z
      var dy = (event.clientY - drag.startY) / DP.state.viewport.z
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true
      drag.ids.forEach(function (id) {
        var origin = drag.origins[id]
        if (!origin) return
        var next = { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) }
        DP.state.positions[id] = next
        var node = nodeByDomId(id)
        if (node) {
          node.style.left = next.x + 'px'
          node.style.top = next.y + 'px'
        }
      })
      DP.drawEdges()
      drawMinimap()
      return
    }
    if (DP.state.pan) {
      var pan = DP.state.pan
      var mx = event.clientX - pan.startX
      var my = event.clientY - pan.startY
      if (Math.abs(mx) + Math.abs(my) > 2) pan.moved = true
      DP.state.viewport = { x: pan.x + mx, y: pan.y + my, z: DP.state.viewport.z }
      DP.applyViewport()
    }
  })

  document.addEventListener('pointerup', function () {
    if (DP.state.marquee) {
      endMarquee()
      return
    }
    if (DP.state.drag) {
      var drag = DP.state.drag
      DP.state.drag = null
      drag.ids.forEach(function (id) {
        var node = nodeByDomId(id)
        if (node) node.classList.remove('dragging')
      })
      if (drag.moved) {
        DP.savePositions()
        DP.recordCanvasHistory(drag.before)
      }
      DP.render()
      return
    }
    if (DP.state.pan) {
      var pan = DP.state.pan
      DP.state.pan = null
      var root = document.getElementById('cv-root')
      if (root) root.classList.remove('panning')
      if (!pan.moved) {
        DP.clearCanvasSelection()
        DP.render()
      }
    }
  })

  // 合成分辨率按钮本身就是动作；额外记住选择，重绘后仍能高亮最近一次的分辨率。
  document.addEventListener('click', function (event) {
    var target = event.target
    var button = target && target.closest ? target.closest('[data-kind="compose"][data-resolution]') : null
    if (!button || button.disabled) return
    DP.state.composeResolution = button.getAttribute('data-resolution') || ''
    if (DP.render) DP.render()
  })

  DP.organize = function () {
    if (DP.state.locked) return
    // 只重排已在画布上的节点，不把没添加的节点塞回来。
    var before = clonePositions(DP.state.positions)
    DP.visibleDefs().forEach(function (def) {
      DP.state.positions[def.id] = { x: def.x, y: def.y }
    })
    DP.recordCanvasHistory(before)
    DP.savePositions()
    DP.state.fittedFor = ''
    DP.render()
  }

  /* ── 快捷键 ─────────────────────────────────────────────────
   * 输入框聚焦、资产库弹窗或非画布页签时不拦截，避免抢走原生按键行为。
   */
  function isTypingTarget(target) {
    if (!target) return false
    var tag = String(target.tagName || '').toUpperCase()
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    return target.isContentEditable === true
  }

  function canvasReady() {
    if (!DP.state.currentId) return false
    if (DP.state.projectTab !== 'canvas') return false
    if (DP.state.view === 'settings') return false
    return Boolean(document.getElementById('cv-root'))
  }

  document.addEventListener('keydown', function (event) {
    if (event.defaultPrevented) return
    if (event.altKey) return
    if (isTypingTarget(event.target)) return
    if (document.getElementById('drama-asset-modal')) return
    if (!canvasReady()) return
    var mod = event.metaKey || event.ctrlKey
    var key = String(event.key || '').toLowerCase()
    if (mod && key === 'z') {
      event.preventDefault()
      if (event.shiftKey) DP.canvasRedo()
      else DP.canvasUndo()
      return
    }
    if (mod && key === 'y') {
      event.preventDefault()
      DP.canvasRedo()
      return
    }
    if (mod && key === 'a') {
      event.preventDefault()
      DP.selectAllCanvasNodes()
      return
    }
    if (mod && key === 'c') {
      if (DP.copyCanvasSelection()) event.preventDefault()
      return
    }
    if (mod && key === 'v') {
      if (DP.pasteCanvasClipboard()) event.preventDefault()
      return
    }
    if (mod) return
    if (key === 'delete' || key === 'backspace') {
      if (DP.deleteCanvasSelection()) event.preventDefault()
      return
    }
    if (key === 'escape') {
      var hadHelp = DP.state.shortcutHelp
      DP.state.shortcutHelp = false
      DP.clearCanvasSelection()
      if (DP.hideConfig) DP.hideConfig()
      if (hadHelp) DP.render()
      return
    }
    if (key === 'f') {
      event.preventDefault()
      DP.fitView()
      return
    }
    if (key === '0') {
      event.preventDefault()
      DP.setZoom(1)
      return
    }
    if (key === '+' || key === '=') {
      event.preventDefault()
      DP.zoomBy(1.15)
      return
    }
    if (key === '-') {
      event.preventDefault()
      DP.zoomBy(0.87)
    }
  })
})()
