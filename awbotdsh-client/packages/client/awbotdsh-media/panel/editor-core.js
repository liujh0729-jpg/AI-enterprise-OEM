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
    fitView: fitView,
    snapUs: snapUs,
    usToPx: usToPx,
    pxToUs: pxToUs,
    zoom: zoom,
    timecode: timecode,
    clipAtPlayhead: clipAtPlayhead,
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
