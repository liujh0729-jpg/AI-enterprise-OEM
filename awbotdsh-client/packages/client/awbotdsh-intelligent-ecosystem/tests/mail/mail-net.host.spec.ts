import { describe, expect, it, vi } from 'vitest'
import {
  buildDraftRaw,
  firstSender, flattenUids, MAIL_PORTS, plainBody, probeIncoming, probeOutgoing, receiveImap, receivePop3,
  searchImap, sendViaSmtp, createFolder, deleteFolder, listFolders, renameFolder, listFolderMessages,
  type ImapClientLike, type ImapFetchLike, type ParsedMessage, type PopLines, type SmtpTransportLike,
} from '../../src/mail/mail-net.ts'
import { fetchStream } from './fetch-stream.ts'
import { type MailAccount } from '../../src/mail/mail-state.ts'

const account = (patch: Partial<MailAccount> = {}): MailAccount => ({
  id: 'a1',
  name: '工作邮箱',
  email: 'me@corp.test',
  protocol: 'IMAP',
  encryption: 'SSL',
  imapHost: 'imap.corp.test',
  imapPort: 993,
  smtpHost: 'smtp.corp.test',
  smtpPort: 465,
  enabled: true,
  status: 'active',
  hasIncomingSecret: true,
  hasOutgoingSecret: true,
  lastErrorCode: null,
  lastErrorText: null,
  signature: '',
  lastSyncAt: null,
  unreadCount: 0,
  autoSend: false,
  autoSendDailyLimit: 0,
  keepLocal: false,
  autoSentDay: '',
  autoSentCount: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...patch,
})

const message = (overrides: Partial<ParsedMessage> = {}): ParsedMessage => ({
  messageId: '<m1@corp.test>', subject: '标题', date: new Date('2026-12-05T08:00:00.000Z'), text: '正文',
  from: { value: [{ address: 'Peer@Other.test', name: '对方' }] }, ...overrides,
})

interface FakeImap {
  client: ImapClientLike
  flags: unknown[]
  searchSpy: ReturnType<typeof vi.fn>
  messageFlagsSpy: ReturnType<typeof vi.fn>
}

function imapClient(rows: ImapFetchLike[], found: Array<number[] | number> = [[1, 2]]): FakeImap {
  const flags: unknown[] = []
  const searchSpy = vi.fn(async () => found)
  const messageFlagsSpy = vi.fn(async (uids: number[], op: string, list: string[]) => {
    flags.push({ uids, op, list })
  })
  const client: ImapClientLike = {
    connect: vi.fn(async () => ({})),
    mailboxOpen: vi.fn(async () => ({})),
    search: searchSpy,
    fetch: sequence => fetchStream(rows.filter(row => String(row.uid) === sequence)),
    messageFlags: messageFlagsSpy,
    logout: vi.fn(async () => undefined),
  }
  return { client, flags, searchSpy, messageFlagsSpy }
}

/** 脚本化的 POP3 通道：按顺序吐响应，并记录收到的命令。 */
function popLines(responses: (string | null)[]): PopLines & { sent: string[] } {
  const queue = [...responses]
  const sent: string[] = []
  return {
    sent,
    write: (line) => { sent.push(line) },
    read: async () => (queue.length ? queue.shift() as string | null : null),
    end: () => { sent.push('END') },
  }
}

const login = ['+OK greeting', '+OK user ok', '+OK pass ok', '+OK 2 messages']
const idle = { unreadOnly: false, limit: 5, seen: new Set<string>(), autoRead: false }

describe('helpers', () => {
  it('reads the first sender and tolerates an absent list', () => {
    expect(firstSender([{ address: ' A@B.test ', name: ' 名字 ' }])).toEqual({ address: 'a@b.test', name: '名字' })
    expect(firstSender([])).toEqual({ address: '', name: '' })
    expect(firstSender(undefined)).toEqual({ address: '', name: '' })
    expect(firstSender([{}])).toEqual({ address: '', name: '' })
  })

  it('trims the body to the draft limit', () => {
    expect(plainBody({ text: '  hi  ' })).toBe('hi')
    expect(plainBody({})).toBe('')
  })

  it.each([
    [[5, 3], 10, [5, 3]],
    [[[2, 4], 7], 10, [2, 3, 4, 7]],
    [[[4, 2]], 10, [2, 3, 4]],
    [[['x' as unknown as number]], 10, []],
    [[], 10, []],
    [[[1, 3]], 0, [3]],
    [[[1, 6]], 2, [5, 6]],
  ])('flattens %j to %j keeping the newest %i', (ranges, limit, expected) => {
    expect(flattenUids(ranges, limit)).toEqual(expected)
  })
})

