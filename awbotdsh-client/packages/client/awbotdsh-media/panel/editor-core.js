/**
 * 视频剪辑工作台的纯逻辑层（浏览器版）：与 panel/editor-core.ts 行为一致。
 *
 * editor-core.ts 是唯一权威实现（带类型，供测试与 Agent 工具使用）；本文件是去类型后的
 * 浏览器副本，供面板直接加载，挂到 window.EditorCore。改动时两份必须同步，
 * 一致性由 tests/editor-core.host.spec.ts 的用例约束。
 */
(function () {
  'use strict'

  var MIN_CLIP_US = 100000
  var MAX_UNDO = 50

  /** 片段类型 → 应放置的轨道类型：audio 只进音频轨，text 只进文字轨，video / image 只进视频轨。 */
  function trackKindForClipKind(clipKind) {
    if (clipKind === 'audio') return 'audio'
    if (clipKind === 'text') return 'text'
    return 'video'
  }

  /** 轨道类型的中文名，用于错误提示。 */
  function trackKindLabel(trackKind) {
    return trackKind === 'audio' ? '音频轨道' : trackKind === 'text' ? '文字轨道' : '视频轨道'
  }

  /** 片段类型的中文名，用于错误提示。 */
  function clipKindLabel(clipKind) {
    return clipKind === 'audio' ? '音频片段' : clipKind === 'text' ? '文字片段' : clipKind === 'image' ? '图片片段' : '视频片段'
  }

  /** 片段类型与轨道类型必须匹配；不匹配时抛出中文错误（与 panel/editor-core.ts 的 assertClipFitsTrack 一致）。 */
  function assertClipFitsTrack(clipKind, trackKind, trackName) {
    if (trackKindForClipKind(clipKind) === trackKind) return
    throw new Error(clipKindLabel(clipKind) + '不能放到' + trackKindLabel(trackKind) + (trackName ? '「' + trackName + '」' : '') + '上')
  }

  function createDocument(input) {
    input = input || {}
    return {
      width: input.width || 1080,
      height: input.height || 1920,
      fps: input.fps || 30,
      tracks: [
        { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
        { id: 'audio-1', kind: 'audio', name: '音频 1', locked: false, muted: false, hidden: false },
        { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false }
      ],
      clips: [],
      playheadUs: 0,
      undo: [],
      redo: []
    }
  }

  function documentDurationUs(document) {
    return document.clips.reduce(function (end, clip) { return Math.max(end, clip.startUs + clip.durationUs) }, 0)
  }

  function clipsOfTrack(document, trackId) {
    return document.clips.filter(function (clip) { return clip.trackId === trackId })
      .sort(function (left, right) { return left.startUs - right.startUs })
  }

  function snapshot(document) {
    return {
      tracks: document.tracks,
      clips: document.clips,
      playheadUs: document.playheadUs,
      markers: document.markers,
      inUs: document.inUs,
      outUs: document.outUs
    }
  }

  function commit(document, next) {
    var history = document.undo.concat([snapshot(document)]).slice(-MAX_UNDO)
    return Object.assign({}, document, next, { undo: history, redo: [] })
  }

  function undo(document) {
    var previous = document.undo[document.undo.length - 1]
    if (previous === undefined) return document
    return Object.assign({}, document, previous, {
      undo: document.undo.slice(0, -1),
      redo: document.redo.concat([snapshot(document)])
    })
  }

  function redo(document) {
    var next = document.redo[document.redo.length - 1]
    if (next === undefined) return document
    return Object.assign({}, document, next, {
      undo: document.undo.concat([snapshot(document)]),
      redo: document.redo.slice(0, -1)
    })
  }

  function collapseHistory(document, origin) {
    var depth = origin.undo.length
    return Object.assign({}, document, {
      undo: origin.undo.slice(0, depth).concat([snapshot(origin)]).slice(-MAX_UNDO),
      redo: []
    })
  }

  var clipCounter = 0
  /**
   * 生成片段 id：自增序号，并与文档里已有的片段 id 去重
   * （草稿/工程读入的片段 id 可能恰好也叫 clip-1）。
   */
  function nextClipId(document) {
    var taken = {}
    var clips = (document && document.clips) || []
    for (var i = 0; i < clips.length; i += 1) taken[clips[i].id] = true
    var id = ''
    do {
      clipCounter += 1
      id = 'clip-' + clipCounter
    } while (taken[id])
    return id
  }

  function overlapping(document, trackId, startUs, durationUs, excludedId) {
    return document.clips.filter(function (clip) {
      return clip.trackId === trackId && clip.id !== excludedId &&
        startUs < clip.startUs + clip.durationUs && clip.startUs < startUs + durationUs
    })
  }

  function addClip(document, input) {
    var track = document.tracks.filter(function (item) { return item.id === input.trackId })[0]
    if (track === undefined) throw new Error('轨道 ' + input.trackId + ' 不存在')
    if (track.locked) throw new Error('轨道「' + track.name + '」已锁定')
    assertClipFitsTrack(input.kind, track.kind, track.name)
    if (input.durationUs < MIN_CLIP_US) throw new Error('片段至少 ' + MIN_CLIP_US / 1000000 + ' 秒')
    if (input.startUs < 0) throw new Error('开始时间不能为负')
    if (input.speed < 0.1 || input.speed > 10) throw new Error('速度范围是 0.1-10')
    if (input.volume < 0 || input.volume > 2) throw new Error('音量范围是 0-2')
    var clash = overlapping(document, input.trackId, input.startUs, input.durationUs)
    if (clash.length > 0) throw new Error('轨道「' + track.name + '」在该时间段已有片段「' + (clash[0].name || '') + '」，请换层或移动')
    var clip = Object.assign({}, input, { id: nextClipId(document) })
    return { document: commit(document, { clips: document.clips.concat([clip]) }), clip: clip }
  }

  function removeClip(document, clipId) {
    var exists = document.clips.some(function (clip) { return clip.id === clipId })
    if (!exists) return document
    return commit(document, { clips: document.clips.filter(function (clip) { return clip.id !== clipId }) })
  }

  function updateClip(document, clipId, patch) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var next = Object.assign({}, current, patch)
    var track = document.tracks.filter(function (item) { return item.id === next.trackId })[0]
    if (track === undefined) throw new Error('轨道 ' + next.trackId + ' 不存在')
    if (track.locked) throw new Error('轨道「' + track.name + '」已锁定')
    assertClipFitsTrack(next.kind, track.kind, track.name)
    if (next.startUs < 0) throw new Error('开始时间不能为负')
    if (next.durationUs < MIN_CLIP_US) throw new Error('片段至少 ' + MIN_CLIP_US / 1000000 + ' 秒')
    if (next.speed < 0.1 || next.speed > 10) throw new Error('速度范围是 0.1-10')
    if (next.volume < 0 || next.volume > 2) throw new Error('音量范围是 0-2')
    if (next.scale !== undefined && (next.scale < 1 || next.scale > 1000)) throw new Error('缩放范围是 1-1000')
    if (next.opacity !== undefined && (next.opacity < 0 || next.opacity > 1)) throw new Error('混合不透明度范围是 0-1')
    if (next.rotation !== undefined && (next.rotation < -3600 || next.rotation > 3600)) throw new Error('旋转角度范围是 -3600 到 3600')
    if (next.fadeInUs !== undefined && (next.fadeInUs < 0 || next.fadeInUs > next.durationUs)) throw new Error('淡入时长不能超过片段时长')
    if (next.fadeOutUs !== undefined && (next.fadeOutUs < 0 || next.fadeOutUs > next.durationUs)) throw new Error('淡出时长不能超过片段时长')
    if (next.voiceBeautifyLevel !== undefined && (next.voiceBeautifyLevel < 0 || next.voiceBeautifyLevel > 100)) throw new Error('人声美化强度范围是 0-100')
    if (next.fadeInCurve !== undefined && !isFadeCurve(next.fadeInCurve)) throw new Error('淡入曲线无效')
    if (next.fadeOutCurve !== undefined && !isFadeCurve(next.fadeOutCurve)) throw new Error('淡出曲线无效')
    if (next.eqBass !== undefined && (next.eqBass < -12 || next.eqBass > 12)) throw new Error('低频增益范围是 -12 到 12')
    if (next.eqMid !== undefined && (next.eqMid < -12 || next.eqMid > 12)) throw new Error('中频增益范围是 -12 到 12')
    if (next.eqTreble !== undefined && (next.eqTreble < -12 || next.eqTreble > 12)) throw new Error('高频增益范围是 -12 到 12')
    if (next.exposure !== undefined && (next.exposure < -2 || next.exposure > 2)) throw new Error('曝光范围是 -2 到 2')
    if (next.contrast !== undefined && (next.contrast < -50 || next.contrast > 50)) throw new Error('对比度范围是 -50 到 50')
    if (next.saturation !== undefined && (next.saturation < -100 || next.saturation > 100)) throw new Error('饱和度范围是 -100 到 100')
    if (next.temperature !== undefined && (next.temperature < -50 || next.temperature > 50)) throw new Error('色温范围是 -50 到 50')
    if (next.tint !== undefined && (next.tint < -50 || next.tint > 50)) throw new Error('色调范围是 -50 到 50')
    if (next.blendMode !== undefined && !isBlendMode(next.blendMode)) throw new Error('混合模式无效')
    if (next.fontSize !== undefined && (next.fontSize < 10 || next.fontSize > 600)) throw new Error('字号范围是 10-600')
    if (next.color !== undefined && !isHexColor(next.color)) throw new Error('文字颜色格式无效')
    if (next.outlineColor !== undefined && !isHexColor(next.outlineColor)) throw new Error('描边颜色格式无效')
    if (next.outlineWidth !== undefined && (next.outlineWidth < 0 || next.outlineWidth > 40)) throw new Error('描边宽度范围是 0-40')
    var clash = overlapping(document, next.trackId, next.startUs, next.durationUs, clipId)
    if (clash.length > 0) throw new Error('该时间段已有片段「' + (clash[0].name || '') + '」')
    return commit(document, {
      clips: document.clips.map(function (clip) { return clip.id === clipId ? next : clip })
    })
  }

  function splitClip(document, clipId, positionUs) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var offset = positionUs - current.startUs
    if (offset < MIN_CLIP_US || current.durationUs - offset < MIN_CLIP_US) throw new Error('切割点离片段边缘太近')
    var left = Object.assign({}, current, { durationUs: offset })
    var right = Object.assign({}, current, {
      id: nextClipId(document),
      startUs: positionUs,
      durationUs: current.durationUs - offset,
      trimStartUs: current.trimStartUs + Math.round(offset * current.speed)
    })
    return commit(document, {
      clips: document.clips.reduce(function (all, clip) {
        return clip.id === clipId ? all.concat([left, right]) : all.concat([clip])
      }, [])
    })
  }

  function seek(document, playheadUs) {
    return Object.assign({}, document, { playheadUs: Math.max(0, Math.round(playheadUs)) })
  }

  function moveClip(document, clipId, trackId, startUs) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var track = document.tracks.filter(function (item) { return item.id === trackId })[0]
    if (track === undefined) throw new Error('轨道 ' + trackId + ' 不存在')
    if (track.locked) throw new Error('轨道「' + track.name + '」已锁定')
    assertClipFitsTrack(current.kind, track.kind, track.name)
    var start = Math.max(0, Math.round(startUs))
    var clash = overlapping(document, trackId, start, current.durationUs, clipId)
    if (clash.length > 0) throw new Error('轨道「' + track.name + '」在该时间段已有片段「' + (clash[0].name || '') + '」')
    return commit(document, {
      clips: document.clips.map(function (clip) {
        return clip.id === clipId ? Object.assign({}, clip, { trackId: trackId, startUs: start }) : clip
      })
    })
  }

  function moveClips(document, clipIds, deltaUs) {
    var ids = {}
    clipIds.forEach(function (id) { ids[id] = true })
    var moving = document.clips.filter(function (clip) { return ids[clip.id] })
    if (moving.length === 0 || deltaUs === 0) return document
    var minStart = Math.min.apply(null, moving.map(function (clip) { return clip.startUs }))
    var delta = Math.max(deltaUs, -minStart)
    var shifted = moving.map(function (clip) { return Object.assign({}, clip, { startUs: clip.startUs + delta }) })
    var still = document.clips.filter(function (clip) { return !ids[clip.id] })
    shifted.forEach(function (clip) {
      var track = document.tracks.filter(function (item) { return item.id === clip.trackId })[0]
      if (track === undefined || track.locked) throw new Error('轨道「' + (track ? track.name : clip.trackId) + '」已锁定')
      var clash = still.filter(function (other) {
        return other.trackId === clip.trackId && clip.startUs < other.startUs + other.durationUs && other.startUs < clip.startUs + clip.durationUs
      })[0]
      if (clash !== undefined) throw new Error('轨道「' + track.name + '」上有片段「' + clash.name + '」挡住去路')
    })
    var byId = {}
    shifted.forEach(function (clip) { byId[clip.id] = clip })
    return commit(document, { clips: document.clips.map(function (clip) { return byId[clip.id] || clip }) })
  }

  function rippleDelete(document, clipId) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) return document
    var gapEnd = current.startUs + current.durationUs
    var clips = document.clips.filter(function (clip) { return clip.id !== clipId })
      .map(function (clip) {
        return clip.trackId === current.trackId && clip.startUs >= gapEnd
          ? Object.assign({}, clip, { startUs: Math.max(0, clip.startUs - current.durationUs) })
          : clip
      })
    return commit(document, { clips: clips })
  }

  function duplicateClip(document, clipId) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var start = current.startUs + current.durationUs
    for (var attempt = 0; attempt < 60 && overlapping(document, current.trackId, start, current.durationUs).length > 0; attempt += 1) {
      start += current.durationUs
    }
    if (overlapping(document, current.trackId, start, current.durationUs).length > 0) throw new Error('同一层没有足够的空位放副本')
    var clip = Object.assign({}, current, { id: nextClipId(document), startUs: start })
    return { document: commit(document, { clips: document.clips.concat([clip]) }), clip: clip }
  }

  function trimClip(document, clipId, edge, deltaUs, origin) {
    var current = document.clips.filter(function (clip) { return clip.id === clipId })[0]
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    if (edge === 'end') {
      var durationUs = Math.max(MIN_CLIP_US, origin.durationUs + Math.round(deltaUs))
      return updateClip(document, clipId, { durationUs: durationUs })
    }
    var minDelta = -origin.startUs
    var maxExtendLeft = origin.kind === 'text' ? 0 : -origin.trimStartUs / origin.speed
    var delta = Math.max(minDelta, Math.max(maxExtendLeft, Math.min(origin.durationUs - MIN_CLIP_US, deltaUs)))
    return updateClip(document, clipId, {
      startUs: origin.startUs + Math.round(delta),
      durationUs: origin.durationUs - Math.round(delta),
      trimStartUs: Math.max(0, origin.trimStartUs + Math.round(delta * origin.speed))
    })
  }

  function addTrack(document, kind) {
    var count = document.tracks.filter(function (track) { return track.kind === kind }).length + 1
    var name = kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文字'
    var track = { id: kind + '-' + count + '-' + Date.now().toString(36), kind: kind, name: name + ' ' + count, locked: false, muted: false, hidden: false }
    return commit(document, { tracks: document.tracks.concat([track]) })
  }

  function removeTrack(document, trackId) {
    var track = document.tracks.filter(function (item) { return item.id === trackId })[0]
    if (track === undefined) throw new Error('轨道 ' + trackId + ' 不存在')
    if (document.clips.some(function (clip) { return clip.trackId === trackId })) throw new Error('轨道「' + track.name + '」上还有片段，先清空再删除')
    if (document.tracks.length <= 1) throw new Error('至少保留一条轨道')
    return commit(document, { tracks: document.tracks.filter(function (item) { return item.id !== trackId }) })
  }

  function renameTrack(document, trackId, name) {
    var clean = String(name || '').trim().slice(0, 40)
    if (clean === '') throw new Error('轨道名不能为空')
    if (!document.tracks.some(function (item) { return item.id === trackId })) throw new Error('轨道 ' + trackId + ' 不存在')
    return commit(document, {
      tracks: document.tracks.map(function (item) { return item.id === trackId ? Object.assign({}, item, { name: clean }) : item })
    })
  }

  /* ── 视频片段：分离音频 / 人声分离 ── */

  /**
   * 分离角色的中文名，用于片段命名与界面提示。
   * @param {string} role - audio / vocal / accompaniment。
   * @returns {string} 中文名。
   */
  function separationRoleLabel(role) {
    return role === 'vocal' ? '人声' : role === 'accompaniment' ? '伴奏' : '音频'
  }

  /**
   * 分离产物的片段显示名：去掉原素材扩展名，拼上角色后缀（如「镜头.mp4」→「镜头-音频」），最长 80 字。
   * @param {string} sourceName - 原视频片段名。
   * @param {string} role - 产物角色。
   * @returns {string} 新片段显示名。
   */
  function separationClipName(sourceName, role) {
    var raw = String(sourceName === undefined || sourceName === null ? '' : sourceName).trim()
    var withoutExt = raw.replace(/\.[A-Za-z0-9]{1,8}$/u, '')
    var base = (withoutExt === '' ? raw : withoutExt) || '视频'
    return base.slice(0, 74) + '-' + separationRoleLabel(role)
  }

  /**
   * 是否为可执行「分离音频 / 人声分离」的片段：必须是视频片段且带素材路径。
   * 音频、图片、文字片段都返回 false，右键菜单据此显示/隐藏两项。
   * @param {object} clip - 待判断的片段（可为空）。
   * @returns {boolean} 可分离时为 true。
   */
  function canSeparateAudio(clip) {
    if (!clip) return false
    return clip.kind === 'video' && String(clip.path === undefined || clip.path === null ? '' : clip.path).trim() !== ''
  }

  /**
   * 在指定轨道上从 startUs 起找第一个不重叠的起点：先试原位置，冲突时每次后移一个片段时长（最多 60 次）。
   * 与面板 addClipAt 的找空隙方式一致。
   * @param {object} document - 当前文档。
   * @param {string} trackId - 目标轨道 id。
   * @param {number} startUs - 期望起点（微秒）。
   * @param {number} durationUs - 片段时长（微秒）。
   * @returns {number} 可放置的起点；找不到时抛中文错误。
   */
  function findFreeStart(document, trackId, startUs, durationUs) {
    var start = Math.max(0, Math.round(startUs))
    for (var attempt = 0; attempt < 60 && overlapping(document, trackId, start, durationUs).length > 0; attempt += 1) {
      start += durationUs
    }
    if (overlapping(document, trackId, start, durationUs).length > 0) throw new Error('音频轨道没有足够的空位放置分离结果，请先整理时间线')
    return start
  }

  /**
   * 把分离出来的音频产物加到文档上：
   * - 每个产物优先落到与视频片段同一时间的空闲音频轨（未锁定、该区间无重叠）；
   * - 现有音频轨都被占用时自动新建一条音频轨；
   * - 新片段 kind='audio'、startUs 尽量与视频片段一致，时长相同，volume=1，原视频片段保持不变；
   * - 整次分离只记一条撤销历史。
   * @param {object} document - 当前文档。
   * @param {string} sourceClipId - 被分离的视频片段 id。
   * @param {Array<{path:string,name?:string,role?:string}>} files - 分离产物。
   * @returns {{document: object, tracks: object[], clips: object[]}} 新文档与新增的轨道/片段。
   */
  function planSeparatedClips(document, sourceClipId, files) {
    var source = document.clips.filter(function (clip) { return clip.id === sourceClipId })[0]
    if (source === undefined) throw new Error('片段 ' + sourceClipId + ' 不存在')
    if (source.kind !== 'video') throw new Error('只有视频片段支持分离音频或人声分离')
    if (!files || files.length === 0) throw new Error('没有可添加的分离结果')
    var durationUs = Math.max(MIN_CLIP_US, Math.round(source.durationUs))
    var tracks = document.tracks.slice()
    var clips = document.clips.slice()
    var createdTracks = []
    var createdClips = []
    files.forEach(function (file) {
      var filePath = String(file && file.path !== undefined && file.path !== null ? file.path : '').trim()
      if (filePath === '') throw new Error('分离结果缺少文件路径')
      var role = file.role === 'vocal' || file.role === 'accompaniment' ? file.role : 'audio'
      var name = String(file && file.name !== undefined && file.name !== null ? file.name : '').trim() || separationClipName(source.name, role)
      var working = Object.assign({}, document, { tracks: tracks, clips: clips })
      // 第一条在该区间空闲的音频轨；找不到就新建一条音频轨，保证新片段与视频片段对齐。
      var track = tracks.filter(function (item) {
        return item.kind === 'audio' && !item.locked && overlapping(working, item.id, source.startUs, durationUs).length === 0
      })[0]
      if (track === undefined) {
        var count = tracks.filter(function (item) { return item.kind === 'audio' }).length + 1
        track = {
          id: 'audio-' + count + '-' + Date.now().toString(36),
          kind: 'audio',
          name: '音频 ' + count,
          locked: false,
          muted: false,
          hidden: false
        }
        tracks = tracks.concat([track])
        createdTracks.push(track)
        working = Object.assign({}, document, { tracks: tracks, clips: clips })
      }
      assertClipFitsTrack('audio', track.kind, track.name)
      var startUs = findFreeStart(working, track.id, source.startUs, durationUs)
      var clip = {
        id: nextClipId({ clips: clips }),
        trackId: track.id,
        name: name.slice(0, 80),
        path: filePath,
        kind: 'audio',
        startUs: startUs,
        durationUs: durationUs,
        trimStartUs: 0,
        speed: 1,
        volume: 1,
        text: ''
      }
      clips = clips.concat([clip])
      createdClips.push(clip)
    })
    return {
      document: commit(document, { tracks: tracks, clips: clips }),
      tracks: createdTracks,
      clips: createdClips
    }
  }

  function fitView(document, viewportPx, paddingPx) {
    paddingPx = paddingPx || 32
    var durationUs = Math.max(1000000, documentDurationUs(document))
    var usable = Math.max(120, viewportPx - paddingPx * 2)
    var pixelsPerSecond = Math.min(4000, Math.max(2, (usable / durationUs) * 1000000))
    return { pixelsPerSecond: pixelsPerSecond, scrollUs: 0 }
  }

  function snapUs(document, rawUs, toleranceUs, excludedId) {
    var targets = [0, document.playheadUs]
    document.clips.forEach(function (clip) {
      if (clip.id === excludedId) return
      targets.push(clip.startUs, clip.startUs + clip.durationUs)
    })
    var best = Math.max(0, rawUs)
    var distance = toleranceUs + 1
    targets.forEach(function (target) {
      var gap = Math.abs(target - rawUs)
      if (gap <= toleranceUs && gap < distance) { distance = gap; best = target }
    })
    return best
  }

  function usToPx(view, us) {
    return ((us - view.scrollUs) / 1000000) * view.pixelsPerSecond
  }

  function pxToUs(view, px) {
    return Math.max(0, Math.round(view.scrollUs + (px / view.pixelsPerSecond) * 1000000))
  }

  function zoom(view, factor, anchorUs) {
    var pixelsPerSecond = Math.min(4000, Math.max(2, view.pixelsPerSecond * factor))
    var anchorPx = usToPx(view, anchorUs)
    var scrollUs = Math.max(0, Math.round(anchorUs - (anchorPx / pixelsPerSecond) * 1000000))
    return { pixelsPerSecond: pixelsPerSecond, scrollUs: scrollUs }
  }

  function timecode(us, withMillis) {
    var total = Math.max(0, us)
    var hours = Math.floor(total / 3600000000)
    var minutes = Math.floor((total % 3600000000) / 60000000)
    var seconds = Math.floor((total % 60000000) / 1000000)
    var millis = Math.floor((total % 1000000) / 1000)
    function pad(value, size) { return String(value).padStart(size || 2, '0') }
    return pad(hours) + ':' + pad(minutes) + ':' + pad(seconds) + (withMillis ? '.' + pad(millis, 3) : '')
  }

  function clipAtPlayhead(document, trackId) {
    return clipsOfTrack(document, trackId).filter(function (clip) {
      return document.playheadUs >= clip.startUs && document.playheadUs < clip.startUs + clip.durationUs
    })[0]
  }

  /* ── 预览：按轨道配置（隐藏 / 静音 / 多视频轨 / 音频轨）挑选播放头处的画面与声音 ── */

  /**
   * 预览音量：与导出渲染的 gain() 同一口径（见 src/tools/aipddcut/editor-render.ts），
   * 缺省按 1；非正数或非法值按 0（静音）；上限 2（EditorClip.volume 的合法范围）。
   */
  function previewClipVolume(volume) {
    if (volume === undefined || volume === null) return 1
    var value = Number(volume)
    if (!isFinite(value) || value <= 0) return 0
    return Math.min(2, value)
  }

  /** 片段覆盖播放头：playheadUs ∈ [startUs, startUs + durationUs)。 */
  function coversPlayhead(document, clip) {
    return document.playheadUs >= clip.startUs && document.playheadUs < clip.startUs + clip.durationUs
  }

  /** 轨道索引表：id → { track, index }。 */
  function trackIndexById(document) {
    var byId = {}
    var tracks = (document && document.tracks) || []
    for (var index = 0; index < tracks.length; index += 1) byId[tracks[index].id] = { track: tracks[index], index: index }
    return byId
  }

  /**
   * 预览画面图层：所有未隐藏轨道上、覆盖播放头且带素材路径的图片/视频片段，
   * 顺序与导出渲染 renderMp4 的叠加顺序一致（按 document.clips 顺序，后出现的盖在上面）。
   * 轨道的静音只影响声音，不影响画面。
   */
  function previewVisualLayers(document) {
    var entries = []
    var tracks = trackIndexById(document)
    var clips = (document && document.clips) || []
    for (var i = 0; i < clips.length; i += 1) {
      var clip = clips[i]
      if (clip.kind !== 'video' && clip.kind !== 'image') continue
      if (String(clip.path || '') === '') continue
      if (!coversPlayhead(document, clip)) continue
      var info = tracks[clip.trackId]
      if (!info || info.track.hidden === true) continue
      // 历史文档里轨道类型与片段类型不匹配（如视频片段落在音频轨）时不当画面渲染。
      if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
      entries.push({ trackId: clip.trackId, trackIndex: info.index, clip: clip })
    }
    return entries
  }

  /**
   * 预览声音条目：所有未静音、未隐藏轨道上覆盖播放头的音频片段（多轨即混音同时播放）。
   * 与导出渲染一致（只混音频轨道，忽略视频轨的声音），视频轨在预览里永远静音。
   */
  function previewAudioLayers(document) {
    var entries = []
    var tracks = trackIndexById(document)
    var clips = (document && document.clips) || []
    for (var i = 0; i < clips.length; i += 1) {
      var clip = clips[i]
      if (clip.kind !== 'audio') continue
      if (String(clip.path || '') === '') continue
      if (!coversPlayhead(document, clip)) continue
      var info = tracks[clip.trackId]
      if (!info || info.track.hidden === true || info.track.muted === true) continue
      if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
      entries.push({ trackId: clip.trackId, trackIndex: info.index, clip: clip, volume: previewClipVolume(clip.volume) })
    }
    return entries
  }

  /** 预览文字图层：所有未隐藏轨道上覆盖播放头且有内容的文字片段，按导出烧录顺序排列。 */
  function previewTextLayers(document) {
    var entries = []
    var tracks = trackIndexById(document)
    var clips = (document && document.clips) || []
    for (var i = 0; i < clips.length; i += 1) {
      var clip = clips[i]
      if (clip.kind !== 'text' || !clip.text) continue
      if (!coversPlayhead(document, clip)) continue
      var info = tracks[clip.trackId]
      if (!info || info.track.hidden === true) continue
      if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
      entries.push({ trackId: clip.trackId, trackIndex: info.index, clip: clip })
    }
    return entries
  }

  /* ── 向导式计算：淡入淡出曲线 / 分贝换算 / 均衡器预设 / 混合模式 / 响度增益 ── */

  var FADE_CURVES = ['linear', 'easeIn', 'easeOut', 'smooth']

  /** 是否为合法淡入淡出曲线名。 */
  function isFadeCurve(value) {
    return typeof value === 'string' && FADE_CURVES.indexOf(value) !== -1
  }

  /** 淡入 / 淡出在某进度处的增益系数（0–1）；progress 先钳制到 0..1。 */
  function fadeGain(curve, progress) {
    var p = Math.min(1, Math.max(0, isFinite(progress) ? progress : 0))
    if (curve === 'easeIn') return p * p * p
    if (curve === 'easeOut') return 1 - (1 - p) * (1 - p) * (1 - p)
    if (curve === 'smooth') return p * p * (3 - 2 * p)
    return p
  }

  /** 分贝 → 线性增益；-59.5dB 及以下视为静音。 */
  function dbToLinear(db) {
    if (db <= -59.5) return 0
    return Math.pow(10, db / 20)
  }

  /** 线性增益 → 分贝（钳制到 -60..12）；0.0001 及以下视为静音（-60dB）。 */
  function linearToDb(value) {
    if (value <= 0.0001) return -60
    return Math.min(12, Math.max(-60, 20 * Math.log10(value)))
  }

  /** 5 个均衡器预设（参照 Editroom）：清晰人声 / 背景音乐 / 电话音 / 更饱满 / 更清脆。 */
  var EQ_PRESETS = [
    { name: 'clearerVoice', bass: -2, mid: 1.5, treble: 2.5, cutRumble: true },
    { name: 'backgroundMusic', bass: 1, mid: -4, treble: 1.5, cutRumble: false },
    { name: 'phoneCall', bass: -12, mid: 4, treble: -12, cutRumble: true },
    { name: 'fuller', bass: 3, mid: -1, treble: -3, cutRumble: false },
    { name: 'crisper', bass: -1, mid: 1, treble: 4, cutRumble: false }
  ]

  /** 把均衡器预设应用到片段上（经 updateClip 写入，返回新文档）；预设名未知时抛错。 */
  function applyEqPreset(document, clipId, presetName) {
    var preset = EQ_PRESETS.filter(function (item) { return item.name === presetName })[0]
    if (preset === undefined) throw new Error('均衡器预设 ' + presetName + ' 不存在')
    return updateClip(document, clipId, {
      eqBass: preset.bass,
      eqMid: preset.mid,
      eqTreble: preset.treble,
      eqCutRumble: preset.cutRumble
    })
  }

  /** 18 种混合模式（与 CSS mix-blend-mode 及剪映混合列表对应）。 */
  var BLEND_MODES = [
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
    'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion',
    'hue', 'saturation', 'color', 'luminosity', 'plusDarker', 'plusLighter'
  ]

  /** 是否为合法混合模式名。 */
  function isBlendMode(value) {
    return typeof value === 'string' && BLEND_MODES.indexOf(value) !== -1
  }

  /** 是否为 #rrggbb 颜色字符串（不区分大小写）。 */
  function isHexColor(value) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
  }

  /** 响度统一的目标增益（dB）：目标响度减去素材响度，钳制到 -60..40。 */
  function estimateLoudnessGain(lufs, targetLufs) {
    return Math.max(-60, Math.min(40, targetLufs - lufs))
  }

  var api = {
    MIN_CLIP_US: MIN_CLIP_US,
    createDocument: createDocument,
    documentDurationUs: documentDurationUs,
    clipsOfTrack: clipsOfTrack,
    undo: undo,
    redo: redo,
    collapseHistory: collapseHistory,
    nextClipId: nextClipId,
    overlapping: overlapping,
    trackKindForClipKind: trackKindForClipKind,
    assertClipFitsTrack: assertClipFitsTrack,
    addClip: addClip,
    removeClip: removeClip,
    updateClip: updateClip,
    splitClip: splitClip,
    seek: seek,
    moveClip: moveClip,
    moveClips: moveClips,
    rippleDelete: rippleDelete,
    duplicateClip: duplicateClip,
    trimClip: trimClip,
    addTrack: addTrack,
    removeTrack: removeTrack,
    renameTrack: renameTrack,
    separationRoleLabel: separationRoleLabel,
    separationClipName: separationClipName,
    canSeparateAudio: canSeparateAudio,
    findFreeStart: findFreeStart,
    planSeparatedClips: planSeparatedClips,
    fitView: fitView,
    snapUs: snapUs,
    usToPx: usToPx,
    pxToUs: pxToUs,
    zoom: zoom,
    timecode: timecode,
    clipAtPlayhead: clipAtPlayhead,
    previewClipVolume: previewClipVolume,
    previewVisualLayers: previewVisualLayers,
    previewAudioLayers: previewAudioLayers,
    previewTextLayers: previewTextLayers,
    FADE_CURVES: FADE_CURVES,
    isFadeCurve: isFadeCurve,
    fadeGain: fadeGain,
    dbToLinear: dbToLinear,
    linearToDb: linearToDb,
    EQ_PRESETS: EQ_PRESETS,
    applyEqPreset: applyEqPreset,
    BLEND_MODES: BLEND_MODES,
    isBlendMode: isBlendMode,
    isHexColor: isHexColor,
    estimateLoudnessGain: estimateLoudnessGain
  }
  // 浏览器里挂到 window 供面板脚本使用；测试环境（无 window）下作为模块导出。
  if (typeof window !== 'undefined') window.EditorCore = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
