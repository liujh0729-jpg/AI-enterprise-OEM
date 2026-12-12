// The tool catalogue: one entry per creative tool, grouped like the original
// app's editing sections (image / AI / video).
//
//   uses: 'local'   runs on the phone (sharp when present, a pure-JS PNG path
//                   as fallback): real file output, no model, no network, no cost.
//         'model'   needs a cloud model service; not wired on this host yet.
//                   The page says so plainly and offers nothing to click but back.
//         'pending' needs a local capability the runtime lacks today (ffmpeg).
//
//   accept: what the tool consumes before it can run:
//           'image' one picked picture, 'images' up to four, 'none' nothing.

/** A field the tool's form asks for. */
export const FIELD = Object.freeze({
  aspect: {
    key: 'aspect', label: { zh: '比例', en: 'Aspect' }, kind: 'select',
    options: [
      { value: 'auto', label: { zh: '不裁剪', en: 'Keep' } },
      { value: '1:1', label: { zh: '1:1 方图', en: '1:1 square' } },
      { value: '3:4', label: { zh: '3:4 竖图', en: '3:4 portrait' } },
      { value: '4:3', label: { zh: '4:3 横图', en: '4:3 landscape' } },
      { value: '9:16', label: { zh: '9:16 全屏', en: '9:16 full' } },
      { value: '16:9', label: { zh: '16:9 宽屏', en: '16:9 wide' } },
    ],
  },
  rotate: {
    key: 'rotate', label: { zh: '旋转', en: 'Rotate' }, kind: 'select',
    options: [
      { value: '0', label: { zh: '不转', en: 'None' } },
      { value: '90', label: { zh: '顺时针 90°', en: '90° CW' } },
      { value: '180', label: { zh: '180°', en: '180°' } },
      { value: '270', label: { zh: '顺时针 270°', en: '270° CW' } },
    ],
  },
  flip: {
    key: 'flip', label: { zh: '镜像', en: 'Mirror' }, kind: 'select',
    options: [
      { value: 'none', label: { zh: '不翻转', en: 'None' } },
      { value: 'h', label: { zh: '左右翻转', en: 'Left-right' } },
      { value: 'v', label: { zh: '上下翻转', en: 'Top-bottom' } },
    ],
  },
  width: { key: 'width', label: { zh: '目标宽度（可留空）', en: 'Target width (optional)' }, kind: 'number', min: 16, max: 8192 },
  height: { key: 'height', label: { zh: '目标高度（可留空）', en: 'Target height (optional)' }, kind: 'number', min: 16, max: 8192 },
  quality: { key: 'quality', label: { zh: '质量（10-100）', en: 'Quality (10-100)' }, kind: 'number', min: 10, max: 100 },
  maxKB: { key: 'maxKB', label: { zh: '体积上限 KB（可留空）', en: 'Max size KB (optional)' }, kind: 'number', min: 10, max: 5120 },
  style: {
    key: 'style', label: { zh: '风格', en: 'Style' }, kind: 'select',
    // Stable ids as values; the label is localized at render time.
    options: [
      { value: 'natural', label: { zh: '自然', en: 'Natural' } },
      { value: 'fresh', label: { zh: '清新', en: 'Fresh' } },
      { value: 'film', label: { zh: '胶片', en: 'Film' } },
      { value: 'mono', label: { zh: '黑白', en: 'Mono' } },
      { value: 'vintage', label: { zh: '复古', en: 'Vintage' } },
      { value: 'warm', label: { zh: '暖阳', en: 'Warm' } },
    ],
  },
  block: { key: 'block', label: { zh: '马赛克块大小（2-64）', en: 'Mosaic block (2-64)' }, kind: 'number', min: 2, max: 64 },
  color: {
    key: 'color', label: { zh: '背景色', en: 'Background' }, kind: 'select',
    options: [
      { value: 'white', label: { zh: '白色', en: 'White' } },
      { value: 'black', label: { zh: '黑色', en: 'Black' } },
      { value: 'blue', label: { zh: '蓝色', en: 'Blue' } },
      { value: 'red', label: { zh: '红色', en: 'Red' } },
      { value: 'gray', label: { zh: '灰色', en: 'Gray' } },
    ],
  },
  margin: { key: 'margin', label: { zh: '边框宽度（0-120）', en: 'Frame width (0-120)' }, kind: 'number', min: 0, max: 120 },
  columns: { key: 'columns', label: { zh: '列数（1-4）', en: 'Columns (1-4)' }, kind: 'number', min: 1, max: 4 },
  format: { key: 'format', label: { zh: '目标格式', en: 'Target format' }, kind: 'select', options: ['jpeg', 'png', 'webp'] },
  size: { key: 'size', label: { zh: '证件尺寸', en: 'ID size' }, kind: 'select', options: ['1寸 25×35', '2寸 35×49', '小2寸 33×48', '签证 33×48'] },
  prompt: { key: 'prompt', label: { zh: '描述', en: 'Prompt' }, kind: 'text', maxLength: 500 },
})

