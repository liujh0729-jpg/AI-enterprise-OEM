/**
 * 内置 3D 服装导出器：把版型 + 试衣网格写成标准文件，全部由本插件自己生成。
 *
 * 支持：GLB（二进制 glTF 2.0）、GLTF（JSON）、OBJ、STL（ASCII）、DXF（纸样 2D）、
 * 版型 JSON（可再导入）。快照与预览视频由浏览器端 3D 渲染后上传，宿主端只落盘。
 */
import type { GarmentDocument } from '../contract/garment.js'
import type { AvatarMeasure, PieceMesh } from './geometry.js'
import { avatarMeasure, buildGarmentMeshes } from './geometry.js'
import { createSimState, stepSimulation, type GarmentSimState } from './simulation.js'

/** 浏览器端安全的 base64 编码（分块拼接，避免大缓冲展开参数越界）。 */
function base64Of(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

/** 读取数值数组中的元素：仅在异常越界时回落 0，正常下标与直接访问一致。 */
function num(arr: { readonly [index: number]: number; readonly length: number }, index: number): number {
  return arr[index] ?? 0
}

/** 解析两位十六进制颜色分量（0–1）；非法输入回落 0。 */
function colorByte(value: string | undefined): number {
  const parsed = parseInt(value ?? '', 16)
  return Number.isFinite(parsed) ? parsed / 255 : 0
}

/** 导出的二进制产物。 */
export interface ExportedFile {
  readonly bytes: Uint8Array
  readonly mime: string
  readonly extension: string
}

function u8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** 把十六进制颜色转成 [r,g,b]（0–1）。 */
function colorOf(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(hex)
  if (!match) return [0.85, 0.83, 0.78]
  return [colorByte(match[1]), colorByte(match[2]), colorByte(match[3])]
}

/** 一个可导出的片区（已按需要跑完模拟）。 */
interface ExportPiece {
  readonly mesh: PieceMesh
  readonly positions: Float32Array
}

function exportPieces(document: GarmentDocument, simulateFrames: number): ExportPiece[] {
  const meshes = buildGarmentMeshes(document)
  if (simulateFrames <= 0) return meshes.map(mesh => ({ mesh, positions: mesh.positions }))
  let state: GarmentSimState = createSimState(document)
  for (let i = 0; i < simulateFrames; i += 1) state = stepSimulation(state)
  return meshes.map((mesh) => {
    const piece = state.pieces.find(item => item.pieceId === mesh.pieceId)
    return { mesh, positions: piece ? piece.positions : mesh.positions }
  })
}

/** 顶点法线（按三角面累加）。 */
function computeNormals(pieces: readonly ExportPiece[]): Array<Float32Array> {
  return pieces.map(({ mesh, positions }) => {
    const normals = new Float32Array(positions.length)
    const indices = mesh.indices
    for (let t = 0; t < indices.length; t += 3) {
      const a = num(indices, t) * 3
      const b = num(indices, t + 1) * 3
      const c = num(indices, t + 2) * 3
      const ax = num(positions, b) - num(positions, a)
      const ay = num(positions, b + 1) - num(positions, a + 1)
      const az = num(positions, b + 2) - num(positions, a + 2)
      const bx = num(positions, c) - num(positions, a)
      const by = num(positions, c + 1) - num(positions, a + 1)
      const bz = num(positions, c + 2) - num(positions, a + 2)
      const nx = ay * bz - az * by
      const ny = az * bx - ax * bz
      const nz = ax * by - ay * bx
      for (const offset of [a, b, c]) {
        normals[offset] = num(normals, offset) + nx
        normals[offset + 1] = num(normals, offset + 1) + ny
        normals[offset + 2] = num(normals, offset + 2) + nz
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      const len = Math.hypot(num(normals, i), num(normals, i + 1), num(normals, i + 2))
      if (len > 1e-8) {
        normals[i] = num(normals, i) / len
        normals[i + 1] = num(normals, i + 1) / len
        normals[i + 2] = num(normals, i + 2) / len
      } else {
        normals[i + 1] = 1
      }
    }
    return normals
  })
}

/** 按 4 字节对齐补齐。 */
function pad4(bytes: Uint8Array): Uint8Array {
  const remainder = bytes.length % 4
  if (remainder === 0) return bytes
  return concat([bytes, new Uint8Array(4 - remainder)])
}

/** 生成 GLB（二进制 glTF 2.0）：每个片区一个网格与材质，只含可见片区。 */
export function buildGlb(document: GarmentDocument, simulateFrames = 0): ExportedFile {
  const pieces = exportPieces(document, simulateFrames).filter(piece => piece.mesh.visible)
  const normals = computeNormals(pieces)
  const bufferParts: Uint8Array[] = []
  const bufferViews: Array<Record<string, number>> = []
  const accessors: Array<Record<string, unknown>> = []
  const materials: Array<Record<string, unknown>> = []
  const meshes: Array<Record<string, unknown>> = []
  const nodes: Array<Record<string, unknown>> = []
  let byteOffset = 0

  const pushView = (data: Uint8Array, target: number): number => {
    const padded = pad4(data)
    bufferParts.push(padded)
    bufferViews.push({ buffer: 0, byteOffset, byteLength: data.length, target })
    byteOffset += padded.length
    return bufferViews.length - 1
  }

  pieces.forEach((piece, index) => {
    const { mesh, positions } = piece
    const pieceNormals = normals[index] ?? new Float32Array(0)
    const posBytes = new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength)
    const normalBytes = new Uint8Array(pieceNormals.buffer, pieceNormals.byteOffset, pieceNormals.byteLength)
    const indexBytes = new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength)
    const posView = pushView(new Uint8Array(posBytes), 34962)
    const normView = pushView(new Uint8Array(normalBytes), 34962)
    const indexView = pushView(new Uint8Array(indexBytes), 34963)
    const vertexCount = positions.length / 3
    // 包围盒（glTF 要求 POSITION 访问器带 min/max）。
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k += 1) {
        const value = num(positions, i + k)
        if (value < (min[k] ?? Infinity)) min[k] = value
        if (value > (max[k] ?? -Infinity)) max[k] = value
      }
    }
    const posAccessor = accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
      min,
      max,
    }) - 1
    const normAccessor = accessors.push({
      bufferView: normView,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
    }) - 1
    const indexAccessor = accessors.push({
      bufferView: indexView,
      componentType: 5125,
      count: mesh.indices.length,
      type: 'SCALAR',
    }) - 1
    const [r, g, b] = colorOf(mesh.fabric.color)
    const materialIndex = materials.push({
      name: mesh.fabric.name,
      pbrMetallicRoughness: {
        baseColorFactor: [r, g, b, mesh.fabric.opacity],
        metallicFactor: 0,
        roughnessFactor: Math.max(0.05, 1 - mesh.fabric.sheen),
      },
    }) - 1
    const meshIndex = meshes.push({
      name: mesh.pieceId,
      primitives: [{
        attributes: { POSITION: posAccessor, NORMAL: normAccessor },
        indices: indexAccessor,
        material: materialIndex,
      }],
    }) - 1
    nodes.push({ name: mesh.pieceId, mesh: meshIndex })
  })

  const bin = concat(bufferParts)
  const gltf = {
    asset: { version: '2.0', generator: 'AWBotDSH 3D Garment' },
    scene: 0,
    scenes: [{ name: document.title, nodes: nodes.map((_, index) => index) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  }
  // JSON 块按 glTF 规范用空格（0x20）补齐到 4 字节对齐，解析器才不会读到尾部零字节。
  const jsonRaw = u8(JSON.stringify(gltf))
  const jsonBytes = jsonRaw.length % 4 === 0 ? jsonRaw : concat([jsonRaw, new Uint8Array(4 - (jsonRaw.length % 4)).fill(0x20)])
  const header = new Uint8Array(12)
  const view = new DataView(header.buffer)
  view.setUint32(0, 0x46546c67, true) // 'glTF'
  view.setUint32(4, 2, true)
  view.setUint32(8, 12 + 8 + jsonBytes.length + 8 + bin.length, true)
  const jsonHeader = new Uint8Array(8)
  const jsonView = new DataView(jsonHeader.buffer)
  jsonView.setUint32(0, jsonBytes.length, true)
  jsonView.setUint32(4, 0x4e4f534a, true) // 'JSON'
  const binHeader = new Uint8Array(8)
  const binView = new DataView(binHeader.buffer)
  binView.setUint32(0, bin.length, true)
  binView.setUint32(4, 0x004e4942, true) // 'BIN\0'
  return { bytes: concat([header, jsonHeader, jsonBytes, binHeader, bin]), mime: 'model/gltf-binary', extension: 'glb' }
}

/** 生成 GLTF（JSON，带内嵌 data URI 缓冲）。 */
export function buildGltf(document: GarmentDocument, simulateFrames = 0): ExportedFile {
  const glb = buildGlb(document, simulateFrames)
  // 从 GLB 的 JSON 块取出 gltf 对象，把 bin 块换成 data URI。
  const view = new DataView(glb.bytes.buffer, glb.bytes.byteOffset, glb.bytes.byteLength)
  const jsonLength = view.getUint32(12, true)
  const jsonText = new TextDecoder().decode(glb.bytes.subarray(20, 20 + jsonLength))
  const gltf = JSON.parse(jsonText) as { buffers: Array<{ byteLength: number; uri?: string }> }
  const binOffset = 20 + jsonLength + 8
  const firstBuffer = gltf.buffers[0]
  if (!firstBuffer) throw new Error('GLTF 导出失败：缺少缓冲定义')
  const bin = glb.bytes.subarray(binOffset, binOffset + firstBuffer.byteLength)
  const encoded: string = base64Of(bin)
  firstBuffer.uri = `data:application/octet-stream;base64,${encoded}`
  return { bytes: u8(JSON.stringify(gltf, null, 2)), mime: 'model/gltf+json', extension: 'gltf' }
}

/** 生成 OBJ（带 g 分组与 usemtl 材质名）。 */
export function buildObj(document: GarmentDocument, simulateFrames = 0): ExportedFile {
  const pieces = exportPieces(document, simulateFrames)
  const lines: string[] = [`# AWBotDSH 3D Garment - ${document.title}`]
  let vertexBase = 1
  for (const { mesh, positions } of pieces) {
    lines.push(`g ${mesh.pieceId}`)
    lines.push(`usemtl ${mesh.fabric.name}`)
    for (let i = 0; i < positions.length; i += 3) {
      lines.push(`v ${(positions[i] as number).toFixed(5)} ${(positions[i + 1] as number).toFixed(5)} ${(positions[i + 2] as number).toFixed(5)}`)
    }
    for (let t = 0; t < mesh.indices.length; t += 3) {
      lines.push(`f ${(mesh.indices[t] as number) + vertexBase} ${(mesh.indices[t + 1] as number) + vertexBase} ${(mesh.indices[t + 2] as number) + vertexBase}`)
    }
    vertexBase += positions.length / 3
  }
  return { bytes: u8(lines.join('\n') + '\n'), mime: 'model/obj', extension: 'obj' }
}

/** 生成 STL（ASCII）。 */
export function buildStl(document: GarmentDocument, simulateFrames = 0): ExportedFile {
  const pieces = exportPieces(document, simulateFrames)
  const lines: string[] = [`solid ${document.id}`]
  for (const { mesh, positions } of pieces) {
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = num(mesh.indices, t) * 3
      const b = num(mesh.indices, t + 1) * 3
      const c = num(mesh.indices, t + 2) * 3
      const ax = num(positions, b) - num(positions, a)
      const ay = num(positions, b + 1) - num(positions, a + 1)
      const az = num(positions, b + 2) - num(positions, a + 2)
      const bx = num(positions, c) - num(positions, a)
      const by = num(positions, c + 1) - num(positions, a + 1)
      const bz = num(positions, c + 2) - num(positions, a + 2)
      let nx = ay * bz - az * by
      let ny = az * bx - ax * bz
      let nz = ax * by - ay * bx
      const len = Math.hypot(nx, ny, nz) || 1
      nx /= len; ny /= len; nz /= len
      lines.push(`  facet normal ${nx.toFixed(5)} ${ny.toFixed(5)} ${nz.toFixed(5)}`)
      lines.push('    outer loop')
      for (const offset of [a, b, c]) {
        lines.push(`      vertex ${(positions[offset] as number).toFixed(5)} ${(positions[offset + 1] as number).toFixed(5)} ${(positions[offset + 2] as number).toFixed(5)}`)
      }
      lines.push('    endloop')
      lines.push('  endfacet')
    }
  }
  lines.push(`endsolid ${document.id}`)
  return { bytes: u8(lines.join('\n') + '\n'), mime: 'model/stl', extension: 'stl' }
}

