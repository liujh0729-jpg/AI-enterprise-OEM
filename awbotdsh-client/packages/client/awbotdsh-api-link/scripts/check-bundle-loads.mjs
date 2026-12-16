/**
 * 打包后自检：`lib/index.js` 必须能被 import，且导出 cordis 需要的 name / inject / apply。
 *
 * 这条检查存在的原因是一次真实故障：tsdown 把多个模块并进一个文件后，源码里按目录写的
 * `require('../vendor/x.cjs')` 相对路径失效，插件在装机版里**加载即抛**——界面上只会表现为
 * 「浏览器设置」不可用，没有任何报错入口。构建产物加载不了，就不算打包完成。
 */
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'lib', 'index.js')

let loaded
try {
  loaded = await import(pathToFileURL(target).href)
} catch (error) {
  console.error('FAIL 插件入口无法加载：' + (error && error.message ? error.message : error))
  process.exit(1)
}

const missing = ['name', 'inject', 'apply'].filter(key => !(key in loaded))
if (missing.length > 0) {
  console.error('FAIL 入口缺少 cordis 需要的导出：' + missing.join('、'))
  process.exit(1)
}
if (typeof loaded.apply !== 'function' || !Array.isArray(loaded.inject)) {
  console.error('FAIL 入口导出形状不对（apply 应为函数、inject 应为数组）')
  process.exit(1)
}
console.log('ok 插件入口可加载：name=' + loaded.name + '，inject=' + loaded.inject.join('/') + '，apply=function')
