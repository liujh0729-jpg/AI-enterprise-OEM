/**
 * 配音与音乐规则：口播稿整理纪律、多人对话上限、音色能力字段、
 * 音乐简报、艺人名替换、歌曲时长规则、音频后期顺序与参数范围、响度。
 *
 * 熔炼自 Beatra 技能包的「音乐 / 音乐编辑 / 语音与音频」参考，只保留与具体服务
 * 无关的本地规则：它的 TTS 网关、音色目录、积分与 MCP 调用一律不学；实际合成由
 * 宿主的语音模型或本地运行时完成。
 */

// ---------------------------------------------------------------------------
// 口播稿（智能语音导演）
// ---------------------------------------------------------------------------

/** 可注入的表演目标：只描述怎么念，不改字词。 */
export interface DeliveryGoals {
  tone?: string
  pacing?: string
  beats?: string[]
  pauses?: string[]
  emotionShifts?: string[]
  pronunciation?: Array<{ text: string; read: string }>
}

export const SCRIPT_INPUT_MAX = 50_000
export const INSTRUCTIONS_MAX = 2_000

/** 不允许模型手写的表演标记（花括号标签）。 */
const BRACE_TAG = /[{[［][^{}［］\n]{0,30}[}\]］]/u

/**
 * 校验口播稿输入：长度上限、不得含手写花括号表演标记、读音注记必须给出原文。
 * @param script - 待朗读的原文。
 * @param goals - 表演目标。
 */
export function validateSpeechScript(script: string, goals: DeliveryGoals = {}): string[] {
  const issues: string[] = []
  if (script.trim() === '') issues.push('口播稿不能为空')
  if ([...script].length > SCRIPT_INPUT_MAX) issues.push(`口播稿超过 ${String(SCRIPT_INPUT_MAX)} 字上限`)
  if (BRACE_TAG.test(script)) issues.push('口播稿里不要手写 [停顿] 之类的表演标记：改用表演目标字段')
  for (const item of goals.pronunciation ?? []) {
    if (!script.includes(item.text)) issues.push(`读音注记「${item.text}」在原文中找不到`)
  }
  if (JSON.stringify(goals).length > INSTRUCTIONS_MAX) issues.push(`表演目标描述超过 ${String(INSTRUCTIONS_MAX)} 字`)
  return issues
}

/**
 * 把表演目标拼成一句给模型的说明：只增加节奏、停顿与情绪，绝不改字词。
 * @param goals - 表演目标。
 */
export function describeDelivery(goals: DeliveryGoals): string {
  const beats = (goals.beats ?? []).map((beat, index) => `第 ${String(index + 1)} 段：${beat}`)
  const pronunciation = (goals.pronunciation ?? []).map(item => `「${item.text}」读作「${item.read}」`)
  return [
    '只调整节奏、停顿、重音与情绪，不增删或改写任何字词。',
    goals.tone ? `语气：${goals.tone}。` : '',
    goals.pacing ? `节奏：${goals.pacing}。` : '',
    ...beats,
    ...(goals.pauses ?? []).map(pause => `停顿：${pause}`),
    ...(goals.emotionShifts ?? []).map(shift => `情绪变化：${shift}`),
    ...pronunciation,
  ].filter(Boolean).join(' ')
}

// ---------------------------------------------------------------------------
// 多人对话与音色能力
// ---------------------------------------------------------------------------

export const DIALOGUE_LIMITS = { minTurns: 2, maxTurns: 50, maxChars: 2000, maxVoices: 10, maxClonedVoices: 4 }

export interface DialogueTurn {
  speaker: string
  text: string
  cloned?: boolean
  supportsDialogue?: boolean
}

/**
 * 校验多人对话：轮数、总字数、音色数、克隆声数，以及每个音色是否支持对话。
 * @param turns - 按开口顺序的对话。
 */
export function validateDialogue(turns: DialogueTurn[]): string[] {
  const issues: string[] = []
  if (turns.length < DIALOGUE_LIMITS.minTurns || turns.length > DIALOGUE_LIMITS.maxTurns) {
    issues.push(`对话轮数必须在 ${String(DIALOGUE_LIMITS.minTurns)}-${String(DIALOGUE_LIMITS.maxTurns)} 轮之间（现在 ${String(turns.length)} 轮）`)
  }
  const chars = turns.reduce((sum, turn) => sum + [...turn.text].length, 0)
  if (chars > DIALOGUE_LIMITS.maxChars) issues.push(`总字数 ${String(chars)} 超过 ${String(DIALOGUE_LIMITS.maxChars)} 字：请分段合成`)
  const voices = new Set(turns.map(turn => turn.speaker))
  if (voices.size > DIALOGUE_LIMITS.maxVoices) issues.push(`音色超过 ${String(DIALOGUE_LIMITS.maxVoices)} 个`)
  const cloned = new Set(turns.filter(turn => turn.cloned).map(turn => turn.speaker))
  if (cloned.size > DIALOGUE_LIMITS.maxClonedVoices) issues.push(`就绪克隆声超过 ${String(DIALOGUE_LIMITS.maxClonedVoices)} 个`)
  const unsupported = [...new Set(turns.filter(turn => turn.supportsDialogue === false).map(turn => turn.speaker))]
  if (unsupported.length > 0) issues.push(`这些音色不支持同场对话，请改用分段单人合成：${unsupported.join('、')}`)
  const empty = turns.findIndex(turn => turn.text.trim() === '')
  if (empty >= 0) issues.push(`第 ${String(empty + 1)} 轮台词为空`)
  return issues
}

