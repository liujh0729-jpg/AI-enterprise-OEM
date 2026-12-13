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
]

export function pptStyleOf(id: unknown): PptStyle {
  const found = PPT_STYLES.find(style => style.id === id)
  return found ?? PPT_STYLES[0] as PptStyle
}
