import { describe, expect, it } from 'vitest'
import { bestVariant, matchDomainRule, parseM3u8, segmentIv, xorDecrypt } from '../../src/awb-marketing/hub/hub-hls.ts'
import { buildYtDlpArgs, assertMediaUrl, classifyYtDlpError, parseProgressLine, parseYtDlpInfo } from '../../src/awb-marketing/hub/hub-ytdlp.ts'
import { classify, extractMediaUrls, fileNameFromUrl, parseImport, topDomain } from '../../src/awb-marketing/hub/hub-sniffer.ts'
import { summarizeByPlatform, toCsv } from '../../src/awb-marketing/hub/hub-report.ts'
import { darkHorses, durationBucket, median, overlapMatrix, topicRanking } from '../../src/awb-marketing/hub/hub-insights.ts'
import { pluginForDomain, applyPlugins } from '../../src/awb-marketing/hub/hub-platform-plugins.ts'

describe('hls and rules', () => {
  it('parses a master playlist and picks the highest bandwidth', () => {
    const master = parseM3u8('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000\nhigh/index.m3u8', 'https://cdn.example.com/a/master.m3u8')
    expect(master.master).toBe(true)
    expect(bestVariant(master)).toBe('https://cdn.example.com/a/high/index.m3u8')
  })

  it('parses a media playlist with AES-128 key and resolves segment URLs', () => {
    const media = parseM3u8('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001\n#EXTINF:6,\nseg1.ts\n#EXTINF:6,\nseg2.ts\n#EXT-X-ENDLIST', 'https://cdn.example.com/v/index.m3u8')
    expect(media.segments).toEqual(['https://cdn.example.com/v/seg1.ts', 'https://cdn.example.com/v/seg2.ts'])
    expect(media.key).toMatchObject({ method: 'AES-128', uri: 'https://cdn.example.com/v/key.bin' })
    expect(media.endList).toBe(true)
    expect(segmentIv('', 2).toString('hex')).toBe('00000000000000000000000000000002')
  })

  it('matches wildcard, subdomain, exact and negated domain rules in order', () => {
    expect(matchDomainRule('a.qq.com', '*.qq.com')).toBe(true)
    expect(matchDomainRule('qq.com', '*.qq.com')).toBe(false)
    expect(matchDomainRule('x.example.com', 'example.com')).toBe(true)
    expect(matchDomainRule('static.qq.com', '*.qq.com\n!static.qq.com')).toBe(false)
    expect(matchDomainRule('static.qq.com', '!static.qq.com\n*.qq.com')).toBe(true)
    expect(matchDomainRule('anything', '')).toBe(true)
  })

  it('xors the first bytes for WeChat Channel media', () => {
    // 默认只解前 key.length 字节；指定长度时按循环密钥处理更多字节。
    expect(Array.from(xorDecrypt(new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([0xff, 0x00])))).toEqual([0xfe, 0x02, 3, 4, 5])
    expect(Array.from(xorDecrypt(new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([0xff, 0x00]), 5))).toEqual([0xfe, 0x02, 0xfc, 0x04, 0xfa])
  })
})

