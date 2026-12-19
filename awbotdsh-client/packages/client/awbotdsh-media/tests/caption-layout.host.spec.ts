import { describe, expect, it } from 'vitest'
import {
  displayWidth,
  layoutScreens,
  splitBilingualCue,
  wrapCaption,
} from '../src/pipeline/caption-layout.ts'

/** 每行都不超过上限，且拼回去（去掉断行处补的空格）等于原文本。 */
function expectWrapped (text: string, maxWidth: number): string[] {
  const lines = wrapCaption(text, { maxWidth })
  for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(maxWidth + 1e-6)
  expect(lines.join('').replace(/\s/gu, '')).toBe(text.replace(/\s/gu, ''))
  return lines
}

describe('字幕排版：显示宽度', () => {
  it('全角字符算 1，拉丁字符算 0.55', () => {
    expect(displayWidth('你好')).toBe(2)
    expect(displayWidth('，')).toBe(1)
    expect(displayWidth('abc')).toBeCloseTo(1.65, 5)
    expect(displayWidth('你好abc')).toBeCloseTo(3.65, 5)
  })

  it('谚文字母按全角计', () => {
    expect(displayWidth('한국')).toBe(2)
  })

  it('组合符号不占宽度', () => {
    expect(displayWidth('e\u0301')).toBeCloseTo(0.55, 5)
    expect(displayWidth('\u304b\u3099')).toBe(1)
  })
})

describe('字幕排版：折行', () => {
  it('中英混排按宽度而不是字符数折行', () => {
    // 同样宽度下，拉丁文本能放下的字符数比汉字多。
    expect(wrapCaption('一二三四五', { maxWidth: 5 })).toEqual(['一二三四五'])
    expect(displayWidth('abcde')).toBeLessThan(5)
    const mixed = expectWrapped('我们一起来看看这个 hello world 的例子', 6)
    expect(mixed.length).toBeGreaterThan(1)
    expect(mixed.every(line => displayWidth(line) <= 6)).toBe(true)
  })

  it('优先在标点处断行，放得下的小句合并成一行', () => {
    expect(wrapCaption('大家好，我们开始。', { maxWidth: 10 })).toEqual(['大家好，我们开始。'])
    expect(wrapCaption('真的吗？我不信。', { maxWidth: 5 })).toEqual(['真的吗？', '我不信。'])
  })

  it('超宽小句在自然连接处断开：的/了/着 之后、和/在/但 之前', () => {
    // 上限 7：在「的」后断成 7 格，而不是把整个小句挤成 11 格。
    expect(wrapCaption('我们今天学习的字幕排版', { maxWidth: 7 })).toEqual(['我们今天学习的', '字幕排版'])
    // 「和」前断，不把「和字幕相关」拆开。
    expect(wrapCaption('我们讨论和字幕相关的细节', { maxWidth: 5 })).toEqual(['我们讨论', '和字幕相关', '的细节'])
  })

  it('避头尾：收尾标点不放行首，开头标点不放行尾', () => {
    // 切点落在「，」前会把逗号留在下一行行首，于是改在逗号之后断。
    expect(wrapCaption('一二三四，五六', { maxWidth: 4 })).toEqual(['一二三', '四，五六'])
    // 行尾的开头标点「「」被挪到下一行。
    expect(wrapCaption('他说「你好」我们走', { maxWidth: 5 })).toEqual(['他说「你', '好」我们走'])
    for (const text of ['真的吗？我不信。', '他说，我们要开始了。', '这是一个（很重要的）句子', '一二三四，五六', '他说「你好」我们走']) {
      for (const line of wrapCaption(text, { maxWidth: 4 })) {
        expect('，。！？、；：'.includes(line[0] ?? ''), line).toBe(false)
        expect('「『（'.includes(line.slice(-1)), line).toBe(false)
      }
    }
  })

  it('日文小假名与长音符不放在行首', () => {
    expect(wrapCaption('きょうは', { maxWidth: 3 })).toEqual(['きょう', 'は'])
    expect(wrapCaption('コーヒー', { maxWidth: 2 })).toEqual(['コー', 'ヒー'])
  })

  it('拉丁文在空格处断行，不把一个词切开', () => {
    expect(expectWrapped('the quick brown fox jumps', 5)).toEqual(['the quick', 'brown', 'fox jumps'])
    expect(expectWrapped('the quick brown fox jumps', 3)).toEqual(['the', 'quick', 'brown', 'fox', 'jumps'])
  })

  it('超长无标点句子也能折成多行且不丢字', () => {
    const text = '这是一段没有任何标点的超长句子我们看看它能被切成几行'
    const lines = expectWrapped(text, 10)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(10)
  })

  it('已有的换行是硬断行，不跨行合并', () => {
    expect(wrapCaption('第一行\n第二行', { maxWidth: 20 })).toEqual(['第一行', '第二行'])
  })

  it('空文本得到空数组', () => {
    expect(wrapCaption('', { maxWidth: 10 })).toEqual([])
    expect(wrapCaption('   ', { maxWidth: 10 })).toEqual([])
  })
})

