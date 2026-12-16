/**
 * 流程图模板清单：id、名称与生成函数在这里集中定义。
 * 服务、路由与界面都只引用这份清单，新增模板只改这里。
 */
import { randomUUID } from 'node:crypto'
import type { FlowDoc, FlowEdge, FlowNode } from './types.ts'

export interface FlowTemplate {
  id: string
  name: { zh: string; en: string }
  desc: { zh: string; en: string }
}

export const FLOW_TEMPLATES: FlowTemplate[] = [
  { id: 'basic', name: { zh: '基础流程', en: 'Basic process' }, desc: { zh: '开始 → 处理 → 结束', en: 'Start → process → end' } },
  { id: 'blank', name: { zh: '空白画布', en: 'Blank canvas' }, desc: { zh: '从零开始画', en: 'Start from scratch' } },
  { id: 'approval', name: { zh: '审批流程', en: 'Approval flow' }, desc: { zh: '提交、判断、归档或退回', en: 'Submit, decide, archive or return' } },
  { id: 'swimlane', name: { zh: '泳道流程', en: 'Swimlane flow' }, desc: { zh: '按角色分泳道的跨部门流程', en: 'Cross-team flow split by lanes' } },
  { id: 'sequence', name: { zh: '顺序步骤', en: 'Sequential steps' }, desc: { zh: '线性的多步骤流程', en: 'A linear multi-step process' } },
  { id: 'system', name: { zh: '系统交互', en: 'System interaction' }, desc: { zh: '用户与系统之间的请求响应', en: 'Request/response between user and system' } },
]

export const FLOW_TEMPLATE_IDS = FLOW_TEMPLATES.map(item => item.id)

export function isFlowTemplate(value: string): boolean {
  return FLOW_TEMPLATE_IDS.includes(value)
}

function node(id: string, shape: FlowNode['shape'], text: string, x: number, y: number, w = 160, h = 72): FlowNode {
  return { id, shape, text, x, y, w, h }
}

function edge(from: string, to: string, label?: string): FlowEdge {
  return { id: 'e-' + randomUUID().slice(0, 8), from, to, router: 'orthogonal', arrowEnd: true, ...(label ? { label } : {}) }
}

/** 按模板 id 覆写文档内容；未知 id 回退基础流程。基础/空白由调用方处理。 */
export function applyFlowTemplate(doc: FlowDoc, template: string): void {
  if (template === 'blank') {
    doc.nodes = []
    doc.edges = []
    return
  }
  if (template === 'approval') {
    doc.nodes = [
      node('start', 'start', '开始', 460, 60, 160, 56),
      node('submit', 'process', '提交申请', 450, 170, 180, 76),
      node('check', 'decision', '审批通过？', 445, 290, 190, 110),
      node('approve', 'process', '归档', 250, 450, 170, 76),
      node('reject', 'process', '退回修改', 650, 450, 170, 76),
      node('end', 'end', '结束', 460, 580, 160, 56),
    ]
    doc.edges = [
      edge('start', 'submit'), edge('submit', 'check'),
      edge('check', 'approve', '是'), edge('check', 'reject', '否'),
      edge('approve', 'end'), edge('reject', 'submit'),
    ]
    return
  }
  if (template === 'swimlane') {
    // 泳道用底层大矩形 + 标题文字表达（不依赖额外形状类型），节点叠在上面。
    doc.width = 1000
    doc.height = 700
    const lane = (id: string, title: string, y: number, h: number): FlowNode => ({
      id, shape: 'process', text: title, x: 60, y, w: 880, h,
      fill: '#f7f9fc', stroke: '#c9d2e0', textColor: '#5b6475', align: 'left', z: -10,
    })
    doc.nodes = [
      lane('lane-user', '用户', 60, 160),
      lane('lane-system', '系统', 230, 200),
      lane('lane-admin', '管理员', 440, 200),
      node('u-start', 'start', '提交', 120, 110, 140, 56),
      node('u-form', 'io', '填写表单', 320, 108, 160, 60),
      node('s-check', 'decision', '校验通过？', 520, 280, 160, 96),
      node('s-save', 'database', '保存', 740, 290, 150, 90),
      node('a-review', 'process', '人工复核', 320, 500, 160, 72),
      node('end', 'end', '结束', 560, 520, 160, 56),
    ]
    doc.edges = [
      edge('u-start', 'u-form'), edge('u-form', 's-check'),
      edge('s-check', 's-save', '是'), edge('s-check', 'a-review', '否'),
      edge('s-save', 'a-review'), edge('a-review', 'end'),
    ]
    return
  }
  if (template === 'sequence') {
    const steps = ['需求', '设计', '开发', '测试', '上线']
    doc.nodes = [node('start', 'start', '开始', 460, 40, 160, 56)]
    steps.forEach((text, index) => {
      doc.nodes.push(node('step-' + index, 'process', text, 460, 130 + index * 100, 160, 64))
    })
    doc.nodes.push(node('end', 'end', '结束', 460, 130 + steps.length * 100, 160, 56))
    const chain = ['start', ...steps.map((_text, index) => 'step-' + index), 'end']
    doc.edges = chain.slice(0, -1).map((id, index) => edge(id, chain[index + 1]!))
    return
  }
  if (template === 'system') {
    doc.nodes = [
      node('user', 'start', '用户', 120, 200, 140, 56),
      node('ui', 'process', '界面', 340, 200, 140, 72),
      node('api', 'process', '接口服务', 560, 200, 140, 72),
      node('db', 'database', '数据库', 780, 190, 140, 90),
      node('ok', 'io', '返回结果', 560, 360, 140, 72),
      node('err', 'note', '错误提示', 340, 360, 140, 72),
    ]
    doc.edges = [
      edge('user', 'ui'), edge('ui', 'api'), edge('api', 'db'),
      edge('db', 'api', '读取'), edge('api', 'ok', '成功'), edge('api', 'err', '失败'), edge('ok', 'user'),
    ]
    return
  }
  // basic：沿用 newFlowDoc 的默认内容。
}
