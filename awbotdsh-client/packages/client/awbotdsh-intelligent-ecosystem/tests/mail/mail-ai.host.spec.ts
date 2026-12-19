import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MailEngine, type MailEngineDeps } from '../../src/mail/mail-engine.ts'
import { MailStore } from '../../src/mail/mail-state.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function store(): MailStore {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-ai-')))
  roots.push(root)
  return MailStore.open(root)
}

interface SeedMail {
  key: string
  subject: string
  from?: string
  receivedAt?: string
  unread?: boolean
  hasAttachments?: boolean
}

function seed(mailbox: MailStore, rows: SeedMail[]): void {
  mailbox.mergeIndex('a1', rows.map(row => ({
    key: row.key,
    subject: row.subject,
    fromAddress: row.from ?? 'peer@other.test',
    fromName: '',
    receivedAt: row.receivedAt ?? '2026-12-05T08:00:00.000Z',
    unread: row.unread ?? true,
    hasAttachments: row.hasAttachments ?? false,
    folder: 'INBOX',
  })))
}

function seedSent(mailbox: MailStore, rows: Array<{ subject: string; body: string }>): void {
  for (const row of rows) {
    const draft = mailbox.addDraft({ accountId: 'a1', subject: row.subject, body: row.body, toAddress: 'peer@other.test' })
    mailbox.markDraftSent(draft.id)
  }
}

interface Harness {
  engine: MailEngine
  mailbox: MailStore
  /** 每次模型调用的系统提示与用户提示；没有调用就是空数组。 */
  prompts: Array<{ system: string; prompt: string }>
}

/**
 * 组合级 harness：真实 MailStore 落在临时目录，只有模型补全被替换，
 * 因此六个 AI 动作走的是引擎的完整分派与解析路径。
 */
