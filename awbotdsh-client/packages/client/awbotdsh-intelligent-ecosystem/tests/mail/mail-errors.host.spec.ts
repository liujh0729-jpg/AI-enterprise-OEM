import { describe, expect, it } from 'vitest'
import { authHintFor, describeMailError } from '../../src/mail/mail-errors.ts'

const qq = { email: 'me@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com' }
const corp = { email: 'me@corp.test', imapHost: 'imap.corp.test', smtpHost: 'smtp.corp.test' }

describe('describeMailError', () => {
  it('turns an ImapFlow auth flag into the QQ 授权码 steps', () => {
    const failure = describeMailError(Object.assign(new Error('Command failed'), { authenticationFailed: true }), qq)
    expect(failure.code).toBe('AUTH_FAILED')
    expect(failure.message).toContain('登录被拒绝')
    expect(failure.message).toContain('授权码')
    expect(failure.message).toContain('IMAP/SMTP')
  })

  it('reads the SMTP 535 response text and keeps upstream English out of the UI', () => {
    const failure = describeMailError(new Error('Invalid login: 535 Login fail. Account is abnormal, service is not open'), qq)
    expect(failure.code).toBe('AUTH_FAILED')
    expect(failure.message).not.toContain('535')
    expect(failure.message).toContain('授权码')
  })

  it('points Gmail and Microsoft accounts at their app passwords', () => {
    expect(authHintFor({ email: 'a@gmail.com', imapHost: null, smtpHost: null })).toContain('应用专用密码')
    expect(authHintFor({ email: 'a@outlook.com', imapHost: null, smtpHost: null })).toContain('应用密码')
  })

  it('classifies connection, TLS and Chinese failures separately', () => {
    expect(describeMailError(new Error('connect ECONNREFUSED 127.0.0.1:993'), corp)).toMatchObject({ code: 'CONNECT_FAILED' })
    expect(describeMailError(new Error('Connection not available'), corp)).toMatchObject({ code: 'CONNECT_FAILED' })
    expect(describeMailError(new Error('self signed certificate'), corp)).toMatchObject({ code: 'TLS_FAILED' })
    expect(describeMailError(new Error('POP3 服务未就绪'), corp)).toEqual({ code: 'UPSTREAM', message: 'POP3 服务未就绪' })
  })

  it('falls back to an actionable generic line for unknown English errors', () => {
    const failure = describeMailError(new Error('SOMETHING ODD'), corp)
    expect(failure.code).toBe('UNKNOWN')
    expect(failure.message).toContain('授权码')
  })
})

describe('describeMailError on imapflow command failures', () => {
  it('never shows the raw Command failed message when the server included Chinese text', () => {
    const failure = describeMailError(Object.assign(new Error('Command failed'), {
      responseStatus: 'NO', responseText: '操作被拒绝：该文件夹为只读',
    }), qq)
    expect(failure.code).toBe('UPSTREAM')
    expect(failure.message).not.toContain('Command failed')
    expect(failure.message).toContain('该文件夹为只读')
  })

  it('turns bare Command failed responses into an actionable Chinese reason', () => {
    const failure = describeMailError(Object.assign(new Error('Command failed'), {
      responseStatus: 'NO', responseText: '[NOTALLOWED] Permission denied',
    }), corp)
    expect(failure.code).toBe('UPSTREAM')
    expect(failure.message).not.toContain('Command failed')
    expect(failure.message).toContain('邮件服务器拒绝')
  })

  it('explains missing mailboxes and missing destination folders', () => {
    expect(describeMailError(Object.assign(new Error('Command failed'), {
      responseStatus: 'NO', responseText: '[NONEXISTENT] Mailbox does not exist',
    }), corp).message).toContain('不存在')
    expect(describeMailError(Object.assign(new Error('Command failed'), {
      responseStatus: 'NO', responseText: '[TRYCREATE] No such destination mailbox',
    }), corp).message).toContain('目标文件夹')
    expect(describeMailError(Object.assign(new Error('Command failed'), {
      responseStatus: 'NO', responseText: '[OVERQUOTA] Mailbox full',
    }), corp).message).toContain('空间不足')
  })
})
