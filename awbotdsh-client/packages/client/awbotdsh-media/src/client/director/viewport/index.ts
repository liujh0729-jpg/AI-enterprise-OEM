/**
 * 视口编辑器的公开入口。
 */

export { ViewportEditor, type ShadingMode, type ViewportEditorProps, type ViewportTransform } from './ViewportEditor.tsx'
export {
  axisDirection, beginAxisDrag, dragTransform, eulerMatrix, nextSelection, rayFromCamera,
  rectContains, rectFromPoints, screenToNdc, snapAngle, snapValue,
  type AxisDragStart, type GizmoAxis, type GizmoMode, type GizmoSpace, type Ray, type TransformStart,
} from './gizmo.ts'
export {
  DEFAULT_ORBIT_VIEW, VIEWPORT_LAYOUTS, VIEW_PRESETS, aabbCenter, aabbOf, aabbRadius, focus, frontView, initialViewFor,
  layoutViews, localView, orbit, orbitFromPosition, orbitPosition, pan, resetViewState, topView, viewDirection, zoom, zoomStep,
  type Aabb, type OrbitState, type StandardView, type ViewportLayoutId,
} from './navigation.ts'
export {
  AXIS_COLORS, SAFE_AREA, aspectOf, axisTicks, fitFrame, framePercent, frameRect, gridPlan,
  planVideoSync, referenceLayout, referenceTime, safeRects, statsText, thirdsLines,
  type FrameRect, type FrameSize, type GridPlan, type VideoSyncPlan, type ViewportStats,
} from './overlay.ts'
export {
  boxContainsPoint, boxCorners, boxesInRect, boxesIntersect, hoverTarget, pickTopmost,
  projectBox, projectPoint,
  type Mat4, type PickCandidate, type ProjectedPoint, type ScreenBox, type Vec3, type ViewportSize,
} from './picking.ts'