/** 音色元数据的 11 项能力字段。 */
export const VOICE_CAPABILITY_FIELDS = [
  'supports_direction', 'supported_emotions', 'supports_performance_tags', 'supported_dialects',
  'supports_context', 'supports_previous_text', 'supports_next_text', 'supports_pronunciation_pinyin',
  'supports_pronunciation_ipa', 'supports_speech_to_speech', 'supports_dialogue',
] as const

export interface VoiceProfile {
  id: string
  name: string
  language: string
  capabilities: Partial<Record<typeof VOICE_CAPABILITY_FIELDS[number], boolean | string[]>>
}

/**
 * 按需求筛选音色：只看已声明支持的能力，不推断未声明的能力。
 * @param voices - 音色列表。
 * @param need - 需要的能力（必须为 true 的字段）。
 */
export function filterVoices(voices: VoiceProfile[], need: Partial<Record<typeof VOICE_CAPABILITY_FIELDS[number], boolean>>): VoiceProfile[] {
  return voices.filter(voice => Object.entries(need).every(([field, required]) => {
    if (!required) return true
    const value = voice.capabilities[field as typeof VOICE_CAPABILITY_FIELDS[number]]
    return value === true || (Array.isArray(value) && value.length > 0)
  }))
}

// ---------------------------------------------------------------------------
// 音乐
// ---------------------------------------------------------------------------

export interface MusicBrief {
  genre: string
  mood: string
  tempoFeel: string
  instrumentation: string
  structure?: string
  intendedUse: string
  lyrics?: string
  title?: string
  instrumental?: boolean
}

/** 常见艺人/乐队名 → 音乐特征描述（只做示例映射，未命中的按通用规则处理）。 */
const ARTIST_QUALITIES: Record<string, string> = {
  '周杰伦': '华语流行，钢琴与弦乐为底，咬字轻快，副歌旋律上扬',
  '林俊杰': '华语流行，清亮男声，R&B 律动，副歌高音',
  'Taylor Swift': '英文流行叙事，原声吉他与合成器，清晰女声',
  'Ed Sheeran': '民谣流行，木吉他打底，温暖男声',
}

export interface MusicBriefResult {
  prompt: string
  replacedReferences: Array<{ from: string; to: string }>
  issues: string[]
}

/**
 * 把音乐简报整理成生成提示词：保留用户歌词原文，把点名的艺人换成音乐特征。
 * @param brief - 音乐简报。
 */
export function buildMusicBrief(brief: MusicBrief): MusicBriefResult {
  const issues: string[] = []
  if (brief.instrumental === true && (brief.lyrics ?? '').trim() !== '') issues.push('纯音乐与歌词互斥：要去掉其一')
  if (brief.instrumental !== true && (brief.lyrics ?? '').trim() === '') issues.push('带唱的歌曲需要歌词：没有歌词请显式选择纯音乐')
  if (brief.title === undefined || brief.title.trim() === '') issues.push('歌曲需要标题')
  const source = [brief.genre, brief.mood, brief.tempoFeel, brief.instrumentation, brief.structure, brief.intendedUse].filter(Boolean).join('，')
  const replacedReferences: Array<{ from: string; to: string }> = []
  let prompt = source
  for (const [artist, qualities] of Object.entries(ARTIST_QUALITIES)) {
    if (!prompt.includes(artist)) continue
    prompt = prompt.split(artist).join(qualities)
    replacedReferences.push({ from: artist, to: qualities })
  }
  return { prompt: `${prompt}${brief.instrumental === true ? '，纯音乐，无人声' : ''}`, replacedReferences, issues }
}

export interface SongLength {
  requested: number
  effective: number
  fit: 'exact' | 'trimmed' | 'ask-minimum'
  advice: string
}

/**
 * 歌曲时长规划：10-360 秒；不足 30 秒按 30 秒生成后裁剪（带短淡出）；
 * 不足 10 秒建议改成 10 秒再裁。
 * @param seconds - 用户想要的时长。
 */
