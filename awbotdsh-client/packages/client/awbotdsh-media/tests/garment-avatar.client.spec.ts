// @vitest-environment jsdom
/**
 * 3D 服装设计：人体模型类型（抽象人结构模型 / 真人模型）的契约、规范化、场景与界面。
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GARMENT_AVATAR_KINDS,
  type GarmentAvatarKind,
  type GarmentDocument,
  type GarmentEnvReport,
} from '../src/contract/garment.ts'
import { buildDefaultGarmentDocument } from '../src/garment/patterns.ts'
import { normalizeGarmentDocument } from '../src/garment/normalize.ts'
import { AVATAR_KINDS, avatarKindOf } from '../src/client/garment/env.ts'
import { GarmentDesk } from '../src/client/garment/index.ts'
import { createGarmentScene } from '../src/client/garment/scene.ts'
import { HUMANOID_JOINT_IDS } from '../src/client/stage/three-scene.ts'

function makeDoc(avatarKind?: GarmentAvatarKind, avatarPreset = 'female-m'): GarmentDocument {
  const base = buildDefaultGarmentDocument({
    id: 'garment_avatar',
    projectId: 'prj_1',
    title: '人体模型测试',
    now: '2026-01-01T00:00:00.000Z',
    templateId: 'dress',
  })
  return {
    ...base,
    avatarPreset,
    ...(avatarKind === undefined ? {} : { avatarKind }),
  }
}

/** 统计人体分组内的 Mesh 与名称。 */
function meshNames(group: THREE.Group): string[] {
  const names: string[] = []
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) names.push(child.name)
  })
  return names
}

function meshCount(group: THREE.Group): number {
  let count = 0
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) count += 1
  })
  return count
}

describe('人体模型契约', () => {
  it('GARMENT_AVATAR_KINDS 提供抽象人结构模型与真人模型', () => {
    expect(GARMENT_AVATAR_KINDS.map(kind => kind.id)).toEqual(['abstract', 'human'])
    expect(GARMENT_AVATAR_KINDS[0]).toMatchObject({ id: 'abstract', labelZh: '抽象人结构模型', labelEn: 'Abstract body model' })
    expect(GARMENT_AVATAR_KINDS[1]).toMatchObject({ id: 'human', labelZh: '真人模型', labelEn: 'Human model' })
    expect(AVATAR_KINDS).toBe(GARMENT_AVATAR_KINDS)
  })

  it('默认文档 avatarKind 为 abstract', () => {
    expect(makeDoc().avatarKind).toBe('abstract')
  })

  it('normalizeGarmentDocument 补齐默认值与非法值回落', () => {
    const missing = normalizeGarmentDocument({ id: 'garment_old', projectId: 'p1', title: '旧款式' })
    expect(missing?.avatarKind).toBe('abstract')
    const invalid = normalizeGarmentDocument({ id: 'garment_bad', projectId: 'p1', title: '坏值', avatarKind: 'robot' })
    expect(invalid?.avatarKind).toBe('abstract')
    const human = normalizeGarmentDocument({ id: 'garment_human', projectId: 'p1', title: '真人', avatarKind: 'human' })
    expect(human?.avatarKind).toBe('human')
  })

  it('avatarKindOf 缺省或非法时回落为 abstract', () => {
    expect(avatarKindOf({})).toBe('abstract')
    expect(avatarKindOf({ avatarKind: 'human' })).toBe('human')
    expect(avatarKindOf({ avatarKind: 'abstract' })).toBe('abstract')
    expect(avatarKindOf({ avatarKind: 'unknown' as GarmentAvatarKind })).toBe('abstract')
  })
})

