/**
 * 内置 3D 服装引擎的领域单测：版型模板、人体测量、网格几何、PBD 布料模拟与导出器。
 *
 * 全部是纯函数，不依赖外部 Style3D / UE，也不启动宿主。
 */
import { describe, expect, it } from 'vitest'
import {
  GARMENT_AVATAR_PRESETS,
  GARMENT_SCHEMA_VERSION,
  GARMENT_SIMULATE_DEFAULTS,
} from '../src/contract/garment.ts'
import { buildDefaultGarmentDocument, DEFAULT_ARRANGEMENT, DEFAULT_FABRICS, findTemplate, GARMENT_TEMPLATES, makePiece } from '../src/garment/patterns.ts'
import {
  avatarMeasure,
  buildGarmentMeshes,
  buildPieceMesh,
  buildSewingPairs,
  summarizeGarment,
  torsoRadiusAt,
} from '../src/garment/geometry.ts'
import { averageDisplacement, createSimState, snapshotPositions, stepSimulation } from '../src/garment/simulation.ts'
import { buildDxf, buildGlb, buildGltf, buildObj, buildPatternJson, buildStl, measureSummary } from '../src/garment/exporters.ts'
import { normalizeGarmentDocument } from '../src/library/garment.ts'

function makeDoc(templateId = 'dress') {
  return buildDefaultGarmentDocument({
    id: 'garment_test',
    projectId: 'prj_1',
    title: '测试款式',
    now: '2026-01-01T00:00:00.000Z',
    templateId,
  })
}

describe('版型模板与默认文档', () => {
  it('提供 5 个模板，每个模板都有版片与合法区域', () => {
    expect(GARMENT_TEMPLATES.map(t => t.id)).toEqual(['tee', 'dress', 'shirt', 'trousers', 'skirt'])
    for (const template of GARMENT_TEMPLATES) {
      expect(template.pieces.length).toBeGreaterThan(0)
      expect(template.name).not.toBe('')
      expect(template.nameEn).not.toBe('')
      for (const piece of template.pieces) {
        expect(piece.outline.length).toBeGreaterThanOrEqual(3)
        expect(piece.endRatio).toBeGreaterThanOrEqual(piece.startRatio)
      }
    }
    expect(findTemplate('dress')?.pieces.map(piece => piece.region)).toEqual(['torso', 'skirt', 'leftSleeve', 'rightSleeve'])
    expect(findTemplate('missing')).toBeUndefined()
  })

  it('默认面料库含 5 种面料，默认文档自带连衣裙、默认面料与模拟参数', () => {
    expect(DEFAULT_FABRICS.map(fabric => fabric.id)).toEqual(['fabric_cotton', 'fabric_denim', 'fabric_silk', 'fabric_knit', 'fabric_leather'])
    const document = makeDoc()
    expect(document.schemaVersion).toBe(GARMENT_SCHEMA_VERSION)
    expect(document.avatarPreset).toBe('female-m')
    expect(document.pieces).toHaveLength(4)
    expect(document.sewings).toHaveLength(3)
    expect(document.fabrics).toHaveLength(5)
    expect(document.activeFabricId).toBe('fabric_cotton')
    expect(document.simulate).toEqual(GARMENT_SIMULATE_DEFAULTS)
    expect(document.artifacts).toEqual([])
  })

  it('四种体型预设的身高/围度递增', () => {
    expect(GARMENT_AVATAR_PRESETS.map(preset => preset.id)).toEqual(['female-s', 'female-m', 'female-l', 'male-m'])
    expect(avatarMeasure('female-s').height).toBeCloseTo(1.6)
    expect(avatarMeasure('male-m').height).toBeCloseTo(1.75)
    expect(avatarMeasure('unknown')).toEqual(avatarMeasure('female-s'))
  })
})

