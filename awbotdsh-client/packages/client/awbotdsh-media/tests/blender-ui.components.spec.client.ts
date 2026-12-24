/**
 * Blender-ui components rendered to static markup (same approach as the
 * stage-editor spec): props in, markup out, no render machinery.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  AreaTree,
  ColorField,
  ContextMenu,
  DragNumberField,
  EditorFrame,
  MenuBar,
  OperatorSearch,
  PanelBlock,
  Slider,
  StatusBar,
  TabStrip,
  ThemeRoot,
  ToastStack,
  Toggle,
  Tooltip,
  TreeList,
} from '../src/client/blender-ui/index.ts'
import { splitArea, type AreaSplit } from '../src/client/blender-ui/geometry.ts'
import { createAreaLeaf } from '../src/client/blender-ui/geometry.ts'

const render = (element: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(element)

describe('theme and areas', () => {
  const tree: AreaSplit = splitArea({
    kind: 'split', id: 'root', orientation: 'horizontal',
    children: [createAreaLeaf('a'), createAreaLeaf('b')], sizes: [1, 1],
  }, 'b', 'vertical', 's', 'c') as AreaSplit

  it('marks the theme scope with its mode', () => {
    const html = render(createElement(ThemeRoot, { theme: 'light' }, 'x'))
    expect(html).toContain('data-bui-theme="light"')
    expect(html).toContain('x')
  })

  it('keeps an external className (it does not look it up in its own CSS module)', () => {
    const html = render(createElement(ThemeRoot, { className: 'external-host-class' }, 'x'))
    expect(html).toContain('external-host-class')
    expect(html).toContain('data-bui-theme="dark"')
  })

  it('renders one slot per area and one separator per split edge', () => {
    const html = render(createElement(AreaTree, { node: tree, renderArea: (id: string) => createElement('i', null, id) }))
    // Three leaves plus the nested split wrapper.
    expect(html.match(/area-slot/g)).toHaveLength(4)
    expect(html.match(/role="separator"/g)).toHaveLength(2)
    expect(html).toContain('>a<')
    expect(html).toContain('>b<')
    expect(html).toContain('>c<')
  })

  it('renders a single area without separators', () => {
    const html = render(createElement(AreaTree, { node: createAreaLeaf('only'), renderArea: () => 'body' }))
    expect(html).toContain('body')
    expect(html).not.toContain('separator')
  })
})

describe('editor frame and tabs', () => {
  it('shows the active editor type and tab strip', () => {
    const html = render(createElement(EditorFrame, {
      type: 'view3d',
      types: [{ id: 'view3d', label: '3D View' }, { id: 'outliner', label: 'Outliner' }],
      onTypeChange: () => undefined,
      tabs: [{ id: 't1', label: 'Scene', closable: true }, { id: 't2', label: 'Cam' }],
      activeTab: 't1',
      onActivateTab: () => undefined,
      onCloseTab: () => undefined,
    }, 'body'))
    expect(html).toContain('3D View')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('Scene')
    expect(html).toContain('Close tab')
    expect(html).toContain('body')
  })

  it('renders tabs without close buttons when no handler exists', () => {
    const html = render(createElement(TabStrip, { tabs: [{ id: 'x', label: 'X', closable: true }], onActivate: () => undefined }))
    expect(html).not.toContain('Close tab')
  })
})

describe('menus', () => {
  it('lists menubar labels', () => {
    const html = render(createElement(MenuBar, {
      menus: [{ id: 'file', label: 'File', entries: [{ kind: 'item', id: 'save', label: 'Save' }] }],
    }))
    expect(html).toContain('File')
    expect(html).toContain('role="menubar"')
  })

  it('renders a dropdown with separators, checks, shortcuts and disabled rows', () => {
    const html = render(createElement(ContextMenu, {
      position: { x: 10, y: 20 },
      onClose: () => undefined,
      entries: [
        { kind: 'item', id: 'a', label: 'Alpha', checked: true, shortcut: 'Ctrl+A' },
        { kind: 'separator', id: 's' },
        { kind: 'item', id: 'b', label: 'Beta', disabled: true },
        { kind: 'item', id: 'c', label: 'Gamma', submenu: [{ kind: 'item', id: 'c1', label: 'Child' }] },
      ],
    }))
    expect(html).toContain('Alpha')
    expect(html).toContain('Ctrl+A')
    expect(html).toContain('menuitemcheckbox')
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain('role="separator"')
    expect(html).toContain('disabled')
    expect(html).toContain('aria-haspopup="menu"')
  })

  it('shows nothing without a position', () => {
    expect(render(createElement('div', null, createElement(ContextMenu, { entries: [{ kind: 'item', id: 'a', label: 'A' }], position: null, onClose: () => undefined })))).not.toContain('menu')
  })
})

describe('operator search', () => {
  it('renders groups, categories and shortcut hints', () => {
    const html = render(createElement(OperatorSearch, {
      operators: [
        { id: 'view.front', label: 'View Front', category: 'View' },
        { id: 'view.top', label: 'View Top', category: 'View' },
      ],
      bindings: [{ id: 'k', chord: { key: 'F3' }, operator: 'view.front' }],
      onExecute: () => undefined,
      onClose: () => undefined,
    }))
    expect(html).toContain('View Front')
    expect(html).toContain('search-group')
    expect(html).toContain('F3')
    expect(html).toContain('role="dialog"')
  })
})

describe('widgets', () => {
  it('renders a drag number field with label, unit and value', () => {
    const html = render(createElement(DragNumberField, { label: 'X', value: 1.25, onChange: () => undefined, unit: 'm' }))
    expect(html).toContain('X')
    expect(html).toContain('1.25m')
    expect(html).toContain('role="slider"')
    expect(html).toContain('role="spinbutton"')
  })

  it('normalizes the color field value', () => {
    const html = render(createElement(ColorField, { label: 'Base', value: '#ABC', onChange: () => undefined }))
    expect(html).toContain('#aabbcc')
    expect(html).toContain('type="color"')
  })

  it('fills the slider track by ratio and shows the value', () => {
    const html = render(createElement(Slider, { value: 25, min: 0, max: 100, onChange: () => undefined }))
    expect(html).toContain('width:25%')
    expect(html).toContain('25')
    expect(html).toContain('role="slider"')
  })

  it('marks toggles on and renders their label', () => {
    const on = render(createElement(Toggle, { checked: true, onChange: () => undefined, label: 'Enabled' }))
    expect(on).toContain('toggle-on')
    expect(on).toContain('Enabled')
    expect(render(createElement(Toggle, { checked: false, onChange: () => undefined }))).not.toContain('toggle-on')
  })

  it('renders a tooltip only when hovered state is reachable; static markup hides it', () => {
    const html = render(createElement(Tooltip, { text: 'Tip', children: createElement('b', null, 'target') }))
    expect(html).toContain('target')
    expect(html).not.toContain('role="tooltip"')
  })
})

describe('panels and lists', () => {
  it('renders a panel body only when open', () => {
    const open = render(createElement(PanelBlock, { id: 'p', title: 'Transform', open: true, onToggle: () => undefined }, 'body'))
    expect(open).toContain('Transform')
    expect(open).toContain('body')
    expect(open).toContain('aria-expanded="true"')
    const closed = render(createElement(PanelBlock, { id: 'p', title: 'Transform', open: false, onToggle: () => undefined }, 'body'))
    expect(closed).not.toContain('body')
  })

  it('renders expanded tree rows with visibility and lock slots', () => {
    const html = render(createElement(TreeList, {
      nodes: [{ id: 'root', label: 'Root', visible: true, locked: false, children: [{ id: 'child', label: 'Child' }] }],
      expanded: new Set(['root']),
      selected: new Set(['child']),
      onToggleExpand: () => undefined,
      onSelect: () => undefined,
      onToggleVisible: () => undefined,
      onToggleLocked: () => undefined,
    }))
    expect(html).toContain('Root')
    expect(html).toContain('Child')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('aria-level="2"')
    expect(html).toContain('Hide')
    expect(html).toContain('Lock')
  })

  it('shows the empty text for an empty tree', () => {
    const html = render(createElement(TreeList, {
      nodes: [], expanded: new Set<string>(), selected: new Set<string>(),
      onToggleExpand: () => undefined, onSelect: () => undefined, emptyText: 'Empty scene',
    }))
    expect(html).toContain('Empty scene')
  })
})

describe('status bar and toasts', () => {
  it('renders status items and the right slot', () => {
    const html = render(createElement(StatusBar, {
      items: [{ id: 'sel', text: '2 selected', hint: 'Ctrl+A' }],
      right: 'v1',
    }))
    expect(html).toContain('2 selected')
    expect(html).toContain('Ctrl+A')
    expect(html).toContain('v1')
  })

  it('renders toasts by level and dismiss buttons', () => {
    const onDismiss = vi.fn()
    const html = render(createElement(ToastStack, {
      toasts: [{ id: 'a', message: 'Saved', level: 'success' }, { id: 'b', message: 'Failed', level: 'error' }],
      onDismiss,
    }))
    expect(html).toContain('toast-success')
    expect(html).toContain('toast-error')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Dismiss')
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('renders nothing for an empty toast stack', () => {
    expect(render(createElement(ToastStack, { toasts: [], onDismiss: () => undefined }))).toBe('')
  })
})