describe('receiveImap', () => {
  it('requires a receive host', async () => {
    const { client } = imapClient([])
    await expect(receiveImap(client, async () => message(), account({ imapHost: null }), idle)).rejects.toThrow('该账号没有配置收信服务器')
  })

  it('keys by Message-ID and leaves seen mail untouched', async () => {
    const { client, flags, messageFlagsSpy } = imapClient([
      { uid: 1, flags: new Set(['\\Answered']), envelope: { subject: '第一封', from: [{ address: 'a@b.test', name: 'A' }], date: new Date('2026-12-04T00:00:00.000Z') }, source: new TextEncoder().encode('x') },
      { uid: 2, flags: ['\\Flagged'], envelope: { subject: null, from: null, date: null }, source: null },
    ])
    const mails = await receiveImap(client, async () => message(), account(), {
      unreadOnly: true, limit: 10, seen: new Set(['mid:<m1@corp.test>']), autoRead: true,
    })
    expect(mails).toEqual([])
    expect(flags).toEqual([])
    expect(messageFlagsSpy).not.toHaveBeenCalled()
  })

  it('skips rows that never arrive or carry no sender', async () => {
    expect(await receiveImap(imapClient([]).client, async () => message(), account(), idle)).toEqual([])
    const noSender = imapClient([{ uid: 1, envelope: { from: [] } }])
    expect(await receiveImap(noSender.client, async () => message(), account(), { ...idle, autoRead: true })).toEqual([])
    expect(noSender.flags).toEqual([])
  })

  it('accepts an unseen message without a Message-ID and keys it by uid', async () => {
    const { client, flags, searchSpy } = imapClient([{
      uid: 9,
      envelope: { subject: '无标识', from: [{ address: 'b@x.test' }], date: new Date('2026-12-05T00:00:00.000Z') },
    }], [[9, 9]])
    const mails = await receiveImap(client, async () => ({ subject: '无标识' }), account(), {
      unreadOnly: false, limit: 10, seen: new Set<string>(), autoRead: true,
    })
    expect(mails).toEqual([{
      key: 'uid:INBOX:9', uid: '9', subject: '无标识', fromAddress: 'b@x.test', fromName: '',
      text: '', html: '', receivedAt: '2026-12-05T00:00:00.000Z', unread: true, starred: false,
      hasAttachments: false, autoMail: false,
    }])
    expect(flags).toEqual([{ uids: [9], op: '+', list: ['\\Seen'] }])
    expect(searchSpy).toHaveBeenCalledWith({ all: true }, { uid: true })
  })

  it('drops an already seen message when only unread mail is wanted', async () => {
    const { client, flags } = imapClient([{ uid: 3, flags: new Set(['\\Seen']), envelope: { subject: '已读', from: [{ address: 'c@x.test' }] } }], [3])
    const seenMail = { unreadOnly: true, limit: 4, seen: new Set<string>(), autoRead: false }
    expect(await receiveImap(client, async () => message(), account(), seenMail)).toEqual([])
    expect(flags).toEqual([])
  })
})

