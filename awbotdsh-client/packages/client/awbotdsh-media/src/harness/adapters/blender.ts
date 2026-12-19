/**
 * Blender 适配器：把场景 JSON 生成确定性的 bpy 脚本，并在装了 Blender 时无界面渲染。
 *
 * 设计取自 CLI-Anything（Apache-2.0，HKUDS）的 Blender harness（bpy_gen / blender_backend）。
 * 生成器是纯函数：同一份场景 JSON 永远得到同一份脚本；所有用户文本都经 JSON.stringify
 * 转义后再嵌入，绝不把原始字符串拼进脚本。
 *
 * @module harness/adapters/blender
 */
import { basename, extname, join } from 'node:path'
import { runProcess } from '../../reverse/process.js'
import { finiteNumber, nonEmptyString, oneOf } from '../validate.js'

/** 可创建的对象类型与对应的 bpy 操作。 */
export const BLENDER_OBJECTS: Readonly<Record<string, { primitive?: string; data?: string }>> = {
  cube: { primitive: 'cube' },
  sphere: { primitive: 'uv_sphere' },
  cylinder: { primitive: 'cylinder' },
  plane: { primitive: 'plane' },
  text: { data: 'text' },
  camera: { data: 'camera' },
  light: { data: 'light' },
}

/** 支持的对象类型。 */
export type BlenderObjectType = keyof typeof BLENDER_OBJECTS

/** 场景里一个对象的声明。 */
export interface BlenderObjectInput {
  readonly type: BlenderObjectType
  readonly name?: string
  readonly location?: readonly [number, number, number]
  readonly rotation?: readonly [number, number, number]
  readonly scale?: readonly [number, number, number]
  readonly material?: { readonly color: readonly [number, number, number, number]; readonly roughness?: number }
  /** type=text 时的文字内容。 */
  readonly text?: string
}

/** 一份可渲染的场景描述。 */
export interface BlenderScene {
  readonly objects: readonly BlenderObjectInput[]
  readonly camera?: { readonly location: readonly [number, number, number]; readonly lookAt?: readonly [number, number, number] }
  readonly light?: { readonly kind?: 'sun' | 'area'; readonly energy?: number; readonly location?: readonly [number, number, number] }
  readonly render?: {
    readonly engine?: 'BLENDER_EEVEE_NEXT' | 'CYCLES'
    readonly resolution?: readonly [number, number]
    readonly fps?: number
    readonly frameStart?: number
    readonly frameEnd?: number
    readonly samples?: number
  }
}

