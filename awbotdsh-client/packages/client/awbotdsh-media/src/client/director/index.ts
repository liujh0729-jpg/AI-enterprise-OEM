/**
 * Blender 式 3D 导演台（多编辑器工作台）的公开入口。
 */

export { DirectorDesk, type DirectorDeskProps } from './DirectorDesk.tsx'
export { EDITOR_TYPES, WORKSPACES, editorOf, workspaceLayout, type EditorKind, type WorkspaceDefinition } from './workspaces.ts'
export { renderEditorContent, JOINT_LABELS, type EditorContext } from './editors.ts'
