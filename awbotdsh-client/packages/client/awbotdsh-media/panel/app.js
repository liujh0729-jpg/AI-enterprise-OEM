(function () {
  'use strict'

  var DP = window.DramaPanel
  var state = DP.state
  // Keep generated dialogue punctuation unchanged across UI locales.
  var SPEAKER_SEPARATOR = String.fromCharCode(0xFF1A)

  function pageTop() {
    var inSettings = state.view === 'settings'
    return '<div class="topbar"><div class="brand"><div class="logo">✦</div><div class="title"><h1>' + DP.t('app.name') + '</h1>' +
      '<p>' + DP.t(inSettings ? 'settings.title' : 'app.subtitle') + '</p></div></div>' +
      '<div class="nav">' +
      (state.view !== 'home' ? '<button class="btn small" data-act="nav" data-view="home">← ' + DP.t('nav.home') + '</button>' : '') +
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

  function renderHome() {
    var cards = [
      { tag: 'home.toolsTag', title: 'home.toolsTitle', desc: 'home.toolsDesc', action: 'open-tools' },
      { tag: 'home.canvasTag', title: 'home.canvasTitle', desc: 'home.canvasDesc', action: 'open-canvas' },
      { tag: 'home.autoTag', title: 'home.autoTitle', desc: 'home.autoDesc', action: 'open-vectcut-ai' },
      { tag: 'home.imageEditorTag', title: 'home.imageEditorTitle', desc: 'home.imageEditorDesc', action: 'open-image-editor' },
      { tag: 'home.pro3dTag', title: 'home.pro3dTitle', desc: 'home.pro3dDesc', action: 'open-pro3d' },
      // ComfyUI 依赖本机服务与可选安装，放在最后一张卡，避免挡住开箱即用的入口。
      { tag: 'home.comfyuiTag', title: 'home.comfyuiTitle', desc: 'home.comfyuiDesc', action: 'open-comfyui' }
    ]
    return '<section class="hero"><h2>' + DP.t('home.title') + '</h2><p>' + DP.t('app.intro') + '</p></section>' +
      '<h3 class="section-title">' + DP.t('home.entry') + '</h3>' +
      '<div class="feature-grid">' + cards.map(function (card) {
        return '<article class="feature-card">' +
          '<div class="tagline">' + DP.t(card.tag) + '</div>' +
          '<h3>' + DP.t(card.title) + '</h3>' +
          '<p>' + DP.t(card.desc) + '</p>' +
          '<div class="actions"><button class="btn primary" data-act="' + card.action + '">' + DP.t('home.open') + '</button></div>' +
          '</article>'
      }).join('') + '</div>'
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
    return '<article class="vcai-card" style="--vcai-accent:' + DP.esc(card.accent || '#2f3b52') + '">' +
      '<div class="vcai-cover">' + badge +
      '<span>' + DP.esc(card.category) + '</span><strong>' + DP.esc(card.name) + '</strong>' +
      '<small>' + DP.esc(card.aspect || '') + ' · ' + DP.esc(card.duration || 30) + 's</small></div>' +
      '<div class="vcai-card-body">' + (card.tagline ? '<div class="hint">' + DP.esc(card.tagline) + '</div>' : '') +
      '<p>' + DP.esc(card.description) + '</p>' + structure + placeholders +
      '<div class="actions">' + actions + '</div></div></article>'
  }

  function renderVectcutAi() {
    var auto = state.automation
    var library = auto.library || { drafts: [], presets: [], templates: [], customTemplates: [] }
    // 默认落在创作表单（填写主题/素材即可生成）；模板库与预设库、草稿库是同级页签。
    var tab = auto.tab || 'create'
    var tabs = [
      ['create', 'vc.tab.create', 0],
      ['library', 'vc.tab.library', vcLibraryCards(library).length],
      ['presets', 'vc.tab.presets', (library.presets || []).length],
      ['drafts', 'vc.tab.drafts', (library.drafts || []).length]
    ]
    var head = '<section class="vcai-hero"><div><h2>' + DP.t('auto.title') + '</h2>' +
      '<p>' + DP.t('vc.heroHint') + '</p></div><div class="vcai-hero-actions"><div class="vcai-tabs">' +
      tabs.map(function (item) {
        return '<button class="vcai-tab ' + (tab === item[0] ? 'active' : '') + '" data-act="vc-tab" data-tab="' + item[0] + '">' +
          DP.t(item[1]) + (item[2] === 0 ? '' : ' (' + item[2] + ')') + '</button>'
      }).join('') + '</div><button class="btn small' + (auto.showSettings ? ' primary' : '') + '" data-act="vc-settings-open">' +
      DP.t('vc.settings') + '</button></div></section>'
    var body
    if (auto.showSettings) body = vcRenderSettingsPanel()
    else if (tab === 'presets') body = vcRenderPresets(library, auto)
    else if (tab === 'drafts') body = vcRenderDrafts(library, auto)
    else if (tab === 'create') body = vcRenderWorkbench(auto)
    else body = vcRenderLibrary(library, auto)
    return '<div class="episode-wrap">' + head + body + '</div>'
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
    return '<div class="vcai-filters">' + VC_TEMPLATE_TYPES.map(function (item) {
      return '<button class="vcai-chip vcai-filter' + (type === item ? ' active' : '') + '" data-act="vc-template-type" data-type="' + item + '">' + vcTemplateTypeLabel(item) + '</button>'
    }).join('') + '</div>' +
      '<div class="field"><label>' + DP.t('vc.templateName') + '</label>' +
      '<input id="vcai-template-name" value="' + DP.esc(auto.templateName || '') + '" placeholder="' + DP.esc(DP.t('vc.templateNamePlaceholder')) + '" />' +
      '<div class="hint">' + DP.t('vc.templateNameHint') + '</div></div>'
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
      drafts: DP.esc(settings.vectcutDir || DP.t('auto.draftsDefault'))
    })
    var form = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t(createMode ? 'vc.createTemplateTitle' : 'vc.produceTitle') + '</h2>' +
      '<div class="hint">' + DP.t(createMode ? 'vc.createTemplateHint' : 'vc.produceHint') + '</div></div>' +
      '<div class="actions"><button class="btn small" data-act="vc-back-library">← ' + DP.t('vc.backLibrary') + '</button></div></div>' +
      '<div class="hint" style="margin-bottom:10px">' + dirs + '</div>' +
      (createMode ? vcCreateHead(auto) : '') +
      (featured ? vcFeaturedHtml(featured) : '') + (custom ? vcCustomHtml(custom) : '') +
      '<div class="form"><div class="field"><label>' + DP.t('auto.brief') + '</label>' +
      '<textarea id="vcai-brief" class="tall" placeholder="' + DP.esc(DP.t('auto.briefPlaceholder')) + '">' + DP.esc(auto.brief) + '</textarea></div>' +
      '<div class="field"><label>' + DP.t('auto.media') + '</label>' +
      '<textarea id="vcai-media" placeholder="' + DP.esc(DP.t('auto.mediaPlaceholder')) + '">' + DP.esc(auto.media) + '</textarea>' +
      '<div class="hint">' + DP.t('auto.mediaHint') + '</div></div>' +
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
      '<div class="actions"><button class="btn primary" data-act="vectcut-plan"' + (busy ? ' disabled' : '') + '>' +
      DP.t(busy ? 'auto.planning' : plan ? 'auto.replan' : 'auto.plan') + '</button>' +
      (plan ? '<button class="btn primary" data-act="vectcut-run"' + (busy ? ' disabled' : '') + '>' + DP.t('auto.run') + '</button>' : '') +
      (record && record.status === 'running' ? '<button class="btn" data-act="vectcut-refresh">' + DP.t('auto.refresh') + '</button>' +
        '<button class="btn danger" data-act="vectcut-cancel"' + (auto.cancelling ? ' disabled' : '') + '>' +
        DP.t(auto.cancelling ? 'auto.cancelling' : 'auto.cancel') + '</button>' : '') +
      '</div></div>' +
      (auto.error ? '<div class="message error">' + DP.esc(auto.error) + '</div>' : '') + '</div>'
    return form + vcProgressHtml(record) + vcPlanHtml(plan) + vcResultHtml(record)
  }

  /** 页内设置：剪辑草稿目录从全局设置搬到这里，保存仍复用 save-settings。 */
  function vcRenderSettingsPanel() {
    var settings = (state.data && state.data.settings) || {}
    return '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('vc.settingsTitle') + '</h2>' +
      '<div class="hint">' + DP.t('vc.settingsHint') + '</div></div><div class="actions">' +
      '<button class="btn small" data-act="vc-settings-close">← ' + DP.t('vc.backLibrary') + '</button></div></div>' +
      '<div class="form"><div class="field"><label>' + DP.t('settings.vectcutDir') + '</label>' +
      '<input id="set-vectcut-dir" value="' + DP.esc(settings.vectcutDir || '') + '" placeholder="' + DP.esc(DP.t('settings.vectcutDirPlaceholder')) + '" />' +
      '<div class="hint">' + DP.t('settings.vectcutDirHint') + '</div></div>' +
      '<div class="hint">' + DP.t('vc.settingsProbeHint') + '</div>' +
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>'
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
        ? '<div class="field"><label>' + DP.t('auto.previewTitle') + '</label><video controls preload="metadata" style="width:100%;max-height:420px;background:#000" src="/api/drama/vectcut/automation/preview?id=' +
          encodeURIComponent(record.id) + '&t=' + encodeURIComponent(record.updatedAt || '') + '"></video></div>'
        : ''
      return '<div class="panel"><div class="section-title"><strong>' + DP.t('auto.result') + '</strong></div>' +
        '<div class="hint">' + DP.t('auto.draftDir', { dir: DP.esc(record.draftDir) }) + '</div>' + installed + preview +
        ((record.warnings || []).length > 0 ? '<div class="hint">' + record.warnings.map(DP.esc).join('<br/>') + '</div>' : '') +
        '<div class="actions"><button class="btn primary" data-act="vectcut-open-editor" data-editor="jianying">' + DP.t('auto.openJianying') + '</button>' +
        '<button class="btn" data-act="vectcut-open-editor" data-editor="capcut">' + DP.t('auto.openCapcut') + '</button>' +
        '<button class="btn" data-act="vc-save-template">' + DP.t('vc.saveAsTemplate') + '</button>' +
        '<button class="btn" data-act="vc-save-preset" data-id="' + DP.esc(record.id) + '">' + DP.t('vc.saveAsPreset') + '</button>' +
        '<button class="btn" data-act="vectcut-plan">' + DP.t('auto.replan') + '</button></div></div>'
    }
    if (record.status === 'failed') {
      return '<div class="panel"><div class="message error">' + DP.t('auto.failed', { error: DP.esc(record.error || '') }) + '</div>' +
        '<div class="actions"><button class="btn primary" data-act="vectcut-resume" data-id="' + DP.esc(record.id) + '">' + DP.t('auto.resume') + '</button>' +
        '<button class="btn" data-act="vectcut-plan">' + DP.t('auto.retry') + '</button></div></div>'
    }
    if (record.status === 'cancelled') {
      return '<div class="panel"><div class="message ok">' + DP.t('auto.cancelled') + '</div>' +
        (record.error ? '<div class="hint">' + DP.t('auto.cancelReason', { reason: DP.runtimeText(record.error) }) + '</div>' : '') +
        '<div class="actions"><button class="btn primary" data-act="vectcut-resume" data-id="' + DP.esc(record.id) + '">' + DP.t('auto.resume') + '</button>' +
        '<button class="btn" data-act="vectcut-plan">' + DP.t('auto.replan') + '</button></div></div>'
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
          ? '<img src="/api/drama/vectcut/draft/cover?id=' + encodeURIComponent(draft.id) + '&t=' + encodeURIComponent(draft.updatedAt || '') + '" alt="" />'
          : '<span>' + DP.esc((draft.name || 'D').slice(0, 1).toUpperCase()) + '</span>'
        return '<article class="vcai-draft">' +
          '<div class="vcai-draft-cover">' + cover + '</div>' +
          '<div class="vcai-draft-body"><strong title="' + DP.esc(draft.name) + '">' + DP.esc(draft.name) + '</strong>' +
          '<div class="vcai-meta">' + vcSeconds(draft.durationUs) + 's · ' + DP.esc(draft.width) + '×' + DP.esc(draft.height) + ' · ' +
          DP.esc(draft.trackCount) + ' 轨 · ' + DP.esc(draft.materialCount) + ' 素材</div>' +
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
      }).join('') + '</div></div>' + applyPanel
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
    return '<div class="project-shell">' + projectTop(project) + '<div class="project-body">' + body +
      (running ? jobPill(running) : '') +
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
    { id: 'embedding', labelKey: 'models.category.embedding', field: 'embeddingModel' },
    { id: 'enhance', labelKey: 'models.category.enhance', field: 'enhanceModel' },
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

  function mediaRows(kind) {
    var catalog = state.mediaModels || {}
    var groups = (catalog.media && catalog.media.groups) || {}
    return (groups[kind] || []).map(function (option) {
      return { provider: '', model: option.id, name: option.name || option.id, channel: DP.t('models.mediaChannel'), value: option.id }
    })
  }

  function enhanceRows() {
    // 超清完全以宿主模型目录为准：目录里配置了 MediaKit 等超清模型才会列出。
    return mediaRows('enhance')
  }

  function rowsForCategory(category) {
    if (category.id === 'image') return mediaRows('image')
    if (category.id === 'video') return mediaRows('video')
    if (category.id === 'audio') return mediaRows('audio')
    if (category.id === 'music') return mediaRows('music')
    if (category.id === 'text') return textModelRows().filter(function (row) { return !isVisionModel(row) })
    if (category.id === 'vision') {
      var vision = textModelRows().filter(isVisionModel)
      return vision.length > 0 ? vision : mediaRows('vision')
    }
    if (category.id === 'embedding') return mediaRows('embedding')
    if (category.id === 'enhance') return enhanceRows()
    if (category.id === 'other') return mediaRows('asr').concat(mediaRows('other'))
    return []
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
    if (!category.field) return null
    var value = settings[category.field]
    return value ? { provider: '', model: String(value), value: String(value) } : null
  }

  function sameModel(category, row, current) {
    if (!current) return false
    if (category.id === 'text' || category.id === 'vision') {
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
  function modelDefaultsPanel(data, settings, media) {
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
    var needsMedia = ['image', 'video', 'audio', 'music', 'embedding', 'other', 'enhance'].indexOf(category.id) >= 0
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
    // 文本模型与媒体网关的连接状态并进模型页：只读展示，不改变上面的分类默认语义。
    var gatewayInfo = '<div class="section-title"><strong>' + DP.t('models.gatewayHeading') + '</strong></div>' +
      '<div class="kv">' +
      '<div class="k">' + DP.t('settings.textModel') + '</div><div>' + (settings.textSelection ? DP.esc(settings.textSelection.provider + ' / ' + settings.textSelection.model) : DP.t('gateway.harnessDefault')) + '</div>' +
      '<div class="k">' + DP.t('gateway.media') + '</div><div><span class="dot ' + (media.available ? 'ok' : 'warn') + '"></span> ' + DP.esc(DP.runtimeText(media.detail || (media.available ? DP.t('gateway.connected') : DP.t('gateway.disconnected')))) + '</div>' +
      '<div class="k">' + DP.t('gateway.ownershipLabel') + '</div><div>' + DP.t('gateway.ownership') + '</div>' +
      '<div class="k">' + DP.t('settings.dataDirectory') + '</div><div>' + DP.esc(data.workspaceDir || '') + '</div></div>' +
      '<div class="media-note" style="margin-top:12px">' + DP.t('gateway.localFiles') + '</div>' +
      '<div class="hint" style="margin-top:8px">' + DP.t('mediakit.movedHint') + '</div>'
    return '<div class="panel"><h2>' + DP.t('models.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('models.hint') + '</div>' +
      (hint ? '<div class="hint" style="margin-bottom:8px">' + DP.esc(hint) + '</div>' : '') +
      '<div class="model-tabs">' + tabs + '</div>' + inheritLine + dimension +
      '<div class="model-list">' + body + '</div>' + gatewayInfo + '</div>'
  }

  /** 设置页左侧目录：顺序与下方面板拼接顺序一一对应。 */
  var SETTINGS_SECTIONS = [
    { id: 'production', titleKey: 'settings.section.production' },
    { id: 'models', titleKey: 'models.heading' },
    { id: 'directory', titleKey: 'settings.section.directory' },
    { id: 'assets', titleKey: 'assetChannel.heading' }
  ]

  /** 旧分区 id 归到新分区，避免升级后停在不存在的页签上；目录已是独立分区，不再归到创作。 */
  var SETTINGS_SECTION_ALIASES = { gateway: 'models', mediakit: 'models', assetChannel: 'assets', tos: 'assets' }

  function renderSettings() {
    var data = state.data || {}
    var settings = data.settings || {}
    var tos = data.tos || {}
    var channel = data.assetChannel || {}
    var aliyun = channel.aliyun || {}
    var tencent = channel.tencent || {}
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
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>' +
      modelDefaultsPanel(data, settings, media) +
      // 「目录」独立成区：工作区目录与产物同步不再挤在创作页里。
      '<div class="panel"><h2>' + DP.t('settings.section.directory') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('settings.directoryHint') + '</div>' +
      '<div class="form">' +
      '<div class="field"><label>' + DP.t('settings.workspace') + '</label><input id="set-workspace" value="' + DP.esc(settings.workspaceDir || data.workspaceDir || '') + '" /></div>' +
      '<div class="section-title"><strong>' + DP.t('settings.artifactSync') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('settings.artifactSyncHint') + '</div>' +
      '<div class="row3">' +
      ['project', 'local', 'cloud'].map(function (key) {
        var on = !settings.artifactSync || settings.artifactSync[key] !== false
        return '<label class="field"><span style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="set-sync-' + key + '"' + (on ? ' checked' : '') + ' />' + DP.t('settings.artifactSync.' + key) + '</span></label>'
      }).join('') + '</div>' +
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>' +
      '<div class="panel"><h2>' + DP.t('assetChannel.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('assetChannel.hint') + '</div>' +
      '<div class="form">' +
      '<div class="row2"><div class="field"><label>' + DP.t('assetChannel.channel') + '</label><select id="set-asset-channel">' +
      [['local', 'assetChannel.local'], ['aliyun', 'assetChannel.aliyun'], ['tencent', 'assetChannel.tencent'], ['tos', 'assetChannel.tos']].map(function (item) {
        return '<option value="' + item[0] + '"' + (channel.channel === item[0] ? ' selected' : '') + '>' + DP.t(item[1]) + '</option>'
      }).join('') + '</select><div class="hint">' + DP.t('assetChannel.channelHint') + '</div></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.publicUrl') + '</label><input id="set-asset-public" value="' + DP.esc(channel.publicBaseUrl || '') + '" placeholder="http://[240e::1]:3080" /><div class="hint">' + DP.t('assetChannel.publicUrlHint') + '</div></div></div>' +
      '<div class="section-title"><strong>' + DP.t('assetChannel.aliyun') + '</strong></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('assetChannel.region') + '</label><input id="set-aliyun-region" value="' + DP.esc(aliyun.region || 'cn-hangzhou') + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.bucket') + '</label><input id="set-aliyun-bucket" value="' + DP.esc(aliyun.bucket || '') + '" placeholder="my-bucket" /></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('assetChannel.endpoint') + '</label><input id="set-aliyun-endpoint" value="' + DP.esc(aliyun.endpoint || '') + '" placeholder="https://oss-cn-hangzhou.aliyuncs.com" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.prefix') + '</label><input id="set-aliyun-prefix" value="' + DP.esc(aliyun.prefix || 'drama-assets/') + '" /></div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('assetChannel.accessKeyId') + '</label><input id="set-aliyun-ak" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t(aliyun.hasAccessKey ? 'settings.secretSaved' : 'settings.secretMissing')) + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.accessKeySecret') + '</label><input id="set-aliyun-sk" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t(aliyun.hasSecretKey ? 'settings.secretSaved' : 'settings.secretMissing')) + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.sessionToken') + '</label><input id="set-aliyun-token" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t('assetChannel.optional')) + '" /></div></div>' +
      '<div class="section-title"><strong>' + DP.t('assetChannel.tencent') + '</strong></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('assetChannel.region') + '</label><input id="set-tencent-region" value="' + DP.esc(tencent.region || 'ap-guangzhou') + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.bucket') + '</label><input id="set-tencent-bucket" value="' + DP.esc(tencent.bucket || '') + '" placeholder="bucket-1250000000" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.prefix') + '</label><input id="set-tencent-prefix" value="' + DP.esc(tencent.prefix || 'drama-assets/') + '" /></div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('assetChannel.secretId') + '</label><input id="set-tencent-id" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t(tencent.hasSecretId ? 'settings.secretSaved' : 'settings.secretMissing')) + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.secretKey') + '</label><input id="set-tencent-key" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t(tencent.hasSecretKey ? 'settings.secretSaved' : 'settings.secretMissing')) + '" /></div>' +
      '<div class="field"><label>' + DP.t('assetChannel.sessionToken') + '</label><input id="set-tencent-token" type="password" autocomplete="off" placeholder="' + DP.esc(DP.t('assetChannel.optional')) + '" /></div></div>' +
      '<div class="actions"><button class="btn primary" data-act="save-asset-channel">' + DP.t('assetChannel.save') + '</button>' +
      '<button class="btn" data-act="test-asset-channel">' + DP.t('assetChannel.test') + '</button></div>' +
      '<div class="hint">' + DP.t('settings.status', { detail: DP.esc(DP.runtimeText(channel.detail || '')) }) + '</div>' +
      '</div>' +
      '<div class="asset-tos"' + (channel.channel === 'tos' ? '' : ' hidden') + ' data-asset-tos>' +
      '<div class="section-title"><strong>' + DP.t('assetChannel.tos') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('tos.hint') + '</div>' +
      '<div class="form">' +
      '<div class="row2"><div class="field"><label>' + DP.t('tos.enabled') + '</label><select id="set-tos-enabled"><option value="0"' + (!tos.enabled ? ' selected' : '') + '>' + DP.t('option.disabled') + '</option><option value="1"' + (tos.enabled ? ' selected' : '') + '>' + DP.t('option.enabled') + '</option></select></div>' +
      '<div class="field"><label>' + DP.t('tos.region') + '</label><input id="set-tos-region" value="' + DP.esc(tos.region || 'cn-beijing') + '" placeholder="cn-beijing" /></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('tos.bucket') + '</label><input id="set-tos-bucket" value="' + DP.esc(tos.bucket || '') + '" placeholder="my-bucket" /></div>' +
      '<div class="field"><label>' + DP.t('tos.endpoint') + '</label><input id="set-tos-endpoint" value="' + DP.esc(tos.endpoint || '') + '" placeholder="' + DP.esc(DP.t('tos.endpointPlaceholder')) + '" /></div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('tos.prefix') + '</label><input id="set-tos-prefix" value="' + DP.esc(tos.prefix || 'drama/') + '" /></div>' +
      '<div class="field"><label>' + DP.t('tos.publicUrl') + '</label><input id="set-tos-public" value="' + DP.esc(tos.publicBaseUrl || '') + '" placeholder="https://cdn.example.com" /></div>' +
      '<div class="field"><label>' + DP.t('tos.frame') + '</label><select id="set-tos-frame"><option value="0"' + (tos.useForVideoFrame === false ? ' selected' : '') + '>' + DP.t('option.disabled') + '</option><option value="1"' + (tos.useForVideoFrame !== false ? ' selected' : '') + '>' + DP.t('option.enabled') + '</option></select></div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('tos.accessKey') + '</label><input id="set-tos-ak" type="password" placeholder="' + DP.esc(DP.t(tos.hasAccessKey ? 'settings.secretSaved' : 'settings.secretMissing')) + '" autocomplete="off" /></div>' +
      '<div class="field"><label>' + DP.t('tos.secretKey') + '</label><input id="set-tos-sk" type="password" placeholder="' + DP.esc(DP.t(tos.hasSecretKey ? 'settings.secretSaved' : 'settings.secretMissing')) + '" autocomplete="off" /></div>' +
      '<div class="field"><label>' + DP.t('tos.sessionToken') + '</label><input id="set-tos-token" type="password" placeholder="' + DP.esc(DP.t(tos.hasSessionToken ? 'settings.secretSaved' : 'settings.secretMissing')) + '" autocomplete="off" /></div></div>' +
      '<div class="actions"><button class="btn primary" data-act="save-tos">' + DP.t('tos.save') + '</button>' +
      '<button class="btn" data-act="test-tos">' + DP.t('tos.test') + '</button>' +
      '<button class="btn danger" data-act="clear-tos">' + DP.t('tos.clear') + '</button></div>' +
      '<div class="hint">' + DP.t('settings.status', { detail: DP.esc(DP.runtimeText(tos.detail || DP.t('option.disabled'))) }) + DP.t('tos.credentialHint') + '</div>' +
      '</div></div></div>'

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

  /** 3D / 白模：环境说明 + 项目内白模视频导入、预览与删除；真正的 3D 渲染尚未实现。 */
  function renderPro3d() {
    var panel = state.pro3d
    var projects = (state.data && state.data.projects) || []
    var options = projects.map(function (project) {
      return '<option value="' + DP.esc(project.id) + '"' + (project.id === panel.projectId ? ' selected' : '') + '>' +
        DP.esc(project.title || project.id) + ' · ' + DP.esc(project.id) + '</option>'
    }).join('')

    var env = '<div class="panel"><h2>' + DP.t('pro3d.envHeading') + '</h2>' +
      '<div class="hint" style="margin-bottom:10px">' + DP.t('pro3d.envHint') + '</div>' +
      '<div class="kv"><div class="k">Blender</div><div>' + DP.t('pro3d.envBlender') + '</div>' +
      '<div class="k">ComfyUI</div><div>' + DP.t('pro3d.envComfyui') + '</div></div>' +
      '<div class="pro3d-links">' +
      '<a href="https://www.blender.org/download/" target="_blank" rel="noopener noreferrer">' + DP.t('pro3d.downloadBlender') + '</a>' +
      '<a href="https://github.com/Comfy-Org/ComfyUI" target="_blank" rel="noopener noreferrer">' + DP.t('pro3d.downloadComfyui') + '</a>' +
      '</div>' +
      '<div class="media-note" style="margin-top:12px">' + DP.t('pro3d.settingsNote') + '</div></div>'

    var projectPanel = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('pro3d.projectHeading') + '</h2>' +
      '<div class="hint">' + DP.t('pro3d.projectHint') + '</div></div></div>' +
      (projects.length === 0
        ? '<div class="empty">' + DP.t('pro3d.noProjects') + '</div>' +
          '<div class="actions" style="margin-top:10px"><button class="btn" data-act="nav" data-view="projects">' + DP.t('pro3d.gotoProjects') + '</button></div>'
        : '<div class="form"><div class="field"><label>' + DP.t('pro3d.projectLabel') + '</label>' +
          '<select id="pro3d-project" data-pro3d-project>' + options + '</select></div></div>') +
      '</div>'

    function itemHtml(item) {
      var itemId = String(item.id || '')
      var open = panel.previewId === itemId
      var removing = panel.removingId === itemId
      return '<div class="pro3d-item">' +
        '<div class="pro3d-item-head"><div><strong>' + DP.esc(item.name || itemId) + '</strong>' +
        '<div class="hint">' + DP.esc(DP.t('pro3d.createdAt', { time: DP.fmtDate(item.createdAt) || '—' })) + '</div>' +
        (item.note ? '<div class="hint">' + DP.esc(DP.t('pro3d.noteLabel', { note: item.note })) + '</div>' : '') +
        '</div><div class="actions">' +
        '<button class="btn small" data-act="pro3d-preview" data-id="' + DP.esc(itemId) + '">' + DP.t(open ? 'pro3d.hidePreview' : 'pro3d.preview') + '</button>' +
        '<button class="btn small danger" data-act="pro3d-remove" data-id="' + DP.esc(itemId) + '" data-name="' + DP.esc(item.name || itemId) + '"' + (removing ? ' disabled' : '') + '>' +
        DP.t(removing ? 'pro3d.removing' : 'pro3d.remove') + '</button></div></div>' +
        (open ? '<video class="pro3d-video" controls preload="metadata" src="' + DP.esc(DP.mediaUrl(panel.projectId, item.file)) + '"></video>' : '') +
        '</div>'
    }

    var listBody
    if (!panel.projectId) listBody = '<div class="empty">' + DP.t('pro3d.selectProject') + '</div>'
    else if (panel.loading && panel.items === null) listBody = '<div class="empty">' + DP.t('pro3d.loading') + '</div>'
    else if (panel.items === null) {
      listBody = (panel.error ? '<div class="message error">' + DP.esc(DP.t('pro3d.loadFailed', { error: DP.whiteModelError(panel.error) })) + '</div>' : '') +
        '<div class="actions" style="margin-top:10px"><button class="btn small" data-act="pro3d-refresh">' + DP.t('pro3d.retry') + '</button></div>'
    } else if (panel.items.length === 0) listBody = '<div class="empty">' + DP.t('pro3d.empty') + '</div>'
    else listBody = panel.items.map(itemHtml).join('')

    var listPanel = '<div class="panel"><div class="toolbar"><div><h2>' + DP.t('pro3d.listHeading') + '</h2>' +
      '<div class="hint">' + DP.t('pro3d.listHint') + '</div></div>' +
      '<div class="actions"><button class="btn small" data-act="pro3d-refresh"' + (panel.loading ? ' disabled' : '') + '>' + DP.t('pro3d.refresh') + '</button></div></div>' +
      (panel.error && panel.items !== null ? '<div class="message error">' + DP.esc(DP.whiteModelError(panel.error)) + '</div>' : '') +
      listBody + '</div>'

    var canImport = Boolean(panel.projectId) && !panel.importing
    var importPanel = '<div class="panel"><h2>' + DP.t('pro3d.importHeading') + '</h2>' +
      '<div class="hint" style="margin-bottom:10px">' + DP.t('pro3d.importHint') + '</div>' +
      '<div class="form">' +
      '<div class="field"><label>' + DP.t('pro3d.pathLabel') + '</label>' +
      '<input id="pro3d-path" data-pro3d-field="importPath" value="' + DP.esc(panel.importPath) + '" placeholder="' + DP.esc(DP.t('pro3d.pathPlaceholder')) + '"' + (panel.importing ? ' disabled' : '') + ' />' +
      '<div class="hint">' + DP.t('pro3d.pathHint') + '</div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('pro3d.nameLabel') + '</label>' +
      '<input id="pro3d-name" data-pro3d-field="importName" value="' + DP.esc(panel.importName) + '" placeholder="' + DP.esc(DP.t('pro3d.namePlaceholder')) + '"' + (panel.importing ? ' disabled' : '') + ' /></div>' +
      '<div class="field"><label>' + DP.t('pro3d.noteInputLabel') + '</label>' +
      '<input id="pro3d-note" data-pro3d-field="importNote" value="' + DP.esc(panel.importNote) + '" placeholder="' + DP.esc(DP.t('pro3d.notePlaceholder')) + '"' + (panel.importing ? ' disabled' : '') + ' /></div></div>' +
      '<div class="actions"><button class="btn primary" data-act="pro3d-import"' + (canImport ? '' : ' disabled') + '>' +
      DP.t(panel.importing ? 'pro3d.importing' : 'pro3d.import') + '</button></div>' +
      (panel.importError ? '<div class="message error">' + DP.esc(DP.t('pro3d.importFailed', { error: DP.whiteModelError(panel.importError) })) + '</div>' : '') +
      '</div></div>'

    var generatePanel = '<div class="panel"><h2>' + DP.t('pro3d.generateHeading') + '</h2>' +
      '<div class="media-note">' + DP.t('pro3d.generateBlocked') + '</div>' +
      '<div class="hint" style="margin-top:10px">' + DP.t('pro3d.generateHint') + '</div></div>'

    return '<div class="episode-wrap">' + env + projectPanel + listPanel + importPanel + generatePanel + '</div>'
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
    else if (state.view === 'vectcut-ai') html = page(renderVectcutAi())
    else if (state.view === 'pro3d') html = page(renderPro3d())
    else if (state.currentId) html = renderProject()
    else if (state.view === 'projects') html = page(renderProjects())
    else html = page(renderHome())
    DP.app.innerHTML = html + (state.importOpen ? renderImport() : '')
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
