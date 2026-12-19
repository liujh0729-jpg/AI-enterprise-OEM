/** Blender 适配器：脚本生成是纯函数，用户文本必须被转义。 */
import { describe, expect, it } from 'vitest'
import { buildRenderArgs, buildSceneScript, BLENDER_HINT, detectBlender, type BlenderScene } from '../src/harness/adapters/blender.ts'

const scene: BlenderScene = {
  objects: [
    { type: 'cube', name: 'Box', location: [1, 2, 3], material: { color: [1, 0, 0, 1], roughness: 0.2 } },
    { type: 'text', name: 'Title', text: 'He said "hi"\nand left \\ fast' },
  ],
  camera: { location: [7, -7, 5], lookAt: [0, 0, 1] },
  light: { kind: 'area', energy: 500, location: [2, 2, 4] },
  render: { engine: 'CYCLES', resolution: [1280, 720], fps: 30, frameStart: 1, frameEnd: 60, samples: 64 },
}

describe('buildSceneScript', () => {
  it('emits deterministic bpy code with objects, materials and render settings', () => {
    const first = buildSceneScript(scene)
    const second = buildSceneScript(scene)
    expect(first).toBe(second)
    expect(first).toContain("bpy.ops.mesh.primitive_cube_add(location=(1, 2, 3))")
    expect(first).toContain("bsdf.inputs['Base Color'].default_value = (1, 0, 0, 1)")
    expect(first).toContain("scene.render.engine = \"CYCLES\"")
    expect(first).toContain('scene.render.resolution_x = 1280')
    expect(first).toContain('scene.cycles.samples = 64')
    expect(first).toContain('scene.camera = camera')
  })

  it('escapes text so quotes, backslashes and newlines cannot break the script', () => {
    const script = buildSceneScript(scene)
    expect(script).toContain('obj.data.body = "He said \\"hi\\"\\nand left \\\\ fast"')
  })

  it('refuses malformed objects readably', () => {
    expect(() => buildSceneScript({ objects: [{ type: 'torus' as never }] })).toThrow(/objects\[0\]\.type/)
    expect(() => buildSceneScript({ objects: [{ type: 'cube', location: [1, 2] as never }] })).toThrow(/\[x, y, z\]/)
  })

  it('renders animation vs one frame differently', () => {
    expect(buildSceneScript(scene, { animation: true })).toContain('bpy.ops.render.render(animation=True)')
    expect(buildSceneScript(scene, { frame: 12 })).toContain('bpy.ops.render.render(write_still=True, frame=12)')
  })
})

describe('buildRenderArgs', () => {
  it('uses -f for one frame and -a for animation', () => {
    const single = buildRenderArgs('out/scene.py', 'out/renders', 5)
    expect(single.slice(0, 2)).toEqual(['-b', 'out/scene.py'])
    expect(single).toContain('-f')
    expect(single[single.length - 1]).toBe('5')
    expect(buildRenderArgs('out/scene.py', 'out/renders').at(-1)).toBe('-a')
  })
})

describe('detectBlender', () => {
  it('reports a boolean with the install hint', async () => {
    const probe = await detectBlender()
    expect(typeof probe.available).toBe('boolean')
    expect(probe.hint).toBe(BLENDER_HINT)
  })
})
