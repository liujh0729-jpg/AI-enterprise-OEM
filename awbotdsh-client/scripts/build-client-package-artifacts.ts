/**
 * Run package-local post-bundle artifact steps after the workspace Client tsdown pass.
 *
 * tsdown emits `lib/client.js` for plugins, but several plugins ship extra files
 * through their own generators: awbotdsh-api-link copies the browser vendor
 * modules into `lib/vendor` and checks the packed entry loads; the intelligent
 * ecosystem compiles its panel scripts, knowledge panel and built-in MCP worker.
 * The workspace build must execute those steps after bundling so a clean build
 * (including macOS packaging) carries every runtime file the plugin expects.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

interface ClientPackageManifest {
  readonly name?: string
  readonly scripts?: { readonly bundle?: string }
}

/** One post-bundle command to run inside a client package directory. */
export interface ClientArtifactCommand {
  readonly packageName: string
  readonly packageDir: string
  readonly command: string
}

/** Extra generators that are not part of a package's declared `bundle` script. */
const ADDITIONAL_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  // The MCP worker is built by its own script rather than the bundle chain.
  '@aipdd/dsh-awbotdsh-intelligent-ecosystem': ['node --import tsx/esm scripts/build-mcp-worker.ts'],
}

/** Files each plugin package must contain once its post-bundle generators finish. */
const REQUIRED_ARTIFACTS: Readonly<Record<string, readonly string[]>> = {
  '@aipdd/dsh-awbotdsh-api-link': ['lib/vendor/config.cjs', 'lib/vendor/launch.cjs'],
  '@aipdd/dsh-awbotdsh-intelligent-ecosystem': [
    'panel/dist/app.js',
    'lib/panel.js',
    'lib/panel.html',
    'lib/center-page.js',
    'lib/center.html',
    'lib/mcp-builtin-worker.js',
    'lib/sql-wasm.wasm',
  ],
}

/**
 * Extract commands from a package `bundle` script that run after `tsdown`.
 * @param bundleScript - the package's `scripts.bundle` value.
 * @returns trimmed post-bundle commands, in script order.
 */
export function postBundleCommands(bundleScript: string): string[] {
  return bundleScript.split('&&')
    .map(segment => segment.trim())
    .filter(segment => segment !== '' && segment !== 'tsdown' && !/^tsdown(?:\s|$)/u.test(segment))
}

/**
 * Discover every post-bundle artifact command for the workspace client plugins.
 * @param root - repository root containing `packages/client`.
 * @returns commands grouped by package, in package-name order.
 */
export function clientPackageArtifactCommands(root: string): ClientArtifactCommand[] {
  const packagesRoot = join(root, 'packages', 'client')
  if (!existsSync(packagesRoot)) return []
  const commands: ClientArtifactCommand[] = []
  for (const directory of readdirSync(packagesRoot).sort()) {
    const packageDir = join(packagesRoot, directory)
    const manifestPath = join(packageDir, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ClientPackageManifest
    const packageName = manifest.name ?? directory
    for (const command of postBundleCommands(manifest.scripts?.bundle ?? '')) {
      commands.push({ packageName, packageDir, command })
    }
    for (const command of ADDITIONAL_COMMANDS[packageName] ?? []) {
      commands.push({ packageName, packageDir, command })
    }
  }
  return commands
}

/** Fail when a package's generated runtime files are absent after its commands ran. */
function verifyRequiredArtifacts(root: string): void {
  const packagesRoot = join(root, 'packages', 'client')
  for (const [packageName, files] of Object.entries(REQUIRED_ARTIFACTS)) {
    const packageDir = readdirSync(packagesRoot)
      .map(directory => join(packagesRoot, directory))
      .find((dir) => {
        const manifestPath = join(dir, 'package.json')
        if (!existsSync(manifestPath)) return false
        return (JSON.parse(readFileSync(manifestPath, 'utf8')) as ClientPackageManifest).name === packageName
      })
    if (packageDir === undefined) throw new Error(`client package artifacts: cannot find package ${packageName}`)
    for (const file of files) {
      if (!existsSync(join(packageDir, file))) {
        throw new Error(`client package artifacts: ${packageName} is missing ${file} after its build steps`)
      }
    }
  }
}

function runCommand(directory: string, command: string): void {
  const result = spawnSync(command, { cwd: directory, stdio: 'inherit', shell: true, env: process.env })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`client package artifacts: ${command} exited with ${String(result.status ?? result.signal)}`)
  }
}

function main(): void {
  const root = resolve(import.meta.dirname, '..')
  const commands = clientPackageArtifactCommands(root)
  for (const entry of commands) {
    console.log(`client package artifacts: ${entry.packageName}: ${entry.command}`)
    runCommand(entry.packageDir, entry.command)
  }
  verifyRequiredArtifacts(root)
  console.log(`client package artifacts: ${String(commands.length)} step(s) completed`)
}

if (import.meta.main) main()