describe('yt-dlp integration', () => {
  it('builds safe argv with a terminator and never disables certificates', () => {
    const args = buildYtDlpArgs({ mode: 'video', url: 'https://v.douyin.com/x', formatId: '137', outputTemplate: '%(title)s.%(ext)s' })
    expect(args[args.length - 2]).toBe('--')
    expect(args[args.length - 1]).toBe('https://v.douyin.com/x')
    expect(args.join(' ')).not.toContain('--no-check-certificates')
    expect(args).toContain('-f')
    expect(args).toContain('137+bestaudio/best')
    expect(buildYtDlpArgs({ mode: 'parse', url: 'https://x.com/v' })).toContain('--dump-json')
    expect(buildYtDlpArgs({ mode: 'subtitle', url: 'https://x.com/v', subtitleLang: 'zh' })).toContain('--write-subs')
  })

  it('rejects non-http links', () => {
    expect(() => assertMediaUrl('file:///etc/passwd')).toThrow('http')
    expect(assertMediaUrl('https://a.com/v?id=1')).toBe('https://a.com/v?id=1')
  })

  it('parses dump-json into the unified media model', () => {
    const info = parseYtDlpInfo({
      id: 'abc', title: '测试视频', uploader: '作者', duration: 12.5, thumbnail: 'https://t/c.jpg', webpage_url: 'https://a.com/v',
      formats: [
        { format_id: '137', ext: 'mp4', height: 1080, vcodec: 'avc1', acodec: 'none', filesize: 1000 },
        { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a', filesize: 200 },
      ],
      subtitles: { 'zh-CN': [] },
    })
    expect(info.title).toBe('测试视频')
    expect(info.formats.map(format => format.formatId)).toEqual(['137'])
    expect(info.audioFormats.map(format => format.formatId)).toEqual(['140'])
    expect(info.subtitles).toEqual(['zh-CN'])
  })

  it('parses progress lines and classifies common errors', () => {
    expect(parseProgressLine('[download]  12.3% of 100.00MiB at 2.00MiB/s ETA 00:30')).toMatchObject({ percent: 12.3, speed: '2.00MiB/s', eta: '00:30' })
    expect(parseProgressLine('nothing here')).toBeNull()
    expect(classifyYtDlpError('ERROR: Video unavailable')).toBe('视频不存在或已被删除')
    expect(classifyYtDlpError('ERROR: ffmpeg not found')).toContain('FFmpeg')
  })
})

describe('sniffer helpers', () => {
  it('classifies by mime or url extension', () => {
    expect(classify('video/mp4')).toEqual({ type: 'video', suffix: '.mp4' })
    expect(classify('https://a/b.m3u8?x=1')).toEqual({ type: 'm3u8', suffix: '.m3u8' })
    expect(classify('application/octet-stream')).toEqual({ type: 'other', suffix: '' })
  })

  it('derives the registrable domain', () => {
    expect(topDomain('a.b.xiaohongshu.com')).toBe('xiaohongshu.com')
    expect(topDomain('m.weibo.com.cn')).toBe('weibo.com.cn')
  })

  it('extracts media urls from page html', () => {
    const urls = extractMediaUrls('<video src="https://cdn/a.mp4"></video><script>var m="https://cdn/b.m3u8?token=1"</script><img src="https://cdn/c.jpg">')
    expect(urls.sort()).toEqual(['https://cdn/a.mp4', 'https://cdn/b.m3u8?token=1', 'https://cdn/c.jpg'].sort())
  })

  it('imports resd rows, json arrays and plain links', () => {
    const rows = parseImport('https://a.com/1\n{"url":"https://b.com/2","description":"标题"}\nnot a link')
    expect(rows.map(row => row.url)).toEqual(['https://a.com/1', 'https://b.com/2'])
    expect(rows[1]?.description).toBe('标题')
  })

  it('keeps a usable file name', () => {
    expect(fileNameFromUrl('https://cdn/x/y%20z.mp4?t=1')).toBe('y z.mp4')
    expect(fileNameFromUrl('https://cdn/api?id=3', '.mp4')).toBe('api.mp4')
  })
})

describe('report, insights and platform plugins', () => {
  it('summarizes works per platform and exports csv', () => {
    const rows = summarizeByPlatform([
      { platform: 'douyin', plays: 100, likes: 10, comments: 1 },
      { platform: 'douyin', plays: 50, likes: 5, comments: 2 },
      { platform: 'xhs', plays: 300, likes: 30, comments: 3 },
    ], { douyin: 2, xhs: 1 })
    expect(rows[0]).toMatchObject({ platform: 'xhs', works: 1, plays: 300 })
    expect(rows[1]).toMatchObject({ platform: 'douyin', accounts: 2, works: 2, plays: 150, likes: 15 })
    const csv = toCsv([{ a: 1, b: 'x,y' }])
    expect(csv.split('\n')[1]).toBe('1,"x,y"')
  })

  it('computes medians, duration buckets, topics, dark horses and overlap', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 2])).toBe(3)
    expect(durationBucket(20)).toBe('15-30s')
    expect(durationBucket(3600)).toBe('>10min')
    const works = [
      { id: 1, platform: 'douyin', title: 'A', topics: ['美妆'], plays: 1000, likes: 100, saves: 20, comments: 5, duration: 20, kind: '视频', accounts: ['u1', 'u2'] },
      { id: 2, platform: 'douyin', title: 'B', topics: ['美妆', '教程'], plays: 100, likes: 10, saves: 1, comments: 1, duration: 40, kind: '视频', accounts: ['u1'] },
      { id: 3, platform: 'douyin', title: 'C', topics: [], plays: 300, likes: 30, saves: 2, comments: 2, duration: 70, kind: '图文', accounts: ['u2'] },
    ]
    expect(topicRanking(works)[0]?.topic).toBe('美妆')
    expect(topicRanking(works).some(row => row.topic === '（无话题）')).toBe(true)
    expect(darkHorses(works)[0]?.id).toBe(1)
    const overlap = overlapMatrix(works)
    expect(overlap.coOccurred).toBe(1)
    expect(overlap.pairs[0]).toEqual({ a: 'u1', b: 'u2', count: 1 })
  })

  it('routes domains to platform plugins and merges patches', () => {
    expect(pluginForDomain('www.xiaohongshu.com')?.key).toBe('xhs')
    expect(pluginForDomain('unknown.example.org')).toBeNull()
    const patch = applyPlugins({ url: 'https://cdn.bilibili.com/a.m4a', domain: 'bilibili.com', type: 'video', description: '' })
    expect(patch.platform).toBe('哔哩哔哩')
    expect(patch.type).toBe('audio')
  })
})