describe('receivePop3', () => {
  const options = (seen: string[] = [], autoRead = true) => ({
    unreadOnly: false, limit: 5, seen: new Set(seen), autoRead, secret: 'pw',
  })

  it('refuses a channel that is not ready', async () => {
    await expect(receivePop3(popLines(['-ERR busy']), async () => message(), account(), options())).rejects.toThrow('POP3 服务未就绪')
    await expect(receivePop3(popLines([null]), async () => message(), account(), options())).rejects.toThrow('POP3 服务未就绪')
  })

  it('reports a dropped connection during login', async () => {
    await expect(receivePop3(popLines(['+OK hi', null]), async () => message(), account(), options()))
      .rejects.toThrow('登录被拒绝：连接已断开')
    await expect(receivePop3(popLines(['+OK hi', '+OK u', '-ERR bad pass']), async () => message(), account(), options()))
      .rejects.toThrow('口令错误：-ERR bad pass')
  })

  it('reads the listing, un-stuffs dotted bodies and deletes what it handled', async () => {
    const lines = popLines([
      ...login,
      '1 101',
      '2 102',
      '.',
      '+OK top',
      'From: peer@other.test',
      '..quoted line',
      '',
      '.',
      '+OK top again',
      'From: nothing@other.test',
      '.',
      '+OK deleted',
      '+OK bye',
    ])
    const parse = async (raw: Uint8Array): Promise<ParsedMessage> => (new TextDecoder().decode(raw).includes('nothing@')
      ? { subject: '没有发件人' }
      : message())
    const mails = await receivePop3(lines, parse, account(), options(['mid:<m1@corp.test>']))
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ key: 'uidl:101', uid: '101', subject: '标题', fromAddress: 'peer@other.test', text: '正文' })
    expect(lines.sent).toContain('TOP 1 0')
    expect(lines.sent.filter(line => line.startsWith('DELE'))).toEqual(['DELE 1'])
    expect(lines.sent.at(-2)).toBe('QUIT')
    expect(lines.sent.at(-1)).toBe('END')
  })

  it('keeps a message whose sender cannot be parsed and never deletes it', async () => {
    const lines = popLines([...login, '1 7', '.', '+OK top', 'Subject: none', '.', '+OK bye'])
    const mails = await receivePop3(lines, async () => ({ subject: 'none' }), account(), options())
    expect(mails).toEqual([])
    expect(lines.sent.some(line => line.startsWith('DELE'))).toBe(false)
  })

  it('stops a block at a closed connection', async () => {
    const lines = popLines([...login, '1 7'])
    await expect(receivePop3(lines, async () => message(), account(), options())).rejects.toThrow('无法读取邮件：连接已断开')
  })

  it('ends the POP3 session even when a step fails', async () => {
    // 口令错误时若直接抛出，socket 会一直挂着；finally 里必须关掉会话。
    const lines = popLines(['+OK hi', '+OK u', '-ERR bad pass'])
    await expect(receivePop3(lines, async () => message(), account(), options())).rejects.toThrow('口令错误')
    expect(lines.sent.at(-1)).toBe('END')
  })

  it('ignores listing rows that are not pairs', async () => {
    const lines = popLines([...login, 'single', '', '2 8', '.', '+OK top', 'From: a@b.test', '.', '+OK bye'])
    const mails = await receivePop3(lines, async () => message(), account(), options([], false))
    expect(mails.map(row => row.uid)).toEqual(['8'])
    expect(lines.sent.some(line => line.startsWith('DELE'))).toBe(false)
  })
})

describe('buildDraftRaw', () => {
  it('collapses newlines in recipient fields so no extra header can be injected', () => {
    const raw = buildDraftRaw({ name: '我', address: 'me@corp.test' }, {
      to: 'a@b.test\r\nBcc: hidden@evil.test', cc: 'c@d.test\nX-Evil: 1', subject: '主题', body: '正文',
    })
    const headerBlock = raw.slice(0, raw.indexOf('\r\n\r\n'))
    expect(headerBlock).toContain('To: a@b.test Bcc: hidden@evil.test')
    expect(headerBlock).toContain('Cc: c@d.test X-Evil: 1')
    expect(headerBlock.split('\r\n').filter(line => /^(?:Bcc|X-Evil):/.test(line))).toEqual([])
  })
})

