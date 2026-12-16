/**
 * 生成随包 sidecar 清单：记录编译产物文件名与 SHA-256。
 * 由 `sidecar:build` 在 esbuild 编译之后调用。
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const artifact = 'evidence-signer.cjs'
const bytes = readFileSync(join(root, 'sidecar', artifact))
const sha256 = createHash('sha256').update(bytes).digest('hex')
writeFileSync(join(root, 'sidecar', 'manifest.json'), `${JSON.stringify({ version: 1, artifact, sha256 }, null, 2)}\n`, 'utf8')
console.log(`sidecar manifest: ${artifact} ${sha256}`)
