/**
 * 节点式合成器：node-graph 纯函数全量单测 + 组件 renderToStaticMarkup 冒烟。
 *
 * 组件只验「props 进、markup 出」，不装渲染机器；交互逻辑由纯函数覆盖。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { StageCompositor, StageCompositorNode } from '../src/contract/stage.ts'
import {
  addNode,
  clampZoom,
  connect,
  createNode,
  defaultParams,
  defaultViewport,
  dependenciesOf,
  dependentsOf,
  deserializeGraph,
  disconnect,
  downstreamOf,
  effectiveFromSocket,
  effectiveToSocket,
  emptyGraph,
  fitViewport,
  GRID_SIZE,
  hasCycle,
  hitTestNode,
  hitTestSocket,
  linkAnchors,
  linkKey,
  linkPath,
  linksOf,
  MAX_ZOOM,
  MIN_ZOOM,
  moveNode,
  moveNodes,
  nextNodeId,
  NODE_HEADER,
  NODE_TYPE_LIST,
  NODE_WIDTH,
  nodeMetrics,
  nodeRect,
  nodeTypeOf,
  nodesInRect,
  normalizeSelection,
  panBy,
  paramValue,
  rectContainsPoint,
  rectFromPoints,
  rectsIntersect,
  removeNode,
  removeNodes,
  screenToWorld,
  serializeGraph,
  setNodeParam,
  snapToGrid,
  socketAnchor,
  topologicalOrder,
  toggleSelection,
  upstreamOf,
  zoomAt,
} from '../src/client/director/compositor/node-graph.ts'
import { NodeCanvas } from '../src/client/director/compositor/NodeCanvas.tsx'
import { NodeEditor } from '../src/client/director/compositor/NodeEditor.tsx'
import { SocketList } from '../src/client/director/compositor/SocketList.tsx'

const render = (element: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(element)

function node (id: string, type: string, x = 0, y = 0): StageCompositorNode {
  return createNode(type, id, { x, y })
}

/** 渲染层 → 调色 → 输出。 */
function chain (): StageCompositor {
  let graph = emptyGraph()
  graph = addNode(graph, node('layers', 'render-layers'))
  graph = addNode(graph, node('balance', 'color-balance'))
  graph = addNode(graph, node('out', 'composite'))
  graph = connect(graph, { from: 'layers', to: 'balance' })
  graph = connect(graph, { from: 'balance', to: 'out' })
  return graph
}

describe('节点类型与默认参数', () => {
  it('工具栏覆盖七种节点且都能取到定义', () => {
    expect(NODE_TYPE_LIST.map(definition => definition.type)).toEqual([
      'render-layers', 'color-balance', 'mask', 'mix', 'blur', 'composite', 'viewer',
    ])
    for (const definition of NODE_TYPE_LIST) {
      expect(nodeTypeOf(definition.type)).toBe(definition)
      expect(definition.label.length).toBeGreaterThan(0)
      expect(definition.inputs.length + definition.outputs.length).toBeGreaterThan(0)
    }
    expect(nodeTypeOf('nope')).toBeUndefined()
  })

  it('默认参数按类型给出，未知类型为空', () => {
    expect(defaultParams('blur')).toMatchObject({ radius: 4, quality: 'medium' })
    expect(defaultParams('nope')).toEqual({})
    expect(defaultParams('render-layers').frame).toBe(1)
  })

  it('读取参数缺省时落回类型默认值', () => {
    const bare: StageCompositorNode = { id: 'a', type: 'blur', position: { x: 0, y: 0 } }
    expect(paramValue(bare, 'radius')).toBe(4)
    expect(paramValue({ ...bare, params: { radius: 9 } }, 'radius')).toBe(9)
    expect(paramValue(bare, 'missing')).toBe(0)
  })

  it('新建节点吸附网格并带默认参数，id 不重复', () => {
    const created = createNode('mix', 'm1', { x: 13, y: 27 })
    expect(created.position).toEqual({ x: 10, y: 30 })
    expect(created.params?.factor).toBe(0.5)
    const graph = addNode(addNode(emptyGraph(), node('blur-2', 'blur')), node('blur-3', 'blur'))
    expect(nextNodeId(graph, 'blur')).toBe('blur-4')
    expect(nextNodeId(emptyGraph(), 'blur')).toBe('blur-1')
  })

  it('网格吸附对非法网格保持原值', () => {
    expect(snapToGrid(14)).toBe(10)
    expect(GRID_SIZE).toBe(10)
    expect(snapToGrid(14, 0)).toBe(14)
    expect(snapToGrid(14, Number.NaN)).toBe(14)
  })
})

