import { describe, expect, it, vi } from 'vitest'
import {
  PUBLISH_PLATFORMS,
  publishHtmlFromBlocks,
  publishTextFromBlocks,
  publishWordDoc,
  type BrowserPublishBridge,
} from '../../src/daily/word-publish.ts'
import type { WordDoc } from '../../src/daily/word-types.ts'

function sampleDoc(): WordDoc {
  return {
    id: 1,
    title: '季度总结',
    blocks: [
      { id: 'b1', type: 'paragraph', style: 'h1', runs: [{ text: '季度总结', bold: true }] },
      { id: 'b2', type: 'paragraph', style: 'normal', runs: [{ text: '营收增长 20%。', color: '112233' }] },
      { id: 'b3', type: 'paragraph', style: 'bullet', runs: [{ text: '要点一' }] },
      { id: 'b4', type: 'table', rows: [['平台', '阅读'], ['公众号', '100']] },
    ],
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
    createdAt: '',
    updatedAt: '',
  }
}

describe('word publish conversion', () => {
  it('renders restricted HTML with headings, formatting, lists and table rows', () => {
    const html = publishHtmlFromBlocks(sampleDoc().blocks)
    expect(html).toContain('<h2><strong>季度总结</strong></h2>')
    expect(html).toContain('<span style="color:#112233">营收增长 20%。</span>')
    expect(html).toContain('<ul><li>要点一</li></ul>')
    expect(html).toContain('<p>平台 | 阅读</p>')
    expect(html).not.toContain('<table')
  })

  it('renders plain text with list markers and table rows', () => {
    const text = publishTextFromBlocks(sampleDoc().blocks)
    expect(text).toContain('## 季度总结')
    expect(text).toContain('- 要点一')
    expect(text).toContain('公众号 | 100')
  })
})

