import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { checkScript, draftShotPlan, expectedChars, qualityScore, validateShotPlan } from '../../pipeline/script-rubric.js'
import { classifyTopic, diagnoseTraffic, recommendChannel, TOPIC_QUADRANTS, TRACK_PLAYBOOKS, type Track } from '../../pipeline/account-strategy.js'
import { runComplianceGates, PERSONA_PENDING_MARK, type AiLabelConfig } from '../../pipeline/compliance-gates.js'
import { count, flag, oneOf, text } from './shared.js'

const TRACK_KEYS = Object.keys(TRACK_PLAYBOOKS) as Track[]

/** 把一个赛道的剧本写成提示词片段。 */
function playbookPrompt(track: Track): string {
  const playbook = TRACK_PLAYBOOKS[track]
  return `赛道：${playbook.label}。侧重：${playbook.emphasis}。写作要求：${playbook.promptFragment}。`
}

/**
 * 短视频策划：赛道剧本 → 口播稿 → 10 维检查 + 分镜硬约束 + 合规六闸 + 流量池诊断。
 *
 * 全部规则在本机执行；只有“写稿”一步调用用户选定的文本模型（DSH 模型网关），
 * 熔炼自 douyin-video-skill 的方法论，不引入任何外部 API Key。
 */
async function runShortVideoPlan(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const topic = text(input.topic)
  if (!topic) throw new Error('请填写视频主题')
  const track = oneOf(input.track, TRACK_KEYS, 'knowledge')
  const durationSec = count(input.duration, 45, 15, 120)
  const model = text(input.model)
  const draft = text(input.script)
  const targetAudience = text(input.audience)
  const useAi = flag(input.aiWrite, true) || draft === ''

  run.progress(0, 4, '确定赛道与时长')
  const budget = expectedChars(durationSec)
  let script = draft
  if (useAi) {
    run.progress(1, 4, '按赛道剧本写口播稿')
    const user = [
      playbookPrompt(track),
      `主题：${topic}`,
      targetAudience ? `目标人群：${targetAudience}` : '',
      `目标时长 ${durationSec} 秒，口播正文控制在 ${budget.min}–${budget.max} 字（理想 ${budget.ideal} 字）。`,
      '只输出口播正文：一段可直接念的中文，不要标题、不要分镜、不要 Markdown。',
      '开头两句必须服务于留存（悬念/利益/反差），禁止“大家好我是…”；每 2–3 句有一个口语表达；结尾不要求点赞关注。',
    ].filter(Boolean).join('\n')
    script = (await run.text({
      system: '你是短视频口播编剧。严格按赛道剧本写，只输出可念的正文。',
      user,
      ...(model ? { model } : {}),
    })).trim()
  }
  if (!script) throw new Error('口播稿为空：请提供初稿或开启 AI 写稿')

  run.progress(2, 4, '质量检查与分镜草稿')
  const checks = checkScript(script)
  const score = qualityScore(checks)
  const plan = draftShotPlan(durationSec)
  const planProblems = validateShotPlan(plan.map((slot, index) => ({
    ...slot,
    visualPrompt: `第 ${index + 1} 镜头：画面需直接对应本段口播内容，写出具体人物、物体与场景 ≥15 字`,
  })))
  const aiLabel: AiLabelConfig = { enabled: true, mode: 'overlay', durationSec: 3, text: 'AI 辅助生成' }
  const compliance = runComplianceGates({
    aiLabel,
    modificationLog: useAi ? [`AI 初稿，${PERSONA_PENDING_MARK}`] : ['本人撰写口播'],
    script,
    overlayText: '',
    hookText: script.split(/[。！？!?\n]/u)[0] ?? '',
    matrixScripts: [],
  })
  const strong = score >= 70
  const topicQuadrant = classifyTopic({ collection: strong ? 0.7 : 0.4, revisit: strong ? 0.6 : 0.3, completion: 0.5, likes: 0.4 })
  const traffic = diagnoseTraffic({ retention2s: score >= 70 ? 0.72 : 0.55, retention3s: score >= 70 ? 0.58 : 0.45, completion5s: 0.42 })
  const channel = recommendChannel({
    talkingHead: flag(input.talkingHead, false),
    motionGraphics: flag(input.motionGraphics, false),
    staticWithVoice: false,
    batch: false,
  })

  run.progress(3, 4, '保存产物')
  const file = await run.save(`short-video-${Date.now().toString(36)}.txt`, Buffer.from(script, 'utf8'))
  return {
    topic,
    track,
    duration_s: durationSec,
    char_budget: budget,
    chars: [...script.replace(/\s/gu, '')].length,
    score,
    checks,
    failed: checks.filter(item => !item.passed).map(item => item.id),
    shot_plan: plan,
    shot_plan_problems: planProblems,
    compliance: { all_passed: compliance.allPassed, gates: compliance.gates },
    topic_quadrant: { id: topicQuadrant, ...TOPIC_QUADRANTS[topicQuadrant] },
    traffic_diagnosis: traffic,
    recommended_channel: channel,
    script,
    file,
  }
}

/** 短视频策划：写稿 + 质量 + 分镜 + 合规 + 流量池，一次跑完。 */
export const shortVideoPlanExecutor: ToolExecutor = {
  fields: [
    { key: 'topic', type: 'text', label: { zh: '视频主题', en: 'Video topic' }, placeholder: { zh: '如：为什么你的视频没人看完', en: 'e.g. why nobody finishes your videos' } },
    { key: 'audience', type: 'text', label: { zh: '目标人群', en: 'Audience' }, placeholder: { zh: '如：播放量上不去的创作者', en: 'e.g. creators stuck at low views' } },
    {
      key: 'track', type: 'select', defaultValue: 'knowledge', label: { zh: '赛道', en: 'Track' },
      options: [
        { value: 'sales', label: { zh: '带货', en: 'Sales' } },
        { value: 'knowledge', label: { zh: '知识', en: 'Knowledge' } },
        { value: 'drama', label: { zh: '剧情', en: 'Drama' } },
        { value: 'opinion', label: { zh: '观点', en: 'Opinion' } },
      ],
    },
    { key: 'duration', type: 'number', defaultValue: 45, min: 15, max: 120, step: 5, label: { zh: '时长（秒）', en: 'Duration (s)' } },
    { key: 'script', type: 'textarea', label: { zh: '口播初稿（可选）', en: 'Draft script (optional)' }, hint: { zh: '有初稿时默认只做检查；打开“AI 写稿”会按赛道重写。', en: 'With a draft only checks run; enable AI writing to rewrite by track.' } },
    { key: 'aiWrite', type: 'switch', defaultValue: true, label: { zh: 'AI 写稿', en: 'AI write' } },
    { key: 'talkingHead', type: 'switch', defaultValue: false, label: { zh: '需要真人出镜', en: 'Talking head' } },
    { key: 'motionGraphics', type: 'switch', defaultValue: false, label: { zh: '需要大量动效', en: 'Motion graphics' } },
    { key: 'model', type: 'model', modelKind: 'text', label: { zh: '文本模型', en: 'Text model' }, hint: modelFieldHint() },
  ],
  run: runShortVideoPlan,
}
