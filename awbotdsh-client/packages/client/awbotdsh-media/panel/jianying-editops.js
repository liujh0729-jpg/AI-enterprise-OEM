/**
 * 剪映专业版 5.9 风格剪辑器：标记、入出点、关闭空隙、倒放 / 定格帧、剪辑点跳转、
 * 淡入淡出增益曲线与草稿体检辅助（浏览器版纯函数模块）。
 *
 * 与 panel/editor-core.js 相同的时间线文档约定：所有操作返回新文档、不修改入参；
 * 文档在 EditorDocument 基础上新增以下可选字段：
 *   - markers?: Array<{ id: string, timeUs: number, name: string, color: string }>
 *   - inUs?: number、outUs?: number（入出点，微秒；outUs 大于 inUs）
 *   - 片段可选字段：reversed?: boolean、freezeFrame?: boolean、fadeInUs / fadeOutUs / fadeInCurve / fadeOutCurve
 *
 * 纯 ES5（只用 var / function），加载后挂到 window.JianyingEditOps，不依赖 window.EditorCore。
 */
(function () {
  'use strict'

  var MAX_UNDO = 50
  var MARKER_COLORS = ['white', 'yellow', 'green', 'blue', 'purple', 'red']
  var MARKER_COLOR_HEX = {
    white: '#EDEDEA',
    yellow: '#F2B33D',
    green: '#6CC08B',
    blue: '#5B9BF0',
    purple: '#B07CF0',
    red: '#F0503C'
  }
  var FADE_CURVES = ['linear', 'easeIn', 'easeOut', 'smooth']
  var MIN_CUT_US = 100000

  // ---------------------------------------------------------------------------
  // 内部工具：与 editor-core 保持一致（snapshot / commit / 时长 / 轨道片段）
  // ---------------------------------------------------------------------------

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

  /** 提交一次修改：上一版进 undo，清空 redo，undo 栈有上限。 */
  function commit(document, next) {
    var undoStack = (document && document.undo) || []
    var history = undoStack.concat([snapshot(document)]).slice(-MAX_UNDO)
    return Object.assign({}, document, next, { undo: history, redo: [] })
  }

  function documentDurationUs(document) {
    var clips = (document && document.clips) || []
    var end = 0
    for (var i = 0; i < clips.length; i += 1) {
      var clipEnd = clips[i].startUs + clips[i].durationUs
      if (clipEnd > end) end = clipEnd
    }
    return end
  }

  /** 一层的片段按起点排序（返回新数组，不改文档）。 */
  function clipsOfTrack(document, trackId) {
    var clips = (document && document.clips) || []
    return clips.filter(function (clip) { return clip.trackId === trackId })
      .sort(function (left, right) { return left.startUs - right.startUs })
  }

  function findClip(document, clipId) {
    var clips = (document && document.clips) || []
    for (var i = 0; i < clips.length; i += 1) {
      if (clips[i].id === clipId) return clips[i]
    }
    return undefined
  }

  function findTrack(document, trackId) {
    var tracks = (document && document.tracks) || []
    for (var i = 0; i < tracks.length; i += 1) {
      if (tracks[i].id === trackId) return tracks[i]
    }
    return undefined
  }

  function clampStepUs(us) {
    var value = Number(us)
    if (!isFinite(value)) return 0
    return Math.max(0, Math.round(value))
  }

  function sameNumber(left, right) {
    return Math.abs(left - right) < 1e-12
  }

  // ---------------------------------------------------------------------------
  // 1. 标记（Marker）
  // ---------------------------------------------------------------------------

  var markerCounter = 0

  function validMarkerColor(color) {
    return MARKER_COLORS.indexOf(color) >= 0
  }

  function normalizeColor(color) {
    if (typeof color !== 'string' || !validMarkerColor(color)) return 'yellow'
    return color
  }

  function markerIds(document) {
    var taken = {}
    var markers = (document && document.markers) || []
    for (var i = 0; i < markers.length; i += 1) taken[markers[i].id] = true
    return taken
  }

  function nextMarkerId(document) {
    var taken = markerIds(document)
    var id = ''
    do {
      markerCounter += 1
      id = 'mk-' + markerCounter
    } while (taken[id])
    return id
  }

  /** 按 timeUs 升序返回标记列表（缺省 []）；返回新数组，不改文档。 */
  function listMarkers(document) {
    var markers = (document && document.markers) || []
    return markers.map(function (marker) {
      return { id: marker.id, timeUs: marker.timeUs, name: marker.name, color: marker.color }
    }).sort(function (left, right) { return left.timeUs - right.timeUs })
  }

  /**
   * 添加标记。id 为 `mk-<序号>`（与已有 id 去重）；name 默认空串；
   * 颜色只接受 MARKER_COLORS（white/yellow/green/blue/purple/red），非法或省略回退到 'yellow'。
   */
  function addMarker(document, timeUs, name, color) {
    var marker = {
      id: nextMarkerId(document),
      timeUs: clampStepUs(timeUs),
      name: name === undefined || name === null ? '' : String(name),
      color: normalizeColor(color)
    }
    var existing = (document && document.markers) || []
    return commit(document, { markers: existing.concat([marker]) })
  }

  /**
   * 修改标记（timeUs / name / color）；标记不存在抛错 `标记 <id> 不存在`；
   * 颜色不在 MARKER_COLORS 内抛错 `颜色 <color> 不支持`。
   */
  function updateMarker(document, markerId, patch) {
    var markers = (document && document.markers) || []
    var index = -1
    for (var i = 0; i < markers.length; i += 1) {
      if (markers[i].id === markerId) { index = i; break }
    }
    if (index < 0) throw new Error('标记 ' + markerId + ' 不存在')
    var current = markers[index]
    var changes = patch || {}
    var next = Object.assign({}, current)
    if (changes.timeUs !== undefined) next.timeUs = clampStepUs(changes.timeUs)
    if (changes.name !== undefined) next.name = changes.name === null ? '' : String(changes.name)
    if (changes.color !== undefined) {
      if (typeof changes.color !== 'string' || !validMarkerColor(changes.color)) {
        throw new Error('颜色 ' + String(changes.color) + ' 不支持')
      }
      next.color = changes.color
    }
    var updated = markers.slice()
    updated[index] = next
    return commit(document, { markers: updated })
  }

  /** 删除标记；不存在则原样返回文档。 */
  function removeMarker(document, markerId) {
    var markers = (document && document.markers) || []
    var exists = false
    for (var i = 0; i < markers.length; i += 1) {
      if (markers[i].id === markerId) { exists = true; break }
    }
    if (!exists) return document
    return commit(document, {
      markers: markers.filter(function (marker) { return marker.id !== markerId })
    })
  }

  // ---------------------------------------------------------------------------
  // 2. 入出点（In/Out）
  // ---------------------------------------------------------------------------

  function getRange(document) {
    var inUs = document && document.inUs
    var outUs = document && document.outUs
    return {
      inUs: typeof inUs === 'number' && isFinite(inUs) ? inUs : null,
      outUs: typeof outUs === 'number' && isFinite(outUs) ? outUs : null
    }
  }

  /** 设置入点（不早于 0）；已有出点且入点 >= 出点时抛错 `入点必须早于出点`。 */
  function setIn(document, us) {
    var inUs = clampStepUs(us)
    var outUs = document ? document.outUs : undefined
    if (typeof outUs === 'number' && isFinite(outUs) && inUs >= outUs) throw new Error('入点必须早于出点')
    return commit(document, { inUs: inUs })
  }

  /** 设置出点（不早于 0）；已有入点且出点 <= 入点时抛错 `入点必须早于出点`。 */
  function setOut(document, us) {
    var outUs = clampStepUs(us)
    var inUs = document ? document.inUs : undefined
    if (typeof inUs === 'number' && isFinite(inUs) && outUs <= inUs) throw new Error('入点必须早于出点')
    return commit(document, { outUs: outUs })
  }

  /** 清除入出点。 */
  function clearRange(document) {
    return commit(document, { inUs: undefined, outUs: undefined })
  }

  // ---------------------------------------------------------------------------
  // 3. 关闭空隙（Close gaps）
  // ---------------------------------------------------------------------------

  /** us 所在空隙范围（左边界为前一片段结束或 0，右边界为后一片段开始或文档总时长）；不在空隙内返回 null。 */
  function gapAt(document, trackId, us) {
    var at = Number(us)
    if (!isFinite(at)) return null
    var clips = clipsOfTrack(document, trackId)
    var i
    for (i = 0; i < clips.length; i += 1) {
      if (at >= clips[i].startUs && at < clips[i].startUs + clips[i].durationUs) return null
    }
    var startUs = 0
    var endUs = documentDurationUs(document)
    for (i = 0; i < clips.length; i += 1) {
      var clipStart = clips[i].startUs
      var clipEnd = clipStart + clips[i].durationUs
      if (clipEnd <= at) {
        if (clipEnd > startUs) startUs = clipEnd
      } else if (clipStart >= at) {
        if (clipStart < endUs) endUs = clipStart
        break
      }
    }
    if (endUs <= at) return null
    return { startUs: startUs, endUs: endUs }
  }

  /**
   * 关闭 timeUs 处的空隙：找到包含 timeUs 的空隙（timeUs 不在任何片段内），
   * 把空隙右侧的全部片段左移空隙长度，直到填满。
   * gapLength = 右侧第一个片段的 startUs − 左侧最后一个片段的 endUs（左侧无片段时起点为 0）。
   * 没有空隙或轨道不存在则原样返回文档。
   */
  function closeGapAt(document, trackId, timeUs) {
    var track = findTrack(document, trackId)
    if (track === undefined) return document
    var at = clampStepUs(timeUs)
    var clips = clipsOfTrack(document, trackId)
    for (var i = 0; i < clips.length; i += 1) {
      if (at >= clips[i].startUs && at < clips[i].startUs + clips[i].durationUs) return document
    }
    var leftEnd = 0
    var rightStart = null
    for (i = 0; i < clips.length; i += 1) {
      var clipEnd = clips[i].startUs + clips[i].durationUs
      if (clipEnd <= at) {
        if (clipEnd > leftEnd) leftEnd = clipEnd
      } else if (clips[i].startUs > at) {
        rightStart = clips[i].startUs
        break
      }
    }
    if (rightStart === null) return document
    var gapLength = rightStart - leftEnd
    if (gapLength <= 0) return document
    var nextClips = document.clips.map(function (clip) {
      if (clip.trackId !== trackId || clip.startUs < rightStart) return clip
      return Object.assign({}, clip, { startUs: Math.max(0, clip.startUs - gapLength) })
    })
    return commit(document, { clips: nextClips })
  }

  /**
   * 把该轨道所有片段依次紧排到从 0 开始的位置，保持各自顺序与时长，不改其他轨道。
   * 已经紧排（或轨道不存在 / 无片段）时原样返回文档。
   */
  function closeAllGaps(document, trackId) {
    var track = findTrack(document, trackId)
    if (track === undefined) return document
    var clips = clipsOfTrack(document, trackId)
    if (clips.length === 0) return document
    var positions = {}
    var cursor = 0
    var changed = false
    for (var i = 0; i < clips.length; i += 1) {
      if (clips[i].startUs !== cursor) changed = true
      positions[clips[i].id] = cursor
      cursor += clips[i].durationUs
    }
    if (!changed) return document
    var nextClips = document.clips.map(function (clip) {
      if (clip.trackId !== trackId) return clip
      var target = positions[clip.id]
      if (target === undefined || target === clip.startUs) return clip
      return Object.assign({}, clip, { startUs: target })
    })
    return commit(document, { clips: nextClips })
  }

  // ---------------------------------------------------------------------------
  // 4. 倒放 / 定格帧
  // ---------------------------------------------------------------------------

  /** 切换片段倒放：reversed = !current.reversed；片段不存在或轨道锁定抛错。 */
  function toggleReverse(document, clipId) {
    var current = findClip(document, clipId)
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var track = findTrack(document, current.trackId)
    if (track === undefined) throw new Error('轨道 ' + current.trackId + ' 不存在')
    if (track.locked) throw new Error('轨道「' + track.name + '」已锁定')
    return commit(document, {
      clips: document.clips.map(function (clip) {
        return clip.id === clipId ? Object.assign({}, clip, { reversed: !clip.reversed }) : clip
      })
    })
  }

  var clipCounter = 0

  /** 生成与文档内已有片段 id 不重复的 `clip-<序号>`。 */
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

  /**
   * 在播放头处定格：把片段切成左右两段，中间插入 freezeFrame: true 的冻结段（时长 holdUs，至少 100000），
   * 右侧片段与其后同轨片段顺延 holdUs。
   * playheadUs 必须在片段内部且两端都至少留 100000 微秒，否则抛错 `切割点离片段边缘太近`。
   * 原始片段带 reversed: true 时冻结段也保持。
   */
  function freezeAtPlayhead(document, clipId, playheadUs, holdUs) {
    var current = findClip(document, clipId)
    if (current === undefined) throw new Error('片段 ' + clipId + ' 不存在')
    var track = findTrack(document, current.trackId)
    if (track === undefined) throw new Error('轨道 ' + current.trackId + ' 不存在')
    if (track.locked) throw new Error('轨道「' + track.name + '」已锁定')
    var at = Math.round(Number(playheadUs))
    if (!isFinite(at)) throw new Error('切割点离片段边缘太近')
    var offset = at - current.startUs
    if (offset <= 0 || current.durationUs - offset <= 0 || offset < MIN_CUT_US || current.durationUs - offset < MIN_CUT_US) {
      throw new Error('切割点离片段边缘太近')
    }
    var hold = holdUs === undefined || holdUs === null ? 1000000 : Math.round(Number(holdUs))
    if (!isFinite(hold) || hold < MIN_CUT_US) throw new Error('定格时长至少 ' + (MIN_CUT_US / 1000000) + ' 秒')
    var consumed = Math.min(offset, current.durationUs)
    var left = Object.assign({}, current, { durationUs: offset })
    var freeze = Object.assign({}, current, {
      id: nextClipId(document),
      name: (current.name || '') + ' (定格)',
      startUs: at,
      durationUs: hold,
      trimStartUs: current.trimStartUs + Math.round(consumed * current.speed),
      freezeFrame: true
    })
    if (!current.reversed) delete freeze.reversed
    var right = Object.assign({}, current, {
      id: nextClipId(Object.assign({}, document, { clips: document.clips.concat([freeze]) })),
      startUs: at + hold,
      durationUs: current.durationUs - offset,
      trimStartUs: current.trimStartUs + Math.round(offset * current.speed)
    })
    var originalEnd = current.startUs + current.durationUs
    var nextClips = []
    for (var i = 0; i < document.clips.length; i += 1) {
      var clip = document.clips[i]
      if (clip.id === clipId) {
        nextClips.push(left)
        nextClips.push(freeze)
        nextClips.push(right)
      } else if (clip.trackId === current.trackId && clip.startUs >= originalEnd) {
        nextClips.push(Object.assign({}, clip, { startUs: clip.startUs + hold }))
      } else {
        nextClips.push(clip)
      }
    }
    return commit(document, { clips: nextClips })
  }

  /**
   * 音量统一：把所有音频 / 视频片段的 volume 统一设为 1（0dB）。
   * 若所有音频 / 视频片段音量已经相同（含都已为 1）则原样返回文档；
   * 文字片段的音量不参与统一、保持不变。
   */
  function evenOutLevels(document) {
    var clips = (document && document.clips) || []
    var targets = clips.filter(function (clip) { return clip.kind === 'audio' || clip.kind === 'video' })
    if (targets.length === 0) return document
    var firstVolume = targets[0].volume === undefined ? 1 : targets[0].volume
    var allSame = true
    for (var i = 0; i < targets.length; i += 1) {
      var volume = targets[i].volume === undefined ? 1 : targets[i].volume
      if (!sameNumber(volume, firstVolume)) { allSame = false; break }
    }
    if (allSame) return document
    return commit(document, {
      clips: document.clips.map(function (clip) {
        if (clip.kind !== 'audio' && clip.kind !== 'video') return clip
        if (sameNumber(clip.volume === undefined ? 1 : clip.volume, 1)) return clip
        return Object.assign({}, clip, { volume: 1 })
      })
    })
  }

  // ---------------------------------------------------------------------------
  // 5. 剪辑点跳转
  // ---------------------------------------------------------------------------

  /** 所有片段起止时间的去重升序数组（含 0）。 */
  function editPoints(document) {
    var clips = (document && document.clips) || []
    var seen = {}
    var points = [0]
    seen[0] = true
    for (var i = 0; i < clips.length; i += 1) {
      var startUs = clips[i].startUs
      var endUs = clips[i].startUs + clips[i].durationUs
      if (!seen[startUs]) { seen[startUs] = true; points.push(startUs) }
      if (!seen[endUs]) { seen[endUs] = true; points.push(endUs) }
    }
    points.sort(function (left, right) { return left - right })
    return points
  }

  /** 严格小于 us 的最大剪辑点，没有则 0。 */
  function previousEditPoint(document, us) {
    var target = Number(us)
    var points = editPoints(document)
    var best = null
    for (var i = 0; i < points.length; i += 1) {
      if (points[i] < target && (best === null || points[i] > best)) best = points[i]
    }
    return best === null ? 0 : best
  }

  /** 严格大于 us 的最小剪辑点，没有则返回文档总时长（最后片段结束点）。 */
  function nextEditPoint(document, us) {
    var target = Number(us)
    var points = editPoints(document)
    for (var i = 0; i < points.length; i += 1) {
      if (points[i] > target) return points[i]
    }
    return documentDurationUs(document)
  }

  // ---------------------------------------------------------------------------
  // 6. 淡入淡出增益（曲线）
  // ---------------------------------------------------------------------------

  /**
   * 淡入淡出增益曲线：progress 先 clamp 到 0..1；
   * linear=p，easeIn=p³，easeOut=1-(1-p)³，smooth=p²(3-2p)；未知曲线按 linear。
   */
  function fadeGain(curve, progress) {
    var p = Number(progress)
    if (!isFinite(p)) p = 0
    if (p < 0) p = 0
    if (p > 1) p = 1
    if (curve === 'easeIn') return p * p * p
    if (curve === 'easeOut') return 1 - Math.pow(1 - p, 3)
    if (curve === 'smooth') return p * p * (3 - 2 * p)
    return p
  }

  /**
   * 播放头 atUs 在 clipId 片段内时的淡入 / 淡出包络增益（0..1）= Math.min(inGain, outGain)：
   *   inGain  = fadeInUs  > 0 ? fadeGain(fadeInCurve,  (atUs - startUs) / fadeInUs) : 1
   *   outGain = fadeOutUs > 0 ? fadeGain(fadeOutCurve, (startUs + durationUs - atUs) / fadeOutUs) : 1
   * 不在片段内返回 1。
   */
  function fadeEnvelope(document, clipId, atUs) {
    var clip = findClip(document, clipId)
    if (clip === undefined) return 1
    var at = Number(atUs)
    if (!isFinite(at)) return 1
    if (at < clip.startUs || at > clip.startUs + clip.durationUs) return 1
    var inGain = 1
    var outGain = 1
    var fadeInUs = Number(clip.fadeInUs) || 0
    var fadeOutUs = Number(clip.fadeOutUs) || 0
    if (fadeInUs > 0) inGain = fadeGain(clip.fadeInCurve, (at - clip.startUs) / fadeInUs)
    if (fadeOutUs > 0) outGain = fadeGain(clip.fadeOutCurve, (clip.startUs + clip.durationUs - at) / fadeOutUs)
    return Math.min(inGain, outGain)
  }

  // ---------------------------------------------------------------------------
  // 7. 草稿体检辅助
  // ---------------------------------------------------------------------------

  /** 轨道 trackId 在 us 处的片段（半开区间 [startUs, startUs + durationUs)），没有返回 null。 */
  function clipAt(document, trackId, us) {
    var at = Number(us)
    if (!isFinite(at)) return null
    var clips = clipsOfTrack(document, trackId)
    for (var i = 0; i < clips.length; i += 1) {
      if (at >= clips[i].startUs && at < clips[i].startUs + clips[i].durationUs) return clips[i]
    }
    return null
  }

  var api = {
    MARKER_COLORS: MARKER_COLORS,
    MARKER_COLOR_HEX: MARKER_COLOR_HEX,
    FADE_CURVES: FADE_CURVES,
    listMarkers: listMarkers,
    addMarker: addMarker,
    updateMarker: updateMarker,
    removeMarker: removeMarker,
    getRange: getRange,
    setIn: setIn,
    setOut: setOut,
    clearRange: clearRange,
    closeGapAt: closeGapAt,
    closeAllGaps: closeAllGaps,
    toggleReverse: toggleReverse,
    freezeAtPlayhead: freezeAtPlayhead,
    evenOutLevels: evenOutLevels,
    editPoints: editPoints,
    previousEditPoint: previousEditPoint,
    nextEditPoint: nextEditPoint,
    fadeGain: fadeGain,
    fadeEnvelope: fadeEnvelope,
    clipAt: clipAt,
    gapAt: gapAt
  }
  // 浏览器里挂到 window 供面板脚本使用；测试环境（无 window）下作为模块导出。
  if (typeof window !== 'undefined') window.JianyingEditOps = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
