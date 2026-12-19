/**
 * 画面制作方式判定：把测得的画面信号（加看图所见）归入 11 类制作方式之一。
 *
 * 分类法与判定证据来自 video-code-studio 的 12 号手册（融合 rea-video，Apache-2.0）。
 * 只有能从测量得到的证据才算数：像素不变比例、平坦色块占比、用色数、
 * 重复帧周期、噪声水平、运镜残差都是 measured；演员、材质、骨骼动画等
 * 只能看图判断的，标 seen。永远不给出比证据更高的置信度。
 */

/** 11 类底层画面制作方式。 */
export type VisualClass =
  | 'live_action' | 'ai_video' | 'avatar' | 'cg_3d' | 'code_render' | 'screen_capture'
  | 'still_motion' | 'static_hold' | 'anim_2d' | 'stop_motion' | 'film_footage'

/** 实拍画面上的 7 类 AI 二次加工。 */
export type AiEdit = 'face_swap' | 'lip_sync' | 'restyle' | 'outfit_swap' | 'bg_replace' | 'object_edit' | 'beautify'

/** 一个镜头可测得的信号。缺测的字段视为未知，不参与判定。 */
export interface ShotSignals {
  /** 逐像素不变比例（0–1），跨相邻帧平均。 */
  readonly unchangedRatio?: number
  /** 平坦色块占比（0–1，单帧最大）。 */
  readonly flatShare?: number
  /** 不同颜色数。 */
  readonly colorCount?: number
  /** 重复帧的比例（0–1）及周期。 */
  readonly repeatFrameRatio?: number
  readonly repeatPeriod?: number
  /** 源帧率。 */
  readonly fps?: number
  /** 噪声估计（σ，0–255 灰阶口径）。 */
  readonly noiseSigma?: number
  /** 时域噪声（帧间方差）。 */
  readonly temporalNoise?: number
  /** 整帧近刚体变换：内点率（0–1）与残差（px）。 */
  readonly inlierRatio?: number
  readonly residualPx?: number
  /** 看图所见（由视觉检查提供）：已知演员/剧集、HUD、骨骼表演、真实材质等。 */
  readonly seen?: readonly string[]
}

/** 一次判定。 */
export interface VisualVerdict {
  readonly visualClass: VisualClass
  /** 置信度（0–1）：只由证据强度决定。 */
  readonly confidence: number
  /** 判定依据：每条都是带数值的 measured 或 seen 事实。 */
  readonly evidence: readonly string[]
  /** 推荐的反推/复刻路线。 */
  readonly route: string
  /** 若底层为实拍/定格，进一步核查到的 AI 二次加工。 */
  readonly aiEdits?: readonly AiEdit[]
  /** 明确未知的部分。 */
  readonly unknown: readonly string[]
}

/** 各分类的复刻路线（与 12 号手册的总表一致）。 */
const ROUTES: Record<VisualClass, string> = {
  live_action: '实拍拍摄方案（布光+机位+器材）或 AI 图生视频近似',
  ai_video: '反推 image_prompt + video_prompt，多镜合并为生成单元',
  avatar: 'TTS/声音克隆 + 数字人口型驱动',
  cg_3d: 'Blender / C4D / Three.js，或 AI 首尾帧近似',
  code_render: 'Canvas / Remotion / HyperFrames / Three.js / GLSL / SVG 纯代码重建',
  screen_capture: '真实界面录制/截图（用户提供）或录游戏',
  still_motion: '静态原图 + 本地 ffmpeg 按测得缩放/平移参数重建',
  static_hold: '单张静态图定格',
  anim_2d: '角色设定图 + Canvas/AE/Spine/Live2D，或 AI 首尾帧',
  stop_motion: '首选固定机位实拍（约 12fps）；AI 仅可近似',
  film_footage: '标注版权归属片方（商用需授权）；不用原片则按同景别布光翻拍或 AI 近似',
}

/** 候选及其得分：每个命中的规则加一条带数值的证据与一个基础分值。 */
interface Candidate { readonly visualClass: VisualClass; score: number; readonly evidence: string[] }

