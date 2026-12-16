import { cp, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
await mkdir(join(root, 'lib', 'vendor'), { recursive: true })
await cp(join(root, 'src', 'browser', 'vendor'), join(root, 'lib', 'vendor'), { recursive: true })
await cp(join(root, 'bundled-extensions'), join(root, 'lib', 'bundled-extensions'), { recursive: true }).catch(() => undefined)
console.log('api-link browser vendor copied')
