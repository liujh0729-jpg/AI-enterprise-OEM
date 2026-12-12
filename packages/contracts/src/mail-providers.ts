/**
 * 主流邮箱服务商的收/发信服务器预设：新建邮箱账号时先选服务商，参数自动带出。
 *
 * 只放协议参数（主机、端口、加密、文件夹），不含任何凭据；用户仍要填地址与授权码。
 * 端口与加密成对出现：ssl=true 对应加密端口，false 对应明文端口，
 * `imap` / `smtp` 两组分别给出，用户可在表单里再改。
 * 「以上都不是」不在数据里，由界面追加为自定义项。
 */

export type MailProviderEndpoint = {
  host: string;
  /** 加密端口（SSL/TLS） */
  sslPort: number;
  /** 明文端口（STARTTLS 或不加密） */
  plainPort: number;
  security: "ssl" | "starttls";
};

export type MailProviderPreset = {
  /** 稳定 id，界面与表单用它回填 */
  id: string;
  /** 显示名 */
  label: string;
  /** 归类：个人免费邮箱 / 企业邮箱 */
  group: "personal" | "business";
  /** 收信协议（默认 IMAP；个别只提供 POP3 的用 pop3） */
  protocol: "imap" | "pop3";
  imap: MailProviderEndpoint;
  smtp: MailProviderEndpoint;
  /** IMAP 文件夹名；不同服务商大小写与命名不同 */
  folders: { inbox: string; drafts: string; sent: string };
  /** 登录名是否必须带完整邮箱地址（true 时收/发信账号都填邮箱地址） */
  usernameIsEmail: boolean;
  /** 一句话提示：授权码、域名差异等 */
  hint: string;
};

const FOLDERS_EN = { inbox: "INBOX", drafts: "Drafts", sent: "Sent" };

export const MAIL_PROVIDER_PRESETS: MailProviderPreset[] = [
  // ---------------------------------------------------------------- 个人邮箱
  {
    id: "qq",
    label: "QQ 邮箱",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.qq.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.qq.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "需在 QQ 邮箱设置里开启 IMAP/SMTP，并用「授权码」而非登录密码。",
  },
  {
    id: "qq-exmail",
    label: "腾讯企业邮",
    group: "business",
    protocol: "imap",
    imap: { host: "imap.exmail.qq.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.exmail.qq.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "腾讯企业邮箱（exmail）：登录名用完整邮箱地址，密码可用授权码。",
  },
  {
    id: "gmail",
    label: "Gmail",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.gmail.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.gmail.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "需开启两步验证并生成「应用专用密码」；国内网络可能无法直连。",
  },
  {
    id: "163",
    label: "网易 163 邮箱",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.163.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.163.com", sslPort: 465, plainPort: 25, security: "ssl" },
    folders: { inbox: "INBOX", drafts: "草稿箱", sent: "已发送" },
    usernameIsEmail: true,
    hint: "需在 163 邮箱设置里开启 IMAP/SMTP，并使用「客户端授权码」。",
  },
  {
    id: "126",
    label: "网易 126 邮箱",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.126.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.126.com", sslPort: 465, plainPort: 25, security: "ssl" },
    folders: { inbox: "INBOX", drafts: "草稿箱", sent: "已发送" },
    usernameIsEmail: true,
    hint: "需在 126 邮箱设置里开启 IMAP/SMTP，并使用「客户端授权码」。",
  },
  {
    id: "yeah",
    label: "网易 Yeah 邮箱",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.yeah.net", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.yeah.net", sslPort: 465, plainPort: 25, security: "ssl" },
    folders: { inbox: "INBOX", drafts: "草稿箱", sent: "已发送" },
    usernameIsEmail: true,
    hint: "网易 yeah.net 邮箱，需开启 IMAP/SMTP 并使用授权码。",
  },
  {
    id: "outlook",
    label: "Outlook / Hotmail",
    group: "personal",
    protocol: "imap",
    imap: { host: "outlook.office365.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.office365.com", sslPort: 587, plainPort: 587, security: "starttls" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "微软个人邮箱：发信通常走 587 STARTTLS；开启两步验证时需用应用密码。",
  },
  {
    id: "icloud",
    label: "iCloud 邮箱",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.mail.me.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.mail.me.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "需在 Apple ID 中生成「App 专用密码」，登录名用完整邮箱地址。",
  },
  {
    id: "foxmail",
    label: "Foxmail",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.qq.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.qq.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "Foxmail 邮箱与 QQ 邮箱同属腾讯，服务器参数一致，需使用授权码。",
  },
  {
    id: "aliyun-personal",
    label: "阿里云邮箱（个人）",
    group: "personal",
    protocol: "imap",
    imap: { host: "imap.aliyun.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.aliyun.com", sslPort: 465, plainPort: 25, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "阿里云个人邮箱：需开启 IMAP/SMTP 服务并使用客户端安全密码。",
  },
  // ---------------------------------------------------------------- 企业邮箱
  {
    id: "aliyun-qiye",
    label: "阿里云企业邮箱",
    group: "business",
    protocol: "imap",
    imap: { host: "imap.qiye.aliyun.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.qiye.aliyun.com", sslPort: 465, plainPort: 25, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "阿里企业邮：管理员需开启三方客户端与 IMAP 权限，建议用客户端安全密码。旧地址 imap.mxhichina.com 仍可用。",
  },
  {
    id: "netease-qiye",
    label: "网易企业邮箱",
    group: "business",
    protocol: "imap",
    imap: { host: "imap.qiye.163.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.qiye.163.com", sslPort: 994, plainPort: 25, security: "ssl" },
    folders: { inbox: "INBOX", drafts: "草稿箱", sent: "已发送" },
    usernameIsEmail: true,
    hint: "网易企业邮：SMTP 加密端口为 994（不是 465）；部分账号服务器为 imaphz/smtphz.qiye.163.com。",
  },
  {
    id: "microsoft365",
    label: "Microsoft 365（企业）",
    group: "business",
    protocol: "imap",
    imap: { host: "outlook.office365.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.office365.com", sslPort: 587, plainPort: 587, security: "starttls" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "Microsoft 365 企业邮：需管理员允许 IMAP/SMTP 并开启 OAuth/应用密码；发信走 587 STARTTLS。",
  },
  {
    id: "zoho",
    label: "Zoho 企业邮箱",
    group: "business",
    protocol: "imap",
    imap: { host: "imap.zoho.com", sslPort: 993, plainPort: 143, security: "ssl" },
    smtp: { host: "smtp.zoho.com", sslPort: 465, plainPort: 587, security: "ssl" },
    folders: FOLDERS_EN,
    usernameIsEmail: true,
    hint: "Zoho 邮箱：中国区域名可能是 zoho.com.cn，服务器为 imap/smtp.zoho.com.cn。",
  },
];

/** 按 id 取预设；找不到返回 undefined（例如「以上都不是」）。 */
export function findMailProviderPreset(
  id: string,
): MailProviderPreset | undefined {
  return MAIL_PROVIDER_PRESETS.find((item) => item.id === id);
}