describe('sendViaSmtp', () => {
  const draft = { toAddress: 'peer@other.test', subject: '回信', body: '内容' }

  it('refuses to send without a host, a recipient or a secret', async () => {
    const sendMail = vi.fn(async () => ({}))
    const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
    await expect(sendViaSmtp(transport, account({ smtpHost: null }), draft, 'pw')).rejects.toThrow('该账号没有配置发信服务器')
    await expect(sendViaSmtp(transport, account(), { ...draft, toAddress: '' }, 'pw')).rejects.toThrow('收件人为空')
    await expect(sendViaSmtp(transport, account(), draft, '')).rejects.toThrow('缺少发信口令')
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('sends over TLS with a display name', async () => {
    const sendMail = vi.fn(async () => ({}))
    const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
    await sendViaSmtp(transport, account(), draft, 'pw')
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.corp.test', port: MAIL_PORTS.smtpSsl, secure: true, from: '工作邮箱 <me@corp.test>',
    }))
  })

  it('sends over STARTTLS without a display name and without TLS requirement', async () => {
    const sendMail = vi.fn(async () => ({}))
    const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
    await sendViaSmtp(transport, account({ encryption: 'STARTTLS', smtpPort: MAIL_PORTS.smtpTls, name: '' }), draft, 'pw')
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ secure: false, from: 'me@corp.test' }))
    await sendViaSmtp(transport, account({ encryption: 'NONE', smtpPort: null }), draft, 'pw')
    expect(sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ ignoreTLS: true, port: MAIL_PORTS.smtpTls }))
  })

  it('carries In-Reply-To and References headers for a reply', async () => {
    const sendMail = vi.fn(async () => ({}))
    const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
    await sendViaSmtp(transport, account(), {
      ...draft, inReplyTo: '<m1@corp.test>', references: '<m0@corp.test> <m1@corp.test>',
    }, 'pw')
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      headers: expect.objectContaining({
        'In-Reply-To': '<m1@corp.test>', References: '<m0@corp.test> <m1@corp.test>',
      }),
    }))
    await sendViaSmtp(transport, account(), draft, 'pw')
    const headers = (sendMail.mock.calls[1] as unknown as [{ headers: Record<string, unknown> }])[0].headers
    expect(headers['In-Reply-To']).toBeUndefined()
    expect(headers.References).toBeUndefined()
  })
})

describe('folder listing and mutations', () => {
  it('puts standard folders first and keeps the server order within a rank', async () => {
    const { client } = imapClient([])
    client.list = async () => [
      { path: 'Projects', name: 'Projects' },
      { path: 'Other', name: 'Other' },
      { path: 'Deleted Messages', name: 'Deleted Messages' },
      { path: 'Drafts', name: 'Drafts', specialUse: '\\Drafts' },
      { path: 'Sent Messages', name: 'Sent Messages' },
      { path: 'INBOX', name: 'INBOX' },
    ]
    expect((await listFolders(client)).map(row => row.path)).toEqual([
      'INBOX', 'Drafts', 'Sent Messages', 'Deleted Messages', 'Projects', 'Other',
    ])
  })

  it('lists folders with their status unread count, skipping rows without a path', async () => {
    const { client } = imapClient([])
    client.list = async () => [{ path: 'INBOX', name: 'INBOX' }, { name: '无路径' }, { path: 'Archive', name: 'Archive' }]
    client.status = async (path: string) => {
      if (path === 'Archive') throw new Error('STATUS 不支持')
      return { unseen: 3, messages: 10 }
    }
    expect(await listFolders(client)).toEqual([
      { path: 'INBOX', name: 'INBOX', unseen: 3 },
      { path: 'Archive', name: 'Archive' },
    ])
    await expect(listFolders(imapClient([]).client)).rejects.toThrow('当前邮箱不支持文件夹列表')
  })

  it('creates, renames and deletes through the optional client capabilities', async () => {
    const { client } = imapClient([])
    const create = vi.fn(async () => undefined)
    const rename = vi.fn(async () => undefined)
    const remove = vi.fn(async () => undefined)
    client.mailboxCreate = create
    client.mailboxRename = rename
    client.mailboxDelete = remove
    await createFolder(client, 'Projects')
    await renameFolder(client, 'Projects', 'Projects/2026')
    await deleteFolder(client, 'Projects/2026')
    expect(create).toHaveBeenCalledWith('Projects')
    expect(rename).toHaveBeenCalledWith('Projects', 'Projects/2026')
    expect(remove).toHaveBeenCalledWith('Projects/2026')
  })

  it('explains in Chinese when the client cannot mutate folders', async () => {
    const { client } = imapClient([])
    await expect(createFolder(client, 'X')).rejects.toThrow('当前邮箱不支持新建文件夹')
    await expect(renameFolder(client, 'X', 'Y')).rejects.toThrow('当前邮箱不支持重命名文件夹')
    await expect(deleteFolder(client, 'X')).rejects.toThrow('当前邮箱不支持删除文件夹')
  })
})