/** 生成 DXF（R12 ASCII，纸样轮廓线，单位厘米）。 */
export function buildDxf(document: GarmentDocument): ExportedFile {
  const lines: string[] = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '5', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES']
  let xOffset = 0
  for (const piece of document.pieces) {
    if (piece.outline.length < 2) continue
    lines.push('0', 'POLYLINE', '8', piece.name, '66', '1', '70', '1')
    for (const point of piece.outline) {
      lines.push('0', 'VERTEX', '8', piece.name, '10', (xOffset + point.x * 50).toFixed(3), '20', (point.y * 80).toFixed(3))
    }
    lines.push('0', 'SEQEND')
    xOffset += 60
  }
  lines.push('0', 'ENDSEC', '0', 'EOF')
  return { bytes: u8(lines.join('\n') + '\n'), mime: 'application/dxf', extension: 'dxf' }
}

/** 版型 JSON：可再导入的完整设计数据（不含产物列表）。 */
export function buildPatternJson(document: GarmentDocument): ExportedFile {
  const { artifacts: _artifacts, ...rest } = document
  const payload = { format: 'awbotdsh-garment-pattern', version: 1, exportedAt: new Date().toISOString(), garment: rest }
  return { bytes: u8(JSON.stringify(payload, null, 2)), mime: 'application/json', extension: 'json' }
}

/** 人体测量摘要（用于导出元数据）。 */
export function measureSummary(presetId: string): AvatarMeasure {
  return avatarMeasure(presetId)
}
