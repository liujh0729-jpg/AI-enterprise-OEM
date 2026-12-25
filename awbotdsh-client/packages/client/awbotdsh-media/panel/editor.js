/**
 * 视频剪辑工作区：参照剪映专业版 5.9.0 剪辑界面的布局与配色重绘。
 *
 * 只依赖 DP.registerView（由 core.js 提供）与原生接口：
 *   /api/drama/aipddcut/library   草稿库（素材来源）
 *   /api/drama/aipddcut/editor    读写剪辑文档（服务端保存，Agent 工具同源）
 *   /api/drama/aipddcut/drafts    草稿动作（把剪辑结果保存为草稿）
 *
 * 时间线的增删改/吸附/撤销全部走 editor-core.ts 的纯函数；本文件只管 DOM 与播放。
 * 界面尺寸与色值按参考截图（1440×860）取样：
 *   顶栏 #070709；面板 #1b1b1c；标签条与时间线工具条 #29292d；左侧子导航 #252528；
 *   激活态青色 #00c0cc；音频片段 #0e3058（波形 #3aa8d8）；视频片段青绿 #1d5f6b；图片片段紫 #3d2f5c；
 *   禁用/分隔 #2c2c2e；黄色提示气泡 #f2c921。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerView !== 'function') return
  var Core = window.EditorCore
  if (!Core) return

  var VIEW = 'editor'
  var CLIP_H = 56
  var TRACK_HEAD_W = 170
  var RULER_H = 30

  /** 剪映剪辑界面的精确色值，集中在一处方便比对。 */
  var THEME = {
    window: '#070709',
    base: '#1b1b1c',
    alternate: '#29292d',
    highlight: '#00c0cc',
    text: '#e8e8e8',
    muted: '#8e8e90',
    tab: '#29292d',
    tabSelected: '#505057',
    border: '#0d0d0f',
    clip: '#1d5f6b',
    clipSelected: '#267786',
    textClip: '#6d5a2e',
    textClipSelected: '#82703c',
    audioClip: '#0e3058',
    audioClipSelected: '#123f70',
    imageClip: '#3d2f5c',
    imageClipSelected: '#54407d',
    trackHead: '#252528',
    trackLane: '#1b1b1c',
    trackLaneAlt: '#222223'
  }

  /** 片段类型 → 片段样式 class（视频 / 图片 / 文字 / 音频各自独立，未知类型按视频）。 */
  function clipKindClass(kind) {
    if (kind === 'audio') return ' is-audio'
    if (kind === 'image') return ' is-image'
    if (kind === 'text') return ' is-text'
    return ' is-video'
  }

  /** 片段背景色：选中态与常态分开，音频 / 图片 / 文字 / 视频各用自己的配色。 */
  function clipBackground(kind, selected) {
    if (kind === 'audio') return selected ? THEME.audioClipSelected : THEME.audioClip
    if (kind === 'text') return selected ? THEME.textClipSelected : THEME.textClip
    if (kind === 'image') return selected ? THEME.imageClipSelected : THEME.imageClip
    return selected ? THEME.clipSelected : THEME.clip
  }

  var state = {
    document: Core.createDocument(),
    view: { pixelsPerSecond: 154, scrollUs: 0 },
    selectedId: '',
    dragging: null,
    playing: false,
    preview: null,
    busy: false,
    note: '',
    error: '',
    projectId: '',
    library: { drafts: [] },
    // 通过「导入」加入左侧素材列表的本地素材：{ id, name, path, kind }；点击卡片才放到时间线。
    importedMedia: [],
    mediaBaseUrl: '',
    agent: { open: false, input: '', withContext: true, busy: false, last: '' },
    selected: [],
    menu: null,
    clipboard: null,
    snap: true,
    snapped: false,
    saving: '',
    dragTip: '',
    dragTipError: false,
    projects: [],
    libraryLoaded: false,
    // 菜单下拉（顶栏「菜单 ▾」）是否展开。
    menuOpen: false,
    // 右侧属性面板页签：音频片段用 audioTab，视频/图片片段用 videoTab + videoSub。
    inspector: { audioTab: 'basic', videoTab: 'video', videoSub: 'basic', leftTab: 'media', leftNav: 'local' },
    // 左侧素材面板：搜索词、视图（grid / list）、排序（time / name）、筛选（all / added）。
    mediaQuery: '',
    mediaView: 'grid',
    mediaSort: 'time',
    mediaFilter: 'all',
    // 播放器「比例」下拉是否展开 / 当前预览比例（'original' 按当前素材原始比例，'custom' 用 customRatio）。
    ratioOpen: false,
    ratio: 'original',
    customRatio: '16:9',
    // 当前预览素材的真实宽高（从 <video>/<img> 元数据读到的自然尺寸）：{ clipId, width, height }。
    mediaSize: null,
    // 播放器是否全屏放大（铺满剪辑界面，方便看片）。
    playerFullscreen: false,
    // 播放器「播放列表」弹层是否展开。
    playlistOpen: false,
    // 黄色气泡提示：用户点「知道了」后记住不再出现。
    tipDismissed: false,
    // 导出面板：展开状态、表单设置与上一次导出结果。
    exportOpen: false,
    exportSettings: null,
    // 其余剪辑开关：切刀模式（点击时间线在光标处分割）；
    // 循环播放（L）；标记弹层当前编辑的标记 id；拖拽吸附引导线位置（像素）。
    cutMode: false,
    loop: false,
    markerEditId: '',
    snapGuide: null,
    // 空格播放时“微调预览”的鼠标位置（不用）。
    // 'full' 整视图重绘；'grid' 只刷新时间线区，属性面板的输入焦点不丢。
    renderScope: 'full'
  }

  try { state.tipDismissed = window.localStorage.getItem('media.jianying.editorTip') === '1' } catch (error) { /* 隐私模式下只影响记忆 */ }

  function t(key, params) { return DP.t('editor.' + key, params || {}) }
  function esc(value) { return DP.esc(String(value === undefined || value === null ? '' : value)) }

  /**
   * 消费首页（剪映风格草稿管理）交给剪辑器的待打开请求：
   * window.EditorBridge.pending = { type: 'new' } 或 { type: 'open', document }。
   * 只消费一次，避免每次重绘把编辑状态重置回初始文档。
   */
  function consumeBridgePending() {
    var bridge = window.EditorBridge
    if (!bridge || !bridge.pending) return
    var pending = bridge.pending
    bridge.pending = null
    if (pending.type === 'new') {
      state.document = Core.createDocument()
      state.projectId = ''
      state.selected = []
      state.selectedId = ''
      state.error = ''
      state.note = ''
      resetPreviewRatio()
      return
    }
    if (pending.type === 'open' && pending.document) {
      var record = pending.document
      state.document = documentFromRecord(record)
      state.projectId = record.id || ''
      state.selected = []
      state.selectedId = ''
      state.error = ''
      state.note = ''
      resetPreviewRatio()
    }
  }

  /** 切换/新建文档时把预览比例与素材尺寸恢复默认，避免上一个文档的比例残留到下一个文档。 */
  function resetPreviewRatio() {
    state.ratio = 'original'
    state.ratioOpen = false
    state.mediaSize = null
  }

  /** 服务端文档记录 → 面板文档（保留工程名、标记与入出点，撤销/重做历史清空）。 */
  function documentFromRecord(record) {
    return Object.assign(Core.createDocument(), {
      name: record.name || '',
      width: record.width || 1080,
      height: record.height || 1920,
      fps: record.fps || 30,
      playheadUs: record.playheadUs || 0,
      tracks: Array.isArray(record.tracks) ? record.tracks : [],
      clips: Array.isArray(record.clips) ? record.clips : [],
      markers: Array.isArray(record.markers) ? record.markers : [],
      inUs: record.inUs,
      outUs: record.outUs,
      undo: [],
      redo: []
    })
  }

  function render() {
    if (typeof DP.render !== 'function') return
    // 'grid' 只用于播放计时与拖拽中的高频刷新：用一次即作废，后续任何动作重新走整视图渲染，
    // 否则播过一次之后菜单/页签等整页状态会停止更新。
    if (state.renderScope === 'grid') {
      state.renderScope = 'full'
      if (patchTimeline()) {
        // 暂停状态下拖动播放头等只刷新时间线的重绘：同步预览 DOM（图层集合变化时替换监视器内容）。
        if (!state.playing) syncPreviewDom()
        return
      }
    }
    // 整页重绘会替换时间线 DOM：保留横向滚动位置，避免拖动片段 / 标尺时视口跳回最左边。
    var wrap = document.querySelector('.sc-timeline-wrap')
    var scrollLeft = wrap ? wrap.scrollLeft : 0
    var scrollTop = wrap ? wrap.scrollTop : 0
    DP.render()
    var nextWrap = document.querySelector('.sc-timeline-wrap')
    if (nextWrap && wrap) {
      nextWrap.scrollLeft = scrollLeft
      nextWrap.scrollTop = scrollTop
    }
    // 暂停状态下每次整页重绘后同步预览（图层集合不变时 syncPreviewDom 什么都不做）。
    if (!state.playing) syncPreviewDom()
  }

  /**
   * 只替换时间线区（标尺 + 轨道 + 拖拽提示），保留属性面板里正在输入的控件。
   * 找不到容器（视图未挂载）时返回 false，交由整视图重绘。
   */
  /** 同步时间线上的拖拽提示条（拖动中即时显示时长/时间范围或错误原因，如与同轨片段重叠）。 */
  function updateDragTip() {
    var host = document.querySelector('.sc-timeline-wrap')
    if (!host) return
    var tip = host.querySelector('.sc-drag-tip')
    if (!state.dragTip) {
      if (tip && tip.parentNode) tip.parentNode.removeChild(tip)
      return
    }
    if (!tip) {
      tip = document.createElement('div')
      tip.className = 'sc-drag-tip'
      host.appendChild(tip)
    }
    tip.textContent = state.dragTip
    tip.classList.toggle('snapped', state.snapped === true)
    tip.classList.toggle('is-error', state.dragTipError === true)
  }

  function patchTimeline() {
    var wrap = document.querySelector('.sc-timeline-wrap')
    if (!wrap) return false
    // 记录并恢复滚动位置，重绘不应把用户滚到的地方弹回去。
    var scrollLeft = wrap.scrollLeft
    var scrollTop = wrap.scrollTop
    wrap.innerHTML = timelineContentHtml()
    wrap.scrollLeft = scrollLeft
    wrap.scrollTop = scrollTop
    updateDragTip()
    // 播放中只刷新时间码与播放键，不重建属性面板，避免滑杆/输入框被打断。
    var current = document.querySelector('[data-jy-time="current"]')
    if (current) current.textContent = frameTimecode(state.document.playheadUs)
    var total = document.querySelector('[data-jy-time="total"]')
    if (total) total.textContent = frameTimecode(Core.documentDurationUs(state.document))
    var playBtn = document.querySelector('[data-act="editor:togglePlay"]')
    if (playBtn) {
      // 只在实际切换播放态时更新图标：每 100ms 重写 innerHTML 会替换掉按钮里的 <svg>，
      // 鼠标按住超过一个 tick 时 mousedown / mouseup 不在同一节点，浏览器就不派发 click，暂停按钮会失效。
      var playingNow = state.playing ? 'true' : 'false'
      if (playBtn.getAttribute('data-playing') !== playingNow) {
        playBtn.setAttribute('data-playing', playingNow)
        playBtn.innerHTML = state.playing ? ICON.pause : ICON.play
        playBtn.setAttribute('title', state.playing ? t('toolPause') : t('toolPlay'))
      }
    }
    if (state.playing) return true
    // 属性面板里正在输入时不重建它，否则光标与未提交的值都会丢。
    var inspector = document.querySelector('.sc-inspector')
    var active = document.activeElement
    if (inspector && !(active && inspector.contains(active))) inspector.outerHTML = inspectorHtml()
    return true
  }

  function fail(error) {
    state.error = error && error.message ? error.message : String(error)
    state.busy = false
    render()
  }

  /* ── 文档保存：服务端副本让 Agent 工具与面板共享同一份剪辑结果 ───── */

  /** 提交给服务端的文档载荷：画布、播放头、轨道与片段，外加工程名、标记与入出点。 */
  function documentPayload(doc) {
    var payload = {
      width: doc.width,
      height: doc.height,
      fps: doc.fps,
      playheadUs: doc.playheadUs,
      tracks: doc.tracks,
      clips: doc.clips
    }
    if (doc.name) payload.name = doc.name
    if (Array.isArray(doc.markers)) payload.markers = doc.markers
    if (doc.inUs !== undefined && doc.inUs !== null) payload.inUs = doc.inUs
    if (doc.outUs !== undefined && doc.outUs !== null) payload.outUs = doc.outUs
    return payload
  }

  function persist() {
    var doc = state.document
    // 后端 save 需要 documentId 才能定位文档；没有工程时先不保存（由 ensureProject 负责创建）。
    if (!state.projectId) return Promise.resolve(null)
    state.saving = 'saving'
    return DP.api('/aipddcut/editor', {
      action: 'save',
      documentId: state.projectId,
      document: documentPayload(doc)
    }).then(function (data) {
      if (data && data.document && data.document.id) state.projectId = data.document.id
      state.saving = 'saved'
      render()
      return data
    }).catch(function (error) {
      state.saving = 'failed'
      throw error
    })
  }

  /** 还没有服务端工程时先建一个（create 直接接收当前文档），之后所有改动都落到它上面。
   * 并发调用（连续快速编辑）复用同一个进行中的请求，避免创建出多个工程。 */
  function ensureProject() {
    if (state.projectId) return Promise.resolve(state.projectId)
    if (state.creatingProject) return state.creatingProject
    var doc = state.document
    state.creatingProject = DP.api('/aipddcut/editor', {
      action: 'create',
      document: documentPayload(doc)
    }).then(function (data) {
      var id = data && data.document ? data.document.id : ''
      if (id) state.projectId = id
      return id
    })
    state.creatingProject.then(function () { state.creatingProject = null }, function () { state.creatingProject = null })
    return state.creatingProject
  }

  /** 提交一次文档修改：立即渲染，并异步保存（失败只提示，不丢本地编辑）。 */
  function apply(result) {
    var next = result && result.document ? result.document : result
    if (!next || next === state.document) return
    state.document = next
    state.error = ''
    render()
    // 第一次编辑时自动建工程，避免“改了却没保存”。
    ensureProject()
      .then(function (id) { if (id) return persist() })
      .catch(function (error) { state.error = error.message; render() })
  }

  /** 编辑操作（标记、入出点、关闭空隙、倒放、定格、均衡、属性修改）的统一提交口：
   * 先按原样提交给 apply（立即渲染并保存）；若超出文档范围/时长限制（例如入点晚于片段时长、
   * 出点早于入点）再给出明确的错误提示，而不是在控制台里静默抛出。 */
  function applyEdit(op) {
    try {
      apply(op())
    } catch (error) {
      fail(error)
    }
  }

  /* ── 素材：从草稿库与本地文件添加片段 ───────────────────────────── */

  /**
   * 把草稿读成剪辑文档并打开（与服务端 fromDraft 一致）。草稿是完整工程而不是媒体素材，
   * 所以不能像音频/视频文件那样作为片段插进时间线；当前时间线有片段时先确认。
   * @param draft - 草稿条目（{ id, name, dir }）。
   */
  function openDraftFromMedia(draft) {
    var id = draft && draft.id ? String(draft.id) : ''
    if (id === '') return
    var proceed = function () {
      DP.api('/aipddcut/editor', { action: 'fromDraft', draftId: id }).then(function (data) {
        var record = data && data.document
        if (!record) { fail(new Error(t('draftOpenFailed'))); return }
        state.document = documentFromRecord(record)
        state.projectId = record.id || ''
        state.selected = []
        state.selectedId = ''
        resetPreviewRatio()
        render()
      }).catch(fail)
    }
    if (state.document.clips.length === 0) { proceed(); return }
    DP.confirm(t('openDraftConfirm', { name: draft.name || id }), { confirmLabel: DP.t('action.continue') }).then(function (yes) {
      if (yes) proceed()
    })
  }

  /** 弹出输入框（自定义模态框，替代沙箱 iframe 里不可用的原生 prompt）。 */
  function askText(message, defaultValue, options) {
    if (typeof DP.prompt === 'function') return DP.prompt(message, defaultValue, options)
    return Promise.resolve(window.prompt ? window.prompt(message, defaultValue) : null)
  }

  function addTextClip() {
    var track = state.document.tracks.find(function (item) { return item.kind === 'text' })
    if (!track) { DP.setMessage('info', t('noTextTrack')); return Promise.resolve() }
    return askText(t('textPrompt'), '', { title: t('toolText'), placeholder: t('textPrompt'), confirmLabel: DP.t('action.confirm') }).then(function (content) {
      if (content === null || String(content).trim() === '') return
      var value = String(content).trim()
      // 从开始播放头起找第一个不重叠的位置，避免和已有文字片段重叠。
      var start = state.document.playheadUs
      for (var attempt = 0; attempt < 60 && Core.overlapping(state.document, track.id, start, 2_000_000).length > 0; attempt += 1) start += 2_000_000
      try {
        apply(Core.addClip(state.document, {
          trackId: track.id, name: value.slice(0, 20), path: '', kind: 'text',
          startUs: start, durationUs: 2_000_000,
          trimStartUs: 0, speed: 1, volume: 1, text: value
        }))
      } catch (error) {
        fail(error)
      }
    })
  }

  /** 按扩展名判断素材类型：音频 / 图片 / 其余按视频。 */
  function mediaKindOf(path) {
    var lower = String(path || '').toLowerCase()
    if (/\.(mp3|wav|m4a|aac|flac|ogg|opus)$/.test(lower)) return 'audio'
    if (/\.(jpg|jpeg|png|webp|gif|bmp|avif)$/.test(lower)) return 'image'
    return 'video'
  }

  /**
   * 把一个本机绝对路径或已上传素材 URL 加到时间线：按类型找轨道（指定 trackId 且能容纳该类型时优先），
   * 从播放头起找第一个不重叠的位置。
   * @returns 成功加入时返回 true。
   */
  function addMediaPath(path, displayName, trackId) {
    var mediaPath = String(path || '').trim()
    if (mediaPath === '') return false
    var kind = mediaKindOf(mediaPath)
    var track = (trackId ? state.document.tracks.find(function (item) { return item.id === trackId && clipKindFitsTrack(kind, item.kind) }) : null) ||
      state.document.tracks.find(function (item) {
        return item.kind === kind || (kind !== 'audio' && item.kind === 'video')
      }) || state.document.tracks.find(function (item) { return item.kind === (kind === 'audio' ? 'audio' : 'video') })
    if (!track) { fail(new Error(t('noTrackForKind'))); return false }
    var name = displayName || mediaPath.split(/[\\/]/).pop() || mediaPath
    var start = state.document.playheadUs
    var durationUs = 5_000_000
    for (var attempt = 0; attempt < 60 && Core.overlapping(state.document, track.id, start, durationUs).length > 0; attempt += 1) start += durationUs
    try {
      apply(Core.addClip(state.document, {
        trackId: track.id, name: name, path: mediaPath, kind: kind,
        startUs: start, durationUs: durationUs, trimStartUs: 0,
        speed: 1, volume: 1, text: ''
      }))
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }

  /**
   * 按轨道类型从已导入素材里取一项加到时间线（时间线轨道的「＋」按钮 / 双击空白区）。
   * 轨道上不匹配的素材类型不会混入：音频轨只取音频，视频轨取视频或图片。
   */
  function addImportedByKind(trackKind, trackId) {
    if (!trackKind || trackKind === 'text') { addTextClip(); return }
    var pool = (state.importedMedia || []).filter(function (item) {
      return clipKindFitsTrack(item.kind || mediaKindOf(item.path), trackKind)
    })
    var item = pool.find(function (entry) {
      return !trackId || !state.document.clips.some(function (clip) { return clip.trackId === trackId && clip.path === entry.path })
    }) || pool[0]
    if (!item) {
      state.error = t('noImportedForTrack')
      render()
      return
    }
    addMediaPath(item.path, item.name, trackId)
  }

  var importedMediaSeq = 0

  /**
   * 把导入的素材放进左侧「媒体」列表（不直接落到时间线）；同一路径重复导入只保留一项并刷新顺序。
   * @returns 素材条目 id。
   */
  function addImportedMedia(path, displayName) {
    var mediaPath = String(path || '').trim()
    if (mediaPath === '') return ''
    var existing = state.importedMedia.find(function (item) { return item.path === mediaPath })
    if (existing) {
      if (displayName) existing.name = displayName
      existing.updatedAt = new Date().toISOString()
      return existing.id
    }
    importedMediaSeq += 1
    var item = {
      id: 'import-' + importedMediaSeq,
      name: displayName || mediaPath.split(/[\\/]/).pop() || mediaPath,
      path: mediaPath,
      kind: mediaKindOf(mediaPath),
      source: 'import',
      updatedAt: new Date().toISOString()
    }
    state.importedMedia.unshift(item)
    return item.id
  }

  /**
   * 打开「导入素材」弹窗：可选本地文件（上传到工具空间后进入左侧素材列表），也可粘贴本机绝对路径（每行一个）。
   * 用自定义模态框而不是原生 prompt，宿主 iframe 里也能正常工作。
   */
  function openImportDialog() {
    var existing = document.getElementById('dp-import-modal')
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
    var mask = document.createElement('div')
    mask.id = 'dp-import-modal'
    mask.className = 'modal-mask'
    var dialog = document.createElement('div')
    dialog.className = 'modal dp-import-dialog'
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    var title = document.createElement('h2')
    title.textContent = t('mediaImport')
    var hint = document.createElement('div')
    hint.className = 'confirm-body'
    hint.textContent = t('importMediaPrompt')
    var fileRow = document.createElement('div')
    fileRow.className = 'dp-import-row'
    var fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.id = 'dp-import-file'
    fileInput.accept = 'video/*,audio/*,image/*'
    fileInput.multiple = true
    fileInput.className = 'dp-import-file'
    fileRow.appendChild(fileInput)
    var paths = document.createElement('textarea')
    paths.id = 'dp-import-paths'
    paths.className = 'dp-prompt-input'
    paths.rows = 3
    paths.setAttribute('placeholder', t('importMediaPathsPlaceholder'))
    var actions = document.createElement('div')
    actions.className = 'actions'
    var cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'btn'
    cancel.textContent = DP.t('action.cancel')
    var ok = document.createElement('button')
    ok.type = 'button'
    ok.className = 'btn primary'
    ok.textContent = DP.t('action.confirm')
    var close = function () { if (mask.parentNode) mask.parentNode.removeChild(mask) }
    cancel.addEventListener('click', close)
    mask.addEventListener('click', function (event) { if (event.target === mask) close() })
    ok.addEventListener('click', function () {
      var lines = String(paths.value || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean)
      var files = fileInput.files ? Array.prototype.slice.call(fileInput.files) : []
      close()
      lines.forEach(function (line) { addImportedMedia(line) })
      if (lines.length > 0) render()
      if (files.length > 0) {
        // 逐个上传到工具空间；后端返回本机绝对路径（absolutePath）时优先使用，否则退回可预览 URL。
        files.reduce(function (chain, file) {
          return chain.then(function () {
            return DP.upload('/tools/upload', file, {
              name: file.name || 'upload',
              query: 'projectId=' + encodeURIComponent('__tools__'),
              contentType: 'application/octet-stream'
            }).then(function (data) {
              var saved = data && (data.absolutePath || data.url)
              if (!saved) { fail(new Error(t('importFailed') + '：' + ((file && file.name) || ''))); return }
              addImportedMedia(saved, (file && file.name) || (data && data.name) || '')
              render()
            }).catch(function (error) {
              fail(new Error(t('importFailed') + '：' + ((file && file.name) || '') + '（' + (error && error.message ? error.message : String(error)) + '）'))
            })
          })
        }, Promise.resolve())
      }
    })
    actions.appendChild(cancel)
    actions.appendChild(ok)
    dialog.appendChild(title)
    dialog.appendChild(hint)
    dialog.appendChild(fileRow)
    dialog.appendChild(paths)
    dialog.appendChild(actions)
    mask.appendChild(dialog)
    document.body.appendChild(mask)
  }

  function loadLibrary() {
    // 视图每次重绘都会重新 mount；素材库与工程列表只拉一次，否则 loadLibrary → render → mount 会形成死循环。
    if (state.libraryLoaded) return Promise.resolve()
    state.libraryLoaded = true
    DP.api('/aipddcut/library').then(function (data) {
      // 接口顶层就是 { templates, customTemplates, presets, drafts, trashed, errors }；兼容旧的 { library } 形状。
      if (data && Array.isArray(data.drafts)) state.library = data
      else if (data && data.library) state.library = data.library
      render()
    }).catch(function () { /* 素材库不可用时剪辑仍可进行 */ })
    return DP.api('/aipddcut/editor', { action: 'list' }).then(function (data) {
      state.projects = data && data.documents ? data.documents : []
      render()
    }).catch(function () { /* 工程列表不可用时仍可新建并编辑 */ })
  }

  /* ── 播放：预览区按播放头显示当前视频片段 ─────────────────────────── */

  function togglePlay() {
    var next = !state.playing
    if (next) {
      // 播放头停在结尾时点播放，从入点或开头重新开始，而不是立刻结束。
      var end = Core.documentDurationUs(state.document)
      if (end > 0 && state.document.playheadUs >= end) {
        var restartAt = state.document.inUs && state.document.inUs < end ? state.document.inUs : 0
        state.document = Core.seek(state.document, restartAt)
      }
    }
    state.playing = next
    render()
    // 整页重绘会触发视图 unmount（重置 playing 并清掉定时器），重绘后再恢复播放态。
    state.playing = next
    if (next) {
      syncPreviewPlayback()
      tick()
    } else {
      if (timer) { clearTimeout(timer); timer = null }
      pausePreview()
    }
  }

  /** 停止播放：离开剪辑界面或切到设置子页前调用，避免卸载后仍保持播放态。 */
  function stopPlayback() {
    state.playing = false
    if (timer) { clearTimeout(timer); timer = null }
    pausePreview()
  }

  /**
   * 预览地址：本机绝对路径（Windows 盘符或 POSIX 以 / 开头）走同源媒体接口 `aipddcut/editor/media`，
   * 其余（http/https、blob、data、mock:// 等）原样使用。
   */
  function previewSrc(path) {
    var value = String(path || '')
    if (value === '') return ''
    if (/^(https?:|blob:|data:|mock:)/i.test(value)) return value
    if (/^[A-Za-z]:[\\/]/.test(value) || value.charAt(0) === '/') {
      return '/api/drama/aipddcut/editor/media?path=' + encodeURIComponent(value)
    }
    return value
  }

  /** 当前预览素材的真实宽高（仅当属于播放头处的画面片段时有效）。 */
  function currentMediaSize() {
    var clip = currentPreviewClip()
    var size = state.mediaSize
    if (!clip || !size || size.clipId !== clip.id) return null
    if (!(size.width > 0 && size.height > 0)) return null
    return size
  }

  /** 从预览里的 <video>/<img> 读取素材自然尺寸，并刷新预览画幅（不重建元素，不打断播放）。 */
  function captureMediaSize() {
    var clip = currentPreviewClip()
    if (!clip || !clip.path || (clip.kind !== 'video' && clip.kind !== 'image')) return
    var element = clip.kind === 'video'
      ? document.getElementById('sc-preview-video')
      : document.getElementById('sc-preview-image')
    if (!element) return
    var width = Number(clip.kind === 'video' ? element.videoWidth : element.naturalWidth) || 0
    var height = Number(clip.kind === 'video' ? element.videoHeight : element.naturalHeight) || 0
    if (!(width > 0 && height > 0)) return
    var previous = state.mediaSize
    if (previous && previous.clipId === clip.id && previous.width === width && previous.height === height) return
    state.mediaSize = { clipId: clip.id, width: width, height: height }
    applyPreviewRatioStyle()
  }

  /** 把当前比例样式同步到已挂载的预览容器（不重建内部媒体元素）。 */
  function applyPreviewRatioStyle() {
    var monitor = document.querySelector('.jy-ed-monitor')
    if (!monitor) return
    var ratio = previewRatioValue()
    monitor.setAttribute('data-preview-ratio', ratio.label)
    monitor.style.aspectRatio = ratio.w + ' / ' + ratio.h
    monitor.style.setProperty('--jy-preview-ratio', (ratio.w / ratio.h).toFixed(6))
  }

  /** 播放 / 暂停一个媒体元素：jsdom 等环境里 play() 返回 undefined，静默吞掉被浏览器拦截的拒绝。 */
  function playMediaElement(element) {
    var playing = element.play()
    if (playing && typeof playing.catch === 'function') playing.catch(function () { /* 自动播放被浏览器拦截时保持静音预览 */ })
  }

  /** 预览里全部 <video>（多层叠加时会有多个，顶层带 id）。 */
  function previewVideos() {
    var nodes = document.querySelectorAll('.jy-ed-monitor video')
    return Array.prototype.slice.call(nodes)
  }

  /** 音频预览元素表（按片段 id）：不挂进 DOM，避免 syncPreviewDom 替换监视器 HTML 时中断播放。 */
  var previewAudios = {}

  /** 停止并移除不再发声的音频元素，同时清理对应的预览容器。 */
  function stopPreviewAudio(clipId, element) {
    if (element && typeof element.pause === 'function') element.pause()
    if (element) element.removeAttribute('src')
    delete previewAudios[clipId]
  }

  /** 暂停并清空所有预览音频元素（暂停 / 定位 / 停止播放 / 离开剪辑界面时调用，避免残留声音）。 */
  function pausePreviewAudios() {
    Object.keys(previewAudios).forEach(function (clipId) {
      stopPreviewAudio(clipId, previewAudios[clipId])
    })
  }

  /** 预览里全部媒体（视频 + 音频）都暂停。 */
  function pauseAllPreviewMedia() {
    previewVideos().forEach(function (video) {
      if (typeof video.pause === 'function') video.pause()
    })
    pausePreviewAudios()
  }

  /** 按播放头同步单个预览视频元素：同一片段内校正时间，换片段时换源（视频永远静音，与导出忽略视频轨声音一致）。 */
  function syncPreviewVideo(video, clip) {
    if (!video || !clip || !clip.path) return
    if (video.getAttribute('data-clip') !== clip.id) {
      video.setAttribute('data-clip', clip.id)
      video.src = previewSrc(clip.path)
    }
    video.muted = true
    try { video.currentTime = Math.max(0, (state.document.playheadUs - clip.startUs) / 1_000_000) } catch (error) { /* 元数据未就绪时忽略 */ }
    playMediaElement(video)
  }

  /** 当前画面的视频图层（底 → 顶），与预览 DOM 里 <video> 的先后顺序一一对应。 */
  function previewVideoLayers() {
    return previewVisualLayers().filter(function (entry) { return entry.clip.kind === 'video' })
  }

  /** 播放时：按播放头同步所有画面图层（多层视频叠加）与全部发声的音频图层（多轨混音）。 */
  function syncPreviewPlayback() {
    syncPreviewDom()
    var videoLayers = previewVideoLayers()
    var videos = previewVideos()
    for (var i = 0; i < videos.length; i += 1) {
      var entry = videoLayers[i]
      if (entry) syncPreviewVideo(videos[i], entry.clip)
      else if (typeof videos[i].pause === 'function') videos[i].pause()
    }
    var active = {}
    Core.previewAudioLayers(state.document).forEach(function (entry) {
      var clip = entry.clip
      if (!(entry.volume > 0)) return
      active[clip.id] = true
      var audio = previewAudios[clip.id]
      if (!audio) {
        audio = document.createElement('audio')
        audio.setAttribute('data-clip-id', clip.id)
        previewAudios[clip.id] = audio
      }
      audio.setAttribute('data-clip', clip.id)
      var src = previewSrc(clip.path)
      var sourceChanged = audio.getAttribute('src') !== src
      if (sourceChanged) audio.src = src
      audio.volume = Math.min(1, Math.max(0, entry.volume))
      var offsetSec = Math.max(0, (state.document.playheadUs - clip.startUs) / 1_000_000)
      // 新元素 / 换源时定位到播放头；播放中只在明显漂移时校正，避免每 100ms 重置 currentTime 造成卡顿。
      var drift = Math.abs((Number(audio.currentTime) || 0) - offsetSec)
      if (sourceChanged || drift > 0.3) {
        try { audio.currentTime = offsetSec } catch (error) { /* 元数据未就绪时忽略 */ }
      }
      playMediaElement(audio)
    })
    Object.keys(previewAudios).forEach(function (clipId) {
      if (!active[clipId]) stopPreviewAudio(clipId, previewAudios[clipId])
    })
  }

  function pausePreview() {
    pauseAllPreviewMedia()
  }

  /**
   * 暂停状态下移动到某帧：预览视频停在对应时间，避免它一边播一边错过位置。
   * 非播放状态下的定位（点击标尺/轨道/快捷键 / 拖动播放头）都调用它；同时停掉所有音频，避免拖播放头时有残留声音。
   */
  function seekPreviewToPlayhead() {
    syncPreviewDom()
    var videoLayers = previewVideoLayers()
    var videos = previewVideos()
    for (var i = 0; i < videos.length; i += 1) {
      var entry = videoLayers[i]
      var video = videos[i]
      if (entry && entry.clip.path) {
        if (video.getAttribute('data-clip') !== entry.clip.id) {
          video.setAttribute('data-clip', entry.clip.id)
          video.src = previewSrc(entry.clip.path)
        }
        try { video.currentTime = Math.max(0, (state.document.playheadUs - entry.clip.startUs) / 1_000_000) } catch (error) { /* 元数据未就绪时忽略 */ }
      }
    }
    pauseAllPreviewMedia()
  }

  var timer = null
  /** 重新安排下一帧播放计时器。 */
  function scheduleTick() {
    if (timer) clearTimeout(timer)
    timer = setTimeout(tick, 100)
  }

  function tick() {
    if (!state.playing) return
    var end = Core.documentDurationUs(state.document)
    if (state.document.playheadUs >= end) {
      // 循环播放（L）：播到结尾从入点或 0 重新开始。
      if (state.loop && end > 0) {
        var loopStart = state.document.inUs && state.document.inUs < end ? state.document.inUs : 0
        state.document = Core.seek(state.document, loopStart)
        state.renderScope = 'grid'
        render()
        syncPreviewPlayback()
        scheduleTick()
        return
      }
      state.playing = false
      pausePreview()
      render()
      return
    }
    state.document = Core.seek(state.document, state.document.playheadUs + 100_000)
    state.renderScope = 'grid'
    render()
    // 预览视频跟随播放头：同一片段内校正时间，跨片段换源。
    syncPreviewPlayback()
    // 播放头移出可见区时自动滚动跟随。
    var wrap = document.querySelector('.sc-timeline-wrap')
    if (wrap) {
      var px = Core.usToPx(state.view, state.document.playheadUs)
      if (px > wrap.scrollLeft + wrap.clientWidth - 40 || px < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, px - wrap.clientWidth / 3)
    }
    scheduleTick()
  }

  /** 当前画面图层（底 → 顶）：所有未隐藏轨道上覆盖播放头的图片/视频片段，顺序与导出叠加顺序一致。 */
  function previewVisualLayers() {
    return Core.previewVisualLayers(state.document)
  }

  /** 当前文字图层（底 → 顶）：所有未隐藏轨道上覆盖播放头的文字片段。 */
  function previewTextLayers() {
    return Core.previewTextLayers(state.document)
  }

  /** 顶层画面片段（最后叠加的那层）：用于尺寸读取、定格、切割等。没有可显示的画面时返回 undefined。 */
  function currentPreviewClip() {
    var layers = previewVisualLayers()
    if (layers.length === 0) return undefined
    return layers[layers.length - 1].clip
  }

  /** 播放头处的文字片段（最底层的第一条）：叠加在画面预览上。 */
  function currentPreviewTextClip() {
    var layers = previewTextLayers()
    return layers.length > 0 ? layers[0].clip : undefined
  }

  /* ── AI Agent：用自然语言指挥剪辑 ─────────────────────────────────── */

  /** 当前工程的精简摘要，作为 Agent 的上下文（不让模型读整份文档）。 */
  function agentContext() {
    var doc = state.document
    return {
      documentId: state.projectId,
      width: doc.width,
      height: doc.height,
      playheadUs: doc.playheadUs,
      tracks: doc.tracks.map(function (track) { return { id: track.id, kind: track.kind, name: track.name } }),
      clips: doc.clips.map(function (clip) {
        return { id: clip.id, trackId: clip.trackId, name: clip.name, kind: clip.kind, startUs: clip.startUs, durationUs: clip.durationUs }
      })
    }
  }

  function applyAgentOps(ops) {
    var doc = state.document
    var done = []
    ops.forEach(function (op) {
      var action = op && op.action
      try {
        if (action === 'seek') doc = Core.seek(doc, Number(op.positionUs) || 0)
        else if (action === 'move') doc = Core.moveClip(doc, String(op.clipId), String(op.trackId || trackOfClip(doc, op.clipId)), Number(op.startUs) || 0)
        else if (action === 'trim') doc = Core.updateClip(doc, String(op.clipId), { durationUs: Math.max(Core.MIN_CLIP_US, Number(op.durationUs) || 0) })
        else if (action === 'speed') doc = Core.updateClip(doc, String(op.clipId), { speed: Number(op.speed) || 1 })
        else if (action === 'volume') doc = Core.updateClip(doc, String(op.clipId), { volume: Number(op.volume) || 0 })
        else if (action === 'rename') doc = Core.updateClip(doc, String(op.clipId), { name: String(op.name || '片段') })
        else if (action === 'remove') doc = Core.removeClip(doc, String(op.clipId))
        else if (action === 'ripple') doc = Core.rippleDelete(doc, String(op.clipId))
        else if (action === 'split') doc = Core.splitClip(doc, String(op.clipId), Number(op.positionUs) || doc.playheadUs)
        else if (action === 'addTrack') doc = Core.addTrack(doc, op.kind === 'audio' ? 'audio' : 'video')
        else return
        done.push(action + (op.clipId ? ' ' + op.clipId : ''))
      } catch (error) {
        done.push(action + ' 失败：' + (error.message || error))
      }
    })
    state.document = doc
    return done
  }

  function trackOfClip(doc, clipId) {
    var clip = doc.clips.find(function (item) { return item.id === clipId })
    return clip ? clip.trackId : ''
  }

  function runAgent() {
    var agent = state.agent
    var instruction = String(agent.input || '').trim()
    if (instruction === '' || agent.busy) return
    if (!state.projectId) { state.error = t('saveFirst'); render(); return }
    agent.busy = true
    state.error = ''
    render()
    var payload = { documentId: state.projectId, instruction: instruction }
    if (agent.withContext) payload.context = agentContext()
    DP.api('/aipddcut/editor/agent', payload).then(function (data) {
      agent.busy = false
      var ops = (data && data.ops) || []
      var done = applyAgentOps(ops)
      agent.last = (data && data.reply) || ''
      state.note = done.length > 0 ? t('agentApplied', { ops: done.join('，') }) : (agent.last || t('agentNoOps'))
      render()
      persist().catch(function (error) { state.error = error.message; render() })
    }).catch(function (error) {
      agent.busy = false
      state.error = error.message
      render()
    })
  }

  /* ── 工具条动作 ─────────────────────────────────────────────────── */

  var actions = {
    togglePlay: togglePlay,
    seekStart: function () { apply(Core.seek(state.document, 0)); seekPreviewToPlayhead() },
    seekEnd: function () { apply(Core.seek(state.document, Core.documentDurationUs(state.document))); seekPreviewToPlayhead() },
    undo: function () { apply(Core.undo(state.document)) },
    redo: function () { apply(Core.redo(state.document)) },
    split: function () {
      var clip = currentPreviewClip()
      if (!clip) return
      try { apply(Core.splitClip(state.document, clip.id, state.document.playheadUs)) } catch (error) { fail(error) }
    },
    remove: function () {
      if (state.selectedId) { apply(Core.removeClip(state.document, state.selectedId)); state.selectedId = '' }
    },
    ripple: function () {
      if (!state.selectedId) return
      apply(Core.rippleDelete(state.document, state.selectedId))
      state.selectedId = ''
    },
    duplicate: function () {
      if (!state.selectedId) return
      try {
        var result = Core.duplicateClip(state.document, state.selectedId)
        state.selectedId = result.clip.id
        apply(result.document)
      } catch (error) { fail(error) }
    },
    addTrackVideo: function () { apply(Core.addTrack(state.document, 'video')) },
    addTrackAudio: function () { apply(Core.addTrack(state.document, 'audio')) },
    zoomIn: function () { state.view = Core.zoom(state.view, 1.5, state.document.playheadUs); render() },
    zoomOut: function () { state.view = Core.zoom(state.view, 1 / 1.5, state.document.playheadUs); render() },
    zoomFit: function () {
      var wrap = document.querySelector('.sc-timeline-wrap')
      var width = wrap ? wrap.clientWidth - 168 : 900
      state.view = Core.fitView(state.document, width)
      render()
    },
    addText: addTextClip,
    aiPolish: function () {
      if (!state.projectId) { state.error = t('saveFirst'); render(); return }
      state.busy = true
      render()
      DP.api('/aipddcut/editor/polish', { documentId: state.projectId }).then(function (data) {
        state.busy = false
        if (data && data.document) state.document = Object.assign({}, state.document, {
          tracks: data.document.tracks, clips: data.document.clips
        })
        state.note = t('polished', { count: (data && data.changed) || 0 })
        render()
      }).catch(fail)
    },
    saveDraft: function () {
      if (!state.projectId) { state.error = t('saveFirst'); render(); return }
      state.busy = true
      render()
      DP.api('/aipddcut/editor', { action: 'export', documentId: state.projectId, install: true }).then(function (data) {
        state.busy = false
        state.note = data && data.installed ? t('exportedInstalled', { dir: data.installed.draftDir }) : t('exported', { dir: (data && data.draftDir) || '' })
        render()
      }).catch(fail)
    },
    /** 打开导出设置面板；没有导出面板脚本时直接走旧的一键导出。 */
    openExport: function () {
      if (!window.JianyingExport || typeof window.JianyingExport.renderModal !== 'function') {
        actions.saveDraft()
        return
      }
      if (!state.projectId) { state.error = t('saveFirst'); render(); return }
      // 草稿导出接口以时间线内容为准：空时间线打开弹窗只会看到禁用的导出按钮与错误提示。
      if (Core.documentDurationUs(state.document) <= 0) { DP.setMessage('info', t('exportEmptyTimeline')); return }
      if (!state.exportSettings) state.exportSettings = window.JianyingExport.defaults()
      state.exportOpen = true
      render()
    },
    closeExport: function () {
      state.exportOpen = false
      render()
    },
    /** 按导出面板当前设置执行导出（先保存文档，再导出草稿并安装到剪映）。 */
    confirmExport: function () {
      if (state.busy) return
      var dialog = document.querySelector('.jy-ex-dialog')
      var exporter = window.JianyingExport
      if (!dialog || !exporter || typeof exporter.readSettings !== 'function') return
      var settings = exporter.readSettings(dialog)
      state.exportSettings = settings
      var request = typeof exporter.toRequest === 'function' ? exporter.toRequest(settings, state.document) : {}
      if (!state.projectId) { state.error = t('saveFirst'); render(); return }
      state.busy = true
      render()
      persist().then(function () {
        return DP.api('/aipddcut/editor', {
          action: 'export',
          documentId: state.projectId,
          install: true,
          name: request.name || undefined,
          width: request.width || undefined,
          height: request.height || undefined,
          codec: request.codec || undefined,
          quality: request.quality || undefined,
          loudness: request.loudness || undefined,
          includeAudio: request.includeAudio,
          format: request.format || undefined,
          shape: request.shape || undefined,
          resolution: request.resolution || undefined,
          rangeOnly: request.rangeOnly === true
        })
      }).then(function (data) {
        state.busy = false
        state.exportOpen = false
        state.note = data && data.installed ? t('exportedInstalled', { dir: data.installed.draftDir }) : t('exported', { dir: (data && data.draftDir) || '' })
        // 有真实渲染成品时自动触发浏览器下载（MP4 / WAV / FCPXML）。
        if (data && data.rendered && data.rendered.file && data.rendered.format) {
          var fileName = String(data.rendered.file).split(/[\\/]/).pop() || ('export.' + data.rendered.format)
          var url = '/api/drama/aipddcut/editor/export?documentId=' + encodeURIComponent(state.projectId) +
            '&file=' + encodeURIComponent(fileName)
          var link = document.createElement('a')
          link.href = url
          link.download = fileName
          link.rel = 'noopener'
          document.body.appendChild(link)
          link.click()
          document.body.removeChild(link)
        }
        render()
      }).catch(function (error) {
        state.busy = false
        state.error = error && error.message ? error.message : String(error)
        render()
      })
    },
    openJianying: function () {
      DP.api('/aipddcut/automation/open-editor', { editor: 'auto' }).then(function () {
        state.note = t('jianyingOpened')
        render()
      }).catch(fail)
    },
    newProject: function () {
      var start = function () {
        state.document = Core.createDocument()
        state.projectId = ''
        state.selected = []
        state.selectedId = ''
        state.note = t('newProjectDone')
        resetPreviewRatio()
        render()
      }
      if (state.document.clips.length === 0) { start(); return }
      DP.confirm(t('newProjectConfirm'), { confirmLabel: DP.t('action.continue') }).then(function (yes) {
        if (yes) start()
      })
    },
    loadProject: function (button) {
      var id = button.getAttribute('data-id') || ''
      if (id === '') return
      DP.api('/aipddcut/editor', { action: 'get', documentId: id }).then(function (data) {
        var record = data && data.document
        if (!record) return
        state.document = documentFromRecord(record)
        state.projectId = record.id
        state.selected = []
        state.selectedId = ''
        resetPreviewRatio()
        render()
      }).catch(fail)
    },
    /** 导出工程文件（Premiere XML / FCPXML / EDL）并下载：不依赖剪映安装，给其他剪辑软件用。 */
    exportNle: function (format) {
      if (!state.projectId) { state.error = t('saveFirst'); render(); return }
      state.busy = true
      render()
      DP.api('/aipddcut/nle-export', { projectId: state.projectId, format: format }).then(function (data) {
        state.busy = false
        if (!data || typeof data.content !== 'string') { state.error = t('exportNleFailed'); render(); return }
        var blob = new Blob([data.content], { type: 'text/plain;charset=utf-8' })
        var url = URL.createObjectURL(blob)
        var link = document.createElement('a')
        link.href = url
        link.download = (state.document.name || 'project') + (data.extension || '.xml')
        document.body.appendChild(link)
        link.click()
        document.body.removeChild(link)
        setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
        state.note = t('exportNleDone', { format: format })
        render()
      }).catch(fail)
    }
  }

  /* ── 渲染 ───────────────────────────────────────────────────────── */

  var UI = window.EditorUI || {}
  var ICON = UI.ICON || {}

  /** 帧时间码 HH:MM:SS:FF；editor-ui.js 未加载时退回核心的毫秒时间码。 */
  function frameTimecode(us) {
    if (typeof UI.frameTimecode === 'function') return UI.frameTimecode(us, state.document.fps)
    return Core.timecode(us, true)
  }

  /** 片段的悬停提示：名称 + 起止时间码。 */
  function clipTitle(clip) {
    if (typeof UI.clipTitle === 'function') return UI.clipTitle(clip)
    return clip.name + ' · ' + Core.timecode(clip.startUs, true) + ' → ' + Core.timecode(clip.startUs + clip.durationUs, true)
  }

  function selectedClip() {
    return state.document.clips.find(function (item) { return item.id === state.selectedId })
  }

  /**
   * 分离选中视频片段的音频（mode='audio' 分离音频，mode='vocal' 人声分离）。
   * 流程：先保存当前工程（未建工程时自动创建）→ 请求服务端用 ffmpeg 生成新音频文件 →
   * 本地用 Core.planSeparatedClips 规划新片段/轨道（保留撤销历史）→ apply 提交并保存。
   * 进行中 state.busy=true、按钮禁用并显示提示；失败走 fail(error) 显示中文错误。
   */
  function separateSelectedAudio(mode) {
    var clip = selectedClip()
    if (!clip) { DP.setMessage('info', t('needSelectClip')); return }
    if (!Core.canSeparateAudio(clip)) { DP.setMessage('info', t('separateNeedVideo')); return }
    if (state.busy) { DP.setMessage('info', t('separateBusy')); return }
    state.busy = true
    state.error = ''
    state.note = mode === 'vocal' ? t('vocalSeparating') : t('separating')
    render()
    var clipId = clip.id
    ensureProject()
      .then(function (id) { if (id) return persist(); return null })
      .then(function () {
        if (!state.projectId) throw new Error(t('separateNeedProject'))
        return DP.api('/aipddcut/editor', {
          action: 'separateAudio',
          documentId: state.projectId,
          clipId: clipId,
          mode: mode
        })
      })
      .then(function (data) {
        state.busy = false
        var files = data && Array.isArray(data.files) ? data.files : []
        if (files.length === 0) throw new Error(t('separateEmpty'))
        var planned = Core.planSeparatedClips(state.document, clipId, files)
        var names = planned.clips.map(function (item) { return item.name }).join('、')
        state.selected = planned.clips.map(function (item) { return item.id })
        state.selectedId = planned.clips.length > 0 ? planned.clips[0].id : ''
        state.note = mode === 'vocal' ? t('vocalSeparateDone', { names: names }) : t('separateAudioDone', { names: names })
        apply(planned.document)
        if (data && data.engine === 'ffmpeg-center-side') DP.setMessage('info', t('vocalApproxNote'))
      })
      .catch(function (error) {
        state.busy = false
        state.note = ''
        fail(error)
      })
  }

  function field(clip, key, fallback) {
    return clip && clip[key] !== undefined && clip[key] !== null ? clip[key] : fallback
  }

  /** 顶栏：菜单▾ | 项目名 | 回到创作首页 / 设置 | AI Agent | 导出 | 关闭。 */
  function topbarHtml() {
    return '<div class="jy-ed-topbar">' +
      '<div class="jy-ed-topbar-left">' +
      '<button type="button" class="jy-ed-menubtn" data-act="editor:toggleMenu">' + esc(t('menuButton')) + '<span class="jy-ed-caret">' + (ICON.caret || '') + '</span></button>' +
      '</div>' +
      '<div class="jy-ed-topbar-center" title="' + esc(state.document.name || state.projectId || t('untitled')) + '">' +
      esc(state.document.name || state.projectId || t('untitled')) +
      '</div>' +
      '<div class="jy-ed-topbar-right">' +
      '<button type="button" class="jy-ed-topbtn jy-ed-backhome" data-act="editor:backHome" title="' + esc(t('backToCreationHome')) + '" aria-label="' + esc(t('backToCreationHome')) + '">' + (ICON.backHome || '') + '<span>' + esc(t('backToCreationHome')) + '</span></button>' +
      '<button type="button" class="jy-ed-topbtn" data-act="editor:openSettings" title="' + esc(t('openSettings')) + '">' + (ICON.settings || '') + '</button>' +
      '<span class="jy-ed-topsep"></span>' +
      '<button type="button" class="jy-ed-topbtn jy-ed-ai" data-act="editor:openAiAgent" title="' + esc(t('openAiAgent')) + '" aria-label="' + esc(t('openAiAgent')) + '">' + (ICON.agent || '') + '<span>' + esc(t('openAiAgent')) + '</span></button>' +
      '<span class="jy-ed-topsep"></span>' +
      '<button type="button" class="jy-ed-export" data-act="editor:openExport" title="' + esc(t('toolSave')) + '">' + (ICON.export || '') + '<span>' + esc(t('exportButton')) + '</span></button>' +
      '<span class="jy-ed-topsep"></span>' +
      '<button type="button" class="jy-ed-winbtn" data-act="editor:winClose" title="' + esc(t('winClose')) + '">' + (ICON.winClose || '') + '</button>' +
      '</div></div>' +
      menuDropdownHtml()
  }

  /** 顶栏「菜单 ▾」下拉：保留旧工具条上的全部能力（新建/打开工程、导出 NLE、AI 等）。 */
  function menuDropdownHtml() {
    if (!state.menuOpen) return ''
    var entries = [
      ['newProject', t('toolNewProject')],
      ['openExport', t('toolSave')],
      ['openJianying', t('toolOpenJianying')],
      ['addText', t('toolText')],
      ['addTrackVideo', t('toolAddVideoTrack')],
      ['addTrackAudio', t('toolAddAudioTrack')],
      ['aiPolish', t('toolPolish')],
      ['toggleAgent', t('agentButton')],
      ['addMarker', t('menuAddMarker') + ' (M)'],
      ['setIn', t('inPoint') + ' (I)'],
      ['setOut', t('outPoint') + ' (O)'],
      ['clearInOut', t('clearInOut') + ' (Shift+X)'],
      ['closeAllGaps', t('menuCloseAllGaps')],
      ['evenOutLevels', t('menuEvenLevels')],
      ['exportPremiere', t('toolExportPremiere')],
      ['exportFcp', t('toolExportFcp')],
      ['exportEdl', t('toolExportEdl')]
    ]
    var projects = (state.projects || []).slice(0, 8).map(function (item) {
      return '<button type="button" class="jy-ed-menu-item' + (item.id === state.projectId ? ' is-on' : '') +
        '" data-act="editor:loadProject" data-id="' + esc(item.id) + '">' + esc(item.id) +
        '<span>' + esc(item.clips + ' · ' + Core.timecode(item.durationUs || 0, true)) + '</span></button>'
    }).join('')
    return '<div class="sc-menu-pop jy-ed-menu-pop">' +
      entries.map(function (entry) {
        return '<button type="button" data-act="editor:' + entry[0] + '">' + esc(entry[1]) + '</button>'
      }).join('') +
      '<div class="jy-ed-menu-sep"></div>' +
      '<div class="jy-ed-menu-label">' + esc(t('projectsTitle')) + '</div>' +
      (projects || '<div class="jy-ed-menu-empty">' + esc(t('projectsEmpty')) + '</div>') +
      '<div class="jy-ed-menu-sep"></div>' +
      '<button type="button" data-act="editor:backHome">' + esc(t('backHome')) + '</button>' +
      '</div>'
  }

  /** 时间线工具条：左=指针/撤销重做/剪辑操作；右=吸附开关/循环/缩放/AI Agent。只保留有真实功能的按钮。 */
  function timelineToolbarHtml() {
    var buttons = [
      ['undo', 'undo', t('toolUndo')],
      ['redo', 'redo', t('toolRedo')],
      ['split', 'split', t('toolSplit')],
      ['remove', 'trash', t('toolRemove')],
      ['ripple', 'splitLeft', t('toolRipple')],
      ['duplicate', 'splitRight', t('toolDuplicate')],
      ['freeze', 'freeze', t('toolFreeze')]
    ]
    return '<div class="sc-toolbar jy-ed-toolbar">' +
      '<div class="jy-ed-toolbar-left">' +
      '<button type="button" class="jy-ed-tool' + (state.cutMode ? ' is-on' : '') + '" data-act="editor:toggleCut" title="' + esc(t('toolCut')) + '">' + (ICON.pointer || '') +
      '<span class="jy-ed-caret">' + (ICON.caret || '') + '</span></button>' +
      '<span class="jy-ed-toolsep"></span>' +
      buttons.map(function (item) {
        return '<button type="button" class="jy-ed-tool" data-act="editor:' + item[0] + '" title="' + esc(item[2]) + '">' + (ICON[item[1]] || '') + '</button>'
      }).join('') +
      '</div>' +
      '<div class="jy-ed-toolbar-right">' +
      '<button type="button" class="jy-ed-tool jy-ed-tool-toggle' + (state.snap ? ' is-on' : '') + '" data-act="editor:toggleSnap" title="' + esc(t('toolSnap')) + '">' + (ICON.autoSnap || '') + '</button>' +
      '<button type="button" class="jy-ed-tool jy-ed-tool-toggle' + (state.loop ? ' is-on' : '') + '" data-act="editor:toggleLoop" title="' + esc(t('toolLoop')) + '">' + (ICON.loop || '') + '</button>' +
      '<span class="jy-ed-toolsep"></span>' +
      '<button type="button" class="jy-ed-tool jy-ed-tool-ai' + (state.agent.open ? ' is-on' : '') + '" data-act="editor:toggleAgent" title="' + esc(t('agentButton')) + '">' + (ICON.agent || '') + '</button>' +
      '<button type="button" class="jy-ed-tool" data-act="editor:zoomFit" title="' + esc(t('toolZoomFit')) + '">' + (ICON.rulerZoom || '') + '</button>' +
      '<button type="button" class="jy-ed-tool" data-act="editor:zoomOut" title="' + esc(t('toolZoomOut')) + '">' + (ICON.zoomOut || '') + '</button>' +
      '<input class="sc-zoom-slider jy-ed-zoom" type="range" min="2" max="400" step="1" value="' + Math.round(state.view.pixelsPerSecond) +
      '" data-act="editor:zoomSlider" title="' + esc(t('zoomLevel', { n: Math.round(state.view.pixelsPerSecond) })) + '" />' +
      '<button type="button" class="jy-ed-tool" data-act="editor:zoomIn" title="' + esc(t('toolZoomIn')) + '">' + (ICON.zoomIn || '') + '</button>' +
      '</div></div>'
  }

  function agentHtml() {
    var agent = state.agent
    if (!agent.open) return ''
    return '<div class="sc-agent">' +
      '<div class="sc-agent-head"><strong>' + esc(t('agentTitle')) + '</strong>' +
      '<label class="sc-field"><input type="checkbox" data-act="editor:agentContext" data-key="withContext"' + (agent.withContext ? ' checked' : '') + ' /> ' +
      esc(t('agentContext')) + '</label></div>' +
      '<div class="sc-agent-row">' +
      '<input class="sc-agent-input" type="text" data-agent-input value="' + esc(agent.input) + '" placeholder="' + esc(t('agentPlaceholder')) + '" />' +
      '<button class="sc-tool" data-act="editor:agentRun"' + (agent.busy ? ' disabled' : '') + '>' + esc(agent.busy ? t('agentRunning') : t('agentRun')) + '</button>' +
      '</div>' +
      (agent.last ? '<div class="sc-agent-reply">' + esc(agent.last) + '</div>' : '') +
      '<div class="sc-agent-hint">' + esc(t('agentHint')) + '</div>' +
      '</div>'
  }

  /** 预览变换样式：位置按画布宽高百分比（cqw / cqh），与导出渲染的像素偏移一致。 */
  function previewTransform(clip) {
    var scale = field(clip, 'scale', 100) / 100
    var offsetX = field(clip, 'positionX', 0)
    var offsetY = field(clip, 'positionY', 0)
    var rotation = field(clip, 'rotation', 0)
    var opacity = field(clip, 'opacity', 1)
    return 'transform:translate(' + esc(offsetX) + 'cqw, ' + esc(offsetY) + 'cqh) scale(' + esc(scale) +
      ') rotate(' + esc(rotation) + 'deg);opacity:' + esc(opacity) + ';'
  }

  /** 预览图层上的四个缩放手柄（仅选中时可见）。 */
  function previewHandlesHtml() {
    return ['nw', 'ne', 'sw', 'se'].map(function (corner) {
      return '<span class="jy-ed-transform-handle is-' + corner + '" data-preview-corner="' + corner + '"></span>'
    }).join('')
  }

  /** 当前画面片段 / 文字片段是否被选中：选中时预览里显示剪映式的选中框与控制点。 */
  function isPreviewSelected(clip) {
    return Boolean(clip && state.selected && state.selected.indexOf(clip.id) >= 0)
  }

  /** 预览里每个画面图层的 HTML：底层不带 id，只有同类里最顶层的元素带 #sc-preview-image / #sc-preview-video。 */
  function previewVisualLayerHtml(entry, hasTopImage, hasTopVideo) {
    var clip = entry.clip
    var selected = isPreviewSelected(clip)
    var content = clip.kind === 'image'
      ? '<img' + (hasTopImage ? ' id="sc-preview-image"' : '') + ' class="sc-preview-image" src="' + esc(previewSrc(clip.path)) + '" alt="" />'
      : '<video' + (hasTopVideo ? ' id="sc-preview-video"' : '') + ' src="' + esc(previewSrc(clip.path)) + '" muted></video>'
    return '<div class="jy-ed-preview-layer is-media is-' + esc(clip.kind) + (selected ? ' is-selected' : '') +
      '" data-preview-clip="' + esc(clip.id) + '" data-preview-kind="' + esc(clip.kind) + '" style="' + esc(previewTransform(clip)) + '">' +
      content + (selected ? previewHandlesHtml() : '') + '</div>'
  }

  /** 预览里每个文字图层的 HTML（叠加在画面之上，按文档顺序）。 */
  function previewTextLayerHtml(clip) {
    var selected = isPreviewSelected(clip)
    // 字号 / 描边是文档画布像素（如 1080 宽画布上的 60px），预览里按预览宽度等比换算成 cqw。
    var docWidth = Math.max(1, Number(state.document.width) || 1080)
    var fontSize = Math.max(10, Number(field(clip, 'fontSize', 60)) || 60)
    var outlineWidth = Math.max(0, Number(field(clip, 'outlineWidth', 6)) || 0)
    var textStyle =
      'color:' + esc(field(clip, 'color', '#ffffff')) + ';' +
      'font-size:' + esc((fontSize / docWidth * 100).toFixed(3)) + 'cqw;' +
      'font-weight:' + (field(clip, 'bold', false) ? '700' : '400') + ';' +
      'text-shadow:0 0 ' + esc((outlineWidth / docWidth * 100).toFixed(3)) + 'cqw ' + esc(field(clip, 'outlineColor', '#000000')) + ';'
    return '<div class="jy-ed-preview-layer is-text' + (selected ? ' is-selected' : '') +
      '" data-preview-clip="' + esc(clip.id) + '" data-preview-kind="text" style="' + esc(previewTransform(clip)) + '">' +
      '<div class="sc-preview-text" style="' + esc(textStyle) + '">' + esc(clip.text) + '</div>' +
      (selected ? previewHandlesHtml() : '') + '</div>'
  }

  /**
   * 预览区 DOM：严格按轨道设置渲染——
   * 画面层取 Core.previewVisualLayers（未隐藏轨道的所有图片/视频片段，底 → 顶叠加，与导出顺序一致）；
   * 文字层取 Core.previewTextLayers（未隐藏轨道的文字片段）；
   * 视频元素永远 muted（导出只混音频轨，忽略视频轨的声音）；音频由播放函数里的 <audio> 元素负责。
   */
  function previewHtml() {
    var visualLayers = previewVisualLayers()
    var textLayers = previewTextLayers()
    var lastImageIndex = -1
    var lastVideoIndex = -1
    visualLayers.forEach(function (entry, index) {
      if (entry.clip.kind === 'image') lastImageIndex = index
      else if (entry.clip.kind === 'video') lastVideoIndex = index
    })
    var body = visualLayers.map(function (entry, index) {
      return previewVisualLayerHtml(entry, index === lastImageIndex, index === lastVideoIndex)
    }).join('')
    var textHtml = textLayers.map(function (entry) { return previewTextLayerHtml(entry.clip) }).join('')
    var topClip = currentPreviewClip()
    var mediaClip = topClip && topClip.path && (topClip.kind === 'video' || topClip.kind === 'image') ? topClip : null
    var firstTextClip = textLayers.length > 0 ? textLayers[0].clip : null
    var ratio = previewRatioValue()
    var aspect = ratio.w + ' / ' + ratio.h
    return '<div class="sc-monitor jy-ed-monitor" data-preview-ratio="' + esc(ratio.label) +
      '" data-preview-clip="' + esc(mediaClip ? mediaClip.id : '') +
      '" data-preview-kind="' + esc(mediaClip ? mediaClip.kind : '') +
      '" data-preview-text="' + esc(firstTextClip ? firstTextClip.id : '') +
      '" data-preview-layers="' + esc(previewLayersSignature()) +
      '" style="aspect-ratio:' + aspect + ';--jy-preview-ratio:' + (ratio.w / ratio.h).toFixed(6) + '">' +
      (body || textHtml ? '' : '<div class="sc-preview-empty" aria-hidden="true"></div>') + body + textHtml + '</div>'
  }

  /**
   * 当前预览图层集合的签名：所有画面层与文字层的 id（按叠加顺序）+ 选中态。
   * 任一图层进出、换序或选中态变化都会改变签名，供 syncPreviewDom 判断是否需要重建预览 DOM。
   */
  function previewLayersSignature() {
    var parts = ['v']
    previewVisualLayers().forEach(function (entry) {
      parts.push(entry.clip.id + (isPreviewSelected(entry.clip) ? '*' : ''))
    })
    parts.push('t')
    previewTextLayers().forEach(function (entry) {
      parts.push(entry.clip.id + (isPreviewSelected(entry.clip) ? '*' : ''))
    })
    return parts.join(',')
  }

  /**
   * 播放 / 定位跨到另一个片段时局部替换预览区（例如视频切到图片、多层叠加变化或文字轨变化），
   * 只更新 `.jy-ed-monitor`，不整页重绘，也不打断正在播放的 `<video>`。
   */
  function syncPreviewDom() {
    var monitor = document.querySelector('.jy-ed-monitor')
    if (!monitor) return false
    var clip = currentPreviewClip()
    var mediaClip = clip && clip.path && (clip.kind === 'video' || clip.kind === 'image') ? clip : null
    var textClip = currentPreviewTextClip()
    var clipId = mediaClip ? mediaClip.id : ''
    var kind = mediaClip ? mediaClip.kind : ''
    var textId = textClip ? textClip.id : ''
    var signature = previewLayersSignature()
    if (monitor.getAttribute('data-preview-clip') === clipId &&
        monitor.getAttribute('data-preview-kind') === kind &&
        monitor.getAttribute('data-preview-text') === textId &&
        monitor.getAttribute('data-preview-layers') === signature) return false
    // 替换监视器前先暂停旧 <video>：被移出 DOM 的元素若仍在播放会变成幽灵声音。
    previewVideos().forEach(function (video) {
      if (typeof video.pause === 'function') video.pause()
    })
    monitor.outerHTML = previewHtml()
    return true
  }

  /** 预览比例：'original' 用当前素材原始比例，否则是 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / custom 之一。 */
  function previewRatio() {
    if (state.ratio && state.ratio !== 'original') return state.ratio
    return 'original'
  }

  /** 解析 'W:H' 形式的比例；非法返回 null。 */
  function parseRatio(text) {
    var match = /^\s*(\d+(?:\.\d+)?)\s*[:/xX×]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(text || ''))
    if (!match) return null
    var w = Number(match[1])
    var h = Number(match[2])
    if (!(w > 0 && h > 0 && w <= 10000 && h <= 10000)) return null
    return { w: w, h: h }
  }

  /**
   * 当前预览比例的数值与标签：original（当前素材原始比例；元数据未就绪时回退文档画幅）/
   * 预设比例 / custom（自定义比例）。
   */
  function previewRatioValue() {
    var ratio = previewRatio()
    if (ratio === 'original') {
      var media = currentMediaSize()
      if (media) return { w: media.width, h: media.height, label: 'original' }
      var dw = Math.max(1, Number(state.document.width) || 1080)
      var dh = Math.max(1, Number(state.document.height) || 1920)
      return { w: dw, h: dh, label: 'original' }
    }
    if (ratio === 'custom') {
      var custom = parseRatio(state.customRatio) || parseRatio('16:9') || { w: 16, h: 9 }
      return { w: custom.w, h: custom.h, label: state.customRatio || '16:9' }
    }
    var parsed = parseRatio(ratio) || { w: 16, h: 9 }
    return { w: parsed.w, h: parsed.h, label: String(ratio) }
  }

  function rulerHtml() {
    var width = Math.max(600, (Core.documentDurationUs(state.document) / 1_000_000 + 4) * state.view.pixelsPerSecond)
    var step = state.view.pixelsPerSecond >= 120 ? 1 : state.view.pixelsPerSecond >= 40 ? 5 : 10
    var marks = []
    for (var second = 0; second * state.view.pixelsPerSecond < width; second += step) {
      var px = Core.usToPx(state.view, second * 1_000_000)
      if (px < 0) continue
      var label = '00:' + String(second).padStart(2, '0')
      marks.push('<span class="sc-tick" style="left:' + px + 'px"><i>' + label + '</i></span>')
    }
    return '<div class="sc-ruler" style="width:' + width + 'px;height:' + RULER_H + 'px">' + marks.join('') +
      markersHtml() + inOutHtml() +
      '<span class="sc-playhead" style="left:' + Core.usToPx(state.view, state.document.playheadUs) + 'px">' +
      '<span class="jy-ed-playhead-head"></span></span></div>'
  }

  /** 时间线标记：标尺上的小旗标，点击打开编辑弹层。 */
  function markersHtml() {
    var ops = window.JianyingEditOps
    if (!ops || typeof ops.listMarkers !== 'function') return ''
    var colors = ops.MARKER_COLOR_HEX || {}
    return ops.listMarkers(state.document).map(function (marker) {
      var px = Core.usToPx(state.view, marker.timeUs)
      var color = colors[marker.color] || colors.yellow || '#F2B33D'
      return '<button type="button" class="jy-ed-marker' + (state.markerEditId === marker.id ? ' is-open' : '') +
        '" style="left:' + px + 'px" data-act="editor:openMarker" data-id="' + esc(marker.id) +
        '" title="' + esc(marker.name || t('markerDefault')) + '"><i style="background:' + esc(color) + '"></i></button>'
    }).join('')
  }

  /** 入出点括号：标尺上显示 `[` 与 `]`，时间线上用遮罩把范围外压暗。 */
  function inOutHtml() {
    var doc = state.document
    var html = ''
    if (doc.inUs !== undefined && doc.inUs !== null) {
      html += '<span class="jy-ed-inout is-in" style="left:' + Core.usToPx(state.view, doc.inUs) + 'px" data-act="editor:clearIn" title="' + esc(t('inPoint')) + '">[</span>'
    }
    if (doc.outUs !== undefined && doc.outUs !== null) {
      html += '<span class="jy-ed-inout is-out" style="left:' + Core.usToPx(state.view, doc.outUs) + 'px" data-act="editor:clearOut" title="' + esc(t('outPoint')) + ']">]</span>'
    }
    return html
  }

  /** 时间线入出点范围外的压暗遮罩（减少轨道区里范围外内容的视觉权重）。 */
  function rangeMasksHtml(width) {
    var doc = state.document
    var html = ''
    if (doc.inUs !== undefined && doc.inUs !== null && doc.inUs > 0) {
      html += '<span class="jy-ed-range-mask" style="left:' + TRACK_HEAD_W + 'px;width:' + Math.max(0, Core.usToPx(state.view, doc.inUs)) + 'px"></span>'
    }
    if (doc.outUs !== undefined && doc.outUs !== null) {
      var outPx = Core.usToPx(state.view, doc.outUs)
      html += '<span class="jy-ed-range-mask" style="left:' + (TRACK_HEAD_W + outPx) + 'px;width:' + Math.max(0, width - outPx) + 'px"></span>'
    }
    return html
  }

  /**
   * 时间线上的音频波形柱状图：由片段 id 派生的确定性伪随机，高度代表音量起伏、底边对齐，
   * 柱数与时长成正比并铺满片段宽度（仅作视觉提示，不参与逻辑，不随每次渲染抖动）。
   */
  function waveformHtml(clip) {
    var seed = 0
    var text = String(clip.id || clip.name || '')
    for (var i = 0; i < text.length; i += 1) seed = (seed * 31 + text.charCodeAt(i)) % 9973
    var bars = []
    var count = Math.max(8, Math.min(240, Math.round((clip.durationUs / 1_000_000) * 24)))
    for (var b = 0; b < count; b += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      var level = 0.18 + ((seed >> 8) % 1000) / 1000 * 0.82
      bars.push('<i style="height:' + Math.round(level * 100) + '%"></i>')
    }
    return '<span class="jy-ed-wave" aria-hidden="true">' + bars.join('') + '</span>'
  }

  /** 视频片段的缩略帧条：占位帧格，与图片片段的真实缩略图平铺区分。 */
  function videoThumbsHtml() {
    return '<span class="jy-ed-thumbs jy-ed-thumbs-video" aria-hidden="true">' + new Array(14).join('<i></i>') + '</span>'
  }

  /** 图片片段的缩略图平铺：同一个图片素材（previewSrc）重复排列，宽度不足时只保留能放下的张数。 */
  function imageThumbsHtml(clip, width) {
    var src = previewSrc(clip.path)
    if (!src) return ''
    var cellW = 48
    var count = Math.max(1, Math.min(40, Math.ceil(width / cellW)))
    var cells = []
    for (var i = 0; i < count; i += 1) {
      cells.push('<span class="jy-ed-img-frame"><img src="' + esc(src) + '" alt="" loading="lazy" /></span>')
    }
    return '<span class="jy-ed-thumbs jy-ed-thumbs-image" aria-hidden="true">' + cells.join('') + '</span>'
  }

  /**
   * 片段的显示类型：轨道类型与片段类型不匹配（历史文档里的错误数据）时，音频轨只按音频样式显示、
   * 文字轨只按文字样式显示；音频轨永远不渲染视频画面/缩略图。视频轨保留片段自身类型。
   */
  function displayKindOf(clip, trackKind) {
    if (trackKind === 'audio') return 'audio'
    if (trackKind === 'text') return 'text'
    if (clip.kind === 'audio' || clip.kind === 'text') return clip.kind
    return clip.kind === 'image' ? 'image' : 'video'
  }

  function clipHtml(clip, trackKind) {
    var left = Core.usToPx(state.view, clip.startUs)
    var width = Math.max(6, (clip.durationUs / 1_000_000) * state.view.pixelsPerSecond)
    var selected = state.selected.indexOf(clip.id) >= 0
    var kind = displayKindOf(clip, trackKind)
    var kindClass = clipKindClass(kind)
    var background = clipBackground(kind, selected)
    var durationLabel = UI.frameTimecode ? UI.frameTimecode(clip.durationUs, state.document.fps) : Core.timecode(clip.durationUs, true)
    var inner = kind === 'audio'
      ? waveformHtml(clip)
      : kind === 'image'
        ? imageThumbsHtml(clip, width)
        : kind === 'video'
          ? videoThumbsHtml()
          : ''
    var tags = (clip.reversed ? ' ⇄' : '') + (clip.freezeFrame ? ' ❄' : '')
    return '<div class="sc-clip jy-ed-clip' + kindClass + (selected ? ' selected' : '') +
      (clip.reversed ? ' is-reversed' : '') + (clip.freezeFrame ? ' is-frozen' : '') +
      '" data-act="editor:selectClip" data-id="' + esc(clip.id) +
      '" data-kind="' + esc(kind) +
      '" title="' + esc(clipTitle(clip)) +
      '" style="left:' + left + 'px;width:' + width +
      'px;background:' + background + '"><span class="sc-clip-handle left" data-handle="trim-start" data-id="' + esc(clip.id) + '"></span>' +
      inner +
      '<span class="sc-clip-label">' + esc(clip.name) + esc(tags) +
      (width > 96 ? '  ' + esc(durationLabel) : '') + '</span>' +
      '<span class="sc-clip-handle right" data-handle="trim-end" data-id="' + esc(clip.id) + '"></span></div>'
  }

  /** 片段右键菜单：常用操作一键可达。视频片段额外提供「分离音频」「人声分离」。 */
  function menuHtml() {
    var menu = state.menu
    if (!menu) return ''
    var menuClip = menu.id
      ? state.document.clips.find(function (item) { return item.id === menu.id })
      : null
    var separable = Core.canSeparateAudio(menuClip)
    var entries = menu.blank
      ? [
        ['closeGapHere', t('menuCloseGap')],
        ['closeAllGaps', t('menuCloseAllGaps')],
        ['addMarker', t('menuAddMarker')],
        ['addText', t('toolText')],
        ['addTrackVideo', t('toolAddVideoTrack')],
        ['addTrackAudio', t('toolAddAudioTrack')]
      ]
      : [
        ['splitHere', t('menuSplit')],
        ['duplicateSel', t('menuDuplicate')],
        ['copySel', t('menuCopy')],
        ['pasteHere', t('menuPaste')],
        ['rippleSel', t('menuRipple')],
        ['reverseClip', t('menuReverse')],
        ['freeze', t('menuFreeze')]
      ].concat(separable
        ? [
          ['separateAudio', t('menuSeparateAudio')],
          ['separateVocal', t('menuVocalSeparate')]
        ]
        : []).concat([
        ['closeGapHere', t('menuCloseGap')],
        ['closeAllGaps', t('menuCloseAllGaps')],
        ['evenOutLevels', t('menuEvenLevels')],
        ['addMarker', t('menuAddMarker')],
        ['removeSel', t('menuRemove')]
      ])
    var separateActions = { separateAudio: true, separateVocal: true }
    return '<div class="sc-menu-pop jy-ed-context" style="left:' + menu.x + 'px;top:' + menu.y + 'px">' + entries.map(function (entry) {
      var disabled = state.busy === true && separateActions[entry[0]] === true
      return '<button type="button" data-act="editor:' + entry[0] + '"' +
        (disabled ? ' disabled title="' + esc(t('separateBusy')) + '"' : '') +
        '>' + esc(entry[1]) + '</button>'
    }).join('') + '</div>'
  }

  /** 轨道头：剪映样式的图标按钮（类型、锁、隐藏、静音、删除空轨）。 */
  function trackHeadHtml(track, clips) {
    var typeIcon = track.kind === 'audio' ? ICON.trackAudio : track.kind === 'text' ? ICON.trackText : ICON.trackVideo
    return '<div class="sc-track-head jy-ed-track-head">' +
      '<span class="sc-track-name jy-ed-track-name" title="' + esc(track.name) + '">' + esc(track.name) + '</span>' +
      '<div class="jy-ed-track-btns">' +
      '<button type="button" class="sc-track-btn jy-ed-track-btn" data-act="editor:none" title="' + esc(track.kind === 'audio' ? t('trackAudio') : track.kind === 'text' ? t('trackText') : t('trackVideo')) + '">' + typeIcon + '</button>' +
      '<button type="button" class="sc-track-btn jy-ed-track-btn' + (track.locked ? ' on' : '') + '" data-act="editor:lockTrack" data-id="' + esc(track.id) + '" title="' + esc(t('toolLock')) + '">' + ICON.lock + '</button>' +
      '<button type="button" class="sc-track-btn jy-ed-track-btn' + (track.hidden ? ' on' : '') + '" data-act="editor:hideTrack" data-id="' + esc(track.id) + '" title="' + esc(t('toolHide')) + '">' + ICON.eye + '</button>' +
      '<button type="button" class="sc-track-btn jy-ed-track-btn' + (track.muted ? ' on' : '') + '" data-act="editor:muteTrack" data-id="' + esc(track.id) + '" title="' + esc(t('toolMute')) + '">' + ICON.speaker + '</button>' +
      (clips.length === 0 && state.document.tracks.length > 1
        ? '<button type="button" class="sc-track-btn jy-ed-track-btn" data-act="editor:removeTrack" data-id="' + esc(track.id) + '" title="' + esc(t('removeTrack')) + '">✕</button>'
        : '') +
      '</div>' +
      '</div>'
  }

  function tracksHtml() {
    var width = Math.max(600, (Core.documentDurationUs(state.document) / 1_000_000 + 4) * state.view.pixelsPerSecond)
    var rows = state.document.tracks.map(function (track, index) {
      var clips = Core.clipsOfTrack(state.document, track.id)
      return '<div class="sc-track jy-ed-track' + (index % 2 === 1 ? ' is-alt' : '') + '" data-track-id="' + esc(track.id) + '">' +
        trackHeadHtml(track, clips) +
        '<div class="sc-track-lane" style="height:' + CLIP_H + 'px;width:' + width + 'px">' + clips.map(function (clip) { return clipHtml(clip, track.kind) }).join('') +
        (clips.length === 0
          ? '<button type="button" class="sc-lane-add jy-ed-lane-add" data-act="editor:' + (track.kind === 'text' ? 'addText' : 'addFromLibrary') + '" data-track="' + esc(track.id) + '">＋ ' + esc(t('laneAdd')) + '</button>'
          : '') + '</div></div>'
    }).join('')
    return '<div class="sc-tracks jy-ed-tracks">' + rows + '</div>'
  }

  /** 时间线内容：左侧轨道头固定 170px 列，标尺与轨道按同一原点对齐，播放头贯穿整条时间线。 */
  function timelineContentHtml() {
    var width = Math.max(600, (Core.documentDurationUs(state.document) / 1_000_000 + 4) * state.view.pixelsPerSecond)
    var playheadPx = TRACK_HEAD_W + Core.usToPx(state.view, state.document.playheadUs)
    return '<div class="jy-ed-tl-content" style="width:' + (TRACK_HEAD_W + width) + 'px">' +
      '<div class="jy-ed-tl-ruler-row"><div class="jy-ed-tl-corner"></div>' + rulerHtml() + '</div>' +
      '<div class="jy-ed-lanes">' + tracksHtml() + rangeMasksHtml(width) + '</div>' +
      '<span class="jy-ed-playhead-line" style="left:' + playheadPx + 'px"></span>' +
      '</div>' + markerEditorHtml()
  }

  /** 标记编辑弹层：改名、换颜色、删除或跳到该标记。 */
  function markerEditorHtml() {
    if (!state.markerEditId) return ''
    var ops = window.JianyingEditOps
    if (!ops || typeof ops.listMarkers !== 'function') return ''
    var marker = ops.listMarkers(state.document).find(function (item) { return item.id === state.markerEditId })
    if (!marker) return ''
    var colors = ops.MARKER_COLORS || []
    var hex = ops.MARKER_COLOR_HEX || {}
    return '<div class="jy-ed-marker-pop" role="dialog" aria-label="' + esc(t('markerTitle')) + '">' +
      '<div class="jy-ed-marker-pop-head"><strong>' + esc(t('markerTitle')) + '</strong>' +
      '<span class="jy-ed-marker-pop-time">' + esc(Core.timecode(marker.timeUs, true)) + '</span>' +
      '<button type="button" class="jy-ed-miniicon" data-act="editor:closeMarker" title="' + esc(t('reset')) + '">✕</button></div>' +
      '<input type="text" class="jy-ed-marker-name" data-act="editor:markerName" data-id="' + esc(marker.id) +
      '" value="' + esc(marker.name || '') + '" placeholder="' + esc(t('markerName')) + '" />' +
      '<div class="jy-ed-marker-colors">' + colors.map(function (color) {
        return '<button type="button" class="jy-ed-marker-color' + (marker.color === color ? ' is-on' : '') +
          '" style="background:' + esc(hex[color] || '#F2B33D') + '" data-act="editor:markerColor" data-id="' + esc(marker.id) +
          '" data-color="' + esc(color) + '" title="' + esc(color) + '"></button>'
      }).join('') + '</div>' +
      '<div class="jy-ed-marker-pop-actions">' +
      '<button type="button" class="jy-mini-btn" data-act="editor:jumpMarker" data-id="' + esc(marker.id) + '">' + esc(t('markerJump')) + '</button>' +
      '<button type="button" class="jy-mini-btn is-danger" data-act="editor:removeMarker" data-id="' + esc(marker.id) + '">' + esc(t('markerRemove')) + '</button>' +
      '</div></div>'
  }

  /* ── 右侧属性面板 ──────────────────────────────────────────────── */

  /**
   * 文档值 → 属性面板显示值。
   * 显示域：volume=分贝(dB)、seconds=秒、percent=百分比原值、percent01=0–1 转百分比、
   * degree=角度、speed=倍速、number=原值。返回值是输入框里可编辑的纯数字。
   */
  function toDisplayValue(kind, value) {
    var v = Number(value)
    if (!isFinite(v)) v = 0
    if (kind === 'volume') return v <= 0.0001 ? -60 : 20 * Math.log10(v)
    if (kind === 'seconds') return v / 1000000
    if (kind === 'percent01') return v * 100
    return v
  }

  /**
   * 属性面板显示值 → 文档值。
   * 与 toDisplayValue 互逆；volume 的 dB 值按 10^(dB/20) 换算回线性音量并钳制到 0–2。
   */
  function fromDisplayValue(kind, value) {
    var v = Number(value)
    if (!isFinite(v)) v = 0
    if (kind === 'volume') {
      if (v <= -60) return 0
      return Math.min(2, Math.max(0, Math.pow(10, v / 20)))
    }
    if (kind === 'seconds') return Math.max(0, Math.round(v * 1000000))
    if (kind === 'percent01') return Math.min(1, Math.max(0, v / 100))
    return v
  }

  /** 属性面板数值的单位后缀（紧跟在输入框右侧）。 */
  function displayUnit(kind) {
    if (kind === 'volume') return 'dB'
    if (kind === 'seconds') return 's'
    if (kind === 'percent' || kind === 'percent01') return '%'
    if (kind === 'degree') return '°'
    if (kind === 'speed') return 'x'
    return ''
  }

  /** 显示值的小数位数：dB 与秒保留 1 位，其余取整。 */
  function formatDisplayNumber(kind, value) {
    var v = toDisplayValue(kind, value)
    if (kind === 'volume' || kind === 'seconds') return v.toFixed(1)
    return String(Math.round(v * 100) / 100)
  }

  /** 滑杆行：label + range + 数值框（显示域输入）+ 单位 + 右侧关键帧菱形。 */
  function sliderRow(options) {
    var id = options.id
    var key = options.key
    var value = options.value
    var min = options.min
    var max = options.max
    var step = options.step
    var kind = options.displayKind || 'number'
    var title = options.title || ''
    var disabled = options.disabled === true
    var extra = options.extra || ''
    var shown = formatDisplayNumber(kind, value)
    var unit = displayUnit(kind)
    return '<div class="jy-ed-row">' +
      '<span class="jy-ed-row-label" title="' + esc(title) + '">' + esc(options.label) + '</span>' +
      '<div class="jy-ed-row-control">' +
      '<input type="range" class="jy-ed-slider" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(value) + '"' +
      ' data-act="editor:setClip" data-field="' + esc(key) + '" data-id="' + esc(id) + '" data-kind="number" data-display="' + esc(kind) + '"' +
      (disabled ? ' disabled' : '') + ' title="' + esc(options.label) + '" />' +
      '<span class="jy-ed-numbox' + (disabled ? ' is-disabled' : '') + '"><input type="text" inputmode="decimal" class="jy-ed-num" value="' + esc(shown) + '"' +
      ' data-act="editor:setClip" data-field="' + esc(key) + '" data-id="' + esc(id) + '" data-kind="number" data-display="' + esc(kind) + '"' +
      (disabled ? ' disabled' : '') + ' data-value-for="' + esc(key) + '" />' +
      (unit ? '<span class="jy-ed-num-suffix">' + esc(unit) + '</span>' : '') + '</span>' +
      '</div>' + extra + '</div>'
  }

  /** 开关行：复选框 + 标签 + 可选徽标（AI / ？图标）+ 可选展开。 */
  function toggleRow(options) {
    var id = options.id
    var key = options.key
    var checked = options.checked === true
    var badge = options.badge || ''
    var help = options.help
      ? '<span class="jy-ed-help" title="' + esc(options.helpText || '') + '">?</span>'
      : ''
    return '<label class="jy-ed-check-row' + (options.disabled ? ' is-disabled' : '') + '">' +
      '<input type="checkbox" class="jy-ed-check" data-act="editor:setClipFlag" data-field="' + esc(key) + '" data-id="' + esc(id) + '"' +
      (checked ? ' checked' : '') + (options.disabled ? ' disabled' : '') + ' />' +
      '<span class="jy-ed-check-label">' + esc(options.label) + '</span>' + help +
      (badge === 'ai' ? '<span class="jy-ai-badge">AI</span>' : '') +
      (options.expandable ? '<span class="jy-ed-expand">▾</span>' : '') +
      (options.right || '') +
      '</label>'
  }

  /** 交给 panel/jianying-inspector.js 的上下文：运行态、取词、转义与滑杆/开关行构造函数。 */
  function inspectorCtx(clip) {
    return {
      clip: clip,
      doc: state.document,
      fps: state.document.fps,
      t: t,
      esc: esc,
      sliderRow: sliderRow,
      toggleRow: toggleRow,
      alignIcon: alignIcon
    }
  }

  /** 音频基础控件（音频片段「基础」页签，也是视频片段「音频」页签的正文）。 */
  function audioControlsHtml(clip) {
    if (window.JianyingInspector && typeof window.JianyingInspector.audioControlsHtml === 'function') {
      return window.JianyingInspector.audioControlsHtml(inspectorCtx(clip))
    }
    var id = clip.id
    var duration = clip.durationUs
    return '<div class="jy-ed-section-head">' +
      '<label class="jy-ed-check-row"><input type="checkbox" class="jy-ed-check" checked disabled /><span class="jy-ed-check-label">' + esc(t('inspBasic')) + '</span><span class="jy-ed-expand">▴</span></label>' +
      '<span class="jy-ed-section-tools"><button type="button" class="jy-ed-miniicon" data-act="editor:resetField" data-field="volume" data-id="' + esc(id) + '" title="' + esc(t('reset')) + '">↺</button></span></div>' +
      sliderRow({ label: t('inspVolume'), key: 'volume', id: id, value: field(clip, 'volume', 1), min: 0, max: 2, step: 0.01, display: UI.volumeDb ? UI.volumeDb(field(clip, 'volume', 1)) : '0.0dB', displayKind: 'volume', title: t('inspVolume') }) +
      sliderRow({ label: t('inspFadeIn'), key: 'fadeInUs', id: id, value: field(clip, 'fadeInUs', 0), min: 0, max: duration, step: 100000, display: UI.secondsText ? UI.secondsText(field(clip, 'fadeInUs', 0)) : '0.0s', displayKind: 'seconds', title: t('inspFadeIn') }) +
      sliderRow({ label: t('inspFadeOut'), key: 'fadeOutUs', id: id, value: field(clip, 'fadeOutUs', 0), min: 0, max: duration, step: 100000, display: UI.secondsText ? UI.secondsText(field(clip, 'fadeOutUs', 0)) : '0.0s', displayKind: 'seconds', title: t('inspFadeOut') }) +
      '<div class="jy-ed-divider"></div>' +
      toggleRow({ label: t('inspLoudness'), key: 'loudnessNormalize', id: id, checked: field(clip, 'loudnessNormalize', false), expandable: true, help: true, helpText: t('inspLoudnessHint') }) +
      '<div class="jy-ed-hint">' + esc(t('inspLoudnessHint')) + '</div>' +
      '<div class="jy-ed-divider"></div>' +
      toggleRow({ label: t('inspVoiceBeautify'), key: 'voiceBeautify', id: id, checked: field(clip, 'voiceBeautify', false), expandable: true, help: true, helpText: t('inspVoiceBeautifyHint') }) +
      sliderRow({ label: t('inspVoiceBeautifyLevel'), key: 'voiceBeautifyLevel', id: id, value: field(clip, 'voiceBeautifyLevel', 50), min: 0, max: 100, step: 1, display: String(field(clip, 'voiceBeautifyLevel', 50)) + '%', displayKind: 'percent', disabled: !field(clip, 'voiceBeautify', false), title: t('inspVoiceBeautifyLevel') }) +
      '<div class="jy-ed-divider"></div>' +
      toggleRow({ label: t('inspAudioTranslate'), key: 'audioTranslate', id: id, checked: field(clip, 'audioTranslate', false), badge: 'ai', expandable: true })
  }

  /** 调色控件（「调节」页签）：优先用 jianying-inspector.js 的 adjustControlsHtml，缺失时退回画面控件。 */
  function adjustControlsHtml(clip) {
    if (window.JianyingInspector && typeof window.JianyingInspector.adjustControlsHtml === 'function') {
      return window.JianyingInspector.adjustControlsHtml(inspectorCtx(clip))
    }
    return videoControlsHtml(clip)
  }

  /** 视频画面基础控件（「画面 → 基础」）。 */
  function videoControlsHtml(clip) {
    if (window.JianyingInspector && typeof window.JianyingInspector.videoControlsHtml === 'function') {
      return window.JianyingInspector.videoControlsHtml(inspectorCtx(clip))
    }
    var id = clip.id
    var scale = field(clip, 'scale', 100)
    var opacity = field(clip, 'opacity', 1)
    var x = field(clip, 'positionX', 0)
    var y = field(clip, 'positionY', 0)
    var rotation = field(clip, 'rotation', 0)
    var alignButtons = [
      ['left', t('alignLeft')], ['centerX', t('alignCenterX')], ['right', t('alignRight')],
      ['top', t('alignTop')], ['centerY', t('alignCenterY')], ['bottom', t('alignBottom')]
    ].map(function (item) {
      return '<button type="button" class="jy-ed-align-btn" data-act="editor:alignClip" data-align="' + item[0] + '" data-id="' + esc(id) + '" title="' + esc(item[1]) + '">' + alignIcon(item[0]) + '</button>'
    }).join('')
    return '<div class="jy-ed-section-head"><span class="jy-ed-section-title">' + esc(t('inspPositionSize')) + '<span class="jy-ed-expand">▴</span></span>' +
      '<span class="jy-ed-section-tools"><button type="button" class="jy-ed-miniicon" data-act="editor:resetField" data-field="scale" data-id="' + esc(id) + '" title="' + esc(t('reset')) + '">↺</button></span></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('inspScale')) + '</span><div class="jy-ed-row-control">' +
      '<input type="range" class="jy-ed-slider" min="1" max="400" step="1" value="' + esc(scale) + '" data-act="editor:setClip" data-field="scale" data-id="' + esc(id) + '" data-kind="number" data-display="percent" title="' + esc(t('inspScale')) + '" />' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="1" max="1000" step="1" value="' + esc(scale) + '" data-act="editor:setClip" data-field="scale" data-id="' + esc(id) + '" data-kind="number" data-display="percent" data-value-for="scale" /><span class="jy-ed-num-suffix">%</span></span>' +
      '<div class="jy-ed-row jy-ed-row-plain"><span class="jy-ed-row-label">' + esc(t('inspUniformScale')) + '</span><div class="jy-ed-row-control jy-ed-row-right">' +
      '<label class="jy-ed-switch" title="' + esc(t('inspUniformScale')) + '"><input type="checkbox" data-act="editor:setClipFlag" data-field="uniformScale" data-id="' + esc(id) + '"' + (field(clip, 'uniformScale', true) ? ' checked' : '') + ' /><span></span></label></div></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('inspPosition')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox jy-ed-numbox-axis"><span class="jy-ed-axis">X</span><input type="number" class="jy-ed-num" min="-100" max="100" step="1" value="' + esc(x) + '" data-act="editor:setClip" data-field="positionX" data-id="' + esc(id) + '" data-kind="number" data-display="number" /></span>' +
      '<span class="jy-ed-numbox jy-ed-numbox-axis"><span class="jy-ed-axis">Y</span><input type="number" class="jy-ed-num" min="-100" max="100" step="1" value="' + esc(y) + '" data-act="editor:setClip" data-field="positionY" data-id="' + esc(id) + '" data-kind="number" data-display="number" /></span>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('inspRotation')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox jy-ed-numbox-rotation"><input type="number" class="jy-ed-num" min="-3600" max="3600" step="1" value="' + esc(rotation) + '" data-act="editor:setClip" data-field="rotation" data-id="' + esc(id) + '" data-kind="number" data-display="degree" /><span class="jy-ed-num-suffix">°</span></span>' +
      '<button type="button" class="jy-ed-rotate-btn" data-act="editor:rotateClip" data-id="' + esc(id) + '" title="' + esc(t('inspRotate90')) + '">↻</button>' +

      '<div class="jy-ed-align-row">' + alignButtons + '</div>' +
      '<div class="jy-ed-divider"></div>' +
      '<div class="jy-ed-section-head"><label class="jy-ed-check-row"><input type="checkbox" class="jy-ed-check" data-act="editor:setClipFlag" data-field="mixEnabled" data-id="' + esc(id) + '"' + (opacity > 0 ? ' checked' : '') + ' /><span class="jy-ed-check-label">' + esc(t('inspMix')) + '</span><span class="jy-ed-expand">▾</span></label>' +
      '<span class="jy-ed-section-tools"><button type="button" class="jy-ed-miniicon" data-act="editor:resetField" data-field="opacity" data-id="' + esc(id) + '" title="' + esc(t('reset')) + '">↺</button></span></div>' +
      sliderRow({ label: t('inspOpacity'), key: 'opacity', id: id, value: opacity, min: 0, max: 1, step: 0.01, display: Math.round(opacity * 100) + '%', displayKind: 'percent01', disabled: opacity <= 0, title: t('inspOpacity') }) +
      '<div class="jy-ed-divider"></div>' +
      toggleRow({ label: t('inspStabilize'), key: 'stabilize', id: id, checked: field(clip, 'stabilize', false), expandable: true })
  }

  /** 对齐按钮图标：六种对齐方向。 */
  function alignIcon(kind) {
    var icons = {
      left: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 5v14M7 8h10M7 12h6M7 16h12"/></svg>',
      centerX: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M6 8h12M8 12h8M5 16h14"/></svg>',
      right: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M20 5v14M7 8h10M11 12h6M5 16h12"/></svg>',
      top: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14M8 7v10M12 7v6M16 7v12"/></svg>',
      centerY: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M8 6v12M12 8v8M16 5v14"/></svg>',
      bottom: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 20h14M8 7v10M12 11v6M16 5v12"/></svg>'
    }
    return icons[kind] || ''
  }

  /** 音频片段的右侧面板：基础 / 变速。 */
  function inspectorAudioHtml(clip) {
    var tab = state.inspector.audioTab || 'basic'
    var tabs = [
      ['basic', t('inspTabBasic')],
      ['speed', t('inspTabSpeed')]
    ]
    if (tab !== 'basic' && tab !== 'speed') tab = 'basic'
    var body = tab === 'speed' ? speedControlsHtml(clip) : audioControlsHtml(clip)
    return '<div class="sc-inspector jy-ed-inspector">' +
      '<div class="jy-ed-insp-tabs">' + tabs.map(function (item) {
        return '<button type="button" class="jy-ed-insp-tab' + (tab === item[0] ? ' is-on' : '') + '" data-act="editor:inspTab" data-tab="' + item[0] + '">' + esc(item[1]) + '</button>'
      }).join('') + '</div>' +
      '<div class="jy-ed-insp-body">' + body + '</div></div>'
  }

  /** 变速控件：倍速输入 + 常用倍速。 */
  function speedControlsHtml(clip) {
    var speed = field(clip, 'speed', 1)
    return '<div class="jy-ed-section-head"><span class="jy-ed-section-title">' + esc(t('inspSpeed')) + '<span class="jy-ed-expand">▴</span></span></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('inspSpeed')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="0.1" max="10" step="0.1" value="' + esc(speed) + '" data-act="editor:setClip" data-field="speed" data-id="' + esc(clip.id) + '" data-kind="number" data-display="speed" /><span class="jy-ed-num-suffix">x</span></span></div></div>' +
      '<div class="jy-ed-speed-chips">' + [0.5, 1, 1.5, 2, 3, 4].map(function (value) {
        return '<button type="button" class="jy-ed-chip' + (Math.abs(speed - value) < 0.001 ? ' is-on' : '') + '" data-act="editor:setSpeed" data-speed="' + value + '" data-id="' + esc(clip.id) + '">' + value + 'x</button>'
      }).join('') + '</div>' +
      '<div class="jy-ed-hint">' + esc(t('inspSpeedHint')) + '</div>'
  }

  /** 视频/图片片段属性面板：画面 / 音频 / 变速 / 调节（四个页签都有真实控件）。 */
  function inspectorVideoHtml(clip) {
    var tab = state.inspector.videoTab || 'video'
    var tabs = [
      ['video', t('inspTabVideo')],
      ['audio', t('inspTabAudio')],
      ['speed', t('inspTabSpeed')],
      ['adjust', t('inspTabAdjust')]
    ]
    if (tab !== 'video' && tab !== 'audio' && tab !== 'speed' && tab !== 'adjust') tab = 'video'
    var body
    if (tab === 'audio') {
      body = audioControlsHtml(clip)
    } else if (tab === 'speed') {
      body = speedControlsHtml(clip)
    } else if (tab === 'adjust') {
      body = adjustControlsHtml(clip)
    } else {
      body = videoControlsHtml(clip)
    }
    return '<div class="sc-inspector jy-ed-inspector">' +
      '<div class="jy-ed-insp-tabs">' + tabs.map(function (item) {
        return '<button type="button" class="jy-ed-insp-tab' + (tab === item[0] ? ' is-on' : '') + '" data-act="editor:inspTab" data-tab="' + item[0] + '">' + esc(item[1]) + '</button>'
      }).join('') + '</div>' +
      '<div class="jy-ed-insp-body">' + body + '</div></div>'
  }

  /** 文字片段的属性面板：直接编辑文本、基础起止与时长。 */
  function inspectorTextHtml(clip) {
    if (window.JianyingInspector && typeof window.JianyingInspector.textControlsHtml === 'function') {
      return '<div class="sc-inspector jy-ed-inspector">' +
        '<div class="jy-ed-insp-tabs"><button type="button" class="jy-ed-insp-tab is-on" data-act="editor:inspTab" data-tab="text">' + esc(t('inspTabText')) + '</button></div>' +
        '<div class="jy-ed-insp-body">' + window.JianyingInspector.textControlsHtml(inspectorCtx(clip)) + '</div></div>'
    }
    return '<div class="sc-inspector jy-ed-inspector">' +
      '<div class="jy-ed-insp-tabs"><button type="button" class="jy-ed-insp-tab is-on" data-act="editor:inspTab" data-tab="text">' + esc(t('inspTabText')) + '</button></div>' +
      '<div class="jy-ed-insp-body">' +
      '<div class="jy-ed-text-field"><span class="jy-ed-row-label">' + esc(t('inspTextContent')) + '</span>' +
      '<textarea class="jy-ed-textarea" rows="3" data-act="editor:setClipText" data-id="' + esc(clip.id) + '" placeholder="' + esc(t('textPrompt')) + '">' + esc(clip.text || '') + '</textarea></div>' +
      '<div class="jy-ed-divider"></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('fieldStart')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="0" step="10" value="' + Math.round(clip.startUs / 1000) + '" data-act="editor:setClip" data-field="startUsMs" data-kind="ms" data-id="' + esc(clip.id) + '" /><span class="jy-ed-num-suffix">ms</span></span></div></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('fieldDuration')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="100" step="10" value="' + Math.round(clip.durationUs / 1000) + '" data-act="editor:setClip" data-field="durationUsMs" data-kind="ms" data-id="' + esc(clip.id) + '" /><span class="jy-ed-num-suffix">ms</span></span></div></div>' +
      '<div class="jy-ed-divider"></div>' +
      '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('fieldVolume')) + '</span><div class="jy-ed-row-control">' +
      '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" min="0" max="2" step="0.05" value="' + clip.volume + '" data-act="editor:setClip" data-field="volume" data-kind="number" data-id="' + esc(clip.id) + '" /></span></div></div>' +
      '</div></div>'
  }

  function inspectorEmptyHtml() {
    var doc = state.document
    return '<div class="sc-inspector jy-ed-inspector">' +
      '<div class="jy-ed-insp-empty">' +
      '<div class="jy-ed-insp-empty-title">' + esc(t('inspectorEmpty')) + '</div>' +
      '<div class="jy-ed-insp-empty-meta">' + esc(doc.width) + '×' + esc(doc.height) + ' · ' + esc(doc.fps) + 'fps · ' +
      esc(Core.timecode(Core.documentDurationUs(doc), true)) + '</div>' +
      '</div></div>'
  }

  /** 多选时的属性面板：批量改速度/音量，批量平移。 */
  function inspectorMultiHtml() {
    var first = state.document.clips.find(function (item) { return item.id === state.selected[0] })
    return '<div class="sc-inspector jy-ed-inspector">' +
      '<div class="jy-ed-insp-tabs"><button type="button" class="jy-ed-insp-tab is-on">' + esc(t('multiSelected', { count: state.selected.length })) + '</button></div>' +
      '<div class="jy-ed-insp-body">' +
      '<div class="jy-ed-hint">' + esc(t('inspectorMultiHint')) + '</div>' +
      (first
        ? '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('fieldSpeed')) + '</span><div class="jy-ed-row-control">' +
          '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" step="0.1" min="0.1" max="10" data-act="editor:setMulti" data-field="speed" value="' + first.speed + '" /></span></div></div>' +
          '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('fieldVolume')) + '</span><div class="jy-ed-row-control">' +
          '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" step="0.1" min="0" max="2" data-act="editor:setMulti" data-field="volume" value="' + first.volume + '" /></span></div></div>' +
          '<div class="jy-ed-row"><span class="jy-ed-row-label">' + esc(t('shiftAll')) + '</span><div class="jy-ed-row-control">' +
          '<span class="jy-ed-numbox"><input type="number" class="jy-ed-num" data-act="editor:shiftMulti" value="0" /><span class="jy-ed-num-suffix">ms</span></span></div></div>'
        : '') +
      '</div></div>'
  }

  function inspectorHtml() {
    if (state.selected.length > 1) return inspectorMultiHtml()
    var clip = selectedClip()
    if (!clip) return inspectorEmptyHtml()
    if (clip.kind === 'text') return inspectorTextHtml(clip)
    if (clip.kind === 'audio') return inspectorAudioHtml(clip)
    return inspectorVideoHtml(clip)
  }

  /* ── 左侧素材面板 ────────────────────────────────────────────────── */

  // 只保留真正有功能的素材页签：媒体（本地素材 + 导入）与模板（回到首页模板库）。
  var LEFT_TABS = [
    ['media', 'media', 'tabMedia'],
    ['template', 'template', 'tabTemplate']
  ]

  /** 左侧素材列表的全部条目：导入的本地素材 + 服务端草稿素材（字段统一成 { id, name, dir, path, kind, cover, durationUs, updatedAt, source }）。 */
  function allMediaItems() {
    var imported = (state.importedMedia || []).map(function (item) {
      return {
        id: item.id,
        name: item.name,
        dir: item.path,
        path: item.path,
        kind: item.kind || mediaKindOf(item.path),
        source: 'import',
        cover: '',
        durationUs: 0,
        updatedAt: item.updatedAt || ''
      }
    })
    var drafts = (state.library.drafts || []).map(function (draft) {
      return {
        id: draft.id,
        name: draft.name,
        dir: draft.dir || '',
        path: draft.dir || '',
        kind: 'video',
        source: 'draft',
        cover: draft.cover || '',
        durationUs: draft.durationUs || 0,
        updatedAt: draft.updatedAt || ''
      }
    })
    return imported.concat(drafts)
  }

  /** 左侧素材面板的过滤/排序结果：按搜索词与「全部 / 已添加」筛选，再按时间或名称排序。 */
  function visibleMedia() {
    var items = allMediaItems()
    var inDocument = {}
    state.document.clips.forEach(function (clip) { if (clip.path) inDocument[clip.path] = true })
    var query = String(state.mediaQuery || '').trim().toLowerCase()
    var list = items.filter(function (item) {
      if (state.mediaFilter === 'added' && inDocument[item.dir || ''] !== true) return false
      if (!query) return true
      return String(item.name || '').toLowerCase().indexOf(query) >= 0 ||
        String(item.dir || '').toLowerCase().indexOf(query) >= 0
    })
    if (state.mediaSort === 'name') {
      list.sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'zh-Hans-CN') })
    } else {
      list.sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) })
    }
    return { list: list, inDocument: inDocument, total: items.length }
  }

  /**
   * 素材卡片的缩略图按类型区分：图片直接预览；音频才用蓝色波形；视频用帧条占位；
   * 草稿有封面用封面，没有封面用草稿占位（不再用波形，避免把草稿误认为音频）。
   */
  function mediaThumbHtml(item) {
    if (item.source === 'import' && item.kind === 'image' && item.path) {
      return '<img src="' + esc(previewSrc(item.path)) + '" alt="" loading="lazy" />'
    }
    if (item.source === 'draft' && item.cover) {
      return '<img src="/api/drama/aipddcut/draft/cover?id=' + encodeURIComponent(item.id) + '&t=' + encodeURIComponent(item.updatedAt || '') + '" alt="" loading="lazy" />'
    }
    if (item.source === 'draft') return '<span class="jy-ed-media-draft" aria-hidden="true"></span>'
    if (item.kind === 'audio') return '<span class="jy-ed-media-wave" aria-hidden="true"></span>'
    return '<span class="jy-ed-media-video" aria-hidden="true"></span>'
  }

  /** 素材卡片（网格 / 列表两种视图）。导入的素材点击后加入到时间线；草稿素材保持原有行为。 */
  function mediaCardsHtml() {
    var result = visibleMedia()
    if (result.total === 0) {
      return '<div class="jy-ed-media-empty">' + esc(t('libraryEmpty')) + '</div>'
    }
    if (result.list.length === 0) {
      return '<div class="jy-ed-media-empty">' + esc(t('mediaSearchEmpty')) + '</div>'
    }
    return '<div class="jy-ed-media-grid' + (state.mediaView === 'list' ? ' is-list' : '') + '">' + result.list.slice(0, 30).map(function (item) {
      var added = result.inDocument[item.dir || ''] === true
      var cover = mediaThumbHtml(item)
      var hasCover = (item.source === 'import' && item.kind === 'image') || (item.source === 'draft' && item.cover)
      var badge = item.source === 'import'
        ? '<span class="jy-ed-media-kind is-' + esc(item.kind) + '">' + esc(t(item.kind === 'image' ? 'mediaKindImage' : item.kind === 'audio' ? 'mediaKindAudio' : 'mediaKindVideo')) + '</span>'
        : '<span class="jy-ed-media-kind is-draft">' + esc(t('mediaKindDraft')) + '</span>'
      var duration = item.durationUs > 0
        ? '<span class="jy-ed-media-duration">' + esc((UI.frameTimecode ? UI.frameTimecode(item.durationUs, 30).slice(3) : Core.timecode(item.durationUs)).replace(/^00:/, '')) + '</span>'
        : ''
      return '<button type="button" class="sc-library-item jy-ed-media-card' + (item.source === 'import' ? ' is-imported' : ' is-draft') +
        '" draggable="' + (item.source === 'import' ? 'true' : 'false') + '" data-media-source="' + esc(item.source) + '" data-kind="' + esc(item.kind) + '" data-act="' + (item.source === 'import' ? 'editor:addMedia' : 'editor:addDraft') +
        '" data-id="' + esc(item.id) + '" title="' + esc(item.dir || '') + '">' +
        '<span class="jy-ed-media-thumb' + (hasCover ? ' has-cover' : '') + '">' + cover +
        (added ? '<span class="jy-ed-media-added">' + esc(t('mediaAdded')) + '</span>' : '') +
        badge + duration + '</span>' +
        '<span class="jy-ed-media-name">' + esc(item.name) + '</span></button>'
    }).join('') + '</div>'
  }

  function mediaPanelHtml() {
    // 子导航只有「本地」和「导入」：导入点击后直接打开导入素材弹窗（选择文件或粘贴本机路径）。
    var subnav = [
      ['local', t('mediaLocal')],
      ['import', t('mediaImport')]
    ].map(function (item) {
      return '<button type="button" class="jy-ed-subnav-item' + (item[0] === 'local' ? ' is-active' : '') +
        '" data-act="editor:leftNav" data-nav="' + item[0] + '">' +
        (item[0] === 'local' ? '<span class="jy-ed-subnav-caret">▾</span>' : '') +
        esc(item[1]) + '</button>'
    }).join('')
    var filterLabel = state.mediaFilter === 'added' ? t('mediaFilterAdded') : t('mediaFilterAll')
    var sortLabel = state.mediaSort === 'name' ? t('mediaSortName') : t('mediaSortTime')
    return '<div class="jy-ed-left-body">' +
      '<div class="jy-ed-subnav" aria-label="' + esc(t('mediaSubnav')) + '">' + subnav + '</div>' +
      '<div class="jy-ed-media">' +
      '<div class="jy-ed-search"><span class="jy-ed-search-ico">' + (ICON.search || '') + '</span>' +
      '<input type="search" class="jy-ed-search-input" data-act="editor:mediaSearch" value="' + esc(state.mediaQuery || '') +
      '" placeholder="' + esc(t('searchPlaceholder')) + '" aria-label="' + esc(t('searchPlaceholder')) + '" /></div>' +
      '<div class="jy-ed-media-tools">' +
      '<button type="button" class="jy-ed-import-btn" data-act="editor:importMedia"><span class="jy-ed-import-plus">' + (ICON.importPlus || '') + '</span>' + esc(t('mediaImport')) + '</button>' +
      '<div class="jy-ed-media-tools-right">' +
      '<button type="button" class="jy-ed-tool-chip' + (state.mediaView === 'list' ? ' is-on' : '') + '" data-act="editor:mediaView" title="' + esc(t('mediaView')) + '">' + (ICON.grid || '') + '<span class="jy-ed-caret">' + (ICON.caret || '') + '</span></button>' +
      '<button type="button" class="jy-ed-tool-chip" data-act="editor:mediaSort" title="' + esc(t('mediaSort')) + '：' + esc(sortLabel) + '">' + esc(t('mediaSort')) + (ICON.sort || '') + '</button>' +
      '<button type="button" class="jy-ed-tool-chip' + (state.mediaFilter === 'added' ? ' is-on' : '') + '" data-act="editor:mediaFilter" title="' + esc(t('mediaFilter')) + '：' + esc(filterLabel) + '">' + esc(filterLabel) + (ICON.funnel || '') + '</button>' +
      '</div></div>' +
      '<div class="jy-ed-media-label">' + esc(state.mediaFilter === 'added' ? t('mediaFilterAdded') : t('mediaAll')) + '</div>' +
      '<div class="jy-ed-media-cards" data-jy-media-cards>' + mediaCardsHtml() + '</div>' +
      '</div>' +
      '</div>'
  }

  /** 左侧面板：媒体 / 模板两个页签 + 素材区。 */
  function leftPanelHtml() {
    var activeTab = state.inspector.leftTab || 'media'
    var tabs = LEFT_TABS.map(function (item) {
      return '<button type="button" class="jy-ed-left-tab' + (activeTab === item[0] ? ' is-on' : '') + '" data-act="editor:leftTab" data-tab="' + item[0] + '" title="' + esc(t(item[2])) + '">' +
        '<span class="jy-ed-left-tab-ico">' + (ICON[item[1]] || '') + '</span><span class="jy-ed-left-tab-label">' + esc(t(item[2])) + '</span></button>'
    }).join('')
    var body = mediaPanelHtml()
    return '<section class="jy-ed-panel jy-ed-panel-left" aria-label="' + esc(t('leftPanel')) + '">' +
      '<div class="jy-ed-left-tabs">' + tabs + '</div>' + body + '</section>'
  }

  /** 中部播放器：标题 + 预览画面 + 时间码/播放/比例/全屏控制条。 */
  function playerPanelHtml() {
    var current = frameTimecode(state.document.playheadUs)
    var total = frameTimecode(Core.documentDurationUs(state.document))
    var ratios = [
      ['original', t('ratioOriginal')],
      ['16:9', '16:9'],
      ['9:16', '9:16'],
      ['1:1', '1:1'],
      ['4:3', '4:3'],
      ['3:4', '3:4'],
      ['custom', state.customRatio && state.customRatio !== '16:9' ? t('ratioCustom') + ' ' + state.customRatio : t('ratioCustom')]
    ]
    var ratioMenu = state.ratioOpen
      ? '<div class="jy-ed-ratio-pop">' + ratios.map(function (item) {
        return '<button type="button" class="' + (ratioOf(item[0]) === ratioOf(state.ratio) ? 'is-on' : '') + '" data-act="editor:setRatio" data-ratio="' + item[0] + '">' + esc(item[1]) + '</button>'
      }).join('') + '</div>'
      : ''
    var fullscreen = state.playerFullscreen === true
    return '<section class="jy-ed-panel jy-ed-panel-player' + (fullscreen ? ' is-fullscreen' : '') + '" aria-label="' + esc(t('playerTitle')) + '">' +
      '<div class="jy-ed-player-head"><span class="jy-ed-player-title">' + esc(t('playerTitle')) + '</span>' +
      '<button type="button" class="jy-ed-iconbtn" data-act="editor:toggleMenu" title="' + esc(t('menuButton')) + '">' + (ICON.menu || '') + '</button></div>' +
      '<div class="jy-ed-player-stage"><div class="jy-ed-preview">' + previewHtml() + '</div></div>' +
      '<div class="jy-ed-player-bar">' +
      '<span class="jy-ed-time"><span class="jy-ed-time-cur" data-jy-time="current">' + esc(current) + '</span>' +
      '<span class="jy-ed-time-slash">/</span><span class="jy-ed-time-total" data-jy-time="total">' + esc(total) + '</span></span>' +
      '<button type="button" class="jy-ed-iconbtn jy-ed-listbtn' + (state.playlistOpen ? ' is-on' : '') + '" data-act="editor:togglePlaylist" title="' + esc(t('playerList')) + '">' + (ICON.list || '') + '</button>' +
      '<button type="button" class="jy-ed-playbtn" data-act="editor:togglePlay" data-playing="' + (state.playing ? 'true' : 'false') + '" title="' + esc(state.playing ? t('toolPause') : t('toolPlay')) + '">' +
      (state.playing ? ICON.pause : ICON.play) + '</button>' +
      playlistPopHtml() +
      '<div class="jy-ed-player-bar-right">' +
      '<button type="button" class="jy-ed-iconbtn" data-act="editor:fitPreview" title="' + esc(t('playerFit')) + '">' + (ICON.fit || '') + '</button>' +
      '<span class="jy-ed-ratio-wrap"><button type="button" class="jy-ed-ratio-btn' + (state.ratioOpen ? ' is-on' : '') + '" data-act="editor:toggleRatio" title="' + esc(t('playerRatio')) + '">' + esc(state.ratio === 'original' || state.ratio === 'custom' ? t('playerRatio') : state.ratio) + '</button>' + ratioMenu + '</span>' +
      '<button type="button" class="jy-ed-iconbtn' + (fullscreen ? ' is-on' : '') + '" data-act="editor:fullscreen" title="' + esc(fullscreen ? t('playerExitFullscreen') : t('playerFullscreen')) + '">' + (fullscreen ? (ICON.exitFullscreen || ICON.fullscreen || '') : (ICON.fullscreen || '')) + '</button>' +
      '</div></div></section>'
  }

  /** 播放列表弹层：按起点列出当前文档里的片段，点击跳到对应时间。 */
  function playlistPopHtml() {
    if (!state.playlistOpen) return ''
    var clips = state.document.clips.slice().sort(function (a, b) { return a.startUs - b.startUs })
    if (clips.length === 0) return '<div class="jy-ed-playlist"><div class="jy-ed-playlist-empty">' + esc(t('playlistEmpty')) + '</div></div>'
    return '<div class="jy-ed-playlist">' + clips.slice(0, 30).map(function (clip) {
      return '<button type="button" class="jy-ed-playlist-item' + (clip.id === state.selectedId ? ' is-on' : '') +
        '" data-act="editor:playlistSeek" data-id="' + esc(clip.id) + '">' +
        '<span class="jy-ed-playlist-time">' + esc(Core.timecode(clip.startUs)) + '</span>' +
        '<span class="jy-ed-playlist-name">' + esc(clip.name) + '</span></button>'
    }).join('') + '</div>'
  }

  /** 比例值统一格式：'original' 或 '16:9' 这样的字符串。 */
  function ratioOf(value) {
    return value === undefined || value === null || value === '' ? 'original' : String(value)
  }

  /** 黄色气泡提示：剪映在首次进入剪辑界面时显示的 AI 粗剪引导。 */
  function tipHtml() {
    if (state.tipDismissed) return ''
    return '<div class="jy-ed-tip" role="note">' +
      '<div class="jy-ed-tip-text">' + esc(t('tipText')) + '</div>' +
      '<button type="button" class="jy-ed-tip-ok" data-act="editor:dismissTip">' + esc(t('tipOk')) + '</button>' +
      '<span class="jy-ed-tip-arrow" aria-hidden="true"></span></div>'
  }

  function renderEditor() {
    consumeBridgePending()
    return '<div class="sc-app jy-ed">' +
      topbarHtml() +
      '<div class="sc-main jy-ed-main">' + leftPanelHtml() + playerPanelHtml() + inspectorHtml() + '</div>' +
      '<div class="jy-ed-timeline">' +
      timelineToolbarHtml() +
      '<div class="sc-timeline-wrap">' + timelineContentHtml() +
      (state.dragTip ? '<div class="sc-drag-tip' + (state.snapped ? ' snapped' : '') + '">' + esc(state.dragTip) + '</div>' : '') + '</div>' +
      '</div>' +
      tipHtml() +
      agentHtml() +
      exportModalHtml() +
      (state.error ? '<div class="sc-message sc-error jy-ed-toast is-error">' + esc(state.error) + '</div>' : '') +
      (state.note ? '<div class="sc-message jy-ed-toast">' + esc(state.note) + '</div>' : '') +
      menuHtml() +
      '</div>'
  }

  /** 导出设置面板：由 panel/jianying-export.js 渲染，脚本缺失时不显示。 */
  function exportModalHtml() {
    var exporter = window.JianyingExport
    if (!state.exportOpen || !exporter || typeof exporter.renderModal !== 'function') return ''
    var settings = state.exportSettings || exporter.defaults()
    var out = typeof exporter.outputSize === 'function'
      ? exporter.outputSize(state.document.width, state.document.height, settings.resolution, settings.shape)
      : { width: state.document.width, height: state.document.height }
    var bytes = typeof exporter.estimateSizeBytes === 'function' ? exporter.estimateSizeBytes(settings, state.document) : 0
    var validation = typeof exporter.validate === 'function' ? exporter.validate(settings, state.document) : { ok: true, error: '' }
    return exporter.renderModal({
      settings: settings,
      doc: state.document,
      t: t,
      esc: esc,
      busy: state.busy === true,
      estimate: {
        width: out.width,
        height: out.height,
        bytes: bytes,
        durationText: frameTimecode(Core.documentDurationUs(state.document))
      },
      validation: validation
    })
  }

  /* ── 事件 ───────────────────────────────────────────────────────── */

  var ACTIONS = {
    togglePlay: actions.togglePlay,
    ripple: actions.ripple,
    duplicate: actions.duplicate,
    addTrackVideo: function () { actions.addTrackVideo(); closeMenu() },
    addTrackAudio: function () { actions.addTrackAudio(); closeMenu() },
    aiPolish: function () { actions.aiPolish(); closeMenu() },
    toggleCut: function () { state.cutMode = !state.cutMode; render() },
    toggleLoop: function () { state.loop = !state.loop; render() },
    seekStart: actions.seekStart,
    seekEnd: actions.seekEnd,
    split: actions.split,
    remove: actions.remove,
    undo: actions.undo,
    redo: actions.redo,
    zoomIn: actions.zoomIn,
    zoomOut: actions.zoomOut,
    zoomFit: actions.zoomFit,
    agentContext: function (button) {
      state.agent.withContext = Boolean(button.checked)
      render()
    },
    addText: actions.addText,
    saveDraft: actions.saveDraft,
    openExport: actions.openExport,
    closeExport: actions.closeExport,
    confirmExport: actions.confirmExport,
    openJianying: actions.openJianying,
    newProject: actions.newProject,
    loadProject: actions.loadProject,
    exportPremiere: function () { actions.exportNle('premiere_xml') },
    exportFcp: function () { actions.exportNle('fcpxml') },
    exportEdl: function () { actions.exportNle('edl') },
    selectClip: function (button) {
      var id = button.getAttribute('data-id') || ''
      state.selectedId = id
      state.selected = id ? [id] : []
      render()
    },
    addDraft: function (button) {
      var draft = (state.library.drafts || []).find(function (item) { return item.id === button.getAttribute('data-id') })
      if (draft) openDraftFromMedia(draft)
    },
    addMedia: function (button) {
      var id = button.getAttribute('data-id') || ''
      var item = (state.importedMedia || []).find(function (entry) { return entry.id === id })
      if (item) addMediaPath(item.path, item.name)
    },
    addFromLibrary: function (button) {
      var trackId = button ? button.getAttribute('data-track') || '' : ''
      var track = trackId ? state.document.tracks.find(function (item) { return item.id === trackId }) : null
      var wanted = track ? track.kind : 'video'
      addImportedByKind(wanted, track ? track.id : '')
    },
    none: function () { /* 轨道头类型图标：纯展示 */ },
    toggleMenu: function () { state.menuOpen = !state.menuOpen; state.ratioOpen = false; render() },
    backHome: function () {
      state.menuOpen = false
      stopPlayback()
      if (DP.JianyingUI && typeof DP.JianyingUI.state === 'function') DP.JianyingUI.state().nav = 'home'
      render()
    },
    /** 打开「创作设置」页（含 AI 剪映自动化的剪辑草稿目录等设置）。 */
    openSettings: function () {
      state.menuOpen = false
      stopPlayback()
      // 回到剪映首页外壳内的「剪映自动化设置」子页；缺失时退回统一的创作设置页。
      if (DP.JianyingUI && typeof DP.JianyingUI.state === 'function' && DP.state.automation) {
        DP.JianyingUI.state().nav = 'settings'
        render()
        return
      }
      if (typeof DP.openSettings === 'function') DP.openSettings('production')
      else { DP.state.view = 'settings'; DP.render() }
    },
    /** 让宿主打开右侧 AI Agent 三栏（ai-surface 协议，kind 为 media-aipddcut）。 */
    openAiAgent: function () {
      state.menuOpen = false
      if (typeof DP.openAiSide === 'function' && DP.openAiSide('media-aipddcut', t('agentButton'))) {
        state.note = t('aiAgentOpening')
        render()
        return
      }
      DP.setMessage('info', t('aiAgentUnavailable'))
    },
    winMin: function () { DP.setMessage('info', t('windowHint')) },
    winMax: function () { DP.setMessage('info', t('windowHint')) },
    winClose: function () {
      state.menuOpen = false
      stopPlayback()
      if (DP.JianyingUI && typeof DP.JianyingUI.state === 'function') DP.JianyingUI.state().nav = 'home'
      render()
    },
    'leftTab': function (button) {
      var tab = button.getAttribute('data-tab') || 'media'
      // 「模板」页签直接回到剪映首页的模板库；其余素材页签在当前面板内切换。
      if (tab === 'template') {
        if (DP.JianyingUI && typeof DP.JianyingUI.state === 'function') {
          DP.JianyingUI.state().nav = 'templates'
          if (DP.state && DP.state.automation) DP.state.automation.tab = 'library'
          DP.render()
          if (typeof DP.loadAipddCutLibrary === 'function') DP.loadAipddCutLibrary()
        }
        return
      }
      state.inspector.leftTab = tab
      render()
    },
    'leftNav': function (button) {
      var nav = button.getAttribute('data-nav') || 'local'
      // 「导入」子导航直接打开导入素材弹窗，不切换列表。
      if (nav === 'import') { openImportDialog(); return }
      state.inspector.leftNav = nav
      render()
    },
    importMedia: function () { openImportDialog() },
    mediaView: function () { state.mediaView = state.mediaView === 'list' ? 'grid' : 'list'; render() },
    mediaSort: function () { state.mediaSort = state.mediaSort === 'name' ? 'time' : 'name'; render() },
    mediaFilter: function () { state.mediaFilter = state.mediaFilter === 'added' ? 'all' : 'added'; render() },
    toggleRatio: function () { state.ratioOpen = !state.ratioOpen; state.playlistOpen = false; render() },
    togglePlaylist: function () { state.playlistOpen = !state.playlistOpen; state.ratioOpen = false; render() },
    fitPreview: function () { state.ratio = 'original'; render() },
    playlistSeek: function (button) {
      var clip = state.document.clips.find(function (item) { return item.id === button.getAttribute('data-id') })
      if (!clip) return
      state.selectedId = clip.id
      state.selected = [clip.id]
      state.playlistOpen = false
      seekTo(clip.startUs)
    },
    setRatio: function (button) {
      var value = button.getAttribute('data-ratio') || 'original'
      if (value === 'custom') {
        state.ratioOpen = false
        askText(t('ratioCustomPrompt'), state.customRatio || '16:9', { title: t('ratioCustom'), placeholder: '21:9' }).then(function (next) {
          if (next === null || next === undefined) { render(); return }
          var parsed = parseRatio(next)
          if (!parsed) { DP.setMessage('error', t('ratioInvalid')); render(); return }
          state.customRatio = parsed.w + ':' + parsed.h
          state.ratio = 'custom'
          render()
        })
        return
      }
      state.ratio = value
      state.ratioOpen = false
      render()
    },
    fullscreen: function () {
      // 把播放器放大铺满剪辑界面（方便看片），再点一次或按 Esc 退出。
      state.playerFullscreen = !state.playerFullscreen
      state.ratioOpen = false
      state.playlistOpen = false
      render()
    },
    dismissTip: function () {
      state.tipDismissed = true
      try { window.localStorage.setItem('media.jianying.editorTip', '1') } catch (error) { /* 隐私模式下只影响记忆 */ }
      render()
    },
    inspTab: function (button) {
      var clip = selectedClip()
      var tab = button.getAttribute('data-tab') || 'basic'
      if (clip && clip.kind === 'audio') state.inspector.audioTab = tab
      else state.inspector.videoTab = tab
      render()
    },
    videoSub: function (button) {
      state.inspector.videoSub = button.getAttribute('data-sub') || 'basic'
      render()
    },
    resetField: function (button) {
      var clip = selectedClip()
      if (!clip) return
      var key = button.getAttribute('data-field') || ''
      if (key === '') return
      var defaults = {
        volume: 1, scale: 100, opacity: 1,
        exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0,
        eqBass: 0, eqMid: 0, eqTreble: 0,
        positionX: 0, positionY: 0, rotation: 0,
        fadeInUs: 0, fadeOutUs: 0, voiceBeautifyLevel: 50,
      }
      try { apply(Core.updateClip(state.document, clip.id, (function () { var patch = {}; patch[key] = defaults[key] === undefined ? 0 : defaults[key]; return patch })())) } catch (error) { fail(error) }
    },
    applyEqPreset: function (button) {
      var clip = selectedClip()
      if (!clip) return
      var preset = button.getAttribute('data-preset') || ''
      if (typeof Core.applyEqPreset === 'function') {
        try { apply(Core.applyEqPreset(state.document, clip.id, preset)) } catch (error) { fail(error) }
        return
      }
      var presets = {
        clearerVoice: { eqBass: -2, eqMid: 1.5, eqTreble: 2.5, eqCutRumble: true },
        backgroundMusic: { eqBass: 1, eqMid: -4, eqTreble: 1.5, eqCutRumble: false },
        phoneCall: { eqBass: -12, eqMid: 4, eqTreble: -12, eqCutRumble: true },
        fuller: { eqBass: 3, eqMid: -1, eqTreble: -3, eqCutRumble: false },
        crisper: { eqBass: -1, eqMid: 1, eqTreble: 4, eqCutRumble: false }
      }
      var config = presets[preset]
      if (!config) return
      try { apply(Core.updateClip(state.document, clip.id, config)) } catch (error) { fail(error) }
    },
    rotateClip: function (button) {
      var clip = selectedClip()
      if (!clip) return
      var next = ((Number(field(clip, 'rotation', 0)) || 0) + 90) % 360
      try { apply(Core.updateClip(state.document, clip.id, { rotation: next })) } catch (error) { fail(error) }
    },
    alignClip: function (button) {
      var clip = selectedClip()
      if (!clip) return
      var align = button.getAttribute('data-align') || ''
      var patch = {}
      if (align === 'left') patch = { positionX: -50 }
      else if (align === 'centerX') patch = { positionX: 0 }
      else if (align === 'right') patch = { positionX: 50 }
      else if (align === 'top') patch = { positionY: -50 }
      else if (align === 'centerY') patch = { positionY: 0 }
      else if (align === 'bottom') patch = { positionY: 50 }
      try { apply(Core.updateClip(state.document, clip.id, patch)) } catch (error) { fail(error) }
    },
    setSpeed: function (button) {
      var clip = selectedClip()
      if (!clip) return
      var speed = Number(button.getAttribute('data-speed')) || 1
      try { apply(Core.updateClip(state.document, clip.id, { speed: speed })) } catch (error) { fail(error) }
    },
    freeze: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.freezeAtPlayhead !== 'function') { DP.setMessage('info', t('freezeHint')); return }
      // 优先用选中的视频片段，否则取播放头下的视频片段。
      var target = selectedClip()
      if (!target || target.kind === 'audio' || target.kind === 'text') target = currentPreviewClip()
      if (!target) { DP.setMessage('info', t('freezeNeedClip')); return }
      try {
        apply(ops.freezeAtPlayhead(state.document, target.id, state.document.playheadUs, 1_000_000))
      } catch (error) { fail(error) }
    },
    aiCut: function () { state.agent.open = !state.agent.open; render() },
    setCover: function () { DP.setMessage('info', t('coverHint')) },
    // 标记 / 入出点 / 关闭空隙 / 倒放 / 音量均衡
    addMarker: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.addMarker !== 'function') return
      try { apply(ops.addMarker(state.document, state.document.playheadUs, '', 'yellow')) } catch (error) { fail(error) }
    },
    openMarker: function (button) { state.markerEditId = button.getAttribute('data-id') || ''; render() },
    closeMarker: function () { state.markerEditId = ''; render() },
    jumpMarker: function (button) {
      var ops = window.JianyingEditOps
      var marker = ops && ops.listMarkers(state.document).find(function (item) { return item.id === button.getAttribute('data-id') })
      if (marker) { state.markerEditId = ''; seekTo(marker.timeUs) }
    },
    removeMarker: function (button) {
      var ops = window.JianyingEditOps
      state.markerEditId = ''
      if (!ops || typeof ops.removeMarker !== 'function') return
      try { apply(ops.removeMarker(state.document, button.getAttribute('data-id') || '')) } catch (error) { fail(error) }
    },
    markerColor: function (button) {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.updateMarker !== 'function') return
      try { apply(ops.updateMarker(state.document, button.getAttribute('data-id') || '', { color: button.getAttribute('data-color') || 'yellow' })) } catch (error) { fail(error) }
    },
    setIn: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.setIn !== 'function') return
      try { apply(ops.setIn(state.document, state.document.playheadUs)) } catch (error) { fail(error) }
    },
    setOut: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.setOut !== 'function') return
      try { apply(ops.setOut(state.document, state.document.playheadUs)) } catch (error) { fail(error) }
    },
    clearInOut: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.clearRange !== 'function') return
      try { apply(ops.clearRange(state.document)) } catch (error) { fail(error) }
    },
    clearIn: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.clearRange !== 'function') return
      try { apply(ops.clearRange(state.document)) } catch (error) { fail(error) }
    },
    clearOut: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.clearRange !== 'function') return
      try { apply(ops.clearRange(state.document)) } catch (error) { fail(error) }
    },
    closeAllGaps: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.closeAllGaps !== 'function') return
      var doc = state.document
      try {
        doc.tracks.forEach(function (track) { doc = ops.closeAllGaps(doc, track.id) })
        if (doc !== state.document) apply(doc)
        else DP.setMessage('info', t('gapNone'))
      } catch (error) { fail(error) }
    },
    closeGapHere: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.closeGapAt !== 'function') return
      var doc = state.document
      try {
        doc.tracks.forEach(function (track) { doc = ops.closeGapAt(doc, track.id, state.document.playheadUs) })
        if (doc !== state.document) apply(doc)
        else DP.setMessage('info', t('gapNone'))
      } catch (error) { fail(error) }
    },
    evenOutLevels: function () {
      var ops = window.JianyingEditOps
      if (!ops || typeof ops.evenOutLevels !== 'function') return
      try {
        var next = ops.evenOutLevels(state.document)
        if (next !== state.document) apply(next)
        else DP.setMessage('info', t('levelsEven'))
      } catch (error) { fail(error) }
    },
    reverseClip: function () {
      var ops = window.JianyingEditOps
      var clip = selectedClip()
      if (!ops || typeof ops.toggleReverse !== 'function' || !clip) { DP.setMessage('info', t('needSelectClip')); return }
      try { apply(ops.toggleReverse(state.document, clip.id)) } catch (error) { fail(error) }
    },
    /** 分离音频：提取视频音轨成新的音频片段，原视频片段保留。 */
    separateAudio: function () { separateSelectedAudio('audio') },
    /** 人声分离：把视频音轨拆成人声与伴奏两个音频片段（本机无专用引擎时为 ffmpeg 近似方案）。 */
    separateVocal: function () { separateSelectedAudio('vocal') },
    muteTrack: function (button) { toggleTrackField(button, 'muted') },
    hideTrack: function (button) { toggleTrackField(button, 'hidden') },
    lockTrack: function (button) { toggleTrackField(button, 'locked') },
    removeTrack: function (button) {
      try { apply(Core.removeTrack(state.document, button.getAttribute('data-id') || '')) } catch (error) { fail(error) }
    },
    toggleAgent: function () { state.agent.open = !state.agent.open; render() },
    toggleSnap: function () { state.snap = !state.snap; render() },
    agentRun: runAgent,
    splitHere: function () {
      var clip = state.document.clips.find(function (item) { return item.id === state.selectedId })
      if (!clip) return
      try { apply(Core.splitClip(state.document, clip.id, state.document.playheadUs)) } catch (error) { fail(error) }
      closeMenu()
    },
    duplicateSel: function () { actions.duplicate(); closeMenu() },
    rippleSel: function () { actions.ripple(); closeMenu() },
    removeSel: function () { removeSelected(); closeMenu() },
    copySel: function () {
      var clip = state.document.clips.find(function (item) { return item.id === state.selectedId })
      state.clipboard = clip ? Object.assign({}, clip) : null
      closeMenu()
    },
    pasteHere: function () {
      var source = state.clipboard
      closeMenu()
      if (!source) return
      // 按片段类型落到对应轨道（文字→文字轨，音频→音频轨，其余→视频轨）；没有同类轨道时新建一条，绝不回退到类型不匹配的轨道。
      var wanted = Core.trackKindForClipKind(source.kind)
      try {
        var doc = state.document
        var track = doc.tracks.find(function (item) { return item.kind === wanted })
        if (!track) {
          doc = Core.addTrack(doc, wanted)
          track = doc.tracks[doc.tracks.length - 1]
        }
        var start = doc.playheadUs
        // 从播放头开始找第一个不重叠的位置。
        for (var attempt = 0; attempt < 50 && Core.overlapping(doc, track.id, start, source.durationUs).length > 0; attempt += 1) {
          start += source.durationUs
        }
        apply(Core.addClip(doc, {
          trackId: track.id, name: source.name + ' 副本', path: source.path, kind: source.kind,
          startUs: start, durationUs: source.durationUs, trimStartUs: source.trimStartUs,
          speed: source.speed, volume: source.volume, text: source.text
        }))
      } catch (error) { fail(error) }
    }
  }

  function closeMenu() {
    state.menu = null
    render()
  }

  function toggleTrackField(button, field) {
    var id = button.getAttribute('data-id')
    var tracks = state.document.tracks.map(function (track) {
      return track.id === id ? Object.assign({}, track, (function () { var patch = {}; patch[field] = !track[field]; return patch })()) : track
    })
    state.document = Object.assign({}, state.document, { tracks: tracks })
    render()
    // 隐藏 / 静音切换后立即同步预览：播放中下一帧按新轨道设置重同步（停掉被静音/隐藏的音频），
    // 暂停时刷新预览 DOM 并停掉残留媒体。
    if (state.playing) syncPreviewPlayback()
    else seekPreviewToPlayhead()
  }

  function onClick(event) {
    var button = event.target.closest('[data-act]')
    if (!button) return
    var act = button.getAttribute('data-act') || ''
    // 顶栏「菜单 ▾」与右键菜单里的条目点完即收起菜单（菜单入口按钮本身不在菜单内）。
    if (state.menuOpen && button.closest('.jy-ed-menu-pop') && act !== 'editor:toggleMenu') {
      state.menuOpen = false
    }
    var inContextMenu = Boolean(button.closest('.jy-ed-context'))
    if (inContextMenu && act !== 'editor:none') {
      // 先记下“需要关闭右键菜单”，动作执行完后再关闭，避免动作里自己 render 时菜单还开着。
      state.menu = null
    }
    if (act === 'editor:agentContext') {
      ACTIONS.agentContext(button)
      return
    }
    if (act.indexOf('editor:') !== 0) return
    var name = act.slice('editor:'.length)
    var handler = ACTIONS[name]
    if (handler) handler(button)
    // 动作本身没有触发重绘（例如取消了输入）时，至少把菜单收起。
    if (inContextMenu && document.querySelector('.jy-ed-context')) render()
  }

  /** Agent 输入框：边输入边记进 state，重绘后内容不丢；回车直接执行。 */
  function onInput(event) {
    var target = event.target
    var agent = target.closest('[data-agent-input]')
    if (agent) { state.agent.input = agent.value; return }
    // 左侧素材搜索：只替换卡片区，不重建输入框，光标与输入焦点保持不动。
    if (target.matches && target.matches('[data-act="editor:mediaSearch"]')) {
      state.mediaQuery = String(target.value || '')
      var host = document.querySelector('[data-jy-media-cards]')
      if (host) host.innerHTML = mediaCardsHtml()
      return
    }
    // 缩放滑杆：围绕播放头调整缩放。
    var slider = target.closest('.sc-zoom-slider')
    if (slider) {
      var next = Math.min(400, Math.max(2, Number(slider.value) || state.view.pixelsPerSecond))
      state.view = Core.zoom(state.view, next / state.view.pixelsPerSecond, state.document.playheadUs)
      render()
      return
    }
    // 属性面板滑杆：拖动时只更新旁边的数值显示，松手（change）后一次性提交，避免重绘打断拖动。
    if (target.matches && target.matches('input[type="range"][data-act="editor:setClip"]')) {
      var key = target.getAttribute('data-field') || ''
      var kind = target.getAttribute('data-display') || 'number'
      var id = target.getAttribute('data-id') || ''
      var value = Number(target.value)
      if (!key || !isFinite(value)) return
      var text = formatDisplayNumber(kind, value)
      // 只同步同一片段、同一字段的非 range 输入框（避免多选/重复字段时改到别的片段）。
      var pair = document.querySelectorAll('input[data-act="editor:setClip"][data-field="' + key + '"][data-id="' + id + '"]')
      pair.forEach(function (node) {
        if (node !== target && node.type !== 'range') node.value = text
      })
    }
  }

  function onKeyDownInput(event) {
    if (event.target && event.target.matches && event.target.matches('[data-agent-input]') && event.key === 'Enter') {
      event.preventDefault()
      runAgent()
    }
  }

  function onChange(event) {
    // 标记名称：失焦/回车时写回标记。
    var markerName = event.target.closest ? event.target.closest('[data-act="editor:markerName"]') : null
    if (markerName) {
      var ops = window.JianyingEditOps
      if (ops && typeof ops.updateMarker === 'function') {
        try { apply(ops.updateMarker(state.document, markerName.getAttribute('data-id') || '', { name: String(markerName.value || '').slice(0, 60) })) } catch (error) { fail(error) }
      }
      return
    }
    // 导出面板控件变化：用当前表单值即时刷新右侧概览与「导出」按钮可用性。
    var exportField = event.target.closest ? event.target.closest('[data-ex-field]') : null;
    if (exportField) {
      var dialog = exportField.closest('.jy-ex-dialog')
      var exporter = window.JianyingExport
      if (dialog && exporter && typeof exporter.readSettings === 'function') {
        var settings = exporter.readSettings(dialog)
        state.exportSettings = settings
        var validation = typeof exporter.validate === 'function' ? exporter.validate(settings, state.document) : { ok: true, error: '' }
        var summaryNode = dialog.querySelector('.jy-ex-summary')
        if (summaryNode && typeof exporter.renderSummary === 'function') {
          summaryNode.outerHTML = exporter.renderSummary(settings, state.document, { t: t, esc: esc })
        }
        var confirmBtn = dialog.querySelector('[data-act="editor:confirmExport"]')
        if (confirmBtn) confirmBtn.disabled = !validation.ok
        var errorNode = dialog.querySelector('.jy-ex-error')
        if (validation.ok && errorNode && errorNode.parentNode) errorNode.parentNode.removeChild(errorNode)
        if (!validation.ok && !errorNode) {
          var body = dialog.querySelector('.jy-ex-body') || dialog
          var div = document.createElement('div')
          div.className = 'jy-ex-error'
          div.setAttribute('role', 'alert')
          div.textContent = validation.error
          body.appendChild(div)
        }
      }
      return
    }
    // 多选批量：同一字段一次改到所有选中片段。
    var multi = event.target.closest('[data-act="editor:setMulti"]')
    if (multi) {
      var field = multi.getAttribute('data-field') || ''
      var value = Number(multi.value)
      if (!field || !Number.isFinite(value)) return
      var document = state.document
      try {
        state.selected.forEach(function (id) {
          var patch = {}
          patch[field] = value
          document = Core.updateClip(document, id, patch)
        })
        apply(document)
      } catch (error) {
        fail(error)
      }
      return
    }
    // 多选整体平移。
    var shift = event.target.closest('[data-act="editor:shiftMulti"]')
    if (shift) {
      var deltaMs = Number(shift.value)
      if (!Number.isFinite(deltaMs) || deltaMs === 0) return
      try { apply(Core.moveClips(state.document, state.selected, Math.round(deltaMs * 1000))) } catch (error) { fail(error) }
      return
    }
    // 下拉字段（淡入/淡出曲线、混合模式）：字符串字段，值由后端白名单校验。
    var selectField = event.target.closest('[data-act="editor:setClipCurve"], [data-act="editor:setClipBlend"]')
    if (selectField) {
      var selectId = selectField.getAttribute('data-id') || ''
      var selectKey = selectField.getAttribute('data-field') || ''
      if (!selectKey) return
      try { apply(Core.updateClip(state.document, selectId, (function () { var patch = {}; patch[selectKey] = String(selectField.value || ''); return patch })())) } catch (error) { fail(error) }
      return
    }
    // 颜色字段（文字颜色、描边颜色）：只接受 #rrggbb。
    var colorField = event.target.closest('[data-act="editor:setClipColor"]')
    if (colorField) {
      var colorId = colorField.getAttribute('data-id') || ''
      var colorKey = colorField.getAttribute('data-field') || ''
      var colorValue = String(colorField.value || '').toLowerCase()
      if (!colorKey || !/^#[0-9a-f]{6}$/.test(colorValue)) return
      try { apply(Core.updateClip(state.document, colorId, (function () { var patch = {}; patch[colorKey] = colorValue; return patch })())) } catch (error) { fail(error) }
      return
    }
    // 属性面板的复选框开关：布尔字段。
    var flag = event.target.closest('[data-act="editor:setClipFlag"]')
    if (flag) {
      var flagId = flag.getAttribute('data-id') || ''
      var flagKey = flag.getAttribute('data-field') || ''
      if (!flagKey) return
      var checked = Boolean(flag.checked)
      var patch = {}
      // 「混合」开关：勾上恢复不透明度，取消时把混合关掉（opacity 0 表示关闭）。
      if (flagKey === 'mixEnabled') {
        patch = { opacity: checked ? (Number(fieldOfClip(flagId, 'opacity', 0)) || 0.5) : 0 }
      } else {
        patch[flagKey] = checked
      }
      try { apply(Core.updateClip(state.document, flagId, patch)) } catch (error) { fail(error) }
      return
    }
    // 文字片段文本：失焦/回车时提交。
    var textarea = event.target.closest('[data-act="editor:setClipText"]')
    if (textarea) {
      var textId = textarea.getAttribute('data-id') || ''
      var textValue = String(textarea.value || '').slice(0, 500)
      try { apply(Core.updateClip(state.document, textId, { text: textValue, name: textValue.trim().slice(0, 20) || '文字' })) } catch (error) { fail(error) }
      return
    }
    var field = event.target.closest('[data-act="editor:setClip"]')
    if (!field) return
    var id = field.getAttribute('data-id') || ''
    var key = field.getAttribute('data-field') || ''
    var displayKind = field.getAttribute('data-display') || 'number'
    var single = Number(field.value)
    if (!key || !isFinite(single)) return
    var normalized = single
    // 文本片段的毫秒字段换算成微秒并改回文档字段名。
    if (key === 'startUsMs') { key = 'startUs'; normalized = Math.max(0, Math.round(single * 1000)) }
    else if (key === 'durationUsMs') { key = 'durationUs'; normalized = Math.max(Core.MIN_CLIP_US, Math.round(single * 1000)) }
    else {
      // 显示域输入（dB / 秒 / 百分比 / 角度）先换算回文档值，再决定是否取整。
      normalized = fromDisplayValue(displayKind, single)
      var isIntegerField = key === 'startUs' || key === 'durationUs' || key === 'trimStartUs' || key === 'fadeInUs' || key === 'fadeOutUs'
      if (isIntegerField) normalized = Math.round(normalized)
    }
    try {
      apply(Core.updateClip(state.document, id, (function () { var patch = {}; patch[key] = normalized; return patch })()))
    } catch (error) {
      fail(error)
    }
  }

  /** 读片段当前某个字段，缺省用 fallback。 */
  function fieldOfClip(clipId, key, fallback) {
    var clip = state.document.clips.find(function (item) { return item.id === clipId })
    return clip && clip[key] !== undefined && clip[key] !== null ? clip[key] : fallback
  }

  /** 只移动播放头并重绘，不写入工程（移动播放头不是编辑，不应触发保存或新建工程）。 */
  function seekTo(us) {
    state.document = Core.seek(state.document, us)
    render()
    seekPreviewToPlayhead()
  }

  function onLaneClick(event) {
    var lane = event.target.closest('.sc-track-lane')
    if (!lane) return
    if (event.target.closest('.sc-clip') || event.target.closest('.sc-lane-add')) return
    var rect = lane.getBoundingClientRect()
    seekTo(Core.pxToUs(state.view, event.clientX - rect.left))
  }

  /** 点击时间线空白处（轨道区之外）取消选择；点面板控件、标尺与左右面板不清选中。 */
  function onClearSelection(event) {
    if (state.dragging) return
    var target = event.target
    if (target.closest('.sc-clip') || target.closest('.sc-menu-pop')) return
    // 属性面板里的任何控件（按钮/输入/滑杆/复选框/下拉/文本域/标签）都属于编辑当前片段，不清选中。
    if (target.closest('.sc-inspector') || target.closest('.jy-ed-panel') || target.closest('.jy-ed-topbar')) return
    if (target.closest('[data-act]') || target.closest('input') || target.closest('button') ||
        target.closest('textarea') || target.closest('select') || target.closest('label') || target.closest('.sc-ruler')) return
    if (target.closest('.sc-timeline-wrap') || target.closest('.sc-toolbar')) {
      if (state.selected.length === 0) return
      state.selected = []
      state.selectedId = ''
      render()
    }
  }

  function onRulerClick(event) {
    // 标尺上的标记/入出点括号是独立控件，点它们只做自己的动作，不顺带移动播放头。
    if (event.target.closest('.jy-ed-marker') || event.target.closest('.jy-ed-inout')) return
    var ruler = event.target.closest('.sc-ruler')
    if (!ruler) return
    var rect = ruler.getBoundingClientRect()
    seekTo(Core.pxToUs(state.view, event.clientX - rect.left))
  }

  /* ── 拖拽：片段整体移动或左右拉伸（带吸附） ───────────────────────── */

  /** 预览里拖动 / 缩放元素：pointerdown 时判断是角点手柄（缩放）还是图层内部（移动）。 */
  function startPreviewDrag(event) {
    var layer = event.target.closest('.jy-ed-preview-layer')
    if (!layer) return false
    var clipId = layer.getAttribute('data-preview-clip') || ''
    var clip = state.document.clips.find(function (item) { return item.id === clipId })
    var monitor = document.querySelector('.jy-ed-monitor')
    if (!clip || !monitor) return false
    var rect = monitor.getBoundingClientRect()
    if (!(rect.width > 0 && rect.height > 0)) return false
    var corner = event.target.closest('.jy-ed-transform-handle')
    var layerRect = layer.getBoundingClientRect()
    var centerX = layerRect.left + layerRect.width / 2
    var centerY = layerRect.top + layerRect.height / 2
    var startDistance = Math.hypot(event.clientX - centerX, event.clientY - centerY)
    // 点未选中的元素：先选中再开始拖动（整页重绘后 DOM 会替换，所以先算好坐标）。
    var alreadySelected = state.selected.indexOf(clipId) >= 0
    if (!alreadySelected) {
      state.selected = [clipId]
      state.selectedId = clipId
    }
    document.body.classList.add('sc-dragging')
    state.menu = null
    state.dragging = {
      id: clipId,
      mode: corner ? 'preview-scale' : 'preview-move',
      startX: event.clientX,
      startY: event.clientY,
      monitorWidth: rect.width,
      monitorHeight: rect.height,
      startDistance: startDistance > 0 ? startDistance : 1,
      origin: {
        startUs: clip.startUs,
        durationUs: clip.durationUs,
        trimStartUs: clip.trimStartUs,
        speed: clip.speed,
        kind: clip.kind,
        positionX: Number(field(clip, 'positionX', 0)) || 0,
        positionY: Number(field(clip, 'positionY', 0)) || 0,
        scale: Number(field(clip, 'scale', 100)) || 100
      },
      originDocument: state.document
    }
    if (!alreadySelected) render()
    event.preventDefault()
    return true
  }

  /** 拖动预览元素时直接更新图层样式与属性面板输入框，避免整页重绘打断拖动。 */
  function updatePreviewLayer(clip) {
    var layer = document.querySelector('.jy-ed-preview-layer[data-preview-clip="' + clip.id + '"]')
    if (layer) layer.setAttribute('style', previewTransform(clip))
    ;['positionX', 'positionY', 'scale'].forEach(function (key) {
      var input = document.querySelector('input[data-act="editor:setClip"][data-field="' + key + '"][data-id="' + clip.id + '"]')
      if (!input) return
      var value = field(clip, key, key === 'scale' ? 100 : 0)
      if (input.type === 'range') input.value = String(value)
      else input.value = String(Math.round(value))
      var pair = document.querySelectorAll('input[data-act="editor:setClip"][data-field="' + key + '"][data-id="' + clip.id + '"]')
      pair.forEach(function (node) { if (node !== input) node.value = String(Math.round(value)) })
    })
  }

  function onPointerDown(event) {
    // 标尺上的标记/入出点括号是独立控件，不进入播放头拖动。
    if (event.target.closest('.jy-ed-marker') || event.target.closest('.jy-ed-inout')) return
    // 预览区里的画面 / 文字元素：拖动移动位置，拖四角控制点缩放（剪映交互）。
    if (startPreviewDrag(event)) return
    // 切刀模式：在指针所在时间点切开该轨道上覆盖该时间的片段，不进入拖拽。
    if (state.cutMode) {
      var cutLane = event.target.closest('.sc-track-lane')
      if (cutLane) {
        var cutTrackEl = cutLane.closest('.sc-track')
        var cutTrackId = cutTrackEl ? cutTrackEl.getAttribute('data-track-id') || '' : ''
        var cutRect = cutLane.getBoundingClientRect()
        var cutUs = Core.pxToUs(state.view, event.clientX - cutRect.left)
        var cutDoc = state.document
        cutDoc.clips.filter(function (item) {
          return item.trackId === cutTrackId && cutUs > item.startUs && cutUs < item.startUs + item.durationUs
        }).slice().forEach(function (item) {
          try { cutDoc = Core.splitClip(cutDoc, item.id, cutUs) } catch (error) { /* 距离片段边缘太近时忽略 */ }
        })
        if (cutDoc !== state.document) apply(cutDoc)
        event.preventDefault()
        return
      }
    }
    // 播放头/标尺上按下：进入精细拖动，按指针位置定位（可随时松手）。
    var ruler = event.target.closest('.sc-ruler')
    if (ruler) {
      state.dragging = { mode: 'playhead', ruler: ruler }
      // 捕获在视图根节点上：标尺节点每次重绘都会被替换，capture 会立刻丢失且指针移出 root 后收不到事件。
      var captureRoot = event.currentTarget
      if (captureRoot && captureRoot.setPointerCapture) { try { captureRoot.setPointerCapture(event.pointerId) } catch (error) { /* 合成事件没有活动指针 */ } }
      event.preventDefault()
      return
    }
    var handle = event.target.closest('[data-handle]')
    var clipEl = event.target.closest('.sc-clip')
    if (!clipEl) return
    var id = clipEl.getAttribute('data-id') || ''
    var clip = state.document.clips.find(function (item) { return item.id === id })
    if (!clip) return
    // 拖动时锁住文本选择与光标，手感更稳。
    document.body.classList.add('sc-dragging')
    // 多选：Shift 或 Ctrl/Cmd 点选切换，普通点击只选这一个。
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      state.selected = state.selected.indexOf(id) >= 0
        ? state.selected.filter(function (item) { return item !== id })
        : state.selected.concat([id])
    } else if (state.selected.indexOf(id) < 0) {
      state.selected = [id]
    }
    state.selectedId = id
    state.menu = null
    state.dragging = {
      id: id,
      mode: handle ? handle.getAttribute('data-handle') : 'move',
      startX: event.clientX,
      origin: { startUs: clip.startUs, durationUs: clip.durationUs, trimStartUs: clip.trimStartUs, speed: clip.speed, kind: clip.kind },
      originTrack: clip.trackId,
      // 拖动前的整份文档：松手后把这一串历史合并成一次撤销。
      originDocument: state.document
    }
    if (clipEl.setPointerCapture) { try { clipEl.setPointerCapture(event.pointerId) } catch (error) { /* 合成事件没有活动指针 */ } }
    event.preventDefault()
    render()
  }

  /** 指针所在轨道 id：按指针下最近的轨道行判断，用于跨轨拖动。 */
  function trackIdAt(event) {
    var row = document.elementFromPoint(event.clientX, event.clientY)
    var trackEl = row && row.closest ? row.closest('.sc-track') : null
    return trackEl ? trackEl.getAttribute('data-track-id') || '' : ''
  }

  function onPointerMove(event) {
    var drag = state.dragging
    if (!drag) return
    if (drag.mode === 'playhead') {
      // 每次重绘都会替换标尺节点：必须取当前 DOM 里的标尺，旧节点已脱离文档、rect 为 0。
      var ruler = document.querySelector('.sc-ruler') || drag.ruler
      var rect = ruler.getBoundingClientRect()
      var at = Core.pxToUs(state.view, event.clientX - rect.left)
      // 按住 Shift 时吸附到整秒。
      if (event.shiftKey) at = Math.round(at / 1_000_000) * 1_000_000
      state.document = Core.seek(state.document, at)
      // 只刷新时间线与时间码，不重建整页（拖动更顺滑、不打断预览和滚动位置）。
      state.renderScope = 'grid'
      render()
      // 暂停时拖动播放头：同步预览画面并停掉所有媒体（拖动过程中不能有残留声音）。
      if (!state.playing) {
        seekPreviewToPlayhead()
      } else {
        syncPreviewPlayback()
      }
      return
    }
    if (drag.mode === 'preview-move' || drag.mode === 'preview-scale') {
      var patch = {}
      if (drag.mode === 'preview-move') {
        // 指针像素位移换算成画布宽高百分比，限制在 -100..100（与属性面板 / 导出渲染的范围一致）。
        var nextX = Math.max(-100, Math.min(100, drag.origin.positionX + ((event.clientX - drag.startX) / drag.monitorWidth) * 100))
        var nextY = Math.max(-100, Math.min(100, drag.origin.positionY + ((event.clientY - drag.startY) / drag.monitorHeight) * 100))
        patch = { positionX: Math.round(nextX * 10) / 10, positionY: Math.round(nextY * 10) / 10 }
      } else {
        // 缩放：按指针到图层中心的距离相对按下时的距离等比缩放，限制在 1..1000（与属性面板范围一致）。
        var layer = document.querySelector('.jy-ed-preview-layer[data-preview-clip="' + drag.id + '"]')
        if (!layer) return
        var rect = layer.getBoundingClientRect()
        var dist = Math.hypot(event.clientX - (rect.left + rect.width / 2), event.clientY - (rect.top + rect.height / 2))
        var nextScale = Math.max(1, Math.min(1000, drag.origin.scale * (dist / drag.startDistance)))
        patch = { scale: Math.round(nextScale) }
      }
      try {
        state.document = Core.updateClip(state.document, drag.id, patch)
        var updated = state.document.clips.find(function (item) { return item.id === drag.id })
        if (updated) updatePreviewLayer(updated)
        state.dragTip = ''
        state.dragTipError = false
        state.error = ''
      } catch (error) {
        state.error = error.message
        state.dragTip = error.message
        state.dragTipError = true
        updateDragTip()
      }
      return
    }
    var deltaUs = Math.round(((event.clientX - drag.startX) / state.view.pixelsPerSecond) * 1_000_000)
    // 吸附容差按屏幕像素换算成时间，缩放时手感一致；关闭吸附时容差为 0。
    var toleranceUs = state.snap ? Math.round((8 / state.view.pixelsPerSecond) * 1_000_000) : 0
    // 拖到时间线视口左右边缘时自动滚动，长工程里也能拖到看不见的位置。
    autoScrollDuringDrag(event)
    try {
      if (drag.mode === 'move') {
        var raw = Math.max(0, drag.origin.startUs + deltaUs)
        var start = Core.snapUs(state.document, raw, toleranceUs, drag.id)
        state.snapped = toleranceUs > 0 && start !== raw
        // 多选时整组平移，相对位置不变；单选时按指针所在轨道移动。
        if (state.selected.length > 1 && state.selected.indexOf(drag.id) >= 0) {
          var applied = drag.appliedDelta || 0
          state.document = Core.moveClips(state.document, state.selected, start - drag.origin.startUs - applied)
          drag.appliedDelta = start - drag.origin.startUs
        } else {
          var targetTrack = trackIdAt(event) || drag.originTrack
          var targetTrackInfo = state.document.tracks.find(function (item) { return item.id === targetTrack })
          // 指针停在类型不匹配的轨道上（如把视频片段拖到音频轨）：拒绝本次移动并提示，不把视频塞进音频轨。
          if (targetTrackInfo && !clipKindFitsTrack(drag.origin.kind, targetTrackInfo.kind)) {
            Core.assertClipFitsTrack(drag.origin.kind, targetTrackInfo.kind, targetTrackInfo.name)
          }
          state.document = Core.moveClip(state.document, drag.id, targetTrack, start)
        }
        var moved = state.document.clips.find(function (item) { return item.id === drag.id })
        state.dragTip = moved ? Core.timecode(moved.startUs, true) + ' → ' + Core.timecode(moved.startUs + moved.durationUs, true) : ''
      } else {
        state.document = Core.trimClip(state.document, drag.id, drag.mode === 'trim-start' ? 'start' : 'end', deltaUs, drag.origin)
        var trimmed = state.document.clips.find(function (item) { return item.id === drag.id })
        state.snapped = false
        state.dragTip = trimmed ? t('dragDuration') + ' ' + (trimmed.durationUs / 1_000_000).toFixed(2) + 's' : ''
      }
      state.error = ''
      state.dragTipError = false
      state.renderScope = 'grid'
      render()
    } catch (error) {
      // 重叠/锁定等约束不通过时，在拖动提示条里即时说明原因（而不是等松手后才弹 toast）。
      state.error = error.message
      state.dragTip = error.message
      state.dragTipError = true
      state.snapped = false
      updateDragTip()
    }
  }

  /** 拖动到时间线左右边缘 40px 内时，按距离滚动时间线。 */
  function autoScrollDuringDrag(event) {
    var wrap = document.querySelector('.sc-timeline-wrap')
    if (!wrap) return
    var rect = wrap.getBoundingClientRect()
    var edge = 40
    if (event.clientX > rect.right - edge) wrap.scrollLeft += 16
    else if (event.clientX < rect.left + edge) wrap.scrollLeft = Math.max(0, wrap.scrollLeft - 16)
  }

  function onPointerUp() {
    if (!state.dragging) return
    var drag = state.dragging
    var wasDrag = drag.mode !== 'playhead'
    state.dragging = null
    state.dragTip = ''
    state.dragTipError = false
    state.snapped = false
    state.renderScope = 'full'
    document.body.classList.remove('sc-dragging')
    // 拖动过程中的逐帧提交合并成一次撤销。
    if (wasDrag && drag.originDocument) state.document = Core.collapseHistory(state.document, drag.originDocument)
    if (wasDrag) {
      ensureProject()
        .then(function (id) { if (id) return persist() })
        .catch(function (error) { state.error = error.message; render() })
    }
    render()
    // 播放头拖动松手：按当前播放头同步预览（暂停时同时停掉所有媒体，避免残留声音）。
    if (!wasDrag) {
      if (state.playing) syncPreviewPlayback()
      else seekPreviewToPlayhead()
    }
  }

  /** 点击其它位置时收起右键菜单。 */
  function onCloseMenu(event) {
    if (state.menu && !event.target.closest('.sc-menu-pop')) { state.menu = null; render() }
  }

  /* ── 从左侧素材拖到时间线：放到已有轨道或新建轨道 ────────────────── */

  var DRAG_MIME = 'application/x-jy-media'

  /** 按素材来源找拖动的条目：只有导入的媒体素材可以拖进时间线；草稿是完整工程，不能当片段拖入。 */
  function draggedMedia(id, source) {
    if (source !== 'import') return null
    var item = (state.importedMedia || []).find(function (entry) { return entry.id === id })
    return item ? { name: item.name, path: item.path, kind: item.kind || mediaKindOf(item.path) } : null
  }

  function onDragStart(event) {
    var card = event.target.closest && event.target.closest('.jy-ed-media-card')
    if (!card) return
    var id = card.getAttribute('data-id') || ''
    var source = card.getAttribute('data-media-source') || (card.getAttribute('data-act') === 'editor:addMedia' ? 'import' : 'draft')
    var media = draggedMedia(id, source)
    if (!media) { event.preventDefault(); return }
    state.draggingMedia = { id: id, source: source, media: media }
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy'
      try {
        event.dataTransfer.setData(DRAG_MIME, JSON.stringify({ id: id, source: source }))
        event.dataTransfer.setData('text/plain', media.name)
      } catch (error) { /* 某些环境禁止写自定义类型 */ }
    }
  }

  function onDragEnd() {
    state.draggingMedia = null
    var wrap = document.querySelector('.sc-timeline-wrap')
    if (wrap) wrap.classList.remove('is-drop-target', 'is-drop-newtrack')
  }

  /** 读取当前拖动的素材：优先内存态（同一次会话里 dragstart 记录），否则回退解析 dataTransfer。 */
  function readDraggedMedia(event) {
    if (state.draggingMedia) return state.draggingMedia
    if (!event || !event.dataTransfer) return null
    var raw = ''
    try { raw = event.dataTransfer.getData(DRAG_MIME) } catch (error) { raw = '' }
    if (!raw) return null
    try {
      var data = JSON.parse(raw)
      var media = draggedMedia(data.id, data.source)
      if (!media) return null
      return { id: data.id, source: data.source, media: media }
    } catch (error) {
      return null
    }
  }

  /** 片段类型 vs 轨道类型：音频片段只进音频轨，视频 / 图片片段只进视频轨，文字片段只进文字轨。 */
  function clipKindFitsTrack(kind, trackKind) {
    if (!trackKind) return false
    return Core.trackKindForClipKind(kind) === trackKind
  }

  function onDragOver(event) {
    if (!readDraggedMedia(event)) return
    var wrap = event.target.closest && event.target.closest('.sc-timeline-wrap')
    if (!wrap) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    var row = event.target.closest('.sc-track')
    wrap.classList.add('is-drop-target')
    wrap.classList.toggle('is-drop-newtrack', !row)
  }

  function onDragLeave(event) {
    var wrap = event.target.closest && event.target.closest('.sc-timeline-wrap')
    if (!wrap) return
    if (event.relatedTarget && wrap.contains(event.relatedTarget)) return
    wrap.classList.remove('is-drop-target', 'is-drop-newtrack')
  }

  /** 在没有重叠的位置放下片段：先试落点，再每次往后挪一个片段时长（最多 60 次）。 */
  function addClipAt(doc, trackId, media, startUs, durationUs) {
    var start = Math.max(0, Math.round(startUs))
    for (var attempt = 0; attempt < 60 && Core.overlapping(doc, trackId, start, durationUs).length > 0; attempt += 1) {
      start += durationUs
    }
    return Core.addClip(doc, {
      trackId: trackId,
      name: media.name,
      path: media.path,
      kind: media.kind,
      startUs: start,
      durationUs: durationUs,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: ''
    })
  }

  function onDrop(event) {
    var dragged = readDraggedMedia(event)
    if (!dragged) return
    var wrap = event.target.closest && event.target.closest('.sc-timeline-wrap')
    if (!wrap) return
    event.preventDefault()
    wrap.classList.remove('is-drop-target', 'is-drop-newtrack')
    state.draggingMedia = null
    var media = dragged.media
    var kind = media.kind === 'audio' ? 'audio' : media.kind === 'image' ? 'image' : 'video'
    var durationUs = 5_000_000
    var row = event.target.closest('.sc-track')
    var doc = state.document
    var trackId = ''
    if (row) {
      trackId = row.getAttribute('data-track-id') || ''
      var targetTrack = doc.tracks.find(function (item) { return item.id === trackId })
      // 素材类型与轨道类型不匹配（如视频拖到音频轨）：不硬塞进去，改为新建对应类型的轨道。
      if (!targetTrack || !clipKindFitsTrack(kind, targetTrack.kind)) row = null
    }
    if (row) {
      trackId = row.getAttribute('data-track-id') || ''
      var lane = row.querySelector('.sc-track-lane')
      var laneRect = lane ? lane.getBoundingClientRect() : row.getBoundingClientRect()
      var startUs = Core.pxToUs(state.view, event.clientX - laneRect.left)
      try {
        var updated = addClipAt(doc, trackId, media, startUs, durationUs)
        state.selected = [updated.clip.id]
        state.selectedId = updated.clip.id
        apply(updated.document)
        return
      } catch (error) {
        fail(error)
        return
      }
    }
    // 拖到轨道下方 / 轨道区空白处：按素材类型新建一条轨道，再放到对应时间。
    var content = wrap.querySelector('.jy-ed-tl-content')
    var contentRect = content ? content.getBoundingClientRect() : wrap.getBoundingClientRect()
    var laneLeft = contentRect.left + TRACK_HEAD_W
    var dropStartUs = Core.pxToUs(state.view, event.clientX - laneLeft)
    try {
      doc = Core.addTrack(doc, kind === 'audio' ? 'audio' : 'video')
      var created = doc.tracks[doc.tracks.length - 1]
      trackId = created.id
      var added = addClipAt(doc, trackId, media, dropStartUs, durationUs)
      state.selected = [added.clip.id]
      state.selectedId = added.clip.id
      apply(added.document)
    } catch (error) {
      fail(error)
    }
  }

  function onWheel(event) {
    var wrap = event.target.closest('.sc-timeline-wrap')
    if (!wrap) return
    // 横向滚轮（触控板左右滑）或按住 Shift 时滚动时间线，否则缩放。
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      event.preventDefault()
      state.view = { pixelsPerSecond: state.view.pixelsPerSecond, scrollUs: Math.max(0, state.view.scrollUs + Math.round((event.deltaX || event.deltaY) * 8000)) }
      render()
      return
    }
    event.preventDefault()
    // 围绕鼠标所在时间缩放，指针下的内容保持不动。
    var rect = wrap.getBoundingClientRect()
    var anchorUs = Core.pxToUs(state.view, event.clientX - rect.left)
    var factor = event.deltaY < 0 ? 1.2 : 1 / 1.2
    state.view = Core.zoom(state.view, factor, anchorUs)
    render()
  }

  /** 右键菜单：定位到指针处，只对片段显示。 */
  function onContextMenu(event) {
    var clipEl = event.target.closest('.sc-clip')
    var laneEl = event.target.closest('.sc-track-lane')
    // 空白轨道处也弹菜单：可用「关闭此处空隙 / 关闭全部空隙 / 在此处添加标记」。
    if (!clipEl && !laneEl) return
    event.preventDefault()
    if (clipEl) {
      var id = clipEl.getAttribute('data-id') || ''
      if (state.selected.indexOf(id) < 0) { state.selected = [id]; state.selectedId = id }
    }
    state.menu = {
      id: clipEl ? clipEl.getAttribute('data-id') || '' : '',
      blank: !clipEl,
      x: Math.max(0, Math.min(event.clientX, window.innerWidth - 170)),
      y: Math.max(0, Math.min(event.clientY, window.innerHeight - 300))
    }
    render()
  }

  /** 双击轨道头改名或双击文字片段改文案。 */
  function onDoubleClick(event) {
    var head = event.target.closest('.sc-track-head')
    if (head) {
      var row = event.target.closest('.sc-track')
      var trackId = row ? row.getAttribute('data-track-id') : ''
      var track = state.document.tracks.find(function (item) { return item.id === trackId })
      if (!track) return
      askText(t('renameTrackPrompt'), track.name, { title: t('renameTrackPrompt') }).then(function (next) {
        if (next === null || String(next).trim() === '' || String(next).trim() === track.name) return
        try { apply(Core.renameTrack(state.document, trackId, String(next))) } catch (error) { fail(error) }
      })
      return
    }
    var clipEl = event.target.closest('.sc-clip')
    if (!clipEl) return
    var id = clipEl.getAttribute('data-id') || ''
    var clip = state.document.clips.find(function (item) { return item.id === id })
    if (!clip) return
    if (clip.kind === 'text') {
      askText(t('editTextPrompt'), clip.text, { title: t('toolText'), multiline: true }).then(function (next) {
        if (next === null) return
        var value = String(next).trim()
        try {
          apply(Core.updateClip(state.document, id, { text: value.slice(0, 500), name: value.slice(0, 20) || clip.name }))
        } catch (error) { fail(error) }
      })
      return
    }
    var rect = clipEl.parentElement.getBoundingClientRect()
    apply(Core.seek(state.document, Core.pxToUs(state.view, event.clientX - rect.left)))
  }

  /** 双击时间线空白区：在该时间点添加一个素材（文字轨加文字，其它轨从素材库加）。 */
  function onTimelineDoubleClick(event) {
    if (!event.target.closest('.sc-track-lane') || event.target.closest('.sc-clip') || event.target.closest('.sc-lane-add')) return
    var lane = event.target.closest('.sc-track-lane')
    var row = lane.closest('.sc-track')
    var trackId = row ? row.getAttribute('data-track-id') : ''
    var track = state.document.tracks.find(function (item) { return item.id === trackId })
    if (!track || track.locked) return
    var rect = lane.getBoundingClientRect()
    var at = Core.pxToUs(state.view, event.clientX - rect.left)
    state.document = Core.seek(state.document, at)
    addImportedByKind(track.kind, track.id)
  }

  /** 批量删除选中的全部片段（一次历史记录）。 */
  function removeSelected() {
    var ids = state.selected.slice()
    if (ids.length === 0) return
    var document = state.document
    ids.forEach(function (id) { document = Core.removeClip(document, id) })
    state.selected = []
    state.selectedId = ''
    apply(document)
  }

  /** 快捷键：空格播放、方向键逐秒移动播放头、S 切割、Delete 删除、Ctrl+Z/Ctrl+Y 撤销重做。 */
  /** 一秒对应的一帧时长（微秒）；用于逐帧移动。 */
  function frameUs() {
    return Math.round(1_000_000 / Math.max(1, state.document.fps))
  }

  function onKeyDown(event) {
    var target = event.target
    var tag = target && target.tagName
    var isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
    // Escape 优先：退出播放器全屏 / 关闭右键菜单 / 导出弹窗 / 菜单下拉，再取消进行中的拖动。
    if (event.key === 'Escape' && !state.dragging) {
      if (state.playerFullscreen) { state.playerFullscreen = false; render(); return }
      if (state.menu) { state.menu = null; render(); return }
      if (state.exportOpen) { state.exportOpen = false; render(); return }
      if (state.menuOpen) { state.menuOpen = false; render(); return }
    }
    if (event.key === 'Escape' && state.dragging) {
      if (state.dragging.originDocument) {
        // 整段拖动回退到开始前（包括历史）。
        state.document = state.dragging.originDocument
      }
      state.dragging = null
      state.dragTip = ''
      state.dragTipError = false
      document.body.classList.remove('sc-dragging')
      render()
      return
    }
    // 空格只对按钮类控件放行（避免滚动）；输入框里空格照常输入。
    if (event.code === 'Space' && !isField) { event.preventDefault(); togglePlay(); return }
    if (isField) return
    var shift = event.shiftKey
    // Alt+方向键：按 10 帧微移选中片段（没有选中时移动播放头）。
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      var nudge = (event.key === 'ArrowRight' ? 1 : -1) * frameUs() * 10
      var selected = state.document.clips.find(function (item) { return item.id === state.selectedId })
      if (selected) {
        try { apply(Core.updateClip(state.document, selected.id, { startUs: Math.max(0, selected.startUs + nudge) })) } catch (error) { fail(error) }
      } else {
        apply(Core.seek(state.document, state.document.playheadUs + nudge))
      }
      return
    }
    // 上下键：把选中片段移到相邻的同类轨道。
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.altKey) {
      if (moveSelectionToNeighborTrack(event.key === 'ArrowDown' ? 1 : -1)) { event.preventDefault(); return }
    }
    if ((event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S')) { event.preventDefault(); actions.saveDraft(); return }
    var step = shift ? 1_000_000 : frameUs()
    if (event.key === 'ArrowLeft') { event.preventDefault(); apply(Core.seek(state.document, state.document.playheadUs - step)); seekPreviewToPlayhead() }
    else if (event.key === 'ArrowRight') { event.preventDefault(); apply(Core.seek(state.document, state.document.playheadUs + step)); seekPreviewToPlayhead() }
    else if (event.key === 'Home') { event.preventDefault(); apply(Core.seek(state.document, 0)); seekPreviewToPlayhead() }
    else if (event.key === 'End') { event.preventDefault(); apply(Core.seek(state.document, Core.documentDurationUs(state.document))); seekPreviewToPlayhead() }
    else if (event.key === '[') { event.preventDefault(); adjustSelectedDuration(-100_000) }
    else if (event.key === ']') { event.preventDefault(); adjustSelectedDuration(100_000) }
    else if (event.key === 'Tab') { event.preventDefault(); cycleSelection(shift ? -1 : 1) }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'a' || event.key === 'A')) { event.preventDefault(); selectAll() }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'k' || event.key === 'K')) { event.preventDefault(); actions.split() }
    else if (event.key === 'c' || event.key === 'C') { if (!event.ctrlKey && !event.metaKey) { state.cutMode = !state.cutMode; render() } }
    else if (event.key === 'l' || event.key === 'L') { state.loop = !state.loop; render() }
    else if (event.key === 'm' || event.key === 'M') { if (shift) toggleCurrentTrackMute(); else ACTIONS.addMarker() }
    else if (event.key === 'i' || event.key === 'I') { ACTIONS.setIn() }
    else if (event.key === 'o' || event.key === 'O') { ACTIONS.setOut() }
    else if (shift && (event.key === 'x' || event.key === 'X')) { ACTIONS.clearInOut() }
    else if (event.key === 's' || event.key === 'S') actions.split()
    else if (event.key === 'd' || event.key === 'D') actions.duplicate()
    else if (event.key === 'Delete' || event.key === 'Backspace') { shift ? actions.ripple() : removeSelected() }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'z' || event.key === 'Z')) { event.preventDefault(); shift ? actions.redo() : actions.undo() }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'y' || event.key === 'Y')) { event.preventDefault(); actions.redo() }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'c' || event.key === 'C')) { event.preventDefault(); ACTIONS.copySel() }
    else if ((event.ctrlKey || event.metaKey) && (event.key === 'v' || event.key === 'V')) { event.preventDefault(); ACTIONS.pasteHere() }
    else if (event.key === '?') DP.setMessage && DP.setMessage('info', t('shortcutsText'))
  }

  /**
   * 把选中片段移到相邻的同类轨道（上下键）。
   * @returns 没有选中或没有相邻同类轨道时返回 false，让方向键回到播放头移动。
   */
  function moveSelectionToNeighborTrack(direction) {
    var clip = state.document.clips.find(function (item) { return item.id === state.selectedId })
    if (!clip) return false
    var track = state.document.tracks.find(function (item) { return item.id === clip.trackId })
    if (!track) return false
    var sameKind = state.document.tracks.filter(function (item) { return item.kind === track.kind })
    var position = sameKind.findIndex(function (item) { return item.id === track.id })
    var neighbor = sameKind[position + direction]
    if (!neighbor) return false
    try { apply(Core.moveClip(state.document, clip.id, neighbor.id, clip.startUs)) } catch (error) { fail(error) }
    return true
  }

  /** Tab / Shift+Tab：按时间线顺序切换选中片段。 */
  function cycleSelection(direction) {
    var ordered = state.document.clips.slice().sort(function (left, right) { return left.startUs - right.startUs })
    if (ordered.length === 0) return
    var current = ordered.findIndex(function (item) { return item.id === state.selectedId })
    var next = ordered[(current + direction + ordered.length) % ordered.length]
    if (!next) return
    state.selected = [next.id]
    state.selectedId = next.id
    apply(Core.seek(state.document, next.startUs))
  }

  /** Ctrl+A：选中全部片段。 */
  function selectAll() {
    state.selected = state.document.clips.map(function (item) { return item.id })
    state.selectedId = state.selected[0] || ''
    render()
  }

  /** `[`/`]` 缩短/加长选中片段的时长（至少保留最短时长）。 */
  function adjustSelectedDuration(deltaUs) {    var clip = state.document.clips.find(function (item) { return item.id === state.selectedId })
    if (!clip) return
    try {
      apply(Core.updateClip(state.document, clip.id, { durationUs: Math.max(Core.MIN_CLIP_US, clip.durationUs + deltaUs) }))
    } catch (error) { fail(error) }
  }

  /** `M` 切换选中片段所在轨道的静音。 */
  function toggleCurrentTrackMute() {
    var clip = state.document.clips.find(function (item) { return item.id === state.selectedId })
    var trackId = clip ? clip.trackId : state.document.tracks[0] && state.document.tracks[0].id
    if (!trackId) return
    state.document = Object.assign({}, state.document, {
      tracks: state.document.tracks.map(function (track) {
        return track.id === trackId ? Object.assign({}, track, { muted: !track.muted }) : track
      })
    })
    render()
    // 与轨道头静音按钮一致：立即把静音结果同步到预览播放。
    if (state.playing) syncPreviewPlayback()
    else seekPreviewToPlayhead()
  }

  DP.registerView({
    id: VIEW,
    mount: function (root) {
      root.addEventListener('click', onClick)
      root.addEventListener('click', onLaneClick)
      root.addEventListener('click', onRulerClick)
      root.addEventListener('click', onClearSelection)
      root.addEventListener('change', onChange)
      root.addEventListener('input', onInput)
      root.addEventListener('keydown', onKeyDownInput)
      root.addEventListener('pointerdown', onPointerDown)
      root.addEventListener('pointermove', onPointerMove)
      root.addEventListener('pointerup', onPointerUp)
      root.addEventListener('pointercancel', onPointerUp)
      root.addEventListener('wheel', onWheel, { passive: false })
      root.addEventListener('dragstart', onDragStart)
      root.addEventListener('dragover', onDragOver)
      root.addEventListener('dragleave', onDragLeave)
      root.addEventListener('drop', onDrop)
      root.addEventListener('dragend', onDragEnd)
      root.addEventListener('contextmenu', onContextMenu)
      root.addEventListener('dblclick', onDoubleClick)
      root.addEventListener('dblclick', onTimelineDoubleClick)
      root.addEventListener('pointerdown', onCloseMenu)
      // 媒体元数据事件不冒泡，用捕获阶段在视图根节点统一监听，拿到素材真实宽高。
      root.addEventListener('loadedmetadata', captureMediaSize, true)
      root.addEventListener('load', captureMediaSize, true)
      window.addEventListener('keydown', onKeyDown)
      loadLibrary()
    },
    unmount: function (root) {
      root.removeEventListener('click', onClick)
      root.removeEventListener('click', onLaneClick)
      root.removeEventListener('click', onRulerClick)
      root.removeEventListener('click', onClearSelection)
      root.removeEventListener('change', onChange)
      root.removeEventListener('input', onInput)
      root.removeEventListener('keydown', onKeyDownInput)
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('pointermove', onPointerMove)
      root.removeEventListener('pointerup', onPointerUp)
      root.removeEventListener('pointercancel', onPointerUp)
      root.removeEventListener('wheel', onWheel)
      root.removeEventListener('dragstart', onDragStart)
      root.removeEventListener('dragover', onDragOver)
      root.removeEventListener('dragleave', onDragLeave)
      root.removeEventListener('drop', onDrop)
      root.removeEventListener('dragend', onDragEnd)
      root.removeEventListener('contextmenu', onContextMenu)
      root.removeEventListener('dblclick', onDoubleClick)
      root.removeEventListener('dblclick', onTimelineDoubleClick)
      root.removeEventListener('pointerdown', onCloseMenu)
      root.removeEventListener('loadedmetadata', captureMediaSize, true)
      root.removeEventListener('load', captureMediaSize, true)
      window.removeEventListener('keydown', onKeyDown)
      // 整页重绘也会先 unmount 再 mount：只有真正离开剪辑界面（切到首页/模板/设置等）才停止播放，
      // 否则 DP.setMessage / DP.refresh / 素材库加载等直接调用 DP.render() 的整页重绘会打断播放。
      var jyNav = DP.state && DP.state.automation ? DP.state.automation.jy : null
      var stillInEditor = Boolean(DP.state) && DP.state.view === 'aipddcut-ai' && (!jyNav || jyNav.nav === 'editor')
      if (!stillInEditor) stopPlayback()
    },
    render: renderEditor,
    locales: {
      zh: {
        'editor.menuTitle': '视频剪辑',
        'editor.untitled': '未命名工程',
        'editor.toolStart': '跳到开头',
        'editor.toolPlay': '播放',
        'editor.toolPause': '暂停',
        'editor.toolEnd': '跳到结尾',
        'editor.toolSplit': '在播放头切割',
        'editor.toolRemove': '删除选中片段',
        'editor.toolRipple': '波纹删除（后续片段前移）',
        'editor.toolDuplicate': '复制片段',
        'editor.toolAddVideoTrack': '新增视频轨',
        'editor.toolAddAudioTrack': '新增音频轨',
        'editor.toolUndo': '撤销',
        'editor.toolRedo': '重做',
        'editor.toolZoomIn': '放大时间线',
        'editor.toolZoomOut': '缩小时间线',
        'editor.toolZoomFit': '缩放到全部',
        'editor.toolText': '添加文字',
        'editor.noTextTrack': '当前时间线没有文字轨道，请先在菜单里新增文字轨或新建工程。',
        'editor.toolPolish': 'AI 润色文案',
        'editor.toolSave': '导出剪映草稿',
        'editor.toolExportPremiere': '导出 Premiere XML 工程',
        'editor.toolExportFcp': '导出 FCPXML 工程',
        'editor.toolExportEdl': '导出 EDL 剪辑表',
        'editor.previewEmpty': '把片段放到播放头位置即可预览',
        'editor.inspectorEmpty': '在时间线上选中一个片段来调整它的属性',
        'editor.fieldStart': '起点',
        'editor.fieldDuration': '时长',
        'editor.fieldSpeed': '速度',
        'editor.fieldVolume': '音量',
        'editor.libraryTitle': '素材（草稿库）',
        'editor.libraryEmpty': '还没有导入的素材，点击导入添加',
        'editor.laneAdd': '添加素材',
        'editor.textPrompt': '输入文字内容',
        'editor.saveFirst': '先做一次编辑并保存，再导出草稿',
        'editor.exported': '已导出草稿：{dir}',
        'editor.exportNleDone': '已导出 {format} 工程文件',
        'editor.exportNleFailed': '导出失败：工程内容为空',
        'editor.exportedInstalled': '已导出并安装到剪映：{dir}',
        'editor.toolOpenJianying': '打开剪映',
        'editor.toolNewProject': '新建工程',
        'editor.jianyingOpened': '已请求打开剪映/CapCut',
        'editor.newProjectConfirm': '当前工程有未导出的片段，确定新建吗？',
        'editor.newProjectDone': '已新建空白工程',
        'editor.projectsTitle': '打开工程',
        'editor.projectsEmpty': '还没有保存过的工程',
        'editor.saving': '保存中…',
        'editor.saved': '已保存',
        'editor.saveFailed': '保存失败',
        'editor.polished': '已润色 {count} 条文案',
        'editor.agentButton': 'AI Agent',
        'editor.agentTitle': 'AI 剪辑 Agent',
        'editor.agentPlaceholder': '用一句话指挥剪辑，例如：把第 2 段缩短到 3 秒，并给结尾加 0.5 倍速',
        'editor.agentContext': '带上当前工程上下文',
        'editor.agentRun': '执行',
        'editor.agentRunning': '执行中…',
        'editor.agentHint': 'Agent 只会执行文档里已有片段上的操作；改动会即时反映在时间线上并可撤销。',
        'editor.agentApplied': '已执行：{ops}',
        'editor.agentNoOps': 'Agent 没有给出可执行的操作',
        'editor.editTextPrompt': '修改文字内容',
        'editor.menuSplit': '在播放头切割',
        'editor.menuDuplicate': '复制',
        'editor.menuCopy': '复制到剪贴板',
        'editor.menuPaste': '粘贴到播放头',
        'editor.menuRipple': '波纹删除',
        'editor.menuRemove': '删除',
        'editor.toolSnap': '吸附对齐（拖动时贴齐片段边缘与播放头）',
        'editor.snapShort': '吸附',
        'editor.zoomLevel': '缩放 {n}px/s',
        'editor.dragDuration': '时长',
        'editor.shortcutsText': '快捷键：空格 播放 · ←/→ 逐帧（Shift 逐秒，Alt 微移片段）· Home/End 首尾 · S / Ctrl+K 切割 · C 切刀工具 · L 循环播放 · D 复制 · [ ] 缩短/加长 · Delete 删除（Shift 波纹）· M 添加标记（Shift+M 静音轨道）· I / O 入出点 · Shift+X 清除入出点 · Ctrl+C/V 复制粘贴 · Ctrl+Z/Y 撤销重做 · Esc 取消拖动',
        'editor.removeTrack': '删除空轨道',
        'editor.renameTrackPrompt': '轨道名称',
        'editor.multiSelected': '已选中 {count} 个片段',
        'editor.inspectorMultiHint': '多选时只支持批量删除（Delete）或移动；单独点选片段可编辑属性。',
        'editor.shiftAll': '整体平移',
        // 剪映风格剪辑界面
        'editor.brand': '剪映',
        'editor.menuButton': '菜单',
        'editor.exportButton': '导出',
        'editor.tutorial': '教程',
        'editor.layout': '界面布局',
        'editor.winMin': '最小化',
        'editor.winMax': '最大化',
        'editor.winClose': '关闭',
        'editor.windowHint': '窗口最小化/最大化由桌面客户端窗口控制；点击 × 返回剪映首页。',
        'editor.backHome': '返回首页',
        'editor.backToCreationHome': '回到创作首页',
        'editor.openSettings': '创作设置',
        'editor.openAiAgent': 'AI Agent',
        'editor.aiAgentOpening': '正在打开右侧 AI Agent…',
        'editor.aiAgentUnavailable': '当前环境不支持打开 AI Agent，请从 AWBotDSH 桌面客户端打开。',
        'editor.topLeftPanel': '素材面板',
        'editor.playerTitle': '播放器',
        'editor.playerList': '播放列表',
        'editor.playlistEmpty': '时间线还没有片段',
        'editor.playerFit': '适应窗口',
        'editor.playerRatio': '比例',
        'editor.playerFullscreen': '全屏',
        'editor.playerExitFullscreen': '退出全屏',
        'editor.ratioCustom': '自定义比例',
        'editor.ratioCustomPrompt': '输入自定义比例，例如 21:9 或 4:3',
        'editor.ratioInvalid': '比例格式无效，请输入「宽:高」，例如 21:9',
        'editor.ratioOriginal': '原始比例',
        'editor.tabMedia': '媒体',
        'editor.tabAudio': '音频',
        'editor.tabText': '文本',
        'editor.tabSticker': '贴纸',
        'editor.tabEffect': '特效',
        'editor.tabTransition': '转场',
        'editor.tabSubtitle': '字幕',
        'editor.tabFilter': '滤镜',
        'editor.tabAdjust': '调节',
        'editor.tabTemplate': '模板',
        'editor.mediaSubnav': '素材来源',
        'editor.mediaLocal': '本地',
        'editor.mediaImport': '导入',
        'editor.mediaKindVideo': '视频',
        'editor.mediaKindAudio': '音频',
        'editor.mediaKindImage': '图片',
        'editor.mediaKindDraft': '草稿',
        'editor.draftOpenFailed': '打开草稿失败：草稿内容为空或无法解析',
        'editor.openDraftConfirm': '当前时间线已有片段，打开草稿「{name}」会替换当前内容，是否继续？',
        'editor.noImportedForTrack': '还没有可放到该轨道的导入素材，请先在「导入」里添加素材',
        'editor.mediaPresets': '我的预设',
        'editor.mediaCloud': '云素材',
        'editor.mediaStock': '素材库',
        'editor.mediaPresetsEmpty': '还没有我的预设；在预设库保存后可在这里快速使用。',
        'editor.mediaCloudEmpty': '云素材暂未接入，当前使用本地草稿与导入的素材。',
        'editor.mediaStockEmpty': '素材库暂未接入，当前使用本地草稿与导入的素材。',
        'editor.mediaAll': '全部',
        'editor.mediaAdded': '已添加',
        'editor.searchPlaceholder': '搜索文件名称、画面元素、台词',
        'editor.mediaView': '视图切换',
        'editor.mediaSort': '排序',
        'editor.mediaFilterAll': '全部',
        'editor.mediaFilter': '筛选',
        'editor.mediaFilterAdded': '已添加',
        'editor.mediaSortTime': '按时间',
        'editor.mediaSortName': '按名称',
        'editor.mediaSearchEmpty': '没有匹配的素材',
        'editor.mediaSortHint': '素材按草稿更新时间从新到旧排列。',
        'editor.mediaFilterHint': '当前显示全部本地草稿素材。',
        'editor.mediaTabEmpty': '该素材类型暂未接入，请先在「媒体」里选择素材。',
        'editor.importMediaPrompt': '选择本机素材文件，或在下方输入本机素材的绝对路径（每行一个，支持视频/图片/音频）',
        'editor.importMediaPathsPlaceholder': '例如：C:\\Users\\me\\Videos\\a.mp4',
        'editor.importFailed': '导入素材失败',
        'editor.noTrackForKind': '当前没有可放置该素材的轨道',
        'editor.leftPanel': '素材面板',
        // 属性面板
        'editor.inspTabVideo': '画面',
        'editor.inspTabAudio': '音频',
        'editor.inspTabBasic': '基础',
        'editor.inspTabSoundEffect': '声音效果',
        'editor.inspTabSpeed': '变速',
        'editor.inspTabAnimation': '动画',
        'editor.inspTabAdjust': '调节',
        'editor.inspTabAiEffect': 'AI效果',
        'editor.inspTabText': '文本',
        'editor.inspSubBasic': '基础',
        'editor.inspSubMatting': '抠像',
        'editor.inspSubMask': '蒙版',
        'editor.inspSubBeauty': '美颜美体',
        'editor.inspBasic': '基础',
        'editor.inspVolume': '音量',
        'editor.inspFadeIn': '淡入时长',
        'editor.inspFadeOut': '淡出时长',
        'editor.inspLoudness': '响度统一',
        'editor.inspLoudnessHint': '开启后可统一所单选或多选的原片段响度',
        'editor.inspVoiceBeautify': '人声美化',
        'editor.inspVoiceBeautifyHint': '美化人声的音色与清晰度',
        'editor.inspVoiceBeautifyLevel': '美化强度',
        'editor.inspAudioTranslate': '音频翻译',
        'editor.inspPositionSize': '位置大小',
        'editor.inspScale': '缩放',
        'editor.inspUniformScale': '等比缩放',
        'editor.inspPosition': '位置',
        'editor.inspRotation': '旋转',
        'editor.inspRotate90': '顺时针旋转 90°',
        'editor.inspMix': '混合',
        'editor.inspOpacity': '不透明度',
        'editor.inspStabilize': '视频防抖',
        'editor.inspSpeed': '变速',
        'editor.inspSpeedHint': '调整该片段播放速度（0.1x – 10x），时间线长度随速度变化。',
        'editor.inspAdjustHint': '「调节」用于画面调色与亮度等参数，当前可在导出后用剪映调节，或在 AI 图像创作里处理。',
        'editor.inspComingSoon': '该功能暂未接入，敬请期待。',
        'editor.inspTextContent': '文本内容',
        'editor.alignLeft': '左对齐',
        'editor.alignCenterX': '水平居中',
        'editor.alignRight': '右对齐',
        'editor.alignTop': '顶部对齐',
        'editor.alignCenterY': '垂直居中',
        'editor.alignBottom': '底部对齐',
        'editor.reset': '重置',
        'editor.trackVideo': '视频轨',
        'editor.trackAudio': '音频轨',
        'editor.trackText': '文字轨',
        'editor.toolLock': '锁定轨道',
        'editor.toolHide': '隐藏轨道',
        'editor.toolMute': '静音轨道',
        'editor.cover': '封面',
        'editor.toolFreeze': '定格',
        'editor.toolCut': '选择 / 切刀工具（C 切换）',
        'editor.toolAiCut': 'AI 粗剪',
        'editor.toolKeyframe': '添加关键帧',
        'editor.toolRecord': '录音',
        'editor.toolTrackMagnet': '轨道磁吸',
        'editor.toolLoop': '循环播放',
        'editor.toolLink': '联动',
        'editor.toolMainTrack': '主轨',
        'editor.tipText': '快让AI帮你识别口播素材中的停顿、重复、语气词，一键删除就可以快速完成粗剪啦！',
        'editor.tipOk': '知道了',
        'editor.freezeHint': '定格请在播放头处用「分割」后复制片段实现。',
        'editor.coverHint': '封面取自草稿导出的封面图；可在剪映里修改草稿封面。',
        'editor.inspFadeInCurve': '淡入曲线',
        'editor.inspFadeOutCurve': '淡出曲线',
        'editor.fadeCurveLinear': '线性',
        'editor.fadeCurveEaseIn': '渐入',
        'editor.fadeCurveEaseOut': '渐出',
        'editor.fadeCurveSmooth': '平滑',
        'editor.inspEq': '均衡器',
        'editor.eqPresetClearerVoice': '清晰人声',
        'editor.eqPresetBackgroundMusic': '背景音乐',
        'editor.eqPresetPhoneCall': '电话音',
        'editor.eqPresetFuller': '更饱满',
        'editor.eqPresetCrisper': '更清脆',
        'editor.inspEqBass': '低频',
        'editor.inspEqMid': '中频',
        'editor.inspEqTreble': '高频',
        'editor.inspEqCutRumble': '降低低频噪音(80Hz)',
        'editor.inspBlendMode': '混合模式',
        'editor.blendNormal': '正常',
        'editor.blendMultiply': '正片叠底',
        'editor.blendScreen': '滤色',
        'editor.blendOverlay': '叠加',
        'editor.blendDarken': '变暗',
        'editor.blendLighten': '变亮',
        'editor.blendColorDodge': '颜色减淡',
        'editor.blendColorBurn': '颜色加深',
        'editor.blendHardLight': '强光',
        'editor.blendSoftLight': '柔光',
        'editor.blendDifference': '差值',
        'editor.blendExclusion': '排除',
        'editor.blendHue': '色相',
        'editor.blendSaturation': '饱和度',
        'editor.blendColor': '颜色',
        'editor.blendLuminosity': '明度',
        'editor.blendPlusDarker': '加深',
        'editor.blendPlusLighter': '提亮',
        'editor.inspAdjust': '调节',
        'editor.inspExposure': '曝光',
        'editor.inspContrast': '对比度',
        'editor.inspSaturation': '饱和度',
        'editor.inspTemperature': '色温',
        'editor.inspTint': '色调',
        'editor.inspFontSize': '字号',
        'editor.inspBold': '加粗',
        'editor.inspTextColor': '颜色',
        'editor.inspOutlineColor': '描边颜色',
        'editor.inspOutlineWidth': '描边宽度',
        'editor.exportTitle': '导出',
        'editor.exportClose': '关闭',
        'editor.exportFilename': '文件名',
        'editor.exportFilenamePlaceholder': '项目名称',
        'editor.exportFormat': '格式',
        'editor.exportFormatMp4': '视频（MP4）',
        'editor.exportFormatWav': '音频（WAV）',
        'editor.exportFormatFcpxml': 'FCPXML 时间线',
        'editor.exportResolution': '分辨率',
        'editor.exportResolutionSource': '原始尺寸',
        'editor.exportResolution2160': '4K (2160)',
        'editor.exportResolution1440': '1440p',
        'editor.exportResolution1080': '1080p',
        'editor.exportResolution720': '720p',
        'editor.exportShape': '画幅',
        'editor.exportShapeOriginal': '原始比例',
        'editor.exportShape916': '9:16',
        'editor.exportShape11': '1:1',
        'editor.exportShape45': '4:5',
        'editor.exportCodec': '编码',
        'editor.exportCodecH264': 'H.264',
        'editor.exportCodecHevc': 'HEVC',
        'editor.exportQuality': '质量',
        'editor.exportQualityHigh': '高质量',
        'editor.exportQualityWeb': '网页（小体积）',
        'editor.exportAudio': '音频',
        'editor.exportIncludeAudio': '包含音频',
        'editor.exportLoudness': '音频响度',
        'editor.exportLoudnessNone': '保持混音',
        'editor.exportLoudness14': '-14 LUFS（网页、YouTube）',
        'editor.exportLoudness16': '-16 LUFS（播客）',
        'editor.exportLoudness23': '-23 LUFS（广播）',
        'editor.exportRange': '范围',
        'editor.exportRangeOnly': '只导出入出点范围',
        'editor.exportRangeUnavailable': '文档没有入出点，导出整条时间线',
        'editor.exportSummary': '导出概览',
        'editor.exportOutputSize': '输出尺寸',
        'editor.exportFps': '帧率',
        'editor.exportDuration': '时长',
        'editor.exportEstimatedSize': '估算大小',
        'editor.exportCancel': '取消',
        'editor.exportConfirm': '导出',
        'editor.exportEmptyTimeline': '时间线为空，先添加素材',
        'editor.exportNoAudio': '没有音频片段，无法导出 WAV',
        'editor.markerDefault': '标记',
        'editor.markerTitle': '标记',
        'editor.markerName': '标记名称',
        'editor.markerJump': '跳转到此标记',
        'editor.markerRemove': '删除标记',
        'editor.inPoint': '入点',
        'editor.outPoint': '出点',
        'editor.clearInOut': '清除入出点',
        'editor.menuReverse': '倒放',
        'editor.menuFreeze': '定格帧',
        'editor.menuSeparateAudio': '分离音频',
        'editor.menuVocalSeparate': '人声分离',
        'editor.menuCloseGap': '关闭此处空隙',
        'editor.menuCloseAllGaps': '关闭全部空隙',
        'editor.menuEvenLevels': '均衡音频电平',
        'editor.menuAddMarker': '在此处添加标记',
        'editor.freezeNeedClip': '请先把播放头放到视频片段上再定格',
        'editor.gapNone': '此处没有可关闭的空隙',
        'editor.levelsEven': '各片段音量已经一致',
        'editor.needSelectClip': '先在时间线上选中一个片段',
        'editor.separateNeedVideo': '请先在时间线上选中一个带素材路径的视频片段',
        'editor.separating': '正在分离音频，请稍候…',
        'editor.vocalSeparating': '正在进行人声分离，请稍候…',
        'editor.separateBusy': '正在处理，请等待当前分离完成',
        'editor.separateNeedProject': '当前工程尚未保存，无法分离音频',
        'editor.separateEmpty': '没有生成任何音频文件，请检查视频是否带声音',
        'editor.separateAudioDone': '已分离音频：{names}',
        'editor.vocalSeparateDone': '已完成人声分离：{names}',
        'editor.vocalApproxNote': '人声分离采用中置声道提取近似（人声居中、伴奏偏两侧的立体声素材效果更好）',
      },
      en: {
        'editor.menuTitle': 'Video editor',
        'editor.untitled': 'Untitled project',
        'editor.toolStart': 'Go to start',
        'editor.toolPlay': 'Play',
        'editor.toolPause': 'Pause',
        'editor.toolEnd': 'Go to end',
        'editor.toolSplit': 'Split at playhead',
        'editor.toolRemove': 'Delete selected clip',
        'editor.toolRipple': 'Ripple delete (shift later clips)',
        'editor.toolDuplicate': 'Duplicate clip',
        'editor.toolAddVideoTrack': 'Add video track',
        'editor.toolAddAudioTrack': 'Add audio track',
        'editor.toolUndo': 'Undo',
        'editor.toolRedo': 'Redo',
        'editor.toolZoomIn': 'Zoom in',
        'editor.toolZoomOut': 'Zoom out',
        'editor.toolZoomFit': 'Fit timeline',
        'editor.toolText': 'Add text',
        'editor.noTextTrack': 'This timeline has no text track yet; add one from the menu or start a new project.',
        'editor.toolPolish': 'AI polish copy',
        'editor.toolSave': 'Export Jianying draft',
        'editor.toolExportPremiere': 'Export Premiere XML project',
        'editor.toolExportFcp': 'Export FCPXML project',
        'editor.toolExportEdl': 'Export EDL cut list',
        'editor.previewEmpty': 'Move the playhead over a clip to preview it',
        'editor.inspectorEmpty': 'Select a clip on the timeline to edit its properties',
        'editor.fieldStart': 'Start',
        'editor.fieldDuration': 'Duration',
        'editor.fieldSpeed': 'Speed',
        'editor.fieldVolume': 'Volume',
        'editor.libraryTitle': 'Media (draft library)',
        'editor.libraryEmpty': 'No media imported yet. Click Import to add some.',
        'editor.laneAdd': 'Add media',
        'editor.textPrompt': 'Enter text',
        'editor.saveFirst': 'Make and save an edit before exporting a draft',
        'editor.exported': 'Draft exported: {dir}',
        'editor.exportNleDone': 'Exported {format} project file',
        'editor.exportNleFailed': 'Export failed: the project content is empty',
        'editor.exportedInstalled': 'Draft exported and installed into Jianying: {dir}',
        'editor.toolOpenJianying': 'Open Jianying',
        'editor.toolNewProject': 'New project',
        'editor.jianyingOpened': 'Requested to open Jianying/CapCut',
        'editor.newProjectConfirm': 'This project has unexported clips. Create a new one anyway?',
        'editor.newProjectDone': 'New empty project created',
        'editor.projectsTitle': 'Open project',
        'editor.projectsEmpty': 'No saved project yet',
        'editor.saving': 'Saving…',
        'editor.saved': 'Saved',
        'editor.saveFailed': 'Save failed',
        'editor.polished': 'Polished {count} caption(s)',
        'editor.agentButton': 'AI Agent',
        'editor.agentTitle': 'AI editing agent',
        'editor.agentPlaceholder': 'Direct the edit in one sentence, e.g. shorten shot 2 to 3s and slow the ending to 0.5x',
        'editor.agentContext': 'Include current project context',
        'editor.agentRun': 'Run',
        'editor.agentRunning': 'Running…',
        'editor.agentHint': 'The agent only acts on clips already in the document; changes apply to the timeline immediately and can be undone.',
        'editor.agentApplied': 'Applied: {ops}',
        'editor.agentNoOps': 'The agent returned no executable operations',
        'editor.editTextPrompt': 'Edit text',
        'editor.menuSplit': 'Split at playhead',
        'editor.menuDuplicate': 'Duplicate',
        'editor.menuCopy': 'Copy to clipboard',
        'editor.menuPaste': 'Paste at playhead',
        'editor.menuRipple': 'Ripple delete',
        'editor.menuRemove': 'Delete',
        'editor.toolSnap': 'Snap to clip edges and playhead while dragging',
        'editor.snapShort': 'Snap',
        'editor.zoomLevel': 'Zoom {n}px/s',
        'editor.dragDuration': 'Duration',
        'editor.shortcutsText': 'Shortcuts: Space play · ←/→ frame (Shift second, Alt nudge clip) · Home/End · S / Ctrl+K split · C cut tool · L loop · D duplicate · [ ] shorter/longer · Delete (Shift ripple) · M add marker (Shift+M mute track) · I / O in/out · Shift+X clear in/out · Ctrl+C/V copy paste · Ctrl+Z/Y undo redo · Esc cancel drag',
        'editor.removeTrack': 'Remove empty track',
        'editor.renameTrackPrompt': 'Track name',
        'editor.multiSelected': '{count} clips selected',
        'editor.inspectorMultiHint': 'With multiple clips selected you can delete (Delete) or move them; click one clip to edit its properties.',
        'editor.shiftAll': 'Shift all',
        'editor.brand': 'Jianying',
        'editor.menuButton': 'Menu',
        'editor.exportButton': 'Export',
        'editor.tutorial': 'Tutorials',
        'editor.layout': 'Layout',
        'editor.winMin': 'Minimize',
        'editor.winMax': 'Maximize',
        'editor.winClose': 'Close',
        'editor.windowHint': 'Minimize/maximize is handled by the desktop window; × returns to the Jianying home.',
        'editor.backHome': 'Back to home',
        'editor.backToCreationHome': 'Back to Create home',
        'editor.openSettings': 'Creation settings',
        'editor.openAiAgent': 'AI Agent',
        'editor.aiAgentOpening': 'Opening AI Agent on the right…',
        'editor.aiAgentUnavailable': 'AI Agent is unavailable here; open this from the AWBotDSH desktop client.',
        'editor.topLeftPanel': 'Media panel',
        'editor.playerTitle': 'Player',
        'editor.playerList': 'Playlist',
        'editor.playlistEmpty': 'The timeline has no clips yet',
        'editor.playerFit': 'Fit to window',
        'editor.playerRatio': 'Ratio',
        'editor.playerFullscreen': 'Fullscreen',
        'editor.playerExitFullscreen': 'Exit fullscreen',
        'editor.ratioCustom': 'Custom ratio',
        'editor.ratioCustomPrompt': 'Enter a custom ratio, e.g. 21:9 or 4:3',
        'editor.ratioInvalid': 'Invalid ratio. Use "width:height", e.g. 21:9',
        'editor.ratioOriginal': 'Original',
        'editor.tabMedia': 'Media',
        'editor.tabAudio': 'Audio',
        'editor.tabText': 'Text',
        'editor.tabSticker': 'Stickers',
        'editor.tabEffect': 'Effects',
        'editor.tabTransition': 'Transitions',
        'editor.tabSubtitle': 'Captions',
        'editor.tabFilter': 'Filters',
        'editor.tabAdjust': 'Adjust',
        'editor.tabTemplate': 'Templates',
        'editor.mediaSubnav': 'Media sources',
        'editor.mediaLocal': 'Local',
        'editor.mediaImport': 'Import',
        'editor.mediaKindVideo': 'Video',
        'editor.mediaKindAudio': 'Audio',
        'editor.mediaKindImage': 'Image',
        'editor.mediaKindDraft': 'Draft',
        'editor.draftOpenFailed': 'Could not open the draft: its content is empty or unreadable',
        'editor.openDraftConfirm': 'The timeline already has clips. Opening draft "{name}" replaces the current content. Continue?',
        'editor.noImportedForTrack': 'No imported media fits this track yet. Add some in Import first.',
        'editor.mediaPresets': 'My presets',
        'editor.mediaCloud': 'Cloud media',
        'editor.mediaStock': 'Stock library',
        'editor.mediaPresetsEmpty': 'No presets yet; save one in the preset library to reuse it here.',
        'editor.mediaCloudEmpty': 'Cloud media is not connected; local drafts and imported media are used.',
        'editor.mediaStockEmpty': 'Stock library is not connected; local drafts and imported media are used.',
        'editor.mediaAll': 'All',
        'editor.mediaAdded': 'Added',
        'editor.searchPlaceholder': 'Search file name, visual elements, lines',
        'editor.mediaView': 'View',
        'editor.mediaSort': 'Sort',
        'editor.mediaFilterAll': 'All',
        'editor.mediaFilter': 'Filter',
        'editor.mediaFilterAdded': 'Added',
        'editor.mediaSortTime': 'By time',
        'editor.mediaSortName': 'By name',
        'editor.mediaSearchEmpty': 'No matching media',
        'editor.mediaSortHint': 'Media is sorted by draft update time, newest first.',
        'editor.mediaFilterHint': 'Showing all local draft media.',
        'editor.mediaTabEmpty': 'This media type is not connected yet; pick from Media first.',
        'editor.importMediaPrompt': 'Pick a local media file, or enter absolute local paths below (one per line; video / image / audio)',
        'editor.importMediaPathsPlaceholder': 'e.g. C:\\Users\\me\\Videos\\a.mp4',
        'editor.importFailed': 'Failed to import media',
        'editor.noTrackForKind': 'No track can take this media type',
        'editor.leftPanel': 'Media panel',
        'editor.inspTabVideo': 'Video',
        'editor.inspTabAudio': 'Audio',
        'editor.inspTabBasic': 'Basic',
        'editor.inspTabSoundEffect': 'Sound effects',
        'editor.inspTabSpeed': 'Speed',
        'editor.inspTabAnimation': 'Animation',
        'editor.inspTabAdjust': 'Adjust',
        'editor.inspTabAiEffect': 'AI effects',
        'editor.inspTabText': 'Text',
        'editor.inspSubBasic': 'Basic',
        'editor.inspSubMatting': 'Cutout',
        'editor.inspSubMask': 'Mask',
        'editor.inspSubBeauty': 'Beauty',
        'editor.inspBasic': 'Basic',
        'editor.inspVolume': 'Volume',
        'editor.inspFadeIn': 'Fade in',
        'editor.inspFadeOut': 'Fade out',
        'editor.inspLoudness': 'Loudness leveling',
        'editor.inspLoudnessHint': 'Levels the loudness of the selected clips',
        'editor.inspVoiceBeautify': 'Voice enhance',
        'editor.inspVoiceBeautifyHint': 'Improves voice tone and clarity',
        'editor.inspVoiceBeautifyLevel': 'Strength',
        'editor.inspAudioTranslate': 'Audio translation',
        'editor.inspPositionSize': 'Position & size',
        'editor.inspScale': 'Scale',
        'editor.inspUniformScale': 'Uniform scale',
        'editor.inspPosition': 'Position',
        'editor.inspRotation': 'Rotation',
        'editor.inspRotate90': 'Rotate 90° clockwise',
        'editor.inspMix': 'Blend',
        'editor.inspOpacity': 'Opacity',
        'editor.inspStabilize': 'Video stabilization',
        'editor.inspSpeed': 'Speed',
        'editor.inspSpeedHint': 'Change clip speed (0.1x – 10x); timeline length follows the speed.',
        'editor.inspAdjustHint': 'Adjustment covers color and brightness; use the Adjust tab in Jianying after export, or AI image creation.',
        'editor.inspComingSoon': 'Not connected yet.',
        'editor.inspTextContent': 'Text content',
        'editor.alignLeft': 'Align left',
        'editor.alignCenterX': 'Center horizontally',
        'editor.alignRight': 'Align right',
        'editor.alignTop': 'Align top',
        'editor.alignCenterY': 'Center vertically',
        'editor.alignBottom': 'Align bottom',
        'editor.reset': 'Reset',
        'editor.trackVideo': 'Video track',
        'editor.trackAudio': 'Audio track',
        'editor.trackText': 'Text track',
        'editor.toolLock': 'Lock track',
        'editor.toolHide': 'Hide track',
        'editor.toolMute': 'Mute track',
        'editor.cover': 'Cover',
        'editor.toolFreeze': 'Freeze',
        'editor.toolCut': 'Select / cut tool (C toggles)',
        'editor.toolAiCut': 'AI rough cut',
        'editor.toolKeyframe': 'Add keyframe',
        'editor.toolRecord': 'Record',
        'editor.toolTrackMagnet': 'Track magnet',
        'editor.toolLoop': 'Loop playback',
        'editor.toolLink': 'Link',
        'editor.toolMainTrack': 'Main track',
        'editor.tipText': 'Let AI find pauses, repeats and filler words in your voiceover and remove them in one click!',
        'editor.tipOk': 'Got it',
        'editor.freezeHint': 'For a freeze frame, split at the playhead and duplicate the clip.',
        'editor.coverHint': 'The cover comes from the exported draft cover; edit it in Jianying.',
        'editor.inspFadeInCurve': 'Fade in curve',
        'editor.inspFadeOutCurve': 'Fade out curve',
        'editor.fadeCurveLinear': 'Linear',
        'editor.fadeCurveEaseIn': 'Ease in',
        'editor.fadeCurveEaseOut': 'Ease out',
        'editor.fadeCurveSmooth': 'Smooth',
        'editor.inspEq': 'Equalizer',
        'editor.eqPresetClearerVoice': 'Clearer voice',
        'editor.eqPresetBackgroundMusic': 'Background music',
        'editor.eqPresetPhoneCall': 'Phone call',
        'editor.eqPresetFuller': 'Fuller',
        'editor.eqPresetCrisper': 'Crisper',
        'editor.inspEqBass': 'Bass',
        'editor.inspEqMid': 'Mid',
        'editor.inspEqTreble': 'Treble',
        'editor.inspEqCutRumble': 'Reduce low-frequency noise (80Hz)',
        'editor.inspBlendMode': 'Blend mode',
        'editor.blendNormal': 'Normal',
        'editor.blendMultiply': 'Multiply',
        'editor.blendScreen': 'Screen',
        'editor.blendOverlay': 'Overlay',
        'editor.blendDarken': 'Darken',
        'editor.blendLighten': 'Lighten',
        'editor.blendColorDodge': 'Color dodge',
        'editor.blendColorBurn': 'Color burn',
        'editor.blendHardLight': 'Hard light',
        'editor.blendSoftLight': 'Soft light',
        'editor.blendDifference': 'Difference',
        'editor.blendExclusion': 'Exclusion',
        'editor.blendHue': 'Hue',
        'editor.blendSaturation': 'Saturation',
        'editor.blendColor': 'Color',
        'editor.blendLuminosity': 'Luminosity',
        'editor.blendPlusDarker': 'Plus darker',
        'editor.blendPlusLighter': 'Plus lighter',
        'editor.inspAdjust': 'Adjust',
        'editor.inspExposure': 'Exposure',
        'editor.inspContrast': 'Contrast',
        'editor.inspSaturation': 'Saturation',
        'editor.inspTemperature': 'Temperature',
        'editor.inspTint': 'Tint',
        'editor.inspFontSize': 'Font size',
        'editor.inspBold': 'Bold',
        'editor.inspTextColor': 'Color',
        'editor.inspOutlineColor': 'Outline color',
        'editor.inspOutlineWidth': 'Outline width',
        'editor.exportTitle': 'Export',
        'editor.exportClose': 'Close',
        'editor.exportFilename': 'File name',
        'editor.exportFilenamePlaceholder': 'Project name',
        'editor.exportFormat': 'Format',
        'editor.exportFormatMp4': 'Video (MP4)',
        'editor.exportFormatWav': 'Audio (WAV)',
        'editor.exportFormatFcpxml': 'FCPXML timeline',
        'editor.exportResolution': 'Resolution',
        'editor.exportResolutionSource': 'Source size',
        'editor.exportResolution2160': '4K (2160)',
        'editor.exportResolution1440': '1440p',
        'editor.exportResolution1080': '1080p',
        'editor.exportResolution720': '720p',
        'editor.exportShape': 'Aspect ratio',
        'editor.exportShapeOriginal': 'Original',
        'editor.exportShape916': '9:16',
        'editor.exportShape11': '1:1',
        'editor.exportShape45': '4:5',
        'editor.exportCodec': 'Codec',
        'editor.exportCodecH264': 'H.264',
        'editor.exportCodecHevc': 'HEVC',
        'editor.exportQuality': 'Quality',
        'editor.exportQualityHigh': 'High quality',
        'editor.exportQualityWeb': 'Web (smaller file)',
        'editor.exportAudio': 'Audio',
        'editor.exportIncludeAudio': 'Include audio',
        'editor.exportLoudness': 'Audio loudness',
        'editor.exportLoudnessNone': 'Keep mix',
        'editor.exportLoudness14': '-14 LUFS (web, YouTube)',
        'editor.exportLoudness16': '-16 LUFS (podcast)',
        'editor.exportLoudness23': '-23 LUFS (broadcast)',
        'editor.exportRange': 'Range',
        'editor.exportRangeOnly': 'Export in/out range only',
        'editor.exportRangeUnavailable': 'No in/out points in this document; the whole timeline is exported',
        'editor.exportSummary': 'Export summary',
        'editor.exportOutputSize': 'Output size',
        'editor.exportFps': 'Frame rate',
        'editor.exportDuration': 'Duration',
        'editor.exportEstimatedSize': 'Estimated size',
        'editor.exportCancel': 'Cancel',
        'editor.exportConfirm': 'Export',
        'editor.exportEmptyTimeline': 'Timeline is empty; add clips first',
        'editor.exportNoAudio': 'No audio clips; cannot export WAV',
        'editor.markerDefault': 'Marker',
        'editor.markerTitle': 'Marker',
        'editor.markerName': 'Marker name',
        'editor.markerJump': 'Jump to marker',
        'editor.markerRemove': 'Delete marker',
        'editor.inPoint': 'In point',
        'editor.outPoint': 'Out point',
        'editor.clearInOut': 'Clear in/out',
        'editor.menuReverse': 'Reverse',
        'editor.menuFreeze': 'Freeze frame',
        'editor.menuSeparateAudio': 'Detach audio',
        'editor.menuVocalSeparate': 'Separate vocals',
        'editor.menuCloseGap': 'Close gap here',
        'editor.menuCloseAllGaps': 'Close all gaps',
        'editor.menuEvenLevels': 'Even out audio levels',
        'editor.menuAddMarker': 'Add marker here',
        'editor.freezeNeedClip': 'Move the playhead onto a video clip before freezing',
        'editor.gapNone': 'No gap to close here',
        'editor.levelsEven': 'All clip volumes are already equal',
        'editor.needSelectClip': 'Select a clip on the timeline first',
        'editor.separateNeedVideo': 'Select a video clip with a media path on the timeline first',
        'editor.separating': 'Separating audio, please wait…',
        'editor.vocalSeparating': 'Separating vocals, please wait…',
        'editor.separateBusy': 'Please wait for the current separation to finish',
        'editor.separateNeedProject': 'The project is not saved yet; cannot separate audio',
        'editor.separateEmpty': 'No audio file was generated; check that the video has sound',
        'editor.separateAudioDone': 'Audio separated: {names}',
        'editor.vocalSeparateDone': 'Vocals separated: {names}',
        'editor.vocalApproxNote': 'Vocal separation uses a center-channel extraction approximation (best on stereo audio with centered vocals)',
      },
    },
  })
})()