/** 中文名：供界面与提示词摘要使用。 */
export const VISUAL_CLASS_LABELS: Record<VisualClass, string> = {
  live_action: '实拍', ai_video: 'AI 生成视频', avatar: '数字人口播', cg_3d: '3D 渲染',
  code_render: '代码/模板渲染', screen_capture: '录屏/截图', still_motion: '静态图推拉',
  static_hold: '静帧', anim_2d: '2D 动画', stop_motion: '定格动画', film_footage: '影视片段',
}

/**
 * 一条给视觉模型的判定提示：实测信号先算好，模型只负责看图确认，不自己猜类别。
 * @param signals - 可测信号（不含 seen；看图由视觉模型完成）。
 * @returns 一段可直接拼进提示词的文本。
 */
export function classificationHint (signals: ShotSignals): string {
  const verdict = classifyShot(signals)
  const lines = [
    '已由代码测得以下信号（measured，供你判断时参考，不要求你复述）：',
    ...verdict.evidence.map(item => `- ${item}`),
    `基于数值的初步类别：${VISUAL_CLASS_LABELS[verdict.visualClass]}（置信度 ${verdict.confidence}；未看图，动画类只能靠你确认）。`,
    '请逐类核对 11 类画面制作方式（实拍/AI 视频/数字人/3D/代码渲染/录屏/静态图推拉/静帧/2D 动画/定格/影视片段），给出你看到的证据；数值与画面冲突时以画面为准并说明原因。',
  ]
  return lines.join('\n')
}

/**
 * 判定一个镜头的画面制作方式。
 * @param signals - 可测信号与看图所见。
 * @returns 类别、置信度、依据、路线与未知项。
 */
