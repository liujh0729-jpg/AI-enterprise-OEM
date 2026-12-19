/**
 * 本机视频工具箱体检（reav 的 `tools.py` / `doctor.py` 精神移植）：
 * 不联网、不打印任何密钥值，只报告这台机器能拿什么做视频、
 * ffmpeg / ffprobe 是否在、有哪些可选的感知工具、哪些本地模型运行器
 * 或 provider 密钥名称已设置。
 *
 * 可执行文件一律以 `<cmd> -version` 探测，ENOENT（命令不存在）算缺失，
 * 其他失败算「在但跑不起来」的警示；进程调用走 {@link runProcess}。
 *
 * @module reverse/toolbox-report
 */
import { runProcess, type ProcessResult } from './process.js'

/** 一个角色可用的程序名（顺序即偏好）。 */
const ROLES: Readonly<Record<string, readonly string[]>> = {
  stills: ['magick', 'ffmpeg'],
  motion: ['ffmpeg'],
  voice: ['espeak-ng', 'piper'],
  music: ['sox', 'ffmpeg'],
  type: ['magick', 'ffmpeg'],
  edit: ['ffmpeg', 'ffprobe'],
}

/** 本地模型运行器：有它们就能跑下载好的模型（具体能力取决于模型）。 */
const RUNNERS: readonly string[] = ['ollama', 'comfy']

/** 可选的感知工具：不认识它们视频主流程照样跑，只是少了看图/听声的额外能力。 */
const PERCEPTION: readonly string[] = ['tesseract', 'whisper', 'magick', 'sox', 'exiftool']

/** 只检查「名字是否已设置」的 provider 密钥；值永远不读出来。 */
const KEYS: readonly string[] = [
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'XAI_API_KEY',
  'REPLICATE_API_TOKEN',
  'FAL_KEY',
  'STABILITY_API_KEY',
  'ELEVENLABS_API_KEY',
  'RUNWAYML_API_SECRET',
  'LUMAAI_API_KEY',
  'HF_TOKEN',
]

/** 其他形如 `*_API_KEY` / `*_API_TOKEN` / `*_API_SECRET` 的环境变量名。 */
const OTHER_KEY = /^[A-Z0-9_]+_(API_KEY|API_TOKEN|API_SECRET)$/

/** 缺失项：缺什么、为什么需要、怎么补。 */
export interface ToolboxMissing {
  readonly name: string
  readonly why: string
  readonly add: string
}

/** 一条警示：有这条路，但计划必须尊重它的条件。 */
export interface ToolboxCaution {
  readonly name: string
  readonly caution: string
}

/** 体检报告。 */
export interface ToolboxReport {
  /** 已找到的程序：名字 → 版本行（跑不出版本时为 null）。 */
  readonly available: Readonly<Record<string, string | null>>
  readonly missing: readonly ToolboxMissing[]
  readonly cautions: readonly ToolboxCaution[]
  /** 角色 → 能担当该角色的程序名。 */
  readonly roles: Readonly<Record<string, readonly string[]>>
  /** 找到的本地模型运行器。 */
  readonly runners: readonly string[]
  /** 已设置的 provider 密钥**名称**（不含值）。 */
  readonly keyNames: readonly string[]
  /** 其他已设置的 `*_API_*` 名称。 */
  readonly otherKeyNames: readonly string[]
  /** 报告的边界说明。 */
  readonly note: string
}

/** 一次命令执行的抽象：生产用 {@link runProcess}，测试注入假实现。 */
export type ProcessRunner = (command: string, args: readonly string[]) => Promise<ProcessResult>