export function planSongLength(seconds: number): SongLength {
  if (!Number.isFinite(seconds)) return { requested: 10, effective: 10, fit: 'ask-minimum', advice: '时长不是有效数字：按最短 10 秒处理' }
  if (seconds < 10) return { requested: seconds, effective: 10, fit: 'ask-minimum', advice: '时长不足 10 秒：建议按 10 秒生成后再裁剪' }
  if (seconds < 30) return { requested: seconds, effective: 30, fit: 'trimmed', advice: '不足 30 秒会按 30 秒生成后裁剪并加短淡出；需要 WAV、歌词时间轴、封面等衍生件时先生成再裁' }
  if (seconds > 360) return { requested: seconds, effective: 360, fit: 'trimmed', advice: '超过 360 秒上限：按 360 秒生成或分段拼接' }
  return { requested: seconds, effective: seconds, fit: 'exact', advice: '30 秒以上实际时长误差约在 10% 内' }
}

// ---------------------------------------------------------------------------
// 音频后期
// ---------------------------------------------------------------------------

/** 固定的处理顺序：主操作 → 淡入淡出 → 响度 → 格式。 */
export const AUDIO_STEP_ORDER = ['main', 'fade', 'loudness', 'format'] as const

export interface AudioJob {
  operation: 'trim' | 'loop' | 'fade' | 'normalize_loudness' | 'convert_format' | 'separate_stems' | 'isolate_voice'
  startMs?: number
  endMs?: number
  targetDurationMs?: number
  loopCount?: number
  crossfadeMs?: number
  endWithFade?: boolean
  fadeMs?: number
  fadeCurve?: 'tri' | 'exp' | 'log' | 'qsin'
  lufs?: number
  truePeak?: number
  format?: 'mp3' | 'wav' | 'ogg' | 'flac' | 'm4a' | 'ulaw_8k_wav'
  bitrateKbps?: number
  sampleRate?: number
}

export const AUDIO_RANGES = {
  targetDurationMs: [4000, 3_600_000] as const,
  loopCount: [2, 100] as const,
  crossfadeMs: [50, 3000] as const,
  fadeMs: [0, 30_000] as const,
  lufs: [-30, -9] as const,
  truePeak: [-9, 0] as const,
  bitrateKbps: [64, 320] as const,
  sampleRate: [8000, 48000] as const,
}
const LOSSY_FORMATS = ['mp3', 'ogg', 'm4a']

/**
 * 校验音频后期请求：参数范围、互斥字段与格式相关的码率。
 * @param job - 一项后期操作。
 */
export function validateAudioJob(job: AudioJob): string[] {
  const issues: string[] = []
  const inRange = (value: number | undefined, range: readonly [number, number], label: string): void => {
    if (value === undefined) return
    if (!(value >= range[0] && value <= range[1])) issues.push(`${label} 必须在 ${String(range[0])}-${String(range[1])} 之间`)
  }
  if (job.operation === 'trim') {
    if (job.endMs !== undefined && job.targetDurationMs !== undefined) issues.push('trim 的结束时间与目标时长只能二选一')
    if ((job.startMs ?? 0) < 0) issues.push('起点不能为负')
    if (job.endMs !== undefined && job.startMs !== undefined && job.endMs <= job.startMs) issues.push('结束点必须晚于起点')
  }
  if (job.operation === 'loop') {
    if (job.targetDurationMs !== undefined && job.loopCount !== undefined) issues.push('循环的目标时长与次数只能二选一')
    inRange(job.targetDurationMs, AUDIO_RANGES.targetDurationMs, '循环时长')
    inRange(job.loopCount, AUDIO_RANGES.loopCount, '循环次数')
    inRange(job.crossfadeMs, AUDIO_RANGES.crossfadeMs, '交叉淡化')
  }
  if (job.operation === 'fade') inRange(job.fadeMs, AUDIO_RANGES.fadeMs, '淡化时长')
  if (job.operation === 'normalize_loudness') {
    inRange(job.lufs, AUDIO_RANGES.lufs, '响度')
    inRange(job.truePeak, AUDIO_RANGES.truePeak, '真峰值')
  }
  if (job.operation === 'convert_format') {
    if (job.format === undefined) issues.push('转换格式需要指定目标格式')
    inRange(job.sampleRate, AUDIO_RANGES.sampleRate, '采样率')
    if (job.bitrateKbps !== undefined) {
      inRange(job.bitrateKbps, AUDIO_RANGES.bitrateKbps, '码率')
      if (job.format !== undefined && !LOSSY_FORMATS.includes(job.format)) issues.push('码率只适用于 mp3/ogg/m4a')
    }
  }
  return issues
}

