/**
 * 创作技能资产：把 AiToEarn 的 Agent 技能文档移植为本插件内的本地技能。
 *
 * 原文是英文 SKILL.md；这里保留「名称 / 说明 / 输入 / 步骤 / 产出」的结构，
 * 并把指向 aitoearn 云端工具的调用改写成「在本地用 AWBotDSH 的能力完成」。
 * 纯文本资产：读列表、读单条、按输入拼提示词，不调用任何外部服务。
 */
import type { HubModule } from './hub.ts'

export interface LocalSkill {
  key: string
  name: string
  description: string
  inputs: Array<{ name: string; label: string; required?: boolean }>
  body: string
}

const SKILLS: LocalSkill[] = [
  {
    key: 'generating-images',
    name: '生成图片',
    description: '根据文字描述生成图片或对图片做编辑（改图、扩图、换背景）。',
    inputs: [{ name: 'prompt', label: '画面描述', required: true }, { name: 'count', label: '数量' }, { name: 'ratio', label: '比例' }],
    body: '## 步骤\n1. 确认画面描述、数量与比例。\n2. 在本地用已配置的图像生成能力生成；没有可用模型时给出明确的配置提示。\n3. 产物保存到数字资产本地仓库，并在汇总预览库里登记。\n\n## 注意\n- 不生成未成年人形象；不伪造品牌 logo 或联系方式。',
  },
  {
    key: 'generating-videos',
    name: '生成视频',
    description: '根据分镜与提示词生成短视频，可带背景音乐与字幕。',
    inputs: [{ name: 'prompt', label: '视频描述', required: true }, { name: 'duration', label: '时长（秒）' }, { name: 'ratio', label: '比例' }],
    body: '## 步骤\n1. 拆分分镜（每镜一句画面描述 + 时长）。\n2. 在本地用已配置的视频生成能力逐镜生成。\n3. 合成、加字幕与背景音乐，产物存数字资产本地仓库。\n\n## 注意\n- 不做人脸伪造；不生成未成年人形象。',
  },
  {
    key: 'editing-videos',
    name: '视频剪辑',
    inputs: [{ name: 'source', label: '源视频' }, { name: 'instruction', label: '剪辑要求', required: true }],
    description: '裁剪、拼接、变速、加字幕与配乐等基础剪辑。',
    body: '## 步骤\n1. 读取源视频的时长、分辨率与音轨。\n2. 按剪辑要求生成时间轴（片段、字幕、音轨）。\n3. 导出并保存到数字资产本地仓库。',
  },
  {
    key: 'composing-videos',
    name: '视频合成',
    description: '把多个视频/图片合成一条视频，可加背景音乐。',
    inputs: [{ name: 'materials', label: '素材列表', required: true }, { name: 'music', label: '背景音乐' }],
    body: '## 步骤\n1. 收集素材（视频、图片、音频）。\n2. 按顺序拼接，统一分辨率与帧率。\n3. 混音后导出，保存到数字资产本地仓库。',
  },
  {
    key: 'transferring-video-styles',
    name: '视频风格迁移',
    description: '把参考风格迁移到目标视频上。',
    inputs: [{ name: 'source', label: '目标视频', required: true }, { name: 'style', label: '风格描述或参考图', required: true }],
    body: '## 步骤\n1. 分析目标视频的场景与镜头。\n2. 抽取关键帧，按风格描述逐帧处理。\n3. 回填并导出到数字资产本地仓库。',
  },
  {
    key: 'translating-videos',
    name: '视频翻译',
    description: '识别视频语音并翻译成目标语言，生成字幕与配音稿。',
    inputs: [{ name: 'source', label: '源视频', required: true }, { name: 'language', label: '目标语言', required: true }],
    body: '## 步骤\n1. 转写原语音（字幕优先，其次语音识别）。\n2. 按目标语言翻译并生成双语字幕。\n3. 输出 SRT 与配音稿，保存到本地。',
  },
  {
    key: 'removing-subtitles',
    name: '去除字幕',
    description: '抹掉视频画面里的硬字幕，保留原始音轨。',
    inputs: [{ name: 'source', label: '源视频', required: true }, { name: 'region', label: '字幕区域（可留空自动识别）' }],
    body: '## 步骤\n1. 检测字幕区域（或使用用户框选）。\n2. 对区域做修补并逐帧回填。\n3. 导出无字幕版本到数字资产本地仓库。',
  },
  {
    key: 'analyzing-videos',
    name: '视频分析',
    description: '分析视频内容，提取亮点片段、关键词与摘要。',
    inputs: [{ name: 'source', label: '源视频', required: true }],
    body: '## 步骤\n1. 抽帧并识别场景切换。\n2. 结合语音与画面生成摘要、关键词与高光时间点。\n3. 输出文本报告与高光片段列表。',
  },
  {
    key: 'crawling-social-media',
    name: '社媒内容采集',
    description: '采集公开的社媒内容、评论与互动数据，用于选题和复盘。',
    inputs: [{ name: 'keyword', label: '关键词或账号', required: true }, { name: 'platform', label: '平台' }],
    body: '## 步骤\n1. 在账号矩阵里确认已登录的目标账号。\n2. 用内置浏览器打开平台页面采集公开内容。\n3. 结果进入汇总预览库，可分平台筛选与导出。\n\n## 注意\n- 只采集公开内容，不绕过登录墙，不采集私信。',
  },
  {
    key: 'extracting-thumbnails',
    name: '生成缩略图',
    description: '为视频生成封面候选帧或自定义封面图。',
    inputs: [{ name: 'source', label: '源视频', required: true }, { name: 'style', label: '封面风格' }],
    body: '## 步骤\n1. 抽取候选帧并打分（清晰度、人脸、构图）。\n2. 叠加标题与风格化处理。\n3. 输出多个尺寸的封面，保存到本地。',
  },
  {
    key: 'editing-images',
    name: '图片编辑',
    description: '改图、去背景、扩图、风格化与批量处理。',
    inputs: [{ name: 'image', label: '图片', required: true }, { name: 'instruction', label: '编辑要求', required: true }],
    body: '## 步骤\n1. 读取图片尺寸与内容。\n2. 按编辑要求处理（支持批量）。\n3. 结果保存到数字资产本地仓库。',
  },
  {
    key: 'managing-content',
    name: '内容管理',
    description: '管理草稿、素材分组与发布计划。',
    inputs: [{ name: 'action', label: '动作（列表 / 新建 / 移动 / 删除）' }],
    body: '## 步骤\n1. 在草稿箱里按工作区分组管理草稿与素材。\n2. 使用条件删除清理陈旧草稿。\n3. 把草稿编入矩阵发布计划。',
  },
  {
    key: 'generating-drama-recaps',
    name: '短剧解说',
    description: '为短剧生成解说文案与配音，可按集拆分。',
    inputs: [{ name: 'source', label: '短剧视频', required: true }, { name: 'tone', label: '解说风格' }],
    body: '## 步骤\n1. 转写全集台词并划分剧情段落。\n2. 按风格生成解说稿（钩子、冲突、转折、悬念）。\n3. 配音与字幕合成后导出到本地仓库。',
  },
]

