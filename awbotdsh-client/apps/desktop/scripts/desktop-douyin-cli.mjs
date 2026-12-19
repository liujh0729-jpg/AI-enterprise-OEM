/**
 * Stage the bundled Douyin official CLI into the Desktop build resources.
 *
 * The binary ships inside the ecosystem plugin at
 * packages/client/awbotdsh-intelligent-ecosystem/runtime/vendor/douyin-open-cli/.
 * Packaging copies the target-platform executable to <build>/douyin-open-cli so
 * electron-builder ships it as resources/douyin-open-cli, where the plugin looks
 * for it at runtime (process.resourcesPath).
 *
 * Missing binary does not fail the whole package: it logs a warning and skips,
 * because the Douyin CLI is an optional enhancement (install from the official guide).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const CLIENT_ROOT = join(import.meta.dirname, '..', '..', '..', 'packages', 'client', 'awbotdsh-intelligent-ecosystem')
const SOURCE = join(CLIENT_ROOT, 'runtime', 'vendor', 'douyin-open-cli')

/**
 * Copy the bundled CLI for one target and write a SHA-256 record next to it.
 * @param {{ platform?: string, arch?: string }} target - Desktop target.
 * @param {string} destination - Build-owned staging directory (buildPaths.douyinCli).
 * @returns {{ staged: boolean, path: string, sha256: string, version: string }} Staging evidence.
 */
export function prepareDouyinCli (target, destination) {
  const platform = target.platform ?? process.platform
  const arch = target.arch ?? process.arch
  const exeName = platform === 'win32' ? 'douyin-open-cli.exe' : 'douyin-open-cli'
  const source = join(SOURCE, exeName)
  rmSync(destination, { recursive: true, force: true })
  if (!existsSync(source)) {
    console.warn(`[douyin-open-cli] bundled binary missing at ${source}; packaging without it (users can install from the official guide)`)
    return { staged: false, path: '', sha256: '', version: '' }
  }
  const bytes = readFileSync(source)
  if (bytes.length < 1024) throw new Error(`[douyin-open-cli] ${source} is only ${bytes.length} bytes, not a real executable`)
  mkdirSync(destination, { recursive: true })
  copyFileSync(source, join(destination, exeName))
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const version = versionFromManifest()
  writeFileSync(join(destination, 'SHA256SUMS'), `${sha256}  ${exeName}  ${statSync(source).size}\n`)
  writeFileSync(join(destination, 'BUILD.json'), `${JSON.stringify({ platform, arch, exe: exeName, sha256, version }, null, 2)}\n`)
  console.log(`[douyin-open-cli] staged ${exeName} ${version} (${sha256.slice(0, 12)}…) for ${platform}/${arch}`)
  return { staged: true, path: join(destination, exeName), sha256, version }
}

function versionFromManifest () {
  try {
    const manifest = JSON.parse(readFileSync(join(SOURCE, 'manifest.json'), 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : ''
  } catch {
    return ''
  }
}