describe('字幕排版：屏幕与时间', () => {
  it('每屏最多 maxRows 行并按宽度分配时间', () => {
    const long = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十'
    const screens = layoutScreens([{ text: long, startSec: 0, endSec: 10 }], { maxWidth: 10, maxRows: 2 })
    expect(screens.map(screen => screen.lines)).toEqual([
      ['一二三四五六七八九十', '一二三四五六七八九十'],
      ['一二三四五六七八九十'],
    ])
    // 三行等宽：前两屏各占 2/3，最后一屏占 1/3。
    expect(screens[0]?.startSec).toBe(0)
    expect(screens[0]?.endSec).toBeCloseTo(10 * 2 / 3, 6)
    expect(screens[1]?.startSec).toBeCloseTo(10 * 2 / 3, 6)
    expect(screens[1]?.endSec).toBe(10)
  })

  it('屏幕时间按显示宽度分配，不只是均分', () => {
    // 「好，」宽 2，「我们走吧。」宽 5：14 秒按 2:5 分成 4 秒与 10 秒。
    const screens = layoutScreens([{ text: '好，我们走吧。', startSec: 0, endSec: 14 }], { maxWidth: 5, maxRows: 1 })
    expect(screens.map(screen => screen.lines)).toEqual([['好，'], ['我们走吧。']])
    expect(screens.map(screen => [screen.startSec, screen.endSec])).toEqual([[0, 4], [4, 14]])
  })

  it('一条 cue 只占一屏时保留原时间轴', () => {
    const screens = layoutScreens([{ text: '短句。', startSec: 2, endSec: 5 }], { maxWidth: 20 })
    expect(screens).toEqual([{ lines: ['短句。'], startSec: 2, endSec: 5 }])
  })
})

describe('字幕排版：双语 cue 拆分', () => {
  it('英文 + 中文两行拆成 primary/secondary', () => {
    expect(splitBilingualCue('Hello world.\n你好世界。')).toEqual({ primary: 'Hello world.', secondary: '你好世界。' })
  })

  it('折行后的多行块按文字系统归组', () => {
    expect(splitBilingualCue('Hello\nworld\n你好世界。')).toEqual({ primary: 'Hello world', secondary: '你好世界。' })
  })

  it('单行文本原样返回', () => {
    expect(splitBilingualCue('只有一行字幕')).toEqual({ primary: '只有一行字幕' })
  })

  it('同一文字系统不拆：拉丁 + 拉丁、日文与中文', () => {
    expect(splitBilingualCue('Hello world.\nHola mundo.')).toEqual({ primary: 'Hello world.\nHola mundo.' })
    expect(splitBilingualCue('こんにちは世界\n你好世界。')).toEqual({ primary: 'こんにちは世界\n你好世界。' })
  })
})
