(function () {
  'use strict'

  var DP = window.DramaPanel
  var state = DP.state
  // Keep generated dialogue punctuation unchanged across UI locales.
  var SPEAKER_SEPARATOR = String.fromCharCode(0xFF1A)

  /**
   * 当前视图是否在 AI Agent 右栏里。
   * 右栏是 Agent 观察和操作页面的地方，按钮在那里仍然要有（它负责关闭/切换），
   * 只是不再重复打开。
   */
  function aiSurfaceSide() {
    try { return new URLSearchParams(location.search).get('aiSurface') === 'side' } catch (error) { return false }
  }

  /** 当前视图对应的 AI Agent 页面：只有功能页有，首页/设置没有。 */
  function aiSurfaceTarget() {
    if (state.view === 'projects' || (state.currentId && state.view !== 'settings')) return { kind: 'media-canvas', titleKey: 'home.canvasTitle' }
    if (state.view === 'aipddcut-ai') return { kind: 'media-aipddcut', titleKey: 'home.autoTitle' }
    if (state.view === 'pro3d') return { kind: 'media-pro3d', titleKey: 'home.pro3dTitle' }
    if (state.view === 'garment') return { kind: 'media-garment', titleKey: 'home.garmentTitle' }
    if (state.view === 'settings') return { kind: 'media-settings', titleKey: 'settings.title' }
    return null
  }

  function pageTop() {
    var inSettings = state.view === 'settings'
    var ai = aiSurfaceTarget()
    return '<div class="topbar"><div class="brand"><div class="logo">✦</div><div class="title"><h1>' + DP.t('app.name') + '</h1>' +
      '<p>' + DP.t(inSettings ? 'settings.title' : 'app.subtitle') + '</p></div></div>' +
      '<div class="nav">' +
      // 右上角按钮统一顺序：AI Agent、返回工具、设置。
      (ai ? '<button class="btn small' + (aiSurfaceSide() ? ' primary' : '') + '" data-act="ai-agent" data-kind="' + ai.kind + '" data-title="' + DP.esc(DP.t(ai.titleKey)) + '"' + (aiSurfaceSide() ? ' aria-pressed="true" title="' + DP.esc(DP.t('nav.aiAgentOpened')) + '"' : '') + '>✦ AI Agent</button>' : '') +
      (state.view !== 'home' ? '<button class="btn small" data-act="nav" data-view="home">← ' + DP.t('nav.backHome') + '</button>' : '') +
      '<button class="btn small ' + (inSettings ? 'primary' : '') + '"' + (inSettings ? ' aria-current="page"' : '') + ' data-act="nav" data-view="settings">' + DP.t('nav.settings') + '</button></div></div>'
  }

  function messageHtml() {
    if (!state.message) return ''
    return '<div class="message ' + DP.esc(state.message.kind) + '">' + DP.esc(DP.messageText(state.message)) + '</div>'
  }

  function page(body) {
    return '<div class="page-shell">' + pageTop() + '<div class="page">' + messageHtml() + body + '</div></div>'
  }

  function createForm() {
    var settings = (state.data && state.data.settings) || {}
    var simple = state.createMode !== 'novel'
    return '<div class="panel" style="margin-bottom:14px;background:var(--drama-surface)"><h3>' + DP.t('create.heading') + '</h3>' +
      '<div class="view-toggle" style="margin-bottom:14px"><button class="' + (simple ? 'active' : '') + '" data-act="create-mode" data-mode="simple">' + DP.t('create.simple') + '</button>' +
      '<button class="' + (!simple ? 'active' : '') + '" data-act="create-mode" data-mode="novel">' + DP.t('create.novel') + '</button></div>' +
      '<div class="form"><div class="row2"><div class="field"><label>' + DP.t('create.title') + '</label><input id="new-title" placeholder="' + DP.esc(DP.t('create.titlePlaceholder')) + '" /></div>' +
      '<div class="field"><label>' + DP.t('create.id') + '</label><input id="new-id" placeholder="' + DP.esc(DP.t('create.idPlaceholder')) + '" /></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('create.episodes') + '</label><input id="new-episodes" type="number" min="1" max="200" value="' + DP.esc(settings.targetEpisodes || 12) + '" /></div>' +
      (simple ? '<div class="field"><label>' + DP.t('create.aspect') + '</label><select id="new-aspect">' + ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].map(function (value) {
        return '<option value="' + value + '"' + ((settings.aspectRatio || '9:16') === value ? ' selected' : '') + '>' + value + '</option>'
      }).join('') + '</select></div>'
        : '<div class="field"><label>' + DP.t('create.file') + '</label><input id="new-file" type="file" accept=".txt,.md,text/plain,text/markdown" /></div>') + '</div>' +
      (simple ? '' : '<div class="field"><label>' + DP.t('create.source') + '</label><textarea id="new-source" class="tall" placeholder="' + DP.esc(DP.t('create.sourcePlaceholder')) + '"></textarea></div>') +
      '<div class="actions"><button class="btn primary" data-act="create">' + DP.t(simple ? 'create.submitEmpty' : 'create.submitNovel') + '</button>' +
      '<button class="btn" data-act="cancel-new">' + DP.t('action.cancel') + '</button><span class="muted">' +
      DP.t(simple ? 'create.simpleHint' : 'create.novelHint') + '</span></div></div></div>'
  }

  /** 首页卡片：动作仍在 events.js 分派，营销类卡片额外带 data-view。 */
  function featureCard(card) {
    var comfy = card.action === 'open-comfyui'
    var opening = comfy && state.comfyOpening
    var disabled = opening || (comfy && !state.comfyReady)
    var openLabel = opening
      ? DP.t(state.comfyOpeningPhase === 'starting' ? 'home.comfyStarting' : 'home.comfyOpening')
      : DP.t(comfy ? 'home.comfyStart' : 'home.open')
    var titleAttr = comfy && !opening && !state.comfyReady
      ? ' title="' + DP.esc(DP.t('home.comfyNotReady')) + '"'
      : ''
    return '<article class="feature-card">' +
      '<div class="tagline">' + DP.t(card.tag) + '</div>' +
      '<h3>' + DP.t(card.title) + '</h3>' +
      '<p>' + DP.t(card.desc) + '</p>' +
      '<div class="actions"><button class="btn primary" data-act="' + card.action + '"' +
      (card.view ? ' data-tab="' + DP.esc(card.view) + '"' : '') +
      (disabled ? ' disabled' : '') + (opening ? ' aria-busy="true"' : '') + titleAttr + '>' + DP.esc(openLabel) + '</button>' +
      (card.marketAction ? '<button class="btn" data-act="' + card.marketAction + '">' + DP.t('home.comfyMarket') + '</button>' : '') +
      (card.settingsAction ? '<button class="btn" data-act="' + card.settingsAction + '">' + DP.t('nav.settings') + '</button>' : '') +
      '</div>' +
      '</article>'
  }

  /**
   * 首页板块：与营销工具同一套分组卡片结构（可折叠）。
   * 标题带 id，供 section 的 aria-labelledby 引用；空板块给出空态而不是空白。
   */
  function homeSection(id, titleKey, descKey, cards) {
    var collapsed = Boolean(DP.state.homeCollapsed && DP.state.homeCollapsed[id])
    return '<section class="card-group" data-group="' + id + '" aria-labelledby="home-section-' + id + '">' +
      '<button type="button" class="group-head" data-act="home-section-toggle" data-group="' + id + '" aria-expanded="' + (!collapsed) + '">' +
      '<span class="group-caret">' + (collapsed ? '▸' : '▾') + '</span>' +
      '<span class="group-title" id="home-section-' + id + '">' + DP.t(titleKey) + '</span>' +
      '<span class="group-count">' + cards.length + '</span>' +
      '<span class="muted" style="margin-left:2px">' + DP.t(descKey) + '</span></button>' +
      (collapsed ? '' : cards.length === 0
        ? '<div class="empty">' + DP.t('home.sectionEmpty') + '</div>'
        : '<div class="feature-grid">' + cards.map(featureCard).join('') + '</div>') +
      '</section>'
  }

  function renderHome() {
    var mediaCards = [
      { tag: 'home.imageEditorTag', title: 'home.imageEditorTitle', desc: 'home.imageEditorDesc', action: 'open-image-editor' },
      { tag: 'home.toolsTag', title: 'home.toolsTitle', desc: 'home.toolsDesc', action: 'open-tools' },
      { tag: 'home.canvasTag', title: 'home.canvasTitle', desc: 'home.canvasDesc', action: 'open-canvas' },
      { tag: 'home.autoTag', title: 'home.autoTitle', desc: 'home.autoDesc', action: 'open-aipddcut-ai' },
      // 3D 导演台与 3D / 白模合并为一张卡片：进入后在同一页用页签切换。
      { tag: 'home.pro3dTag', title: 'home.pro3dTitle', desc: 'home.pro3dDesc', action: 'open-pro3d' },
      // ComfyUI 依赖本机服务与可选安装，放在最后一张卡，避免挡住开箱即用的入口。
      // ComfyUI 依赖本机服务：直接打开页面并在未运行时先启动；安装与运行设置放在右侧「设置」。
      { tag: 'home.comfyuiTag', title: 'home.comfyuiTitle', desc: 'home.comfyuiDesc', action: 'open-comfyui', marketAction: 'open-comfy-market', settingsAction: 'open-compute-settings' }
    ]
    var professionalCards = [
      { tag: 'home.garmentTag', title: 'home.garmentTitle', desc: 'home.garmentDesc', action: 'open-garment' }
    ]
    return '<section class="hero"><h2>' + DP.t('home.title') + '</h2><p>' + DP.t('app.intro') + '</p></section>' +
      '<div class="card-groups">' +
      homeSection('media', 'home.sectionMediaTitle', 'home.sectionMediaDesc', mediaCards) +
      homeSection('professional', 'home.sectionProfessionalTitle', 'home.sectionProfessionalDesc', professionalCards) +
      '</div>'
  }

  function renderProjects() {
    var projects = (state.data && state.data.projects) || []
    var cards = projects.length === 0
      ? '<div class="empty">' + DP.t('projects.empty') + '</div>'
      : '<div class="grid">' + projects.map(function (project) {
        return '<div class="card"><div class="card-title">' + DP.esc(project.title) + '</div>' +
          '<div class="card-meta">' + DP.esc(project.id) + ' · ' + (project.hasSource ? DP.t('projects.sourceCharsUnit', { count: DP.esc(project.sourceChars) }) : DP.t('projects.noSource')) + ' · ' + DP.t('projects.updated', { date: DP.esc(DP.fmtDate(project.updatedAt)) }) + '</div>' +
          '<div class="chips">' + DP.stageChips(project.stages) + '</div>' +
          '<div class="card-meta">' + DP.t('projects.counts', { characters: DP.esc(project.characters), scenes: DP.esc(project.scenes), episodes: DP.esc((project.episodes || []).length), beats: DP.esc(project.beats || 0) }) + '</div>' +
          '<div class="card-actions"><button class="btn primary small" data-act="open" data-id="' + DP.esc(project.id) + '">' + DP.t('projects.open') + '</button>' +
          '<button class="btn small" data-act="export" data-id="' + DP.esc(project.id) + '">' + DP.t('action.export') + '</button>' +
          '<button class="btn small danger" data-act="delete" data-id="' + DP.esc(project.id) + '">' + DP.t('action.delete') + '</button></div></div>'
      }).join('') + '</div>'
    return '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('projects.heading') + '</h2><div class="hint">' + DP.t('projects.hint') + '</div></div>' +
      '<div class="actions"><button class="btn" data-act="nav" data-view="home">' + DP.t('action.backHome') + '</button>' +
      '<button class="btn primary" data-act="new">' + DP.t('projects.new') + '</button></div></div>' + (state.showCreate ? createForm() : '') + cards + '</div>'
  }

  function projectTop(project) {
    var embed = (state.data && state.data.settings && state.data.settings.embedUrl) || ''
    return '<div class="project-top"><button class="back" data-act="back" title="' + DP.esc(DP.t('project.back')) + '">←</button>' +
      '<div class="p-title"><strong>' + DP.esc(project.title) + '</strong><span>' + DP.esc(project.id) + ' · ' +
      (project.sourceChars > 0 ? DP.t('projects.sourceCharsUnit', { count: DP.esc(project.sourceChars) }) : DP.t('projects.emptyProject')) + ' · ' + DP.esc(project.style.aspectRatio) + '</span></div>' +
      '<div class="project-tabs"><button class="' + (state.projectTab === 'canvas' ? 'active' : '') + '" data-act="tab" data-tab="canvas">' + DP.t('project.canvas') + '</button>' +
      '<button class="' + (state.projectTab === 'episodes' ? 'active' : '') + '" data-act="tab" data-tab="episodes">' + DP.t('project.episodes') + '</button>' +
      '<button class="' + (state.projectTab === 'prompts' ? 'active' : '') + '" data-act="tab" data-tab="prompts">' + DP.t('project.prompts') + '</button>' +
      '<button class="' + (state.projectTab === 'tasks' ? 'active' : '') + '" data-act="tab" data-tab="tasks">' + DP.t('project.tasks') + '</button>' +
      (embed ? '<button class="' + (state.projectTab === 'embed' ? 'active' : '') + '" data-act="tab" data-tab="embed">' + DP.t('project.embed') + '</button>' : '') + '</div>' +
      '<div class="spacer"></div>' +
      (function () {
        var ai = aiSurfaceTarget()
        return ai ? '<button class="btn small" data-act="ai-agent" data-kind="' + ai.kind + '" data-title="' + DP.esc(DP.t(ai.titleKey)) + '">✦ AI Agent</button>' : ''
      })() +
      '<button class="btn small" data-act="open-import">' + DP.t('project.import') + '</button>' +
      '<button class="btn small" data-act="export" data-id="' + DP.esc(project.id) + '">' + DP.t('action.export') + '</button>' +
      '<button class="btn small danger" data-act="delete" data-id="' + DP.esc(project.id) + '">' + DP.t('action.delete') + '</button></div>'
  }

  function jobHtml(job) {
    var total = Math.max(1, Number(job.progress && job.progress.total) || 1)
    var done = Math.max(0, Number(job.progress && job.progress.done) || 0)
    var percent = Math.min(100, Math.round(done * 100 / total))
    return '<div class="job"><div class="job-top"><strong>' + DP.esc(DP.runtimeText(job.type)) + ' · ' + DP.esc(DP.runtimeText((job.progress && job.progress.label) || DP.t('job.running'))) + '</strong><span>' + DP.t('job.count', { done: done, total: total, id: DP.esc(job.id) }) + '</span></div>' +
      '<div class="progress"><span style="width:' + percent + '%"></span></div>' +
      '<div class="actions" style="margin-top:8px"><button class="btn small" data-act="cancel-job" data-job="' + DP.esc(job.id) + '">' + DP.t('job.cancel') + '</button></div></div>'
  }

  function beatHtml(beat) {
    var dialogue = (beat.dialogue || []).map(function (line) {
      return DP.esc(line.speaker ? line.speaker + SPEAKER_SEPARATOR + line.text : line.text)
    }).join('<br/>')
    return '<div class="beat"><div class="beat-head"><span class="beat-title">' + DP.t('beat.label', { index: DP.esc(beat.index), title: DP.esc(beat.title) }) + '</span><span>' + DP.t('beat.duration', { scene: DP.esc(beat.scene), seconds: DP.esc(beat.durationSec) }) + '</span></div>' +
      '<div class="beat-action">' + DP.esc(beat.action) + '</div>' +
      (dialogue ? '<div class="beat-dialogue">' + dialogue + '</div>' : '') +
      (beat.narration ? '<div class="beat-dialogue">' + DP.t('beat.narration', { text: DP.esc(beat.narration) }) + '</div>' : '') +
      (beat.imagePrompt ? '<div class="beat-dialogue"><code>' + DP.t('beat.firstFrame', { text: DP.esc(beat.imagePrompt) }) + '</code></div>' : '') +
      (beat.videoPrompt ? '<div class="beat-dialogue"><code>' + DP.t('beat.video', { text: DP.esc(beat.videoPrompt) }) + '</code></div>' : '') + '</div>'
  }

  function episodeHtml(project, episode) {
    var open = state.openEpisode === episode.index
    var body = ''
    if (open) {
      body = '<div class="episode-body">' +
        '<div class="field"><label>' + DP.t('episode.storyLabel') + '</label><textarea id="story-' + DP.esc(episode.index) + '" class="tall" placeholder="' + DP.esc(DP.t('episode.storyPlaceholder')) + '">' + DP.esc(episode.story || '') + '</textarea></div>' +
        '<div class="row2"><div class="field"><label>' + DP.t('episode.notes') + '</label><input id="opt-notes-' + DP.esc(episode.index) + '" placeholder="' + DP.esc(DP.t('episode.notesPlaceholder')) + '" /></div>' +
        '<div class="actions" style="align-self:end">' +
        '<button class="btn small" data-act="save-story" data-id="' + DP.esc(project.id) + '" data-episode="' + DP.esc(episode.index) + '">' + DP.t('episode.saveStory') + '</button>' +
        '<button class="btn small" data-act="story-opt" data-id="' + DP.esc(project.id) + '" data-episode="' + DP.esc(episode.index) + '">' + DP.t('episode.optimize') + '</button>' +
        '<button class="btn small" data-act="script-gen" data-id="' + DP.esc(project.id) + '" data-episode="' + DP.esc(episode.index) + '">' + DP.t('episode.generateScript') + '</button></div></div>' +
        ((episode.beats || []).length === 0 ? '<div class="empty">' + DP.t('episode.noScript') + '</div>' : '<div class="beats">' + episode.beats.map(beatHtml).join('') + '</div>') + '</div>'
    }
    return '<div class="episode"><div class="episode-head"><div><div class="name">' + DP.t('episode.name', { index: DP.esc(episode.index), title: DP.esc(episode.title) }) + '</div>' +
      '<div class="summary">' + DP.esc(episode.summary || '') + '</div></div><div class="actions">' +
      '<button class="btn small" data-act="toggle-ep" data-episode="' + DP.esc(episode.index) + '">' + DP.t(open ? 'episode.collapse' : 'episode.edit') + '</button>' +
      '<button class="btn small" data-act="story-gen" data-id="' + DP.esc(project.id) + '" data-episode="' + DP.esc(episode.index) + '">' + DP.t('episode.generateStory') + '</button>' +
      '<button class="btn small" data-act="script-gen" data-id="' + DP.esc(project.id) + '" data-episode="' + DP.esc(episode.index) + '">' + DP.t('episode.generateScript') + '</button></div></div>' +
      '<div class="chips" style="margin-top:8px">' + Object.keys(DP.EPISODE_LABELS).map(function (key) {
        return DP.chip(DP.t('episodeStage.' + key), (episode.stages || {})[key] || 'pending')
      }).join('') + '</div>' + body + '</div>'
  }

  function renderEpisodes(project) {
    var hasSource = project.sourceChars > 0
    var episodes = project.episodes || []
    var bible = project.bible
      ? '<div class="kv" style="margin-top:12px"><div class="k">' + DP.t('episodes.bible') + '</div><div>' + DP.esc(project.bible.title) + ' · ' + DP.esc(project.bible.genre || DP.t('episodes.unknownGenre')) + '</div>' +
        '<div class="k">' + DP.t('episodes.logline') + '</div><div>' + DP.esc(project.bible.logline || DP.t('episodes.empty')) + '</div>' +
        '<div class="k">' + DP.t('episodes.setting') + '</div><div>' + DP.esc(project.bible.setting || DP.t('episodes.empty')) + '</div>' +
        '<div class="k">' + DP.t('episodes.chapters') + '</div><div>' + DP.t('episodes.chapterCount', { count: DP.esc((project.chapters || []).length) }) + '</div></div>' : ''
    var cast = project.characters.length > 0
      ? '<div class="chips" style="margin-top:10px">' + project.characters.map(function (item) {
        return '<span class="chip">' + DP.esc(item.name) + (item.role ? ' · ' + DP.esc(item.role) : '') + '</span>'
      }).join('') + '</div>' : ''
    var scenes = project.scenes.length > 0
      ? '<div class="chips" style="margin-top:8px">' + project.scenes.map(function (item) {
        return '<span class="chip">' + DP.esc(item.name) + '</span>'
      }).join('') + '</div>' : ''
    var jobs = (state.detail && state.detail.jobs) || []
    var running = jobs.find(function (job) { return job.status === 'running' })
    var failed = jobs.find(function (job) { return job.status === 'failed' })
    return '<div class="episode-wrap">' +
      (running ? jobHtml(running) : '') +
      (failed && !running ? '<div class="message error" style="margin-bottom:12px">' + DP.t('episodes.lastFailure', { error: DP.esc(DP.runtimeText(failed.error || failed.type)) }) + '</div>' : '') +
      (!hasSource ? '<div class="media-note" style="margin-bottom:14px">' + DP.t('episodes.noSource') + '</div>' : '') +
      '<div class="panel"><div class="section-title"><strong>' + DP.t('episodes.mainPipeline') + '</strong><span class="muted">' + DP.t('episodes.mainPipelineHint') + '</span></div>' +
      '<div class="actions"><button class="btn" data-act="open-import">' + DP.t('project.import') + '</button>' +
      (hasSource ? '<button class="btn" data-act="ingest">' + DP.t('episodes.ingest') + '</button>' : '') +
      '<button class="btn" data-act="episodes">' + DP.t('episodes.planEpisodes') + '</button>' +
      '<button class="btn" data-act="story-all">' + DP.t('episodes.allStories') + '</button>' +
      '<button class="btn" data-act="script-all">' + DP.t('episodes.allScripts') + '</button>' +
      '<button class="btn" data-act="prompts">' + DP.t('episodes.prompts') + '</button></div>' + bible + '</div>' +
      '<div class="panel"><div class="section-title"><strong>' + DP.t('episodes.assets') + '</strong><span class="muted">' + DP.t('episodes.assetCounts', { characters: DP.esc(project.characters.length), scenes: DP.esc(project.scenes.length), props: DP.esc(project.props.length) }) + '</span></div>' +
      '<div class="actions"><button class="btn small" data-act="plan" data-kind="characters">' + DP.t('episodes.characters') + '</button>' +
      '<button class="btn small" data-act="plan" data-kind="scenes">' + DP.t('episodes.scenes') + '</button>' +
      '<button class="btn small" data-act="plan" data-kind="props">' + DP.t('episodes.props') + '</button></div>' + cast + scenes + '</div>' +
      '<div class="panel"><div class="section-title"><strong>' + DP.t('episodes.heading') + '</strong><span class="muted">' + DP.t('episodes.total', { count: DP.esc(episodes.length) }) + '</span></div>' +
      (episodes.length === 0 ? '<div class="empty">' + DP.t('episodes.none') + '</div>' : episodes.map(function (episode) { return episodeHtml(project, episode) }).join('')) + '</div></div>'
  }

  function promptItemLabel(item) {
    var key = 'prompts.item.' + item.key + '.label'
    var label = DP.t(key)
    return label === key ? item.key : label
  }

  function promptItemDesc(item) {
    var key = 'prompts.item.' + item.key + '.desc'
    var text = DP.t(key)
    return text === key ? '' : text
  }

  function renderPromptPresets(project) {
    if (!state.promptLibrary || state.promptLibrary.projectId !== project.id) {
      if (state.promptLibraryFor !== project.id && !state.promptLibraryLoading) DP.loadPromptLibrary(project.id)
      return '<div class="episode-wrap"><div class="panel"><h2>' + DP.t('prompts.heading') + '</h2>' +
        '<div class="hint">' + DP.t('prompts.hint') + '</div>' +
        (state.promptLibraryError
          ? '<div class="message error">' + DP.t('prompts.loadFailed', { error: DP.esc(DP.runtimeText(state.promptLibraryError)) }) + '</div>' +
            '<div class="actions" style="margin-top:10px"><button class="btn small" data-act="prompts-retry">' + DP.t('prompts.retry') + '</button></div>'
          : '<div class="empty">' + DP.t('prompts.loading') + '</div>') +
        '</div></div>'
    }
    var groups = ['text', 'image', 'video']
    var items = state.promptLibrary.items || []
    var body = groups.map(function (group) {
      var rows = items.filter(function (item) { return item.group === group })
      if (rows.length === 0) return ''
      return '<div class="section-title"><strong>' + DP.t('prompts.group.' + group) + '</strong></div>' +
        '<div class="prompt-list">' + rows.map(function (item) {
          var label = promptItemLabel(item)
          var desc = promptItemDesc(item)
          return '<div class="prompt-item" data-prompt-item="' + DP.esc(item.key) + '">' +
            '<div class="prompt-head"><strong>' + DP.esc(label) + '</strong>' +
            '<span class="chip running" data-prompt-badge' + (item.isOverridden ? '' : ' style="display:none"') + '>' + DP.t('prompts.overridden') + '</span></div>' +
            (desc ? '<div class="hint">' + DP.esc(desc) + '</div>' : '') +
            '<textarea data-prompt-input="' + DP.esc(item.key) + '">' + DP.esc(item.value) + '</textarea>' +
            '<div class="actions"><button class="btn small primary" data-act="prompt-save" data-key="' + DP.esc(item.key) + '">' + DP.t('prompts.save') + '</button>' +
            '<button class="btn small" data-act="prompt-reset" data-key="' + DP.esc(item.key) + '">' + DP.t('prompts.reset') + '</button>' +
            '<span class="hint prompt-status" data-prompt-status></span></div></div>'
        }).join('') + '</div>'
    }).join('')
    return '<div class="episode-wrap"><div class="panel"><div class="toolbar"><div><h2>' + DP.t('prompts.heading') + '</h2>' +
      '<div class="hint">' + DP.t('prompts.hint') + '</div></div></div>' +
      (state.promptLibraryError
        ? '<div class="message error">' + DP.t('prompts.loadFailed', { error: DP.esc(DP.runtimeText(state.promptLibraryError)) }) + '</div>'
        : '') +
      (body || '<div class="empty">' + DP.t('prompts.empty') + '</div>') + '</div></div>'
  }

  function vcSeconds(ms) {
    var value = Math.max(0, Number(ms) || 0) / 1000
    return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
  }

  function vcBaseName(path) {
    return String(path || '').split(/[\\/]/).pop() || ''
  }

  function vcTemplateById(id) {
    var templates = (state.automation.library && state.automation.library.templates) || []
    for (var i = 0; i < templates.length; i += 1) {
      if (templates[i].id === id) return templates[i]
    }
    return null
  }

  /** 自建模板与精选模板分开存：同名字段语义不同，不能混在一次查找里。 */
  function vcCustomTemplateById(id) {
    var templates = (state.automation.library && state.automation.library.customTemplates) || []
    for (var i = 0; i < templates.length; i += 1) {
      if (templates[i].id === id) return templates[i]
    }
    return null
  }

  // 自建模板类型与生成风格同名，选类型时直接同步风格，用户仍可改。
  var VC_TEMPLATE_TYPES = ['voiceover', 'storyboard', 'montage']

  function vcTemplateTypeLabel(type) {
    return DP.t('vc.type.' + (type || 'voiceover'))
  }

  /** 模板库卡片：精选与自建统一成一种卡片数据，品类用同一套 chip 过滤。 */
  function vcLibraryCards(library) {
    var cards = []
    var featured = (library && library.templates) || []
    var custom = (library && library.customTemplates) || []
    var i
    for (i = 0; i < featured.length; i += 1) {
      cards.push({
        id: featured[i].id, source: 'featured', name: featured[i].name,
        category: featured[i].category || '', accent: featured[i].accent || '',
        aspect: featured[i].aspect, duration: featured[i].targetDurationSec,
        tagline: featured[i].tagline || '',
        description: featured[i].description || '',
        structure: featured[i].structure || [], placeholders: featured[i].placeholders || []
      })
    }
    for (i = 0; i < custom.length; i += 1) {
      cards.push({
        id: custom[i].id, source: 'custom', name: custom[i].name,
        category: vcTemplateTypeLabel(custom[i].type), accent: '',
        aspect: custom[i].aspect, duration: custom[i].targetDurationSec,
        description: custom[i].description || '',
        structure: [], placeholders: []
      })
    }
    return cards
  }

  function vcLibraryCard(card) {
    var badge = '<span class="vcai-badge ' + (card.source === 'featured' ? 'is-featured' : 'is-custom') + '">' +
      DP.t(card.source === 'featured' ? 'vc.badge.featured' : 'vc.badge.custom') + '</span>'
    var structure = card.structure.length === 0 ? '' :
      '<ol class="vcai-structure">' + card.structure.map(function (line) { return '<li>' + DP.esc(line) + '</li>' }).join('') + '</ol>'
    var placeholders = card.placeholders.length === 0 ? '' :
      '<div class="hint">' + DP.t('vc.placeholders') + '：' + card.placeholders.map(DP.esc).join(' / ') + '</div>'
    var actions = card.source === 'featured'
      ? '<button class="btn primary small" data-act="vc-template-use" data-template="' + DP.esc(card.id) + '">' + DP.t('vc.useTemplate') + '</button>'
      : '<button class="btn primary small" data-act="vc-custom-use" data-template="' + DP.esc(card.id) + '">' + DP.t('vc.useTemplate') + '</button>' +
        '<button class="btn small danger" data-act="vc-custom-delete" data-template="' + DP.esc(card.id) + '" data-name="' + DP.esc(card.name) + '">' + DP.t('action.delete') + '</button>'
    // 精选模板附带自动播放的案例短片；自建模板没有随包素材，保留主题色封面。
    var video = card.source === 'featured'
      ? '<video class="vcai-cover-video" src="/api/drama/aipddcut/template/preview?id=' + encodeURIComponent(card.id) +
        '" muted loop playsinline autoplay preload="metadata"></video>'
      : ''
    return '<article class="vcai-card" style="--vcai-accent:' + DP.esc(card.accent || '#2f3b52') + '">' +
      '<div class="vcai-cover">' + video + badge +
      '<span>' + DP.esc(card.category) + '</span><strong>' + DP.esc(card.name) + '</strong>' +
      '<small>' + DP.esc(card.aspect || '') + ' · ' + DP.esc(card.duration || 30) + 's</small></div>' +
      '<div class="vcai-card-body">' + (card.tagline ? '<div class="hint">' + DP.esc(card.tagline) + '</div>' : '') +
      '<p>' + DP.esc(card.description) + '</p>' + structure + placeholders +
      '<div class="actions">' + actions + '</div></div></article>'
  }

  function renderAipddCutAi() {
    var auto = state.automation
    var library = auto.library || { drafts: [], presets: [], templates: [], customTemplates: [] }
    // 剪映风格首页（草稿管理）接管整个「AI 剪映自动化」视图；脚本缺失时退回旧版三页签布局。
    if (DP.JianyingUI && typeof DP.JianyingUI.render === 'function') return DP.JianyingUI.render(library, auto)
    var tab = auto.tab || 'library'
    var tabs = [
      ['editor', 'vc.tab.editor', 0],
      ['library', 'vc.tab.library', vcLibraryCards(library).length],
      ['presets', 'vc.tab.presets', (library.presets || []).length],
      ['drafts', 'vc.tab.drafts', (library.drafts || []).length]
    ]
    var head = '<section class="vcai-hero"><div><h2>' + DP.t('auto.title') + '</h2>' +
      '<p>' + DP.t('vc.heroHint') + '</p></div><div class="vcai-hero-actions"><div class="vcai-tabs">' +
      tabs.map(function (item) {
        return '<button class="vcai-tab ' + (tab === item[0] ? 'active' : '') + '" data-act="vc-tab" data-tab="' + item[0] + '">' +
          DP.t(item[1]) + (item[2] === 0 ? '' : ' (' + item[2] + ')') + '</button>'
      }).join('') + '</div></div></section>'
    var body
    if (tab === 'editor') body = '<div class="sc-view-root" id="sc-view-root"></div>'
    else if (tab === 'presets') body = vcRenderPresets(library, auto)
    else if (tab === 'drafts') body = vcRenderDrafts(library, auto)
    else if (auto.mode === 'create' || auto.mode === 'featured' || auto.mode === 'custom') body = vcRenderWorkbench(auto)
    else body = vcRenderLibrary(library, auto)
    return '<div class="episode-wrap">' + head + body + '</div>'
  }

  /** 剪映首页里「模板 / 预设」子页正文：复用旧模板库/预设库的渲染。 */
  DP.renderAipddCutLegacy = function (kind, library, auto) {
    if (kind === 'presets') return vcRenderPresets(library, auto)
    return vcRenderLibrary(library, auto)
  }

  /** 模板库：顶部主按钮创建模板，下方同一网格里混排精选与「我的」模板。 */
  function vcRenderLibrary(library, auto) {
    var cards = vcLibraryCards(library)
    var filter = auto.libraryFilter || 'all'
    var category = auto.libraryCategory || ''
    var categories = []
    var i
    for (i = 0; i < cards.length; i += 1) {
      if (cards[i].category && categories.indexOf(cards[i].category) < 0) categories.push(cards[i].category)
    }
    var visible = cards.filter(function (card) {
      if (filter !== 'all' && card.source !== filter) return false
      if (category && card.category !== category) return false
      return true
    })
    var filters = [['all', 'vc.filter.all'], ['featured', 'vc.filter.featured'], ['custom', 'vc.filter.custom']]
    var errors = auto.libraryErrors || {}
    var emptyReason = errors.customTemplates
      ? '<div class="hint">' + DP.t('vc.customTemplatesError', { error: DP.esc(errors.customTemplates) }) + '</div>'
      : ''
    return '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('vc.libraryTitle') + '</h2>' +
      '<div class="hint">' + DP.t('vc.libraryHint') + '</div></div><div class="actions">' +
      '<button class="btn small" data-act="vc-library-refresh">' + DP.t('vc.refresh') + '</button>' +
      '<button class="btn primary" data-act="vc-template-create">' + DP.t('vc.createTemplate') + '</button></div></div>' +
      '<div class="vcai-filters">' + filters.map(function (item) {
        return '<button class="vcai-chip vcai-filter' + (filter === item[0] ? ' active' : '') + '" data-act="vc-library-filter" data-filter="' + item[0] + '">' + DP.t(item[1]) + '</button>'
      }).join('') + categories.map(function (name) {
        var on = category === name
        return '<button class="vcai-chip vcai-filter' + (on ? ' active' : '') + '" data-act="vc-library-category" data-category="' + DP.esc(on ? '' : name) + '">' + DP.esc(name) + '</button>'
      }).join('') + '</div>' +
      (auto.libraryError ? '<div class="message error">' + DP.esc(auto.libraryError) + '</div>' : '') +
      (auto.libraryLoading && cards.length === 0 ? '<div class="empty">' + DP.t('vc.loading') + '</div>' : '') +
      (cards.length === 0 && !auto.libraryLoading ? '<div class="empty">' + DP.t('vc.libraryEmpty') + '</div>' + emptyReason : '') +
      (visible.length === 0 && cards.length > 0 ? '<div class="empty">' + DP.t('vc.filterEmpty') + '</div>' : '') +
      '<div class="vcai-grid">' + visible.map(vcLibraryCard).join('') + '</div></div>'
  }

  function vcCreateHead(auto) {
    var type = auto.templateType || auto.style || 'voiceover'
    var coverKind = auto.templateCoverKind || ''
    return '<div class="vcai-filters">' + VC_TEMPLATE_TYPES.map(function (item) {
      return '<button class="vcai-chip vcai-filter' + (type === item ? ' active' : '') + '" data-act="vc-template-type" data-type="' + item + '">' + vcTemplateTypeLabel(item) + '</button>'
    }).join('') + '</div>' +
      '<div class="field"><label>' + DP.t('vc.templateName') + '</label>' +
      '<input id="vcai-template-name" value="' + DP.esc(auto.templateName || '') + '" placeholder="' + DP.esc(DP.t('vc.templateNamePlaceholder')) + '" />' +
      '<div class="hint">' + DP.t('vc.templateNameHint') + '</div></div>' +
      // 封面二选一：视频或图片；不填则没有封面。
      '<div class="field"><label>' + DP.t('vc.templateCover') + '</label>' +
      '<div class="vcai-filters">' +
      [['', 'vc.templateCoverNone'], ['video', 'vc.templateCoverVideo'], ['image', 'vc.templateCoverImage']].map(function (item) {
        return '<button class="vcai-chip vcai-filter' + (coverKind === item[0] ? ' active' : '') + '" data-act="vc-template-cover-kind" data-kind="' + item[0] + '">' + DP.t(item[1]) + '</button>'
      }).join('') + '</div>' +
      (coverKind
        ? '<input id="vcai-cover-path" value="' + DP.esc(auto.templateCoverPath || '') + '" placeholder="' + DP.esc(DP.t(coverKind === 'video' ? 'vc.templateCoverVideoPlaceholder' : 'vc.templateCoverImagePlaceholder')) + '" />' +
          '<div class="hint">' + DP.t('vc.templateCoverHint') + '</div>'
        : '') + '</div>'
  }

  function vcFeaturedHtml(template) {
    return '<div class="vcai-selected"><div><div class="vcai-selected-tag">' + DP.t('vc.selectedTemplate') + '</div>' +
      '<strong>' + DP.esc(template.name) + '</strong>' +
      '<div class="hint">' + DP.esc(template.description || '') + '</div>' +
      '<ol class="vcai-structure">' + (template.structure || []).map(function (line) { return '<li>' + DP.esc(line) + '</li>' }).join('') + '</ol></div>' +
      '<div class="hint">' + DP.t('vc.placeholders') + '：' + (template.placeholders || []).map(DP.esc).join(' / ') + '</div></div>'
  }

  function vcCustomHtml(template) {
    return '<div class="vcai-selected"><div><div class="vcai-selected-tag">' + DP.t('vc.customTemplate') + '</div>' +
      '<strong>' + DP.esc(template.name) + '</strong>' +
      '<div class="hint">' + DP.esc(template.description || vcTemplateTypeLabel(template.type)) + '</div></div>' +
      '<div class="hint">' + DP.t('vc.customBriefHint') + '</div></div>'
  }

  /** AI 创建模板：需求 → 模型（用户自选）→ 草稿，确认后回填表单。 */
  function vcAiDraftHtml(auto) {
    var draft = auto.aiDraft
    var busy = auto.aiBusy === true
    return '<div class="panel"><div class="section-title"><strong>' + DP.t('vc.aiCreateTitle') + '</strong>' +
      '<span class="muted">' + DP.t('vc.aiCreateHint') + '</span></div>' +
      '<div class="form"><div class="field"><label>' + DP.t('vc.aiCreateRequest') + '</label>' +
      '<textarea id="vcai-ai-request" class="tall" placeholder="' + DP.esc(DP.t('vc.aiCreatePlaceholder')) + '">' + DP.esc(auto.aiRequest || '') + '</textarea></div>' +
      '<div class="field"><label>' + DP.t('vc.aiCreateModel') + '</label><select id="vcai-ai-model">' +
      '<option value="">' + DP.t('vc.aiCreateModelDefault') + '</option>' +
      vcTextModelOptions(auto.aiModel) + '</select>' +
      '<div class="hint">' + DP.t('vc.aiCreateModelHint') + '</div></div>' +
      '<div class="actions"><button class="btn primary" data-act="vc-template-ai-plan"' + (busy ? ' disabled' : '') + '>' +
      DP.t(busy ? 'vc.aiCreating' : 'vc.aiCreate') + '</button>' +
      (draft ? '<button class="btn" data-act="vc-template-ai-apply">' + DP.t('vc.aiApply') + '</button>' : '') + '</div></div>' +
      (draft
        ? '<div class="vcai-selected"><div><div class="vcai-selected-tag">' + DP.t('vc.aiDraft') + '</div>' +
          '<strong>' + DP.esc(draft.name) + '</strong>' +
          '<div class="hint">' + DP.esc([draft.type, draft.aspect, draft.targetDurationSec + 's'].join(' · ')) + '</div>' +
          '<div class="hint">' + DP.esc(draft.brief || '') + '</div>' +
          (draft.mediaHint ? '<div class="hint">' + DP.esc(draft.mediaHint) + '</div>' : '') + '</div></div>'
        : '') +
      (auto.aiError ? '<div class="message error">' + DP.esc(auto.aiError) + '</div>' : '') + '</div>'
  }

  /** 文本模型下拉：来自「设置 → 模型」的模型目录，值用 provider|model。 */
  function vcTextModelOptions(selected) {
    var options = []
    var providers = (state.models && state.models.providers) || []
    providers.forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        var kinds = model.kinds || model.capabilities || []
        if (kinds.length && kinds.indexOf('text') < 0) return
        var value = provider.id + '|' + model.id
        options.push('<option value="' + DP.esc(value) + '"' + (value === selected ? ' selected' : '') + '>' +
          DP.esc(provider.name || provider.id) + ' / ' + DP.esc(model.name || model.id) + '</option>')
      })
    })
    return options.join('')
  }

  /** 深度制作：创建模板与使用模板共用一套字段，差异只在顶部区块。 */
  function vcRenderWorkbench(auto) {
    var settings = (state.data && state.data.settings) || {}
    var record = auto.record
    var plan = auto.plan || (record && record.plan) || null
    var aspect = auto.aspect || settings.aspectRatio || '9:16'
    var aspects = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
    var styles = [['voiceover', 'auto.style.voiceover'], ['montage', 'auto.style.montage'], ['storyboard', 'auto.style.storyboard']]
    var createMode = auto.mode === 'create'
    var featured = auto.mode === 'featured' ? vcTemplateById(auto.templateId) : null
    var custom = auto.mode === 'custom' ? vcCustomTemplateById(auto.customTemplateId) : null
    var busy = auto.busy === true
    var dirs = DP.t('auto.dirs', {
      workspace: DP.esc(settings.workspaceDir || ''),
      drafts: DP.esc(settings.aipddcutDir || DP.t('auto.draftsDefault'))
    })
    var form = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t(createMode ? 'vc.createTemplateTitle' : 'vc.produceTitle') + '</h2>' +
      '<div class="hint">' + DP.t(createMode ? 'vc.createTemplateHint' : 'vc.produceHint') + '</div></div>' +
      '<div class="actions"><button class="btn small" data-act="vc-back-library">← ' + DP.t('vc.backLibrary') + '</button></div></div>' +
      '<div class="hint" style="margin-bottom:10px">' + dirs + '</div>' +
      (createMode ? vcCreateHead(auto) : '') +
      (createMode ? vcAiDraftHtml(auto) : '') +
      (featured ? vcFeaturedHtml(featured) : '') + (custom ? vcCustomHtml(custom) : '') +
      '<div class="form"><div class="field"><label>' + DP.t('auto.brief') + '</label>' +
      '<textarea id="vcai-brief" class="tall" placeholder="' + DP.esc(DP.t('auto.briefPlaceholder')) + '">' + DP.esc(auto.brief) + '</textarea></div>' +
      '<div class="field"><label>' + DP.t('auto.media') + '</label>' +
      '<textarea id="vcai-media" placeholder="' + DP.esc(DP.t('auto.mediaPlaceholder')) + '">' + DP.esc(auto.media) + '</textarea>' +
      '<div class="hint">' + DP.t('auto.mediaHint') + '</div></div>' +
      '<div class="field"><label>' + DP.t('vc.templateSections') + '</label>' +
      '<textarea id="vcai-sections" class="tall" placeholder="' + DP.esc(DP.t('vc.templateSectionsPlaceholder')) + '">' + DP.esc(auto.templateSections || '') + '</textarea>' +
      '<div class="hint">' + DP.t('vc.templateSectionsHint') + '</div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('auto.aspect') + '</label><select id="vcai-aspect">' +
      aspects.map(function (value) {
        return '<option value="' + value + '"' + (value === aspect ? ' selected' : '') + '>' + value + '</option>'
      }).join('') + '</select></div>' +
      '<div class="field"><label>' + DP.t('auto.style') + '</label><select id="vcai-style">' +
      styles.map(function (item) {
        return '<option value="' + item[0] + '"' + (item[0] === auto.style ? ' selected' : '') + '>' + DP.t(item[1]) + '</option>'
      }).join('') + '</select></div>' +
      '<div class="field"><label>' + DP.t('auto.duration') + '</label><input id="vcai-duration" type="number" min="5" max="1800" value="' + DP.esc(auto.duration || '30') + '" /></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('auto.preview') + '</label><select id="vcai-preview">' +
      '<option value="1">' + DP.t('option.enabled') + '</option><option value="0">' + DP.t('option.disabled') + '</option></select></div>' +
      '<div class="field"><label>' + DP.t('auto.openEditor') + '</label><select id="vcai-open">' +
      '<option value="0">' + DP.t('option.disabled') + '</option><option value="1">' + DP.t('option.enabled') + '</option></select></div></div>' +
      '<div class="actions"><button class="btn primary" data-act="aipddcut-plan"' + (busy ? ' disabled' : '') + '>' +
      DP.t(busy ? 'auto.planning' : plan ? 'auto.replan' : 'auto.plan') + '</button>' +
      (plan ? '<button class="btn primary" data-act="aipddcut-run"' + (busy ? ' disabled' : '') + '>' + DP.t('auto.run') + '</button>' : '') +
      '<button class="btn" data-act="aipddcut-run-batch"' + (busy ? ' disabled' : '') + ' title="' + DP.esc(DP.t('auto.batchHint')) + '">' + DP.t('auto.batchRun') + '</button>' +
      (record && record.status === 'running' ? '<button class="btn" data-act="aipddcut-refresh">' + DP.t('auto.refresh') + '</button>' +
        '<button class="btn danger" data-act="aipddcut-cancel"' + (auto.cancelling ? ' disabled' : '') + '>' +
        DP.t(auto.cancelling ? 'auto.cancelling' : 'auto.cancel') + '</button>' : '') +
      '</div></div>' +
      (auto.error ? '<div class="message error">' + DP.esc(auto.error) + '</div>' : '') + '</div>'
    return form + vcProgressHtml(record) + vcPlanHtml(plan) + vcResultHtml(record)
  }

  function vcProgressHtml(record) {
    if (!record || record.status !== 'running') return ''
    var total = Math.max(1, Number(record.progress && record.progress.total) || 4)
    var done = Math.max(0, Number(record.progress && record.progress.done) || 0)
    var percent = Math.min(100, Math.round(done * 100 / total))
    return '<div class="panel"><div class="job"><div class="job-top"><strong>' + DP.t('auto.running') + ' · ' +
      DP.esc((record.progress && record.progress.label) || record.phase || '') + '</strong><span>' + done + '/' + total + '</span></div>' +
      '<div class="progress"><span style="width:' + percent + '%"></span></div>' +
      ((record.log || []).length > 0 ? '<div class="hint">' + (record.log || []).slice(-4).map(DP.esc).join('<br/>') + '</div>' : '') +
      '</div></div>'
  }

  function vcPlanHtml(plan) {
    if (!plan || !plan.segments) return ''
    return '<div class="panel"><div class="section-title"><strong>' + DP.t('auto.planTitle') + '</strong>' +
      '<span class="muted">' + DP.t('auto.planMeta', { count: plan.segments.length, seconds: vcSeconds(plan.totalDurationMs) }) + '</span></div>' +
      plan.segments.map(function (segment) {
        var asset = segment.kind === 'visual'
          ? DP.esc(segment.assetKind || '') + ' · ' + DP.esc(vcBaseName(segment.assetPath))
          : DP.t('auto.textOnly')
        return '<div class="kv"><div class="k">' + DP.t('auto.segment', { index: segment.index }) + '</div><div>' +
          '<div>' + asset + ' · ' + vcSeconds(segment.durationMs) + 's</div>' +
          (segment.narration ? '<div class="hint">' + DP.esc(segment.narration) + '</div>' : '') +
          (segment.caption ? '<div class="hint">' + DP.t('auto.caption') + DP.esc(segment.caption) + '</div>' : '') +
          '<button class="btn" data-act="aipddcut-replan-segment" data-index="' + Number(segment.index) + '">' + DP.t('auto.rewriteSegment') + '</button>' +
          '</div></div>'
      }).join('') +
      ((plan.warnings || []).length > 0 ? '<div class="hint">' + plan.warnings.map(DP.esc).join('<br/>') + '</div>' : '') +
      '</div>'
  }

  function vcResultHtml(record) {
    if (!record) return ''
    if (record.status === 'done') {
      var installed = record.installed
        ? '<div class="hint">' + DP.t('auto.installed', { editor: DP.esc(record.installed.editor.name), dir: DP.esc(record.installed.draftDir) }) + '</div>'
        : record.installError
          ? '<div class="message error">' + DP.t('auto.installError', { error: DP.esc(record.installError) }) + '</div>'
          : ''
      var preview = record.previewPath
        ? '<div class="field"><label>' + DP.t('auto.previewTitle') + '</label><video controls preload="metadata" style="width:100%;max-height:420px;background:#000" src="/api/drama/aipddcut/automation/preview?id=' +
          encodeURIComponent(record.id) + '&t=' + encodeURIComponent(record.updatedAt || '') + '"></video></div>'
        : ''
      return '<div class="panel"><div class="section-title"><strong>' + DP.t('auto.result') + '</strong></div>' +
        '<div class="hint">' + DP.t('auto.draftDir', { dir: DP.esc(record.draftDir) }) + '</div>' + installed + preview +
        ((record.warnings || []).length > 0 ? '<div class="hint">' + record.warnings.map(DP.esc).join('<br/>') + '</div>' : '') +
        '<div class="actions"><button class="btn primary" data-act="aipddcut-open-editor" data-editor="jianying">' + DP.t('auto.openJianying') + '</button>' +
        '<button class="btn" data-act="aipddcut-open-editor" data-editor="capcut">' + DP.t('auto.openCapcut') + '</button>' +
        '<button class="btn" data-act="vc-save-template">' + DP.t('vc.saveAsTemplate') + '</button>' +
        '<button class="btn" data-act="vc-save-preset" data-id="' + DP.esc(record.id) + '">' + DP.t('vc.saveAsPreset') + '</button>' +
        '<button class="btn" data-act="aipddcut-plan">' + DP.t('auto.replan') + '</button></div></div>'
    }
    if (record.status === 'failed') {
      return '<div class="panel"><div class="message error">' + DP.t('auto.failed', { error: DP.esc(record.error || '') }) + '</div>' +
        '<div class="actions"><button class="btn primary" data-act="aipddcut-resume" data-id="' + DP.esc(record.id) + '">' + DP.t('auto.resume') + '</button>' +
        '<button class="btn" data-act="aipddcut-plan">' + DP.t('auto.retry') + '</button></div></div>'
    }
    if (record.status === 'cancelled') {
      return '<div class="panel"><div class="message ok">' + DP.t('auto.cancelled') + '</div>' +
        (record.error ? '<div class="hint">' + DP.t('auto.cancelReason', { reason: DP.runtimeText(record.error) }) + '</div>' : '') +
        '<div class="actions"><button class="btn primary" data-act="aipddcut-resume" data-id="' + DP.esc(record.id) + '">' + DP.t('auto.resume') + '</button>' +
        '<button class="btn" data-act="aipddcut-plan">' + DP.t('auto.replan') + '</button></div></div>'
    }
    return ''
  }

  function vcRenderDrafts(library, auto) {
    var drafts = library.drafts || []
    var errors = auto.libraryErrors || {}
    var toolbar = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('vc.draftsTitle') + '</h2>' +
      '<div class="hint">' + DP.t('vc.draftsHint') + '</div></div><div class="actions">' +
      '<button class="btn small" data-act="vc-library-refresh">' + DP.t('vc.refresh') + '</button>' +
      '<button class="btn small" data-act="vc-draft-import">' + DP.t('vc.importDraft') + '</button></div></div>' +
      (auto.libraryError ? '<div class="message error">' + DP.esc(auto.libraryError) + '</div>' : '') +
      (errors.drafts ? '<div class="message error">' + DP.esc(errors.drafts) + '</div>' : '') +
      (auto.libraryLoading && drafts.length === 0 ? '<div class="empty">' + DP.t('vc.loading') + '</div>' : '') +
      (drafts.length === 0 && !auto.libraryLoading ? '<div class="empty">' + DP.t('vc.draftsEmpty') + '</div>' : '') +
      '<div class="vcai-grid">' + drafts.map(function (draft) {
        var cover = draft.cover
          ? '<img src="/api/drama/aipddcut/draft/cover?id=' + encodeURIComponent(draft.id) + '&t=' + encodeURIComponent(draft.updatedAt || '') + '" alt="" />'
          : '<span>' + DP.esc((draft.name || 'D').slice(0, 1).toUpperCase()) + '</span>'
        return '<article class="vcai-draft">' +
          '<div class="vcai-draft-cover">' + cover + '</div>' +
          '<div class="vcai-draft-body"><strong title="' + DP.esc(draft.name) + '">' + DP.esc(draft.name) + '</strong>' +
          '<div class="vcai-meta">' + vcSeconds(draft.durationUs) + 's · ' + DP.esc(draft.width) + '×' + DP.esc(draft.height) + ' · ' +
          DP.esc(draft.trackCount) + ' 轨 · ' + DP.esc(draft.materialCount) + ' 素材</div>' +
          (draft.issues && draft.issues.length > 0
            ? '<div class="vcai-meta vcai-issues" title="' + DP.esc(draft.issues.join('；')) + '">⚠ ' + DP.esc(DP.t('vc.draftIssues', { count: draft.issues.length })) + '：' + DP.esc(draft.issues[0]) + '</div>'
            : '') +
          '<div class="vcai-meta">' + DP.esc(DP.fmtDate(draft.updatedAt)) + '</div>' +
          '<div class="actions">' +
          '<button class="btn small primary" data-act="vc-draft-install" data-id="' + DP.esc(draft.id) + '">' + DP.t('vc.openInEditor') + '</button>' +
          '<button class="btn small" data-act="vc-draft-rename" data-id="' + DP.esc(draft.id) + '" data-name="' + DP.esc(draft.name) + '">' + DP.t('vc.rename') + '</button>' +
          '<button class="btn small" data-act="vc-draft-duplicate" data-id="' + DP.esc(draft.id) + '">' + DP.t('vc.duplicate') + '</button>' +
          '<button class="btn small danger" data-act="vc-draft-delete" data-id="' + DP.esc(draft.id) + '" data-name="' + DP.esc(draft.name) + '">' + DP.t('action.delete') + '</button>' +
          '</div></div></article>'
      }).join('') + '</div></div>'
    return toolbar
  }

  /** 从最近一条生成记录建预设：只列已完成且带项目目录的记录。 */
  function vcPresetSources(auto) {
    var records = auto.automations || []
    return records.filter(function (record) {
      return record && record.status === 'done' && record.projectId
    })
  }

  function vcRenderPresets(library, auto) {
    var presets = library.presets || []
    var errors = auto.libraryErrors || {}
    var sources = vcPresetSources(auto)
    var selectedPreset = null
    for (var i = 0; i < presets.length; i += 1) {
      if (presets[i].id === auto.presetApplyId) { selectedPreset = presets[i]; break }
    }
    var applyPanel = selectedPreset === null ? '' : '<div class="panel vcai-apply"><div class="section-title"><strong>' +
      DP.t('vc.applyTitle', { name: DP.esc(selectedPreset.name) }) + '</strong></div>' +
      '<div class="hint">' + DP.t('vc.applyHint') + '</div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('vc.newProjectName') + '</label><input id="vcai-preset-project-name" value="' + DP.esc(selectedPreset.name) + '" /></div>' +
      '<div class="field"><label>' + DP.t('vc.draftName') + '</label><input id="vcai-preset-draft-name" placeholder="' + DP.esc(selectedPreset.name) + '" /></div>' +
      '<div class="field"><label>' + DP.t('vc.startMs') + '</label><input id="vcai-preset-start" type="number" min="0" value="0" /></div></div>' +
      '<div class="field"><label>' + DP.t('vc.replacements') + '</label>' +
      '<textarea id="vcai-preset-replacements" placeholder=\'{"text1":"新标题","image1":"/abs/a.jpg"}\'></textarea>' +
      '<div class="hint">' + DP.t('vc.replacementsHint', { count: selectedPreset.placeholderCount }) + '</div>' +
      ((selectedPreset.placeholders || []).length > 0 ? '<div class="hint">' + (selectedPreset.placeholders || []).map(DP.esc).join(' / ') + '</div>' : '') + '</div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('vc.installAfter') + '</label><select id="vcai-preset-install">' +
      '<option value="1">' + DP.t('option.enabled') + '</option><option value="0">' + DP.t('option.disabled') + '</option></select></div></div>' +
      '<div class="actions"><button class="btn primary" data-act="vc-preset-run">' + DP.t('vc.apply') + '</button>' +
      '<button class="btn" data-act="vc-preset-cancel">' + DP.t('action.cancel') + '</button></div></div>'
    var createBox = '<div class="vcai-create-preset"><div class="section-title"><strong>' + DP.t('vc.fromAutomation') + '</strong></div>' +
      '<div class="hint">' + DP.t('vc.fromAutomationHint') + '</div>' +
      (sources.length === 0
        ? '<div class="hint">' + DP.t(auto.automationsLoading ? 'vc.loading' : 'vc.noAutomations') + '</div>'
        : '<div class="row3"><div class="field"><label>' + DP.t('vc.automationSource') + '</label><select id="vcai-preset-automation">' +
          sources.map(function (record) {
            return '<option value="' + DP.esc(record.id) + '">' + DP.esc(record.title || record.projectId) + ' · ' +
              DP.esc(DP.fmtDate(record.createdAt)) + '</option>'
          }).join('') + '</select></div>' +
          '<div class="field"><label>' + DP.t('vc.presetName') + '</label><input id="vcai-preset-name" placeholder="' + DP.esc(DP.t('vc.presetNamePlaceholder')) + '" /></div>' +
          '<div class="field"><label>' + DP.t('vc.presetCategory') + '</label><input id="vcai-preset-category" placeholder="' + DP.esc(DP.t('vc.presetCategoryPlaceholder')) + '" /></div></div>' +
          '<div class="actions"><button class="btn small" data-act="vc-preset-create">' + DP.t('vc.createPreset') + '</button></div>') +
      '</div>'
    return '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('vc.presetsTitle') + '</h2>' +
      '<div class="hint">' + DP.t('vc.presetsHint') + '</div></div><div class="actions">' +
      '<button class="btn small" data-act="vc-library-refresh">' + DP.t('vc.refresh') + '</button></div></div>' +
      createBox +
      applyPanel +
      (auto.libraryError ? '<div class="message error">' + DP.esc(auto.libraryError) + '</div>' : '') +
      (errors.presets ? '<div class="message error">' + DP.esc(errors.presets) + '</div>' : '') +
      (presets.length === 0 && !auto.libraryLoading ? '<div class="empty">' + DP.t('vc.presetsEmpty') + '</div>' : '') +
      '<div class="vcai-grid">' + presets.map(function (preset) {
        var badge = preset.builtin
          ? '<span class="vcai-badge is-builtin">' + DP.t('vc.badge.builtin') + '</span>'
          : '<span class="vcai-badge is-custom">' + DP.t('vc.badge.custom') + '</span>'
        return '<article class="vcai-preset"><div class="vcai-preset-head"><strong>' + DP.esc(preset.name) + '</strong>' +
          '<span class="chip">' + DP.esc(preset.category) + '</span>' + badge + '</div>' +
          '<div class="vcai-meta">' + vcSeconds(preset.durationUs) + 's · ' + DP.esc(preset.itemCount) + ' 段 · ' + DP.esc(preset.placeholderCount) + ' 占位符</div>' +
          ((preset.placeholders || []).length > 0 ? '<div class="vcai-meta">' + (preset.placeholders || []).map(DP.esc).join(' / ') + '</div>' : '') +
          '<p>' + DP.esc(preset.description) + '</p>' +
          '<div class="actions"><button class="btn small primary" data-act="vc-preset-apply" data-id="' + DP.esc(preset.id) + '">' + DP.t('vc.apply') + '</button>' +
          (preset.builtin ? '' : '<button class="btn small danger" data-act="vc-preset-delete" data-id="' + DP.esc(preset.id) + '" data-name="' + DP.esc(preset.name) + '">' + DP.t('action.delete') + '</button>') +
          '</div></article>'
      }).join('') + '</div></div>'
  }

  function renderEmbed() {
    var url = (state.data && state.data.settings && state.data.settings.embedUrl) || ''
    if (!url) return '<div class="episode-wrap"><div class="empty">' + DP.t('embed.empty') + '</div></div>'
    return '<iframe src="' + DP.esc(url) + '" title="' + DP.esc(DP.t('embed.title')) + '" style="border:0;width:100%;height:100%;background:var(--drama-bg)"></iframe>'
  }

  /** 作业标签 → 画布节点：失败/取消任务可一键回到对应节点，映射不上时只复制报告。 */
  var JOB_NODE_RULES = [
    { re: /小说解析|一键生产|Parse novel|One-click production/i, node: 'upload' },
    { re: /人物定妆照|场景图|首帧|Character portraits|Scene images|First frames/i, node: 'image' },
    { re: /人物规划|场景规划|道具规划|Plan characters|Plan scenes|Plan props/i, node: 'image' },
    { re: /视频片段|Video clips/i, node: 'video' },
    { re: /配音|^Speech$/i, node: 'audio' },
    { re: /合成成片|成片增强|Compose film|Enhance film/i, node: 'compose' },
    { re: /分镜提示词|Storyboard prompts/i, node: 'storyboard' },
    { re: /分集规划|Plan episodes/i, node: 'screenplay' },
    { re: /故事|剧本|Stor(y|ies)|Script/i, node: 'script' }
  ]

  function jobLabelOfTask(job) {
    return String((job && (job.label || job.type)) || '').replace(/^\[[^\]]+\]\s*/, '')
  }

  DP.jobNodeOf = function (job) {
    var label = jobLabelOfTask(job)
    for (var i = 0; i < JOB_NODE_RULES.length; i += 1) {
      if (JOB_NODE_RULES[i].re.test(label)) return JOB_NODE_RULES[i].node
    }
    return ''
  }

  function taskTimeOf(job) {
    return (job && (job.finishedAt || job.startedAt)) || ''
  }

  /** 失败报告的纯文本：复制给他人定位时不用再解释上下文，只读现有任务字段。 */
  DP.taskReport = function (job) {
    var error = DP.runtimeText(job.detail || '') || DP.t('tasks.noDetail')
    return [
      DP.t('tasks.reportType', { type: DP.runtimeText(jobLabelOfTask(job)) }),
      DP.t('tasks.reportStatus', { status: DP.statusText(job.status) }),
      DP.t('tasks.reportId', { id: job.id || '' }),
      DP.t('tasks.reportProject', { project: job.projectId || state.currentId || '' }),
      DP.t('tasks.reportTime', { time: DP.fmtDate(taskTimeOf(job)) }),
      DP.t('tasks.reportError', { error: error })
    ].join('\n')
  }

  function runningTaskRow(job) {
    var progress = String(job.progress || '')
    return '<div class="task-row">' +
      '<div class="task-text"><strong>' + DP.esc(DP.runtimeText(jobLabelOfTask(job))) + '</strong>' +
      '<span>' + DP.esc(progress || DP.t('job.running')) + '</span>' +
      '<span>' + DP.t('tasks.started', { time: DP.esc(DP.fmtDate(job.startedAt)) }) + '</span></div>' +
      '<div class="task-actions"><button class="btn small" data-act="cancel-job" data-job="' + DP.esc(job.id) + '">' + DP.t('jobPill.cancel') + '</button></div></div>'
  }

  function recentTaskRow(job) {
    var node = DP.jobNodeOf(job)
    var detail = String(job.detail || '')
    return '<div class="task-row' + (job.status === 'cancelled' ? ' is-cancelled' : ' is-failed') + '">' +
      '<div class="task-text"><strong>' + DP.esc(DP.runtimeText(jobLabelOfTask(job))) + ' · ' + DP.esc(DP.statusText(job.status)) + '</strong>' +
      '<span class="task-detail">' + DP.esc(detail ? DP.runtimeText(detail) : DP.t('tasks.noDetail')) + '</span>' +
      '<span>' + DP.t(job.finishedAt ? 'tasks.finished' : 'tasks.started', { time: DP.esc(DP.fmtDate(taskTimeOf(job))) }) + '</span></div>' +
      '<div class="task-actions">' +
      '<button class="btn small" data-act="task-copy" data-job="' + DP.esc(job.id) + '">' + DP.t('tasks.copyReport') + '</button>' +
      (node ? '<button class="btn small" data-act="task-node" data-job="' + DP.esc(job.id) + '" data-node="' + DP.esc(node) + '">' + DP.t('tasks.gotoNode') + '</button>' : '') +
      '</div></div>'
  }

  /** 任务页签：本项目进行中的作业 + 最近 5 条失败/取消记录，全部来自 state.data.jobs。 */
  function renderTasks() {
    var all = ((state.data && state.data.jobs) || []).filter(function (job) {
      return job && job.projectId === state.currentId
    })
    var running = all.filter(function (job) { return job.status === 'running' || job.status === 'stopping' })
    var recent = all.filter(function (job) { return job.status === 'failed' || job.status === 'cancelled' }).sort(function (a, b) {
      return new Date(taskTimeOf(b) || 0) - new Date(taskTimeOf(a) || 0)
    }).slice(0, 5)
    var runningBody = running.length
      ? running.map(runningTaskRow).join('')
      : '<div class="empty">' + DP.t('tasks.empty') + '</div>'
    var recentBody = recent.length
      ? recent.map(recentTaskRow).join('')
      : '<div class="empty">' + DP.t('tasks.recentEmpty') + '</div>'
    return '<div class="episode-wrap">' +
      '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('project.tasks') + '</h2>' +
      '<div class="hint">' + DP.t('tasks.count', { count: running.length }) + '</div></div>' +
      '<div class="actions"><button class="btn small" data-act="tasks-refresh">' + DP.t('tasks.refresh') + '</button></div></div>' +
      runningBody + '</div>' +
      '<div class="panel"><div class="section-title"><strong>' + DP.t('tasks.recentHeading') + '</strong>' +
      '<span class="muted">' + DP.t('tasks.recentCount', { count: recent.length }) + '</span></div>' +
      recentBody + '</div></div>'
  }

  function jobPill(job) {
    var total = Math.max(1, Number(job.progress && job.progress.total) || 1)
    var done = Math.max(0, Number(job.progress && job.progress.done) || 0)
    var percent = Math.min(100, Math.round(done * 100 / total))
    return '<div class="cv-job"><div class="cv-job-top"><strong>' + DP.esc(DP.runtimeText(job.type)) + '</strong><span>' + DP.esc(DP.runtimeText((job.progress && job.progress.label) || DP.t('job.running'))) + ' · ' + done + '/' + total + '</span></div>' +
      '<div class="progress"><span style="width:' + percent + '%"></span></div>' +
      '<button class="btn small" data-act="cancel-job" data-job="' + DP.esc(job.id) + '">' + DP.t('jobPill.cancel') + '</button></div>'
  }

  /** 制作帮助各步骤的完成状态：只读项目现有数据，不新增后端字段。 */
  function guideStepsOf(project) {
    var episodes = project.episodes || []
    var beats = []
    episodes.forEach(function (episode) {
      (episode.beats || []).forEach(function (beat) { beats.push(beat) })
    })
    var portraits = (project.characters || []).filter(function (item) { return item.portraitFile })
    var sceneImages = (project.scenes || []).filter(function (item) { return item.imageFile })
    var frames = beats.filter(function (beat) { return beat.frameFile })
    var videos = beats.filter(function (beat) { return beat.videoFile })
    var audios = beats.filter(function (beat) { return beat.audioFile })
    var finals = episodes.filter(function (episode) { return episode.finalFile })
    return [
      { key: 1, done: project.sourceChars > 0 && Boolean(project.bible) },
      { key: 2, done: episodes.length > 0 },
      { key: 3, done: episodes.length > 0 && episodes.every(function (episode) { return Boolean(episode.story) }) },
      { key: 4, done: episodes.length > 0 && episodes.every(function (episode) { return (episode.beats || []).length > 0 }) },
      { key: 5, done: (project.characters || []).length > 0 && (project.scenes || []).length > 0 },
      { key: 6, done: portraits.length > 0 && sceneImages.length > 0 && frames.length > 0 },
      { key: 7, done: beats.length > 0 && beats.every(function (beat) { return beat.imagePrompt && beat.videoPrompt }) },
      { key: 8, done: beats.length > 0 && videos.length >= beats.length },
      { key: 9, done: audios.length > 0 },
      { key: 10, done: finals.length > 0 }
    ]
  }

  /** 画布右上角「制作帮助」浮层：从小说到成片的分步操作指引与当前进度。 */
  function guidePanelHtml(project) {
    var steps = guideStepsOf(project).map(function (step) {
      return '<div class="cv-guide-step' + (step.done ? ' is-done' : '') + '" data-guide-step="' + step.key + '" data-guide-done="' + (step.done ? 'true' : 'false') + '">' +
        '<span class="cv-guide-index">' + (step.done ? '✓' : step.key) + '</span>' +
        '<div class="cv-guide-copy"><strong class="cv-guide-title">' + DP.esc(DP.t('canvas.guideStep' + step.key + 'Title')) + '</strong>' +
        '<p class="cv-guide-desc">' + DP.esc(DP.t('canvas.guideStep' + step.key + 'Desc')) + '</p></div></div>'
    }).join('')
    return '<aside class="cv-guide" id="cv-guide" role="dialog" aria-label="' + DP.esc(DP.t('canvas.guideTitle')) + '">' +
      '<div class="cv-guide-head"><strong>' + DP.esc(DP.t('canvas.guideTitle')) + '</strong>' +
      '<button type="button" class="cv-guide-close" data-act="toggle-guide" title="' + DP.esc(DP.t('action.cancel')) + '">×</button></div>' +
      '<p class="cv-guide-intro">' + DP.esc(DP.t('canvas.guideIntro')) + '</p>' +
      '<div class="cv-guide-steps">' + steps + '</div>' +
      '<div class="cv-guide-foot">' + DP.esc(DP.t('canvas.guideFoot')) + '</div></aside>'
  }

  function renderProject() {
    var project = DP.projectOf()
    if (!project) return '<div class="page"><div class="panel"><div class="empty">' + DP.t('loading.project') + '</div></div></div>'
    var jobs = (state.detail && state.detail.jobs) || []
    var running = jobs.find(function (job) { return job.status === 'running' })
    var body = state.projectTab === 'episodes'
      ? renderEpisodes(project)
      : state.projectTab === 'prompts'
          ? renderPromptPresets(project)
          : state.projectTab === 'tasks'
              ? renderTasks()
              : state.projectTab === 'embed'
                  ? renderEmbed()
                  : DP.renderCanvas(project)
    var onCanvas = state.projectTab === 'canvas'
    // 右上角停靠区：运行中的任务 + 画布「制作帮助」按钮（帮助在任务右边），帮助面板排在下方不遮挡任务。
    var dock = '<div class="project-dock">' +
      '<div class="project-dock-row">' +
      (running ? jobPill(running) : '') +
      (onCanvas ? '<button type="button" class="cv-guide-toggle' + (state.guideOpen ? ' is-on' : '') + '" data-act="toggle-guide" aria-expanded="' + (state.guideOpen ? 'true' : 'false') + '">' + DP.esc(DP.t('canvas.guideButton')) + '</button>' : '') +
      '</div>' +
      (onCanvas && state.guideOpen ? guidePanelHtml(project) : '') +
      '</div>'
    return '<div class="project-shell">' + projectTop(project) + '<div class="project-body">' + body + dock +
      (state.message ? '<div class="project-toast"><div class="message ' + DP.esc(state.message.kind) + '">' + DP.esc(DP.messageText(state.message)) + '</div></div>' : '') + '</div></div>'
  }

  /** 媒体模型下拉：取值集合来自「设置 → 模型」的目录，自动档为空值。 */
  function mediaModelOptions(kind, current) {
    var catalog = state.mediaModels || {}
    var groups = (catalog.media && catalog.media.groups) || {}
    var list = groups[kind] || []
    var seen = {}
    var options = ['<option value="">' + DP.t('settings.modelAuto') + '</option>']
    list.forEach(function (model) {
      if (!model || !model.id || seen[model.id]) return
      seen[model.id] = true
      options.push('<option value="' + DP.esc(model.id) + '"' + (model.id === current ? ' selected' : '') + '>' + DP.esc(model.id) + '</option>')
    })
    if (current && !seen[current]) {
      options.push('<option value="' + DP.esc(current) + '" selected>' + DP.esc(current + ' ' + DP.t('settings.modelCurrent')) + '</option>')
    }
    return options.join('')
  }

  /** 目录读取中或为空时给出可操作的提示，说明模型从哪里来。 */
  function mediaModelHint() {
    var catalog = state.mediaModels
    if (catalog === null) return DP.t('settings.modelCatalogLoading')
    var groups = (catalog.media && catalog.media.groups) || {}
    var empty = !(groups.image && groups.image.length) && !(groups.video && groups.video.length) && !(groups.audio && groups.audio.length)
    if (catalog.error) return DP.t('settings.modelCatalogHint') + ' · ' + DP.runtimeText(catalog.error)
    return empty ? DP.t('settings.modelCatalogHint') : ''
  }

  /** 默认模型分类：顺序与附件 DramaClaw「默认生成模型」一致，超清用于 MediaKit。 */
  var MODEL_CATEGORIES = [
    { id: 'image', labelKey: 'models.category.image', field: 'imageModel' },
    { id: 'video', labelKey: 'models.category.video', field: 'videoModel' },
    { id: 'audio', labelKey: 'models.category.audio', field: 'ttsModel' },
    { id: 'music', labelKey: 'models.category.music', field: 'musicModel' },
    { id: 'text', labelKey: 'models.category.text', field: 'text' },
    { id: 'vision', labelKey: 'models.category.vision', field: 'vision' },
    { id: 'repair', labelKey: 'models.category.repair', field: 'repair' },
    { id: 'embedding', labelKey: 'models.category.embedding', field: 'embeddingModel' },
    { id: 'enhance', labelKey: 'models.category.enhance', field: 'enhanceModel' },
    { id: 'threeD', labelKey: 'models.category.threeD', field: 'model3dModel' },
    { id: 'other', labelKey: 'models.category.other', field: '' }
  ]

  function textModelRows() {
    var rows = []
    ;((state.models && state.models.providers) || []).forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        rows.push({
          provider: provider.id,
          model: model.id,
          name: model.name || model.id,
          channel: provider.name || provider.id,
          value: provider.id + '|' + model.id
        })
      })
    })
    return rows
  }

  function isVisionModel(row) {
    return /vision|vl|omni|multimodal/i.test(String(row.model || '') + ' ' + String(row.name || ''))
  }

  /** 模型 id 能力归类：与 src/toolbox/models.ts 的 classifyModelId 同序同规则。 */
  function classifyModelId(id) {
    if (/embed|rerank/i.test(id)) return 'embedding'
    if (/upscale|super[-_ ]?res|enhance|martencode|topaz|seedvr|esrgan/i.test(id)) return 'enhance'
    // 3D 生成模型（Hy3D / Hunyuan3D / Tripo / Meshy 等）在图片、视频之前归类，与宿主同序同规则。
    if (/hy3d|hunyuan3d|tripo|meshy|trellis|rodin|sf3d|stable[-_ ]?fast[-_ ]?3d|image[-_ ]?to[-_ ]?3d/i.test(id)) return 'threeD'
    if (/whisper|transcrib|\basr\b/i.test(id)) return 'asr'
    if (/image|dall|flux|seedream|imagen|t2i/i.test(id)) return 'image'
    if (/video|veo|sora|kling|seedance|t2v|i2v/i.test(id)) return 'video'
    if (/music|suno|udio/i.test(id)) return 'music'
    if (/tts|speech|audio/i.test(id)) return 'audio'
    if (/chat|llm|gpt|gemini|claude|deepseek|qwen|glm|kimi|doubao|hunyuan/i.test(id)) {
      return /vision|vl|omni|multimodal|gpt-4o|gemini/i.test(id) ? 'vision' : 'text'
    }
    return 'other'
  }

  function mediaRows(kind) {
    var catalog = state.mediaModels || {}
    var groups = (catalog.media && catalog.media.groups) || {}
    return (groups[kind] || []).map(function (option) {
      // 目录给出的细节（提供商、渠道、徽标、依据、模态、上下文）原样保留，只补缺省值。
      return Object.assign({}, option, {
        provider: option.provider || '',
        model: option.id,
        name: option.name || option.id,
        channel: option.channel || DP.t('models.mediaChannel'),
        value: option.id
      })
    })
  }

  function enhanceRows() {
    // 超清完全以宿主模型目录为准：目录里配置了 MediaKit 等超清模型才会列出。
    return mediaRows('enhance')
  }

  function rowsForCategory(category) {
    if (category.id === 'image') return mediaRows('image')
    if (category.id === 'video') return mediaRows('video')
    // 字幕识别（asr）归音频分类展示，不单独设页签。
    if (category.id === 'audio') return mediaRows('audio').concat(mediaRows('asr'))
    if (category.id === 'music') return mediaRows('music')
    // 文本 / 视觉理解 / 分镜修复都来自同一份聊天模型清单：先剔除图像、视频等媒体模型，
    // 再按视觉能力分流，避免文本页签里混进图像模型。
    if (category.id === 'text') return chatModelRows().filter(function (row) { return !isVisionModel(row) })
    if (category.id === 'repair') return chatModelRows().filter(function (row) { return !isVisionModel(row) })
    if (category.id === 'vision') {
      var vision = chatModelRows().filter(isVisionModel)
      return vision.length > 0 ? vision : mediaRows('vision')
    }
    if (category.id === 'embedding') return mediaRows('embedding')
    if (category.id === 'enhance') return enhanceRows()
    if (category.id === 'threeD') return mediaRows('threeD')
    // 「其它」只展示目录里没有分类的模型，不持久化、不设默认。
    if (category.id === 'other') return mediaRows('other')
    return []
  }

  /**
   * 聊天模型行：与 src/toolbox/models.ts 的 classifyModelId 同一套 id 归类规则，
   * 只保留文本类（text / vision）的模型。
   */
  function chatModelRows() {
    return textModelRows().filter(function (row) {
      var kind = classifyModelId(String(row.model || '') + ' ' + String(row.name || ''))
      return kind === 'text' || kind === 'vision'
    })
  }

  function defaultOfCategory(category, settings) {
    if (category.id === 'text') {
      var text = settings.textSelection
      return text ? { provider: text.provider, model: text.model, value: text.provider + '|' + text.model } : null
    }
    if (category.id === 'vision') {
      var vision = settings.visionSelection
      return vision && vision.model ? { provider: vision.provider || '', model: vision.model, value: (vision.provider || '') + '|' + vision.model } : null
    }
    if (category.id === 'repair') {
      var repair = settings.repairSelection
      return repair && repair.model ? { provider: repair.provider || '', model: repair.model, value: (repair.provider || '') + '|' + repair.model } : null
    }
    if (!category.field) return null
    var value = settings[category.field]
    return value ? { provider: '', model: String(value), value: String(value) } : null
  }

  function sameModel(category, row, current) {
    if (!current) return false
    if (category.id === 'text' || category.id === 'vision' || category.id === 'repair') {
      return row.provider === current.provider && row.model === current.model
    }
    return row.model === current.model
  }

  /** 全局（宿主/平台）分类默认：创作字段为空时继承它，插件只读不改写全局。 */
  function inheritedDefaultOf(category, data) {
    var map = (data && data.modelDefaults) || {}
    var row = map[category.id] || {}
    return {
      model: typeof row.model === 'string' ? row.model : '',
      provider: typeof row.provider === 'string' ? row.provider : '',
      source: typeof row.source === 'string' ? row.source : '',
      inheritable: row.inheritable === true
    }
  }

  /** 继承提示的展示名：文本类带渠道，媒体类只有模型 id。 */
  function inheritedLabel(inherited) {
    return inherited.provider ? inherited.provider + ' / ' + inherited.model : inherited.model
  }

  /** 当前分类的继承状态说明：创作默认 / 继承全局 / 全局也没有 / 该分类无全局默认。 */
  function inheritTextOf(category, current, inherited) {
    if (current) return DP.t('models.ownDefault', { model: current.model })
    if (inherited.model) return DP.t('models.inheritGlobal', { model: inheritedLabel(inherited) })
    if (inherited.inheritable) return DP.t('models.inheritNoGlobal')
    return DP.t('models.inheritUnsupported')
  }

  function modelRowHtml(category, row, current, inherited) {
    var isDefault = sameModel(category, row, current)
    // 创作未设置时，与全局默认同名的行标出「全局默认」，避免看起来像系统预置。
    var isInherited = !current && inherited.model !== '' && sameModel(category, row, { provider: inherited.provider, model: inherited.model })
    var action = ''
    if (isDefault) action = '<span class="model-badge">' + DP.t('models.defaultBadge') + '</span>'
    else if (category.field) action = (isInherited ? '<span class="model-badge is-inherited">' + DP.t('models.inheritBadge') + '</span>' : '') + '<button class="btn small" data-act="set-default-model" data-category="' + category.id + '" data-provider="' + DP.esc(row.provider) + '" data-model="' + DP.esc(row.model) + '">' + DP.t('models.setDefault') + '</button>'
    else action = '<span class="hint">' + DP.t('models.noDefaultForCategory') + '</span>'
    return '<div class="model-row' + (isDefault ? ' is-default' : '') + '">' +
      '<div class="model-main"><strong>' + DP.esc(row.name) + '</strong><span class="model-channel">' + DP.esc(row.channel) + '</span></div>' + action + '</div>'
  }

  /** 分类默认模型：每类一个默认，超清单独归类，其它分类不设默认。 */
  function modelDefaultsPanel(data, settings) {
    var activeId = state.settingsModelTab || 'image'
    var category = MODEL_CATEGORIES.filter(function (item) { return item.id === activeId })[0] || MODEL_CATEGORIES[0]
    var current = defaultOfCategory(category, settings)
    var inherited = inheritedDefaultOf(category, data)
    var rows = rowsForCategory(category)
    if (current) {
      var covered = rows.some(function (row) { return sameModel(category, row, current) })
      if (!covered) {
        rows = [{
          provider: current.provider,
          model: current.model,
          name: current.model,
          channel: DP.t('models.savedCustom'),
          value: current.value
        }].concat(rows)
      }
    }
    var tabs = MODEL_CATEGORIES.map(function (item) {
      var hasDefault = Boolean(defaultOfCategory(item, settings))
      return '<button type="button" class="' + (item.id === category.id ? 'active' : '') + '" data-act="settings-model-tab" data-tab="' + item.id + '">' +
        DP.t(item.labelKey) + (hasDefault ? ' ✓' : '') + '</button>'
    }).join('')
    var needsMedia = ['image', 'video', 'audio', 'music', 'embedding', 'other', 'enhance', 'threeD'].indexOf(category.id) >= 0
    var hint = needsMedia ? mediaModelHint() : ''
    var emptyKey = category.id === 'enhance' ? 'models.enhanceEmpty' : 'models.empty'
    var body = rows.length === 0
      ? '<div class="empty">' + DP.t(emptyKey) + '</div>'
      : rows.map(function (row) { return modelRowHtml(category, row, current, inherited) }).join('')
    var restore = category.field && current
      ? '<button class="btn small" data-act="restore-inherit-model" data-category="' + category.id + '">' + DP.t('models.restoreInherit') + '</button>'
      : ''
    // 两层语义：创作默认写在插件设置里，留空时按分类继承宿主/平台的全局默认。
    var inheritLine = '<div class="model-inherit" style="display:flex;gap:8px;align-items:center;margin-bottom:8px">' +
      '<span class="hint">' + DP.esc(inheritTextOf(category, current, inherited)) + '</span>' + restore + '</div>'
    var dimension = ''
    if (category.id === 'embedding') {
      dimension = '<div class="field"><label>' + DP.t('models.dimension') + '</label>' +
        '<input id="set-embedding-dimension" type="number" min="1" max="8192" value="' + (settings.embeddingDimension > 0 ? DP.esc(settings.embeddingDimension) : '') + '" placeholder="1536" />' +
        '<div class="hint">' + DP.t('models.dimensionHint') + '</div></div>'
    }
    return '<div class="panel"><h2>' + DP.t('models.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('models.hint') + '</div>' +
      (hint ? '<div class="hint" style="margin-bottom:8px">' + DP.esc(hint) + '</div>' : '') +
      '<div class="model-tabs">' + tabs + '</div>' + inheritLine + dimension +
      '<div class="model-list">' + body + '</div></div>'
  }

  /** 设置页左侧目录：目录与同步并入影视生产设置，资产单独一区。 */
  var SETTINGS_SECTIONS = [
    { id: 'production', titleKey: 'settings.section.production' },
    { id: 'models', titleKey: 'models.heading' },
    { id: 'assets', titleKey: 'assetChannel.heading' }
  ]

  /** 旧分区 id 归到新分区，避免升级后停在不存在的页签上。 */
  var SETTINGS_SECTION_ALIASES = { directory: 'production', gateway: 'models', mediakit: 'models', assetChannel: 'assets', tos: 'assets' }

  /**
   * 设置 → 资产：只留 IPv6 直连与 AWBotDSH 数字资产管理两个开关（默认都开）。
   * 对象存储（阿里云 / 腾讯云 / 火山 TOS）的桶与密钥不再在这里配置。
   */
  function assetChannelPanel(channel) {
    // 两个开关只存在面板状态里：重绘不丢用户刚勾掉的选择。
    var options = state.assetOptions || {}
    var ipv6 = options.ipv6 !== false
    var platform = options.platform !== false
    var none = !ipv6 && !platform
    var platformReady = channel.ready === true
    var channelName = channel.channel === 'platform'
      ? DP.t('assetChannel.sourcePlatform')
      : channel.channel === 'local'
        ? DP.t('assetChannel.sourceIpv6')
        : (channel.channel ? String(channel.channel) : DP.t('assetChannel.sourceUnknown'))
    var status = (platformReady ? '<span class="asset-status-dot ready"></span>' : '<span class="asset-status-dot"></span>') +
      (platformReady
        ? DP.t('assetChannel.statusReady', { source: DP.esc(channelName) })
        : DP.t('assetChannel.statusNotReady', { detail: DP.esc(DP.runtimeText(channel.detail || DP.t('assetChannel.notConfigured'))) }))
    var test = state.assetTestResult
    var testLine = test
      ? '<div class="hint' + (test.ok === false ? ' message error' : '') + '" data-asset-test>' +
        (test.ok === null ? DP.t('assetChannel.testing') : DP.esc(test.text || '')) + '</div>'
      : ''
    return '<div class="panel"><h2>' + DP.t('assetChannel.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('assetChannel.hint') + '</div>' +
      '<div class="form">' +
      '<label class="field"><span style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="set-asset-ipv6" data-asset-option="ipv6"' + (ipv6 ? ' checked' : '') + ' />' + DP.t('assetChannel.ipv6') + '</span>' +
      '<div class="hint">' + DP.t('assetChannel.ipv6Hint') + '</div></label>' +
      '<label class="field"><span style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="set-asset-platform" data-asset-option="platform"' + (platform ? ' checked' : '') + ' />' + DP.t('assetChannel.platform') + '</span>' +
      '<div class="hint">' + DP.t('assetChannel.platformHint') + '</div></label>' +
      (platform && !platformReady ? '<div class="hint message error" data-asset-platform-hint>' + DP.t('assetChannel.platformNotConfigured') + '</div>' : '') +
      '<div class="hint" data-asset-status>' + status + '</div>' + testLine +
      '<div class="field" data-asset-ipv6-field' + (ipv6 ? '' : ' hidden') + '><label>' + DP.t('assetChannel.publicUrl') + '</label>' +
      '<input id="set-asset-public" value="' + DP.esc(typeof state.assetPublicDraft === 'string' ? state.assetPublicDraft : (channel.publicBaseUrl || '')) + '" placeholder="http://[240e::1]:3080" />' +
      '<div class="hint">' + DP.t('assetChannel.publicUrlHint') + '</div></div>' +
      '<div class="hint" data-asset-none' + (none ? '' : ' hidden') + '>' + DP.t('assetChannel.atLeastOne') + '</div>' +
      '<div class="actions"><button class="btn primary" data-act="save-asset-channel"' + (none ? ' disabled' : '') + '>' + DP.t('assetChannel.save') + '</button>' +
      '<button class="btn" data-act="test-asset-channel">' + DP.t('assetChannel.test') + '</button></div>' +
      '</div></div>'
  }

  function renderSettings() {
    var data = state.data || {}
    var settings = data.settings || {}
    var channel = data.assetChannel || {}
    var appearance = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'follow'
    DP.loadMediaModels(false)
    var media = data.media || { available: false, detail: DP.t('runtime.error.mediaNotConnected') }
    var panelsHtml = '<div class="panel"><h2>' + DP.t('settings.heading') + '</h2><div class="form">' +
      '<div class="field"><label>' + DP.t('settings.appearance') + '</label><select id="set-appearance">' + ['follow', 'light', 'dark'].map(function (value) {
        return '<option value="' + value + '"' + (appearance === value ? ' selected' : '') + '>' + DP.t('appearance.' + value) + '</option>'
      }).join('') + '</select><div class="hint">' + DP.t('settings.appearanceHint') + '</div></div>' +
      '<div class="field"><label>' + DP.t('settings.aspect') + '</label><select id="set-aspect">' + ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].map(function (value) {
        return '<option value="' + value + '"' + (settings.aspectRatio === value ? ' selected' : '') + '>' + value + '</option>'
      }).join('') + '</select></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('settings.episodes') + '</label><input id="set-episodes" type="number" min="1" max="200" value="' + DP.esc(settings.targetEpisodes || 12) + '" /></div>' +
      '<div class="field"><label>' + DP.t('settings.beats') + '</label><input id="set-beats" type="number" min="4" max="80" value="' + DP.esc(settings.targetBeats || 18) + '" /></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('settings.ttsVoice') + '</label><input id="set-tts-voice" value="' + DP.esc(settings.ttsVoice || 'alloy') + '" /></div>' +
      '<div class="field"><label>' + DP.t('settings.mediaConcurrency') + '</label><input id="set-media-concurrency" type="number" min="1" max="8" value="' + DP.esc(settings.mediaConcurrency || 2) + '" /></div></div>' +
      '<div class="field"><label>' + DP.t('settings.embed') + '</label><input id="set-embed" value="' + DP.esc(settings.embedUrl || '') + '" placeholder="' + DP.esc(DP.t('settings.embedPlaceholder')) + '" /><div class="hint">' + DP.t('settings.embedHint') + '</div></div>' +
      '<div class="section-title"><strong>' + DP.t('auto.title') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('settings.aipddcutDirHint') + '</div>' +
      '<div class="field"><label>' + DP.t('settings.aipddcutDir') + '</label>' +
      '<div class="dp-dir-pick-row"><input id="set-aipddcut-dir" value="' + DP.esc(settings.aipddcutDir || '') + '" placeholder="' + DP.esc(DP.t('settings.aipddcutDirPlaceholder')) + '" />' +
      '<button type="button" class="btn" data-act="pick-aipddcut-dir">' + DP.t('jy.pickFolder') + '</button></div></div>' +
      '<div class="section-title"><strong>' + DP.t('settings.section.directory') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('settings.directoryHint') + '</div>' +
      '<div class="field"><label>' + DP.t('settings.workspace') + '</label><input id="set-workspace" value="' + DP.esc(settings.workspaceDir || data.workspaceDir || '') + '" /></div>' +
      '<div class="section-title"><strong>' + DP.t('settings.artifactSync') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('settings.artifactSyncHint') + '</div>' +
      '<div class="row3">' +
      ['project', 'local', 'cloud'].map(function (key) {
        var on = !settings.artifactSync || settings.artifactSync[key] !== false
        return '<label class="field"><span style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="set-sync-' + key + '"' + (on ? ' checked' : '') + ' />' + DP.t('settings.artifactSync.' + key) + '</span></label>'
      }).join('') + '</div>' +
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>' +
      modelDefaultsPanel(data, settings) +
      assetChannelPanel(channel) + '</div>'

    var panels = panelsHtml.split('<div class="panel">').slice(1).map(function (chunk) {
      return '<div class="panel">' + chunk
    })
    var activeId = SETTINGS_SECTION_ALIASES[state.settingsSection] || state.settingsSection || 'production'
    var activeAt = 0
    for (var i = 0; i < SETTINGS_SECTIONS.length; i += 1) {
      if (SETTINGS_SECTIONS[i].id === activeId) activeAt = i
    }
    var nav = SETTINGS_SECTIONS.map(function (section, index) {
      return '<button type="button" class="' + (index === activeAt ? 'active' : '') + '" data-act="settings-section" data-section="' + section.id + '">' +
        DP.t(section.titleKey) + '</button>'
    }).join('')
    return '<div class="settings-shell"><nav class="settings-nav">' + nav + '</nav>' +
      '<div class="settings-body">' + (panels[activeAt] || '') + '</div></div>'
  }

  /**
   * 3D 导演台：只提供项目选择与打开入口，真正的编辑在父窗口的全屏 StageEditor。
   * 白模视频的导入、预览与删除统一在画布「白模素材」节点（资产库）里处理，这里不重复。
   */
  function renderPro3d() {
    var panel = state.pro3d
    var projects = (state.data && state.data.projects) || []
    var options = projects.map(function (project) {
      return '<option value="' + DP.esc(project.id) + '"' + (project.id === panel.projectId ? ' selected' : '') + '>' +
        DP.esc(project.title || project.id) + ' · ' + DP.esc(project.id) + '</option>'
    }).join('')
    var selected = null
    projects.forEach(function (project) { if (project.id === panel.projectId) selected = project })
    var hasProject = Boolean(panel.projectId)
    var hasContent = selected
      ? Boolean((selected.episodes || []).length || Number(selected.beats || 0) || Number(selected.sourceChars || 0))
      : false

    var projectPanel = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('pro3d.projectHeading') + '</h2>' +
      '<div class="hint">' + DP.t('pro3d.projectHint') + '</div></div></div>' +
      (projects.length === 0
        ? '<div class="empty">' + DP.t('pro3d.noProjects') + '</div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn" data-act="nav" data-view="projects">' + DP.t('pro3d.gotoProjects') + '</button></div>'
        : '<div class="form"><div class="field"><label>' + DP.t('pro3d.projectLabel') + '</label>' +
          '<select id="pro3d-project" data-pro3d-project>' + options + '</select></div></div>') +
      '</div>'

    // 导演台入口与能力说明，实际编辑在父窗口的全屏导演台。
    var capabilities = ['pro3d.capShot', 'pro3d.capCharacter', 'pro3d.capCamera', 'pro3d.capTimeline', 'pro3d.capViewport', 'pro3d.capPlace', 'pro3d.capExport']
      .map(function (key) { return '<li>' + DP.t(key) + '</li>' })
      .join('')
    var currentName = selected ? (selected.title || selected.id) : panel.projectId
    var stagePanel = '<div class="panel" id="pro3d-panel-stage"><div class="toolbar"><div><h2>' + DP.t('pro3d.stageHeading') + '</h2>' +
      '<div class="hint">' + DP.t('pro3d.stageHint') + '</div></div></div>' +
      (projects.length === 0
        ? '<div class="empty">' + DP.t('pro3d.noProjects') + '</div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn" data-act="nav" data-view="projects">' + DP.t('pro3d.gotoProjects') + '</button></div>'
        : !hasProject
          ? '<div class="empty">' + DP.t('pro3d.stageNoProject') + '</div>'
          : '<div class="kv"><div class="k">' + DP.t('pro3d.currentProject') + '</div><div>' + DP.esc(currentName) + '</div></div>' +
            (!hasContent ? '<div class="hint" style="margin-top:10px">' + DP.t('pro3d.stageEmptyProject') + '</div>' : '') +
            '<ul class="pro3d-capabilities">' + capabilities + '</ul>' +
            '<div class="actions">' +
            '<button class="btn primary" data-act="open-stage">' + DP.t('pro3d.stageOpen') + '</button></div>' +
            '<div class="hint" style="margin-top:10px">' + DP.t('pro3d.stageStandalone') + '</div>') +
      '</div>'

    return '<div class="episode-wrap">' + projectPanel + stagePanel + '</div>'
  }

  /** 运行环境的一行：名称 + 状态标签（就绪 / 不可用）+ 可选细节。 */
  function garmentEnvRow(labelKey, ready, detail) {
    var kind = ready ? 'ready' : 'missing'
    return '<div class="garment-env-row" data-env-state="' + kind + '">' +
      '<div class="garment-env-label">' + DP.t(labelKey) + '</div>' +
      '<span class="garment-env-status ' + kind + '">' + DP.t(ready ? 'garment.envReady' : 'garment.envMissing') + '</span>' +
      '<div class="garment-env-detail">' + (detail ? DP.esc(detail) : '') + '</div>' +
      '</div>'
  }

  /** 3D 服装设计「内置引擎」面板：三项状态（版型引擎 / 3D 试衣视口 / 布料模拟）+ 重新检测。 */
  function garmentEnvPanel() {
    var garment = state.garment
    var env = garment.env
    var head = '<div class="toolbar"><div><h2>' + DP.t('garment.envHeading') + '</h2>' +
      '<div class="hint">' + DP.t('garment.envIntro') + '</div></div>' +
      '<div class="actions">' +
      '<button class="btn small" data-act="garment-env-refresh"' + (garment.envLoading ? ' disabled aria-busy="true"' : '') + '>' + DP.t('garment.envRefresh') + '</button>' +
      '</div></div>'
    if (garment.envLoading && !env) {
      return '<div class="panel" id="garment-panel-env">' + head +
        '<div class="hint" data-garment-env-checking>' + DP.t('garment.envChecking') + '</div></div>'
    }
    if (garment.envError) {
      return '<div class="panel" id="garment-panel-env">' + head +
        '<div class="message error" data-garment-env-error>' + DP.esc(DP.t('garment.envError', { error: garment.envError })) + '</div></div>'
    }
    if (!env) {
      return '<div class="panel" id="garment-panel-env">' + head +
        '<div class="hint" data-garment-env-checking>' + DP.t('garment.envChecking') + '</div></div>'
    }
    var ready = env.ready === true
    var detail = env.detail ? String(env.detail) : ''
    return '<div class="panel" id="garment-panel-env">' + head +
      '<div class="garment-env-list">' +
      garmentEnvRow('garment.envEngine', env.engineReady === true, detail) +
      garmentEnvRow('garment.envViewport', env.viewportReady === true, detail) +
      garmentEnvRow('garment.envSimulation', env.simulationReady === true, detail) +
      '</div>' +
      (ready
        ? '<div class="hint" data-garment-env-ready>' + DP.t('garment.envAllReady') + '</div>'
        : '<div class="hint garment-env-hint" data-garment-hint="engine">' + DP.t('garment.envHintEngine') + '</div>') +
      (garment.envLoading ? '<div class="hint" data-garment-env-checking>' + DP.t('garment.envChecking') + '</div>' : '') +
      '</div>'
  }

  /** 「本项目已有款式」：列表 + 新建款式按钮，空时给出空态而不是空白。 */
  function garmentRecentPanel(hasProject) {
    var garment = state.garment
    var styles = garment.styles || []
    var body = ''
    if (!hasProject) body = '<div class="empty">' + DP.t('garment.stageNoProject') + '</div>'
    else if (garment.stylesError) body = '<div class="message error" data-garment-list-error>' + DP.esc(DP.t('garment.listError', { error: garment.stylesError })) + '</div>'
    else if (garment.stylesLoading && styles.length === 0) body = '<div class="hint" data-garment-styles-loading>' + DP.t('garment.stylesLoading') + '</div>'
    else if (styles.length === 0) body = '<div class="empty">' + DP.t('garment.recentEmpty') + '</div>'
    else body = '<ul class="garment-style-list">' + styles.map(function (style) {
      var title = style && (style.title || style.id) ? String(style.title || style.id) : ''
      var updated = style && style.updatedAt ? DP.fmtDate(style.updatedAt) : ''
      return '<li class="garment-style-item" data-garment-id="' + DP.esc(style && style.id ? style.id : '') + '">' +
        '<strong>' + DP.esc(title) + '</strong>' +
        (updated ? '<span class="muted">' + DP.esc(updated) + '</span>' : '') +
        '</li>'
    }).join('') + '</ul>'
    return '<div class="panel" id="garment-panel-recent"><div class="toolbar"><div><h2>' + DP.t('garment.recentHeading') + '</h2></div>' +
      '<div class="actions">' +
      (hasProject
        ? '<button class="btn small primary" data-act="garment-create"' + (garment.busy ? ' disabled aria-busy="true"' : '') + '>' + DP.t('garment.new') + '</button>'
        : '') +
      '</div></div>' + body + '</div>'
  }

  /**
   * 3D 服装设计入口：项目选择、能力说明、运行环境与实际打开入口。
   * 设计、3D 试衣、模拟与导出在内置引擎中完成（无需外部软件），本页负责入口与状态透明。
   */
  function renderGarment() {
    var garment = state.garment
    var projects = (state.data && state.data.projects) || []
    var options = projects.map(function (project) {
      return '<option value="' + DP.esc(project.id) + '"' + (project.id === garment.projectId ? ' selected' : '') + '>' +
        DP.esc(project.title || project.id) + ' · ' + DP.esc(project.id) + '</option>'
    }).join('')
    var selected = null
    projects.forEach(function (project) { if (project.id === garment.projectId) selected = project })
    var hasProject = Boolean(garment.projectId)
    var hasContent = selected
      ? Boolean((selected.episodes || []).length || Number(selected.beats || 0) || Number(selected.sourceChars || 0))
      : false

    var projectPanel = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('garment.projectHeading') + '</h2>' +
      '<div class="hint">' + DP.t('garment.projectHint') + '</div></div></div>' +
      (projects.length === 0
        ? '<div class="empty">' + DP.t('garment.noProjects') + '</div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn" data-act="nav" data-view="projects">' + DP.t('garment.gotoProjects') + '</button></div>'
        : '<div class="form"><div class="field"><label>' + DP.t('garment.projectLabel') + '</label>' +
          '<select id="garment-project" data-garment-project>' + options + '</select></div></div>') +
      '</div>'

    var capabilities = ['garment.capPattern', 'garment.capSewing', 'garment.capFabric', 'garment.capGrade',
      'garment.capSimulation', 'garment.capExport', 'garment.capGenerate3d', 'garment.capMarker']
      .map(function (key) { return '<li>' + DP.t(key) + '</li>' })
      .join('')
    var currentName = selected ? (selected.title || selected.id) : garment.projectId
    var mainPanel = '<div class="panel" id="garment-panel-main"><div class="toolbar"><div><h2>' + DP.t('garment.heading') + '</h2>' +
      '<div class="hint">' + DP.t('garment.hint') + '</div></div></div>' +
      (projects.length === 0
        ? '<div class="empty">' + DP.t('garment.noProjects') + '</div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn" data-act="nav" data-view="projects">' + DP.t('garment.gotoProjects') + '</button></div>'
        : !hasProject
          ? '<div class="empty">' + DP.t('garment.stageNoProject') + '</div>'
          : '<div class="kv"><div class="k">' + DP.t('garment.currentProject') + '</div><div>' + DP.esc(currentName) + '</div></div>' +
            (!hasContent ? '<div class="hint" style="margin-top:10px">' + DP.t('garment.stageEmptyProject') + '</div>' : '') +
            '<ul class="pro3d-capabilities garment-capabilities">' + capabilities + '</ul>' +
            '<div class="actions">' +
            '<button class="btn primary" data-act="open-stage-garment"' + (garment.busy ? ' disabled aria-busy="true"' : '') + '>' + DP.t('garment.open') + '</button></div>') +
      '</div>'

    return '<div class="episode-wrap garment-wrap">' + projectPanel + mainPanel + garmentEnvPanel() + garmentRecentPanel(hasProject) + '</div>'
  }

  function renderImport() {
    return '<div class="modal-mask" data-act="close-import"><div class="modal" data-no-close="true"><h2>' + DP.t('import.heading') + '</h2>' +
      '<div class="hint">' + DP.t('import.hint') + '</div>' +
      '<div class="form"><div class="field"><label>' + DP.t('import.file') + '</label><input id="import-file" type="file" accept=".txt,.md,text/plain,text/markdown" /></div>' +
      '<div class="field"><label>' + DP.t('import.source') + '</label><textarea id="import-source" class="tall" placeholder="' + DP.esc(DP.t('import.sourcePlaceholder')) + '"></textarea></div>' +
      '<div class="actions"><button class="btn primary" data-act="import-parse">' + DP.t('import.parse') + '</button>' +
      '<button class="btn" data-act="import-save">' + DP.t('import.save') + '</button><button class="btn" data-act="close-import">' + DP.t('action.cancel') + '</button></div></div></div></div>'
  }

  /**
   * 在画布节点产物/缩略图旁挂「在 AI 图像创作中打开」。
   *
   * 节点体由 canvas.js 与扩展节点渲染，本文件只做渲染后的统一装饰：
   * 读取 `/drama-media/<project>/<relative>` 形式的图片地址，按钮通过
   * data-act="open-image-editor" 交给 events.js 写入入口上下文再打开编辑器。
   * 找不到项目、不是画布标签或已装饰过时直接跳过。
   */
  function decorateCanvasImageEntries() {
    if (!state.currentId || state.projectTab !== 'canvas') return
    var root = document.getElementById('cv-root')
    if (!root) return
    // 只装饰「图片」节点的缩略图网格与「分镜板」的首帧卡片；其它节点布局
    // 各异，套一层缩略图容器可能改变它们的尺寸，保持原样。
    var images = root.querySelectorAll('.cv-image-preview > img, .cv-card-thumb > img')
    var mediaPrefix = '/drama-media/'
    var label = DP.t('canvas.openInImageEditor')
    var hint = DP.t('canvas.openInImageEditorHint')
    Array.prototype.forEach.call(images, function (img) {
      if (img.getAttribute('data-editor-entry') === '1') return
      var src = img.getAttribute('src') || ''
      if (src.indexOf(mediaPrefix) !== 0) return
      var rest = src.slice(mediaPrefix.length)
      var slash = rest.indexOf('/')
      if (slash <= 0 || slash >= rest.length - 1) return
      var projectId = ''
      var relative = ''
      try {
        projectId = decodeURIComponent(rest.slice(0, slash))
        relative = rest.slice(slash + 1).split('/').filter(Boolean)
          .map(function (part) { return decodeURIComponent(part) }).join('/')
      } catch (error) {
        return
      }
      if (!projectId || !relative) return
      var holder = document.createElement('span')
      holder.className = 'cv-ie-thumb'
      holder.style.cssText = 'position:relative;display:block;width:100%;height:100%;min-width:0;min-height:0'
      var parent = img.parentNode
      if (!parent) return
      parent.insertBefore(holder, img)
      holder.appendChild(img)
      img.setAttribute('data-editor-entry', '1')
      var button = document.createElement('button')
      button.type = 'button'
      button.className = 'btn small cv-ie-open'
      button.setAttribute('data-act', 'open-image-editor')
      button.setAttribute('data-project', projectId)
      button.setAttribute('data-relative', relative)
      button.setAttribute('title', hint)
      button.setAttribute('aria-label', hint)
      button.style.cssText = 'position:absolute;right:4px;bottom:4px;z-index:2;display:inline-flex;align-items:center;' +
        'gap:4px;padding:2px 6px;font-size:11px;line-height:1.4;border:1px solid rgba(255,255,255,.35);' +
        'border-radius:6px;background:rgba(0,0,0,.62);color:#fff;cursor:pointer'
      button.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
        'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M4 20h4l10-10-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg><span>' + DP.esc(label) + '</span>'
      holder.appendChild(button)
    })
  }

  function render() {
    if (!state.data) {
      DP.app.innerHTML = '<div class="page"><div class="panel"><div class="empty">' + DP.t('loading.app') + '</div></div></div>'
      return
    }
    var html
    if (state.view === 'settings') html = page(renderSettings())
    // 「AI 剪映自动化」是整屏剪映风格界面（草稿管理 / 剪辑 / 模板），自带顶栏，不套通用页壳。
    else if (state.view === 'aipddcut-ai') html = renderAipddCutAi()
    else if (state.view === 'pro3d') html = page(renderPro3d())
    else if (state.view === 'garment') html = page(renderGarment())
    else if (state.currentId) html = renderProject()
    else if (state.view === 'projects') html = page(renderProjects())
    else html = page(renderHome())
    DP.app.innerHTML = html + (state.importOpen ? renderImport() : '')
    // 工作区视图（如视频剪辑）自己管理根节点内的事件；每次重绘后重新挂载。
    var viewRoot = document.getElementById('sc-view-root')
    if (viewRoot && typeof DP.renderView === 'function') DP.renderView(viewRoot, 'editor')
    if (state.currentId && state.projectTab === 'canvas' && state.view !== 'settings') {
      setTimeout(function () {
        DP.renderCanvasAfter()
        decorateCanvasImageEntries()
      }, 0)
      // 配置层在 #app 之外，主渲染只通知它按当前选中项增量刷新。
      DP.renderConfig(state.detail)
    } else if (DP.hideConfig) {
      DP.hideConfig()
    }
  }

  DP.render = render
  DP.decorateImageEditorEntries = decorateCanvasImageEntries
  DP.pageTop = pageTop
  DP.renderImport = renderImport
  DP.renderSettings = renderSettings
  DP.renderProjects = renderProjects
  DP.renderEpisodes = renderEpisodes
})()