describe('connection probes', () => {
  const prober = (fail = false) => {
    const logout = fail
      ? vi.fn(async () => {
        throw new Error('登出失败')
      })
      : vi.fn(async () => undefined)
    const client: ImapClientLike = {
      connect: vi.fn(async () => ({})),
      mailboxOpen: vi.fn(async () => {
        if (fail) throw new Error('认证失败')
        return {}
      }),
      search: vi.fn(async () => []),
      fetch: () => fetchStream([]),
      messageFlags: vi.fn(async () => undefined),
      logout,
    }
    return { client, logout }
  }

  it('reports an unconfigured receive host without opening anything', async () => {
    const open = vi.fn(async () => prober().client)
    expect(await probeIncoming(open, account({ imapHost: null }))).toEqual({ ok: false, message: '未配置收信服务器' })
    expect(open).not.toHaveBeenCalled()
  })

  it('opens read-only, logs out, and turns a failure into a message', async () => {
    const good = prober()
    expect(await probeIncoming(async () => good.client, account())).toEqual({ ok: true, message: '收信连接正常' })
    expect(good.logout).toHaveBeenCalled()
    const bad = prober(true)
    expect(await probeIncoming(async () => bad.client, account())).toEqual({ ok: false, message: '认证失败' })
    expect(bad.logout).toHaveBeenCalled()
  })

  it('verifies an outgoing host and reports its failure', async () => {
    const verify = vi.fn(async () => true)
    const transport: SmtpTransportLike = { sendMail: vi.fn(async () => ({})), verify }
    expect(await probeOutgoing(async () => transport, account({ smtpHost: null }))).toEqual({ ok: false, message: '未配置发信服务器' })
    expect(await probeOutgoing(async () => transport, account())).toEqual({ ok: true, message: '发信连接正常' })
    expect(verify).toHaveBeenCalled()
    const broken: SmtpTransportLike = { sendMail: vi.fn(async () => ({})), verify: vi.fn(async () => {
      throw new Error('连接超时')
    }) }
    expect(await probeOutgoing(async () => broken, account())).toEqual({ ok: false, message: '连接超时' })
  })
})

describe('branches the happy path never reaches', () => {
  const options = (seen: string[], autoRead: boolean) => ({
    unreadOnly: false, limit: 5, seen: new Set(seen), autoRead, secret: 'pw',
  })

  it('collects an unread message without marking it when autoRead is off', async () => {
    const { client, flags, messageFlagsSpy } = imapClient([{ uid: 4, flags: [], envelope: { subject: '新', from: [{ address: 'n@x.test' }], date: new Date('2026-12-05T00:00:00.000Z') } }], [4])
    const mails = await receiveImap(client, async () => message({ messageId: '<m9@x.test>' }), account(), {
      unreadOnly: true, limit: 3, seen: new Set<string>(), autoRead: false,
    })
    expect(mails.map(row => row.key)).toEqual(['mid:<m9@x.test>'])
    expect(flags).toEqual([])
    expect(messageFlagsSpy).not.toHaveBeenCalled()
  })

  it('accepts an envelope date of null and a listing date that is not parsable', async () => {
    const { client } = imapClient([{ uid: 8, envelope: { subject: 's', from: [{ address: 'z@x.test' }], date: null } }], [8])
    expect(client).toBeTruthy()
    const mails = await receiveImap(client, async () => message({ date: null }), account(), idle)
    expect(mails[0]?.receivedAt).toMatch(/^\d{4}-/)
    const lines = popLines([...login, '1 201', '.', '+OK top', 'From: a@b.test', '.', '+OK bye'])
    const popped = await receivePop3(lines, async () => ({ ...message(), date: 'Wed, 05 Dec 2026 09:00:00 +0800' }), account(), options([], false))
    expect(popped[0]?.receivedAt).toBe('2026-12-05T01:00:00.000Z')
  })

  it('skips mail already seen, deleting it only when autoRead asks', async () => {
    const auto = popLines([...login, '1 101', '2 102', '.', '+OK deleted 1', '+OK deleted 2', '+OK bye'])
    expect(await receivePop3(auto, async () => message(), account(), options(['uidl:101', 'uidl:102'], true))).toEqual([])
    expect(auto.sent.filter(line => line.startsWith('DELE'))).toEqual(['DELE 1', 'DELE 2'])
    const kept = popLines([...login, '1 101', '.', '+OK bye'])
    expect(await receivePop3(kept, async () => message(), account(), options(['uidl:101'], false))).toEqual([])
    expect(kept.sent.filter(line => line.startsWith('DELE'))).toEqual([])
  })

  it('falls back to the SSL port when an account stores none and the probe cannot even connect', async () => {
    const sendMail = vi.fn(async () => ({}))
    const transport: SmtpTransportLike = { sendMail, verify: vi.fn(async () => true) }
    await sendViaSmtp(transport, account({ smtpPort: null }), { toAddress: 'p@x.test', subject: 's', body: 'b' }, 'pw')
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ port: MAIL_PORTS.smtpSsl }))
    expect(await probeIncoming(async () => {
      throw new Error('无法解析主机')
    }, account())).toEqual({ ok: false, message: '无法解析主机' })
  })
})

