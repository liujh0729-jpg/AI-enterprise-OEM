/**
 * 把邮箱协议层的失败翻成用户能照着做的中文提示。
 *
 * imapflow、nodemailer 与 socket 抛出的都是英文错误码（`Command failed`、
 * `Invalid login: 535 ...`、`Connection not available`、`ECONNREFUSED` 等），
 * 界面不直接展示原文：这里按失败类别归类，并按服务商给出「开启 IMAP/SMTP、
 * 使用授权码」的具体步骤，让用户知道下一步该改什么。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/mail-errors
 */

import type { MailAccount } from './mail-state.ts'

/** 失败归类：面板与账号状态据此决定提示文案。 */
export type MailFailureCode = 'AUTH_FAILED' | 'CONNECT_FAILED' | 'TLS_FAILED' | 'UPSTREAM' | 'UNKNOWN'

/** 归类后的失败：`message` 一定是可以直接展示的中文。 */
export interface MailFailure {
  code: MailFailureCode
  message: string
}

/** 上游错误对象可能携带的字段（imapflow 会补 responseText / responseStatus / authenticationFailed）。 */
interface UpstreamError {
  code?: unknown
  message?: unknown
  responseStatus?: unknown
  responseText?: unknown
  serverResponseCode?: unknown
  authenticationFailed?: unknown
}

const CJK = /[\u4e00-\u9fff]/
const AUTH_PATTERN = new RegExp([
  'AUTHENTICATIONFAILED', 'authentication failed', 'auth(?:entication)? error',
  'Invalid login', '\\b535\\b', '\\bLOGIN\\b[^\\r\\n]*fail', 'login (?:is )?fail',
].join('|'), 'i')
const CONNECT_PATTERN = new RegExp([
  'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET',
  'Connection not available', 'Connection closed', 'socket hang up', 'timed? ?out',
].join('|'), 'i')
const TLS_PATTERN = /certificate|self[- ]signed|CERT_|SSL routines|TLS alert/i

/** 取出上游错误里所有可见文本，供归类匹配；不把这段原文展示给用户。 */
function rawOf(error: unknown): string {
  if (typeof error === 'string') return error
  if (error === null || typeof error !== 'object') return ''
  const row = error as UpstreamError
  return [row.code, row.message, row.responseStatus, row.serverResponseCode, row.responseText]
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .join(' ')
}

/**
 * 服务器返回的可读文本：去掉 imapflow/nodemailer 的英文命令前缀，
 * 只保留能直接给用户看的服务器原文（中文），没有就返回空串。
 */
