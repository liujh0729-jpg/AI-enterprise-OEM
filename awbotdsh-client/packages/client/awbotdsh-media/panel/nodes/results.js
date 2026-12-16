/**
 * 「结果库」节点——按 Group 主选 Artifact 汇总项目产物，素材只做上传入口。
 *
 * 主来源：规范前缀 `GET /api/creation/v1/projects/{id}/artifacts`（ArtifactStore/ArtifactGroup：
 * 分组、主选、版本、像素/时长、项目相对路径与同源 URL）。游标分页，`nextCursor` 非空时显示
 * 「加载更多」。项目摘要仍读 `GET /api/drama/project?id=`。
 * 兼容回退：v1 未就绪（404/405）或没有任何产物时，退回旧 `GET /api/drama/assets?id=` 的
 * `artifacts` / `media` 分组，并在状态行明确标注来源，旧行只读。
 * 用户素材（上传件/参考图）不进产物列表，只在兼容模式的概要里计数。
 * 写操作只有外链、同步两个已有接口；预览走 `/drama-media/<projectId>/<relative>`。
 * 节点由 `nodes-index` 按服务端清单加载，缺少注册框架时安全退出。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE = 'results'
  /** 产物槽位；与契约 `ArtifactSlot` 一致。 */
  var SLOTS = ['firstFrame', 'video', 'audio', 'music', 'thumbnail', 'export']
  /** 无产物分组时的旧 media 分组。 */
  var LEGACY_TYPES = ['frames', 'videos', 'audios', 'finals', 'enhanced']
  /** 旧筛选项 → 新槽位，保留用户上次的选择。 */
  var LEGACY_FILTER = { frames: 'firstFrame', videos: 'video', audios: 'audio' }
  var VIDEO_EXT = ['mp4', 'mov', 'webm', 'mkv', 'm4v']
  var AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg']
  var IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif']
  /** 一页的条数；服务端上限内，超出由服务端截断。 */
  var PAGE_LIMIT = 60

  function nodeState() {
    var state = DP.state || (DP.state = {})
    var current = state.results
    if (!current || typeof current !== 'object') {
      current = state.results = {
        loadedFor: '',
        loading: false,
        pending: null,
        error: null,
        detail: null,
        artifacts: null,
        legacy: null,
        source: '',
        selected: '',
        linking: '',
        syncing: false,
        filter: '',
        loadingMore: false
      }
    }
    return current
  }

  /** 配置层字段（本节点不注册可编辑字段，只用它记住上次的筛选项）。 */
  function configValue(key) {
    var configs = DP.state.configs || {}
    var bag = configs[NODE] || {}
    var values = bag[NODE] || {}
    var value = values[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function storeConfig(key, value) {
    if (typeof DP.storeNodeConfig === 'function') {
      DP.storeNodeConfig(NODE, key, value)
      return
    }
    // 配置层缺席时只保留本地状态，不自己发 /configs。
    var configs = DP.state.configs || (DP.state.configs = {})
    var bag = configs[NODE] || (configs[NODE] = {})
    var values = bag[NODE] || (bag[NODE] = {})
    values[key] = value
  }

  function render() {
    if (typeof DP.render === 'function') DP.render()
  }

  function currentProject() {
    if (typeof DP.projectOf === 'function') return DP.projectOf()
    return (DP.state.detail && DP.state.detail.detail) || null
  }

  /**
   * 失败文案：先按契约错误码给可操作提示，再退回服务端消息并脱敏。
   * 兼容旧接口的纯文案错误（没有 status/code）。
   */
  function apiErrorText(error) {
    var status = Number(error && error.status ? error.status : error && error.status === 0 ? 0 : NaN)
    var code = String((error && error.code) || '')
    if (code === 'NOT_FOUND' || status === 404) return DP.t('node.results.errorNotFound')
    if (code === 'FORBIDDEN' || status === 403) return DP.t('node.results.errorForbidden')
    if (code === 'INVALID_REQUEST' || code === 'INVALID_ID' || status === 400) return DP.t('node.results.errorInvalid')
    if (code === 'CONFLICT' || status === 409) return DP.t('node.results.errorConflict')
    var text = String(error && error.message ? error.message : error || '')
    var retryable = error && error.retryable === true
    return DP.runtimeText(text) + (retryable ? ' ' + DP.t('node.results.errorRetryable') : '')
  }

  /** 当前模式的筛选项：产物模式按槽位，兼容模式按旧 media 类型。 */
  function filterKeys(compat) {
    return ['all'].concat(compat ? LEGACY_TYPES : SLOTS.concat(['ungrouped']))
  }

  function filterOf(state, compat) {
    var stored = state.filter || configValue('filter')
    if (LEGACY_FILTER[stored]) stored = LEGACY_FILTER[stored]
    return filterKeys(compat).indexOf(stored) >= 0 ? stored : 'all'
  }

  /* ── v1 产物视图 ─────────────────────────────────────── */

  /** 产物行标题用的文件名；只取项目相对路径的最后一段。 */
  function nameOf(relative, fallback) {
    var name = String(relative || '').split('/').pop()
    return name || fallback || ''
  }

  /**
   * 来源摘要：优先 `provenance` 对象，其次行上的扁平字段。
   * 只读字符串，DTO 缺字段时返回空对象，不伪造来源。
   */
  function provenanceOf(row) {
    var source = row && row.provenance && typeof row.provenance === 'object' ? row.provenance : {}
    var pick = function (key) {
      var value = source[key] !== undefined ? source[key] : (row ? row[key] : undefined)
      return typeof value === 'string' && value ? value : ''
    }
    return { channel: pick('channel'), model: pick('model'), provider: pick('provider') }
  }

  /** 一页里的全部产物行：优先分页的 `items`，旧服务端没有时用槽位索引拼。 */
  function allArtifactsOf(page) {
    var rows = Array.isArray(page.items) && page.items.length ? page.items : []
    if (rows.length) return rows
    var bySlot = page.bySlot || {}
    Object.keys(bySlot).forEach(function (slot) {
      ;(bySlot[slot] || []).forEach(function (row) { rows.push(row) })
    })
    ;(page.ungrouped || []).forEach(function (row) { rows.push(row) })
    return rows
  }

  /** 一个产物是否属于某个分组（行上的 groupId 或组成员列表）。 */
  function groupOfArtifact(groups, row) {
    if (row.groupId) {
      for (var i = 0; i < groups.length; i += 1) if (groups[i].groupId === row.groupId) return groups[i]
    }
    for (var j = 0; j < groups.length; j += 1) {
      if ((groups[j].artifactIds || []).indexOf(row.artifactId) >= 0) return groups[j]
    }
    return null
  }

  /** 组内主选：`primaryArtifactId` → 行上的 `primary` → 组内首个成员。 */
  function isGroupPrimary(group, row) {
    if (group.primaryArtifactId) return group.primaryArtifactId === row.artifactId
    if (row.primary === true) return true
    return (group.artifactIds || [])[0] === row.artifactId
  }

  /**
   * 产物行：每个 Group 只留主选 Artifact（其余版本计入版本数），未进组的逐个列出。
   * 缩略图、类型与名称都来自 Artifact 自身。
   */
  function artifactPageRows(page) {
    var groups = Array.isArray(page.groups) ? page.groups : []
    var rows = []
    allArtifactsOf(page).forEach(function (row) {
      if (!row || typeof row.relative !== 'string' || !row.relative) return
      var group = groupOfArtifact(groups, row)
      if (group && !isGroupPrimary(group, row)) return
      var kind = group && group.slot ? group.slot : (row.slot || (group ? '' : 'ungrouped')) || 'ungrouped'
      rows.push({
        key: 'artifact|' + row.artifactId,
        kind: kind,
        artifactId: row.artifactId,
        groupId: group ? group.groupId : '',
        primary: group ? isGroupPrimary(group, row) : false,
        version: Math.max(1, Number(row.version) || 1),
        versions: group ? (group.artifactIds || []).length : 0,
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        durationMs: Number(row.durationMs) || 0,
        mime: typeof row.mime === 'string' ? row.mime : '',
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        relative: row.relative,
        url: typeof row.url === 'string' ? row.url : '',
        // 来源：产物行的 provenance 摘要（渠道/模型/provider），只保留字符串字段。
        provenance: provenanceOf(row),
        name: nameOf(row.relative, row.artifactId)
      })
    })
    rows.sort(function (left, right) { return String(right.createdAt).localeCompare(String(left.createdAt)) })
    return rows
  }

  /** 合并分页：分组按 id、槽位与未分组按 artifactId 去重，游标取最新一页。 */
  function mergePage(previous, next) {
    if (!previous) return next
    var groups = (previous.groups || []).slice()
    ;(next.groups || []).forEach(function (group) {
      if (!groups.some(function (row) { return row.groupId === group.groupId })) groups.push(group)
    })
    var seen = {}
    var items = []
    ;(previous.items || []).concat(next.items || []).forEach(function (row) {
      if (!row || seen[row.artifactId]) return
      seen[row.artifactId] = true
      items.push(row)
    })
    var bySlot = {}
    Object.keys(previous.bySlot || {}).concat(Object.keys(next.bySlot || {})).forEach(function (slot) {
      if (bySlot[slot]) return
      bySlot[slot] = ((previous.bySlot && previous.bySlot[slot]) || []).concat((next.bySlot && next.bySlot[slot]) || [])
    })
    return {
      projectId: next.projectId || previous.projectId,
      groups: groups,
      bySlot: bySlot,
      ungrouped: (previous.ungrouped || []).concat(next.ungrouped || []),
      bindings: next.bindings || previous.bindings || [],
      items: items,
      nextCursor: next.nextCursor === undefined ? null : next.nextCursor
    }
  }

  /* ── 旧接口兼容 ─────────────────────────────────────── */

  /** 旧 `artifacts` 分组：槽位分组 + 未分组，素材永不混入。 */
  function legacyArtifactRows(assets) {
    var view = assets && assets.artifacts
    if (!view || typeof view !== 'object') return []
    var groups = {}
    ;(Array.isArray(view.groups) ? view.groups : []).forEach(function (group) {
      if (group && typeof group.groupId === 'string') groups[group.groupId] = group
    })
    var rows = []
    function push(row, slot) {
      if (!row || typeof row.relative !== 'string' || !row.relative) return
      var group = typeof row.groupId === 'string' ? groups[row.groupId] : null
      var candidates = group && Array.isArray(group.artifactIds) ? group.artifactIds.length : 0
      rows.push({
        key: 'artifact|' + (typeof row.artifactId === 'string' && row.artifactId ? row.artifactId : row.relative),
        kind: slot,
        artifactId: typeof row.artifactId === 'string' ? row.artifactId : '',
        groupId: typeof row.groupId === 'string' ? row.groupId : '',
        primary: row.primary === true,
        version: Math.max(1, Number(row.version) || 1),
        versions: candidates,
        width: Number(row.width) || 0,
        height: Number(row.height) || 0,
        durationMs: Number(row.durationMs) || 0,
        mime: typeof row.mime === 'string' ? row.mime : '',
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        relative: row.relative,
        url: typeof row.url === 'string' ? row.url : '',
        provenance: provenanceOf(row),
        name: nameOf(row.relative, row.artifactId || row.relative)
      })
    }
    SLOTS.forEach(function (slot) {
      var list = view.bySlot && Array.isArray(view.bySlot[slot]) ? view.bySlot[slot] : []
      list.forEach(function (row) { push(row, slot) })
    })
    ;(Array.isArray(view.ungrouped) ? view.ungrouped : []).forEach(function (row) { push(row, 'ungrouped') })
    rows.sort(function (left, right) { return String(right.createdAt).localeCompare(String(left.createdAt)) })
    return rows
  }

  /** 旧 media 分组：只读兼容行，来自 Beat 与人物/场景卡上的路径镜像。 */
  function legacyMediaRows(assets, detail) {
    var media = (assets && assets.media) || {}
    var rows = []
    function push(kind, row) {
      if (!row || typeof row.relative !== 'string' || !row.relative) return
      rows.push({
        key: kind + '|' + row.relative,
        kind: kind,
        relative: row.relative,
        url: '',
        episode: Number(row.episode) || 0,
        beat: Number(row.beat) || 0,
        name: typeof row.name === 'string' ? row.name : ''
      })
    }
    ;(media.frames || []).forEach(function (row) { push('frames', row) })
    ;(media.videos || []).forEach(function (row) { push('videos', row) })
    ;(media.audios || []).forEach(function (row) { push('audios', row) })
    ;(media.finals || []).forEach(function (row) { push('finals', row) })
    ;(media.enhanced || []).forEach(function (row) { push('enhanced', row) })
    if (rows.length === 0 && detail) {
      // assets 接口缺失时仍按项目读模型兜一层，避免整块空白的假空态。
      ;(detail.episodes || []).forEach(function (episode) {
        ;(episode.beats || []).forEach(function (beat) {
          if (beat.frameFile) push('frames', { relative: beat.frameFile, episode: episode.index, beat: beat.index })
          if (beat.videoFile) push('videos', { relative: beat.videoFile, episode: episode.index, beat: beat.index })
          if (beat.audioFile) push('audios', { relative: beat.audioFile, episode: episode.index, beat: beat.index })
        })
        if (episode.finalFile) push('finals', { relative: episode.finalFile, episode: episode.index })
        if (episode.enhancedFile) push('enhanced', { relative: episode.enhancedFile, episode: episode.index })
      })
    }
    return rows
  }

  /**
   * 读取行：优先 v1 产物分组；没有产物时回退旧接口，并标记只读兼容。
   * @returns {{rows: object[], compat: boolean, source: string}}
   */
  function rowsOf(state) {
    var v1 = state.artifacts ? artifactPageRows(state.artifacts) : []
    if (v1.length > 0) return { rows: v1, compat: false, source: 'v1' }
    if (state.legacy) {
      var legacy = legacyArtifactRows(state.legacy)
      if (legacy.length === 0) legacy = legacyMediaRows(state.legacy, state.detail)
      return { rows: legacy, compat: legacy.length > 0, source: 'legacy' }
    }
    return { rows: [], compat: false, source: state.artifacts ? 'v1' : '' }
  }

  /** 产物行标题：`v{version}`；旧行保留集数 / Beat / 名称。 */
  function rowLabel(row) {
    if (row.artifactId !== undefined) return DP.t('node.results.metaVersion', { version: row.version })
    if (row.kind === 'finals') return DP.t('node.results.rowFinal', { episode: row.episode })
    if (row.kind === 'enhanced') return DP.t('node.results.rowEnhanced', { episode: row.episode })
    if (row.episode && row.beat) return DP.t('node.results.rowBeat', { episode: row.episode, beat: row.beat })
    if (row.name) return row.name
    return nameOf(row.relative, row.relative)
  }

  function durationText(ms) {
    var seconds = ms / 1000
    var text = seconds >= 10 ? String(Math.round(seconds)) : seconds.toFixed(1).replace(/\.0$/, '')
    return DP.t('node.results.metaDuration', { seconds: text })
  }

  /** 主选产物的完整信息行：版本、类型、像素×画幅、时长。 */
  function selectedMetaText(row) {
    var parts = [DP.t('node.results.metaVersion', { version: row.version })]
    var typeKey = 'node.results.type.' + row.kind
    var typeText = DP.t(typeKey)
    if (typeText !== typeKey) parts.push(typeText)
    var pixels = DP.pixelText ? DP.pixelText(row.width, row.height) : ''
    if (pixels) parts.push(pixels)
    var aspect = DP.aspectOf ? DP.aspectOf(row.width, row.height) : ''
    if (aspect) parts.push(aspect)
    var duration = DP.durationText ? DP.durationText(row.durationMs) : ''
    if (duration) parts.push(duration)
    return parts.join(' · ')
  }

  /** 来源行：渠道 / 模型 / provider，只有真实字段才拼接。 */
  function sourceText(row) {
    var source = row && row.provenance ? row.provenance : {}
    var parts = []
    if (source.channel) parts.push(source.channel)
    if (source.model) parts.push(source.model)
    if (source.provider && source.provider !== source.channel) parts.push(source.provider)
    if (!parts.length) return ''
    return DP.t('node.results.selectedSource', { source: parts.join(' / ') })
  }

  /** 产物元信息：版本数、像素、时长；未分组产物显式标注。 */
  function metaOf(row) {
    var parts = []
    if (row.groupId && row.versions > 0) parts.push(DP.t('node.results.metaVersions', { count: row.versions }))
    else parts.push(DP.t('node.results.metaUngrouped'))
    if (row.width > 0 && row.height > 0) parts.push(DP.t('node.results.metaPixel', { width: row.width, height: row.height }))
    if (row.durationMs > 0) parts.push(durationText(row.durationMs))
    return parts.join(' · ')
  }

  function mediaTag(row) {
    var mime = String((row && row.mime) || '')
    if (/^video\//i.test(mime)) return 'video'
    if (/^audio\//i.test(mime)) return 'audio'
    if (/^image\//i.test(mime)) return 'image'
    var ext = String((row && row.relative) || '').split('.').pop().toLowerCase()
    if (VIDEO_EXT.indexOf(ext) >= 0) return 'video'
    if (AUDIO_EXT.indexOf(ext) >= 0) return 'audio'
    if (IMAGE_EXT.indexOf(ext) >= 0) return 'image'
    return 'file'
  }

  /* ── 读取 ─────────────────────────────────────────────── */

  /**
   * 两路读取：项目读模型给集数/分镜/成片统计，v1 给产物分组。
   * 先占位 loadedFor，失败后不自动重试（避免渲染 ↔ 请求死循环），由「重试」显式恢复；
   * 在途时换项目用 token 判定，旧响应直接丢弃。
   */
  function load(projectId, force) {
    var state = nodeState()
    if (!projectId) return Promise.resolve()
    if (state.loading && state.pending && state.loadedFor === projectId) return state.pending
    if (!force && state.loadedFor === projectId && (state.artifacts || state.legacy)) return Promise.resolve()
    var token = (state.token || 0) + 1
    state.token = token
    state.loading = true
    state.error = null
    if (state.loadedFor !== projectId) {
      state.detail = null
      state.artifacts = null
      state.legacy = null
      state.source = ''
      state.selected = ''
      state.filter = ''
    }
    state.loadedFor = projectId
    var projectRequest = DP.api('/project?id=' + encodeURIComponent(projectId))
    var artifactsRequest = DP.creationApi(DP.artifactsPath(projectId), 'limit=' + PAGE_LIMIT)
    var pending = Promise.all([projectRequest.catch(function () { return null }), artifactsRequest])
      .then(function (rows) {
        if (state.token !== token) return null
        var project = rows[0]
        state.detail = project && project.detail ? project.detail : null
        state.artifacts = rows[1] && typeof rows[1] === 'object' ? rows[1] : null
        state.source = 'v1'
        // 没有任何产物时回退旧接口（旧项目只有路径镜像），来源在 UI 标明。
        if (artifactPageRows(state.artifacts).length === 0) return loadLegacy(projectId, token)
        return null
      })
      .catch(function (error) {
        if (state.token !== token) return null
        // 接口未就绪（404/405）同样走兼容回退；其它错误如实展示。
        if (Number(error && error.status) === 404 || Number(error && error.status) === 405) {
          return loadLegacy(projectId, token)
        }
        state.artifacts = null
        state.legacy = null
        state.source = ''
        state.error = error
      })
      .then(function () {
        if (state.token !== token) return
        state.loading = false
        state.pending = null
        render()
      })
    state.pending = pending
    return pending
  }

  /** 兼容回退：旧 `/assets` 接口只读；失败时保留 v1 的错误（若有）。 */
  function loadLegacy(projectId, token) {
    var state = nodeState()
    return DP.api('/assets?id=' + encodeURIComponent(projectId)).then(function (data) {
      if (state.token !== token) return
      state.legacy = data && typeof data === 'object' ? data : null
      state.source = 'legacy'
    }).catch(function () {
      if (state.token !== token) return
      state.legacy = null
    })
  }

  /** 下一页：只在 v1 来源且 `nextCursor` 非空时可用，结果按 artifactId 合并。 */
  function loadMore() {
    var state = nodeState()
    var projectId = state.loadedFor
    var cursor = state.artifacts && state.artifacts.nextCursor
    if (!projectId || !cursor || state.loadingMore || state.source !== 'v1') return Promise.resolve()
    var token = state.token
    state.loadingMore = true
    render()
    return DP.creationApi(DP.artifactsPath(projectId), 'limit=' + PAGE_LIMIT + '&cursor=' + encodeURIComponent(cursor))
      .then(function (page) {
        if (state.token !== token) return
        state.artifacts = mergePage(state.artifacts, page && typeof page === 'object' ? page : {})
      })
      .catch(function (error) {
        if (state.token !== token) return
        state.error = error
      })
      .then(function () {
        if (state.token !== token) return
        state.loadingMore = false
        render()
      })
  }

  function chip(tone, text) {
    return '<span class="cv-state' + (tone ? ' cv-state-' + tone : '') + '">' + DP.esc(text) + '</span>'
  }

  function summaryText(detail, rows) {
    if (!detail) return DP.t('node.results.ready', { count: rows.length })
    var episodes = detail.episodes || []
    var beats = episodes.reduce(function (total, episode) {
      return total + ((episode.beats || []).length)
    }, 0)
    return DP.t('node.results.summary', {
      episodes: episodes.length,
      beats: beats,
      characters: (detail.characters || []).length,
      scenes: (detail.scenes || []).length,
      finals: episodes.filter(function (episode) { return Boolean(episode.finalFile) }).length
    })
  }

  /** 来源行：v1 产物接口或旧接口兼容，二者必须一眼可分；旧接口没有行时不标兼容。 */
  function sourceChip(state, compat) {
    if (compat) return chip('blocked', DP.t('node.results.compatChip'))
    if (state.source === 'v1') return chip('', DP.t('node.results.sourceV1'))
    return ''
  }

  function statusOf(state, rows, compat) {
    if (state.loading) return chip('running', DP.t('node.results.loading'))
    if (state.error) return chip('failed', DP.t('node.results.failed'))
    if (!state.artifacts && !state.legacy) return chip('', DP.t('node.results.idle'))
    if (compat) return chip('blocked', DP.t('node.results.compatChip'))
    if (rows.length === 0) return chip('blocked', DP.t('node.results.emptyState'))
    return chip('ready', DP.t('node.results.ready', { count: rows.length }))
  }

  /** 素材（上传件/参考图）只做概要计数：产物列表里不出现，上传走素材库。 */
  function assetsSummary(assets) {
    var view = assets && assets.assets
    var uploads = view && Array.isArray(view.uploads) ? view.uploads.length : 0
    var references = view && Array.isArray(view.references) ? view.references.length : 0
    if (!view) {
      var entries = (assets && assets.library && Array.isArray(assets.library.entries)) ? assets.library.entries : []
      uploads = entries.filter(function (entry) { return entry && entry.kind === 'uploads' }).length
      references = entries.filter(function (entry) { return entry && entry.kind === 'references' }).length
    }
    if (uploads + references === 0) return DP.t('node.results.assetsEmpty')
    return DP.t('node.results.assetsHint', { count: uploads + references, uploads: uploads, references: references })
  }

  /** 产物概要：分组数与产物数；兼容模式改用素材计数。 */
  function librarySummary(state, compat, rows) {
    if (compat) return assetsSummary(state.legacy)
    var groups = state.artifacts && Array.isArray(state.artifacts.groups) ? state.artifacts.groups.length : 0
    return DP.t('node.results.groupCount', { groups: groups, artifacts: rows.length })
  }

  function hintOf(state, rows, visible, compat) {
    if (state.loading) return { text: DP.t('node.results.loadingHint'), error: false }
    if (state.error) return { text: DP.t('node.results.loadFailed', { error: apiErrorText(state.error) }), error: true }
    if (!state.artifacts && !state.legacy) return { text: DP.t('node.results.idleHint'), error: false }
    if (compat) return { text: DP.t('node.results.compatHint'), error: false }
    if (rows.length === 0) return { text: DP.t('node.results.emptyHint'), error: false }
    if (visible.length === 0) return { text: DP.t('node.results.filterEmpty'), error: true }
    if (state.artifacts && state.artifacts.nextCursor) return { text: DP.t('node.results.moreHint'), error: false }
    return { text: DP.t('node.results.nextHint'), error: false }
  }

  function filterButton(labelKey, kind, active, count) {
    return '<button class="btn small' + (active ? ' primary' : '') + '" data-act="node:' + NODE + ':filter" data-kind="' +
      DP.esc(kind) + '">' + DP.esc(DP.t(labelKey)) + ' · ' + DP.esc(count) + '</button>'
  }

  /** 行内缩略图：只有图片产物直接显示；其它类型由类型标签表达。 */
  function thumbHtml(project, row) {
    var tag = mediaTag(row)
    if (tag !== 'image') return ''
    var url = row.url || DP.mediaUrl(project.id, row.relative)
    if (!url) return ''
    return '<img src="' + DP.esc(url) + '" alt="" class="cv-thumb is-row-thumb" loading="lazy" />'
  }

  function rowHtml(project, row, selected, compat) {
    var active = selected ? ' style="border-color:rgba(103,232,249,.45);background:rgba(103,232,249,.1)"' : ''
    var label = DP.t('node.results.type.' + row.kind)
    var tone = !compat && row.primary ? ' cv-state-ready' : ''
    var chipText = !compat && row.primary ? label + ' · ' + DP.t('node.results.primary') : label
    var middle = compat ? rowLabel(row) + ' · ' + row.name : rowLabel(row) + ' · ' + metaOf(row)
    return '<button class="btn small cv-result-row"' + active +
      ' data-act="node:' + NODE + ':pick" data-key="' + DP.esc(row.key) + '"' +
      ' title="' + DP.esc(row.relative) + '">' +
      thumbHtml(project, row) +
      '<span class="cv-state' + tone + '">' + DP.esc(chipText) + '</span>' +
      '<span class="cv-grow cv-truncate is-sm">' +
      DP.esc(middle) + '</span>' +
      '<span class="cv-result-path">' +
      DP.esc(row.relative) + '</span></button>'
  }

  /** 视频/音频用 label 包一层：画布跳过 label 上的拖拽，原生控件不会被整页重绘打断。 */
  function previewHtml(project, row) {
    var url = row.url || DP.mediaUrl(project.id, row.relative)
    var tag = mediaTag(row)
    if (tag === 'video') {
      return '<label class="cv-media-label is-fill">' +
        '<video src="' + DP.esc(url) + '" controls preload="metadata" playsinline ' +
        'class="cv-figure is-video"></video></label>'
    }
    if (tag === 'audio') {
      return '<label class="cv-media-label">' +
        '<audio src="' + DP.esc(url) + '" controls preload="metadata" class="cv-audio"></audio></label>'
    }
    if (tag === 'image') {
      return '<img src="' + DP.esc(url) + '" alt="" class="cv-figure" />'
    }
    return '<div class="cv-hint is-block">' + DP.esc(DP.t('node.results.previewUnsupported')) + '</div>'
  }

  /** 分页控件：v1 有下一页时可用，加载中禁用。 */
  function moreButton(state) {
    if (state.source !== 'v1' || !state.artifacts || !state.artifacts.nextCursor) return ''
    return '<button class="btn small" data-act="node:' + NODE + ':more"' + (state.loadingMore ? ' disabled' : '') + '>' +
      DP.esc(DP.t(state.loadingMore ? 'node.results.loadingMore' : 'node.results.more')) + '</button>'
  }

  /**
   * 状态块：加载中 / 空 / 错误都给出可操作按钮。
   * 错误时显示可复制的错误三段（摘要、详情、requestId）。
   * @returns HTML 字符串；正常有产物时为空串。
   */
  function stateBlockHtml(state, rows) {
    if (state.loading) {
      return '<div class="cv-state-block" data-results-loading>' +
        '<span class="cv-spinner" aria-hidden="true"></span>' +
        '<span class="cv-grow">' + DP.esc(DP.t('node.results.loadingHint')) + '</span>' +
        '<button class="btn small" data-act="node:' + NODE + ':refresh" disabled>' + DP.esc(DP.t('node.results.loading')) + '</button>' +
        '</div>'
    }
    if (state.error) {
      return DP.errorBlockHtml(state.error, { title: DP.t('node.results.failed') }) +
        '<div class="actions">' +
        '<button class="btn small primary" data-act="node:' + NODE + ':refresh">' + DP.esc(DP.t('node.results.retry')) + '</button>' +
        '<button class="btn small" data-act="node:' + NODE + ':settings">' + DP.esc(DP.t('node.results.openSettings')) + '</button>' +
        '</div>'
    }
    if ((state.artifacts || state.legacy) && rows.length === 0) {
      return '<div class="cv-state-block" data-results-empty>' +
        '<span class="cv-grow">' + DP.esc(DP.t('node.results.emptyHint')) + '</span>' +
        '<button class="btn small" data-act="node:' + NODE + ':refresh">' + DP.esc(DP.t('node.results.refresh')) + '</button>' +
        '<button class="btn small" data-act="node:' + NODE + ':library">' + DP.esc(DP.t('node.results.library')) + '</button>' +
        '<button class="btn small" data-act="node:' + NODE + ':settings">' + DP.esc(DP.t('node.results.openSettings')) + '</button>' +
        '</div>'
    }
    return ''
  }

  function body(project) {
    if (!project || !project.id) {
      return chip('blocked', DP.t('node.results.needProject')) +
        '<div class="cv-hint">' + DP.esc(DP.t('node.results.needProjectHint')) + '</div>'
    }
    var state = nodeState()
    if (state.loadedFor !== project.id) load(project.id, false)
    var view = rowsOf(state)
    var rows = view.rows
    var compat = view.compat
    var filter = filterOf(state, compat)
    var visible = filter === 'all' ? rows : rows.filter(function (row) { return row.kind === filter })
    var counts = {}
    filterKeys(compat).forEach(function (kind) { counts[kind] = 0 })
    rows.forEach(function (row) {
      if (counts[row.kind] !== undefined) counts[row.kind] += 1
    })
    var selected = null
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].key === state.selected) { selected = rows[i]; break }
    }
    var hint = hintOf(state, rows, visible, compat)
    var filters = filterButton('node.results.type.all', 'all', filter === 'all', rows.length) +
      filterKeys(compat).filter(function (kind) { return kind !== 'all' }).map(function (kind) {
        return filterButton('node.results.type.' + kind, kind, filter === kind, counts[kind])
      }).join('')
    var listHtml = visible.length === 0
      ? '<div class="cv-hint">' + DP.esc(hint.text) + '</div>'
      : visible.map(function (row) { return rowHtml(project, row, row.key === state.selected, compat) }).join('')
    var preview = selected
      ? previewHtml(project, selected)
      : '<div class="cv-hint is-block">' + DP.esc(DP.t('node.results.previewEmpty')) + '</div>'
    var selectedPath = selected ? (selected.url || DP.mediaUrl(project.id, selected.relative)) : ''
    // 主选产物信息：版本、类型、像素、画幅、时长与来源（缺项逐项跳过）。
    var selectedMeta = selected ? selectedMetaText(selected) : ''
    var selectedSource = selected ? sourceText(selected) : ''
    var selectedHint = selected
      ? (selectedMeta ? '<div class="cv-hint" data-artifact-meta>' + DP.esc(selectedMeta) + '</div>' : '') +
        (selectedSource ? '<div class="cv-hint" data-artifact-source title="' + DP.esc(selectedSource) + '">' +
          DP.esc(selectedSource) + '</div>' : '') +
        '<div class="cv-hint" title="' + DP.esc(selected.relative) + '">' +
        DP.esc(DP.t('node.results.selectedPath', { path: selected.relative })) + '</div>' +
        (selectedPath ? '<div class="cv-hint" title="' + DP.esc(selectedPath) + '">' +
          DP.esc(DP.t('node.results.selectedUrl', { url: selectedPath })) + '</div>' : '')
      : '<div class="cv-hint">' + DP.esc(DP.t('node.results.playHint')) + '</div>'
    // 兼容模式是旧路径镜像，没有产物身份：复制预览仍可读，外链（会写素材台账）禁用。
    var disabled = selected ? '' : ' disabled'
    var linkDisabled = !selected || compat ? ' disabled' : ''
    return '<div class="cv-row is-wrap">' +
      statusOf(state, rows, compat) +
      sourceChip(state, compat) +
      '<span class="cv-hint cv-grow" title="' + DP.esc(summaryText(state.detail, rows)) + '">' +
      DP.esc(summaryText(state.detail, rows)) + '</span></div>' +
      '<div class="actions">' + filters + '</div>' +
      '<div class="actions">' +
      '<button class="btn small" data-act="node:' + NODE + ':refresh"' + (state.loading ? ' disabled' : '') + '>' +
      DP.esc(DP.t(state.error ? 'node.results.retry' : 'node.results.refresh')) + '</button>' +
      moreButton(state) +
      '<button class="btn small" data-act="node:' + NODE + ':library">' + DP.esc(DP.t('node.results.library')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':sync"' + (state.syncing ? ' disabled' : '') + '>' +
      DP.esc(DP.t(state.syncing ? 'node.results.syncing' : 'node.results.sync')) + '</button></div>' +
      '<div class="cv-hint" title="' + DP.esc(librarySummary(state, compat, rows)) + '">' +
      DP.esc(librarySummary(state, compat, rows)) + '</div>' +
      stateBlockHtml(state, rows) +
      '<div class="cv-split">' +
      '<div class="cv-pane-list">' + listHtml + '</div>' +
      '<div class="cv-pane-main">' +
      '<div class="cv-preview cv-scroll" style="padding:8px">' + preview + '</div>' +
      selectedHint +
      '<div class="actions">' +
      '<button class="btn small" data-act="node:' + NODE + ':copy" data-relative="' +
      DP.esc(selected ? selected.relative : '') + '"' + disabled + '>' + DP.esc(DP.t('node.results.copy')) + '</button>' +
      '<button class="btn small" data-act="node:' + NODE + ':link" data-relative="' +
      DP.esc(selected ? selected.relative : '') + '" data-kind="' + DP.esc(selected ? selected.kind : '') +
      '" data-name="' + DP.esc(selected ? rowLabel(selected) : '') + '"' + linkDisabled + '>' +
      DP.esc(DP.t(state.linking ? 'node.results.linking' : 'node.results.link')) + '</button></div></div></div>' +
      '<div class="cv-hint' + (hint.error ? ' cv-hint-error' : '') + '" title="' + DP.esc(hint.text) + '">' +
      DP.esc(hint.text) + '</div>'
  }

  /* ── 动作 ─────────────────────────────────────────────────── */

  function attr(button, name) {
    return button && typeof button.getAttribute === 'function' ? String(button.getAttribute(name) || '') : ''
  }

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
      else reject(new Error('clipboard unavailable'))
    })
  }

  function refresh() {
    var project = currentProject()
    if (!project || !project.id) {
      DP.notify('error', 'node.results.needProject')
      return Promise.resolve()
    }
    return load(project.id, true)
  }

  function filter(button) {
    var kind = attr(button, 'data-kind') || 'all'
    if (['all'].concat(SLOTS, LEGACY_TYPES, ['ungrouped']).indexOf(kind) < 0) return
    var state = nodeState()
    state.filter = kind
    storeConfig('filter', kind)
    render()
  }

  function pick(button) {
    var key = attr(button, 'data-key')
    if (!key) return
    var state = nodeState()
    state.selected = state.selected === key ? '' : key
    render()
  }

  function copyRow(button) {
    var relative = attr(button, 'data-relative')
    if (!relative) return
    copyText(relative).then(function () {
      DP.notify('ok', 'node.results.copied')
    }, function () {
      DP.setMessage('error', DP.t('node.results.copyFailed', { path: relative }))
    })
  }

  function makeLink(button) {
    var project = currentProject()
    var relative = attr(button, 'data-relative')
    var state = nodeState()
    if (!project || !project.id || !relative || state.linking) return
    state.linking = relative
    render()
    DP.api('/asset-link', {
      projectId: project.id,
      relative: relative,
      name: attr(button, 'data-name') || relative.split('/').pop(),
      kind: attr(button, 'data-kind')
    }).then(function (data) {
      state.linking = ''
      var url = data && data.url ? String(data.url) : ''
      if (!url) {
        DP.setMessage('error', DP.t('node.results.linkEmpty'))
        return
      }
      return copyText(url).then(function () {
        DP.setMessage('ok', DP.t('node.results.linkCopied'))
      }, function () {
        DP.setMessage('ok', DP.t('node.results.linkOk', { url: url }))
      })
    }).catch(function (error) {
      state.linking = ''
      DP.setMessage('error', DP.t('node.results.linkFailed', { error: apiErrorText(error) }))
    })
  }

  function syncAssets() {
    var project = currentProject()
    var state = nodeState()
    if (!project || !project.id || state.syncing) return
    state.syncing = true
    render()
    DP.api('/asset-sync', { projectId: project.id }).then(function (data) {
      state.syncing = false
      var count = data && Array.isArray(data.entries) ? data.entries.length : 0
      DP.setMessage('ok', DP.t('node.results.synced', { count: count }))
      return load(project.id, true)
    }).catch(function (error) {
      state.syncing = false
      DP.setMessage('error', DP.t('node.results.syncFailed', { error: apiErrorText(error) }))
    })
  }

  function openLibrary() {
    if (typeof DP.openAssetLibrary === 'function') {
      DP.openAssetLibrary()
      return
    }
    DP.setMessage('error', DP.t('node.results.assetUnavailable'))
  }

  /** 打开设置并落到媒体目录分区（节点自己不改共享文件，只调 core 的导航辅助）。 */
  function openSettings() {
    if (typeof DP.openSettings === 'function') {
      DP.openSettings('directory')
      return
    }
    DP.state.view = 'settings'
    DP.state.settingsSection = 'directory'
    DP.state.currentId = ''
    DP.state.detail = null
    DP.state.selectedNode = ''
    render()
  }

  DP.registerNode({
    def: {
      id: NODE,
      titleKey: 'node.results.title',
      icon: NODE,
      x: 60,
      y: 1240,
      w: 720,
      h: 560,
      surface: 'panel',
      order: 100
    },
    icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/></svg>',
    body: body,
    fields: [],
    actions: {
      refresh: refresh,
      more: loadMore,
      filter: filter,
      pick: pick,
      copy: copyRow,
      link: makeLink,
      sync: syncAssets,
      library: openLibrary,
      settings: openSettings
    },
    locales: {
      zh: {
        'node.results.title': '结果库',
        'node.results.needProject': '请先在画布选择项目',
        'node.results.needProjectHint': '选择项目后，这里按候选组汇总产物（主选、版本与槽位），素材在素材库上传',
        'node.results.loading': '读取中…',
        'node.results.idle': '未读取',
        'node.results.idleHint': '点「刷新」读取项目与产物清单',
        'node.results.ready': '就绪 · {count} 项',
        'node.results.emptyState': '空',
        'node.results.failed': '读取失败',
        'node.results.summary': '{episodes} 集 · {beats} 分镜 · 人物 {characters} · 场景 {scenes} · 成片 {finals}',
        'node.results.type.all': '全部',
        'node.results.type.frames': '首帧',
        'node.results.type.videos': '视频',
        'node.results.type.audios': '配音',
        'node.results.type.finals': '成片',
        'node.results.type.enhanced': '增强',
        'node.results.type.firstFrame': '首帧',
        'node.results.type.video': '视频',
        'node.results.type.audio': '配音',
        'node.results.type.music': '音乐',
        'node.results.type.thumbnail': '缩略图',
        'node.results.type.export': '导出',
        'node.results.type.ungrouped': '未分组',
        'node.results.primary': '主选',
        'node.results.metaVersion': 'v{version}',
        'node.results.metaVersions': '{count} 个版本',
        'node.results.metaUngrouped': '未分组',
        'node.results.metaPixel': '{width}×{height}',
        'node.results.metaDuration': '{seconds}s',
        'node.results.sourceV1': '产物接口 v1',
        'node.results.compatChip': '旧接口兼容 · 只读',
        'node.results.compatHint': 'v1 产物接口不可用或没有产物：本次按旧接口只读列出；重新生成后自动切换为产物视图',
        'node.results.groupCount': '{groups} 个候选组 · {artifacts} 个产物',
        'node.results.more': '加载更多',
        'node.results.loadingMore': '加载中…',
        'node.results.moreHint': '还有更多产物：点「加载更多」继续读取',
        'node.results.selectedUrl': '项目地址：{url}',
        'node.results.selectedSource': '来源：{source}',
        'node.results.openSettings': '打开设置',
        'node.results.assetsEmpty': '还没有上传素材 · 在素材库上传素材或参考图',
        'node.results.assetsHint': '素材 {count} 件（上传 {uploads} · 参考 {references}）· 在素材库上传与管理',
        'node.results.rowBeat': 'E{episode} · Beat {beat}',
        'node.results.rowFinal': 'E{episode} · 成片',
        'node.results.rowEnhanced': 'E{episode} · 增强',
        'node.results.refresh': '刷新',
        'node.results.retry': '重试',
        'node.results.library': '素材库 · 上传/管理',
        'node.results.sync': '同步',
        'node.results.syncing': '同步中…',
        'node.results.linking': '生成外链…',
        'node.results.copy': '复制路径',
        'node.results.link': '外链',
        'node.results.loadingHint': '正在读取项目与产物…',
        'node.results.loadFailed': '读取失败：{error}',
        'node.results.errorNotFound': '项目或产物接口不存在：先确认已在画布选中项目，再点「重试」',
        'node.results.errorForbidden': '没有权限读取该项目的产物：本项目只允许宿主所有者访问',
        'node.results.errorInvalid': '请求参数不合法：刷新后重试；仍失败请更新插件',
        'node.results.errorConflict': '项目状态冲突：稍后重试',
        'node.results.errorRetryable': '可重试',
        'node.results.emptyHint': '还没有产物：先在分镜板生成首帧与视频，再到配音与合成节点补齐',
        'node.results.filterEmpty': '该类型还没有素材，换个类型看看',
        'node.results.nextHint': '下一步：点产物行预览播放，复制项目相对路径或生成外链供外部使用',
        'node.results.playHint': '点击左侧产物行预览；视频与音频可直接播放',
        'node.results.previewEmpty': '在左侧选择产物预览播放',
        'node.results.previewUnsupported': '该格式无法在面板内预览，请用「在资产库打开」',
        'node.results.selectedPath': '相对路径：{path}',
        'node.results.copied': '已复制相对路径',
        'node.results.copyFailed': '复制失败，请手动复制：{path}',
        'node.results.linkCopied': '已生成外链并复制到剪贴板',
        'node.results.linkOk': '外链：{url}',
        'node.results.linkEmpty': '接口没有返回外链地址',
        'node.results.linkFailed': '生成外链失败：{error}',
        'node.results.synced': '已同步资产记录：{count} 条',
        'node.results.syncFailed': '同步失败：{error}',
        'node.results.assetUnavailable': '资产库不可用：当前面板没有提供资产库入口'
      },
      en: {
        'node.results.title': 'Results',
        'node.results.needProject': 'Select a project on the canvas first',
        'node.results.needProjectHint': 'After picking a project, artifacts (primary, versions and slots) are grouped here; upload assets in the asset library',
        'node.results.loading': 'Loading…',
        'node.results.idle': 'Not loaded',
        'node.results.idleHint': 'Click Refresh to load the project and its artifacts',
        'node.results.ready': 'Ready · {count} items',
        'node.results.emptyState': 'Empty',
        'node.results.failed': 'Load failed',
        'node.results.summary': '{episodes} episodes · {beats} beats · {characters} characters · {scenes} scenes · {finals} finals',
        'node.results.type.all': 'All',
        'node.results.type.frames': 'Frames',
        'node.results.type.videos': 'Videos',
        'node.results.type.audios': 'Voice',
        'node.results.type.finals': 'Finals',
        'node.results.type.enhanced': 'Enhanced',
        'node.results.type.firstFrame': 'Frames',
        'node.results.type.video': 'Videos',
        'node.results.type.audio': 'Voice',
        'node.results.type.music': 'Music',
        'node.results.type.thumbnail': 'Thumbnails',
        'node.results.type.export': 'Exports',
        'node.results.type.ungrouped': 'Ungrouped',
        'node.results.primary': 'primary',
        'node.results.metaVersion': 'v{version}',
        'node.results.metaVersions': '{count} versions',
        'node.results.metaUngrouped': 'ungrouped',
        'node.results.metaPixel': '{width}×{height}',
        'node.results.metaDuration': '{seconds}s',
        'node.results.sourceV1': 'Artifacts API v1',
        'node.results.compatChip': 'Legacy API · read-only',
        'node.results.compatHint': 'The v1 artifacts API is unavailable or has no artifacts: legacy rows are listed read-only; regenerate to switch to the artifact view',
        'node.results.groupCount': '{groups} groups · {artifacts} artifacts',
        'node.results.more': 'Load more',
        'node.results.loadingMore': 'Loading…',
        'node.results.moreHint': 'More artifacts: click Load more to continue',
        'node.results.selectedUrl': 'Project URL: {url}',
        'node.results.selectedSource': 'Source: {source}',
        'node.results.openSettings': 'Open settings',
        'node.results.assetsEmpty': 'No uploaded assets yet · upload assets or reference images in the asset library',
        'node.results.assetsHint': 'Assets {count} (uploads {uploads} · references {references}) · upload and manage in the asset library',
        'node.results.rowBeat': 'E{episode} · Beat {beat}',
        'node.results.rowFinal': 'E{episode} · final',
        'node.results.rowEnhanced': 'E{episode} · enhanced',
        'node.results.refresh': 'Refresh',
        'node.results.retry': 'Retry',
        'node.results.library': 'Asset library · upload/manage',
        'node.results.sync': 'Sync',
        'node.results.syncing': 'Syncing…',
        'node.results.linking': 'Creating link…',
        'node.results.copy': 'Copy path',
        'node.results.link': 'Link',
        'node.results.loadingHint': 'Loading the project and its artifacts…',
        'node.results.loadFailed': 'Load failed: {error}',
        'node.results.errorNotFound': 'Project or artifacts endpoint not found: make sure a project is selected on the canvas, then Retry',
        'node.results.errorForbidden': 'No permission to read this project’s artifacts: only the host owner may access it',
        'node.results.errorInvalid': 'Invalid request: refresh and retry; if it persists, update the plugin',
        'node.results.errorConflict': 'Project state conflict: retry later',
        'node.results.errorRetryable': '(retryable)',
        'node.results.emptyHint': 'No artifacts yet: generate frames and videos on the storyboard, then voice and compose',
        'node.results.filterEmpty': 'No assets of this type yet; try another type',
        'node.results.nextHint': 'Next: click an artifact row to preview, copy its project-relative path or create an external link',
        'node.results.playHint': 'Click an artifact row on the left to preview; video and audio play inline',
        'node.results.previewEmpty': 'Pick an artifact on the left to preview it',
        'node.results.previewUnsupported': 'This format cannot be previewed here; use “Open asset library”',
        'node.results.selectedPath': 'Relative path: {path}',
        'node.results.copied': 'Relative path copied',
        'node.results.copyFailed': 'Copy failed, copy it manually: {path}',
        'node.results.linkCopied': 'External link created and copied to the clipboard',
        'node.results.linkOk': 'External link: {url}',
        'node.results.linkEmpty': 'The endpoint returned no link URL',
        'node.results.linkFailed': 'Creating the link failed: {error}',
        'node.results.synced': 'Asset records synced: {count}',
        'node.results.syncFailed': 'Sync failed: {error}',
        'node.results.assetUnavailable': 'Asset library unavailable: this panel exposes no asset library entry'
      }
    }
  })
})()