describe('publishWordDoc', () => {
  it('uses the Chrome extension first and skips CDP when it succeeds', async () => {
    const distribute = vi.fn<BrowserPublishBridge['distribute']>(async () => ({
      jobId: 'job-1',
      logs: [{ platformCode: 'weixin', status: 'SUCCESS', publishedUrl: 'https://mp.weixin.qq.com/s/1' }],
    }))
    const cdpPublish = vi.fn<BrowserPublishBridge['cdpPublish']>()
    const result = await publishWordDoc(sampleDoc(), '发布标题', ['weixin'], { distribute, cdpPublish })
    expect(result.ok).toBe(true)
    expect(result.results).toEqual([{
      platform: 'weixin',
      name: '微信公众号',
      status: 'SUCCESS',
      method: 'extension',
      publishedUrl: 'https://mp.weixin.qq.com/s/1',
      errorMsg: '',
    }])
    expect(distribute).toHaveBeenCalledWith(expect.objectContaining({
      platformCodes: ['weixin'],
      title: '发布标题',
      autoPublish: true,
    }))
    expect(cdpPublish).not.toHaveBeenCalled()
  })

  it('falls back to Chrome CDP for platforms the extension fails or misses', async () => {
    const distribute = vi.fn<BrowserPublishBridge['distribute']>(async () => ({
      logs: [
        { platformCode: 'weixin', status: 'SUCCESS', publishedUrl: 'https://mp.weixin.qq.com/s/1' },
        { platformCode: 'weibo', status: 'FAILED', errorMsg: '发布按钮未找到' },
      ],
    }))
    const cdpPublish = vi.fn<BrowserPublishBridge['cdpPublish']>(async ({ platformCode }) => ({
      platformCode,
      status: 'SUCCESS',
      publishedUrl: `https://example.com/${platformCode}`,
    }))
    const result = await publishWordDoc(sampleDoc(), '发布标题', ['weixin', 'weibo', 'zhihu'], { distribute, cdpPublish })
    expect(result.ok).toBe(true)
    expect(cdpPublish.mock.calls.map(call => call[0].platformCode)).toEqual(['weibo', 'zhihu'])
    expect(result.results.find(item => item.platform === 'weibo')).toMatchObject({ status: 'SUCCESS', method: 'cdp' })
    expect(result.results.find(item => item.platform === 'zhihu')).toMatchObject({ status: 'SUCCESS', method: 'cdp' })
  })

  it('falls back to CDP for all platforms when the extension is unavailable', async () => {
    const distribute = vi.fn<BrowserPublishBridge['distribute']>(async () => {
      throw new Error('extension missing')
    })
    const cdpPublish = vi.fn<BrowserPublishBridge['cdpPublish']>(async ({ platformCode }) => ({
      platformCode,
      status: platformCode === 'douyin' ? 'FAILED' : 'SUCCESS',
      errorMsg: platformCode === 'douyin' ? '未找到输入框' : '',
    }))
    const result = await publishWordDoc(sampleDoc(), '', ['weibo', 'douyin'], { distribute, cdpPublish })
    expect(result.ok).toBe(false)
    expect(result.results.find(item => item.platform === 'douyin')).toMatchObject({
      status: 'FAILED',
      method: 'cdp',
      errorMsg: '未找到输入框',
    })
    expect(cdpPublish).toHaveBeenCalledTimes(2)
  })

  it('prefers the configured WeChat Official API and still uses the browser for other channels', async () => {
    const distribute = vi.fn<BrowserPublishBridge['distribute']>(async () => ({
      logs: [{ platformCode: 'weibo', status: 'SUCCESS', publishedUrl: 'https://weibo.com/1' }],
    }))
    const cdpPublish = vi.fn<BrowserPublishBridge['cdpPublish']>()
    const publish = vi.fn(async () => ({
      platform: 'weixin',
      name: '微信公众号',
      status: 'SUCCESS' as const,
      method: 'api' as const,
      publishedUrl: 'https://mp.weixin.qq.com/s/api',
      errorMsg: '',
      note: '发布成功',
    }))
    const wechat = { configured: vi.fn(async () => true), publish }
    const result = await publishWordDoc(sampleDoc(), '发布标题', ['weixin', 'weibo'], { distribute, cdpPublish }, wechat)
    expect(result.ok).toBe(true)
    expect(publish).toHaveBeenCalledWith({ doc: sampleDoc(), title: '发布标题' })
    expect(distribute).toHaveBeenCalledWith(expect.objectContaining({ platformCodes: ['weibo'] }))
    expect(cdpPublish).not.toHaveBeenCalled()
    expect(result.results.find(item => item.platform === 'weixin')).toMatchObject({ method: 'api', status: 'SUCCESS' })

    // 只发公众号且接口已配置时，不依赖浏览器桥也能发送。
    const onlyWechat = await publishWordDoc(sampleDoc(), '发布标题', ['weixin'], undefined, wechat)
    expect(onlyWechat.ok).toBe(true)
  })

  it('validates the title, platforms and browser bridge', async () => {
    const bridge = {
      distribute: vi.fn<BrowserPublishBridge['distribute']>(async () => ({})),
      cdpPublish: vi.fn<BrowserPublishBridge['cdpPublish']>(async () => ({})),
    }
    const noTitle: WordDoc = { ...sampleDoc(), title: '' }
    await expect(publishWordDoc(noTitle, '  ', ['weibo'], bridge)).rejects.toThrow(/标题/u)
    await expect(publishWordDoc(sampleDoc(), '标题', [], bridge)).rejects.toThrow(/至少选择一个发布平台/u)
    await expect(publishWordDoc(sampleDoc(), '标题', ['unknown'], bridge)).rejects.toThrow(/不支持/u)
    await expect(publishWordDoc(sampleDoc(), '标题', ['weibo'], undefined)).rejects.toThrow(/浏览器自动化服务/u)
    expect(PUBLISH_PLATFORMS.map(item => item.code)).toEqual([
      'weixin', 'weibo', 'xiaohongshu', 'douyin', 'zhihu', 'toutiao', 'kuaishou',
      'weixin_channels', 'zsxq', 'baijiahao', 'bilibili', 'jianshu', 'douban',
    ])
  })
})
