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
      '<div class="nav">' + (state.view !== 'home' ? '<button class="btn small" data-act="nav" data-view="home">← ' + DP.t('nav.home') + '</button>' : '') +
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
      { tag: 'home.imageToolsTag', title: 'home.imageToolsTitle', desc: 'home.imageToolsDesc', action: 'open-image-tools' },
      { tag: 'home.canvasTag', title: 'home.canvasTitle', desc: 'home.canvasDesc', action: 'open-canvas' },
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

  function renderEmbed() {
    var url = (state.data && state.data.settings && state.data.settings.embedUrl) || ''
    if (!url) return '<div class="episode-wrap"><div class="empty">' + DP.t('embed.empty') + '</div></div>'
    return '<iframe src="' + DP.esc(url) + '" title="' + DP.esc(DP.t('embed.title')) + '" style="border:0;width:100%;height:100%;background:var(--drama-bg)"></iframe>'
  }

  /** 任务页签：当前项目进行中的作业，附取消入口。 */
  function renderTasks() {
    var jobs = ((state.data && state.data.jobs) || []).filter(function (job) {
      return job && job.projectId === state.currentId && (job.status === 'running' || job.status === 'stopping')
    })
    if (jobs.length === 0) return '<div class="episode-wrap"><div class="empty">' + DP.t('tasks.empty') + '</div></div>'
    var rows = jobs.map(function (job) {
      var label = String(job.label || '').replace(/^\[[^\]]+\]\s*/, '')
      var progress = String(job.progress || '')
      return '<div class="task-row">' +
        '<div class="task-text"><strong>' + DP.esc(DP.runtimeText(label)) + '</strong>' +
        '<span>' + DP.esc(progress || DP.t('job.running')) + '</span>' +
        '<span>' + DP.t('tasks.started', { time: DP.esc(DP.fmtDate(job.startedAt)) }) + '</span></div>' +
        '<button class="btn small" data-act="cancel-job" data-job="' + DP.esc(job.id) + '">' + DP.t('jobPill.cancel') + '</button></div>'
    }).join('')
    return '<div class="episode-wrap"><div class="panel"><div class="toolbar"><div><h2>' + DP.t('project.tasks') + '</h2>' +
      '<div class="hint">' + DP.t('tasks.count', { count: jobs.length }) + '</div></div></div>' + rows + '</div></div>'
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

  /** 设置页左侧目录：顺序与下方面板拼接顺序一一对应。 */
  var SETTINGS_SECTIONS = [
    { id: 'production', titleKey: 'settings.heading' },
    { id: 'directory', titleKey: 'settings.directoryHeading' },
    { id: 'mediakit', titleKey: 'mediakit.heading' },
    { id: 'gateway', titleKey: 'gateway.heading', noConfig: true },
    { id: 'assetChannel', titleKey: 'assetChannel.heading' },
    { id: 'tos', titleKey: 'tos.heading' }
  ]

  function renderSettings() {
    var data = state.data || {}
    var settings = data.settings || {}
    var tos = data.tos || {}
    var channel = data.assetChannel || {}
    var aliyun = channel.aliyun || {}
    var tencent = channel.tencent || {}
    var mediakit = data.mediakit || { configured: false, masked: '', source: '' }
    var appearance = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'follow'
    var models = state.models || { providers: [] }
    var modelHint = mediaModelHint()
    DP.loadMediaModels(false)
    var selected = settings.textSelection ? settings.textSelection.provider + '|' + settings.textSelection.model : 'auto'
    var options = ['<option value="auto">' + DP.t('settings.followDefault') + (data.defaultSelection ? DP.t('settings.defaultSelection', { model: DP.esc(data.defaultSelection.provider + ' / ' + data.defaultSelection.model) }) : '') + '</option>']
    ;(models.providers || []).forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        var value = provider.id + '|' + model.id
        options.push('<option value="' + DP.esc(value) + '"' + (value === selected ? ' selected' : '') + '>' + DP.esc(provider.name) + ' / ' + DP.esc(model.name) + '</option>')
      })
    })
    var media = data.media || { available: false, detail: DP.t('runtime.error.mediaNotConnected') }
    var panelsHtml = '<div class="panel"><h2>' + DP.t('settings.heading') + '</h2><div class="form">' +
      '<div class="field"><label>' + DP.t('settings.appearance') + '</label><select id="set-appearance">' + ['follow', 'light', 'dark'].map(function (value) {
        return '<option value="' + value + '"' + (appearance === value ? ' selected' : '') + '>' + DP.t('appearance.' + value) + '</option>'
      }).join('') + '</select><div class="hint">' + DP.t('settings.appearanceHint') + '</div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('settings.textModel') + '</label><select id="set-model">' + options.join('') + '</select></div>' +
      '<div class="field"><label>' + DP.t('settings.aspect') + '</label><select id="set-aspect">' + ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].map(function (value) {
        return '<option value="' + value + '"' + (settings.aspectRatio === value ? ' selected' : '') + '>' + value + '</option>'
      }).join('') + '</select></div></div>' +
      '<div class="row2"><div class="field"><label>' + DP.t('settings.episodes') + '</label><input id="set-episodes" type="number" min="1" max="200" value="' + DP.esc(settings.targetEpisodes || 12) + '" /></div>' +
      '<div class="field"><label>' + DP.t('settings.beats') + '</label><input id="set-beats" type="number" min="4" max="80" value="' + DP.esc(settings.targetBeats || 18) + '" /></div></div>' +
      '<div class="row3"><div class="field"><label>' + DP.t('settings.imageModel') + '</label><select id="set-image-model">' + mediaModelOptions('image', settings.imageModel || '') + '</select></div>' +
      '<div class="field"><label>' + DP.t('settings.videoModel') + '</label><select id="set-video-model">' + mediaModelOptions('video', settings.videoModel || '') + '</select></div>' +
      '<div class="field"><label>' + DP.t('settings.ttsModel') + '</label><select id="set-tts-model">' + mediaModelOptions('audio', settings.ttsModel || '') + '</select></div></div>' +
      (modelHint ? '<div class="hint" style="margin-top:-6px">' + DP.esc(modelHint) + '</div>' : '') +
      '<div class="row2"><div class="field"><label>' + DP.t('settings.ttsVoice') + '</label><input id="set-tts-voice" value="' + DP.esc(settings.ttsVoice || 'alloy') + '" /></div>' +
      '<div class="field"><label>' + DP.t('settings.mediaConcurrency') + '</label><input id="set-media-concurrency" type="number" min="1" max="8" value="' + DP.esc(settings.mediaConcurrency || 2) + '" /></div></div>' +
      '<div class="field"><label>' + DP.t('settings.embed') + '</label><input id="set-embed" value="' + DP.esc(settings.embedUrl || '') + '" placeholder="' + DP.esc(DP.t('settings.embedPlaceholder')) + '" /><div class="hint">' + DP.t('settings.embedHint') + '</div></div>' +
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>' +
      '<div class="panel"><h2>' + DP.t('settings.directoryHeading') + '</h2><div class="hint" style="margin-bottom:12px">' + DP.t('settings.directoryHint') + '</div><div class="form">' +
      '<div class="field"><label>' + DP.t('settings.workspace') + '</label><input id="set-workspace" value="' + DP.esc(settings.workspaceDir || data.workspaceDir || '') + '" /></div>' +
      '<div class="field"><label>' + DP.t('settings.vectcutDir') + '</label><input id="set-vectcut-dir" value="' + DP.esc(settings.vectcutDir || '') + '" placeholder="' + DP.esc(DP.t('settings.vectcutDirPlaceholder')) + '" /><div class="hint">' + DP.t('settings.vectcutDirHint') + '</div></div>' +
      '<div class="section-title"><strong>' + DP.t('settings.artifactSync') + '</strong></div>' +
      '<div class="hint" style="margin-bottom:8px">' + DP.t('settings.artifactSyncHint') + '</div>' +
      '<div class="row3">' +
      ['project', 'local', 'cloud'].map(function (key) {
        var on = !settings.artifactSync || settings.artifactSync[key] !== false
        return '<label class="field"><span style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="set-sync-' + key + '"' + (on ? ' checked' : '') + ' />' + DP.t('settings.artifactSync.' + key) + '</span></label>'
      }).join('') + '</div>' +
      '<div class="actions"><button class="btn primary" data-act="save-settings">' + DP.t('settings.save') + '</button></div></div></div>' +
      '<div class="panel"><h2>' + DP.t('mediakit.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('mediakit.hint') + '</div>' +
      '<div class="form"><div class="field"><label>' + DP.t('mediakit.key') + '</label>' +
      '<input id="set-mediakit-key" type="password" autocomplete="off" placeholder="' + DP.esc(mediakit.configured ? DP.t('mediakit.placeholderSaved', { masked: mediakit.masked || '••••' }) : DP.t('mediakit.placeholder')) + '" />' +
      '<div class="hint">' + DP.esc(mediakit.configured ? DP.t('mediakit.bound', { masked: mediakit.masked || '', source: mediakit.source || '' }) : DP.t('mediakit.unbound')) + '</div></div>' +
      '<div class="actions"><button class="btn primary" data-act="save-mediakit">' + DP.t('mediakit.save') + '</button>' +
      (mediakit.configured ? '<button class="btn danger" data-act="clear-mediakit">' + DP.t('mediakit.clear') + '</button>' : '') + '</div></div></div>' +
      '<div class="panel"><h2>' + DP.t('gateway.heading') + '</h2><div class="kv">' +
      '<div class="k">' + DP.t('settings.textModel') + '</div><div>' + (settings.textSelection ? DP.esc(settings.textSelection.provider + ' / ' + settings.textSelection.model) : DP.t('gateway.harnessDefault')) + '</div>' +
      '<div class="k">' + DP.t('gateway.media') + '</div><div><span class="dot ' + (media.available ? 'ok' : 'warn') + '"></span> ' + DP.esc(DP.runtimeText(media.detail || (media.available ? DP.t('gateway.connected') : DP.t('gateway.disconnected')))) + '</div>' +
      '<div class="k">' + DP.t('gateway.ownershipLabel') + '</div><div>' + DP.t('gateway.ownership') + '</div>' +
      '<div class="k">' + DP.t('settings.dataDirectory') + '</div><div>' + DP.esc(data.workspaceDir || '') + '</div></div>' +
      '<div class="media-note" style="margin-top:12px">' + DP.t('gateway.localFiles') + '</div></div>' +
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
      '</div></div>' +
      '<div class="panel"><h2>' + DP.t('tos.heading') + '</h2>' +
      '<div class="hint" style="margin-bottom:12px">' + DP.t('tos.hint') + '</div>' +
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
      '</div></div>'

    var panels = panelsHtml.split('<div class="panel">').slice(1).map(function (chunk) {
      return '<div class="panel">' + chunk
    })
    var activeId = state.settingsSection || 'production'
    var activeAt = 0
    for (var i = 0; i < SETTINGS_SECTIONS.length; i += 1) {
      if (SETTINGS_SECTIONS[i].id === activeId) activeAt = i
    }
    var nav = SETTINGS_SECTIONS.map(function (section, index) {
      return '<button type="button" class="' + (index === activeAt ? 'active' : '') + '" data-act="settings-section" data-section="' + section.id + '">' +
        DP.t(section.titleKey) + '</button>'
    }).join('')
    var note = SETTINGS_SECTIONS[activeAt].noConfig
      ? '<div class="settings-note">' + DP.t('settings.noConfig') + '</div>'
      : ''
    return '<div class="settings-shell"><nav class="settings-nav">' + nav + '</nav>' +
      '<div class="settings-body">' + note + (panels[activeAt] || '') + '</div></div>'
  }

  function renderImport() {
    return '<div class="modal-mask" data-act="close-import"><div class="modal" data-no-close="true"><h2>' + DP.t('import.heading') + '</h2>' +
      '<div class="hint">' + DP.t('import.hint') + '</div>' +
      '<div class="form"><div class="field"><label>' + DP.t('import.file') + '</label><input id="import-file" type="file" accept=".txt,.md,text/plain,text/markdown" /></div>' +
      '<div class="field"><label>' + DP.t('import.source') + '</label><textarea id="import-source" class="tall" placeholder="' + DP.esc(DP.t('import.sourcePlaceholder')) + '"></textarea></div>' +
      '<div class="actions"><button class="btn primary" data-act="import-parse">' + DP.t('import.parse') + '</button>' +
      '<button class="btn" data-act="import-save">' + DP.t('import.save') + '</button><button class="btn" data-act="close-import">' + DP.t('action.cancel') + '</button></div></div></div></div>'
  }

  function render() {
    if (!state.data) {
      DP.app.innerHTML = '<div class="page"><div class="panel"><div class="empty">' + DP.t('loading.app') + '</div></div></div>'
      return
    }
    var html
    if (state.view === 'settings') html = page(renderSettings())
    else if (state.currentId) html = renderProject()
    else if (state.view === 'projects') html = page(renderProjects())
    else html = page(renderHome())
    DP.app.innerHTML = html + (state.importOpen ? renderImport() : '')
    if (state.currentId && state.projectTab === 'canvas' && state.view !== 'settings') {
      setTimeout(function () { DP.renderCanvasAfter() }, 0)
      // 配置层在 #app 之外，主渲染只通知它按当前选中项增量刷新。
      DP.renderConfig(state.detail)
    } else if (DP.hideConfig) {
      DP.hideConfig()
    }
  }

  DP.render = render
  DP.pageTop = pageTop
  DP.renderImport = renderImport
  DP.renderSettings = renderSettings
  DP.renderProjects = renderProjects
  DP.renderEpisodes = renderEpisodes
})()