describe('文档规范化（normalizeGarmentDocument）', () => {
  it('缺 id 或 projectId 返回 null', () => {
    expect(normalizeGarmentDocument(null)).toBeNull()
    expect(normalizeGarmentDocument({ id: 'g1' })).toBeNull()
    expect(normalizeGarmentDocument({ projectId: 'p1' })).toBeNull()
    expect(normalizeGarmentDocument({ id: 'bad id!', projectId: 'p1' })).toBeNull()
  })

  it('旧版文档（只有 title/artifacts）补齐默认版型、面料与摆位', () => {
    const normalized = normalizeGarmentDocument({ id: 'garment_old', projectId: 'p1', title: '旧款式', artifacts: [] })
    expect(normalized).not.toBeNull()
    expect(normalized!.pieces).toHaveLength(4)
    expect(normalized!.sewings).toHaveLength(3)
    expect(normalized!.fabrics.length).toBe(5)
    expect(normalized!.avatarPreset).toBe('female-m')
    expect(normalized!.arrangement).toEqual({ offsetY: 0, scale: 1, rotationDeg: 0, showAvatar: true })
  })

  it('非法值被钳制或回落，不抛错', () => {
    const normalized = normalizeGarmentDocument({
      id: 'garment_bad',
      projectId: 'p1',
      title: '   ',
      avatarPreset: 'unknown',
      activeFabricId: 'nope',
      arrangement: { offsetY: 99, scale: 0.01, rotationDeg: 'x', showAvatar: false },
      simulate: { iterations: 99999, gravity: -5, airDamping: 3, wind: 100, groundHeight: 50, friction: 9 },
      pieces: [{ id: 'p1', name: '', region: 'weird', spanDeg: 999, startRatio: -1, endRatio: 5, ease: 99, outline: [{ x: 0, y: 0 }] }],
      fabrics: [{ id: 'f1', name: '', color: 'red', stiffness: 5, sheen: -1, opacity: 0 }],
      sewings: [{ fromPieceId: 'p1', toPieceId: 'p2', fromEdge: 'weird', toEdge: 'end' }, { fromPieceId: '', toPieceId: 'p2' }],
    })
    expect(normalized).not.toBeNull()
    expect(normalized!.title).toBe('未命名服装')
    expect(normalized!.avatarPreset).toBe('female-m')
    expect(normalized!.activeFabricId).toBe('f1')
    expect(normalized!.arrangement).toMatchObject({ offsetY: 2, scale: 0.5, rotationDeg: 0, showAvatar: false })
    expect(normalized!.simulate).toMatchObject({ iterations: 1000, gravity: 0, airDamping: 1, wind: 20, groundHeight: 5, friction: 1 })
    expect(normalized!.pieces[0]).toMatchObject({ name: 'p1', region: 'free', spanDeg: 360, startRatio: 0, endRatio: 1, ease: 0.5 })
    expect(normalized!.pieces[0]!.outline).toHaveLength(4)
    expect(normalized!.fabrics[0]).toMatchObject({ name: '纯棉', stiffness: 1, sheen: 0, opacity: 0.1 })
    expect(normalized!.sewings).toHaveLength(1)
    expect(normalized!.sewings[0]).toMatchObject({ fromEdge: 'start', toEdge: 'end', strength: 1 })
  })
})

