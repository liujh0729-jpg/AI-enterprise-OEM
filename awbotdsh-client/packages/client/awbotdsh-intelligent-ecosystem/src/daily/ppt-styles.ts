/**
 * 演示文稿风格目录：从 ppt-master 的视觉风格体系提炼为可枚举的闭集。
 * 每种风格给出配色锚点与排版气质；具体版式仍由逐页大纲决定。
 */

export interface PptStyle {
  id: string
  name: string
  desc: string
  /** 主色 / 辅色 / 背景 / 正文色 / 强调色。 */
  colors: { primary: string; secondary: string; background: string; text: string; accent: string }
  /** 标题字体与正文字体（写进 theme，PowerPoint 侧可整体替换）。 */
  fonts: { heading: string; body: string }
  /** 给模型的版式气质描述。 */
  character: string
}

export const PPT_STYLES: readonly PptStyle[] = [
  {
    id: 'swiss-minimal',
    name: '瑞士极简',
    desc: '网格对齐、锐利留白、近乎零装饰',
    colors: { primary: '#111111', secondary: '#555555', background: '#FFFFFF', text: '#1A1A1A', accent: '#E0322B' },
    fonts: { heading: 'Arial', body: 'Arial' },
    character: '严格网格、大字标题、单一强调色、大量留白，不画装饰框。',
  },
  {
    id: 'soft-rounded',
    name: '柔和圆角',
    desc: '圆角卡片、轻投影、友好易读',
    colors: { primary: '#3B6EF6', secondary: '#7C8DA6', background: '#F7F8FB', text: '#1F2937', accent: '#F6A34B' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '圆角卡片承载内容组，浅灰底，强调色只用于关键数字与按钮。',
  },
  {
    id: 'glassmorphism',
    name: '玻璃拟态',
    desc: '半透明面板、渐变光、悬浮层次',
    colors: { primary: '#5B8CFF', secondary: '#9B7BFF', background: '#0E1130', text: '#F5F7FF', accent: '#4BE1C3' },
    fonts: { heading: 'Segoe UI', body: 'Segoe UI' },
    character: '深色底配半透明浅色面板，渐变光斑作背景，文字保持高对比。',
  },
  {
    id: 'dark-tech',
    name: '深色科技',
    desc: '深色画布、发光强调、几何精度',
    colors: { primary: '#00C2FF', secondary: '#7A5CFF', background: '#0B0D12', text: '#E8ECF4', accent: '#00E5A0' },
    fonts: { heading: 'Segoe UI', body: 'Segoe UI' },
    character: '深色画布，细线几何图形与发光强调色，数据页用等宽数字。',
  },
  {
    id: 'editorial',
    name: '杂志编辑',
    desc: '杂志式层级、分隔线、衬线与无衬线搭配',
    colors: { primary: '#8C1D1D', secondary: '#3D3D3D', background: '#FBF8F1', text: '#222222', accent: '#B7791F' },
    fonts: { heading: 'Georgia', body: 'Microsoft YaHei' },
    character: '标题用衬线大字，正文小字号分栏，细线分隔，页码与眉题齐全。',
  },
  {
    id: 'blueprint',
    name: '蓝图工程',
    desc: '深色纸面上的工程线稿、标注、等轴测',
    colors: { primary: '#9CC9FF', secondary: '#4A7EC2', background: '#0F1E33', text: '#E3EEFF', accent: '#FFD166' },
    fonts: { heading: 'Consolas', body: 'Microsoft YaHei' },
    character: '深蓝底、细白线框、标注与尺寸线，适合方案与技术架构页。',
  },
  {
    id: 'ink-wash',
    name: '水墨中式',
    desc: '留白、淡墨层次、印章式强调',
    colors: { primary: '#2B2B2B', secondary: '#6B6B6B', background: '#F5F1E8', text: '#1E1E1E', accent: '#A63B2A' },
    fonts: { heading: 'KaiTi', body: 'Microsoft YaHei' },
    character: '大量留白，淡墨晕染作背景，标题用楷体，红色印章作强调。',
  },
  {
    id: 'data-journalism',
    name: '数据新闻',
    desc: '多栏微图表、侧栏、来源行、信息密集',
    colors: { primary: '#D94F2B', secondary: '#3E6B8C', background: '#FFFFFF', text: '#1B1B1B', accent: '#2F9E44' },
    fonts: { heading: 'Arial', body: 'Microsoft YaHei' },
    character: '一页多图多栏，图表配来源行，标题即结论，重点数字放大。',
  },
  {
    id: 'midnight-business',
    name: '午夜商务',
    desc: '深蓝底、冰蓝辅色、白色标题，适合汇报与金融',
    colors: { primary: '#1E2761', secondary: '#CADCFC', background: '#0F1535', text: '#FFFFFF', accent: '#7FA7FF' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '深蓝基调，白色大标题，冰蓝作数据强调；克制的细线与大量留白。',
  },
  {
    id: 'tech-space',
    name: '科技深空',
    desc: '近黑画布、深灰面板、亮蓝强调',
    colors: { primary: '#58A6FF', secondary: '#8B949E', background: '#0D1117', text: '#F0F6FC', accent: '#3FB950' },
    fonts: { heading: 'Segoe UI', body: 'Segoe UI' },
    character: '深空底色、面板分层、蓝色强调；代码与数据用等宽字体。',
  },
  {
    id: 'coral-vitality',
    name: '珊瑚活力',
    desc: '珊瑚红 + 金黄 + 深蓝，适合创意与营销',
    colors: { primary: '#F96167', secondary: '#F9E795', background: '#FFF9F0', text: '#2F3C7E', accent: '#2F3C7E' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '暖色底、珊瑚红标题、金黄点缀；图形活泼但文字保持深蓝高对比。',
  },
  {
    id: 'ocean-calm',
    name: '海洋渐变',
    desc: '深蓝到青蓝渐变，适合医疗与健康',
    colors: { primary: '#065A82', secondary: '#1C7293', background: '#F2F8FB', text: '#21295C', accent: '#00A6A6' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '海洋蓝渐变作背景块，白底卡片承载内容，青绿只标关键数据。',
  },
  {
    id: 'charcoal-minimal',
    name: '炭灰极简',
    desc: '炭灰 + 米白 + 黑，克制的高级感',
    colors: { primary: '#36454F', secondary: '#8A8F94', background: '#F7F7F5', text: '#212121', accent: '#212121' },
    fonts: { heading: 'Georgia', body: 'Microsoft YaHei' },
    character: '近乎无色的版面，靠字重、字号与留白建立层级；强调仅用黑色。',
  },
  {
    id: 'sage-calm',
    name: '鼠尾草静',
    desc: '鼠尾草绿、桉树绿、石板灰，适合健康与生活',
    colors: { primary: '#84B59F', secondary: '#69A297', background: '#F6F8F6', text: '#1F2D2A', accent: '#50808E' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '低饱和绿色分层，圆角卡片，石板灰作正文；安静、留白充足。',
  },
  {
    id: 'mbe-illustration',
    name: 'MBE 插画',
    desc: '纯白底、黑色描边、明黄/亮紫/正红',
    colors: { primary: '#FFD600', secondary: '#9C27B0', background: '#FFFFFF', text: '#111111', accent: '#F44336' },
    fonts: { heading: 'Microsoft YaHei', body: 'Microsoft YaHei' },
    character: '白底粗黑描边、圆润几何色块、明黄为主色；适合校园与年轻向内容。',
  },
]

export function pptStyleOf(id: unknown, custom: readonly PptStyle[] = []): PptStyle {
  const found = [...custom, ...PPT_STYLES].find(style => style.id === id)
  return found ?? PPT_STYLES[0] as PptStyle
}

/** 自定义风格的 id 前缀：内置风格永远不带这个前缀。 */
export const CUSTOM_STYLE_PREFIX = 'custom-'

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function hex(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && HEX_COLOR.test(raw.trim()) ? raw.trim().toUpperCase() : fallback
}

function fontName(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 80) : fallback
}

/**
 * 归一化一条自定义风格：id 必须以 custom- 开头，颜色必须是 #RRGGBB，缺省取默认风格补全。
 * @param raw - 未知输入。
 * @returns 合法风格，或 null。
 */
export function customStyleOf(raw: unknown): PptStyle | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim().toLowerCase() : ''
  if (!/^custom-[a-z0-9-]{1,60}$/.test(id)) return null
  const base = PPT_STYLES[0] as PptStyle
  const colors = row.colors && typeof row.colors === 'object' && !Array.isArray(row.colors) ? row.colors as Record<string, unknown> : {}
  const fonts = row.fonts && typeof row.fonts === 'object' && !Array.isArray(row.fonts) ? row.fonts as Record<string, unknown> : {}
  return {
    id,
    name: (typeof row.name === 'string' && row.name.trim() ? row.name.trim() : '自定义风格').slice(0, 80),
    desc: (typeof row.desc === 'string' ? row.desc.trim() : '').slice(0, 200),
    colors: {
      primary: hex(colors.primary, base.colors.primary),
      secondary: hex(colors.secondary, base.colors.secondary),
      background: hex(colors.background, base.colors.background),
      text: hex(colors.text, base.colors.text),
      accent: hex(colors.accent, base.colors.accent),
    },
    fonts: {
      heading: fontName(fonts.heading, base.fonts.heading),
      body: fontName(fonts.body, base.fonts.body),
    },
    character: (typeof row.character === 'string' ? row.character.trim() : '').slice(0, 500),
  }
}