/**
 * 解释循环接缝评分（0-1）：越低越建议换窗口或加长交叉淡化。
 * @param seamScore - 接缝评分，null 表示素材没有可重复段。
 */
export function explainSeam(seamScore: number | null): string {
  if (seamScore === null) return '这段素材没有明显可重复的部分，循环可能不自然。'
  const score = Math.max(0, Math.min(1, seamScore))
  const text = `接缝得分 ${score.toFixed(2)} / 1`
  return score >= 0.85 ? `${text}：衔接自然。` : `${text}：建议换一个循环窗口，或把交叉淡化加长到 0.5-1 秒。`
}

/**
 * 报告实测响度（不是目标值），并解释峰值受限。
 * @param measured - 实测 LUFS、真峰值与是否峰值受限。
 */
export function describeLoudness(measured: { lufs: number; truePeak: number; peakLimited?: boolean }, target = -14): string {
  const deviation = Math.round((measured.lufs - target) * 10) / 10
  return `实测 ${measured.lufs.toFixed(1)} LUFS，真峰值 ${measured.truePeak.toFixed(1)} dBTP`
    + (Math.abs(deviation) <= 1 ? '，达标。' : `，距目标 ${String(target)} 差 ${String(deviation)} LU。`)
    + (measured.peakLimited === true ? '输出被峰值限制，所以听感更轻：可降低响度目标或压缩动态。' : '')
}

/** 分轨说明：分轨之间的串音是正常现象。 */
export const STEM_NOTES = {
  twoStem: '两轨拆分：人声 / 伴奏。',
  multiStem: '多轨拆分：人声、鼓、贝斯、吉他、钢琴、其他。',
  notes: ['分轨之间的串音是正常现象', '纯伴奏的人声轨可能接近无声', '弦乐 / 合成器 / 铺底常归入「其他」', '分轨返回的是原文件格式，转每种格式各算一次'],
}

// ---------------------------------------------------------------------------
// 字幕对齐与转写
// ---------------------------------------------------------------------------

/**
 * 用语音起止把字幕按 PPT / 画面切片对齐：每段字幕落在它覆盖的时间窗内。
 * 没有画面时间窗时返回空数组：这不是「没有字幕」，调用方必须把它当错误报出来。
 * @param cues - 字幕条（秒）。
 * @param windows - 画面时间窗（秒），按顺序。
 */
export function alignCuesToWindows(cues: Array<{ start: number; end: number; text: string }>, windows: Array<{ start: number; end: number }>): Array<{ window: number; cues: Array<{ start: number; end: number; text: string }> }> {
  if (windows.length === 0) return []
  const out = windows.map((_, index) => ({ window: index, cues: [] as Array<{ start: number; end: number; text: string }> }))
  for (const cue of cues) {
    const middle = (cue.start + cue.end) / 2
    const index = windows.findIndex(window => middle >= window.start && middle < window.end)
    const target = out[index >= 0 ? index : out.length - 1]
    if (target) target.cues.push({ ...cue, start: Math.max(cue.start, windows[target.window]?.start ?? cue.start), end: Math.min(cue.end, windows[target.window]?.end ?? cue.end) })
  }
  return out
}

/** 转写选项：说话人分离、声音事件、免费字幕格式。 */
export const TRANSCRIBE_OPTIONS = {
  maxSeconds: 60 * 60, minSeconds: 0.5, maxBytes: 100 * 1024 * 1024,
  diarize: { numSpeakers: [1, 32] as const },
  subtitleFormats: ['json', 'srt', 'vtt'] as const,
  notes: ['转写字幕不额外收费', '声音事件标记需要素材里真的有对应声音'],
}

/**
 * 校验转写请求。
 * @param input - 时长、字节数、是否做说话人分离与人数。
 */
export function validateTranscribe(input: { seconds: number; bytes: number; diarize?: boolean; numSpeakers?: number }): string[] {
  const issues: string[] = []
  if (input.seconds < TRANSCRIBE_OPTIONS.minSeconds || input.seconds > TRANSCRIBE_OPTIONS.maxSeconds) issues.push(`时长必须在 ${String(TRANSCRIBE_OPTIONS.minSeconds)} 秒到 60 分钟之间`)
  if (input.bytes > TRANSCRIBE_OPTIONS.maxBytes) issues.push('文件超过 100MB')
  if (input.diarize === true && input.numSpeakers !== undefined) {
    const [min, max] = TRANSCRIBE_OPTIONS.diarize.numSpeakers
    if (!(input.numSpeakers >= min && input.numSpeakers <= max)) issues.push(`说话人数必须在 ${String(min)}-${String(max)} 之间`)
  }
  return issues
}
