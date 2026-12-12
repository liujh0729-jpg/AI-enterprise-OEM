import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/**
 * 防中转 · 浏览器一次性票据（STRICT 档强制，STANDARD 档可选用）。
 *
 * 票据只证明「这个请求来自按白名单嵌入的浏览器页面」：
 * - payload = siteKey|ipRange|issuedAt|jti，HMAC-SHA256 签名；
 * - TTL 60 秒，jti 在进程内去重（一次性）；
 * - 密钥源沿用 EXTERNAL_CRED_KEY，但上下文串独立，与渠道凭据加解密互不复用。
 *
 * 单实例假设与既有内存限流一致：多实例部署时 jti 去重按实例各自生效，
 * 这不影响「票据短时有效 + 绑定来源」的主防线。
 */
const TICKET_TTL_MS = 60_000;

export class ServiceDeskGuardTicket {
  private readonly key: Buffer;
  private readonly used = new Map<string, number>();

  constructor(secret = String(process.env.EXTERNAL_CRED_KEY ?? '').trim()) {
    if (!secret) {
      throw new Error(
        'EXTERNAL_CRED_KEY 未配置：防中转票据签名需要独立的密钥来源（见 backend/.env.example）',
      );
    }
    this.key = createHash('sha256')
      .update(`aiworkin-service-desk-guard|${secret}`)
      .digest();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }

  issue(
    siteKey: string,
    ipRange: string,
  ): { ticket: string; expiresAt: number } {
    const issuedAt = Date.now();
    const jti = randomBytes(8).toString('hex');
    const payload = `${siteKey}|${ipRange}|${issuedAt}|${jti}`;
    const ticket = `${Buffer.from(payload).toString('base64url')}.${this.sign(payload)}`;
    this.sweep(issuedAt);
    return { ticket, expiresAt: issuedAt + TICKET_TTL_MS };
  }

  /** 校验签名、时效与 jti；一次性：校验通过即作废。 */
  verify(ticket: string, siteKey: string, ipRange: string): boolean {
    const [bodyB64, signature] = String(ticket || '').split('.');
    if (!bodyB64 || !signature) return false;
    let payload = '';
    try {
      payload = Buffer.from(bodyB64, 'base64url').toString('utf8');
    } catch {
      return false;
    }
    const expected = this.sign(payload);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
    const [ticketSite, ticketIp, issuedAtText, jti] = payload.split('|');
    if (ticketSite !== siteKey || ticketIp !== ipRange || !jti) return false;
    const issuedAt = Number(issuedAtText);
    const now = Date.now();
    if (!Number.isFinite(issuedAt) || now - issuedAt > TICKET_TTL_MS)
      return false;
    if (this.used.has(jti)) return false;
    this.sweep(now);
    this.used.set(jti, issuedAt + TICKET_TTL_MS);
    return true;
  }

  /** 清掉过期 jti，防止内存随访问量无限增长。 */
  private sweep(now: number) {
    for (const [jti, expiresAt] of this.used) {
      if (expiresAt < now) this.used.delete(jti);
    }
  }
}

/** IP 段：只留 /24（IPv4）或 /48（IPv6）前缀，不存完整地址。 */
export function ipRangeOf(ip: string): string {
  const value = String(ip || '').trim();
  if (!value) return '0.0.0.0/24';
  if (value.includes(':')) {
    return `${value.split(':').slice(0, 3).join(':')}::/48`;
  }
  const parts = value.split('.');
  if (parts.length === 4) return `${parts.slice(0, 3).join('.')}.0/24`;
  return '0.0.0.0/24';
}

/** UA 指纹：只存哈希，不存原文。 */
export function uaFingerprint(ua: string): string {
  return createHash('sha256')
    .update(
      String(ua || '')
        .trim()
        .slice(0, 255),
    )
    .digest('hex');
}
