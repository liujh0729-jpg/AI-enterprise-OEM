import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  boundedResult,
  transcribe,
  type SttProcessResult,
  type SttResult,
  type SttRunner,
} from '../src/stt.ts'

const AUDIO = '/tmp/demo/talk.wav'

const WHISPER_JSON = JSON.stringify({
  text: ' 你好，世界 ',
  language: 'zh',
  segments: [
    { start: 0, end: 1.5, text: ' 你好，' },
    { start: 1.5, end: 3, text: ' 世界 ' },
  ],
})

/** 假 runner：把 whisper JSON 写进 `--output_dir`，并记录收到的参数。 */
function successRunner (calls: Array<{ command: string; args: readonly string[] }>): SttRunner {
  return async (command, args) => {
    calls.push({ command, args })
    const dir = args[args.indexOf('--output_dir') + 1]
    if (dir === undefined) throw new Error('缺少 --output_dir')
    await writeFile(join(dir, 'talk.json'), WHISPER_JSON, 'utf8')
    return { code: 0, stdout: '', stderr: '' }
  }
}

function exitRunner (result: SttProcessResult): SttRunner {
  return async () => result
}

describe('transcribe 提供方链', () => {
  it('本机 whisper 成功：解析 JSON 文本与分段', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const result = await transcribe({ file: AUDIO }, { runner: successRunner(calls) })
    expect(result).toEqual({
      text: '你好，世界',
      segments: [
        { start: 0, end: 1.5, text: '你好，' },
        { start: 1.5, end: 3, text: '世界' },
      ],
      provider: 'whisper-cli',
      language: 'zh',
    })
    const call = calls[0]
    expect(call?.command).toBe('whisper')
    expect(call?.args).toEqual([
      '--output-json',
      '--output_dir', expect.any(String),
      '--language', 'auto',
      '--model', 'base',
      AUDIO,
    ])
  })

  it('语言与模型透传给本机命令，也透传给远程通道', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    await transcribe({ file: AUDIO, language: 'zh', model: 'small' }, { runner: successRunner(calls) })
    expect(calls[0]?.args).toContain('zh')
    expect(calls[0]?.args).toContain('small')

    const seen: Array<string | undefined> = []
    const remote = async (input: { language?: string }): Promise<SttResult> => {
      seen.push(input.language)
      return { text: '远程文本', provider: 'gateway' }
    }
    await transcribe(
      { file: AUDIO, language: 'en' },
      { runner: exitRunner({ code: 1, stdout: '', stderr: 'boom' }), remote, readFile: async () => new Uint8Array() },
    )
    expect(seen).toEqual(['en'])
  })

  it('本机失败时回落到远程通道，原因不丢失', async () => {
    const remote = async (): Promise<SttResult> => ({ text: '远程结果', provider: 'aipdd-asr' })
    const result = await transcribe(
      { file: AUDIO },
      {
        runner: exitRunner({ code: 2, stdout: '', stderr: 'model not found' }),
        remote,
        readFile: async () => new Uint8Array([1, 2, 3]),
      },
    )
    expect(result).toMatchObject({ text: '远程结果', provider: 'aipdd-asr' })
  })

  it('远程返回空文本视为失败', async () => {
    const remote = async (): Promise<SttResult> => ({ text: '   ', provider: 'gateway' })
    await expect(transcribe(
      { file: AUDIO },
      { runner: null, remote, readFile: async () => new Uint8Array() },
    )).rejects.toThrow(/远程网关：远程语音识别没有返回文本/u)
  })

  it('全部失败：错误里带每个通道的原因与安装提示', async () => {
    const remote = async (): Promise<SttResult> => {
      throw new Error('HTTP 502 网关不可达')
    }
    const failure = transcribe(
      { file: AUDIO },
      {
        runner: exitRunner({ code: 1, stdout: '', stderr: 'Traceback: no such model' }),
        remote,
        readFile: async () => new Uint8Array(),
      },
    )
    await expect(failure).rejects.toThrow(/whisper 退出码 1.*no such model/u)
    await expect(failure).rejects.toThrow(/HTTP 502 网关不可达/u)
    await expect(failure).rejects.toThrow(/pip install openai-whisper/u)
    await expect(failure).rejects.toThrow(/AWBOTDSH_WHISPER_BIN/u)
    await expect(failure).rejects.toThrow(/AIPDD 网关/u)
  })

  it('没有任何提供方时直接给出安装提示', async () => {
    await expect(transcribe({ file: AUDIO }, { runner: null })).rejects.toThrow(/没有可用的语音识别通道.*pip install openai-whisper/u)
  })

  it('缺少可执行文件（ENOENT）被包装成可读原因', async () => {
    const missing: SttRunner = async () => {
      const error = Object.assign(new Error('spawn whisper ENOENT'), { code: 'ENOENT' })
      throw error
    }
    await expect(transcribe({ file: AUDIO }, { runner: missing })).rejects.toThrow(/本机 whisper：spawn whisper ENOENT/u)
  })

  it('缺少音频路径时立即报错', async () => {
    await expect(transcribe({ file: '  ' })).rejects.toThrow(/请提供待识别的音频文件路径/u)
  })
})

describe('boundedResult', () => {
  const long = '甲'.repeat(50)

  it('预算内原样返回同一个对象', () => {
    const result: SttResult = { text: '短文本', provider: 'p', segments: [{ start: 0, end: 1, text: '短文本' }] }
    expect(boundedResult(result, 100)).toBe(result)
  })

  it('超长文本被裁剪并带截断标记', () => {
    const bounded = boundedResult({ text: long, provider: 'p' }, 20)
    expect(bounded.text.length).toBeLessThanOrEqual(20)
    expect(bounded.text).toMatch(/已截断/u)
  })

  it('分段按累计长度裁剪，并标记截断', () => {
    const segments = [
      { start: 0, end: 1, text: '一二三四五' },
      { start: 1, end: 2, text: '六七八九十' },
      { start: 2, end: 3, text: '十一十二' },
    ]
    const bounded = boundedResult({ text: '一二三四五六七八九十十一十二', segments, provider: 'p' }, 12)
    expect(bounded.segments).toHaveLength(2)
    expect(bounded.text).toMatch(/已截断/u)
    expect(bounded.text.length).toBeLessThanOrEqual(12)
  })
})