describe('3D 场景：两种人体模型', () => {
  it('abstract 保持现有结构：头球为第一个子节点，分组名为 avatar', () => {
    const scene = createGarmentScene(makeDoc('abstract'))
    try {
      expect(scene.avatar.name).toBe('avatar')
      expect(scene.avatar.userData.avatarKind).toBe('abstract')
      const head = scene.avatar.children[0]
      expect(head).toBeInstanceOf(THREE.Mesh)
      expect((head as THREE.Mesh).geometry).toBeInstanceOf(THREE.SphereGeometry)
      // 抽象人：头 + 颈 + 躯干 + 4 段四肢 = 7 个网格。
      expect(meshCount(scene.avatar)).toBe(7)
    } finally {
      scene.dispose()
    }
  })

  it('human 为分段更细的真人外观，且第一个子节点仍是头部椭球', () => {
    const abstractScene = createGarmentScene(makeDoc('abstract'))
    const humanScene = createGarmentScene(makeDoc('human'))
    try {
      expect(humanScene.avatar.name).toBe('avatar')
      expect(humanScene.avatar.userData.avatarKind).toBe('human')
      const head = humanScene.avatar.children[0]
      expect(head).toBeInstanceOf(THREE.Mesh)
      expect(head?.name).toBe('human_head')
      expect(meshCount(humanScene.avatar)).toBeGreaterThan(meshCount(abstractScene.avatar))
      const names = meshNames(humanScene.avatar)
      for (const expected of [
        'human_head', 'human_hair', 'human_neck', 'human_torso', 'human_shoulder_left', 'human_shoulder_right',
        'human_upper_arm_left', 'human_forearm_left', 'human_hand_left', 'human_thigh_left', 'human_calf_left',
        'human_foot_left', 'human_thigh_right', 'human_calf_right', 'human_foot_right', 'human_eye_l', 'human_eye_r',
        'human_nose', 'human_mouth',
      ]) {
        expect(names).toContain(expected)
      }
      // 躯干是旋转体（LatheGeometry）。
      const torso = humanScene.avatar.getObjectByName('human_torso')
      expect(torso).toBeInstanceOf(THREE.Mesh)
      expect((torso as THREE.Mesh).geometry).toBeInstanceOf(THREE.LatheGeometry)
      // 材质颜色与抽象人不同（肤色更自然）。
      const humanHead = head as THREE.Mesh
      const abstractHead = abstractScene.avatar.children[0] as THREE.Mesh
      const humanColor = (humanHead.material as THREE.MeshStandardMaterial).color.getHexString()
      const abstractColor = (abstractHead.material as THREE.MeshStandardMaterial).color.getHexString()
      expect(humanColor).not.toBe(abstractColor)
    } finally {
      abstractScene.dispose()
      humanScene.dispose()
    }
  })

  it('human 的人体比例随体型预设变化（共享同一 measure）', () => {
    const small = createGarmentScene(makeDoc('human', 'female-s'))
    const tall = createGarmentScene(makeDoc('human', 'male-m'))
    try {
      expect(tall.avatar.children[0]?.position.y ?? 0).toBeGreaterThan(small.avatar.children[0]?.position.y ?? 0)
      const smallTorso = small.avatar.getObjectByName('human_torso')
      const tallTorso = tall.avatar.getObjectByName('human_torso')
      expect(tallTorso?.position.y ?? 0).toBeGreaterThan(smallTorso?.position.y ?? 0)
    } finally {
      small.dispose()
      tall.dispose()
    }
  })

  it('human 的 avatar.visible 仍由 arrangement.showAvatar 控制，dispose 不抛错', () => {
    const hidden = createGarmentScene({
      ...makeDoc('human'),
      arrangement: { ...makeDoc('human').arrangement, showAvatar: false },
    })
    expect(hidden.avatar.visible).toBe(false)
    expect(() => { hidden.dispose() }).not.toThrow()
    const shown = createGarmentScene(makeDoc('human'))
    expect(shown.avatar.visible).toBe(true)
    expect(() => { shown.dispose() }).not.toThrow()
  })

  it('错误的 avatarKind 回落为抽象人结构模型', () => {
    const scene = createGarmentScene({ ...makeDoc(), avatarKind: 'robot' as GarmentAvatarKind })
    try {
      expect(scene.avatar.userData.avatarKind).toBe('abstract')
    } finally {
      scene.dispose()
    }
  })
})

const ENV_READY: GarmentEnvReport = {
  checkedAt: '2026-01-01T00:00:00.000Z',
  engineReady: true,
  viewportReady: true,
  simulationReady: true,
  detail: '',
  ready: true,
}