describe('节点增删与移动', () => {
  it('添加与删除节点，重复 id 不加', () => {
    let graph = addNode(emptyGraph(), node('a', 'render-layers'))
    expect(graph.nodes).toHaveLength(1)
    expect(addNode(graph, node('a', 'blur'))).toBe(graph)
    graph = removeNode(graph, 'a')
    expect(graph.nodes).toEqual([])
  })

  it('删除节点连带删除它的连线', () => {
    const graph = removeNode(chain(), 'balance')
    expect(graph.nodes.map(item => item.id)).toEqual(['layers', 'out'])
    expect(graph.links).toEqual([])
  })

  it('批量删除', () => {
    const graph = removeNodes(chain(), ['layers', 'out'])
    expect(graph.nodes.map(item => item.id)).toEqual(['balance'])
    expect(graph.links).toEqual([])
  })

  it('移动单节点吸附网格，未知 id 无副作用', () => {
    const graph = moveNode(chain(), 'layers', { x: 34, y: -16 })
    expect(graph.nodes[0]!.position).toEqual({ x: 30, y: -20 })
    expect(moveNode(chain(), 'ghost', { x: 1, y: 1 })).toEqual(chain())
  })

  it('多节点整体平移；空集合原样返回', () => {
    const graph = moveNodes(chain(), ['layers', 'out'], { x: 12, y: 8 })
    expect(graph.nodes.map(item => item.position)).toEqual([{ x: 10, y: 10 }, { x: 0, y: 0 }, { x: 10, y: 10 }])
    expect(moveNodes(chain(), [], { x: 5, y: 5 })).toEqual(chain())
  })

  it('改参数合并进已有参数', () => {
    const graph = setNodeParam(chain(), 'balance', 'exposure', 2)
    const target = graph.nodes.find(item => item.id === 'balance')!
    expect(target.params?.exposure).toBe(2)
    expect(target.params?.preserveLuminosity).toBe(false)
  })
})