export function classifyShot (signals: ShotSignals): VisualVerdict {
  const seen = new Set((signals.seen ?? []).map(item => item.toLowerCase()))
  const candidates = new Map<VisualClass, Candidate>()
  const unknown: string[] = []
  const nominate = (visualClass: VisualClass, score: number, evidence: string): void => {
    const candidate = candidates.get(visualClass) ?? { visualClass, score: 0, evidence: [] }
    candidate.score += score
    candidate.evidence.push(evidence)
    candidates.set(visualClass, candidate)
  }
  const { unchangedRatio, flatShare, colorCount, repeatFrameRatio, repeatPeriod, fps, noiseSigma, temporalNoise, inlierRatio, residualPx } = signals

  // 静态：大面积逐像素重复。
  if (unchangedRatio !== undefined) {
    if (unchangedRatio >= 0.85) nominate('static_hold', 3, `unchangedRatio=${unchangedRatio.toFixed(2)} ≥ 0.85`)
    else if (inlierRatio !== undefined && inlierRatio > 0.95 && residualPx !== undefined && residualPx < 0.3) {
      nominate('still_motion', 3, `inlierRatio=${inlierRatio.toFixed(2)}，residual=${residualPx.toFixed(2)}px（整帧刚体变换）`)
    }
  }
  // 重复帧周期（24→30）指向 24fps 源，而不是手机原生 30/60fps 实拍。
  if (repeatFrameRatio !== undefined && repeatFrameRatio > 0.15 && repeatPeriod !== undefined) {
    nominate('ai_video', 1.2, `repeatFrameRatio=${repeatFrameRatio.toFixed(2)}，period=${repeatPeriod}（疑似 24fps 源）`)
    nominate('cg_3d', 1.0, `repeatFrameRatio=${repeatFrameRatio.toFixed(2)}（24fps 源也可能是 3D/影视）`)
    nominate('film_footage', 0.8, `repeatFrameRatio=${repeatFrameRatio.toFixed(2)}（24fps 源）`)
  }
  if (fps !== undefined && fps >= 48 && (repeatFrameRatio === undefined || repeatFrameRatio < 0.05)) {
    nominate('live_action', 1.5, `fps=${fps} 且无重复帧（原生高帧率）`)
  }
  // 传感器噪声：实拍的最强单条证据。
  if (noiseSigma !== undefined && noiseSigma > 1 && temporalNoise !== undefined && temporalNoise > 0.8) {
    nominate('live_action', 2, `noiseSigma=${noiseSigma.toFixed(2)}>1，temporalNoise=${temporalNoise.toFixed(2)}>0.8`)
  }
  // 代码渲染：平坦色块、少用色。
  if (flatShare !== undefined && flatShare > 0.2) nominate('code_render', 2, `flatShare=${(flatShare * 100).toFixed(0)}% > 20%`)
  if (colorCount !== undefined && colorCount < 70) nominate('code_render', 1.5, `colorCount=${colorCount} < 70`)
  // 看图所见的强特征。
  if (seen.has('hud') || seen.has('gameplay')) nominate('screen_capture', 3, 'sees：游戏 HUD/界面控件')
  if (seen.has('screenshot') || seen.has('ui')) nominate('screen_capture', 2, 'sees：界面截图/录屏')
  if (seen.has('actor') || seen.has('series') || seen.has('film')) nominate('film_footage', 3, 'sees：知名演员/剧集/宽画幅')
  if (seen.has('bones') || seen.has('character-acting')) nominate('anim_2d', 3, 'sees：角色骨骼/逐帧表演')
  if (seen.has('real-material') || seen.has('clay')) nominate('stop_motion', 3, 'sees：黏土/毛毡等真实材质与顿挫')
  if (seen.has('face-fixed') || seen.has('lip-driven')) nominate('avatar', 3, 'sees：固定正脸、仅嘴部与头部轻动')
  if (seen.has('ai-artifacts') || seen.has('fingers-morph') || seen.has('text-garbled')) nominate('ai_video', 2.5, 'sees：手指/文字/纹理形变或闪烁')
  if (seen.has('geometry-stable')) nominate('cg_3d', 2, 'sees：几何与阴影逐帧完全稳定')
  if (seen.has('smooth-gradient') || seen.has('glow-field') || seen.has('particles')) nominate('code_render', 2, 'sees：平滑渐变/辉光色场/粒子线框')

  if (unchangedRatio === undefined) unknown.push('逐像素不变比例未测')
  if (colorCount === undefined) unknown.push('用色数未测')
  if (signals.seen === undefined) unknown.push('尚未看图：动画类（2D/定格/影视）只能靠看图确认')

  // 没有任何数值或看图证据时，如实给出“无法判定”。
  if (candidates.size === 0) {
    return {
      visualClass: 'live_action', confidence: 0, evidence: [],
      route: ROUTES.live_action,
      unknown: [...unknown, '没有足够信号判定画面制作方式'],
    }
  }
  const ranked = [...candidates.values()].sort((left, right) => right.score - left.score)
  const winner = ranked[0] as Candidate
  const runnerUp = ranked[1]?.score ?? 0
  // 置信度：绝对证据强度 × 与次优的差距，上限 0.95（永远不宣称确定）。
  const gap = winner.score === 0 ? 0 : (winner.score - runnerUp) / winner.score
  const confidence = Math.min(0.95, Math.max(0.1, (winner.score / (winner.score + 3)) * (0.5 + 0.5 * gap)))

  // 底层为实拍/定格时，再核查 AI 二次加工。
  let aiEdits: AiEdit[] | undefined
  if (winner.visualClass === 'live_action' || winner.visualClass === 'stop_motion') {
    const edits: AiEdit[] = []
    if (seen.has('face-flicker')) edits.push('face_swap')
    if (seen.has('lip-mismatch')) edits.push('lip_sync')
    if (seen.has('style-drift')) edits.push('restyle')
    if (seen.has('outfit-flicker')) edits.push('outfit_swap')
    if (seen.has('edge-halo')) edits.push('bg_replace')
    if (seen.has('object-flicker')) edits.push('object_edit')
    if (seen.has('over-smooth-skin')) edits.push('beautify')
    if (edits.length > 0) aiEdits = edits
  }
  return {
    visualClass: winner.visualClass,
    confidence: Number(confidence.toFixed(2)),
    evidence: winner.evidence,
    route: ROUTES[winner.visualClass],
    ...(aiEdits === undefined ? {} : { aiEdits }),
    unknown,
  }
}