/** 三维坐标：缺省为零，长度必须是 3。 */
function vec3 (value: unknown, field: string): [number, number, number] {
  if (value === undefined) return [0, 0, 0]
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${field}: 需要 [x, y, z]`)
  return [
    finiteNumber(value[0], `${field}[0]`),
    finiteNumber(value[1], `${field}[1]`),
    finiteNumber(value[2], `${field}[2]`),
  ]
}

/** 生成脚本里的一行 bpy 代码。 */
const line = (text: string): string => text

/**
 * 由场景 JSON 生成完整的 bpy 脚本。
 * @param scene - 场景描述（对象、相机、灯光、渲染设置）。
 * @param options - 输出路径与渲染方式（单帧或动画）。
 * @returns 可直接 `blender --background --python` 执行的脚本。
 */
export function buildSceneScript (scene: BlenderScene, options: { readonly outputBase?: string; readonly frame?: number; readonly animation?: boolean } = {}): string {
  const objects = Array.isArray(scene.objects) ? scene.objects : []
  const render = scene.render ?? {}
  const [width, height] = render.resolution ?? [1920, 1080]
  const engine = render.engine ?? 'BLENDER_EEVEE_NEXT'
  const lines: string[] = [
    '#!/usr/bin/env python3',
    '"""Auto-generated Blender script by AWBotDSH awbotdsh-media."""',
    'import bpy',
    'import math',
    '',
    '# ── 清空默认场景 ──',
    "bpy.ops.object.select_all(action='SELECT')",
    'bpy.ops.object.delete(use_global=False)',
    '',
    '# ── 场景与渲染设置 ──',
    'scene = bpy.context.scene',
    `scene.render.engine = ${JSON.stringify(engine)}`,
    `scene.render.resolution_x = ${String(Math.round(finiteNumber(width, 'resolution[0]', { min: 16, max: 16_384 })))}`,
    `scene.render.resolution_y = ${String(Math.round(finiteNumber(height, 'resolution[1]', { min: 16, max: 16_384 })))}`,
    `scene.render.fps = ${String(Math.round(finiteNumber(render.fps ?? 24, 'fps', { min: 1, max: 240 })))}`,
    `scene.frame_start = ${String(Math.round(finiteNumber(render.frameStart ?? 1, 'frameStart', { min: 0 })))}`,
    `scene.frame_end = ${String(Math.round(finiteNumber(render.frameEnd ?? 250, 'frameEnd', { min: 0 })))}`,
    ...engine === 'CYCLES'
      ? [`scene.cycles.samples = ${String(Math.round(finiteNumber(render.samples ?? 128, 'samples', { min: 1, max: 16_384 })))}`]
      : [`scene.eevee.taa_render_samples = ${String(Math.round(finiteNumber(render.samples ?? 64, 'samples', { min: 1, max: 4_096 })))}`],
    '',
  ]

  objects.forEach((object, index) => {
    const type = oneOf(object.type, Object.keys(BLENDER_OBJECTS) as BlenderObjectType[], `objects[${String(index)}].type`)
    const kind = BLENDER_OBJECTS[type] ?? {}
    const name = nonEmptyString(object.name ?? `${type}-${String(index + 1)}`, `objects[${String(index)}].name`, { maxLength: 120 })
    const [x, y, z] = vec3(object.location, `objects[${String(index)}].location`)
    const [rx, ry, rz] = vec3(object.rotation, `objects[${String(index)}].rotation`)
    const [sx, sy, sz] = vec3(object.scale ?? [1, 1, 1], `objects[${String(index)}].scale`)
    lines.push(`# ── 对象 ${String(index + 1)}：${name} ──`)
    if (kind.primitive !== undefined) {
      lines.push(`bpy.ops.mesh.primitive_${kind.primitive}_add(location=(${String(x)}, ${String(y)}, ${String(z)}))`)
    } else if (type === 'text') {
      lines.push('bpy.ops.object.text_add()')
    } else if (type === 'camera') {
      lines.push('bpy.ops.object.camera_add()')
    } else {
      lines.push('bpy.ops.object.light_add()')
    }
    lines.push(`obj = bpy.context.active_object`)
    lines.push(`obj.name = ${JSON.stringify(name)}`)
    lines.push(line(`obj.location = (${String(x)}, ${String(y)}, ${String(z)})`))
    lines.push(`obj.rotation_euler = (${String(rx)}, ${String(ry)}, ${String(rz)})`)
    lines.push(`obj.scale = (${String(sx)}, ${String(sy)}, ${String(sz)})`)
    if (type === 'text') {
      // 文本内容同样经 JSON 转义：引号、反斜杠、换行都不会破坏脚本。
      lines.push(`obj.data.body = ${JSON.stringify(object.text ?? '')}`)
    }
    if (object.material !== undefined) {
      const [r, g, b, a] = object.material.color
      const roughness = object.material.roughness ?? 0.5
      lines.push(`material = bpy.data.materials.new(name=${JSON.stringify(`${name}-mat`)})`)
      lines.push('material.use_nodes = True')
      lines.push("bsdf = material.node_tree.nodes.get('Principled BSDF')")
      lines.push('if bsdf:')
      lines.push(`    bsdf.inputs['Base Color'].default_value = (${String(r)}, ${String(g)}, ${String(b)}, ${String(a)})`)
      lines.push(`    bsdf.inputs['Roughness'].default_value = ${String(roughness)}`)
      lines.push('obj.data.materials.append(material)')
    }
    lines.push('')
  })

  if (scene.camera !== undefined) {
    const [cx, cy, cz] = vec3(scene.camera.location, 'camera.location')
    const [tx, ty, tz] = vec3(scene.camera.lookAt ?? [0, 0, 0], 'camera.lookAt')
    lines.push('# ── 相机：放在指定位置并朝向目标点 ──')
    lines.push(`bpy.ops.object.camera_add(location=(${String(cx)}, ${String(cy)}, ${String(cz)}))`)
    lines.push('camera = bpy.context.active_object')
    // 用 to_track_quat 而不是依赖约束求值：脚本结束时朝向已经是确定的。
    lines.push(`direction = mathutils_target = (${String(tx)}, ${String(ty)}, ${String(tz)})`)
    lines.push('from mathutils import Vector')
    lines.push(`delta = Vector(mathutils_target) - camera.location`)
    lines.push("camera.rotation_euler = delta.to_track_quat('-Z', 'Y').to_euler()")
    lines.push('scene.camera = camera')
    lines.push('')
  }

  if (scene.light !== undefined) {
    const kind = scene.light.kind ?? 'sun'
    const energy = finiteNumber(scene.light.energy ?? 1000, 'light.energy', { min: 0, max: 1_000_000 })
    const [lx, ly, lz] = vec3(scene.light.location, 'light.location')
    lines.push('# ── 灯光 ──')
    lines.push(`bpy.ops.object.light_add(type=${JSON.stringify(kind === 'area' ? 'AREA' : 'SUN')}, location=(${String(lx)}, ${String(ly)}, ${String(lz)}))`)
    lines.push(`bpy.context.active_object.data.energy = ${String(energy)}`)
    lines.push('')
  }

  const outputBase = options.outputBase ?? '//render/frame_'
  lines.push('# ── 渲染输出 ──')
  lines.push(`scene.render.filepath = ${JSON.stringify(outputBase)}`)
  lines.push("scene.render.image_settings.file_format = 'PNG'")
  if (options.animation === true) lines.push('bpy.ops.render.render(animation=True)')
  else lines.push(`bpy.ops.render.render(write_still=True${options.frame === undefined ? '' : `, frame=${String(Math.round(options.frame))}`})`)
  return lines.join('\n') + '\n'
}

