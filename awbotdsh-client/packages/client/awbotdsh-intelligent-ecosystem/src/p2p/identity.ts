import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { verifyEd25519 } from './crypto.ts'

const KEY_TYPE = 'ed25519'
const PKCS8_TYPE = 'pkcs8'
const SPKI_TYPE = 'spki'

function rawPublicKeyOf(key: ReturnType<typeof createPrivateKey>): Buffer {
  const der = createPublicKey(key).export({ format: 'der', type: SPKI_TYPE })
  return der.subarray(der.length - 32)
}

/**
 * 节点自签身份：每台成员机器自己生成 Ed25519 密钥，peer_id = sha256(公钥) 前 20 字节的 hex。
 * 私钥只保存在宿主凭据服务或本机 0600 文件里，绝不进入状态库、日志或清单。
 */
export class NodeIdentity {
  private constructor(
    readonly peerId: string,
    private readonly privateKey: ReturnType<typeof createPrivateKey>,
    readonly publicKeyRaw: Buffer,
  ) {}

  static fromPrivateKey(pem: string): NodeIdentity {
    const key = createPrivateKey(pem)
    if (key.asymmetricKeyType !== KEY_TYPE) throw new Error('节点私钥必须是 Ed25519')
    const publicKeyRaw = rawPublicKeyOf(key)
    return new NodeIdentity(peerIdOf(publicKeyRaw), key, publicKeyRaw)
  }

  /** 读取已有私钥；不存在时生成并原子写入（0600）。 */
  static async loadOrCreate(file: string): Promise<NodeIdentity> {
    let pem = ''
    try {
      pem = await readFile(file, 'utf8')
    } catch (error) {
      // 首次运行：下面生成新密钥
      void error
    }
    if (!pem.trim()) {
      const pair = generateKeyPairSync(KEY_TYPE)
      pem = pair.privateKey.export({ format: 'pem', type: PKCS8_TYPE }).toString()
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(file, pem, { mode: 0o600 })
      await chmod(file, 0o600).catch(() => undefined)
    }
    return NodeIdentity.fromPrivateKey(pem)
  }

  /** 公钥的 base64 raw 32B 形式：与既有 Ed25519 验签口径一致。 */
  get publicKeyBase64(): string {
    return this.publicKeyRaw.toString('base64')
  }

  sign(message: string): string {
    return signBytes(null, Buffer.from(message, 'utf8'), this.privateKey).toString('base64')
  }

  verify(message: string, signature: string, publicKeyBase64: string): boolean {
    const raw = Buffer.from(publicKeyBase64, 'base64')
    if (raw.length !== 32) return false
    return verifyEd25519(message, signature, raw)
  }
}

export function peerIdOf(publicKeyRaw: Buffer): string {
  return createHash('sha256').update(publicKeyRaw).digest().subarray(0, 20).toString('hex')
}

/** peer_id 必须是 40 位小写 hex（20 字节），否则视为伪造。 */
export function isPeerId(value: string): boolean {
  return /^[0-9a-f]{40}$/.test(value)
}