const F = FIELD

/**
 * @typedef {object} CreativeTool
 * @property {string} id
 * @property {{ zh: string, en: string }} title
 * @property {string} icon   an icon name from the app's set
 * @property {{ zh: string, en: string }} summary
 * @property {'image' | 'ai' | 'video'} section
 * @property {'local' | 'model' | 'pending'} uses
 * @property {'image' | 'images' | 'none'} accept
 * @property {object[]} fields
 */

/** @type {CreativeTool[]} */
export const TOOLS = [
  // ── 图片 image（全部本机可用）───────────────────────────────────────────
  { id: 'crop', title: { zh: '裁剪', en: 'Crop' }, icon: 'image', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '选一张图，按比例居中裁剪，可顺带旋转。', en: 'Pick a picture, crop it to a ratio, rotate on the way.' },
    fields: [F.aspect, F.rotate] },
  { id: 'rotate', title: { zh: '旋转翻转', en: 'Rotate & flip' }, icon: 'image', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '转 90/180/270 度，或左右、上下镜像。', en: 'Turn by 90° steps, or mirror it.' },
    fields: [F.rotate, F.flip] },
  { id: 'resize', title: { zh: '改尺寸压缩', en: 'Resize & compress' }, icon: 'image', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '改宽高、压体积，发图前压一压。', en: 'Change the size and squeeze the bytes before sharing.' },
    fields: [F.width, F.height, F.quality, F.maxKB] },
  { id: 'convert', title: { zh: '格式转换', en: 'Convert format' }, icon: 'image', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: 'PNG / JPEG / WebP 互转。', en: 'Convert between PNG, JPEG and WebP.' },
    fields: [F.format, F.quality] },
  { id: 'filter', title: { zh: '滤镜', en: 'Filter' }, icon: 'palette', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '一键换风格调色，出图保存。', en: 'One-tap style grading, saved as a file.' },
    fields: [F.style] },
  { id: 'mosaic', title: { zh: '马赛克', en: 'Mosaic' }, icon: 'gallery', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '整图打码，可调块大小。', en: 'Pixelate the picture, block size adjustable.' },
    fields: [F.block] },
  { id: 'frame', title: { zh: '边框', en: 'Frame' }, icon: 'image', section: 'image', uses: 'local', accept: 'image',
    summary: { zh: '给照片加纯色留白边框。', en: 'Add a solid margin frame around a photo.' },
    fields: [F.color, F.margin] },
  { id: 'collage', title: { zh: '拼图', en: 'Collage' }, icon: 'gallery', section: 'image', uses: 'local', accept: 'images',
    summary: { zh: '选 2-4 张图拼成一张，定列数与底色。', en: 'Join 2-4 pictures into one grid, with columns and background.' },
    fields: [F.columns, F.color] },

  // ── AI ─────────────────────────────────────────────────────────────────
  { id: 'enhance', title: { zh: '画质增强', en: 'Enhance' }, icon: 'sparkle', section: 'ai', uses: 'local', accept: 'image',
    summary: { zh: '本机算法：拉伸明暗、锐化、提饱和。', en: 'On-device: stretch tones, sharpen, lift the colors.' },
    fields: [] },
  { id: 'superres', title: { zh: '高清放大', en: 'Upscale' }, icon: 'sparkle', section: 'ai', uses: 'local', accept: 'image',
    summary: { zh: '本机算法放大 2 倍并锐化，非云端超分。', en: 'On-device 2× enlarge with sharpening, not a cloud super-res model.' },
    fields: [] },
  { id: 'cutout', title: { zh: '智能抠图', en: 'Smart cutout' }, icon: 'star', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '分离主体、导出透明背景，需模型服务。', en: 'Separate the subject onto transparency; needs a model service.' },
    fields: [] },
  { id: 'idphoto', title: { zh: '证件照', en: 'ID photo' }, icon: 'user', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '抠图 + 换底色 + 证件尺寸，需模型服务。', en: 'Cutout, background color and ID sizing; needs a model service.' },
    fields: [F.size, F.color] },
  { id: 'aierase', title: { zh: 'AI 消除', en: 'AI erase' }, icon: 'remove', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '抹掉路人杂物并补背景，需模型服务。', en: 'Remove people and clutter and fill the hole; needs a model service.' },
    fields: [] },
  { id: 'extend', title: { zh: 'AI 扩图', en: 'AI expand' }, icon: 'expand', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '向四周补画换比例，需模型服务。', en: 'Paint outward to change the ratio; needs a model service.' },
    fields: [F.aspect] },
  { id: 'bg', title: { zh: 'AI 背景', en: 'AI background' }, icon: 'image', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '生成或替换背景，需模型服务。', en: 'Generate or replace the background; needs a model service.' },
    fields: [F.prompt] },
  { id: 'create', title: { zh: 'AI 生图', en: 'AI image' }, icon: 'generate-image', section: 'ai', uses: 'model', accept: 'none',
    summary: { zh: '一句话生成一张图，需模型服务。', en: 'Generate a picture from one sentence; needs a model service.' },
    fields: [F.prompt, F.aspect] },
  { id: 'aitxt', title: { zh: 'AI 改文字', en: 'AI edit text' }, icon: 'write', section: 'ai', uses: 'model', accept: 'image',
    summary: { zh: '按一句话改图里的文字或风格，需模型服务。', en: 'Change text or style by a sentence; needs a model service.' },
    fields: [F.prompt] },

  // ── 视频 video ─────────────────────────────────────────────────────────
  { id: 't2v', title: { zh: '文字生视频', en: 'Text to video' }, icon: 'generate-video', section: 'video', uses: 'model', accept: 'none',
    summary: { zh: '一句话生成短视频，需模型服务。', en: 'Make a short clip from one sentence; needs a model service.' },
    fields: [F.prompt, F.aspect] },
  { id: 'i2v', title: { zh: '图片生视频', en: 'Image to video' }, icon: 'video', section: 'video', uses: 'model', accept: 'image',
    summary: { zh: '让一张图动起来，需模型服务。', en: 'Bring one picture to life; needs a model service.' },
    fields: [F.prompt] },
  { id: 'vcut', title: { zh: '视频裁剪', en: 'Trim video' }, icon: 'video', section: 'video', uses: 'pending', accept: 'none',
    summary: { zh: '裁时间段、转格式，等运行时带上 ffmpeg。', en: 'Trim and re-encode once the runtime ships ffmpeg.' },
    fields: [] },
]

/** The sections in display order. */
export const SECTIONS = Object.freeze([
  { id: 'image', title: { zh: '图片', en: 'Pictures' }, icon: 'image' },
  { id: 'ai', title: { zh: 'AI', en: 'AI' }, icon: 'sparkle' },
  { id: 'video', title: { zh: '视频', en: 'Video' }, icon: 'video' },
])

/** @param {string} id */
export function toolById(id) {
  return TOOLS.find((t) => t.id === id)
}