/**
 * 无界面渲染的命令参数。
 * @param scenePath - 场景脚本路径。
 * @param outputDir - 输出目录。
 * @param frame - 只渲染一帧时的帧号；省略则渲染整个动画。
 */
export function buildRenderArgs (scenePath: string, outputDir: string, frame?: number): string[] {
  const outputBase = join(outputDir, 'frame_').replace(/\\/g, '/') + '_'
  return ['-b', scenePath, '-o', outputBase, '-F', 'PNG', ...(frame === undefined ? ['-a'] : ['-f', String(Math.round(frame))])]
}

/** 探测结果。 */
export interface BlenderProbe {
  readonly available: boolean
  readonly version?: string
  readonly hint: string
}

/** 安装建议。 */
export const BLENDER_HINT = '安装 Blender（blender.org），或到「应用设置 → 环境监测」配置路径。'

/**
 * 探测本机的 Blender。
 * @param signal - 取消信号。
 */
export async function detectBlender (signal?: AbortSignal): Promise<BlenderProbe> {
  try {
    const result = await runProcess('blender', ['--version'], { ...signal === undefined ? {} : { signal }, timeoutMs: 60_000 })
    if (result.code === 0) {
      const version = (result.stdout || result.stderr).trim().split(/\r?\n/)[0] ?? ''
      return { available: true, ...version === '' ? {} : { version: version.slice(0, 120) }, hint: BLENDER_HINT }
    }
  } catch {
    // 未安装：返回不可用。
  }
  return { available: false, hint: BLENDER_HINT }
}

/**
 * 渲染用的输出基名：去掉扩展名的输入名。
 * @param path - 输入路径。
 */
export function stemOf (path: string): string {
  return basename(path, extname(path))
}