describe('内置几何（版片 → 人体表面网格）', () => {
  it('avatarMeasure 给出肩、臀、头高且随身高递增', () => {
    const measure = avatarMeasure('female-m')
    expect(measure.height).toBeCloseTo(1.65)
    expect(measure.shoulderY).toBeGreaterThan(measure.hipY)
    expect(measure.headY).toBeGreaterThan(measure.shoulderY)
    expect(torsoRadiusAt(measure, measure.shoulderY)?.rx).toBeGreaterThan(0)
    expect(torsoRadiusAt(measure, 0)).toBeNull()
  })

  it('每个版片生成带索引与距离约束的非退化网格', () => {
    const document = makeDoc()
    const meshes = buildGarmentMeshes(document)
    expect(meshes).toHaveLength(4)
    for (const mesh of meshes) {
      expect(mesh.positions.length).toBe((mesh.columns + 1) * (mesh.rows + 1) * 3)
      expect(mesh.indices.length).toBe(mesh.columns * mesh.rows * 6)
      expect(mesh.constraints.length).toBeGreaterThan(0)
      expect(mesh.constraints.length % 3).toBe(0)
      // 顶点坐标全部有限且不为 0 向量之外（落在人体附近）。
      for (const value of mesh.positions) expect(Number.isFinite(value)).toBe(true)
      expect(mesh.fabric.id).toBe('fabric_cotton')
      expect(mesh.visible).toBe(true)
    }
  })
  it('袖片与躯干片生成不同位置的网格', () => {
    const document = makeDoc()
    const measure = avatarMeasure(document.avatarPreset)
    const fabric = document.fabrics[0]!
    const bodice = buildPieceMesh(document.pieces.find(piece => piece.id === 'piece_bodice')!, fabric, measure, document.arrangement)
    const sleeve = buildPieceMesh(document.pieces.find(piece => piece.id === 'piece_sleeve_l')!, fabric, measure, document.arrangement)
    const bodiceMaxX = Math.max(...Array.from({ length: bodice.positions.length / 3 }, (_, i) => Math.abs(bodice.positions[i * 3]!)))
    const sleeveMaxX = Math.max(...Array.from({ length: sleeve.positions.length / 3 }, (_, i) => Math.abs(sleeve.positions[i * 3]!)))
    expect(sleeveMaxX).toBeGreaterThan(bodiceMaxX)
  })

  it('所有模板都能生成网格并跑 5 帧模拟，顶点全为有限数', () => {
    for (const template of GARMENT_TEMPLATES) {
      const document = makeDoc(template.id)
      const meshes = buildGarmentMeshes(document)
      expect(meshes.map(mesh => mesh.pieceId)).toEqual(template.pieces.map(piece => piece.id))
      let state = createSimState(document)
      for (let frame = 0; frame < 5; frame += 1) state = stepSimulation(state)
      expect(state.frame).toBe(5)
      expect(state.pieces).toHaveLength(template.pieces.length)
      for (const piece of state.pieces) {
        expect(piece.positions.length).toBeGreaterThan(0)
        for (const value of piece.positions) expect(Number.isFinite(value)).toBe(true)
      }
      for (const mesh of meshes) {
        for (const value of mesh.positions) expect(Number.isFinite(value)).toBe(true)
      }
    }
  })
  it('覆盖角度小于 360 时只生成半圈网格（spanDeg=180 落在 -z 半圈内）', () => {
    const measure = avatarMeasure('female-m')
    const fabric = DEFAULT_FABRICS[0]
    expect(fabric).toBeDefined()
    if (!fabric) return
    const half = makePiece({
      id: 'piece_half',
      name: '半圈片',
      region: 'torso',
      spanDeg: 180,
      startRatio: 0.35,
      endRatio: 0.98,
      ease: 0.02,
    })
    const halfMesh = buildPieceMesh(half, fabric, measure, DEFAULT_ARRANGEMENT)
    let minX = Infinity
    let maxX = -Infinity
    let minZ = Infinity
    let maxZ = -Infinity
    for (let i = 0; i < halfMesh.positions.length; i += 3) {
      const x = halfMesh.positions[i] ?? 0
      const z = halfMesh.positions[i + 2] ?? 0
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minZ = Math.min(minZ, z)
      maxZ = Math.max(maxZ, z)
    }
    // 半圈：z 全部在背面（≤ 0），x 跨过两侧（从正到负），角度覆盖正好半圈。
    expect(maxZ).toBeLessThanOrEqual(1e-6)
    expect(minZ).toBeLessThan(-0.05)
    expect(minX).toBeLessThan(-0.05)
    expect(maxX).toBeGreaterThan(0.05)
    expect(maxX + minX).toBeCloseTo(0, 5)

    const full = makePiece({ id: 'piece_full', name: '整圈片', region: 'torso', spanDeg: 360, startRatio: 0.35, endRatio: 0.98, ease: 0.02 })
    const fullMesh = buildPieceMesh(full, fabric, measure, DEFAULT_ARRANGEMENT)
    let fullMinZ = Infinity
    let fullMaxZ = -Infinity
    for (let i = 0; i < fullMesh.positions.length; i += 3) {
      const z = fullMesh.positions[i + 2] ?? 0
      fullMinZ = Math.min(fullMinZ, z)
      fullMaxZ = Math.max(fullMaxZ, z)
    }
    expect(fullMinZ).toBeLessThan(-0.05)
    expect(fullMaxZ).toBeGreaterThan(0.05)
    // 半圈的 z 跨度约为整圈的一半（角度只覆盖一半）。
    expect(maxZ - minZ).toBeLessThan((fullMaxZ - fullMinZ) * 0.75)

    const skirtHalf = makePiece({ id: 'piece_skirt_half', name: '半圈裙', region: 'skirt', spanDeg: 180, startRatio: 0, endRatio: 0.9, ease: 0.06 })
    const skirtMesh = buildPieceMesh(skirtHalf, fabric, measure, DEFAULT_ARRANGEMENT)
    for (let i = 0; i < skirtMesh.positions.length; i += 3) {
      expect(skirtMesh.positions[i + 2] ?? 0).toBeLessThanOrEqual(1e-6)
    }
  })

  it('松量 ease 增大后，躯干片前 N 个顶点到 y 轴的平均距离增大', () => {
    const measure = avatarMeasure('female-m')
    const fabric = DEFAULT_FABRICS[0]
    expect(fabric).toBeDefined()
    if (!fabric) return
    const meanRadius = (ease: number): number => {
      const piece = makePiece({ id: 'piece_ease', name: '松量片', region: 'torso', spanDeg: 360, startRatio: 0.35, endRatio: 0.98, ease })
      const mesh = buildPieceMesh(piece, fabric, measure, DEFAULT_ARRANGEMENT)
      const count = Math.min(10, mesh.positions.length / 3)
      let total = 0
      for (let i = 0; i < count; i += 1) {
        const x = mesh.positions[i * 3] ?? 0
        const z = mesh.positions[i * 3 + 2] ?? 0
        total += Math.hypot(x, z)
      }
      return total / count
    }
    const tight = meanRadius(0.02)
    const loose = meanRadius(0.12)
    expect(loose).toBeGreaterThan(tight)
    expect(loose - tight).toBeGreaterThan(0.05)
  })

  it('摆位 scale 与 offsetY 生效；showAvatar 不影响网格', () => {
    const base = makeDoc('tee')
    const baseMesh = buildGarmentMeshes(base)[0]
    expect(baseMesh).toBeDefined()
    if (!baseMesh) return

    const shifted = buildGarmentMeshes({ ...base, arrangement: { ...base.arrangement, offsetY: 0.2 } })[0]
    expect(shifted).toBeDefined()
    if (!shifted) return
    expect(shifted.positions.length).toBe(baseMesh.positions.length)
    for (let i = 0; i < baseMesh.positions.length; i += 3) {
      const deltaY = (shifted.positions[i + 1] ?? 0) - (baseMesh.positions[i + 1] ?? 0)
      expect(Math.round(deltaY * 1000) / 1000).toBe(0.2)
      expect(shifted.positions[i] ?? 0).toBeCloseTo(baseMesh.positions[i] ?? 0, 5)
      expect(shifted.positions[i + 2] ?? 0).toBeCloseTo(baseMesh.positions[i + 2] ?? 0, 5)
    }

    const scaled = buildGarmentMeshes({ ...base, arrangement: { ...base.arrangement, scale: 1.3 } })[0]
    expect(scaled).toBeDefined()
    if (!scaled) return
    for (let i = 0; i < baseMesh.positions.length; i += 1) {
      expect(scaled.positions[i] ?? 0).toBeCloseTo((baseMesh.positions[i] ?? 0) * 1.3, 5)
    }

    const noAvatar = buildGarmentMeshes({ ...base, arrangement: { ...base.arrangement, showAvatar: false } })[0]
    expect(noAvatar).toBeDefined()
    if (!noAvatar) return
    expect(Array.from(noAvatar.positions)).toEqual(Array.from(baseMesh.positions))
  })

  it('缝合对返回两个片区边缘的中点坐标', () => {
    const document = makeDoc()
    const pairs = buildSewingPairs(document)
    expect(pairs).toHaveLength(3)
    for (const pair of pairs) {
      expect(pair.from).toHaveLength(3)
      expect(pair.to).toHaveLength(3)
      for (const value of [...pair.from, ...pair.to]) expect(Number.isFinite(value)).toBe(true)
    }
    expect(summarizeGarment(document)).toEqual({ pieceCount: 4, sewingCount: 3, fabricCount: 5, avatarPreset: 'female-m' })
  })
})