function harness(options: {
  reply?: (system: string, prompt: string) => string | Promise<string>
  noModel?: boolean
} = {}): Harness {
  const mailbox = store()
  mailbox.saveAccount({ id: 'a1', name: '工作邮箱', email: 'me@corp.test', imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test' })
  const prompts: Array<{ system: string; prompt: string }> = []
  const reply = options.reply ?? (() => '[]')
  const ask = async (system: string, prompt: string): Promise<string> => {
    prompts.push({ system, prompt })
    return await reply(system, prompt)
  }
  const generation: MailEngineDeps['generation'] = {
    summarize: async () => '一句话摘要',
    draft: async () => ({ subject: 'Re: 标题', body: '草稿正文' }),
    ...(options.noModel === true ? {} : { ask }),
  }
  const deps: MailEngineDeps = {
    store: mailbox,
    secrets: { get: async () => 'pw', set: async () => undefined, remove: async () => undefined },
    channels: {
      imap: async () => { throw new Error('AI 动作不应连接 IMAP') },
      pop3: async () => { throw new Error('AI 动作不应连接 POP3') },
      smtp: async () => { throw new Error('AI 动作不应连接 SMTP') },
      secret: async () => 'pw',
    },
    generation,
    parse: async () => { throw new Error('AI 动作不应解析邮件') },
    personas: async () => [],
    knowledge: async () => '',
  }
  return { engine: new MailEngine(deps), mailbox, prompts }
}

describe('AI 邮箱：自然语言规则（ai-rule）', () => {
  it('把描述转成规则草案，并丢掉 move 目标为空和动作不合法的规则', async () => {
    const { engine, prompts } = harness({
      reply: () => JSON.stringify([
        { name: '发票', matchSender: '@billing.com', matchSubject: '', matchHasAttachment: false, action: 'label', target: '发票' },
        { name: '归档', matchSender: '', matchSubject: '通知', matchHasAttachment: false, action: 'move', target: '' },
        { name: '归档合同', matchSender: '', matchSubject: '合同', matchHasAttachment: true, action: 'move', target: 'Archive' },
        { name: '未知动作', action: 'explode', target: '' },
      ]),
    })
    const result = await engine.handle('ai-rule', { id: 'a1', description: '账单打发票标签，通知归档' }) as {
      rules: Array<{ name: string; action: string; target: string }>
    }
    expect(result.rules.map(rule => [rule.name, rule.action, rule.target])).toEqual([
      ['发票', 'label', '发票'],
      ['归档合同', 'move', 'Archive'],
    ])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.system).toContain('邮件规则助手')
    expect(prompts[0]?.prompt).toContain('账单打发票标签')
  })

  it('描述为空、缺账号或账号不存在时给出可操作的中文错误', async () => {
    const { engine, prompts } = harness()
    await expect(engine.handle('ai-rule', { id: 'a1' })).rejects.toThrow('请描述你想要的规则')
    await expect(engine.handle('ai-rule', { description: '发票' })).rejects.toThrow('请先选择一个邮箱账号')
    await expect(engine.handle('ai-rule', { id: 'ghost', description: '发票' })).rejects.toThrow('账号不存在，请重新添加')
    expect(prompts).toHaveLength(0)
  })

  it('草案采纳后经 save-rule 落库并出现在规则列表里', async () => {
    // 模型常带代码块围栏；解析要能容忍。
    const { engine } = harness({
      reply: () => '```json\n[{"name":"发票","matchSender":"@billing.com","matchSubject":"","matchHasAttachment":false,"action":"label","target":"发票"}]\n```',
    })
    const { rules } = await engine.handle('ai-rule', { id: 'a1', description: '账单' }) as {
      rules: Array<Record<string, unknown>>
    }
    expect(rules).toHaveLength(1)
    await engine.handle('save-rule', { accountId: 'a1', ...rules[0], enabled: true })
    const saved = await engine.handle('rules', { id: 'a1' }) as Array<{ name: string; action: string; target: string }>
    expect(saved).toEqual([expect.objectContaining({ name: '发票', action: 'label', target: '发票' })])
  })

  it('模型返回空数组时给出空草案而不是报错', async () => {
    const { engine } = harness({ reply: () => '[]' })
    expect(await engine.handle('ai-rule', { id: 'a1', description: '随便' })).toEqual({ rules: [] })
  })
})

describe('AI 邮箱：拆分收件箱（ai-split）', () => {
  it('按邮件样本生成视图，丢弃没有有效条件的条目', async () => {
    const { engine, mailbox, prompts } = harness({
      reply: () => JSON.stringify([
        { name: '客户', matchAll: true, conditions: [{ kind: 'from', value: '@customer.com' }, { kind: 'unread', value: '' }] },
        { name: '空分组', conditions: [] },
        { name: '未知条件', conditions: [{ kind: 'magic', value: 'x' }] },
        { name: '账单', matchAll: false, conditions: [{ kind: 'hasAttachment', value: '' }] },
      ]),
    })
    seed(mailbox, [{ key: 'k1', subject: '报价单' }])
    const result = await engine.handle('ai-split', { id: 'a1' }) as { views: Array<{ name: string; matchAll: boolean }> }
    expect(result.views.map(view => [view.name, view.matchAll])).toEqual([['客户', true], ['账单', false]])
    expect(prompts[0]?.prompt).toContain('报价单')
  })

  it('本地没有邮件时不调用模型，直接返回空视图', async () => {
    const { engine, prompts } = harness()
    expect(await engine.handle('ai-split', { id: 'a1' })).toEqual({ views: [] })
    expect(prompts).toHaveLength(0)
  })

  it('模型输出不是 JSON 时返回空列表而不是报错', async () => {
    const { engine, mailbox } = harness({ reply: () => '我建议分为客户和账单两类' })
    seed(mailbox, [{ key: 'k1', subject: '通知' }])
    expect(await engine.handle('ai-split', { id: 'a1' })).toEqual({ views: [] })
  })
})

describe('AI 邮箱：可归档邮件（ai-clean）', () => {
  it('只保留命中本地索引的归档建议，非归档与越界序号被丢弃', async () => {
    const { engine, mailbox } = harness({
      reply: () => '[{"index":0,"archive":true,"reason":"营销"},{"index":1,"archive":false,"reason":"账单"},{"index":9,"archive":true,"reason":"越界"}]',
    })
    seed(mailbox, [
      { key: 'new', subject: '促销', receivedAt: '2026-12-05T08:00:00.000Z' },
      { key: 'old', subject: '发票', receivedAt: '2026-12-04T08:00:00.000Z' },
    ])
    expect(await engine.handle('ai-clean', { id: 'a1' })).toEqual({ archive: [{ key: 'new', subject: '促销', reason: '营销' }] })
  })

  it('没有邮件时不调用模型', async () => {
    const { engine, prompts } = harness()
    expect(await engine.handle('ai-clean', { id: 'a1' })).toEqual({ archive: [] })
    expect(prompts).toHaveLength(0)
  })
})

describe('AI 邮箱：今日摘要（ai-digest）', () => {
  it('只把指定日期的邮件交给模型，并返回摘要', async () => {
    const { engine, mailbox, prompts } = harness({ reply: () => '共 1 封：客户报价待回复' })
    seed(mailbox, [
      { key: 'today', subject: '客户报价', receivedAt: '2026-12-05T09:00:00.000Z' },
      { key: 'yesterday', subject: '昨日账单', receivedAt: '2026-12-04T09:00:00.000Z' },
    ])
    expect(await engine.handle('ai-digest', { id: 'a1', day: '2026-12-05' })).toEqual({ digest: '共 1 封：客户报价待回复' })
    expect(prompts[0]?.prompt).toContain('客户报价')
    expect(prompts[0]?.prompt).not.toContain('昨日账单')
  })

  it('当天没有邮件时直接说明，不调用模型', async () => {
    const { engine, prompts } = harness()
    expect(await engine.handle('ai-digest', { id: 'a1', day: '2026-12-05' })).toEqual({ digest: '2026-12-05 没有邮件。' })
    expect(prompts).toHaveLength(0)
  })

  it('摘要超出上限时截断到 2000 字', async () => {
    const { engine, mailbox } = harness({ reply: () => '摘'.repeat(2500) })
    seed(mailbox, [{ key: 'k1', subject: '通知' }])
    const result = await engine.handle('ai-digest', { id: 'a1', day: '2026-12-05' }) as { digest: string }
    expect(result.digest).toHaveLength(2000)
  })
})

describe('AI 邮箱：写作风格（ai-style）', () => {
  it('用已发送邮件学习风格，并把超出上限的指南截断', async () => {
    const { engine, mailbox, prompts } = harness({ reply: () => '可'.repeat(1500) })
    seedSent(mailbox, [{ subject: '报价回复', body: '附件是报价。' }])
    const result = await engine.handle('ai-style', { id: 'a1' }) as { style: string }
    expect(result.style).toHaveLength(1200)
    expect(prompts[0]?.prompt).toContain('报价回复')
    expect(prompts[0]?.prompt).toContain('附件是报价。')
  })

  it('没有已发送邮件时返回空指南', async () => {
    const { engine, prompts } = harness()
    expect(await engine.handle('ai-style', { id: 'a1' })).toEqual({ style: '' })
    expect(prompts).toHaveLength(0)
  })
})

describe('AI 邮箱：会议简报（ai-briefing）', () => {
  it('只挑主题相关的邮件写简报', async () => {
    const { engine, mailbox, prompts } = harness({ reply: () => '背景：季度评审…' })
    seed(mailbox, [
      { key: 'hit', subject: '季度评审议程' },
      { key: 'miss', subject: '午餐通知' },
    ])
    expect(await engine.handle('ai-briefing', { id: 'a1', subject: '季度评审' })).toEqual({ briefing: '背景：季度评审…' })
    expect(prompts[0]?.prompt).toContain('季度评审议程')
    expect(prompts[0]?.prompt).not.toContain('午餐通知')
  })

  it('缺主题或没有相关邮件时给出明确提示，不调用模型', async () => {
    const { engine, mailbox, prompts } = harness()
    await expect(engine.handle('ai-briefing', { id: 'a1' })).rejects.toThrow('请填写会议主题')
    seed(mailbox, [{ key: 'k1', subject: '午餐通知' }])
    expect(await engine.handle('ai-briefing', { id: 'a1', subject: '季度评审' })).toEqual({ briefing: '没有找到与「季度评审」相关的邮件。' })
    expect(prompts).toHaveLength(0)
  })
})

describe('AI 邮箱：没有模型服务', () => {
  it('六个动作都给出可操作的中文原因', async () => {
    const { engine, mailbox } = harness({ noModel: true })
    seed(mailbox, [{ key: 'k1', subject: '季度评审议程' }])
    seedSent(mailbox, [{ subject: '回复', body: '正文' }])
    const actions: Array<[string, Record<string, unknown>]> = [
      ['ai-rule', { id: 'a1', description: '发票打标签' }],
      ['ai-split', { id: 'a1' }],
      ['ai-clean', { id: 'a1' }],
      ['ai-digest', { id: 'a1', day: '2026-12-05' }],
      ['ai-style', { id: 'a1' }],
      ['ai-briefing', { id: 'a1', subject: '季度评审' }],
    ]
    for (const [action, input] of actions) {
      await expect(engine.handle(action, input)).rejects.toThrow('当前没有可用的模型服务，请在「模型」设置里配置后再试')
    }
  })
})

describe('AI 邮箱：账号校验', () => {
  it('六个动作都先要求选定账号，未知账号直接报错且不调用模型', async () => {
    const { engine, prompts } = harness()
    const actions = ['ai-rule', 'ai-split', 'ai-clean', 'ai-digest', 'ai-style', 'ai-briefing']
    for (const action of actions) {
      await expect(engine.handle(action, {})).rejects.toThrow('请先选择一个邮箱账号')
      await expect(engine.handle(action, { id: 'ghost' })).rejects.toThrow('账号不存在，请重新添加')
    }
    expect(prompts).toHaveLength(0)
  })
})
