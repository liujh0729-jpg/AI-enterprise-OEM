import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseCampaign } from '../../src/mail/mail-ai.ts'
import { MailEngine, type MailEngineDeps } from '../../src/mail/mail-engine.ts'
import { MailStore } from '../../src/mail/mail-state.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function store(): MailStore {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'mail-campaign-')))
  roots.push(root)
  return MailStore.open(root)
}

interface Harness {
  engine: MailEngine
  mailbox: MailStore
  /** 每次模型调用的系统提示与用户提示；没有调用就是空数组。 */
  prompts: Array<{ system: string; prompt: string }>
}

/**
 * 组合级 harness：真实 MailStore 落在临时目录，只有模型补全被替换，
 * 因此 ai-campaign 走的是引擎的完整分派、校验、提示词与解析路径。
 */
function harness(options: {
  reply?: (system: string, prompt: string) => string | Promise<string>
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
    ask,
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

interface CampaignEmailOut {
  stage: string
  subject: string
  subjectB: string
  body: string
  cta: string
}

const THREE_MAILS: CampaignEmailOut[] = [
  { stage: '钩子', subject: '新品发布：让获客更简单', subjectB: '3 个信号，说明你该换工具了', body: '你好，\n这是第一封邮件。', cta: '预约演示' },
  { stage: '价值', subject: '客户如何用 30 天提升转化', subjectB: '一个真实案例', body: '第二封：价值与案例。', cta: '查看案例' },
  { stage: '转化', subject: '限时福利，本周有效', subjectB: '别错过这次机会', body: '第三封：转化行动。', cta: '立即预约' },
]

describe('AI 邮箱：营销邮件序列（ai-campaign）', () => {
  it('模型返回带代码块围栏的 3 封 JSON 数组时，返回邮件且不创建任何草稿', async () => {
    const { engine, mailbox, prompts } = harness({
      reply: () => `\`\`\`json\n${JSON.stringify(THREE_MAILS)}\n\`\`\``,
    })
    const result = await engine.handle('ai-campaign', {
      id: 'a1', topic: '新品发布', audience: '中小企业老板', goal: '预约演示',
    }) as { emails: CampaignEmailOut[]; skipped: number }
    expect(result.emails).toHaveLength(3)
    expect(result.emails[0]).toMatchObject({
      stage: '钩子',
      subject: '新品发布：让获客更简单',
      body: '你好，\n这是第一封邮件。',
      cta: '预约演示',
    })
    expect(result.emails.map(email => email.stage)).toEqual(['钩子', '价值', '转化'])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.prompt).toContain('新品发布')
    expect(prompts[0]?.prompt).toContain('中小企业老板')
    expect(prompts[0]?.prompt).toContain('预约演示')
    // 只生成内容：不落草稿、不发送。
    expect(mailbox.drafts('a1')).toEqual([])
  })

  it('模型返回非 JSON 时拒绝并提示换个描述再试', async () => {
    const { engine } = harness({ reply: () => 'sorry' })
    await expect(engine.handle('ai-campaign', {
      id: 'a1', topic: '新品发布', audience: '中小企业老板', goal: '预约演示',
    })).rejects.toThrow('模型没有返回可用的营销邮件')
  })

  it('缺主题或受众画像时直接报错，且不调用模型', async () => {
    const { engine, prompts } = harness()
    await expect(engine.handle('ai-campaign', { id: 'a1', audience: '中小企业老板', goal: '预约演示' }))
      .rejects.toThrow('请填写邮件主题')
    await expect(engine.handle('ai-campaign', { id: 'a1', topic: '新品发布', goal: '预约演示' }))
      .rejects.toThrow('请填写收件人画像')
    expect(prompts).toHaveLength(0)
  })
})

describe('AI 邮箱：解析营销序列（parseCampaign）', () => {
  it('带 ```json 围栏的数组可解析', () => {
    const rows = parseCampaign(`\`\`\`json\n${JSON.stringify(THREE_MAILS.slice(0, 2))}\n\`\`\``)
    expect(rows.map(row => row.subject)).toEqual(['新品发布：让获客更简单', '客户如何用 30 天提升转化'])
  })

  it('{ emails: [...] } 对象包裹可解析', () => {
    const rows = parseCampaign(JSON.stringify({ emails: THREE_MAILS }))
    expect(rows).toHaveLength(3)
    expect(rows[2]).toMatchObject({ stage: '转化', cta: '立即预约' })
  })

  it('过滤掉 subject 与 body 都为空的对象', () => {
    const rows = parseCampaign(JSON.stringify([
      { stage: '钩子', subject: '', subjectB: '', body: '', cta: '预约' },
      { stage: '价值', subject: '只有主题', subjectB: '', body: '', cta: '' },
      { stage: '转化', subject: '', subjectB: '', body: '只有正文', cta: '' },
      null,
    ]))
    expect(rows.map(row => row.subject || row.body)).toEqual(['只有主题', '只有正文'])
  })

  it('最多保留 3 封', () => {
    const many = Array.from({ length: 5 }, (_, index) => ({
      stage: `阶段${index + 1}`, subject: `主题${index + 1}`, subjectB: '', body: `正文${index + 1}`, cta: '',
    }))
    const rows = parseCampaign(JSON.stringify(many))
    expect(rows).toHaveLength(3)
    expect(rows.map(row => row.subject)).toEqual(['主题1', '主题2', '主题3'])
  })

  it('超长 subject 截断到 200 字', () => {
    const rows = parseCampaign(JSON.stringify([{
      stage: '钩子', subject: '主'.repeat(260), subjectB: '', body: '正文', cta: '',
    }]))
    expect(rows[0]?.subject).toHaveLength(200)
  })
})
