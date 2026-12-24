import { describe, expect, it } from 'vitest'
import { parseVersion, versionFacts } from '../src/tools/aipddcut/version-compat.js'
import { expandQuery, searchAssets } from '../src/tools/aipddcut/asset-vision.js'

describe('剪映版本兼容矩阵', () => {
  it('解析主次版本号，非法输入为 0', () => {
    expect(parseVersion('7.1.2')).toEqual({ major: 7, minor: 1 })
    expect(parseVersion('v5.9')).toEqual({ major: 5, minor: 9 })
    expect(parseVersion('abc')).toEqual({ major: 0, minor: 0 })
  })

  it('生成全通；6.0+ 改稿、7.0+ 导出只给风险提示，不关闭路线', () => {
    const old = versionFacts('5.9.0')
    expect([old.canGenerate, old.canEditExisting, old.canAutoExport]).toEqual([true, true, true])
    expect(old.hint).toBe('')

    const v6 = versionFacts('6.8.0')
    expect([v6.canGenerate, v6.canEditExisting, v6.canAutoExport]).toEqual([true, true, true])
    expect(v6.hint).toContain('加密')

    const v7 = versionFacts('7.0.1')
    expect([v7.canGenerate, v7.canEditExisting, v7.canAutoExport]).toEqual([true, true, true])
    expect(v7.hint).toContain('手动导出')

    expect(versionFacts('').hint).toBe('')
  })
})

describe('素材语义检索', () => {
  const assets = [
    { path: '/a.mp4', name: '咖啡.mp4', description: '一杯咖啡放在木桌上' },
    { path: '/b.jpg', name: 'street.jpg', description: '夜晚的城市街道霓虹灯' },
    { path: '/c.png', name: 'logo.png', description: '公司标志' },
  ]

  it('同义词扩写让“美食”命中咖啡画面', () => {
    const terms = expandQuery('美食')
    expect(terms).toContain('咖啡')
    const hits = searchAssets(assets, '美食')
    expect(hits.map(hit => hit.path)).toContain('/a.mp4')
  })

  it('按命中数排序，描述为空时用文件名兜底，不相关的不返回', () => {
    const hits = searchAssets(assets, '夜晚 城市')
    expect(hits[0]?.path).toBe('/b.jpg')
    expect(searchAssets(assets, 'logo').map(hit => hit.path)).toEqual(['/c.png'])
    expect(searchAssets(assets, '不存在的东西')).toEqual([])
  })
})
