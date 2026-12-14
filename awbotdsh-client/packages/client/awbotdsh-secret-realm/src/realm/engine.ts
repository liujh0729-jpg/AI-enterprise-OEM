/**
 * 探索引擎：种子确定性生成、判定与结算全部在本地完成；模型只负责叙述。
 * @module @aipdd/dsh-awbotdsh-secret-realm/realm/engine
 */
import { hashText } from './calendar.ts'

export type NodeKind = 'scout' | 'fight' | 'debate' | 'gather' | 'encounter' | 'trap'

export interface ExpeditionChoice {
  id: string
  label: string
  risk: number
}

export interface ExpeditionNode {
  id: string
  kind: NodeKind
  title: string
  description: string
  choices: readonly ExpeditionChoice[]
}

export interface ExpeditionState {
  id: string
  seed: number
  day: number
  index: number
  hp: number
  spirit: number
  nodes: readonly ExpeditionNode[]
  log: readonly string[]
  status: 'active' | 'won' | 'failed'
  /** 模型叙述；没有模型或调用失败时省略。 */
  narration?: string
}

export interface CharacterRef {
  id: string
  name: string
  bonus?: number
}

const NODE_POOL: readonly { kind: NodeKind; title: string; description: string; choices: readonly { label: string; risk: number }[] }[] = [
  {
    kind: 'scout',
    title: '雾锁石径',
    description: '前路被灵雾遮住，隐约有石阶与兽径两条路。',
    choices: [{ label: '沿石阶缓行', risk: 1 }, { label: '循兽径快走', risk: 3 }],
  },
  {
    kind: 'fight',
    title: '守境石傀',
    description: '一尊石傀从岩壁中醒来，胸口嵌着发亮的灵核。',
    choices: [{ label: '正面破阵', risk: 4 }, { label: '绕后取核', risk: 3 }, { label: '以灵息安抚', risk: 2 }],
  },
  {
    kind: 'debate',
    title: '古碑问心',
    description: '古碑上浮出一行字：你为何入秘境？',
    choices: [{ label: '如实作答', risk: 1 }, { label: '以机锋试探', risk: 3 }],
  },
  {
    kind: 'gather',
    title: '灵草丛生',
    description: '一片灵草在月光下泛着微光，附近似乎有守草的小兽。',
    choices: [{ label: '只取成熟草叶', risk: 1 }, { label: '连根采走', risk: 4 }],
  },
  {
    kind: 'encounter',
    title: '迷路的灵使',
    description: '一名陌生灵使坐在溪边，似乎在等谁。',
    choices: [{ label: '上前搭话', risk: 2 }, { label: '远远绕开', risk: 1 }],
  },
  {
    kind: 'trap',
    title: '残阵余威',
    description: '脚下的阵纹还没有完全熄灭，空气里有细微的爆鸣声。',
    choices: [{ label: '屏息拆阵', risk: 4 }, { label: '退回原路', risk: 1 }],
  },
]

/** mulberry32：小而稳定的确定性随机数。 */
function nextRandom(seed: number): { value: number; next: number } {
  const next = (seed + 0x6d2b79f5) >>> 0
  let value = next
  value = Math.imul(value ^ (value >>> 15), value | 1)
  value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
  return { value: ((value ^ (value >>> 14)) >>> 0) / 4294967296, next }
}

function pick<T>(items: readonly T[], random: number): T {
  return items[Math.floor(random * items.length) % items.length] as T
}

/**
 * 生成一局秘境。同种子、同天数、同角色集合得到同一张图。
 * @param seed - 确定性种子。
 * @param day - 灵历日。
 * @param characters - 可协助的灵契者。
 * @returns 新的探索状态。
 */
export function createExpedition(seed: number, day: number, characters: readonly CharacterRef[]): ExpeditionState {
  let cursor = (seed ^ hashText(`${day}:${characters.map(item => item.id).sort().join(',')}`)) >>> 0
  const count = 3 + Math.floor(nextRandom(cursor).value * 3)
  const nodes: ExpeditionNode[] = []
  for (let index = 0; index < count; index += 1) {
    const step = nextRandom(cursor)
    cursor = step.next
    const template = pick(NODE_POOL, step.value)
    nodes.push({
      id: `node-${index + 1}`,
      kind: template.kind,
      title: template.title,
      description: template.description,
      choices: template.choices.map((choice, choiceIndex) => ({
        id: `choice-${choiceIndex + 1}`,
        label: choice.label,
        risk: choice.risk,
      })),
    })
  }
  return {
    id: `exp_${seed.toString(16)}_${day}`,
    seed,
    day,
    index: 0,
    hp: 10,
    spirit: 3,
    nodes,
    log: [`灵历第 ${day} 日，你踏入秘境。`],
    status: 'active',
  }
}

function characterBonus(characters: readonly CharacterRef[], characterId: string | undefined): number {
  if (!characterId) return 0
  const found = characters.find(item => item.id === characterId)
  if (!found) return 0
  return found.bonus ?? 1 + (hashText(found.name) % 3)
}

/**
 * 选择一条路径并结算。判定公式：d20 + 角色协助 - 风险。
 * @param state - 当前状态。
 * @param choiceId - 选项 id。
 * @param characterId - 协助的灵契者 id。
 * @param characters - 角色清单。
 * @returns 新状态；不修改入参。
 */
export function choosePath(
  state: ExpeditionState,
  choiceId: string,
  characterId: string | undefined,
  characters: readonly CharacterRef[],
): ExpeditionState {
  if (state.status !== 'active') return state
  const node = state.nodes[state.index]
  if (!node) return { ...state, status: 'won' }
  const choice = node.choices.find(item => item.id === choiceId)
  if (!choice) return state

  const roll = nextRandom(state.seed ^ hashText(`${state.index}:${choiceId}`)).value
  const d20 = 1 + Math.floor(roll * 20)
  const bonus = characterBonus(characters, characterId)
  const total = d20 + bonus - choice.risk
  const success = total >= 10
  const hpLoss = success ? 0 : Math.max(1, choice.risk - 1)
  const spiritGain = success ? (node.kind === 'gather' ? 2 : 1) : 0
  const log = `${node.title}：${choice.label}（d20=${d20}，协助=${bonus}，风险=${choice.risk}）→ ${success ? '成功' : '受挫'}`
  const hp = Math.max(0, state.hp - hpLoss)
  const spirit = state.spirit + spiritGain
  const index = state.index + 1
  const status: ExpeditionState['status'] = hp <= 0 ? 'failed' : index >= state.nodes.length ? 'won' : 'active'
  return {
    ...state,
    index,
    hp,
    spirit,
    log: [...state.log, log],
    status,
  }
}

/** 给 UI 的一行结果摘要。 */
export function expeditionSummary(state: ExpeditionState): string {
  return state.status === 'won'
    ? `秘境完成：${state.nodes.length} 处节点，剩余气血 ${state.hp}。`
    : state.status === 'failed'
      ? `秘境失败：在第 ${state.index} 处节点力竭。`
      : `行进中：第 ${state.index + 1}/${state.nodes.length} 处节点。`
}