describe('连线', () => {
  it('连出合法连线并补齐插槽', () => {
    const graph = connect(chain(), { from: 'layers', to: 'viewer' })
    // 查看器不在图里，拒绝。
    expect(graph.links).toHaveLength(2)
    const withViewer = addNode(graph, node('view', 'viewer'))
    const linked = connect(withViewer, { from: 'layers', to: 'view' })
    expect(linked.links.at(-1)).toEqual({ from: 'layers', fromSocket: 'image', to: 'view', toSocket: 'image' })
  })

  it('拒绝自连、未知节点与重复连线', () => {
    const graph = chain()
    expect(connect(graph, { from: 'layers', to: 'layers' })).toBe(graph)
    expect(connect(graph, { from: 'layers', to: 'ghost' })).toBe(graph)
    expect(connect(graph, { from: 'ghost', to: 'out' })).toBe(graph)
    expect(connect(graph, { from: 'layers', to: 'balance' })).toBe(graph)
  })

  it('拒绝方向错误的插槽', () => {
    const graph = chain()
    const wrong = connect(graph, { from: 'layers', fromSocket: 'image', to: 'out', toSocket: 'image' })
    expect(wrong.links).toHaveLength(2)
    const badSocket = connect(graph, { from: 'layers', fromSocket: 'nope', to: 'out' })
    expect(badSocket).toBe(graph)
    const badInput = connect(graph, { from: 'balance', to: 'out', toSocket: 'nope' })
    expect(badInput).toBe(graph)
  })

  it('无输出/无输入的节点不能连出/连入', () => {
    const graph = addNode(chain(), node('out2', 'composite'))
    expect(connect(graph, { from: 'out2', to: 'out' })).toBe(graph)
    const graph2 = addNode(chain(), node('layers2', 'render-layers'))
    expect(connect(graph2, { from: 'balance', to: 'layers2' })).toBe(graph2)
  })

  it('未知类型的节点不校验插槽；空插槽名照原样保留', () => {
    const custom = addNode(chain(), node('custom', 'custom-node'))
    const linked = connect(custom, { from: 'custom', to: 'out' })
    expect(linked.links.at(-1)).toEqual({ from: 'custom', fromSocket: '', to: 'out', toSocket: 'image' })
    const empty = connect(custom, { from: 'custom', fromSocket: '', to: 'out', toSocket: '' })
    expect(empty.links.at(-1)).toEqual({ from: 'custom', fromSocket: '', to: 'out', toSocket: '' })
  })

  it('同一输入只保留一条：新连线替换旧连线', () => {
    let graph = addNode(chain(), node('balance2', 'color-balance'))
    graph = connect(graph, { from: 'balance2', to: 'out' })
    const intoOut = graph.links.filter(link => link.to === 'out')
    expect(intoOut).toHaveLength(1)
    expect(intoOut[0]!.from).toBe('balance2')
  })

  it('多输入节点每个输入插槽独立', () => {
    let graph = addNode(addNode(chain(), node('mixer', 'mix')), node('masker', 'mask'))
    graph = connect(graph, { from: 'layers', to: 'mixer', toSocket: 'background' })
    graph = connect(graph, { from: 'balance', to: 'mixer', toSocket: 'foreground' })
    expect(graph.links.filter(link => link.to === 'mixer')).toHaveLength(2)
  })

  it('断开连线（规范化匹配）', () => {
    const graph = chain()
    const removed = disconnect(graph, { from: 'layers', to: 'balance', fromSocket: 'image', toSocket: 'image' })
    expect(removed.links).toHaveLength(1)
    expect(disconnect(graph, { from: 'layers', to: 'balance' }).links).toHaveLength(1)
    expect(disconnect(graph, { from: 'layers', to: 'out' })).toEqual(graph)
  })

  it('连线键与有效插槽', () => {
    const graph = chain()
    const link = graph.links[0]!
    expect(linkKey(link)).toBe('layers:image->balance:image')
    expect(effectiveFromSocket(graph.nodes[0], link)).toBe('image')
    expect(effectiveToSocket(graph.nodes[1], link)).toBe('image')
    expect(effectiveFromSocket(undefined, { from: 'x', to: 'y' })).toBe('')
    expect(linksOf(graph, 'balance')).toHaveLength(2)
    expect(linksOf(graph, 'layers')).toHaveLength(1)
  })
})

