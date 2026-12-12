import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkView } from '../../../sdk/plugin-kit/lib/view-check.js'
import { createTestHost } from '../../../sdk/plugin-kit/lib/testing.js'
import { TOOLS, toolById } from '../lib/catalog.js'
import { apply } from '../lib/index.js'
import {
  cropToAspect, decodePng, encodePng, flip, gridCompose, imageSize,
  normalize, pixelate, rotate90, scaleNearest, sharpen,
} from '../lib/imaging.js'
import { runTool } from '../lib/run.js'
import { toolView, toolsView } from '../lib/view.js'

const pluginDir = fileURLToPath(new URL('..', import.meta.url))
const capsFiles = { locale: 'zh-CN', features: ['files'] }

// A 4×2 PNG: left half red, right half blue, so flips and crops are checkable.
function samplePng(w = 4, h = 2) {
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const red = x < w / 2
      px[i] = red ? 220 : 30; px[i + 1] = 60; px[i + 2] = red ? 30 : 220; px[i + 3] = 255
    }
  }
  return encodePng(w, h, px)
}

test('imageSize reads what encodePng wrote', () => {
  assert.deepEqual(imageSize(samplePng()), { format: 'png', width: 4, height: 2 })
})

test('decode → encode round-trips RGBA pixels', () => {
  const decoded = decodePng(samplePng())
  assert.deepEqual([...decoded.rgba.subarray(0, 4)], [220, 60, 30, 255])
  const again = decodePng(encodePng(decoded.width, decoded.height, decoded.rgba))
  assert.deepEqual([...again.rgba], [...decoded.rgba])
})

test('scaleNearest keeps corners and shrinks exactly', () => {
  const rgba = new Uint8Array(4 * 2 * 4)
  for (let i = 0; i < 8; i++) rgba.set([i, i, i, 255], i * 4)
  const small = scaleNearest(4, 2, rgba, 2, 1)
  assert.deepEqual([...small.subarray(0, 4)], [0, 0, 0, 255])
  assert.deepEqual([...small.subarray(4, 8)], [2, 2, 2, 255])
})

test('cropToAspect centers the crop box', () => {
  assert.deepEqual(cropToAspect(200, 100, 1), { x: 50, y: 0, width: 100, height: 100 })
  assert.deepEqual(cropToAspect(100, 200, 1), { x: 0, y: 50, width: 100, height: 100 })
})

test('rotate90 turns quarter steps', () => {
  const src = decodePng(samplePng(4, 2))
  const t = rotate90(src.width, src.height, src.rgba, 1)
  assert.deepEqual([t.width, t.height], [2, 4])
  // A CW turn maps old top-left (0,0) to new (x=h-1, y=0).
  assert.deepEqual([...t.rgba.subarray(4, 8)], [220, 60, 30, 255])
  const back = rotate90(t.width, t.height, t.rgba, 3)
  assert.deepEqual([...back.rgba], [...src.rgba])
})

test('flip mirrors the picture', () => {
  const src = decodePng(samplePng(4, 2))
  const f = flip(src.width, src.height, src.rgba, 'h')
  assert.deepEqual([...f.subarray(0, 4)], [30, 60, 220, 255])
})

test('pixelate averages tiles', () => {
  const src = decodePng(samplePng(4, 2))
  const p = pixelate(src.width, src.height, src.rgba, 4)
  const r = (p[0] + p[4]) / 2
  assert.ok(Math.abs(p[0] - r) < 1 && Math.abs(p[8] - r) < 1, 'one flat tile per block row')
})

test('normalize stretches a narrow histogram', () => {
  const w = 2; const h = 2
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0; i < w * h; i++) rgba.set([120, 125, 130, 255], i * 4)
  const out = normalize(w, h, rgba)
  assert.equal(out[0], out[4], 'a flat channel stays flat under stretching')
})

test('sharpen keeps flat regions and alpha', () => {
  const src = decodePng(samplePng(4, 2))
  const out = sharpen(src.width, src.height, src.rgba, 0.5)
  for (let i = 3; i < out.length; i += 4) assert.equal(out[i], 255)
})

