/**
 * 抖音账号策略（熔炼自 douyin-video-skill 的大脑层）。
 *
 * 平台机制要点：7 天长效价值考核，权重 收藏 > 复访 > 完播 > 点赞 > 评论；
 * L1 冷启动三大生死线 2s≥70% / 3s≥55% / 5s≥40%。这里是可检查的纯函数与数据表，
 * 渲染通道推荐已替换为 AWBotDSH 自己的底层（随包 Chromium 渲染 / ffmpeg / AIPDDCut 草稿 / AIPDD 视频）。
 */

/** 选题价值四象限。 */
export type TopicQuadrant = 'gold' | 'completion' | 'likes' | 'low'

/** 四象限判定与建议。 */
export const TOPIC_QUADRANTS: Readonly<Record<TopicQuadrant, {
  readonly label: string
  readonly advice: string
  readonly shareLimit: number
}>> = {
  gold: { label: '高收藏·高复访', advice: '主力选题：教程/清单/避坑，投入 70% 精力', shareLimit: 1 },
  completion: { label: '高完播·低收藏', advice: '爽感/猎奇，控制比例不超过 20%', shareLimit: 0.2 },
  likes: { label: '高点赞·低复访', advice: '情绪共鸣，权重下降，谨慎使用不超过 10%', shareLimit: 0.1 },
  low: { label: '低完播·低互动', advice: '冷启动即停推，砍掉不投入', shareLimit: 0 },
}

/**
 * 判定选题象限：收藏与复访潜力都高 → gold；只有完播高 → completion；只有点赞高 → likes。
 * @param scores - 各指标预估（0–1）。
 */
export function classifyTopic(scores: { collection: number; revisit: number; completion: number; likes: number }): TopicQuadrant {
  if (scores.collection >= 0.6 && scores.revisit >= 0.5) return 'gold'
  if (scores.completion >= 0.6) return 'completion'
  if (scores.likes >= 0.6) return 'likes'
  return 'low'
}

/** 流量池层级与其生死线。 */
export interface TrafficLevel {
  readonly id: 'L1' | 'L2' | 'L3'
  readonly label: string
  readonly exposure: string
  readonly gates: Readonly<Record<string, number>>
}

/** 前三级流量池：指标阈值。 */
export const TRAFFIC_LEVELS: readonly TrafficLevel[] = [
  { id: 'L1', label: '冷启动池', exposure: '100–300 / 0–24h', gates: { retention2s: 0.7, retention3s: 0.55, completion5s: 0.4 } },
  { id: 'L2', label: '基础池', exposure: '1000–5000', gates: { effectiveCompletion: 0.35, interaction: 0.1 } },
  { id: 'L3', label: '待推荐池', exposure: '5000–30000', gates: { collection: 0.08, revisit: 0.05, follow: 0.02 } },
]

/**
 * 判定当前停在哪个池：返回第一个未达标的层级与短板指标。
 * @param metrics - 实测/预估指标，键与 TRAFFIC_LEVELS 的 gates 一致。
 */
export function diagnoseTraffic(
  metrics: Readonly<Record<string, number>>,
): { level: TrafficLevel; shortfalls: string[]; passedAll: boolean } {
  for (const level of TRAFFIC_LEVELS) {
    const shortfalls = Object.entries(level.gates)
      .filter(([key, threshold]) => (metrics[key] ?? 0) < threshold)
      .map(([key, threshold]) => `${key} ${(metrics[key] ?? 0).toFixed(2)} < ${threshold}`)
    if (shortfalls.length > 0) return { level, shortfalls, passedAll: false }
  }
  return { level: TRAFFIC_LEVELS[0] as TrafficLevel, shortfalls: [], passedAll: true }
}

/** 卡点破局建议：按层级给下一步动作。 */
export const BREAKTHROUGH: Readonly<Record<TrafficLevel['id'], string>> = {
  L1: '钩子太弱：换钩子类型（数据冲击/反常识/利益前置…）重做开头',
  L2: '内容同质化：做防同质化变异（换结构、加个人经历与数字）',
  L3: '缺收藏/复访动机：增加可收藏性（教程/清单/对比表），做系列化',
}

