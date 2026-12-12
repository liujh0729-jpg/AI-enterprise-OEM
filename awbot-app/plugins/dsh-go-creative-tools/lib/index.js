// dsh-go-creative-tools: a creative-tools hub in dsh-go.
//
//   创作工具 (empty-state card) → this plugin's list panel
//   list → one tool's page: pick picture(s) → set options → run → a real file
//
// Local tools run on the picked bytes: sharp when the host has it (the phone
// runtime does), a pure-JS PNG path otherwise. Output files land in the
// engine's workspace under `creative-out/`, and the result card shows the
// saved path. Model-backed tools are not wired on this host yet: their pages
// say so plainly, offer nothing to click but back, and charge nothing.

import { readFile, stat } from 'node:fs/promises'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { TOOLS, toolById } from './catalog.js'
import { runTool, say } from './run.js'
import { toolView, toolsView } from './view.js'

export const name = 'dsh-go-creative-tools'
export const inject = ['tools']

/** Same ceiling the bridge puts on one picked file. */
const MAX_FILE_BYTES = 8 * 1024 * 1024

export function apply(ctx) {
  const listState = { last: null }
  // The last picture(s) chosen in a panel, kept as byte copies so the
  // model-facing tool can act on the same image without another picker trip.
  const lastPick = { files: [] }

  ctx.inject(['dshGo'], (ctx) => {
    // The tool page shows the one opened last; a row sets it, then opens the page.
    let current = 'crop'
    const toolState = new Map()

    const stateOf = (id) => {
      if (!toolState.has(id)) toolState.set(id, { tool: id, data: {}, files: [], result: null })
      return toolState.get(id)
    }

    ctx.dshGo.panel('creative-hub', {
      view: (_scope, caps) => toolsView(listState, caps),
      actions: {
        open: (_scope, event) => {
          if (toolById(String(event.value?.tool ?? ''))) current = String(event.value.tool)
          return { open: 'panel:creative-tool' }
        },
      },
    })

    ctx.dshGo.panel('creative-tool', {
      view: (_scope, caps) => toolView(stateOf(current), caps),
      data: (_scope, emit) => {
        emit(stateOf(current).data)
        return () => {}
      },
      actions: {
        back: () => ({ open: 'panel:creative-hub' }),
        // The tap opens the system picker; its result arrives as `picked`.
        pick: () => {
          const tool = toolById(current)
          if (!tool || tool.accept === 'none') return undefined
          return { type: 'pickImage', action: 'picked', maxFiles: tool.accept === 'images' ? 4 : 1 }
        },
        picked: (scope, event) => {
          const st = stateOf(current)
          if (event.value?.status === 'cancelled') return { refresh: true }
          if (event.value?.status !== 'selected') {
            st.result = { kind: 'error', message: say(scope.locale, '没能读到选中的图片，再试一次。', 'The picked picture could not be read; try again.') }
            return { refresh: true }
          }
          const files = []
          for (const file of event.value.files ?? []) {
            try { files.push({ name: String(file.name ?? 'picture'), bytes: ctx.dshGo.readPickedFile(file.handle) }) } catch { /* one bad handle must not sink the batch */ }
          }
          if (files.length === 0) {
            st.result = { kind: 'error', message: say(scope.locale, '没能读到选中的图片，再试一次。', 'The picked picture could not be read; try again.') }
            return { refresh: true }
          }
          st.files = files
          lastPick.files = files
          st.result = { kind: 'info', message: say(scope.locale, `已选择 ${files.length} 张图片，设置好参数后点开始。`, `${files.length} picture(s) ready; set the options and press Start.`) }
          return { refresh: true }
        },
        run: async (scope, event) => {
          const st = stateOf(current)
          const values = Object.fromEntries(
            Object.entries(event.value?.values ?? {}).map(([k, v]) => [k.replace(/^data\./, ''), v]),
          )
          st.data = { ...st.data, ...values }
          const tool = toolById(current)
          if (!tool) return { refresh: true }
          if (tool.uses !== 'local') {
            st.result = { kind: 'info', message: say(scope.locale, '这个工具需要模型服务，本主机还没接通，不会扣费。', 'This tool needs a model service; not connected on this host, and nothing is charged.') }
            return { refresh: true }
          }
          st.result = await runTool(tool, st.files, st.data, scope.locale)
          if (st.result?.preview) listState.last = st.result.preview
          return { refresh: true }
        },
        copyPath: (scope) => {
          const saved = stateOf(current).result?.saved
          if (!saved) return { toast: say(scope.locale, '还没有可复制的结果', 'Nothing to copy yet') }
          return { copy: saved, toast: say(scope.locale, '已复制保存路径', 'Saved path copied') }
        },
      },
    })
  })

  // The model-facing tool: the model names a tool (and optionally a file path
  // the person shared in chat), the plugin runs the same local pipeline and
  // answers with the saved output path.
  ctx.tools.register(defineTool({
    name: 'creative_tool',
    description:
      'Run a creative picture tool on a file the user can reach, or on the picture they last picked in the Creative tools panel. ' +
      'Local tools (crop, rotate, resize, convert, filter, mosaic, frame, collage, enhance, superres) process the bytes and save the ' +
      'output under the workspace creative-out/ directory; the result message carries that path. Model-backed tools answer honestly that they are not connected yet.',
    parameters: {
      tool: { type: 'string', required: true, description: 'Tool id, e.g. crop, resize, filter, mosaic.', enum: TOOLS.map((t) => t.id) },
      path: { type: 'string', description: 'Path of the source picture on this host; defaults to the picture last picked in the panel.' },
      aspect: { type: 'string', description: 'Target aspect for crop, e.g. 1:1, 3:4, 16:9.' },
      rotate: { type: 'integer', description: 'Quarter-turn for crop/rotate, degrees.' },
      width: { type: 'integer', description: 'Target width for resize/superres.' },
      height: { type: 'integer', description: 'Target height for resize.' },
      quality: { type: 'integer', description: 'Encoder quality 10-100.' },
      maxKB: { type: 'integer', description: 'Target byte size for resize, in KB.' },
      style: { type: 'string', description: 'Filter style id.' },
      block: { type: 'integer', description: 'Mosaic block size.' },
      color: { type: 'string', description: 'Background color name for frame/collage.' },
      columns: { type: 'integer', description: 'Collage columns 1-4.' },
      format: { type: 'string', description: 'Target format for convert: jpeg, png or webp.' },
      language: { type: 'string', enum: ['zh', 'en'], description: "Language of the user's message. Default zh." },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tool: { type: 'string', required: true },
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          saved: { type: 'string', description: 'Absolute path of the output file, when one was written.' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    timeoutMs: 15000,
    isConcurrencySafe: () => true,
    execute: async (args) => {
      const tool = toolById(args.tool)
      if (!tool) return { tool: String(args.tool), ok: false, message: `unknown tool ${args.tool}` }
      if (tool.uses !== 'local') {
        return { tool: tool.id, ok: false, message: say(args.language, `${tool.id} 需要模型服务，本主机未接通，不会扣费。`, `${tool.id} needs a model service; not connected on this host, nothing charged.`) }
      }
      let files = null
      if (args.path) {
        const loaded = await loadSource(String(args.path))
        if (typeof loaded === 'string') return { tool: tool.id, ok: false, message: loaded }
        files = [{ name: String(args.path).split(/[\\/]/).pop() ?? 'picture', bytes: loaded }]
      } else if (tool.id !== 'collage' && lastPick.files.length) {
        files = lastPick.files.slice(0, 1)
      } else if (tool.id === 'collage' && lastPick.files.length >= 2) {
        files = lastPick.files
      }
      if (!files) {
        return { tool: tool.id, ok: false, message: say(args.language, '没有可处理的图片：给一个 path，或先在创作工具面板里选图。', 'No picture to work on: pass a path, or pick one in the Creative tools panel first.') }
      }
      const data = { aspect: args.aspect, rotate: args.rotate, width: args.width, height: args.height, quality: args.quality, maxKB: args.maxKB, style: args.style, block: args.block, color: args.color, columns: args.columns, format: args.format }
      const result = await runTool(tool, files, data, args.language ?? 'zh')
      const ok = result?.kind === 'file'
      const message = ok && result.saved ? `${result.message ?? 'done'} → ${result.saved}` : result?.message ?? 'done'
      return ok ? { tool: tool.id, ok: true, message, saved: result.saved } : { tool: tool.id, ok: false, message }
    },
  }))
}

/** Read a source picture by path, with the same ceilings the picker uses. */
async function loadSource(path) {
  try {
    const info = await stat(path)
    if (!info.isFile()) return 'path is not a file'
    if (info.size > MAX_FILE_BYTES) return `file is larger than ${Math.floor(MAX_FILE_BYTES / (1024 * 1024))} MiB`
    return await readFile(path)
  } catch (error) {
    return `cannot read ${path}: ${error?.code ?? error?.message ?? error}`
  }
}
