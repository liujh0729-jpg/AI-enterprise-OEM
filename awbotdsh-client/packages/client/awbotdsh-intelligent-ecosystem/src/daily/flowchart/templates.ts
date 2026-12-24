/**
 * 流程图模板清单：id、名称与生成函数在这里集中定义。
 * 服务、路由与界面都只引用这份清单，新增模板只改这里。
 */
import { randomUUID } from 'node:crypto'
import type { FlowDoc, FlowEdge, FlowNode } from './types.ts'
import { compileStructured } from './structured.ts'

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
  { id: 'layered-arch', name: { zh: '分层架构图', en: 'Layered architecture' }, desc: { zh: '接入、业务、数据、基础设施四层', en: 'Access, business, data and infrastructure layers' } },
  { id: 'erp-domains', name: { zh: '企业域分层', en: 'Enterprise domain layers' }, desc: { zh: '按业务域分层的企业架构', en: 'Enterprise architecture grouped by domain' } },
  { id: 'approval-swimlane', name: { zh: '跨角色审批泳道', en: 'Cross-role approval lanes' }, desc: { zh: '申请、审批、财务、归档四泳道', en: 'Applicant, approver, finance and archive lanes' } },
  { id: 'capability-matrix', name: { zh: '能力矩阵', en: 'Capability matrix' }, desc: { zh: '平台能力 × 终端形态对照表', en: 'Capabilities against client forms' } },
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
  if (template === 'layered-arch') {
    Object.assign(doc, compileStructured({
      kind: 'layered', title: '分层架构图',
      layers: [
        { name: '接入层', items: [{ label: 'Web 前端' }, { label: '移动端' }, { label: '开放 API' }], color: '#eef4ff' },
        { name: '业务层', items: [{ label: '订单服务' }, { label: '用户服务' }, { label: '支付服务' }, { label: '通知服务' }], color: '#f0fbf4' },
        { name: '数据层', items: [{ label: '主数据库' }, { label: '缓存' }, { label: '对象存储' }], color: '#fff7ee' },
        { name: '基础设施', items: [{ label: '日志监控' }, { label: '消息队列' }, { label: '任务调度' }], color: '#f7f0ff' },
      ],
      links: [{ from: 'Web 前端', to: '订单服务' }, { from: '订单服务', to: '主数据库' }, { from: '订单服务', to: '消息队列' }],
    }, doc))
    return
  }
  if (template === 'erp-domains') {
    Object.assign(doc, compileStructured({
      kind: 'layered', title: '企业域分层',
      layers: [
        { name: '前端门户', items: [{ label: '管理后台' }, { label: '员工门户' }, { label: '客户门户' }], color: '#eef4ff' },
        { name: '业务域', items: [{ label: '人力资源' }, { label: '财务' }, { label: '供应链' }, { label: '销售' }, { label: '客服' }, { label: '研发' }], color: '#f0fbf4' },
        { name: '共享平台', items: [{ label: '工作流' }, { label: '权限中心' }, { label: '消息中心' }, { label: '主数据' }], color: '#fff7ee' },
        { name: '数据底座', items: [{ label: '数据仓库' }, { label: '报表分析' }, { label: 'AI 模型' }], color: '#f7f0ff' },
      ],
    }, doc))
    return
  }
  if (template === 'approval-swimlane') {
    Object.assign(doc, compileStructured({
      kind: 'swimlane', title: '跨角色审批泳道',
      lanes: [
        { name: '申请人', items: [{ id: 'submit', label: '提交申请' }, { id: 'resubmit', label: '补充材料' }] },
        { name: '审批人', items: [{ id: 'review', label: '初审' }, { id: 'decide', label: '审批决定' }] },
        { name: '财务', items: [{ id: 'pay', label: '付款' }] },
        { name: '归档', items: [{ id: 'archive', label: '归档' }] },
      ],
      links: [
        { from: 'submit', to: 'review' }, { from: 'review', to: 'decide' },
        { from: 'decide', to: 'pay', label: '通过' }, { from: 'decide', to: 'resubmit', label: '退回' },
        { from: 'pay', to: 'archive' },
      ],
    }, doc))
    return
  }
  if (template === 'capability-matrix') {
    Object.assign(doc, compileStructured({
      kind: 'matrix', title: '能力矩阵',
      columns: ['桌面端', 'Web', '移动端', '开放 API'],
      rows: [
        { name: '文档编辑', cells: ['完整', '基础', '查看', '否'] },
        { name: 'AI 对话', cells: ['是', '是', '是', '是'] },
        { name: '实时协作', cells: ['是', '是', '否', '否'] },
        { name: '本地数据', cells: ['是', '受限', '是', '否'] },
      ],
    }, doc))
    return
  }
  // basic：沿用 newFlowDoc 的默认内容。
}