/** 报告选项。 */
export interface ToolboxOptions {
  /** 进程执行器，默认 {@link runProcess}（带 20 秒超时）。 */
  readonly run?: ProcessRunner
  /** 环境变量快照，默认 process.env。 */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** 缺失程序的补充说明；没有登记的程序用通用文案。 */
const ADD: Readonly<Record<string, { readonly why: string; readonly add: string }>> = {
  ffmpeg: {
    why: '几乎所有环节都要它：抽帧、切镜、拼接、烧字幕、混音与成片编码',
    add: '到「应用设置 → 环境监测」一键安装 FFmpeg，或在创作设置里填写 FFmpeg 路径后重启客户端',
  },
  ffprobe: {
    why: '读取时长、分辨率、帧率、音轨等媒体参数；缺了就无法测量',
    add: '随 ffmpeg 一起安装（同一发行包），装好后重启客户端',
  },
  magick: {
    why: '接触印样、裁剪与图片格式转换等静态图处理',
    add: '可选：装 ImageMagick 后把 magick 放进 PATH',
  },
  tesseract: {
    why: '画面文字识别（OCR），用于读字幕/花字',
    add: '可选：装 Tesseract OCR 及所需语言包',
  },
  whisper: {
    why: '本机语音识别，没有平台字幕时补出口播文本',
    add: '可选：装 whisper CLI 或本地模型包',
  },
  sox: {
    why: '音频波形与简单处理',
    add: '可选：装 SoX',
  },
  exiftool: {
    why: '读取素材的元数据',
    add: '可选：装 ExifTool',
  },
  piper: {
    why: '本地语音合成，许可证通常允许发布',
    add: '可选：下载 piper 及一个开放许可证的模型',
  },
  'espeak-ng': {
    why: '本地语音合成（音质仅够占位）',
    add: '可选：装 espeak-ng',
  },
  ollama: {
    why: '跑本地大模型（脚本、选型建议）',
    add: '可选：装 Ollama 后拉取需要的模型',
  },
  comfy: {
    why: '跑本地 ComfyUI 工作流出图/出视频',
    add: '可选：安装 ComfyUI 并在「创作」里连接',
  },
}

/** 找到但带条件时给出的警示。 */
const CAUTIONS: Readonly<Record<string, string>> = {
  'espeak-ng': '本机共振峰 TTS 做不出成片级别的人声；先用它占位，交付前换成 piper 或托管 TTS。',
  piper: '本地模型音质取决于所选权重与许可证；发布前确认模型许可证允许商用。',
  comfy: '能连上 ComfyUI 不代表工作流与模型齐全；先列出已安装的模型再排计划。',
  ollama: '有运行器不代表模型已下载；先 ollama list 看清有什么。',
}

/** 一次探测的结果。 */
interface Probe {
  readonly found: boolean
  readonly version: string | null
  readonly error?: string
}

/** 跑 `<cmd> -version` 探测一个可执行文件。 */
async function probe (name: string, run: ProcessRunner): Promise<Probe> {
  try {
    const result = await run(name, ['-version'])
    const line = result.stdout.split('\n').map(text => text.trim()).find(text => text !== '') ?? ''
    if (result.code !== 0 && line === '') {
      return { found: true, version: null, error: `退出码 ${result.code}：${result.stderr.trim().slice(0, 120)}` }
    }
    return { found: true, version: line.slice(0, 120) || null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // process.ts 把 ENOENT 翻译成「未找到 <cmd>：…」；其他失败说明命令在但跑不起来。
    if (/ENOENT|not found|未找到|no such file/i.test(message)) return { found: false, version: null }
    return { found: true, version: null, error: message.slice(0, 160) }
  }
}

/**
 * 检测本机工具箱，不联网、不读密钥值。
 * @param options - 注入的进程执行器与环境快照（测试用）。
 * @returns 结构化报告：已找到的程序、缺失项、警示、角色、运行器与密钥名称。
 */
export async function toolboxReport (options: ToolboxOptions = {}): Promise<ToolboxReport> {
  const run: ProcessRunner = options.run ?? ((command, args) => runProcess(command, args, { timeoutMs: 20_000 }))
  const env = options.env ?? process.env
  const names = [...new Set([...Object.values(ROLES).flat(), ...RUNNERS, ...PERCEPTION])].sort()
  const probes = new Map<string, Probe>()
  // 逐个探测：每个命令都要起进程，并发上限交给调用方；顺序结果更稳定可测。
  for (const name of names) probes.set(name, await probe(name, run))

  const available: Record<string, string | null> = {}
  const missing: ToolboxMissing[] = []
  const cautions: ToolboxCaution[] = []
  for (const name of names) {
    const result = probes.get(name) as Probe
    if (result.found) {
      available[name] = result.version
      if (result.error !== undefined) cautions.push({ name, caution: `找到了但跑不出版本（${result.error}）；可能装坏了，先修好再用。` })
      const caution = CAUTIONS[name]
      if (caution !== undefined) cautions.push({ name, caution })
      continue
    }
    const add = ADD[name]
    missing.push({
      name,
      why: add?.why ?? '可选工具；装上有额外能力，不装也不影响主流程',
      add: add?.add ?? `可选：装 ${name} 并放进 PATH`,
    })
  }

  let ffmpegNote: string | null = null
  if (!probes.get('ffmpeg')?.found && probes.get('ffprobe')?.found) {
    ffmpegNote = '只有 ffprobe 没有 ffmpeg：能测量但不能出片；两者通常同一发行包，一起装。'
  }
  if (ffmpegNote !== null) cautions.push({ name: 'ffmpeg', caution: ffmpegNote })

  const roles: Record<string, string[]> = {}
  for (const [role, group] of Object.entries(ROLES)) {
    roles[role] = group.filter(name => probes.get(name)?.found === true)
  }
  const runners = RUNNERS.filter(name => probes.get(name)?.found === true)
  const keyNames = KEYS.filter(name => (env[name] ?? '').trim() !== '')
  const otherKeyNames = Object.keys(env)
    .filter(name => OTHER_KEY.test(name) && (env[name] ?? '') !== '' && !KEYS.includes(name))
    .sort()
  return {
    available,
    missing,
    cautions,
    roles,
    runners,
    keyNames,
    otherKeyNames,
    note: '只列密钥名称，从不读取值；未联网：设置了的密钥不代表可用，运行器也不代表已有模型。',
  }
}

/**
 * 把报告格式化成有界的双语文本。
 * @param report - {@link toolboxReport} 的结果。
 * @returns Markdown 文本。
 */
export function formatToolbox (report: ToolboxReport): string {
  const lines: string[] = ['# 视频工具箱体检 / Video toolbox', '']
  const found = Object.entries(report.available)
  lines.push(`已找到 / Available（${found.length}）：`)
  if (found.length === 0) lines.push('  无 / none')
  for (const [name, version] of found) lines.push(`  ${name}${version === null ? '' : `: ${version}`}`)
  lines.push('', `角色 / Roles：${Object.entries(report.roles).map(([role, group]) => `${role}=${group.join('+') || '-'}`).join('  ')}`)
  lines.push(`本地运行器 / Runners：${report.runners.join(', ') || '-'}`)
  lines.push(`已设置的密钥名 / Key names：${report.keyNames.join(', ') || '-'}`)
  if (report.otherKeyNames.length > 0) lines.push(`其他密钥名 / Other key names：${report.otherKeyNames.join(', ')}`)
  lines.push('', `缺失 / Missing（${report.missing.length}）：`)
  for (const item of report.missing) {
    lines.push(`- ${item.name}：${item.why}`, `  补 / Add：${item.add}`)
  }
  if (report.cautions.length > 0) {
    lines.push('', `警示 / Cautions（${report.cautions.length}）：`)
    for (const caution of report.cautions) lines.push(`- ${caution.name}：${caution.caution}`)
  }
  lines.push('', report.note)
  return lines.join('\n')
}
