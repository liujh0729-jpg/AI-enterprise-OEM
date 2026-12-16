/**
 * 工程识别：只读 package.json / 锁文件 / 构建文件，推导项目类型与可执行预设。
 * 识别不到时保留 unknown，由用户在卡片里手填命令，不猜命令。
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { CodePackageManager, CodeProjectKind, CodeRunKind } from './types.ts'

export interface DetectedProject {
  name: string
  kind: CodeProjectKind
  packageManager: CodePackageManager
  scripts: Partial<Record<CodeRunKind, string>>
}

async function isFile (path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isDirectory (path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function readJson<T> (path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

/** Xcode 工程：.xcodeproj / .xcworkspace 目录，或 Podfile + Swift/Objective-C 源码。 */
async function hasXcodeProject (path: string): Promise<boolean> {
  try {
    const entries = await readdir(path)
    if (entries.some(name => name.endsWith('.xcodeproj') || name.endsWith('.xcworkspace'))) return true
  } catch {
    return false
  }
  if (await isFile(join(path, 'Podfile'))) return true
  return false
}

export async function ensureDirectory (path: string): Promise<void> {
  if (!await isDirectory(path)) throw new Error(`目录不存在：${path}`)
}

function packageManagerOf (
  packageJson: { packageManager?: unknown } | null,
  locks: { pnpm: boolean; yarn: boolean; bun: boolean },
): CodePackageManager {
  const declared = typeof packageJson?.packageManager === 'string' ? packageJson.packageManager.toLowerCase() : ''
  if (declared.startsWith('pnpm@')) return 'pnpm'
  if (declared.startsWith('yarn@')) return 'yarn'
  if (declared.startsWith('bun@')) return 'bun'
  if (declared.startsWith('npm@')) return 'npm'
  if (locks.pnpm) return 'pnpm'
  if (locks.yarn) return 'yarn'
  if (locks.bun) return 'bun'
  return 'npm'
}

function runScript (manager: CodePackageManager, name: string): string {
  const npm = manager === 'pnpm' ? 'pnpm' : manager === 'yarn' ? 'yarn' : manager === 'bun' ? 'bun' : 'npm'
  return `${npm} run ${name}`
}

function installCommand (manager: CodePackageManager): string {
  if (manager === 'pnpm') return 'pnpm install'
  if (manager === 'yarn') return 'yarn install'
  if (manager === 'bun') return 'bun install'
  return 'npm install'
}

function pickScript (scripts: Record<string, unknown>, name: string): string {
  return typeof scripts[name] === 'string' ? scripts[name] : ''
}

function firstScript (scripts: Record<string, unknown>, names: string[]): string {
  return names.find(name => pickScript(scripts, name)) || ''
}

function hasDep (
  packageJson: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> } | null,
  name: string,
): boolean {
  return Boolean(packageJson && (packageJson.dependencies?.[name] ?? packageJson.devDependencies?.[name]))
}