describe('依赖遍历与拓扑排序', () => {
  it('直接上下游去重', () => {
    const graph = chain()
    expect(upstreamOf(graph, 'out')).toEqual(['balance'])
    expect(downstreamOf(graph, 'layers')).toEqual(['balance'])
    expect(upstreamOf(graph, 'layers')).toEqual([])
  })

  it('传递闭包', () => {
    const graph = chain()
    expect(dependenciesOf(graph, 'out')).toEqual(['balance', 'layers'])
    expect(dependentsOf(graph, 'layers')).toEqual(['balance', 'out'])
    expect(dependenciesOf(graph, 'layers')).toEqual([])
  })

  it('环安全：遍历不重复、不包含自身', () => {
    const graph = chain()
    // 手工制造环：balance → layers。
    const cyclic: StageCompositor = {
      nodes: graph.nodes,
      links: [...graph.links, { from: 'balance', to: 'layers', fromSocket: 'image', toSocket: 'image' }],
    }
    expect(dependenciesOf(cyclic, 'layers')).toEqual(['balance'])
    expect(dependentsOf(cyclic, 'layers')).toEqual(['balance', 'out'])
    expect(hasCycle(cyclic)).toBe(true)
  })

  it('拓扑排序：上游在前，稳定', () => {
    const result = topologicalOrder(chain())
    expect(result.order).toEqual(['layers', 'balance', 'out'])
    expect(result.cyclic).toEqual([])
    expect(hasCycle(chain())).toBe(false)
    expect(topologicalOrder(emptyGraph())).toEqual({ order: [], cyclic: [] })
  })

  it('有环时把剩余节点放进 cyclic', () => {
    const graph = chain()
    const cyclic: StageCompositor = { nodes: graph.nodes, links: [...graph.links, { from: 'out', to: 'layers' }] }
    const result = topologicalOrder(cyclic)
    expect(result.order).toEqual([])
    expect(result.cyclic).toEqual(['layers', 'balance', 'out'])
  })

  it('悬空连线与自连不参与排序', () => {
    const graph: StageCompositor = {
      nodes: [node('a', 'blur'), node('b', 'blur')],
      links: [{ from: 'a', to: 'ghost' }, { from: 'b', to: 'b' }],
    }
    expect(topologicalOrder(graph).order).toEqual(['a', 'b'])
    // 目标不存在的连线在入度表里没有记录，跳过即可。
    expect(topologicalOrder({ nodes: [node('a', 'blur')], links: [{ from: 'a', to: 'ghost' }] })).toEqual({ order: ['a'], cyclic: [] })
    // 多入边：其中一条走完时入度仍不为 0。
    const diamond: StageCompositor = {
      nodes: [node('a', 'blur'), node('b', 'blur'), node('c', 'mix')],
      links: [{ from: 'a', to: 'c' }, { from: 'b', to: 'c' }],
    }
    expect(topologicalOrder(diamond).order).toEqual(['a', 'b', 'c'])
  })
})

describe('序列化', () => {
  it('往返一致', () => {
    const graph = setNodeParam(chain(), 'balance', 'exposure', 1.5)
    const restored = deserializeGraph(serializeGraph(graph))
    expect(restored.nodes.map(item => item.id)).toEqual(graph.nodes.map(item => item.id))
    expect(restored.links).toEqual(graph.links)
    const balance = restored.nodes.find(item => item.id === 'balance')
    expect(balance?.params?.exposure).toBe(1.5)
  })

  it('序列化带版本号且省略缺省插槽', () => {
    const parsed = JSON.parse(serializeGraph(chain())) as { version: number }
    expect(parsed.version).toBe(1)
    const graph: StageCompositor = {
      nodes: [{ id: 'a', type: 'blur', position: { x: 0, y: 0 } }],
      links: [{ from: 'a', to: 'b' }],
    }
    expect(JSON.parse(serializeGraph(graph))).toEqual({
      version: 1,
      nodes: [{ id: 'a', type: 'blur', position: { x: 0, y: 0 } }],
      links: [{ from: 'a', to: 'b' }],
    })
  })

  it('坏数据：语法错误抛错，非对象抛错', () => {
    expect(() => deserializeGraph('{oops')).toThrow('节点图 JSON 解析失败')
    expect(() => deserializeGraph('[]')).toThrow('节点图必须是对象')
  })

  it('逐项容错：坏节点丢弃、重复 id 保留首个、非法参数与坐标回退', () => {
    const restored = deserializeGraph(JSON.stringify({
      nodes: [
        { id: 'a', type: 'blur', position: { x: 'bad', y: 5 }, params: { radius: 'x', quality: { nested: 1 }, clamp: true } },
        { id: 'a', type: 'mask', position: { x: 1, y: 1 } },
        { id: 7, type: '', position: null },
        'garbage',
        { id: 'b', type: 'viewer', position: { x: 20, y: 20 }, params: { channel: 5, exposure: 'x', extra: [1, 2] } },
      ],
      links: [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'b' },
        { from: 'a', to: 'ghost' },
        { from: 1, to: 'b' },
        null,
      ],
    }))
    expect(restored.nodes.map(item => item.id)).toEqual(['a', 'node-3', 'b'])
    const a = restored.nodes[0]!
    expect(a.type).toBe('blur')
    expect(a.position).toEqual({ x: 0, y: 5 })
    expect(a.params).toMatchObject({ radius: 4, quality: 'medium', clamp: true })
    const b = restored.nodes[2]!
    // 已知参数类型不符时回退默认值，未知参数里的非标量被丢弃。
    expect(b.params).toEqual({ channel: 'rgba', exposure: 0 })
    const generated = restored.nodes[1]!
    expect(generated.type).toBe('viewer')
    expect(restored.links).toEqual([{ from: 'a', fromSocket: 'image', to: 'b', toSocket: 'image' }])
  })

  it('缺省 nodes/links 视为空图', () => {
    expect(deserializeGraph('{"version":1}')).toEqual({ nodes: [], links: [] })
  })
})