export function skillIndex (): Array<Pick<LocalSkill, 'key' | 'name' | 'description' | 'inputs'>> {
  return SKILLS.map(({ key, name, description, inputs }) => ({ key, name, description, inputs }))
}

export function fillSkillPrompt (skill: LocalSkill, inputs: Record<string, unknown>): string {
  const lines = [`# ${skill.name}`, '', skill.description, '', '## 输入']
  const missing: string[] = []
  for (const input of skill.inputs) {
    const value = inputs[input.name]
    const text = value === undefined || value === null ? '' : String(value).trim()
    if (!text && input.required) missing.push(input.label)
    lines.push(`- ${input.label}：${text || '（未填写）'}`)
  }
  lines.push('', skill.body)
  if (missing.length) lines.push('', `注意：还缺少必填项 ${missing.join('、')}，请补全后再执行。`)
  return lines.join('\n')
}

export function createHubSkillsModule (): HubModule {
  return {
    name: 'hub-skills',
    actions: ['hub-skills'],
    read: async (_deps, action, query) => {
      if (action === 'hub-skills') return { skills: skillIndex() }
      if (action === 'hub-skills/get') {
        const key = query.get('key') || ''
        const skill = SKILLS.find(item => item.key === key)
        if (!skill) throw new Error('技能不存在')
        return skill
      }
      throw new Error('接口不存在')
    },
    write: async (_deps, action, body) => {
      if (action === 'hub-skills/prompt') {
        const key = String(body.key || '')
        const skill = SKILLS.find(item => item.key === key)
        if (!skill) throw new Error('技能不存在')
        const inputs = body.inputs && typeof body.inputs === 'object' ? body.inputs as Record<string, unknown> : {}
        return { prompt: fillSkillPrompt(skill, inputs) }
      }
      throw new Error('接口不存在')
    },
  }
}
