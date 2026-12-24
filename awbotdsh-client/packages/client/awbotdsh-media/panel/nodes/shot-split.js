/**
 * 「分镜拆排」节点：按集查看 beat 列表，做本地顺序 / 删除调整，并把结果写回服务器。
 *
 * 数据只读 `GET /api/drama/project?id=`（经 DP.api('/project?id=')），
 * 排序 / 删除先只改本地预览（未保存状态），点「保存顺序」后调用
 * `POST /api/drama/beats/reorder { projectId, episode, order, removed }`：
 * `order` 是保留 Beat 的原始序号排列，`removed` 是删除项；成功后服务器把 beat.index 从 1
 * 连续重编号，本节点随即重新读取项目刷新。重新生成仍走 `POST /api/drama/script`。
 * 不改 core/canvas/config/events。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'shot-split'
  var POLL_MS = 1500
  var POLL_LIMIT = 200

  // 节点私有状态：服务端快照 + 本集编辑预览 + 最近一次作业。
  var S = {
    projectId: '',
    loadedFor: '',
    loading: false,
    saving: false,
    error: '',
    saved: '',
    episodes: null,
    episode: 0,
    beats: null,
    // 本地删除的原始 beat 序号：order 里不出现，交给 removed 一起提交。
    removed: [],
    dirty: false,
    job: null,
    poller: null
  }

  function configValue() {
    var bag = ((DP.state.configs || {})[NODE] || {})[NODE] || {}
    return bag.episode === undefined || bag.episode === null ? '' : String(bag.episode)
  }

  function store(key, value) {
    if (DP.storeNodeConfig) {
      DP.storeNodeConfig(NODE, key, value)
      return
    }
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[NODE] || (configs[NODE] = {})
    bag[NODE] = bag[NODE] || {}
    bag[NODE][key] = value
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function errorText(value) {
    var text = value && value.message ? value.message : String(value || '')
    return DP.runtimeText ? DP.runtimeText(text) : text
  }

  function localBeatsOf(episode) {
    if (!episode || !Array.isArray(episode.beats)) return []
    return episode.beats.map(function (beat) {
      return {
        index: beat.index,
        title: beat.title || '',
        scene: beat.scene || '',
        durationSec: beat.durationSec,
        frameFile: beat.frameFile || '',
        videoFile: beat.videoFile || ''
      }
    })
  }

  function episodeOf(index) {
    var list = S.episodes || []
    for (var i = 0; i < list.length; i += 1) {
      if (Number(list[i].index) === Number(index)) return list[i]
    }
    return null
  }

  function selectEpisode(index, fromUser) {
    var episode = episodeOf(index)
    if (!episode) return
    S.episode = Number(episode.index)
    S.beats = localBeatsOf(episode)
    S.removed = []
    S.saved = ''
    S.dirty = false
    if (fromUser) store('episode', S.episode)
    render()
  }

  /** 读取项目快照；force 用于「刷新」、保存成功与作业完成后的重读。 */
  function load(force) {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project || S.loading) return Promise.resolve()
    if (!force && S.loadedFor === project.id) return Promise.resolve()
    if (S.projectId !== project.id) {
      S.projectId = project.id
      S.episodes = null
      S.episode = 0
      S.beats = null
      S.removed = []
      S.saved = ''
      S.dirty = false
      S.error = ''
      S.job = null
      S.loadedFor = ''
      stopPoll()
    }
    // 先占位，body 在渲染期调用本函数，占位可挡住重入。
    S.loadedFor = project.id
    S.loading = true
    S.error = ''
    return DP.api('/project?id=' + encodeURIComponent(project.id)).then(function (payload) {
      var detail = (payload && (payload.detail || payload.project)) || null
      S.loading = false
      S.episodes = detail && Array.isArray(detail.episodes) ? detail.episodes : []
      var wanted = Number(configValue()) || S.episode || 0
      var episode = episodeOf(wanted) || S.episodes[0] || null
      if (!episode) {
        S.episode = 0
        S.beats = null
        S.removed = []
        S.dirty = false
      } else {
        S.episode = Number(episode.index)
        S.beats = localBeatsOf(episode)
        // 服务端是唯一真相：重新读到的排序不再算未保存。
        S.removed = []
        S.dirty = false
      }
      render()
    }).catch(function (error) {
      S.loading = false
      // 保留 loadedFor，避免读失败后 body 每次渲染都自动重试；重试走「刷新」。
      S.loadedFor = project.id
      S.error = errorText(error)
      render()
    })
  }

  function ensure(project) {
    if (S.projectId !== project.id) {
      S.projectId = project.id
      S.episodes = null
      S.episode = 0
      S.beats = null
      S.removed = []
      S.saved = ''
      S.dirty = false
      S.error = ''
      S.job = null
      S.loadedFor = ''
      stopPoll()
    }
    if (!S.loadedFor && !S.loading) load(false)
  }

  function stopPoll() {
    if (S.poller) {
      S.poller.stop()
      S.poller = null
    }
  }

  /** 作业交给统一轮询：终态重新读取本集，失败原因留在节点里。 */
  function pollJob(jobId) {
    if (!S.job || S.job.id !== jobId) return
    S.poller = DP.pollJob(jobId, {
      delay: 800,
      interval: POLL_MS,
      slowInterval: 3000,
      maxAttempts: POLL_LIMIT,
      shouldStop: function () { return !S.job || S.job.id !== jobId },
      onTask: function (job) {
        var current = S.job
        if (!current || current.id !== jobId) return
        var progress = job.progress && job.progress.label ? String(job.progress.label) : ''
        var before = current.status + '|' + current.progress + '|' + current.error
        current.status = job.status || 'running'
        current.label = job.label || current.label
        current.progress = progress
        current.error = job.detail || ''
        if (current.status + '|' + current.progress + '|' + current.error !== before) render()
      },
      onDone: function () {
        // 完成或失败都重读一次：成功时拿到新 beats，失败时回到服务端现状。
        load(true)
      },
      onMissing: function () {
        if (!S.job || S.job.id !== jobId) return
        S.job.status = 'failed'
        S.job.error = DP.t('node.splitJobMissing')
        render()
      },
      onTimeout: function () {
        if (!S.job || S.job.id !== jobId) return
        S.job.status = 'failed'
        S.job.error = DP.t('node.splitJobTimeout')
        render()
      },
      onError: function (error) {
        if (!S.job || S.job.id !== jobId) return
        S.job.error = errorText(error)
        render()
      }
    })
  }

  function startPoll(jobId) {
    stopPoll()
    pollJob(jobId)
  }

  function moveBeat(index, delta) {
    if (!S.beats || S.saving) return
    var next = index + delta
    if (index < 0 || next < 0 || index >= S.beats.length || next >= S.beats.length) return
    var row = S.beats[index]
    S.beats[index] = S.beats[next]
    S.beats[next] = row
    S.dirty = true
    S.saved = ''
    render()
  }

  /** 删除先确认：保存后本集 Beat 会重新编号，但已生成的产物文件仍留在磁盘上。 */
  function removeBeat(index) {
    if (!S.beats || S.saving || index < 0 || index >= S.beats.length) return
    var row = S.beats[index]
    DP.confirm(DP.t('node.splitConfirmRemove', { beat: row.index }), { confirmLabel: DP.t('action.delete') }).then(function (yes) {
      if (!yes || !S.beats || S.saving) return
      var at = S.beats.indexOf(row)
      if (at < 0) return
      S.beats.splice(at, 1)
      if (S.removed.indexOf(row.index) < 0) S.removed.push(row.index)
      S.dirty = true
      S.saved = ''
      render()
    })
  }

  /**
   * 把本地排序 / 删除写回服务器：order 是保留 Beat 的原始序号排列，removed 是删除项。
   * 成功后服务端已把 beat.index 从 1 连续重编号，这里立即重读项目刷新。
   */
  function saveOrder() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) {
      S.error = DP.t('node.splitNeedProject')
      render()
      return Promise.resolve()
    }
    if (S.saving || !S.dirty) return Promise.resolve()
    if (!S.episode) {
      S.error = DP.t('node.splitNeedEpisode')
      render()
      return Promise.resolve()
    }
    var order = (S.beats || []).map(function (beat) { return beat.index })
    var removed = S.removed.slice()
    S.saving = true
    S.error = ''
    S.saved = ''
    render()
    return DP.api('/beats/reorder', {
      projectId: project.id,
      episode: S.episode,
      order: order,
      removed: removed
    }).then(function () {
      S.saving = false
      S.dirty = false
      S.removed = []
      S.saved = DP.t('node.splitSaved', { count: order.length })
      render()
      // 以服务端为准刷新：重编号后的 Beat 序号与其它集的统计都在这里对齐。
      return load(true)
    }).catch(function (error) {
      S.saving = false
      S.error = DP.t('node.splitSaveFailed', { error: errorText(error) })
      render()
    })
  }

  function confirmDiscard() {
    if (!S.dirty) return Promise.resolve(true)
    return DP.confirm(DP.t('node.splitConfirmDiscard'), { confirmLabel: DP.t('action.continue') })
  }

  function refresh() {
    return confirmDiscard().then(function (yes) {
      if (yes) return load(true)
      return null
    })
  }

  function regenerate() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project || !S.episode) {
      S.error = DP.t('node.splitNeedEpisode')
      render()
      return
    }
    DP.confirm(DP.t('node.splitConfirmRegen', { episode: S.episode }), { confirmLabel: DP.t('action.continue') }).then(function (yes) {
      if (!yes) return
      if (S.job && (S.job.status === 'running' || S.job.status === 'stopping')) return
      S.error = ''
      DP.api('/script', { projectId: project.id, episode: S.episode }).then(function (payload) {
        var job = payload && payload.job
        if (!job || !job.id) {
          S.error = DP.t('node.splitNoJob')
          render()
          return
        }
        S.job = { id: job.id, status: job.status || 'running', label: job.label || job.type || '', progress: '', error: '' }
        render()
        startPoll(job.id)
      }).catch(function (error) {
        S.error = errorText(error)
        render()
      })
    })
  }

  /** 跳到内置「分镜板」节点；未放置时按画布规则补一个位置。 */
  function goBoard() {
    var def = DP.NODE_MAP && DP.NODE_MAP.storyboard
    if (!def) {
      S.error = DP.t('node.splitNoBoard')
      render()
      return
    }
    DP.state.projectTab = 'canvas'
    DP.state.selectedNode = def.id
    if (!DP.state.positions[def.id] && DP.placeNode) {
      DP.state.positions[def.id] = DP.placeNode(def)
      if (DP.savePositions) DP.savePositions()
    }
    render()
    DP.state.fittedFor = DP.state.currentId
    if (DP.centerNode) DP.centerNode(def.id)
  }

  function jobLine() {
    var job = S.job
    if (!job) return ''
    var status = job.status || ''
    var text = status === 'stopping' ? DP.t('status.running') : DP.statusText(status)
    var detail = job.progress ? DP.runtimeText(job.progress) : ''
    var tone = status === 'failed' ? ' cv-hint-error' : ''
    var tail = job.error ? ' · ' + DP.runtimeText(job.error) : (detail ? ' · ' + detail : '')
    return '<div class="cv-hint' + tone + '" title="' + DP.esc(text + tail) + '">' + DP.esc(DP.t('node.splitJob', { status: text }) + tail) + '</div>'
  }

  function chip(label, done) {
    var state = done ? 'done' : 'pending'
    return '<span class="chip ' + state + '">' + DP.esc(label) + ' · ' + DP.esc(DP.statusText(state)) + '</span>'
  }

  function beatRow(beat, index, total) {
    var title = beat.title || DP.t('node.splitUntitled')
    var meta = [beat.scene, Number(beat.durationSec) > 0 ? DP.t('node.splitSeconds', { count: beat.durationSec }) : ''].filter(Boolean).join(' · ')
    var locked = S.saving ? ' disabled' : ''
    return '<div class="cv-list-row">' +
      '<span class="muted">#' + DP.esc(String(index + 1)) + '</span>' +
      '<div class="cv-min">' +
      '<div class="cv-truncate" title="' + DP.esc(title) + '">' + DP.esc(title) + '</div>' +
      '<div class="muted cv-truncate" title="' + DP.esc(meta) + '">' + DP.esc(meta || '—') + '</div>' +
      '<div class="chips" style="margin-top:2px">' + chip(DP.t('node.splitFrame'), Boolean(beat.frameFile)) + chip(DP.t('node.splitVideo'), Boolean(beat.videoFile)) + '</div>' +
      '</div>' +
      '<div style="display:flex;gap:2px">' +
      '<button class="btn small" data-act="node:shot-split:up" data-index="' + index + '"' + (index === 0 || S.saving ? ' disabled' : '') + ' title="' + DP.esc(DP.t('node.splitUp')) + '">↑</button>' +
      '<button class="btn small" data-act="node:shot-split:down" data-index="' + index + '"' + (index === total - 1 || S.saving ? ' disabled' : '') + ' title="' + DP.esc(DP.t('node.splitDown')) + '">↓</button>' +
      '<button class="btn small danger" data-act="node:shot-split:remove" data-index="' + index + '"' + locked + ' title="' + DP.esc(DP.t('node.splitRemove')) + '">✕</button>' +
      '</div>' +
      '</div>'
  }

  function body() {
    var project = DP.projectOf ? DP.projectOf() : null
    if (!project) return '<div class="cv-hint">' + DP.t('node.splitNeedProject') + '</div>'
    ensure(project)
    if (S.episodes === null) {
      if (S.error) {
        return '<div class="cv-hint cv-hint-error" title="' + DP.esc(S.error) + '">' + DP.esc(S.error) + '</div>' +
          '<div class="actions"><button class="btn small" data-act="node:shot-split:refresh">' + DP.t('node.splitRefresh') + '</button></div>'
      }
      return '<div class="cv-hint">' + DP.t('node.splitLoading') + '</div>'
    }
    if (S.episodes.length === 0) {
      return '<div class="cv-hint">' + DP.t('node.splitNoEpisodes') + '</div>' +
        '<div class="actions"><button class="btn small" data-act="episodes">' + DP.t('node.splitPlanEpisodes') + '</button></div>' +
        (S.error ? '<div class="cv-hint cv-hint-error">' + DP.esc(S.error) + '</div>' : '')
    }
    var options = S.episodes.map(function (episode) {
      var label = DP.t('node.splitEpisodeOption', { index: episode.index, title: episode.title || DP.t('node.splitUntitled') })
      return '<option value="' + DP.esc(String(episode.index)) + '"' + (Number(episode.index) === Number(S.episode) ? ' selected' : '') + '>' +
        DP.esc(label) + '</option>'
    }).join('')
    var beats = S.beats || []
    var running = S.job && (S.job.status === 'running' || S.job.status === 'stopping')
    var rows = beats.map(function (beat, index) { return beatRow(beat, index, beats.length) }).join('') ||
      '<div class="cv-hint">' + DP.t('node.splitNoBeats') + '</div>'
    var dirtyHint = S.dirty ? '<span class="chip running">' + DP.t('node.splitUnsaved') + '</span>' : ''
    var savingHint = S.saving ? '<span class="chip running">' + DP.t('node.splitSaving') + '</span>' : ''
    var savedHint = !S.dirty && !S.saving && S.saved ? '<span class="chip done">' + DP.esc(S.saved) + '</span>' : ''
    return '<div class="cv-row">' +
      '<select data-split-episode ' + (running || S.saving ? ' disabled' : '') + ' style="min-width:0;flex:1">' + options + '</select>' +
      '<button class="btn small" data-act="node:shot-split:refresh"' + (S.loading ? ' disabled' : '') + '>' + DP.t('node.splitRefresh') + '</button>' +
      '</div>' +
      '<div class="line"><span>' + DP.esc(DP.t('node.splitCount', { count: beats.length })) + '</span>' + dirtyHint + savingHint + savedHint + '</div>' +
      '<div class="cv-hint" title="' + DP.esc(DP.t('node.splitLocalHint')) + '">' + DP.t('node.splitLocalHint') + '</div>' +
      '<div class="cv-scroll">' + rows + '</div>' +
      '<div class="actions">' +
      '<button class="btn small primary" data-act="node:shot-split:save"' + (S.dirty && !S.saving ? '' : ' disabled') + ' title="' +
      DP.esc(DP.t(S.dirty ? 'node.splitSaveHint' : 'node.splitSaveIdle')) + '">' +
      DP.esc(DP.t(S.saving ? 'node.splitSaving' : 'node.splitSaveOrder')) + '</button>' +
      '<button class="btn small" data-act="node:shot-split:regen"' + (running ? ' disabled' : '') + '>' + DP.t('node.splitRegen') + '</button>' +
      '<button class="btn small" data-act="node:shot-split:board">' + DP.t('node.splitBoard') + '</button>' +
      '</div>' +
      jobLine() +
      (S.error ? '<div class="cv-hint cv-hint-error" title="' + DP.esc(S.error) + '">' + DP.esc(S.error) + '</div>' : '')
  }

  if (DP.app) {
    DP.app.addEventListener('change', function (event) {
      var select = event.target && event.target.closest ? event.target.closest('[data-split-episode]') : null
      if (!select) return
      var index = Number(select.value)
      if (!isFinite(index) || !episodeOf(index)) return
      // 切集等于放弃本集的本地预览，先确认；取消时重绘还原下拉框。
      confirmDiscard().then(function (yes) {
        if (!yes) { render(); return }
        selectEpisode(index, true)
      })
    })
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.shotSplit',
      icon: NODE,
      x: 900,
      y: 900,
      w: 620,
      h: 560,
      surface: 'panel',
      order: 95
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1"/><rect x="3" y="12" width="12" height="4" rx="1"/><rect x="3" y="19" width="7" height="2" rx="1"/></svg>',
    body: body,
    fields: [],
    actions: {
      refresh: refresh,
      save: saveOrder,
      regen: regenerate,
      board: goBoard,
      up: function (button) { moveBeat(Number(button && button.getAttribute('data-index')), -1) },
      down: function (button) { moveBeat(Number(button && button.getAttribute('data-index')), 1) },
      remove: function (button) { removeBeat(Number(button && button.getAttribute('data-index'))) }
    },
    locales: {
      zh: {
        'node.shotSplit': '分镜拆排',
        'node.splitNeedProject': '先选择一个项目',
        'node.splitLoading': '读取集与 beat…',
        'node.splitNoEpisodes': '先规划分集',
        'node.splitPlanEpisodes': '规划分集',
        'node.splitEpisodeOption': '第 {index} 集 · {title}',
        'node.splitCount': '本集 {count} 个 beat',
        'node.splitNoBeats': '本集还没有分镜，可重新生成本集分镜',
        'node.splitUntitled': '（无标题）',
        'node.splitSeconds': '{count} 秒',
        'node.splitFrame': '首帧',
        'node.splitVideo': '视频',
        'node.splitUp': '上移',
        'node.splitDown': '下移',
        'node.splitRemove': '删除',
        'node.splitLocalHint': '上移 / 下移 / 删除只改本地预览；点「保存顺序」写回服务器并重新编号',
        'node.splitUnsaved': '未保存',
        'node.splitSaving': '保存中…',
        'node.splitSaved': '已保存 {count} 个 Beat',
        'node.splitSaveOrder': '保存顺序',
        'node.splitSaveHint': '把当前顺序与删除写回本集，Beat 序号将从 1 连续重编号',
        'node.splitSaveIdle': '没有未保存的改动',
        'node.splitSaveFailed': '保存失败：{error}',
        'node.splitConfirmRemove': '删除第 {beat} 个 Beat？保存后本集 Beat 会重新编号，已生成的产物文件仍保留在磁盘。',
        'node.splitRefresh': '刷新',
        'node.splitRegen': '重新生成本集分镜',
        'node.splitBoard': '查看分镜板',
        'node.splitJob': '任务：{status}',
        'node.splitNoJob': '重新生成没有返回 job',
        'node.splitJobMissing': '任务已不存在',
        'node.splitJobTimeout': '任务状态轮询超时，请刷新确认',
        'node.splitNeedEpisode': '先选择一集',
        'node.splitConfirmRegen': '重新生成第 {episode} 集分镜会覆盖服务器上的本集剧本，继续？',
        'node.splitConfirmDiscard': '刷新会丢弃未保存的排序 / 删除改动，继续？',
        'node.splitNoBoard': '当前画布没有「分镜板」节点'
      },
      en: {
        'node.shotSplit': 'Shot split',
        'node.splitNeedProject': 'Select a project first',
        'node.splitLoading': 'Loading episodes and beats…',
        'node.splitNoEpisodes': 'Plan episodes first',
        'node.splitPlanEpisodes': 'Plan episodes',
        'node.splitEpisodeOption': 'Episode {index} · {title}',
        'node.splitCount': '{count} beats in this episode',
        'node.splitNoBeats': 'No beats yet — regenerate this episode',
        'node.splitUntitled': '(untitled)',
        'node.splitSeconds': '{count}s',
        'node.splitFrame': 'Frame',
        'node.splitVideo': 'Video',
        'node.splitUp': 'Move up',
        'node.splitDown': 'Move down',
        'node.splitRemove': 'Remove',
        'node.splitLocalHint': 'Move / remove only edits the local preview; click Save order to write back and renumber',
        'node.splitUnsaved': 'Unsaved',
        'node.splitSaving': 'Saving…',
        'node.splitSaved': 'Saved {count} beats',
        'node.splitSaveOrder': 'Save order',
        'node.splitSaveHint': 'Write the current order and removals to this episode; beats are renumbered from 1',
        'node.splitSaveIdle': 'No unsaved changes',
        'node.splitSaveFailed': 'Save failed: {error}',
        'node.splitConfirmRemove': 'Remove beat {beat}? Saving renumbers this episode; generated files stay on disk.',
        'node.splitRefresh': 'Refresh',
        'node.splitRegen': 'Regenerate episode',
        'node.splitBoard': 'View storyboard',
        'node.splitJob': 'Job: {status}',
        'node.splitNoJob': 'Regenerate returned no job',
        'node.splitJobMissing': 'Job no longer exists',
        'node.splitJobTimeout': 'Job polling timed out — refresh to confirm',
        'node.splitNeedEpisode': 'Select an episode first',
        'node.splitConfirmRegen': 'Regenerating episode {episode} overwrites its script on the server. Continue?',
        'node.splitConfirmDiscard': 'Refresh will discard unsaved reorder / delete changes. Continue?',
        'node.splitNoBoard': 'This canvas has no Storyboard node'
      }
    }
  })
})()