describe('选中与命中', () => {
  it('普通点击替换，加选翻转', () => {
    expect(toggleSelection(['a'], 'b')).toEqual(['b'])
    expect(toggleSelection(['b'], 'b')).toEqual(['b'])
    expect(toggleSelection(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(toggleSelection(['a', 'b'], 'a', true)).toEqual(['b'])
  })

  it('丢弃已不存在的选中 id 并去重', () => {
    const graph = chain()
    expect(normalizeSelection(graph, ['layers', 'ghost', 'layers', 'out'])).toEqual(['layers', 'out'])
  })

  it('矩形规范化与相交', () => {
    const rect = rectFromPoints({ x: 30, y: 40 }, { x: 10, y: 0 })
    expect(rect).toEqual({ x: 10, y: 0, width: 20, height: 40 })
    expect(rectContainsPoint(rect, { x: 10, y: 0 })).toBe(true)
    expect(rectContainsPoint(rect, { x: 30, y: 40 })).toBe(true)
    expect(rectContainsPoint(rect, { x: 31, y: 10 })).toBe(false)
    expect(rectsIntersect(rect, { x: 25, y: 30, width: 10, height: 10 })).toBe(true)
    expect(rectsIntersect(rect, { x: 100, y: 100, width: 10, height: 10 })).toBe(false)
  })

  it('节点尺寸与矩形', () => {
    const out = node('o', 'composite')
    // 输出节点 1 个输入、0 个输出 → 至少 1 行。
    expect(nodeMetrics(out)).toEqual({ width: NODE_WIDTH, height: NODE_HEADER + 16 + 18 })
    expect(nodeRect(out)).toEqual({ x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEADER + 16 + 18 })
    const mix = node('m', 'mix')
    expect(nodeMetrics(mix).height).toBe(NODE_HEADER + 16 + 3 * 18)
    // 未知类型没有插槽，仍按一行计算。
    expect(nodeMetrics(node('u', 'unknown-type'))).toEqual({ width: NODE_WIDTH, height: NODE_HEADER + 16 + 18 })
  })

  it('框选与点命中', () => {
    const nodes = [node('a', 'blur', 0, 0), node('b', 'blur', 300, 0)]
    expect(nodesInRect(nodes, { x: -10, y: -10, width: 50, height: 50 })).toEqual(['a'])
    expect(nodesInRect(nodes, { x: -10, y: -10, width: 600, height: 200 })).toEqual(['a', 'b'])
    expect(hitTestNode(nodes, { x: 10, y: 10 })).toBe('a')
    expect(hitTestNode(nodes, { x: 310, y: 10 })).toBe('b')
    expect(hitTestNode(nodes, { x: 200, y: 200 })).toBeUndefined()
    // 重叠时后画的在上。
    expect(hitTestNode([node('a', 'blur', 0, 0), node('c', 'blur', 5, 5)], { x: 10, y: 10 })).toBe('c')
  })

  it('插槽锚点与命中', () => {
    const graph = chain()
    const balance = graph.nodes[1]!
    expect(socketAnchor(balance, 'image', 'input')).toEqual({ x: 0, y: NODE_HEADER + 8 + 9 })
    expect(socketAnchor(balance, 'image', 'output')?.x).toBe(NODE_WIDTH)
    expect(socketAnchor(balance, 'nope', 'input')).toBeUndefined()
    // 未知节点类型没有插槽定义。
    expect(socketAnchor(node('x', 'unknown-type'), 'image', 'input')).toBeUndefined()
    const hit = hitTestSocket(graph.nodes, { x: 1, y: NODE_HEADER + 8 + 9 })
    expect(hit).toEqual({ nodeId: 'balance', socket: 'image', direction: 'input' })
    expect(hitTestSocket(graph.nodes, { x: 500, y: 500 })).toBeUndefined()
    // 未知类型节点跳过，不参与命中。
    expect(hitTestSocket([node('x', 'unknown-type', 0, 0)], { x: 1, y: NODE_HEADER + 8 + 9 })).toBeUndefined()
  })

  it('连线锚点缺失节点时为 undefined', () => {
    const graph = chain()
    expect(linkAnchors(graph, graph.links[0]!)).toEqual({
      from: { x: NODE_WIDTH, y: NODE_HEADER + 8 + 9 },
      to: { x: 0, y: NODE_HEADER + 8 + 9 },
    })
    expect(linkAnchors(graph, { from: 'ghost', to: 'out' })).toBeUndefined()
    // 没有输出插槽的节点作起点时，锚点退化到节点右缘中点。
    const degenerate: StageCompositor = {
      nodes: graph.nodes,
      links: [{ from: 'out', to: 'balance' }],
    }
    const anchors = linkAnchors(degenerate, degenerate.links[0]!)
    expect(anchors?.from).toEqual({ x: NODE_WIDTH, y: NODE_HEADER / 2 })
    expect(anchors?.to).toEqual({ x: 0, y: NODE_HEADER + 8 + 9 })
    // 终点缺失，或插槽不存在时退化到节点边缘。
    expect(linkAnchors(graph, { from: 'layers', to: 'ghost' })).toBeUndefined()
    const badSocket = linkAnchors(graph, { from: 'layers', to: 'out', toSocket: 'nope' })
    expect(badSocket?.to).toEqual({ x: 0, y: NODE_HEADER / 2 })
  })

  it('贝塞尔路径', () => {
    const path = linkPath({ x: 0, y: 0 }, { x: 200, y: 100 })
    expect(path.startsWith('M 0 0 C ')).toBe(true)
    expect(path.endsWith('200 100')).toBe(true)
    // 近距离时最小弯曲。
    expect(linkPath({ x: 0, y: 0 }, { x: 10, y: 0 })).toContain('C 40 0')
  })
})

describe('视口', () => {
  it('缩放夹紧', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM)
    expect(clampZoom(99)).toBe(MAX_ZOOM)
    expect(clampZoom(Number.NaN)).toBe(1)
    expect(clampZoom(1.5)).toBe(1.5)
  })

  it('屏幕与世界坐标互转', () => {
    const viewport = { x: 100, y: 50, zoom: 2 }
    expect(screenToWorld(viewport, { x: 120, y: 70 })).toEqual({ x: 10, y: 10 })
  })

  it('锚点缩放保持锚点下的世界坐标', () => {
    const viewport = { x: 100, y: 50, zoom: 1 }
    const anchor = { x: 200, y: 150 }
    const before = screenToWorld(viewport, anchor)
    const zoomed = zoomAt(viewport, 2, anchor)
    expect(zoomed.zoom).toBe(2)
    const after = screenToWorld(zoomed, anchor)
    expect(after.x).toBeCloseTo(before.x)
    expect(after.y).toBeCloseTo(before.y)
    // 超过上限时夹紧。
    expect(zoomAt(viewport, 100, anchor).zoom).toBe(MAX_ZOOM)
  })

  it('平移', () => {
    expect(panBy({ x: 1, y: 2, zoom: 1 }, { x: 5, y: -3 })).toEqual({ x: 6, y: -1, zoom: 1 })
  })

  it('适应全部节点；空图回默认', () => {
    expect(fitViewport([], { width: 400, height: 300 })).toEqual(defaultViewport())
    const fitted = fitViewport([node('a', 'blur', 0, 0), node('b', 'blur', 1000, 0)], { width: 400, height: 300 })
    expect(fitted.zoom).toBeCloseTo((400 - 64) / (1000 + NODE_WIDTH))
    const world = screenToWorld(fitted, { x: fitted.x, y: fitted.y })
    expect(world.x).toBeCloseTo(0)
    // 超大内容夹到最小缩放。
    expect(fitViewport([node('a', 'blur', 0, 0), node('b', 'blur', 100000, 0)], { width: 400, height: 300 }).zoom).toBe(MIN_ZOOM)
  })
})

