/**
 * 主流邮箱服务商预设：新建账号时先选服务商，收/发信服务器与端口自动带出。
 *
 * 与平台 `packages/contracts/src/mail-providers.ts` 同口径。插件独立运行，
 * 不能引用企业平台的 contracts 包，因此这里保留一份等价数据；
 * 增删服务商时两边一起改。
 */

export type MailProviderEndpoint = {
  host: string
  sslPort: number
  plainPort: number
  security: 'ssl' | 'starttls'
}

export type MailProviderPreset = {
  id: string
  label: string
  group: 'personal' | 'business'
  protocol: 'IMAP' | 'POP3'
  imap: MailProviderEndpoint
  smtp: MailProviderEndpoint
  hint: string
}

export const MAIL_PROVIDER_PRESETS: MailProviderPreset[] = [
  // ---------------------------------------------------------------- 个人邮箱
  {
    id: 'qq',
    label: 'QQ 邮箱',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.qq.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.qq.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: '需在 QQ 邮箱开启 IMAP/SMTP，并用「授权码」而非登录密码。',
  },
  {
    id: 'qq-exmail',
    label: '腾讯企业邮',
    group: 'business',
    protocol: 'IMAP',
    imap: { host: 'imap.exmail.qq.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.exmail.qq.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: '腾讯企业邮箱（exmail）：登录名用完整邮箱地址。',
  },
  {
    id: 'gmail',
    label: 'Gmail',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.gmail.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.gmail.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: '需开启两步验证并生成「应用专用密码」；国内网络可能无法直连。',
  },
  {
    id: '163',
    label: '网易 163 邮箱',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.163.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.163.com', sslPort: 465, plainPort: 25, security: 'ssl' },
    hint: '需在 163 邮箱开启 IMAP/SMTP，并使用「客户端授权码」。',
  },
  {
    id: '126',
    label: '网易 126 邮箱',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.126.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.126.com', sslPort: 465, plainPort: 25, security: 'ssl' },
    hint: '需在 126 邮箱开启 IMAP/SMTP，并使用「客户端授权码」。',
  },
  {
    id: 'yeah',
    label: '网易 Yeah 邮箱',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.yeah.net', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.yeah.net', sslPort: 465, plainPort: 25, security: 'ssl' },
    hint: '网易 yeah.net 邮箱，需开启 IMAP/SMTP 并使用授权码。',
  },
  {
    id: 'outlook',
    label: 'Outlook / Hotmail',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'outlook.office365.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.office365.com', sslPort: 587, plainPort: 587, security: 'starttls' },
    hint: '微软个人邮箱：发信通常走 587 STARTTLS；两步验证时需应用密码。',
  },
  {
    id: 'icloud',
    label: 'iCloud 邮箱',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.mail.me.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.mail.me.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: '需在 Apple ID 生成「App 专用密码」，登录名用完整邮箱地址。',
  },
  {
    id: 'foxmail',
    label: 'Foxmail',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.qq.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.qq.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: 'Foxmail 与 QQ 邮箱同属腾讯，服务器参数一致，需使用授权码。',
  },
  {
    id: 'aliyun-personal',
    label: '阿里云邮箱（个人）',
    group: 'personal',
    protocol: 'IMAP',
    imap: { host: 'imap.aliyun.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.aliyun.com', sslPort: 465, plainPort: 25, security: 'ssl' },
    hint: '阿里云个人邮箱：需开启 IMAP/SMTP 并使用客户端安全密码。',
  },
  // ---------------------------------------------------------------- 企业邮箱
  {
    id: 'aliyun-qiye',
    label: '阿里云企业邮箱',
    group: 'business',
    protocol: 'IMAP',
    imap: { host: 'imap.qiye.aliyun.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.qiye.aliyun.com', sslPort: 465, plainPort: 25, security: 'ssl' },
    hint: '阿里企业邮：管理员需开启三方客户端与 IMAP 权限，建议用客户端安全密码。',
  },
  {
    id: 'netease-qiye',
    label: '网易企业邮箱',
    group: 'business',
    protocol: 'IMAP',
    imap: { host: 'imap.qiye.163.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.qiye.163.com', sslPort: 994, plainPort: 25, security: 'ssl' },
    hint: '网易企业邮：SMTP 加密端口为 994（不是 465）。',
  },
  {
    id: 'microsoft365',
    label: 'Microsoft 365（企业）',
    group: 'business',
    protocol: 'IMAP',
    imap: { host: 'outlook.office365.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.office365.com', sslPort: 587, plainPort: 587, security: 'starttls' },
    hint: 'Microsoft 365 企业邮：需管理员允许 IMAP/SMTP；发信走 587 STARTTLS。',
  },
  {
    id: 'zoho',
    label: 'Zoho 企业邮箱',
    group: 'business',
    protocol: 'IMAP',
    imap: { host: 'imap.zoho.com', sslPort: 993, plainPort: 143, security: 'ssl' },
    smtp: { host: 'smtp.zoho.com', sslPort: 465, plainPort: 587, security: 'ssl' },
    hint: 'Zoho 邮箱：中国区域名可能是 zoho.com.cn，服务器为 imap/smtp.zoho.com.cn。',
  },
]
