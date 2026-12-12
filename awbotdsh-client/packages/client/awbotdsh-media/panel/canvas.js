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

  function mediaButton(label, kind, force) {
    return '<button class="btn small" data-act="media" data-kind="' + kind + '"' + (force ? ' data-force="true"' : '') + '>' + label + '</button>'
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

  function mediaImg(project, rel) {
    return '<img src="' + DP.mediaUrl(project.id, rel) + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:8px" />'
  }

  function firstOf(rows, field) {
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].beat[field]) return rows[i].beat[field]
    }
    return ''
  }

  function firstFinal(project) {
    for (var i = 0; i < (project.episodes || []).length; i += 1) {
      if (project.episodes[i].finalFile) return project.episodes[i].finalFile
    }
    return ''
  }

  function button(label, action) {
    return '<button class="btn small" data-act="' + action + '">' + label + '</button>'
  }

  function nodeBody(def, project) {
    var episodes = project.episodes || []
    var beats = DP.totalBeats(project)
    if (def.id === 'upload') {
      var hasSource = project.sourceChars > 0
      var parsed = Boolean(project.bible)
      return '<div class="big">' + (hasSource ? DP.t('projects.sourceCharsUnit', { count: DP.esc(project.sourceChars) }) : DP.t('projects.emptyProject')) + '</div>' +
        '<div class="line">' + DP.t('canvas.chapters', { count: DP.esc((project.chapters || []).length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.parsed', { status: DP.esc(DP.statusText(statusOf(project, 'ingest'))) }) + '</div>' +
        '<div class="cv-preview">' + (hasSource
          ? DP.esc(parsed ? (project.bible.logline || project.bible.title || DP.t('canvas.bibleReady')) : DP.t('canvas.sourceReady'))
          : DP.t('canvas.sourceHint')) + '</div>' +
        '<div class="actions">' + button(DP.t(hasSource ? 'canvas.replaceSource' : 'canvas.importSource'), 'open-import') +
        (hasSource ? button(DP.t('canvas.ingest'), 'ingest') : '') + '</div>'
    }
    if (def.id === 'style') {
      return '<div class="cv-style-face">' +
        '<div class="cv-style-aspect">' + DP.esc(project.style.aspectRatio) + '</div>' +
        '<div class="cv-style-meta">' + DP.t('canvas.defaultEpisodes', { count: DP.esc(project.style.targetEpisodes) }) + ' · ' + DP.t('canvas.defaultBeats', { count: DP.esc(project.style.targetBeats) }) + '</div>' +
        '<div class="cv-style-genre">' + DP.esc(project.style.genre || DP.t('canvas.genreMissing')) + '</div>' +
        '</div>'
    }
    if (def.id === 'screenplay') {
      var withStory = episodes.filter(function (episode) { return episode.story }).length
      var preview = episodes.slice(0, 3).map(function (episode) {
        return DP.esc(DP.t('canvas.episodePreview', { index: episode.index, title: episode.title }))
      }).join('<br/>') || DP.t('canvas.noEpisodes')
      return '<div class="big">' + DP.t('canvas.episodeCount', { count: DP.esc(episodes.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.storiesWritten', { done: DP.esc(withStory), total: DP.esc(episodes.length) }) + '</div>' +
        '<div class="line">' + DP.t('stage.episodes') + ' <span>' + DP.esc(DP.statusText(statusOf(project, 'episodes'))) + '</span></div>' +
        '<div class="cv-preview">' + preview + '</div>' +
        '<div class="actions">' + button(DP.t('canvas.planEpisodes'), 'episodes') + button(DP.t('canvas.allStories'), 'story-all') +
        button(DP.t('canvas.viewEpisodes'), 'tab-episodes') + '</div>'
    }
    if (def.id === 'script') {
      var withScript = episodes.filter(function (episode) { return (episode.beats || []).length > 0 }).length
      var first = []
      for (var index = 0; index < episodes.length && first.length < 4; index += 1) {
        var beat = (episodes[index].beats || [])[0]
        if (beat) first.push(DP.esc('E' + episodes[index].index + ' · ' + beat.title + ' · ' + beat.scene))
      }
      return '<div class="big">' + DP.t('canvas.beatCount', { count: DP.esc(beats) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.scriptsReady', { done: DP.esc(withScript), total: DP.esc(episodes.length) }) + '</div>' +
        '<div class="cv-preview">' + (first.join('<br/>') || DP.t('canvas.noScript')) + '</div>' +
        '<div class="actions">' + button(DP.t('canvas.allScripts'), 'script-all') + button(DP.t('canvas.viewStoryboard'), 'tab-episodes') + '</div>'
    }
    if (def.id === 'storyboard') {
      var cards = []
      var beatsWithFrames = framesOf(project)
      for (var i = 0; i < episodes.length && cards.length < 12; i += 1) {
        for (var j = 0; j < (episodes[i].beats || []).length && cards.length < 12; j += 1) {
          var item = episodes[i].beats[j]
          cards.push('<div style="border:1px solid var(--drama-border-soft);border-radius:8px;padding:6px;background:var(--drama-surface)">' +
            (item.frameFile ? '<div style="height:120px;margin-bottom:6px">' + mediaImg(project, item.frameFile) + '</div>' : '') +
            '<div style="font-size:11px;color:var(--drama-text)">E' + DP.esc(episodes[i].index) + ' · ' + DP.esc(item.title) + '</div>' +
            '<div style="font-size:10px;color:var(--drama-muted);margin-top:3px">' + DP.t('beat.duration', { scene: DP.esc(item.scene), seconds: DP.esc(item.durationSec) }) + '</div></div>')
        }
      }
      return '<div class="big">' + DP.t('canvas.boardCount', { count: DP.esc(beatsWithFrames.length) }) + '</div>' +
        '<div class="cv-preview cv-storyboard-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;align-content:start">' +
        (cards.join('') || DP.t('canvas.waitingForScript')) + '</div>' +
        '<div class="muted">' + DP.esc(DP.mediaStatus().available ? DP.t('canvas.mediaReady') : DP.runtimeText(DP.mediaStatus().detail)) + '</div>' +
        '<div class="actions">' + button(DP.t('canvas.fillPrompts'), 'prompts') + mediaButton(DP.t('canvas.generateFrames'), 'frames') + mediaButton(DP.t('canvas.generateVideos'), 'videos') + '</div>'
    }
    if (def.id === 'image') {
      var portraits = project.characters.filter(function (item) { return item.portraitFile })
      var sceneImages = project.scenes.filter(function (item) { return item.imageFile })
      var frames = framesOf(project)
      var thumbs = []
      portraits.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.portraitFile)) })
      sceneImages.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.imageFile)) })
      frames.slice(0, 2).forEach(function (item) { thumbs.push(mediaImg(project, item.beat.frameFile)) })
      return '<div class="cv-media-body">' +
        '<div class="cv-media-meta">' + DP.t('canvas.imageCount', { portraits: DP.esc(portraits.length), scenes: DP.esc(sceneImages.length), frames: DP.esc(frames.length) }) + '</div>' +
        '<div class="cv-media-gateway">' + DP.esc(DP.mediaStatus().available ? DP.t('canvas.imageGateway') : DP.runtimeText(DP.mediaStatus().detail)) + '</div>' +
        '<div class="cv-media-preview cv-image-preview">' +
        (thumbs.length ? thumbs.join('') : '<div class="cv-media-empty">' + DP.t('canvas.noImages') + '</div>') + '</div>' +
        '</div>'
    }
    if (def.id === 'video') {
      var videos = videosOf(project)
      var firstVideo = firstOf(videos, 'videoFile')
      return '<div class="cv-media-body">' +
        '<div class="cv-media-meta">' + DP.t('canvas.videoCount', { count: DP.esc(videos.length) }) + ' · ' + DP.t('canvas.shots', { count: DP.esc(beats) }) + '</div>' +
        '<div class="cv-media-gateway">' + DP.esc(DP.mediaStatus().available ? DP.t('canvas.videoGateway') : DP.runtimeText(DP.mediaStatus().detail)) + '</div>' +
        '<div class="cv-media-preview cv-video-preview">' + (firstVideo
          ? '<video src="' + DP.mediaUrl(project.id, firstVideo) + '" controls playsinline preload="metadata"></video>'
          : '<div class="cv-media-empty">' + DP.t('canvas.videoHint') + '</div>') + '</div>' +
        '<div class="cv-media-actions cv-video-controls">' +
        videoModelField() + superResolutionField() +
        mediaButton(DP.t('canvas.generateVideos'), 'videos') +
        '</div>' +
        '</div>'
    }
    if (def.id === 'audio') {
      var audios = audiosOf(project)
      var firstAudio = firstOf(audios, 'audioFile')
      return '<div class="big">' + DP.t('canvas.audioCount', { count: DP.esc(audios.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.dialogueShots', { count: DP.esc(beats) }) + '</div>' +
        '<div class="cv-preview audio-preview">' + (firstAudio
          ? '<audio src="' + DP.mediaUrl(project.id, firstAudio) + '" controls style="width:100%"></audio>'
          : DP.t('canvas.audioHint')) + '</div>' +
        '<div class="actions">' + mediaButton(DP.t('canvas.generateAudio'), 'audio') + (audios.length ? mediaButton(DP.t('action.redo'), 'audio', true) : '') + '</div>'
    }
    if (def.id === 'compose') {
      var finals = (project.episodes || []).filter(function (episode) { return episode.finalFile })
      return '<div class="cv-compose-face">' +
        '<div class="cv-compose-count">' + DP.t('canvas.finalCount', { count: DP.esc(finals.length) }) + '</div>' +
        '<div class="line">' + DP.t('canvas.episodes', { count: DP.esc(episodes.length) }) + '</div>' +
        '<div class="actions">' + mediaButton(DP.t('canvas.compose'), 'compose') +
        (finals.length ? '<button class="btn small" data-act="media" data-kind="enhance" data-resolution="1080p">' + DP.t('canvas.enhance') + '</button>' : '') +
        '</div>' +
        '<div class="muted cv-compose-hint">' + DP.t('canvas.composeHint') + '</div>' +
        '</div>'
    }
    return '<div class="cv-preview">' + DP.t('canvas.waiting') + '</div>'
  }

  function badgeOf(def, project) {
    var map = { upload: 'ingest', screenplay: 'episodes', script: 'prompts', image: 'plan', video: 'prompts', compose: 'compose' }
    var key = map[def.id]
    if (!key) return ''
    var status = statusOf(project, key)
    return DP.statusText(status)
  }

  function nodeHtml(def, project, selected) {
    var pos = DP.nodePos(def)
    return '<div class="cv-node cv-node-' + DP.esc(def.id) + ' surface-' + DP.esc(def.surface || 'panel') + (selected ? ' selected' : '') + '" data-node="' + DP.esc(def.id) + '"' +
      ' style="left:' + pos.x + 'px;top:' + pos.y + 'px;width:' + def.w + 'px;height:' + def.h + 'px">' +
      '<div class="cv-node-head"><span class="icon">' + DP.ICONS[def.icon] + '</span>' +
      '<span class="title">' + DP.esc(DP.t(def.titleKey)) + '</span>' +
      '<span class="badge">' + DP.esc(badgeOf(def, project)) + '</span></div>' +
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

  function nodeConfigBag(nodeId) {
    var all = DP.state.configs || {}
    return (all[nodeId] && all[nodeId][nodeId]) || {}
  }

  function nodeConfigValue(nodeId, key) {
    var value = nodeConfigBag(nodeId)[key]
    return value === undefined || value === null ? '' : String(value)
  }

  function videoModelField() {
    var current = nodeConfigValue('video', 'videoModel')
    var ids = DP.mediaModelIds ? DP.mediaModelIds('video') : []
    var html = '<option value="">' + DP.t('canvas.modelFollowSettings') + '</option>'
    ids.forEach(function (id) {
      html += '<option value="' + DP.esc(id) + '"' + (id === current ? ' selected' : '') + '>' + DP.esc(id) + '</option>'
    })
    if (current && ids.indexOf(current) < 0) {
      html += '<option value="' + DP.esc(current) + '" selected>' + DP.esc(current) + '</option>'
    }
    return '<select data-node-config="video" data-key="videoModel" title="' + DP.esc(DP.t('canvas.fieldVideoModel')) + '">' + html + '</select>'
  }

  function superResolutionField() {
    var on = nodeConfigValue('video', 'superResolution') === 'on'
    return '<select data-node-config="video" data-key="superResolution" title="' + DP.esc(DP.t('canvas.fieldSuperResolution')) + '">' +
      '<option value=""' + (on ? '' : ' selected') + '>' + DP.t('canvas.superResolutionOff') + '</option>' +
      '<option value="on"' + (on ? ' selected' : '') + '>' + DP.t('canvas.superResolutionOn') + '</option>' +
      '</select>'
  }

  DP.renderCanvas = function (project) {
    if (DP.loadMediaModels) DP.loadMediaModels()
    var visible = DP.visibleDefs()
    var nodes = visible.map(function (def) {
      return nodeHtml(def, project, DP.state.selectedNode === def.id)
    }).join('')
    var addItems = DP.NODE_DEFS.map(function (def) {
      return '<button class="cv-add-item" data-act="add-node" data-node="' + DP.esc(def.id) + '">' +
        '<span class="icon">' + DP.ICONS[def.icon] + '</span><span>' + DP.esc(DP.t(def.titleKey)) + '</span></button>'
    }).join('')
    return '<div class="cv-root" id="cv-root">' +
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
      '</div>' +
      (DP.state.addPanel ? '<div class="cv-add"><h4>' + DP.t('canvas.addOrLocate') + '</h4><div class="cv-add-grid">' + addItems + '</div></div>' : '') +
      '<div class="cv-minimap" id="cv-minimap"></div>' +
      '<div class="cv-zoombar"><button data-act="zoom-out" title="' + DP.esc(DP.t('canvas.zoomOut')) + '">−</button><button class="cv-zoom-pct" data-act="fit" title="' + DP.esc(DP.t('canvas.fit')) + '">100%</button><button data-act="zoom-in" title="' + DP.esc(DP.t('canvas.zoomIn')) + '">+</button></div>' +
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
    return { x: pos.x, y: pos.y, w: def.w, h: def.h }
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
      var active = DP.state.selectedNode === pair[0] || DP.state.selectedNode === pair[1]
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
    DP.state.selectedNode = id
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
        var pos = DP.nodePos(DP.NODE_MAP[id])
        DP.state.drag = { id: id, startX: event.clientX, startY: event.clientY, x: pos.x, y: pos.y, moved: false }
        DP.state.selectedNode = id
        DP.renderConfig(DP.state.detail)
        node.classList.add('dragging')
        return
      }
      if (DP.state.selectedNode) {
        DP.state.selectedNode = ''
        if (DP.hideConfig) DP.hideConfig()
        Array.prototype.forEach.call(root.querySelectorAll('.cv-node.selected'), function (node) { node.classList.remove('selected') })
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
    if (DP.state.drag) {
      var drag = DP.state.drag
      var dx = (event.clientX - drag.startX) / DP.state.viewport.z
      var dy = (event.clientY - drag.startY) / DP.state.viewport.z
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true
      var next = { x: Math.round(drag.x + dx), y: Math.round(drag.y + dy) }
      DP.state.positions[drag.id] = next
      var node = document.querySelector('[data-node="' + drag.id + '"]')
      if (node) {
        node.style.left = next.x + 'px'
        node.style.top = next.y + 'px'
      }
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
    if (DP.state.drag) {
      var drag = DP.state.drag
      DP.state.drag = null
      var node = document.querySelector('[data-node="' + drag.id + '"]')
      if (node) node.classList.remove('dragging')
      if (drag.moved) DP.savePositions()
      DP.render()
      return
    }
    if (DP.state.pan) {
      var pan = DP.state.pan
      DP.state.pan = null
      var root = document.getElementById('cv-root')
      if (root) root.classList.remove('panning')
      if (!pan.moved) {
        DP.state.selectedNode = ''
        DP.render()
      }
    }
  })

  DP.organize = function () {
    // 只重排已在画布上的节点，不把没添加的节点塞回来。
    DP.visibleDefs().forEach(function (def) {
      DP.state.positions[def.id] = { x: def.x, y: def.y }
    })
    DP.savePositions()
    DP.state.fittedFor = ''
    DP.render()
  }
})()