describe('组件冒烟（renderToStaticMarkup）', () => {
  const viewport = defaultViewport()

  it('NodeCanvas 画出节点、插槽、连线与 HUD', () => {
    const html = render(createElement(NodeCanvas, {
      graph: chain(),
      viewport,
      selection: ['balance'],
      selectedLinks: ['layers:image->balance:image'],
      onViewportChange: () => undefined,
      onSelectionChange: () => undefined,
      onMoveNodes: () => undefined,
      onConnect: () => undefined,
    }))
    expect(html).toContain('data-compositor-canvas')
    expect(html).toContain('data-node="layers"')
    expect(html).toContain('data-socket="image"')
    expect(html).toContain('data-link="layers:image-&gt;balance:image"')
    expect(html).toContain('3 节点')
    expect(html).toContain('2 连线')
    expect(html).toContain('100%')
    expect(html).toContain('调色')
  })

  it('NodeCanvas 空图显示提示', () => {
    const html = render(createElement(NodeCanvas, {
      graph: emptyGraph(),
      viewport,
      selection: [],
      onViewportChange: () => undefined,
      onSelectionChange: () => undefined,
      onMoveNodes: () => undefined,
      onConnect: () => undefined,
      emptyText: '空画布提示',
    }))
    expect(html).toContain('空画布提示')
    expect(html).toContain('0 节点')
  })

  it('SocketList 未选中时提示', () => {
    const html = render(createElement(SocketList, {
      graph: chain(),
      selection: [],
      onParamChange: () => undefined,
    }))
    expect(html).toContain('data-socket-list')
    expect(html).toContain('未选中节点')
  })

  it('SocketList 单节点：插槽、已连接对端与参数控件', () => {
    const html = render(createElement(SocketList, {
      graph: chain(),
      selection: ['balance'],
      onParamChange: () => undefined,
      onDisconnect: () => undefined,
      onDelete: () => undefined,
    }))
    expect(html).toContain('data-input="image"')
    expect(html).toContain('data-output="image"')
    expect(html).toContain('渲染层')
    expect(html).toContain('data-param="exposure"')
    expect(html).toContain('data-param="preserveLuminosity"')
    expect(html).toContain('data-param="shadows"')
    expect(html).toContain('节点信息')
    expect(html).toContain('balance')
  })

  it('SocketList 多选列出清单并可折叠面板', () => {
    const html = render(createElement(SocketList, {
      graph: chain(),
      selection: ['layers', 'out'],
      openPanels: ['sockets'],
      onTogglePanel: () => undefined,
      onParamChange: () => undefined,
    }))
    expect(html).toContain('2 个节点')
    expect(html).toContain('data-socket-list')
    expect(html).not.toContain('data-param=')
  })

  it('NodeEditor 工具栏列出全部节点类型', () => {
    const html = render(createElement(NodeEditor, { initial: chain() }))
    expect(html).toContain('data-node-editor')
    for (const definition of NODE_TYPE_LIST) expect(html).toContain(definition.label)
    expect(html).toContain('保存')
    expect(html).toContain('适应全部')
    expect(html).toContain('删除')
    expect(html).toContain('data-compositor-canvas')
  })

  it('NodeEditor 受控模式使用传入的图并透出错误', () => {
    const html = render(createElement(NodeEditor, { graph: chain(), onChange: () => undefined, error: '保存失败' }))
    expect(html).toContain('保存失败')
    expect(html).toContain('data-node="layers"')
  })

  it('NodeEditor 空图', () => {
    const html = render(createElement(NodeEditor, {}))
    expect(html).toContain('0 节点')
  })
})
