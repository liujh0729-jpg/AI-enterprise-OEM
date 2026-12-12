import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

interface DataBlob {
  cbData: number
  pbData: unknown
}

interface DpapiBindings {
  protect(bytes: Buffer): Buffer
  unprotect(bytes: Buffer): Buffer
}

let bindings: Promise<DpapiBindings> | undefined

async function loadDpapi(): Promise<DpapiBindings> {
  const koffi = (await import('koffi')).default
  const blob = koffi.struct('AWBOT_DPAPI_DATA_BLOB', { cbData: 'uint32', pbData: 'void *' })
  const crypt32 = koffi.load('crypt32.dll')
  const kernel32 = koffi.load('kernel32.dll')
  const protect = crypt32.func('int __stdcall CryptProtectData(const AWBOT_DPAPI_DATA_BLOB *input, const char16_t *description, const AWBOT_DPAPI_DATA_BLOB *entropy, void *reserved, void *prompt, uint32_t flags, _Out_ AWBOT_DPAPI_DATA_BLOB *output)') as (input: unknown, description: null, entropy: null, reserved: null, prompt: null, flags: number, output: unknown) => number
  const unprotect = crypt32.func('int __stdcall CryptUnprotectData(const AWBOT_DPAPI_DATA_BLOB *input, void *description, const AWBOT_DPAPI_DATA_BLOB *entropy, void *reserved, void *prompt, uint32_t flags, _Out_ AWBOT_DPAPI_DATA_BLOB *output)') as (input: unknown, description: unknown, entropy: null, reserved: null, prompt: null, flags: number, output: unknown) => number
  const localFree = kernel32.func('void *__stdcall LocalFree(void *memory)') as (memory: unknown) => unknown
  const lastError = kernel32.func('uint32_t __stdcall GetLastError()') as () => number

  const call = (fn: typeof protect | typeof unprotect, bytes: Buffer, decrypt: boolean): Buffer => {
    const input: unknown = koffi.alloc(blob, 1)
    const output: unknown = koffi.alloc(blob, 1)
    const pointerSize = koffi.sizeof('void *')
    koffi.encode(input, 0, 'uint32', bytes.length)
    koffi.encode(input, pointerSize, 'void *', koffi.address(bytes))
    koffi.encode(output, 0, 'uint32', 0)
    koffi.encode(output, pointerSize, 'void *', 0n)
    let result: DataBlob | undefined
    try {
      if (!fn(input, null, null, null, null, 1, output)) throw new Error(`Windows DPAPI ${decrypt ? '解密' : '加密'}失败（${lastError()}）`)
      result = koffi.decode(output, blob) as DataBlob
      if (typeof result.cbData !== 'number' || result.cbData <= 0 || result.cbData > 1024 * 1024 || result.pbData === null) {
        throw new Error('Windows DPAPI 返回了无效数据')
      }
      return Buffer.from(koffi.decode(result.pbData, 'uint8', result.cbData) as number[])
    } finally {
      if (result?.pbData) localFree(result.pbData)
    }
  }
  return {
    protect: bytes => call(protect, bytes, false),
    unprotect: bytes => call(unprotect, bytes, true),
  }
}

async function dpapi(): Promise<DpapiBindings> {
  bindings ??= loadDpapi()
  return bindings
}

const DEFAULT_SECRET = 'small-world-device-token'
const SOCIAL_SECRET = 'small-world-social-identity'
const OWNER_SECRET = 'aiworkin-owner-token'
const SECRET_FILES = {
  [DEFAULT_SECRET]: 'device-token.dpapi',
  [SOCIAL_SECRET]: 'social-identity.dpapi',
  [OWNER_SECRET]: 'owner-token.dpapi',
} as const

type SecretName = keyof typeof SECRET_FILES

/** 凭据名是否受支持：只认三种内置名称，任意名字都不能变成任意路径。 */
function supportedSecret(name: string): boolean {
  return name in SECRET_FILES
}

export class DeviceTokenVault {
  readonly dataDir: string

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir)
  }

  private filename(name: string): string {
    return path.join(this.dataDir, 'keys', SECRET_FILES[name as SecretName])
  }

  private get legacyFilename(): string {
    return path.join(this.dataDir, 'keys', 'device-token')
  }

  private async rejectLegacyToken(): Promise<void> {
    try {
      await readFile(this.legacyFilename)
      throw new Error('检测到旧版明文设备 Token；请手动删除 keys/device-token 后重新配对')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  async get(name: string = DEFAULT_SECRET): Promise<string | null> {
    if (!supportedSecret(name)) throw new Error('unsupported credential name')
    if (name === DEFAULT_SECRET) await this.rejectLegacyToken()
    const filename = this.filename(name)
    let encoded: string
    try {
      encoded = await readFile(filename, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const prefix = 'AWBOTDPAPI1\n'
    if (!encoded.startsWith(prefix)) throw new Error(name === DEFAULT_SECRET ? '设备 Token 凭据格式无效' : '身份私钥凭据格式无效')
    const ciphertext = Buffer.from(encoded.slice(prefix.length), 'base64')
    if (ciphertext.length === 0) throw new Error(name === DEFAULT_SECRET ? '设备 Token 凭据为空' : '身份私钥凭据为空')
    return (await dpapi()).unprotect(ciphertext).toString('utf8')
  }

  async set(value: string, name: string = DEFAULT_SECRET): Promise<void> {
    if (!supportedSecret(name)) throw new Error('unsupported credential name')
    if (!value) throw new Error(name === DEFAULT_SECRET ? 'missing token' : 'missing identity private key')
    if (process.platform !== 'win32') throw new Error(name === DEFAULT_SECRET ? '当前平台不支持系统凭据加密，无法保存设备 Token' : '当前平台不支持系统凭据加密，无法保存身份私钥')
    if (name === DEFAULT_SECRET) await this.rejectLegacyToken()
    const ciphertext = (await dpapi()).protect(Buffer.from(value, 'utf8'))
    const filename = this.filename(name)
    const directory = path.dirname(filename)
    await mkdir(directory, { recursive: true })
    const temporary = `${filename}.${randomBytes(8).toString('hex')}.tmp`
    try {
      await writeFile(temporary, `AWBOTDPAPI1\n${ciphertext.toString('base64')}\n`, { mode: 0o600, flag: 'wx' })
      await chmod(temporary, 0o600)
      await rename(temporary, filename)
    } finally {
      await unlink(temporary).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    }
  }
}