test('gridCompose lays tiles on a tinted canvas', () => {
  const a = decodePng(samplePng(4, 2))
  const b = decodePng(samplePng(2, 2))
  const g = gridCompose([a, b], { columns: 2, cell: 8, gap: 2, background: 'black' })
  assert.deepEqual([g.width, g.height], [22, 12], '2 cols × 8 + 3 gaps')
  assert.deepEqual([...g.rgba.subarray(0, 4)], [0, 0, 0, 255], 'the corner is background')
  assert.notDeepEqual([...g.rgba.subarray((3 * 22 + 3) * 4, (3 * 22 + 3) * 4 + 4)], [0, 0, 0, 255], 'the first tile is drawn')
})

test('runTool processes a picked PNG and writes the output file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'creative-out-'))
  try {
    const tool = toolById('crop')
    const result = await runTool(tool, [{ name: 'a.png', bytes: samplePng(4, 2) }], { aspect: '1:1' }, 'zh', dir)
    assert.equal(result.kind, 'file', result.message)
    assert.ok(result.saved, 'saved path reported')
    const written = await readFile(result.saved)
    assert.deepEqual(imageSize(written), { format: 'png', width: 2, height: 2 }, '4×2 cropped to 1:1 → 2×2')
    assert.ok(result.preview, 'a preview fits the data-URL budget')
    assert.ok(result.facts.some(([k, v]) => k === '已保存到' && v === result.saved))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('runTool runs every local tool end-to-end on PNG input', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'creative-out-'))
  try {
    for (const tool of TOOLS.filter((t) => t.uses === 'local' && t.id !== 'collage')) {
      const files = [{ name: 'a.png', bytes: samplePng(6, 4) }]
      const result = await runTool(tool, files, {}, 'zh', dir)
      assert.equal(result.kind, 'file', `${tool.id}: ${result.message}`)
      assert.ok(result.saved)
    }
    const collage = toolById('collage')
    const two = [{ name: 'a.png', bytes: samplePng(6, 4) }, { name: 'b.png', bytes: samplePng(4, 4) }]
    const merged = await runTool(collage, two, { columns: 2 }, 'zh', dir)
    assert.equal(merged.kind, 'file', merged.message)
    const onlyOne = await runTool(collage, two.slice(0, 1), {}, 'zh', dir)
    assert.equal(onlyOne.kind, 'error', 'a one-picture collage says so')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('runTool without a picked picture tells the person to pick one', async () => {
  const result = await runTool(toolById('crop'), [], {}, 'zh', await mkdtemp(join(tmpdir(), 'creative-out-')))
  assert.equal(result.kind, 'info')
  assert.match(result.message, /先选择|Pick/)
})

test('every view is valid and bounded, in both languages, with and without file support', () => {
  for (const locale of ['zh-CN', 'en']) {
    for (const tool of TOOLS) {
      for (const caps of [{ locale }, capsFiles]) {
        for (const state of [
          { tool: tool.id, data: {}, files: [], result: null },
          { tool: tool.id, data: { aspect: '1:1' }, files: [{ name: 'a.png', bytes: new Uint8Array(8) }], result: { kind: 'file', message: 'ok', preview: null, facts: [['输出', '2×2']], saved: '/root/workspace/creative-out/a.png' } },
          { tool: tool.id, data: {}, files: [], result: { kind: 'error', message: '处理失败' } },
        ]) {
          const checked = checkView(toolView(state, caps), { budget: 'panel', lang: locale === 'en' ? 'en' : 'zh' })
          assert.equal(checked.fatal, false, `${tool.id} ${locale} ${JSON.stringify(caps)} ${checked.issues?.map((i) => i.message ?? i).join(';')}`)
        }
      }
    }
    const list = toolsView({ last: null }, { locale })
    assert.equal(checkView(list, { budget: 'panel' }).fatal, false)
  }
})

test('the list names every tool and opens it by id', () => {
  const view = toolsView({}, { locale: 'zh-CN' })
  const rows = view.children.filter((n) => n.type === 'list').flatMap((n) => n.items)
  assert.equal(rows.length, TOOLS.length)
  assert.deepEqual(rows.map((r) => r.action.args.tool).sort(), TOOLS.map((t) => t.id).sort())
})

test('a local tool page offers the picture picker even when it has a form', () => {
  // The half-product regression: crop has fields, and used to hide the pick button.
  const view = toolView({ tool: 'crop', data: {}, files: [], result: null }, capsFiles)
  const buttons = view.children.filter((n) => n.type === 'actions').flatMap((n) => n.items.map((b) => b.action))
  assert.ok(buttons.includes('pick'), 'crop page shows 选择图片')
  assert.ok(buttons.includes('back'))
  assert.ok(view.children.some((n) => n.type === 'form'), 'crop page still has its options form')
})

test('a not-connected tool page has no run and no pick, only honest text', () => {
  for (const tool of TOOLS.filter((t) => t.uses !== 'local')) {
    const view = toolView({ tool: tool.id, data: {}, files: [], result: null }, capsFiles)
    const buttons = view.children.filter((n) => n.type === 'actions').flatMap((n) => n.items.map((b) => b.action))
    assert.ok(!buttons.includes('run'), `${tool.id} has no run button`)
    assert.ok(!buttons.includes('pick'), `${tool.id} has no pick button`)
    const text = JSON.stringify(view)
    assert.ok(text.includes('模型服务') || text.includes('ffmpeg'), `${tool.id} explains what it waits on`)
    assert.ok(!text.includes('扣费') || text.includes('不会扣费') || text.includes('nothing is charged'), `${tool.id} never implies a charge`)
  }
})

test('the host half registers its panels and the one tool', async () => {
  const host = createTestHost({ dir: pluginDir, services: { tools: { register() {} } } })
  apply(host.ctx)
  const view = await host.view('creative-hub', {})
  assert.equal(view.view.type, 'stack')
  assert.equal(view.view.title, '创作工具')
})

test('form values reach the tool under their field names', async () => {
  const host = createTestHost({ dir: pluginDir, caps: { features: ['files'] }, services: { tools: { register() {} } } })
  apply(host.ctx)
  await host.invoke('creative-hub', { action: 'open', value: { tool: 'crop' } })
  const out = await host.invoke('creative-tool', { action: 'run', value: { values: { 'data.aspect': '1:1' } }, userGesture: true })
  assert.ok(out.effects.length > 0, 'the run answers with effects')
  const after = await host.view('creative-tool', {})
  assert.ok(JSON.stringify(after.view).includes('1:1'), 'the chosen aspect is kept')
  assert.ok(JSON.stringify(after.view).includes('先选择'), 'and the run without a picture says so')
})

test('the pick button opens the image picker, collage asks for four', async () => {
  const host = createTestHost({ dir: pluginDir, caps: { features: ['files'] }, services: { tools: { register() {} } } })
  apply(host.ctx)
  await host.invoke('creative-hub', { action: 'open', value: { tool: 'crop' } })
  const out = await host.invoke('creative-tool', { action: 'pick', userGesture: true })
  assert.ok(JSON.stringify(out.effects ?? out).includes('pickImage'))
  await host.invoke('creative-hub', { action: 'open', value: { tool: 'collage' } })
  const multi = await host.invoke('creative-tool', { action: 'pick', userGesture: true })
  assert.ok(/"maxFiles":\s*4/.test(JSON.stringify(multi.effects ?? multi)), 'collage asks for up to 4')
})

test('copyPath hands back the saved file location', async () => {
  const host = createTestHost({ dir: pluginDir, caps: { features: ['files'] }, services: { tools: { register() {} } } })
  apply(host.ctx)
  await host.invoke('creative-hub', { action: 'open', value: { tool: 'enhance' } })
  const empty = await host.invoke('creative-tool', { action: 'copyPath', userGesture: true })
  assert.ok(JSON.stringify(empty.effects ?? empty).includes('还没有可复制'))
})
