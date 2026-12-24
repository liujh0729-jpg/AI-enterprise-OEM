/**
 * 3D 导演台场景编辑：对象的增删改、变换、锁定与隐藏（纯函数）。
 *
 * 所有编辑都通过 `withActiveShot` 作用于活动镜头；删除角色时级联删除其关键帧轨道。
 * 名称在同镜头内自动去重，与参考实现一致。
 */

import type { StageActor, StageDocument, StagePose, StageShot, StagePrimitive, Vec3 } from '../../../contract/stage.ts'
import { withActiveShot } from './keyframes.ts'

/** 人形默认姿态：自然站立。 */
export function defaultPose(): StagePose {
  return { clip: 'idle', phase: 0, continuousMotion: false, rigRoot: [0, 0, 0], joints: {} }
}

function uniqueName(shot: StageShot, base: string): string {
  const taken = new Set(shot.actors.map(actor => actor.name))
  if (!taken.has(base)) return base
  for (let index = 2; ; index += 1) {
    const candidate = `${base} ${index}`
    if (!taken.has(candidate)) return candidate
  }
}

function actorId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

export function addActor(
  document: StageDocument,
  kind: 'humanoid' | 'primitive',
  color?: string,
  primitive: StagePrimitive = 'box',
): StageDocument {
  return withActiveShot(document, (shot) => {
    const actor: StageActor = kind === 'humanoid'
      ? {
        id: actorId('actor'),
        name: uniqueName(shot, '人物'),
        kind: 'humanoid',
        bodyType: 'standard',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        color: color ?? '#e8e3d8',
        pose: defaultPose(),
      }
      : {
        id: actorId('prop'),
        name: uniqueName(shot, '物体'),
        kind: 'primitive',
        primitive,
        position: [1.5, 0.5, 0],
        rotation: [0, 0, 0],
        scale: [1, 1, 1],
        color: color ?? '#9a968c',
      }
    return { ...shot, actors: [...shot.actors, actor] }
  })
}

/** 往活动镜头加一个模型 actor（模型文件在项目内，经 /drama-media 提供）。 */
export function addModelActor(document: StageDocument, name: string, file: string, color = '#ddd8cc'): { document: StageDocument; actor: StageActor } {
  let actor: StageActor | null = null
  const next = withActiveShot(document, (shot) => {
    const created: StageActor = {
      id: actorId('model'),
      name: uniqueName(shot, name.replace(/\.[^./\\]+$/u, '') || '模型'),
      kind: 'model',
      modelRef: { type: 'file', file },
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      color,
    }
    actor = created
    return { ...shot, actors: [...shot.actors, created] }
  })
  if (actor === null) throw new Error('没有可用的镜头：请先新建或打开一个 3D 场景')
  return { document: next, actor }
}

/** 删除对象并级联删除轨道；引用了它的关键帧剪贴板由调用方负责。 */
export function removeActor(document: StageDocument, actorId: string): StageDocument {
  return withActiveShot(document, (shot) => {
    const actorTracks = Object.fromEntries(Object.entries(shot.actorTracks).filter(([id]) => id !== actorId))
    return { ...shot, actors: shot.actors.filter(actor => actor.id !== actorId), actorTracks }
  })
}

export function duplicateActor(document: StageDocument, sourceId: string): StageDocument {
  return withActiveShot(document, (shot) => {
    const source = shot.actors.find(actor => actor.id === sourceId)
    if (!source) return shot
    const copy: StageActor = {
      ...structuredClone(source),
      id: actorId(source.kind === 'humanoid' ? 'actor' : 'prop'),
      name: uniqueName(shot, `${source.name} 副本`),
      position: [source.position[0] + 0.6, source.position[1], source.position[2] + 0.6] as Vec3,
    }
    const track = shot.actorTracks[source.id]
    const actorTracks = track
      ? {
        ...shot.actorTracks,
        [copy.id]: track.map(key => ({ ...key, position: [key.position[0] + 0.6, key.position[1], key.position[2] + 0.6] as Vec3 })),
      }
      : shot.actorTracks
    return { ...shot, actors: [...shot.actors, copy], actorTracks }
  })
}

/** 部分更新：只覆盖给出的字段。 */
export function updateActor(
  document: StageDocument,
  actorId: string,
  patch: Partial<Pick<StageActor, 'name' | 'color' | 'position' | 'rotation' | 'scale' | 'locked' | 'hidden' | 'pose' | 'primitive' | 'bodyType'>>,
): StageDocument {
  return withActiveShot(document, shot => ({
    ...shot,
    actors: shot.actors.map(actor => (actor.id === actorId ? { ...actor, ...patch } : actor)),
  }))
}

/** 旋转归零、缩放归一、贴地（按当前变换后的包围盒最低点）。 */
export function resetActorTransform(document: StageDocument, actorId: string, mode: 'rotation' | 'scale' | 'ground'): StageDocument {
  const shot = document.shots.find(item => item.id === document.activeShotId)
  const actor = shot?.actors.find(item => item.id === actorId)
  if (!actor) return document
  if (mode === 'rotation') return updateActor(document, actorId, { rotation: [0, 0, 0] })
  if (mode === 'scale') return updateActor(document, actorId, { scale: [1, 1, 1] })
  // 人形脚底约在 y=0；几何体半高随缩放变化。贴地只调整 y。
  const halfHeight = actor.kind === 'humanoid' ? 0 : Math.abs(actor.scale[1]) * 0.5
  return updateActor(document, actorId, { position: [actor.position[0], halfHeight, actor.position[2]] })
}

/** 相机参数更新（位置/旋转/焦距/画幅）。 */
export function updateCamera(document: StageDocument, patch: Partial<StageShot['camera']>): StageDocument {
  return withActiveShot(document, shot => ({ ...shot, camera: { ...shot.camera, ...patch } }))
}

/** 光照参数更新；镜头与文档各存一份，文档级是默认值。 */
export function updateLighting(document: StageDocument, patch: Partial<StageShot['lighting']>): StageDocument {
  const next = withActiveShot(document, shot => ({ ...shot, lighting: { ...shot.lighting, ...patch } }))
  return { ...next, lighting: { ...document.lighting, ...patch } }
}

/** 参考图更新；传 null 清除。 */
export function updateReference(document: StageDocument, reference: StageShot['reference'] | null): StageDocument {
  return withActiveShot(document, (shot) => {
    if (reference === null) {
      const { reference: _removed, ...rest } = shot
      return rest
    }
    return reference === undefined ? shot : { ...shot, reference }
  })
}