describe('server-side search', () => {
  it('searches subject, sender and body and returns header rows', async () => {
    const search = vi.fn(async () => [[5]])
    const client: ImapClientLike = {
      connect: vi.fn(async () => undefined),
      mailboxOpen: vi.fn(async () => ({})),
      search,
      fetch: sequence => fetchStream([{
        uid: 5,
        flags: new Set(['\\Seen', '\\Flagged']),
        envelope: { subject: '合同评审', from: [{ address: 'peer@other.test', name: '对方' }], date: new Date('2026-12-05T08:00:00.000Z') },
      }].filter(row => String(row.uid) === sequence) as ImapFetchLike[]),
      messageFlags: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    }
    const rows = await searchImap(client, '合同', 10)
    expect(search).toHaveBeenCalledWith(
      { or: [{ subject: '合同' }, { from: '合同' }, { body: '合同' }] }, { uid: true })
    expect(rows).toEqual([{
      uid: 5, key: 'uid:INBOX:5', subject: '合同评审', fromAddress: 'peer@other.test', fromName: '对方',
      receivedAt: '2026-12-05T08:00:00.000Z', unread: false, starred: true,
    }])
  })

  it('returns nothing for an empty query', async () => {
    const client: ImapClientLike = {
      connect: vi.fn(async () => undefined),
      mailboxOpen: vi.fn(async () => ({})),
      search: vi.fn(async () => []),
      fetch: () => fetchStream([]),
      messageFlags: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    }
    expect(await searchImap(client, '   ')).toEqual([])
  })
})

describe('listFolderMessages', () => {
  it('consumes the whole fetch stream and keeps one row per uid', async () => {
    let consumed = 0
    const client: ImapClientLike = {
      connect: vi.fn(async () => undefined),
      mailboxOpen: vi.fn(async () => ({})),
      search: vi.fn(async () => [[7]]),
      // imapflow 的 fetch 是流式的：提前在 for await 里 return 会让后面的消息被丢弃。
      fetch: async function* (sequence: string) {
        if (sequence !== '7') return
        for (const row of [
          { uid: 7, flags: new Set<string>(), envelope: { subject: '第一段', from: [{ address: 'a@b.test', name: 'A' }] } },
          { uid: 7, flags: new Set(['\\Seen']), envelope: { subject: '第二段', from: [{ address: 'a@b.test', name: 'A' }] } },
        ] as ImapFetchLike[]) { consumed += 1; yield row }
      },
      messageFlags: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    }
    const rows = await listFolderMessages(client, async () => message({ from: { value: [{ address: 'a@b.test', name: 'A' }] } }), 'INBOX', 20)
    expect(consumed).toBe(2)
    expect(rows).toEqual([{
      key: 'mid:<m1@corp.test>', uid: '7', subject: '标题', fromAddress: 'a@b.test', fromName: 'A',
      text: '正文', html: '', receivedAt: '2026-12-05T08:00:00.000Z', unread: false, starred: false,
      hasAttachments: false, autoMail: false,
    }])
  })

  it('keeps the folder readable when one message fails to parse', async () => {
    const client: ImapClientLike = {
      connect: vi.fn(async () => undefined),
      mailboxOpen: vi.fn(async () => ({})),
      search: vi.fn(async () => [[1, 2]]),
      fetch: sequence => fetchStream([
        { uid: Number(sequence), source: new TextEncoder().encode(`raw-${sequence}`), envelope: { subject: `邮件${sequence}` } },
      ].filter(row => String(row.uid) === sequence) as ImapFetchLike[]),
      messageFlags: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    }
    const parse = async (raw: Uint8Array): Promise<ParsedMessage> => {
      if (new TextDecoder().decode(raw) === 'raw-1') throw new Error('坏邮件')
      return { ...message(), messageId: '', subject: '' }
    }
    const rows = await listFolderMessages(client, parse, 'INBOX', 20)
    expect(rows.map(row => row.key)).toEqual(['uid:INBOX:1', 'uid:INBOX:2'])
    expect(rows.map(row => row.subject)).toEqual(['邮件1', '邮件2'])
  })
})
