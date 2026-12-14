/**
 * 安装落盘：校验 → 解压扫描 → 落盘计划 → 写入沙箱 → 记录台账。
 * 只写 `<appsDir>/<appId>/<version>/` 内部；不创建符号链接、不设置执行位。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/apply
 */
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildInstallPlan, verifyPackage, type InstallPlan } from './install.ts'
import { AppCenterError, APP_ID_PATTERN, type AppCenterEntry } from './manifest.ts'
import { scanZip } from './extract.ts'
import type { AppCenterStore, InstalledApp } from './store.ts'
import { appendAudit } from '../core/audit.ts'

/** 已安装应用总容量上限：超出后拒绝新安装，避免磁盘被占满。 */
export const MAX_INSTALLED_BYTES = 2 * 1024 * 1024 * 1024

export interface InstallApplyInput {
  entry: AppCenterEntry
  bytes: Uint8Array
  /** 应用沙箱根：`$DSH_HOME/awbotdsh-ecosystem/apps`。 */
  appsDir: string
  sourceRepo: string
  store: AppCenterStore
  /** 可选审计文件（JSON Lines，0600）；记录安装与卸载事实。 */
  auditFile?: string
}


export interface InstallApplyResult {
  installed: InstalledApp
  plan: InstallPlan
  targetDir: string
}

/** 执行一次完整安装；失败时保留旧版本目录不动。 */
export async function installFromBytes(input: InstallApplyInput): Promise<InstallApplyResult> {
  const { entry, bytes, appsDir, sourceRepo, store } = input
  const verification = await verifyPackage({ bytes }, { sha256: entry.sha256, size: entry.size })
  if (!verification.ok) {
    throw new AppCenterError(verification.errors[0]?.code ?? 'package.invalid', verification.errors[0]?.message ?? '安装包校验失败')
  }
  await store.init()
  const used = store.list()
    .filter(item => item.appId !== entry.appId)
    .reduce((sum, item) => sum + (item.size ?? 0), 0)
  if (used + entry.size > MAX_INSTALLED_BYTES) {
    throw new AppCenterError('install.quota-exceeded', '已安装应用总容量超过上限，请先卸载不用的应用')
  }
  const scan = scanZip(bytes)
  const built = buildInstallPlan(entry, scan.entries, { rootDir: appsDir })
  if (!built.plan) {
    throw new AppCenterError(built.errors[0]?.code ?? 'install.plan-invalid', built.errors.map(item => item.message).join('；'))
  }
  const plan = built.plan
  const targetDir = join(appsDir, entry.appId, entry.version)
  await rm(targetDir, { recursive: true, force: true })
  for (const item of plan.entries) {
    const destination = join(targetDir, item.path)
    if (item.directory) {
      await mkdir(destination, { recursive: true })
      continue
    }
    const data = scan.files.get(item.path)
    if (!data) throw new AppCenterError('install.file-missing', `解压结果缺少文件：${item.path}`)
    await mkdir(join(destination, '..'), { recursive: true })
    await writeFile(destination, data, { mode: 0o600 })
  }
  const installed: InstalledApp = {
    appId: entry.appId,
    version: entry.version,
    sha256: entry.sha256,
    runtime: entry.runtime,
    installedAt: new Date().toISOString(),
    sourceRepo,
    size: entry.size,
    entry: entry.entry,
  }
  await store.upsert(installed)
  await appendAudit(input.auditFile, { action: 'install', appId: entry.appId, version: entry.version, sha256: entry.sha256, sourceRepo })
  return { installed, plan, targetDir }
}

/** 卸载一个应用：删除沙箱目录并移除台账记录；应用不存在时不报错。 */
export async function uninstallApp(
  input: { appId: string; appsDir: string; store: AppCenterStore; auditFile?: string },
): Promise<{ appId: string; removed: boolean }> {
  if (!APP_ID_PATTERN.test(input.appId)) throw new AppCenterError('invalid_app_id', '应用标识不合法')
  await rm(join(input.appsDir, input.appId), { recursive: true, force: true })
  await input.store.init()
  const removed = await input.store.remove(input.appId)
  await appendAudit(input.auditFile, { action: 'uninstall', appId: input.appId, removed })
  return { appId: input.appId, removed }
}
