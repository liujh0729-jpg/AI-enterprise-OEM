/**
 * Blender-style presentation components for the media client.
 *
 * Pure display layer: every component takes plain data and callbacks, never
 * `ctx`, a store handle, or a framework hook. Business logic stays outside.
 */

export { ThemeRoot, type BlenderTheme, type ThemeRootProps } from './theme.tsx'
export {
  AreaTree,
  type AreaTreeProps,
} from './areas.tsx'
export {
  areaRects,
  collectAreaIds,
  createAreaLeaf,
  findArea,
  findSplit,
  isAreaSplit,
  MIN_AREA_SIZE,
  normalizeSizes,
  pixelsToWeight,
  removeArea,
  resizeSplit,
  splitArea,
  type AreaLeaf,
  type AreaNode,
  type AreaOrientation,
  type AreaPlacement,
  type AreaRect,
  type AreaSplit,
} from './geometry.ts'
export {
  EditorFrame,
  TabStrip,
  type EditorFrameProps,
  type EditorTypeOption,
  type TabItem,
  type TabStripProps,
} from './frame.tsx'
export {
  ContextMenu,
  DropdownMenu,
  MenuBar,
  type ContextMenuProps,
  type DropdownMenuProps,
  type MenuBarProps,
  type MenuDefinition,
  type MenuEntry,
} from './menus.tsx'
export {
  OperatorSearch,
  type OperatorSearchProps,
} from './operator-search.tsx'
export {
  activeBindings,
  bindingPriority,
  formatChord,
  matchKey,
  normalizeKey,
  shortcutOf,
  upsertBinding,
  type ContextStack,
  type KeyBinding,
  type KeyChord,
  type KeyModifiers,
} from './keymap.ts'
export {
  fuzzyPositions,
  fuzzyScore,
  groupByCategory,
  registerOperator,
  searchOperators,
  type OperatorDefinition,
  type OperatorMatch,
} from './operators.ts'
export {
  ColorField,
  DragNumberField,
  SearchBox,
  Select,
  Slider,
  Toggle,
  Tooltip,
  type ColorFieldProps,
  type DragNumberFieldProps,
  type FieldProps,
  type SearchBoxProps,
  type SelectOption,
  type SelectProps,
  type SliderProps,
  type ToggleProps,
  type TooltipProps,
} from './widgets.tsx'
export {
  PanelBlock,
  TreeList,
  type PanelBlockProps,
  type TreeNode,
  type TreeListProps,
} from './panel-blocks.tsx'
export {
  StatusBar,
  ToastStack,
  type StatusBarProps,
  type StatusItem,
  type ToastItem,
  type ToastLevel,
  type ToastStackProps,
} from './status-bar.tsx'
export { clamp, cx, descendantIds, formatNumber, normalizeHexColor, parseHexColor, snap } from './shared.ts'
