import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BGM_EXTENSIONS,
  canPublishSubtitle,
  hasAllowedExtension,
  hasSubtitleCue,
  resolvePathWithinDirectory,
  sanitizeUploadName,
  stagedPath,
} from '../src/pipeline/file-safety.ts'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'file-safety-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('路径白名单', () => {
  it('允许目录内的文件', () => {
    const root = tempDir()
    writeFileSync(join(root, 'a.mp4'), 'x')
    expect(resolvePathWithinDirectory(root, 'a.mp4')).toBe(join(root, 'a.mp4'))
  })

  it('拒绝 ../ 越界与绝对路径越界', () => {
    const root = tempDir()
    const outside = tempDir()
    writeFileSync(join(outside, 'secret.txt'), 'x')
    expect(() => resolvePathWithinDirectory(root, '../secret.txt')).toThrow()
    expect(() => resolvePathWithinDirectory(root, join(outside, 'secret.txt'))).toThrow(/不在允许的目录内/u)
  })

  it('空路径与不存在的文件报错', () => {
    const root = tempDir()
    expect(() => resolvePathWithinDirectory(root, '')).toThrow(/不能为空/u)
    expect(() => resolvePathWithinDirectory(root, 'missing.mp4')).toThrow()
  })
})

describe('文件名清理', () => {
  it('去掉目录部分', () => {
    expect(sanitizeUploadName('C:\\Users\\x\\片段.mp4')).toBe('片段.mp4')
    expect(sanitizeUploadName('../../etc/passwd.mp3')).toBe('passwd.mp3')
  })

  it('替换非法字符并去首尾点与空白', () => {
    expect(sanitizeUploadName('a<b>c:d.mp4')).toBe('a_b_c_d.mp4')
    // 前导点会被去掉，避免生成隐藏文件。
    expect(sanitizeUploadName('  .hidden.  ')).toBe('hidden')
  })

  it('去掉控制符与双向控制符', () => {
    expect(sanitizeUploadName('photo\u202egnp.mp3')).toBe('photognp.mp3')
    expect(sanitizeUploadName('a\u0000b\u0085c.mp4')).toBe('abc.mp4')
  })

  it('Windows 保留名加前缀', () => {
    expect(sanitizeUploadName('CON.mp4')).toBe('_CON.mp4')
    expect(sanitizeUploadName('com1.wav')).toBe('_com1.wav')
  })

  it('清理后为空时报错', () => {
    expect(() => sanitizeUploadName('...')).toThrow(/文件名无效/u)
  })

  it('限制长度但保留扩展名', () => {
    const name = sanitizeUploadName(`${'长'.repeat(300)}.mp4`, 20)
    expect(name.endsWith('.mp4')).toBe(true)
    expect(name.length).toBeLessThanOrEqual(24)
  })
})

describe('字幕完整性', () => {
  it('带完整时间 cue 才算有效', () => {
    expect(hasSubtitleCue('1\n00:00:01,000 --> 00:00:02,000\n你好\n')).toBe(true)
    expect(hasSubtitleCue('1\n你好\n')).toBe(false)
    expect(hasSubtitleCue('')).toBe(false)
    expect(canPublishSubtitle('1\n00:00:01,000 --> 00:00:02,000\n你好')).toBe(true)
    expect(canPublishSubtitle('')).toBe(false)
  })

  it('时间行允许箭头两侧空格并带位置参数', () => {
    expect(hasSubtitleCue('00:00:01,000-->00:00:02,000 X1:40 X2:600')).toBe(true)
  })
})

describe('扩展名与暂存路径', () => {
  it('扩展名不区分大小写', () => {
    expect(hasAllowedExtension('Track.MP3', BGM_EXTENSIONS)).toBe(true)
    expect(hasAllowedExtension('video.mp4', BGM_EXTENSIONS)).toBe(false)
  })

  it('暂存路径在目标目录内且文件名被清理', () => {
    const root = tempDir()
    mkdirSync(join(root, 'sub'), { recursive: true })
    const staged = stagedPath(join(root, 'sub'), '../evil\u202e.mp3')
    expect(staged.startsWith(join(root, 'sub'))).toBe(true)
    expect(staged).toContain('evil.mp3')
  })
})
