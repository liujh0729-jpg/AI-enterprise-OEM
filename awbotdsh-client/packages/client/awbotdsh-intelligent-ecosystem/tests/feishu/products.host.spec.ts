import { describe, expect, it, vi, type Mock } from 'vitest'
import type { WordDoc } from '../../src/daily/word-types.ts'
import {
  FEISHU_CONFIRM_REQUIRED_ERROR,
  FEISHU_NOT_CONFIGURED_ERROR,
  MAX_MARKDOWN_CHARS,
  MAX_MEMO_TITLE_CHARS,
  MAX_NOTIFY_CHARS,
  MAX_TITLE_CHARS,
  createFeishuProductService,
  memoTitle,
  notifyFeishu,
  publishFromProduct,
  publishMarkdownToDoc,
  publishMemo,
  publishWordDoc,
  sanitizeAttachmentName,
  wordToMarkdown,
  type FeishuBridge,
  type FeishuBridgePublishMarkdownInput,
  type FeishuBridgePublishMarkdownResult,
  type FeishuBridgeSendTextInput,
  type FeishuBridgeSendTextResult,
  type FeishuBridgeUploadFileInput,
  type FeishuBridgeUploadFileResult,
  type FeishuExportFile,
  type FeishuMemoInput,
  type FeishuMemoSource,
  type FeishuWordSource,
  type NotifyFeishuInput,
  type PublishFromProductInput,
} from '../../src/feishu/products.ts'

type PublishHandler = (input: FeishuBridgePublishMarkdownInput) => Promise<FeishuBridgePublishMarkdownResult>
type UploadHandler = (input: FeishuBridgeUploadFileInput) => Promise<FeishuBridgeUploadFileResult>
type SendHandler = (input: FeishuBridgeSendTextInput) => Promise<FeishuBridgeSendTextResult>

interface FakeBridgeOptions {
  configured?: boolean | (() => Promise<boolean>)
  publish?: PublishHandler
  upload?: UploadHandler
  send?: SendHandler
}

interface FakeBridge {
  bridge: FeishuBridge
  isConfigured: Mock<() => Promise<boolean>>
  publishMarkdown: Mock<PublishHandler>
  uploadFile: Mock<UploadHandler>
  sendText: Mock<SendHandler>
}

function createFakeBridge(options: FakeBridgeOptions = {}): FakeBridge {
  const configured = options.configured ?? true
  const isConfigured = typeof configured === 'function'
    ? vi.fn<() => Promise<boolean>>(configured)
    : vi.fn<() => Promise<boolean>>(async () => configured)
  const publishMarkdown = vi.fn<PublishHandler>(options.publish ?? (async () => ({
    ok: true,
    token: 'doc-token',
    url: 'https://feishu.test/docx/doc-token',
  })))
  const uploadFile = vi.fn<UploadHandler>(options.upload ?? (async (input: FeishuBridgeUploadFileInput) => ({
    ok: true,
    token: 'file-token',
    url: `https://feishu.test/file/${input.name}`,
  })))
  const sendText = vi.fn<SendHandler>(options.send ?? (async () => ({ ok: true, url: 'https://feishu.test/msg/1' })))
  return {
    bridge: { isConfigured, sendText, publishMarkdown, uploadFile },
    isConfigured,
    publishMarkdown,
    uploadFile,
    sendText,
  }
}

function sampleDoc(): WordDoc {
  return {
    id: 7,
    title: '季度经营报告',
    blocks: [
      { id: 'b1', type: 'paragraph', style: 'h1', runs: [{ text: '概览' }] },
      { id: 'b2', type: 'paragraph', style: 'normal', runs: [{ text: '营收' }, { text: '增长 18%', bold: true }] },
      { id: 'b3', type: 'paragraph', style: 'bullet', runs: [{ text: '完成目标' }] },
      { id: 'b4', type: 'table', rows: [['指标', '数值'], ['营收', '1200 万']] },
    ],
    page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  }
}

function sampleMemo(overrides: Partial<FeishuMemoInput> = {}): FeishuMemoInput {
  return {
    content: '## 周会记录\n\n讨论了发布计划',
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  }
}

