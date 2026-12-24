/**
 * 时尚趋势分析 AI 研判的提示词：按 StyleWork 的时尚情报 / 趋势企划 / 陈列模块提炼。
 * 只描述业务任务与输出结构，不引入 StyleWork 的账号、外部服务或内部实现词汇。
 */

export const COMMON_RULES = [
  '你是一名服装行业的时尚趋势分析师，服务对象是设计师与商品企划。',
  '只依据用户提供的数据与检索到的来源作答，缺失的数据要明确写「暂无数据」，绝不编造数字、品牌、链接或图片来源。',
  '输出使用 Markdown，中文作答；每条结论尽量给出数据或来源依据。',
  '不要输出与任务无关的寒暄，不要承诺你无法执行的操作。',
].join('\n')

export function researchSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：趋势调研。基于给定主题与公开来源摘要，写一份可直接用于选题会的趋势调研简报，包含：',
    '1. 趋势方向（3–5 条）：每条写清方向名称、观察到的证据（引用来源标题/链接）、代表品类或元素、结论。',
    '2. 关键元素：色彩、面料、廓形、图案/工艺（没有数据的方向写「暂无数据」）。',
    '3. 机会与行动建议：哪些方向值得优先做、依据是什么。',
    '4. 参考来源清单：逐条列出使用到的来源标题与链接。',
  ].join('\n')
}

export function researchUser(input: {
  topic: string
  notes: string
  sources: Array<{ title: string; url: string; snippet: string }>
}): string {
  const lines = ['## 调研主题', input.topic, '']
  if (input.notes.trim()) {
    lines.push('## 用户补充资料', input.notes.trim(), '')
  }
  if (input.sources.length) {
    lines.push('## 公开来源摘要')
    input.sources.forEach((source, index) => {
      lines.push(`${index + 1}. **${source.title || source.url}**`, `   - 链接：${source.url}`, source.snippet ? `   - 摘要：${source.snippet}` : '')
    })
  } else {
    lines.push('## 公开来源摘要', '（本次没有获取到公开来源：只能基于用户补充资料与常识性行业理解作答，并在结果里说明。）')
  }
  return lines.join('\n')
}

export function visionSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：时尚视觉分析。从图片（或文字描述）里提取可见的风格特征，只描述看得见的证据；成分不可见时使用「羊毛感」「皮质感」这类外观词。',
    '维度包括：品类（category）、廓形（silhouette）、面料/材质（fabric）、图案（pattern）、工艺/细节（craft，含领型、门襟、袖型等）、色彩（colors，尽量给 hex 或色名）、衣长（length）、风格（style）。',
    '最后给出 3–5 条示例搜索短语（用于到电商/社交平台检索相似款）。',
    '若输入是文字描述，同样按维度整理，无法判断的维度写「未判断」。',
  ].join('\n')
}

export function visionUser(input: { description: string; imageUrls: string[]; productBrief: string }): string {
  const lines = ['请分析以下时尚单品：', '']
  if (input.description.trim()) lines.push('## 文字描述', input.description.trim(), '')
  if (input.productBrief) lines.push('## 商品行信息', input.productBrief, '')
  if (input.imageUrls.length) {
    lines.push(`## 参考图片（${input.imageUrls.length} 张）`, ...input.imageUrls.map(url => `- ${url}`))
  } else {
    lines.push('## 参考图片', '（本次未提供图片：只按文字描述/商品行信息分析。）')
  }
  return lines.join('\n')
}

export function brandSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：品牌分析（面向 ODM/买手合作口径）。按以下固定结构输出：',
    '## 1. 品牌概览',
    '## 2. 产品与内容信号',
    '### 2.1 官网与目录',
    '### 2.2 视频与社媒',
    '## 3. 平台观察',
    '（Pinterest / YouTube / X·Twitter / TikTok；没有数据时写「暂无数据」并说明原因）',
    '## 4. ODM 合作策略',
    '### 4.1 趋势判断与设计方向',
    '### 4.2 推款方向',
    '### 4.3 后续补齐',
  ].join('\n')
}

export function brandUser(input: { brand: string; shop: string; statsText: string; pageText: string; pageReason: string }): string {
  const lines = ['## 品牌 / 店铺', `品牌：${input.brand || '未填写'}`, `店铺：${input.shop || '未填写'}`, '']
  lines.push('## 已采商品统计', input.statsText, '')
  if (input.pageText) {
    lines.push('## 品牌官网/公开页文本（截断）', input.pageText, '')
  } else if (input.pageReason) {
    lines.push('## 品牌官网/公开页', `未能读取：${input.pageReason}（只能基于已采商品统计作答）`, '')
  }
  return lines.join('\n')
}

export const REPORT_DIMENSIONS = [
  'Item',
  'Silhouette',
  'Fabric Category',
  'Fabric Appearance',
  'Pattern',
  'Color',
  'Design Details',
  'Fabric Performance',
  'Source Report Link',
] as const