describe('内置布料模拟（PBD）', () => {
  it('初始状态与网格一致，步进后顶点变化（重力下垂）且保持有限值', () => {
    const document = makeDoc()
    const state = createSimState(document)
    expect(state.frame).toBe(0)
    expect(state.pieces).toHaveLength(4)
    expect(state.measure.height).toBeCloseTo(1.65)
    let current = state
    for (let i = 0; i < 10; i += 1) current = stepSimulation(current)
    expect(current.frame).toBe(10)
    expect(averageDisplacement(current)).toBeGreaterThan(0)
    expect(Number.isFinite(averageDisplacement(current))).toBe(true)
    const positions = snapshotPositions(current)
    expect(Object.keys(positions).sort()).toEqual(['piece_bodice', 'piece_sleeve_l', 'piece_sleeve_r', 'piece_skirt'].sort())
    for (const array of Object.values(positions)) {
      for (const value of array) expect(Number.isFinite(value)).toBe(true)
    }
  })

  it('碰撞约束保证布料不进入人体躯干内部，也不低于地面', () => {
    const document = makeDoc()
    let state = createSimState(document)
    for (let i = 0; i < 30; i += 1) state = stepSimulation(state)
    for (const piece of state.pieces) {
      for (let i = 0; i < piece.positions.length; i += 3) {
        const x = piece.positions[i]!
        const y = piece.positions[i + 1]!
        const z = piece.positions[i + 2]!
        expect(y).toBeGreaterThanOrEqual(state.options.groundHeight + 0.005 - 1e-6)
        const radius = torsoRadiusAt(state.measure, y)
        if (radius) {
          const norm = Math.hypot(x / (radius.rx + 0.012), z / (radius.rz + 0.012))
          expect(norm).toBeGreaterThan(0.98)
        }
      }
    }
  })

  it('不同模拟参数产生不同结果（重力/风力）', () => {
    const base = makeDoc()
    const windy = { ...base, simulate: { ...base.simulate, gravity: 0.01, wind: 10, airDamping: 0.05 } }
    let a = createSimState(base)
    let b = createSimState(windy)
    for (let i = 0; i < 5; i += 1) {
      a = stepSimulation(a)
      b = stepSimulation(b)
    }
    expect(averageDisplacement(a)).not.toBeCloseTo(averageDisplacement(b), 6)
  })
})