function serverTextOf(error: unknown): string {
  if (error === null || typeof error !== 'object') return typeof error === 'string' ? error : ''
  const row = error as UpstreamError
  const responseText = typeof row.responseText === 'string' ? row.responseText : ''
  const serverCode = typeof row.serverResponseCode === 'string' ? row.serverResponseCode : ''
  const combined = [responseText, serverCode].filter(value => value !== '').join(' ')
  if (combined === '') return ''
  const cleaned = combined
    .replace(/\b(?:Command failed|Error)\b[:\s]*/gi, '')
    .replace(/^\s*(?:NO|BAD|BYE)\b[:\s]*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return CJK.test(cleaned) ? cleaned.slice(0, 200) : ''
}

/** 按账号所属服务商给登录失败的处置步骤；匹配不到时给通用说明。 */
export function authHintFor(account: Pick<MailAccount, 'email' | 'imapHost' | 'smtpHost'>): string {
  const domain = account.email.split('@')[1] ?? ''
  const target = `${account.imapHost ?? ''} ${account.smtpHost ?? ''} ${domain}`.toLowerCase()
  if (/qq\.com|foxmail|exmail\.qq/.test(target)) {
    return 'QQ 邮箱 / 腾讯企业邮要在邮箱网页端「设置」里开启 IMAP/SMTP 服务，密码框填「授权码」，不是 QQ 登录密码。'
  }
  if (/163\.com|126\.com|yeah\.net/.test(target)) {
    return '网易邮箱要在网页端开启 IMAP/SMTP 服务，密码框填「客户端授权码」，不是网页登录密码。'
  }
  if (/gmail/.test(target)) {
    return 'Gmail 要在 Google 账号开启两步验证后生成「应用专用密码」，并确认已启用 IMAP。'
  }
  if (/outlook|hotmail|office365/.test(target)) {
    return '微软邮箱要在账号安全里生成「应用密码」；企业租户还需管理员允许 IMAP/SMTP。'
  }
  if (/icloud|me\.com/.test(target)) {
    return 'iCloud 要用 Apple ID 生成的「App 专用密码」。'
  }
  if (/qiye\.aliyun|mxhichina|aliyun\.com/.test(target)) {
    return '阿里邮箱要管理员开启三方客户端与 IMAP 权限，并用客户端安全密码。'
  }
  if (/qiye\.163/.test(target)) {
    return '网易企业邮要管理员开启客户端权限，并使用客户端授权码。'
  }
  return '请确认邮箱已开启 IMAP/SMTP 服务，密码框填授权码或应用专用密码，而不是网页登录密码。'
}

/**
 * 归类一次邮件协议失败。
 * @param error - 上游抛出的错误（对象或字符串）。
 * @param account - 当前账号，用于按服务商给出处置步骤。
 * @returns 失败类别与可直接展示的中文提示。
 */
export function describeMailError(error: unknown, account: Pick<MailAccount, 'email' | 'imapHost' | 'smtpHost'>): MailFailure {
  const raw = rawOf(error)
  const flagged = error !== null && typeof error === 'object' && (error as UpstreamError).authenticationFailed === true
  if (flagged || AUTH_PATTERN.test(raw)) {
    return { code: 'AUTH_FAILED', message: `登录被拒绝：${authHintFor(account)}` }
  }
  if (TLS_PATTERN.test(raw)) {
    return { code: 'TLS_FAILED', message: '服务器证书校验失败：请确认端口与加密方式匹配（SSL 用 993 / 465，STARTTLS 用 143 / 587）。' }
  }
  if (CONNECT_PATTERN.test(raw)) {
    return { code: 'CONNECT_FAILED', message: '连不上邮件服务器：请检查服务器地址、端口与加密方式，或稍后再点「测试连接」。' }
  }
  const serverText = serverTextOf(error)
  if (/NONEXISTENT/i.test(raw)) {
    return { code: 'UPSTREAM', message: '邮件或文件夹不存在：可能已被移动或删除，请刷新列表后重试。' }
  }
  if (/TRYCREATE/i.test(raw)) {
    return { code: 'UPSTREAM', message: '目标文件夹在邮件服务器上不存在：请先在邮箱网页端创建该文件夹。' }
  }
  if (/OVERQUOTA/i.test(raw)) {
    return { code: 'UPSTREAM', message: '邮箱服务器空间不足，无法完成该操作。' }
  }
  // imapflow 在服务器回 NO/BAD 时抛 `Command failed`：把服务器原话（若是中文）带出来，否则给可操作的中文原因。
  if (/\bCommand failed\b/i.test(raw) || /(?:^|\s)(?:NO|BAD)(?:\s|$)/.test(raw)) {
    return {
      code: 'UPSTREAM',
      message: serverText !== ''
        ? `邮件服务器拒绝了操作：${serverText}`
        : '邮件服务器拒绝了这次操作：可能是权限不足、操作不被支持，或邮件已被移动/删除，请刷新后重试。',
    }
  }
  // 已是中文的失败（本地校验、POP3 应答等）原样保留，避免二次包装。
  if (serverText !== '') return { code: 'UPSTREAM', message: serverText }
  if (CJK.test(raw)) {
    const cleaned = raw
      .replace(/\b(?:Command failed|Error)\b[:\s]*/gi, '')
      .replace(/^\s*(?:NO|BAD|BYE)\b[:\s]*/i, '')
      .trim()
    return { code: 'UPSTREAM', message: (cleaned || raw).slice(0, 200) }
  }
  return { code: 'UNKNOWN', message: '邮件服务器返回错误：请核对账号、端口与授权码后重试。' }
}