export const REPORT_CATEGORIES = [
  'Color Report',
  'Garment Trend Report',
  'Fabric Trend Report',
  'Multi-Topic Trend Report',
] as const

export function reportAnalysisSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：趋势报告解析。从用户粘贴的趋势报告原文中提取以下 9 个设计维度：',
    'Item、Silhouette、Fabric Category、Fabric Appearance、Pattern、Color（含 WGSN 色名与色彩角色）、Design Details、Fabric Performance、Source Report Link。',
    '',
    '输出结构固定为：',
    '## Report Content（按维度列出提取结果，每个结论后附原报告出处：页/幻灯片/单元格/标题层级）',
    '## Common Trend Themes（至少两份报告或两个段落支持、反复出现的主题；只有一份资料时如实写「仅一份资料，无法比较」）',
    '## Report Classification（表格：Report Type / Evidence / Notes，Report Type 取 Color Report / Garment Trend Report / Fabric Trend Report / Multi-Topic Trend Report 之一）',
    '',
    '原文没有提到的维度写「原文未提及」，不要编造。',
  ].join('\n')
}

export function reportCompareSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：趋势数据对比。只比较三类指标：色彩、单品、廓形。',
    '对比两侧：A = 已采商品（用户本机采集/导入的商品数据），B = 趋势报告/秀场资料文本。',
    '只列两侧共同出现的内容，并分别列出仅 A 有、仅 B 有的内容。',
    '',
    '输出结构固定为：',
    '## 共同内容总结（先汇总：共同色彩、共同单品、共同廓形；并给出 A 商品数、B 资料数）',
    '## 来源明细（A 的来源为已采商品集合；B 的来源为报告/秀场资料，逐条列出用到的原句）',
    '',
    '没有共同项时如实写「暂无共同项」，不要放宽标准（同义词可以归并，但必须注明归并依据）。',
  ].join('\n')
}

export function reportCompareUser(input: { productsText: string; reportText: string }): string {
  return [
    '## A：已采商品指标',
    input.productsText || '（没有已采商品）',
    '',
    '## B：趋势报告 / 秀场资料文本',
    input.reportText.trim() || '（没有提供报告文本）',
    '',
    '请比较 A 与 B 在色彩、单品、廓形上的共同内容与差异。',
  ].join('\n')
}

export const DERIVE_MODES = [
  { key: 'color', label: '配色焕新' },
  { key: 'detail', label: '细节衍生' },
  { key: 'fabric', label: '面料替换' },
  { key: 'silhouette', label: '廓形调整' },
  { key: 'fusion', label: '融合创款' },
] as const

export function deriveModeLabel(mode: string): string {
  return DERIVE_MODES.find(item => item.key === mode)?.label ?? mode
}

export function deriveSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：款式衍生。基于参考款（商品行/参考图/描述）与衍生模式，给出：',
    '1. 方向点评：为什么这样衍生、保留哪些核心特征、改哪些地方、适合什么人群与场景。',
    '2. 生图提示词：一段可直接用于图片生成的中文提示词（含主体、款式细节、面料、色彩、构图、光线、背景，避免出现品牌名）。',
    '输出用 Markdown，先写点评，最后用一行 `PROMPT: ...` 给出提示词。',
  ].join('\n')
}

export function deriveUser(input: { mode: string; productBrief: string; referenceText: string; note: string }): string {
  const lines = ['## 衍生模式', deriveModeLabel(input.mode), '']
  if (input.productBrief) lines.push('## 参考商品', input.productBrief, '')
  if (input.referenceText.trim()) lines.push('## 参考描述 / 图片参考', input.referenceText.trim(), '')
  if (input.note.trim()) lines.push('## 补充要求', input.note.trim())
  return lines.join('\n')
}

export function displayPlanSystem(): string {
  return [
    COMMON_RULES,
    '',
    '任务：视觉陈列（VM）策划。按以下结构输出 Markdown：',
    '## 橱窗主题（主题概念、目标人群、叙事）',
    '## 货品组合（品类、款数、占比、核心款与搭配）',
    '## 色彩陈列（主色、辅色、点缀色与占比，给出色名与建议 hex）',
    '## 布局方案（动线、分区、陈列手法、道具与材质）',
    '## 执行清单（检查项与落地步骤）',
    '最后用一行 `PROMPT: ...` 给出橱窗效果图的生图提示词。',
  ].join('\n')
}

export function displayPlanUser(input: { theme: string; categories: string; productBriefs: string }): string {
  const lines = ['## 陈列主题', input.theme, '']
  if (input.categories.trim()) lines.push('## 涉及品类', input.categories.trim(), '')
  if (input.productBriefs.trim()) lines.push('## 已采商品参考', input.productBriefs.trim())
  return lines.join('\n')
}