describe('feishu product publishing adapter', () => {
  it('publishes a Word document as markdown with title and folder token', async () => {
    const fake = createFakeBridge()
    const doc = sampleDoc()
    const expected = '# 概览\n\n营收**增长 18%**\n\n- 完成目标\n\n| 指标 | 数值 |\n| --- | --- |\n| 营收 | 1200 万 |'
    expect(wordToMarkdown(doc)).toBe(expected)
    const result = await publishWordDoc({ doc, bridge: fake.bridge, folderToken: 'fld_1' })
    expect(result).toEqual({ ok: true, kind: 'doc', token: 'doc-token', url: 'https://feishu.test/docx/doc-token' })
    expect(fake.publishMarkdown).toHaveBeenCalledOnce()
    expect(fake.publishMarkdown).toHaveBeenCalledWith({
      title: '季度经营报告',
      markdown: expected,
      folderToken: 'fld_1',
    })
  })

  it('prefers the title override, truncates long titles and falls back for blank titles', async () => {
    const fake = createFakeBridge()
    const doc = sampleDoc()
    await publishWordDoc({ doc, bridge: fake.bridge, title: '  自定义标题  ' })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({ title: '自定义标题', markdown: wordToMarkdown(doc) })

    await publishWordDoc({ doc, bridge: fake.bridge, title: '   ' })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({ title: '季度经营报告', markdown: wordToMarkdown(doc) })

    const longTitle = '标'.repeat(MAX_TITLE_CHARS + 30)
    await publishWordDoc({ doc, bridge: fake.bridge, title: longTitle })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({
      title: '标'.repeat(MAX_TITLE_CHARS),
      markdown: wordToMarkdown(doc),
    })

    await publishWordDoc({ doc: { ...doc, title: '   ' }, bridge: fake.bridge })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({ title: '文档 7', markdown: wordToMarkdown(doc) })
  })

  it('publishes plain markdown to a doc and applies the 100k character limit', async () => {
    const fake = createFakeBridge()
    const tooLong = await publishMarkdownToDoc({ bridge: fake.bridge, title: '超限', markdown: 'a'.repeat(MAX_MARKDOWN_CHARS + 1) })
    expect(tooLong).toMatchObject({ ok: false, kind: 'doc' })
    expect(tooLong.error).toContain('Markdown 内容过长')
    expect(tooLong.error).toContain('too long')
    expect(fake.publishMarkdown).not.toHaveBeenCalled()

    const boundary = await publishMarkdownToDoc({ bridge: fake.bridge, title: '  ', markdown: 'a'.repeat(MAX_MARKDOWN_CHARS) })
    expect(boundary).toMatchObject({ ok: true, kind: 'doc', token: 'doc-token' })
    expect(fake.publishMarkdown).toHaveBeenCalledOnce()
    expect(fake.publishMarkdown.mock.calls[0]?.[0]).toEqual({
      title: '未命名文档',
      markdown: 'a'.repeat(MAX_MARKDOWN_CHARS),
    })
  })

  it('extracts memo titles from the first non-empty line without markdown markers, or falls back to a date', () => {
    expect(memoTitle('\n\n## **周报** [链接](https://x.test)\n正文')).toBe('周报 链接')
    expect(memoTitle('> - 待办事项')).toBe('待办事项')
    expect(memoTitle('1. 第一项任务')).toBe('第一项任务')
    expect(memoTitle('- [x] 已完成任务')).toBe('已完成任务')
    expect(memoTitle('长'.repeat(100))).toBe('长'.repeat(MAX_MEMO_TITLE_CHARS))
    expect(memoTitle('   \n\t', '2026-03-05T08:00:00.000Z')).toBe('2026-03-05')
    expect(memoTitle('```js\n```', '2026-03-05T08:00:00.000Z')).toBe('2026-03-05')
    expect(memoTitle('   ')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('sanitizes attachment names against traversal, invalid characters and length', () => {
    expect(sanitizeAttachmentName('../../etc/passwd')).toBe('passwd')
    expect(sanitizeAttachmentName('C:\\temp\\报告?.txt')).toBe('报告_.txt')
    expect(sanitizeAttachmentName('   ')).toBe('attachment')
    const longName = `${'a'.repeat(300)}.pdf`
    const safe = sanitizeAttachmentName(longName)
    expect(safe).toHaveLength(180)
    expect(safe.endsWith('.pdf')).toBe(true)
  })

  it('publishes a memo with uploaded attachments appended as markdown links', async () => {
    const fake = createFakeBridge()
    const result = await publishMemo({
      memo: sampleMemo(),
      bridge: fake.bridge,
      attachments: [
        { name: '../资料/会议纪要.pdf', path: '/tmp/会议纪要.pdf', mime: 'application/pdf' },
        { name: 'photo.png', base64: 'iVBORw0KGgo=', mime: 'image/png' },
      ],
    })
    expect(result).toEqual({ ok: true, kind: 'doc', token: 'doc-token', url: 'https://feishu.test/docx/doc-token' })
    expect(fake.uploadFile.mock.calls.map(call => call[0])).toEqual([
      { name: '会议纪要.pdf', path: '/tmp/会议纪要.pdf', mime: 'application/pdf' },
      { name: 'photo.png', base64: 'iVBORw0KGgo=', mime: 'image/png' },
    ])
    expect(fake.publishMarkdown).toHaveBeenCalledWith({
      title: '周会记录',
      markdown: [
        '## 周会记录',
        '',
        '讨论了发布计划',
        '',
        '---',
        '',
        '**附件 / Attachments**',
        '',
        '- [会议纪要.pdf](https://feishu.test/file/会议纪要.pdf)',
        '- [photo.png](https://feishu.test/file/photo.png)',
      ].join('\n'),
    })
  })

  it('publishes a memo without attachments using its date title when content is blank', async () => {
    const fake = createFakeBridge()
    const result = await publishMemo({
      memo: { content: '   ', createdAt: '2026-12-18T00:00:00.000Z' },
      bridge: fake.bridge,
    })
    expect(result).toMatchObject({ ok: true, kind: 'doc' })
    expect(fake.uploadFile).not.toHaveBeenCalled()
    expect(fake.publishMarkdown).toHaveBeenCalledWith({ title: '2026-12-18', markdown: '' })
  })

  it('rejects memo attachments without content and propagates attachment upload failures', async () => {
    const fake = createFakeBridge()
    const missing = await publishMemo({
      memo: sampleMemo(),
      bridge: fake.bridge,
      attachments: [{ name: 'empty.txt' }],
    })
    expect(missing).toMatchObject({ ok: false, kind: 'doc' })
    expect(missing.error).toContain('缺少文件内容')
    expect(missing.error).toContain('no path or base64')
    expect(fake.isConfigured).not.toHaveBeenCalled()
    expect(fake.uploadFile).not.toHaveBeenCalled()
    expect(fake.publishMarkdown).not.toHaveBeenCalled()

    const failing = createFakeBridge({ upload: async () => ({ ok: false, error: 'file too large' }) })
    const failed = await publishMemo({
      memo: sampleMemo(),
      bridge: failing.bridge,
      attachments: [{ name: 'big.pdf', base64: 'AA==' }],
    })
    expect(failed).toMatchObject({ ok: false, kind: 'doc' })
    expect(failed.error).toContain('附件上传失败')
    expect(failed.error).toContain('big.pdf')
    expect(failed.error).toContain('file too large')
    expect(failing.publishMarkdown).not.toHaveBeenCalled()
  })

  it('returns an actionable error when Feishu is not configured or configuration check throws', async () => {
    const unconfigured = createFakeBridge({ configured: false })
    const doc = sampleDoc()
    const results = await Promise.all([
      publishMarkdownToDoc({ bridge: unconfigured.bridge, title: '标题', markdown: '内容' }),
      publishWordDoc({ doc, bridge: unconfigured.bridge }),
      publishMemo({ memo: sampleMemo(), bridge: unconfigured.bridge }),
      notifyFeishu(unconfigured.bridge, { event: '测试', content: '内容', confirmed: true }),
    ])
    for (const result of results) {
      expect(result).toMatchObject({ ok: false })
      expect(result.error).toBe(FEISHU_NOT_CONFIGURED_ERROR)
      expect(result.error).toContain('飞书尚未配置')
      expect(result.error).toContain('Feishu is not configured')
    }
    expect(unconfigured.publishMarkdown).not.toHaveBeenCalled()
    expect(unconfigured.uploadFile).not.toHaveBeenCalled()
    expect(unconfigured.sendText).not.toHaveBeenCalled()

    const broken = createFakeBridge({ configured: async () => { throw new Error('credential store offline') } })
    const failed = await publishMarkdownToDoc({ bridge: broken.bridge, title: '标题', markdown: '内容' })
    expect(failed).toMatchObject({ ok: false, kind: 'doc' })
    expect(failed.error).toContain('无法检查飞书配置')
    expect(failed.error).toContain('credential store offline')
    expect(broken.publishMarkdown).not.toHaveBeenCalled()
  })

  it('passes through bridge error results and converts thrown errors into failures', async () => {
    const denied = createFakeBridge({ publish: async () => ({ ok: false, error: 'permission denied: docs:write' }) })
    const deniedResult = await publishMarkdownToDoc({ bridge: denied.bridge, title: '标题', markdown: '内容' })
    expect(deniedResult).toEqual({ ok: false, kind: 'doc', error: 'permission denied: docs:write' })

    const silent = createFakeBridge({ publish: async () => ({ ok: false }) })
    const silentResult = await publishMarkdownToDoc({ bridge: silent.bridge, title: '标题', markdown: '内容' })
    expect(silentResult).toMatchObject({ ok: false, kind: 'doc' })
    expect(silentResult.error).toContain('未返回原因')

    const thrown = createFakeBridge({ publish: async () => { throw new Error('network down') } })
    const thrownResult = await publishMarkdownToDoc({ bridge: thrown.bridge, title: '标题', markdown: '内容' })
    expect(thrownResult).toEqual({ ok: false, kind: 'doc', error: 'network down' })

    const uploadThrown = createFakeBridge({ upload: async () => { throw new Error('upload socket reset') } })
    const memoResult = await publishMemo({
      memo: sampleMemo(),
      bridge: uploadThrown.bridge,
      attachments: [{ name: 'a.pdf', base64: 'AA==' }],
    })
    expect(memoResult).toMatchObject({ ok: false, kind: 'doc' })
    expect(memoResult.error).toContain('附件上传失败')
    expect(memoResult.error).toContain('upload socket reset')
  })
})

describe('feishu notification adapter', () => {
  it('requires confirmation before sending and returns a needs-confirm state', async () => {
    const fake = createFakeBridge()
    const result = await notifyFeishu(fake.bridge, { event: '发布完成', content: '文档已同步' })
    expect(result).toEqual({ ok: false, kind: 'notify', needsConfirm: true, error: FEISHU_CONFIRM_REQUIRED_ERROR })
    expect(fake.isConfigured).not.toHaveBeenCalled()
    expect(fake.sendText).not.toHaveBeenCalled()
  })

  it('formats [event] content, defaults to bot identity and passes confirm through', async () => {
    const fake = createFakeBridge()
    const result = await notifyFeishu(fake.bridge, {
      event: '文档已发布',
      content: '季度报告已同步到飞书',
      confirmed: true,
    })
    expect(result).toEqual({ ok: true, kind: 'notify', url: 'https://feishu.test/msg/1' })
    expect(fake.isConfigured).toHaveBeenCalledOnce()
    expect(fake.sendText).toHaveBeenCalledWith({
      text: '[文档已发布] 季度报告已同步到飞书',
      identity: 'bot',
      confirm: true,
    })
  })

  it('forwards explicit identity, chatId, userId and confirm flag', async () => {
    const fake = createFakeBridge()
    await notifyFeishu(fake.bridge, {
      event: '审批提醒',
      content: '请处理\n第二行内容',
      confirmed: true,
      identity: 'user',
      confirm: false,
      chatId: ' oc_1 ',
      userId: 'ou_1',
    })
    expect(fake.sendText).toHaveBeenCalledWith({
      text: '[审批提醒] 请处理\n第二行内容',
      identity: 'user',
      confirm: false,
      chatId: 'oc_1',
      userId: 'ou_1',
    })
  })

  it('rejects empty events and over-long notification text', async () => {
    const fake = createFakeBridge()
    const empty = await notifyFeishu(fake.bridge, { event: '   ', content: '内容', confirmed: true })
    expect(empty).toMatchObject({ ok: false, kind: 'notify' })
    expect(empty.error).toContain('通知事件名不能为空')
    expect(fake.sendText).not.toHaveBeenCalled()

    const huge = await notifyFeishu(fake.bridge, {
      event: '大文本',
      content: 'a'.repeat(MAX_NOTIFY_CHARS),
      confirmed: true,
    })
    expect(huge).toMatchObject({ ok: false, kind: 'notify' })
    expect(huge.error).toContain('通知内容过长')
    expect(huge.error).toContain('too long')
    expect(fake.sendText).not.toHaveBeenCalled()
  })

  it('propagates sendText errors and catches thrown failures', async () => {
    const rejected = createFakeBridge({ send: async () => ({ ok: false, error: 'bot not in chat' }) })
    const rejectedResult = await notifyFeishu(rejected.bridge, { event: 'e', content: 'c', confirmed: true })
    expect(rejectedResult).toEqual({ ok: false, kind: 'notify', error: 'bot not in chat' })

    const thrown = createFakeBridge({ send: async () => { throw new Error('im token expired') } })
    const thrownResult = await notifyFeishu(thrown.bridge, { event: 'e', content: 'c', confirmed: true })
    expect(thrownResult).toEqual({ ok: false, kind: 'notify', error: 'im token expired' })
  })
})

describe('feishu publishFromProduct and product service', () => {
  it('uploads exported PPT bytes through uploadFile and reports a file result', async () => {
    const fake = createFakeBridge()
    const exportDeck = vi.fn(async (_id: number, _format: 'pptx') => ({
      filename: '季度汇报.pptx',
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      body: new Uint8Array([1, 2, 3]),
    }))
    const result = await publishFromProduct({
      what: 'ppt',
      id: 3,
      bridge: fake.bridge,
      adapters: { ppt: { export: exportDeck } },
    })
    expect(exportDeck).toHaveBeenCalledWith(3, 'pptx')
    expect(result).toEqual({
      ok: true,
      kind: 'file',
      token: 'file-token',
      url: 'https://feishu.test/file/季度汇报.pptx',
    })
    expect(fake.uploadFile).toHaveBeenCalledWith({
      name: '季度汇报.pptx',
      base64: 'AQID',
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    })
  })

  it('uploads exported Excel bytes with a sanitized filename and rejects empty exports', async () => {
    const fake = createFakeBridge()
    const exportXlsx = vi.fn(async (_id: number) => ({
      filename: '../报表.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: new Uint8Array([104, 105]),
    }))
    const result = await publishFromProduct({
      what: 'excel',
      id: 9,
      bridge: fake.bridge,
      adapters: { excel: { exportXlsx } },
    })
    expect(exportXlsx).toHaveBeenCalledWith(9)
    expect(result).toMatchObject({ ok: true, kind: 'file', token: 'file-token' })
    expect(fake.uploadFile).toHaveBeenCalledWith({
      name: '报表.xlsx',
      base64: 'aGk=',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })

    const empty = createFakeBridge()
    const emptyResult = await publishFromProduct({
      what: 'excel',
      id: 9,
      bridge: empty.bridge,
      adapters: {
        excel: {
          exportXlsx: async () => ({
            filename: 'empty.xlsx',
            type: 'application/octet-stream',
            body: new Uint8Array(),
          }),
        },
      },
    })
    expect(emptyResult).toMatchObject({ ok: false, kind: 'file' })
    expect(emptyResult.error).toContain('为空')
    expect(emptyResult.error).toContain('is empty')
    expect(empty.uploadFile).not.toHaveBeenCalled()
  })

  it('routes word and memo products through their adapters and reports missing adapters', async () => {
    const fake = createFakeBridge()
    const loadWord = vi.fn(async (_id: number) => sampleDoc())
    const wordResult = await publishFromProduct({
      what: 'word',
      id: 7,
      bridge: fake.bridge,
      title: '产品覆盖标题',
      adapters: { word: { load: loadWord } },
    })
    expect(loadWord).toHaveBeenCalledWith(7)
    expect(wordResult).toMatchObject({ ok: true, kind: 'doc' })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({ title: '产品覆盖标题', markdown: wordToMarkdown(sampleDoc()) })

    const memoResult = await publishFromProduct({
      what: 'memo',
      id: 5,
      bridge: fake.bridge,
      adapters: {
        memo: {
          load: async () => sampleMemo(),
          attachments: async () => [{ name: 'note.txt', base64: 'aGk=', mime: 'text/plain' }],
        },
      },
    })
    expect(memoResult).toMatchObject({ ok: true, kind: 'doc' })
    expect(fake.uploadFile).toHaveBeenCalledWith({ name: 'note.txt', base64: 'aGk=', mime: 'text/plain' })

    const missing = await publishFromProduct({ what: 'ppt', id: 1, bridge: fake.bridge })
    expect(missing).toMatchObject({ ok: false, kind: 'file' })
    expect(missing.error).toContain('未提供 ppt 适配器')
    expect(missing.error).toContain('No ppt adapter')
  })

  it('converts adapter exceptions into failed results without throwing', async () => {
    const fake = createFakeBridge()
    const wordFailed = await publishFromProduct({
      what: 'word',
      id: 404,
      bridge: fake.bridge,
      adapters: { word: { load: async () => { throw new Error('文档不存在') } } },
    })
    expect(wordFailed).toMatchObject({ ok: false, kind: 'doc' })
    expect(wordFailed.error).toContain('读取 Word 文档失败')
    expect(wordFailed.error).toContain('文档不存在')

    const pptFailed = await publishFromProduct({
      what: 'ppt',
      id: 2,
      bridge: fake.bridge,
      adapters: { ppt: { export: async () => { throw new Error('pptx build failed') } } },
    })
    expect(pptFailed).toMatchObject({ ok: false, kind: 'file' })
    expect(pptFailed.error).toContain('导出 PPT 失败')
    expect(pptFailed.error).toContain('pptx build failed')
    expect(fake.uploadFile).not.toHaveBeenCalled()
  })

  it('creates a service that loads Word and memo sources and delegates markdown publishing', async () => {
    const fake = createFakeBridge()
    const wordGet = vi.fn((_id: number) => sampleDoc())
    const memos: FeishuMemoSource = {
      get: () => sampleMemo({
        content: '随手记正文',
        attachments: [{ id: 11, name: 'memo.pdf', mime: 'application/pdf' }],
      }),
      file: id => ({ path: `/memo-files/f-${id}`, name: 'memo.pdf', mime: 'application/pdf' }),
    }
    const word: FeishuWordSource = { get: wordGet }
    const service = createFeishuProductService({ bridge: fake.bridge, word, memos })
    await expect(service.isConfigured()).resolves.toBe(true)

    const wordResult = await service.publishWord({ id: 7, folderToken: 'fld_w' })
    expect(wordGet).toHaveBeenCalledWith(7)
    expect(wordResult).toMatchObject({ ok: true, kind: 'doc', token: 'doc-token' })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({
      title: '季度经营报告',
      markdown: wordToMarkdown(sampleDoc()),
      folderToken: 'fld_w',
    })

    const memoResult = await service.publishMemo({ id: 2, title: '自定义随手记标题' })
    expect(memoResult).toMatchObject({ ok: true, kind: 'doc' })
    expect(fake.uploadFile).toHaveBeenCalledWith({
      name: 'memo.pdf',
      path: '/memo-files/f-11',
      mime: 'application/pdf',
    })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({
      title: '自定义随手记标题',
      markdown: '随手记正文\n\n---\n\n**附件 / Attachments**\n\n- [memo.pdf](https://feishu.test/file/memo.pdf)',
    })

    const markdownResult = await service.publishMarkdown({ title: '直接发布', markdown: '# 内容' })
    expect(markdownResult).toMatchObject({ ok: true, kind: 'doc' })
    expect(fake.publishMarkdown).toHaveBeenLastCalledWith({ title: '直接发布', markdown: '# 内容' })

    const viaProduct = await service.publishFromProduct({ what: 'word', id: 7 })
    expect(viaProduct).toMatchObject({ ok: true, kind: 'doc' })
    expect(wordGet).toHaveBeenCalledTimes(2)

    const memoViaProduct = await service.publishFromProduct({ what: 'memo', id: 2 })
    expect(memoViaProduct).toMatchObject({ ok: true, kind: 'doc' })
  })

  it('reports missing memo service, missing attachment reader and source failures', async () => {
    const fake = createFakeBridge()
    const wordOnly = createFeishuProductService({
      bridge: fake.bridge,
      word: { get: async () => sampleDoc() },
    })
    const noMemos = await wordOnly.publishMemo({ id: 1 })
    expect(noMemos).toMatchObject({ ok: false, kind: 'doc' })
    expect(noMemos.error).toContain('未提供随手记服务')
    expect(noMemos.error).toContain('Memo service is not available')

    const noReader = createFeishuProductService({
      bridge: fake.bridge,
      word: { get: async () => sampleDoc() },
      memos: { get: () => sampleMemo({ attachments: [{ id: 11, name: 'memo.pdf' }] }) },
    })
    const unreadable = await noReader.publishMemo({ id: 3 })
    expect(unreadable).toMatchObject({ ok: false, kind: 'doc' })
    expect(unreadable.error).toContain('无法读取随手记附件')
    expect(unreadable.error).toContain('attachment file reader is unavailable')

    const brokenWord = createFeishuProductService({
      bridge: fake.bridge,
      word: { get: () => { throw new Error('word db locked') } },
    })
    const failed = await brokenWord.publishWord({ id: 8 })
    expect(failed).toMatchObject({ ok: false, kind: 'doc' })
    expect(failed.error).toContain('读取 Word 文档失败')
    expect(failed.error).toContain('word db locked')
    expect(fake.isConfigured).not.toHaveBeenCalled()
  })

  it('uses injected notify implementations and default bridge notify, and reports isConfigured failures', async () => {
    const fake = createFakeBridge()
    const customNotify = vi.fn(async (input: NotifyFeishuInput) => ({
      ok: true,
      kind: 'notify' as const,
      url: `https://custom.test/${input.event}`,
    }))
    const service = createFeishuProductService({
      bridge: fake.bridge,
      word: { get: () => sampleDoc() },
      notify: customNotify,
    })
    const custom = await service.notify({ event: '审批', content: '请确认', confirmed: true })
    expect(custom).toEqual({ ok: true, kind: 'notify', url: 'https://custom.test/审批' })
    expect(customNotify).toHaveBeenCalledWith({ event: '审批', content: '请确认', confirmed: true })
    expect(fake.sendText).not.toHaveBeenCalled()

    const defaultService = createFeishuProductService({ bridge: fake.bridge, word: { get: () => sampleDoc() } })
    const gated = await defaultService.notify({ event: '通知', content: '内容' })
    expect(gated).toMatchObject({ ok: false, kind: 'notify', needsConfirm: true })
    const sent = await defaultService.notify({ event: '通知', content: '内容', confirmed: true })
    expect(sent).toMatchObject({ ok: true, kind: 'notify', url: 'https://feishu.test/msg/1' })
    expect(fake.sendText).toHaveBeenCalledWith({ text: '[通知] 内容', identity: 'bot', confirm: true })

    const broken = createFakeBridge({ configured: async () => { throw new Error('offline') } })
    const brokenService = createFeishuProductService({ bridge: broken.bridge, word: { get: () => sampleDoc() } })
    await expect(brokenService.isConfigured()).resolves.toBe(false)
  })

  it('accepts adapters provided to service.publishFromProduct for ppt', async () => {
    const fake = createFakeBridge()
    const service = createFeishuProductService({ bridge: fake.bridge, word: { get: () => sampleDoc() } })
    const deck: FeishuExportFile = {
      filename: 'slides.pptx',
      type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      body: new Uint8Array([9, 8, 7]),
    }
    const product: PublishFromProductInput = {
      what: 'ppt',
      id: 4,
      bridge: fake.bridge,
      adapters: { ppt: { export: async () => deck } },
    }
    const direct = await publishFromProduct(product)
    expect(direct).toMatchObject({ ok: true, kind: 'file', token: 'file-token' })

    const viaService = await service.publishFromProduct({
      what: 'ppt',
      id: 4,
      adapters: { ppt: { export: async () => deck } },
    })
    expect(viaService).toMatchObject({ ok: true, kind: 'file', token: 'file-token' })
    expect(fake.uploadFile).toHaveBeenLastCalledWith({
      name: 'slides.pptx',
      base64: 'CQgH',
      mime: deck.type,
    })
  })
})
