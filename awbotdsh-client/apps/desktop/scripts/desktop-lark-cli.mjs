/**
 * Stage the bundled Lark official CLI into the Desktop build resources.
 *
 * The binary ships inside the ecosystem plugin at
 * packages/client/awbotdsh-intelligent-ecosystem/runtime/vendor/lark-cli/.
 * Packaging copies the target-platform executable to <build>/lark-cli so
 * electron-builder ships it as resources/lark-cli, where the plugin looks
 * for it at runtime (process.resourcesPath).
 *
 * Missing binary does not fail the whole package: it logs a warning and skips,
 * because the Lark CLI is an optional enhancement (install from the official release).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const CLIENT_ROOT = join(import.meta.dirname, '..', '..', '..', 'packages', 'client', 'awbotdsh-intelligent-ecosystem')
const SOURCE = join(CLIENT_ROOT, 'runtime', 'vendor', 'lark-cli')

/**
 * Copy the bundled CLI for one target and write a SHA-256 record next to it.
 * @param {{ platform?: string, arch?: string }} target - Desktop target.
 * @param {string} destination - Build-owned staging directory (buildPaths.larkCli).
 * @returns {{ staged: boolean, path: string, sha256: string, version: string }} Staging evidence.
 */
export function prepareLarkCli (target, destination) {
  const platform = target.platform ?? process.platform
  const arch = target.arch ?? process.arch
  const exeName = platform === 'win32' ? 'lark-cli.exe' : 'lark-cli'
  const source = join(SOURCE, exeName)
  rmSync(destination, { recursive: true, force: true })
  if (!existsSync(source)) {
    console.warn(`[lark-cli] bundled binary missing at ${source}; packaging without it (optional enhancement)`)
    return { staged: false, path: '', sha256: '', version: '' }
  }
  const bytes = readFileSync(source)
  if (bytes.length < 1024 * 1024) {
    throw new Error(`[lark-cli] ${source} is only ${bytes.length} bytes, not a real executable`)
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  verifyVendorSums(exeName, sha256, bytes.length)
  mkdirSync(destination, { recursive: true })
  copyFileSync(source, join(destination, exeName))
  const license = join(SOURCE, 'LICENSE')
  if (existsSync(license)) copyFileSync(license, join(destination, 'LICENSE'))
  const version = versionFromManifest()
  writeFileSync(join(destination, 'SHA256SUMS'), `${sha256}  ${exeName}  ${statSync(source).size}\n`)
  writeFileSync(join(destination, 'BUILD.json'), `${JSON.stringify({ platform, arch, exe: exeName, sha256, version }, null, 2)}\n`)
  console.log(`[lark-cli] staged ${exeName} ${version} (${sha256.slice(0, 12)}…) for ${platform}/${arch}`)
  return { staged: true, path: join(destination, exeName), sha256, version }
}

/**
 * Reject a binary that disagrees with the vendor SHA256SUMS record when that record exists.
 * @param {string} exeName - Target executable filename.
 * @param {string} sha256 - SHA-256 of the binary being staged.
 * @param {number} size - Byte size of the binary being staged.
 */
function verifyVendorSums (exeName, sha256, size) {
  const sumsFile = join(SOURCE, 'SHA256SUMS')
  if (!existsSync(sumsFile)) return
  const entries = readFileSync(sumsFile, 'utf8').trim().split(/\r?\n/).map(line => line.trim().split(/\s+/))
  const entry = entries.find(parts => parts[1] === exeName)
  if (entry === undefined) {
    throw new Error(`[lark-cli] SHA256SUMS at ${sumsFile} has no entry for ${exeName}`)
  }
  if (entry[0] !== sha256) {
    throw new Error(`[lark-cli] SHA-256 mismatch for ${exeName}: vendor SHA256SUMS says ${entry[0]}, binary is ${sha256}`)
  }
  if (entry[2] !== undefined && Number(entry[2]) !== size) {
    throw new Error(`[lark-cli] size mismatch for ${exeName}: vendor SHA256SUMS says ${entry[2]}, binary is ${size}`)
  }
}

function versionFromManifest () {
  try {
    const manifest = JSON.parse(readFileSync(join(SOURCE, 'manifest.json'), 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : ''
  } catch {
    return ''
  }
}
