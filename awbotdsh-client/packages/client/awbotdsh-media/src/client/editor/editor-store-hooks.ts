/**
 * 把 `editor-store` 的裸快照源接到 React：组件只调用 hook，不自己接订阅。
 */
import { useSyncExternalStore } from 'react'
import type { EditorStoreSnapshot } from './editor-store.js'

/** `EditorStore` 的只读订阅面：渲染层只需要快照与订阅。 */
export interface EditorSnapshotSource {
  readonly getSnapshot: () => EditorStoreSnapshot
  readonly subscribe: (listener: () => void) => () => void
}

export function useEditorSnapshot(store: EditorSnapshotSource): EditorStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