/** 出片方式的标识（AWBotDSH 底层）。 */
export type RenderChannel = 'render' | 'ffmpeg' | 'aipddcut' | 'aipdd-video'

/** 四种赛道剧本。 */
export type Track = 'sales' | 'knowledge' | 'drama' | 'opinion'

/** 赛道剧本：钩子策略、五段式侧重、推荐通道。 */
export const TRACK_PLAYBOOKS: Readonly<Record<Track, {
  readonly label: string
  readonly hooks: readonly string[]
  readonly emphasis: string
  /** AWBotDSH 底层推荐：本地渲染 / ffmpeg / AIPDDCut 草稿 / AIPDD 视频模型。 */
  readonly channel: RenderChannel
  readonly promptFragment: string
}>> = {
  sales: { label: '带货', hooks: ['benefit', 'fear'], emphasis: '方案段与证据段各占 35%', channel: 'aipddcut', promptFragment: '带货博主：利益前置钩子，每 3 句点一次痛点；功能→价格优势→限时利益三层递进' },
  knowledge: { label: '知识', hooks: ['data', 'counter'], emphasis: '方案段 50%，证据段 25%', channel: 'ffmpeg', promptFragment: '知识博主：反常识开头，每 10 秒一个可操作的方法，结尾给收藏理由，禁书面连接词' },
  drama: { label: '剧情', hooks: ['suspense', 'identity'], emphasis: '痛点（冲突）段 40%，每 5 秒一个小翻转', channel: 'render', promptFragment: '剧情号：2 秒内建立冲突（谁和谁/因为什么/后果），每 5 秒一个情绪起伏，结尾反转或悬念' },
  opinion: { label: '观点', hooks: ['counter', 'identity'], emphasis: '钩子段与证据段各 30%，金句密度最高', channel: 'aipdd-video', promptFragment: '观点号：每 15 秒一条可独立传播的金句（≤30 字），立场鲜明，用个人经历论证' },
}

/**
 * 推荐出片方式（AWBotDSH 版本，替代技能包的五种外部通道决策树）。
 * @param needs - 需求特征。
 * @returns 通道与理由。
 */
export function recommendChannel(needs: {
  readonly talkingHead: boolean
  readonly motionGraphics: boolean
  readonly staticWithVoice: boolean
  readonly batch: boolean
}): { channel: RenderChannel; reason: string } {
  if (needs.talkingHead) return { channel: 'aipdd-video', reason: '需要真人出镜口播：用 AIPDD 视频模型生成人物口播画面' }
  if (needs.motionGraphics) return { channel: 'render', reason: '需要大量程序化动效：随包 Chromium 逐帧渲染最可控' }
  if (needs.staticWithVoice) return { channel: 'ffmpeg', reason: '静态图 + 配音：ffmpeg 极简合成，零外网最快' }
  if (needs.batch) return { channel: 'aipddcut', reason: '批量模板化：生成 AIPDDCut 可编辑草稿便于统一精修' }
  return { channel: 'render', reason: '默认：HTML 版面 + 逐帧渲染，兼顾排版与动效' }
}

/** 账号定位字段（大脑层的产出）。 */
export interface AccountPositioning {
  readonly category: string
  readonly offering: string
  readonly fanCount: number
  readonly persona: string
  readonly contentPillar: string
  readonly creditTarget: string
}

/**
 * 最小化定位：只给赛道、产品与变现方式，其余用安全默认值。
 * @param input - 最少三题。
 */
export function minimalPositioning(
  input: { category: string; offering: string; monetization: string },
): AccountPositioning & { monetization: string } {
  return {
    category: input.category.trim() || '知识',
    offering: input.offering.trim() || '通用内容',
    fanCount: 0,
    persona: '一个说人话、有观点的从业者',
    contentPillar: '解决一类明确人群的固定痛点',
    creditTarget: 'B',
    monetization: input.monetization.trim() || '暂无',
  }
}