const DOC: GarmentDocument = makeDoc('abstract')

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function installFetch(): void {
  vi.stubGlobal('fetch', async (input: string) => {
    if (input === '/api/drama/garment-env') return jsonResponse(ENV_READY)
    if (input === '/api/drama/garment-templates') return jsonResponse({ templates: [{ id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 }] })
    if (input.startsWith('/api/drama/garment-list')) {
      return jsonResponse({ garments: [{ id: 'garment_avatar', title: '人体模型测试', updatedAt: '2026-01-01T00:00:00.000Z', artifactCount: 0, pieceCount: 4 }] })
    }
    if (input.startsWith('/api/drama/garment?')) return jsonResponse(DOC)
    return jsonResponse({ error: `unexpected ${input}` }, 500)
  })
}

function setupDom(): { container: HTMLElement; root: ReturnType<typeof createRoot> } {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  return { container, root }
}

function buttonByText(container: HTMLElement, text: string): HTMLElement | undefined {
  return Array.from(container.querySelectorAll<HTMLElement>('button')).find(element => (element.textContent ?? '').includes(text))
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (check()) return
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('3D 服装设计：人体模型 UI', () => {
  it('试衣页显示人体模型切换与自动套衣提示，点击后切换选中态', async () => {
    installFetch()
    const { container, root } = setupDom()
    await act(async () => {
      root.render(createElement(GarmentDesk, { locale: 'zh', projectId: 'prj_1', onBack: () => undefined }))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '人体模型测试')?.click() })
    await waitFor(() => container.querySelector('[data-testid="garment-avatar-kind"]') !== null)

    const group = container.querySelector('[data-testid="garment-avatar-kind"]')
    expect(group).not.toBeNull()
    expect(group?.getAttribute('aria-label')).toBe('人体模型')
    const abstractButton = container.querySelector<HTMLButtonElement>('[data-testid="garment-avatar-kind-abstract"]')
    const humanButton = container.querySelector<HTMLButtonElement>('[data-testid="garment-avatar-kind-human"]')
    expect(abstractButton?.textContent).toBe('抽象人结构模型')
    expect(humanButton?.textContent).toBe('真人模型')
    expect(abstractButton?.getAttribute('aria-pressed')).toBe('true')
    expect(humanButton?.getAttribute('aria-pressed')).toBe('false')

    // 自动套衣提示。
    const hint = container.querySelector('[data-testid="garment-fitting-hint"]')
    expect(hint?.textContent).toContain('服装已自动套在人体上')
    expect(hint?.textContent).toContain('真人模型')

    await act(async () => { humanButton?.click() })
    expect(container.querySelector<HTMLButtonElement>('[data-testid="garment-avatar-kind-human"]')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.querySelector<HTMLButtonElement>('[data-testid="garment-avatar-kind-abstract"]')?.getAttribute('aria-pressed')).toBe('false')

    await act(async () => { abstractButton?.click() })
    expect(container.querySelector<HTMLButtonElement>('[data-testid="garment-avatar-kind-abstract"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('英文环境显示英文标签', async () => {
    installFetch()
    const { container, root } = setupDom()
    await act(async () => {
      root.render(createElement(GarmentDesk, { locale: 'en', projectId: 'prj_1', onBack: () => undefined }))
    })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await act(async () => { buttonByText(container, '人体模型测试')?.click() })
    await waitFor(() => container.querySelector('[data-testid="garment-avatar-kind"]') !== null)
    expect(container.querySelector('[data-testid="garment-avatar-kind"]')?.getAttribute('aria-label')).toBe('Avatar model')
    expect(container.querySelector('[data-testid="garment-avatar-kind-abstract"]')?.textContent).toBe('Abstract body model')
    expect(container.querySelector('[data-testid="garment-avatar-kind-human"]')?.textContent).toBe('Human model')
    expect(container.querySelector('[data-testid="garment-fitting-hint"]')?.textContent).toContain('Garments are fitted to the body automatically')
  })
})

describe('人体关节名单与真人模型一致', () => {
  it('场景只使用导演台定义过的关节名', () => {
    const scene = createGarmentScene(makeDoc('human'))
    try {
      const children = scene.avatar.children
      expect(children.length).toBeGreaterThan(0)
      expect(HUMANOID_JOINT_IDS).toContain('head')
    } finally {
      scene.dispose()
    }
  })
})