export async function detectProject (path: string): Promise<DetectedProject> {
  await ensureDirectory(path)
  const fallbackName = basename(path) || path
  const packageJson = await readJson<{
    name?: unknown
    packageManager?: unknown
    scripts?: Record<string, unknown>
    dependencies?: Record<string, unknown>
    devDependencies?: Record<string, unknown>
  }>(join(path, 'package.json'))
  const locks = {
    pnpm: await isFile(join(path, 'pnpm-lock.yaml')),
    yarn: await isFile(join(path, 'yarn.lock')),
    bun: await isFile(join(path, 'bun.lockb')) || await isFile(join(path, 'bun.lock')),
  }
  const packageManager = packageManagerOf(packageJson, locks)
  const scripts = packageJson?.scripts && typeof packageJson.scripts === 'object' ? packageJson.scripts : {}
  const name = typeof packageJson?.name === 'string' && packageJson.name.trim() ? packageJson.name.trim() : fallbackName

  if (await isFile(join(path, 'project.config.json'))) {
    const result: Partial<Record<CodeRunKind, string>> = {}
    if (packageJson) {
      result.install = installCommand(packageManager)
      const taro = hasDep(packageJson, '@tarojs/cli') || Boolean(pickScript(scripts, 'build:weapp'))
      const uni = hasDep(packageJson, '@dcloudio/uni-app') || Boolean(pickScript(scripts, 'build:mp-weixin'))
      const devName = taro
        ? firstScript(scripts, ['dev:weapp', 'dev'])
        : uni
          ? firstScript(scripts, ['dev:mp-weixin', 'dev'])
          : firstScript(scripts, ['dev', 'start', 'serve'])
      const buildName = taro
        ? firstScript(scripts, ['build:weapp', 'build'])
        : uni
          ? firstScript(scripts, ['build:mp-weixin', 'build'])
          : firstScript(scripts, ['build'])
      if (devName) result.dev = runScript(packageManager, devName)
      if (buildName) result.build = runScript(packageManager, buildName)
      if (pickScript(scripts, 'test')) result.test = runScript(packageManager, 'test')
    }
    return { name, kind: 'miniprogram', packageManager, scripts: result }
  }

  if (await isFile(join(path, 'pubspec.yaml'))) {
    return {
      name,
      kind: 'flutter',
      packageManager,
      scripts: {
        install: 'flutter pub get',
        build: 'flutter build apk --debug',
        test: 'flutter test',
      },
    }
  }

  if (await hasXcodeProject(path)) {
    return {
      name,
      kind: 'ios',
      packageManager,
      scripts: {
        build: 'xcodebuild -scheme ' + name + ' -configuration Debug -sdk iphonesimulator build',
        test: 'xcodebuild -scheme ' + name + ' test',
      },
    }
  }

  const android = await isFile(join(path, 'gradlew')) || await isFile(join(path, 'gradlew.bat')) ||
    await isFile(join(path, 'settings.gradle')) || await isFile(join(path, 'settings.gradle.kts')) ||
    await isFile(join(path, 'build.gradle')) || await isFile(join(path, 'build.gradle.kts'))
  if (android) {
    const gradle = await isFile(join(path, 'gradlew.bat')) ? 'gradlew.bat' : './gradlew'
    return {
      name,
      kind: 'android',
      packageManager,
      scripts: {
        build: `${gradle} assembleDebug`,
        test: `${gradle} test`,
      },
    }
  }

  if (packageJson) {
    const web = await isFile(join(path, 'vite.config.ts')) || await isFile(join(path, 'vite.config.js')) ||
      await isFile(join(path, 'next.config.js')) || await isFile(join(path, 'next.config.mjs')) ||
      await isFile(join(path, 'nuxt.config.ts')) || await isFile(join(path, 'index.html'))
    const devSource = pickScript(scripts, 'dev') || pickScript(scripts, 'start') || pickScript(scripts, 'serve')
    const result: Partial<Record<CodeRunKind, string>> = {
      install: installCommand(packageManager),
    }
    if (devSource) result.dev = runScript(packageManager, pickScript(scripts, 'dev') ? 'dev' : pickScript(scripts, 'start') ? 'start' : 'serve')
    if (pickScript(scripts, 'build')) result.build = runScript(packageManager, 'build')
    if (pickScript(scripts, 'test')) result.test = runScript(packageManager, 'test')
    return { name, kind: web ? 'web' : 'node', packageManager, scripts: result }
  }

  const python = await isFile(join(path, 'pyproject.toml')) || await isFile(join(path, 'requirements.txt'))
  if (python) {
    const hasRequirements = await isFile(join(path, 'requirements.txt'))
    const result: Partial<Record<CodeRunKind, string>> = {
      install: hasRequirements ? 'pip install -r requirements.txt' : 'pip install -e .',
    }
    if (await isFile(join(path, 'manage.py'))) {
      result.dev = 'python manage.py runserver'
      result.test = 'python manage.py test'
    } else {
      const requirements = hasRequirements ? await readFile(join(path, 'requirements.txt'), 'utf8').catch(() => '') : ''
      if (/fastapi/i.test(requirements) && await isFile(join(path, 'main.py'))) result.dev = 'uvicorn main:app --reload'
      else if (/flask/i.test(requirements) && await isFile(join(path, 'app.py'))) result.dev = 'flask run'
      if (await isDirectory(join(path, 'tests')) || await isFile(join(path, 'pytest.ini'))) result.test = 'python -m pytest'
    }
    return { name, kind: 'python', packageManager: '', scripts: result }
  }

  if (await isFile(join(path, 'index.html'))) {
    return { name, kind: 'web', packageManager: '', scripts: {} }
  }

  return { name, kind: 'unknown', packageManager: '', scripts: {} }
}