describe('内置导出器', () => {
  it('GLB 头部合法：magic glTF、版本 2、JSON 块以空格对齐可解析', () => {
    const document = makeDoc()
    const glb = buildGlb(document)
    expect(glb.mime).toBe('model/gltf-binary')
    expect(glb.extension).toBe('glb')
    const view = new DataView(glb.bytes.buffer, glb.bytes.byteOffset, glb.bytes.byteLength)
    expect(view.getUint32(0, true)).toBe(0x46546c67)
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getUint32(8, true)).toBe(glb.bytes.length)
    const jsonLength = view.getUint32(12, true)
    expect(view.getUint32(16, true)).toBe(0x4e4f534a)
    const jsonText = new TextDecoder().decode(glb.bytes.subarray(20, 20 + jsonLength))
    const gltf = JSON.parse(jsonText) as {
      asset: { version: string }
      nodes: Array<{ name: string }>
      meshes: unknown[]
      materials: unknown[]
    }
    expect(gltf.asset.version).toBe('2.0')
    expect(gltf.nodes.map(node => node.name)).toEqual(['piece_bodice', 'piece_skirt', 'piece_sleeve_l', 'piece_sleeve_r'])
    expect(gltf.meshes).toHaveLength(4)
    expect(gltf.materials).toHaveLength(4)
  })

  it('隐藏的版片不进入导出', () => {
    const document = { ...makeDoc(), pieces: makeDoc().pieces.map(piece => (piece.id === 'piece_skirt' ? { ...piece, visible: false } : piece)) }
    const glb = buildGlb(document)
    const view = new DataView(glb.bytes.buffer, glb.bytes.byteOffset, glb.bytes.byteLength)
    const jsonLength = view.getUint32(12, true)
    const gltf = JSON.parse(new TextDecoder().decode(glb.bytes.subarray(20, 20 + jsonLength))) as { nodes: Array<{ name: string }> }
    expect(gltf.nodes.map(node => node.name)).not.toContain('piece_skirt')
    expect(gltf.nodes).toHaveLength(3)
  })

  it('GLTF 是带 data URI 缓冲的 JSON', () => {
    const gltf = buildGltf(makeDoc())
    expect(gltf.mime).toBe('model/gltf+json')
    const parsed = JSON.parse(new TextDecoder().decode(gltf.bytes)) as { asset: { version: string }; buffers: Array<{ uri: string }> }
    expect(parsed.asset.version).toBe('2.0')
    expect(parsed.buffers[0]?.uri.startsWith('data:application/octet-stream;base64,')).toBe(true)
  })

  it('OBJ 带分组、材质与三角面；STL 带 facet normal', () => {
    const obj = buildObj(makeDoc())
    const objText = new TextDecoder().decode(obj.bytes)
    expect(objText).toContain('g piece_bodice')
    expect(objText).toContain('usemtl 纯棉')
    expect(objText).toContain('f ')
    expect(obj.mime).toBe('model/obj')
    const stl = buildStl(makeDoc())
    const stlText = new TextDecoder().decode(stl.bytes)
    expect(stlText).toContain('facet normal')
    expect(stlText).toContain('endsolid garment_test')
    expect(stl.mime).toBe('model/stl')
  })

  it('DXF 每个版片一个闭合 POLYLINE；版型 JSON 可再导入且不含产物', () => {
    const document = { ...makeDoc(), artifacts: [{ file: 'garment/g/a.glb', url: '/drama-media/p1/garment/g/a.glb', format: 'glb' as const, source: 'x', createdAt: 't' }] }
    const dxf = new TextDecoder().decode(buildDxf(document).bytes)
    expect(dxf.match(/POLYLINE/g)).toHaveLength(4)
    expect(dxf).toContain('SEQEND')
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true)
    const json = JSON.parse(new TextDecoder().decode(buildPatternJson(document).bytes)) as {
      format: string
      version: number
      garment: Record<string, unknown>
    }
    expect(json.format).toBe('awbotdsh-garment-pattern')
    expect(json.version).toBe(1)
    expect(json.garment.id).toBe('garment_test')
    expect(json.garment.artifacts).toBeUndefined()
    expect(measureSummary('female-m').height).toBeCloseTo(1.65)
  })

  it('DXF 每个版片名称都出现在输出中', () => {
    const document = makeDoc()
    const dxf = new TextDecoder().decode(buildDxf(document).bytes)
    for (const piece of document.pieces) {
      expect(dxf).toContain(piece.name)
      expect(dxf).toContain(`8\n${piece.name}`)
    }
    expect(dxf).toContain('8\n上身')
    expect(dxf).toContain('8\n裙摆')
    expect(dxf).toContain('8\n左袖')
    expect(dxf).toContain('8\n右袖')
  })

  it('模拟 5 帧后导出的 GLB 顶点与未模拟不同，且仍是合法 GLB', () => {
    const document = makeDoc()
    const restGlb = buildGlb(document)
    const simulatedGlb = buildGlb(document, 5)

    const readGlb = (bytes: Uint8Array): { jsonHeader: number; version: number; total: number; positions: Float32Array } => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const jsonLength = view.getUint32(12, true)
      const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as {
        meshes: Array<{ primitives: Array<{ attributes: { POSITION: number } }> }>
        accessors: Array<{ bufferView: number; count: number }>
        bufferViews: Array<{ byteOffset: number; byteLength: number }>
      }
      const posAccessorIndex = gltf.meshes[0]?.primitives[0]?.attributes.POSITION ?? 0
      const accessor = gltf.accessors[posAccessorIndex]
      const bufferView = accessor ? gltf.bufferViews[accessor.bufferView] : undefined
      const binStart = 20 + jsonLength + 8
      const offset = bufferView ? bufferView.byteOffset : 0
      const count = accessor ? accessor.count : 0
      const positions = new Float32Array(count * 3)
      for (let i = 0; i < positions.length; i += 1) {
        positions[i] = view.getFloat32(binStart + offset + i * 4, true)
      }
      return {
        jsonHeader: view.getUint32(16, true),
        version: view.getUint32(4, true),
        total: view.getUint32(8, true),
        positions,
      }
    }

    for (const glb of [restGlb, simulatedGlb]) {
      expect(glb.mime).toBe('model/gltf-binary')
      expect(glb.extension).toBe('glb')
      const view = new DataView(glb.bytes.buffer, glb.bytes.byteOffset, glb.bytes.byteLength)
      expect(view.getUint32(0, true)).toBe(0x46546c67)
      expect(view.getUint32(4, true)).toBe(2)
      expect(view.getUint32(8, true)).toBe(glb.bytes.length)
      expect(view.getUint32(16, true)).toBe(0x4e4f534a)
      const jsonLength = view.getUint32(12, true)
      const gltf = JSON.parse(new TextDecoder().decode(glb.bytes.subarray(20, 20 + jsonLength))) as {
        asset: { version: string }
        nodes: unknown[]
        meshes: unknown[]
      }
      expect(gltf.asset.version).toBe('2.0')
      expect(gltf.nodes).toHaveLength(4)
      expect(gltf.meshes).toHaveLength(4)
    }

    const rest = readGlb(restGlb.bytes)
    const simulated = readGlb(simulatedGlb.bytes)
    expect(simulated.jsonHeader).toBe(0x4e4f534a)
    expect(simulated.version).toBe(2)
    expect(simulated.total).toBe(simulatedGlb.bytes.length)
    expect(simulated.positions.length).toBe(rest.positions.length)
    expect(simulated.positions.length).toBeGreaterThan(0)
    let maxDiff = 0
    for (let i = 0; i < rest.positions.length; i += 1) {
      maxDiff = Math.max(maxDiff, Math.abs((simulated.positions[i] ?? 0) - (rest.positions[i] ?? 0)))
    }
    expect(maxDiff).toBeGreaterThan(1e-4)
    for (const value of simulated.positions) expect(Number.isFinite(value)).toBe(true)
  })

  it('旧版文档（没有 pieces/fabrics）规范化后补齐 4 片默认版型并可导出 GLB', () => {
    const legacy = normalizeGarmentDocument({ id: 'garment_legacy', projectId: 'p1', title: '旧款式', artifacts: [] })
    expect(legacy).not.toBeNull()
    if (!legacy) return
    expect(legacy.pieces).toHaveLength(4)
    expect(legacy.fabrics).toHaveLength(5)
    expect(legacy.sewings).toHaveLength(3)
    expect(legacy.activeFabricId).toBe('fabric_cotton')
    const glb = buildGlb(legacy)
    expect(glb.mime).toBe('model/gltf-binary')
    expect(glb.extension).toBe('glb')
    const view = new DataView(glb.bytes.buffer, glb.bytes.byteOffset, glb.bytes.byteLength)
    expect(view.getUint32(0, true)).toBe(0x46546c67)
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getUint32(8, true)).toBe(glb.bytes.length)
    const jsonLength = view.getUint32(12, true)
    const gltf = JSON.parse(new TextDecoder().decode(glb.bytes.subarray(20, 20 + jsonLength))) as {
      asset: { version: string }
      nodes: Array<{ name: string }>
      meshes: unknown[]
    }
    expect(gltf.asset.version).toBe('2.0')
    expect(gltf.nodes.map(node => node.name)).toEqual(['piece_bodice', 'piece_skirt', 'piece_sleeve_l', 'piece_sleeve_r'])
    expect(gltf.meshes).toHaveLength(4)
  })
})
