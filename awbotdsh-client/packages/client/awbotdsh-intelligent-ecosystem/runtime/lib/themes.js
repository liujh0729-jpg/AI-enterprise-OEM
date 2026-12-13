export const THEME_FORMAT = 'awbotdsh-small-world-theme'
export const THEME_SCHEMA_VERSION = 1
export const THEME_COLOR_KEYS = [
  'background', 'surface', 'mutedSurface', 'foreground', 'foregroundMuted', 'border',
  'primary', 'primarySoft', 'success', 'warning', 'error',
]
export const MAX_THEME_PACKAGE_BYTES = 65536

const palette = (background, surface, mutedSurface, foreground, foregroundMuted, border, primary, primarySoft, success, warning, error) =>
  ({ background, surface, mutedSurface, foreground, foregroundMuted, border, primary, primarySoft, success, warning, error })

const PRESETS = [
  {
    id: 'indigo',
    name: { zh: '靛蓝晨光', en: 'Indigo Morning' },
    description: { zh: '清爽、明亮的经典配色', en: 'A clean and bright classic palette' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#f7f9fc', '#ffffff', '#eef3f9', '#101828', '#475467', '#e4eaf2', '#4f46e5', '#eef2ff', '#15803d', '#b45309', '#b42318'),
      dark: palette('#07111f', '#0b1627', '#101d31', '#eaf2ff', '#a5b4ca', '#213149', '#a5b4fc', '#172554', '#4ade80', '#fbbf24', '#fda29b'),
    },
  },
  {
    id: 'ocean',
    name: { zh: '海盐薄荷', en: 'Sea Salt' },
    description: { zh: '通透的青绿色海岸氛围', en: 'A transparent coastal teal atmosphere' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#f4fbfa', '#ffffff', '#e7f5f3', '#102a2a', '#466363', '#cfe5e1', '#0f766e', '#e0f2f1', '#15803d', '#a16207', '#be123c'),
      dark: palette('#071918', '#0b211e', '#102d29', '#e6fffb', '#9fc7c0', '#1d3f39', '#5eead4', '#123d37', '#4ade80', '#fbbf24', '#fda4af'),
    },
  },
  {
    id: 'forest',
    name: { zh: '林间来信', en: 'Forest Letter' },
    description: { zh: '柔和自然的草木绿色', en: 'Soft, natural botanical greens' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#f7f9f3', '#ffffff', '#edf3e4', '#202b1d', '#52614b', '#dce5d1', '#3f6212', '#edf5df', '#15803d', '#a16207', '#be123c'),
      dark: palette('#11170d', '#182013', '#212c1b', '#f0f7e8', '#b1bfa5', '#33412b', '#a3e635', '#2b3d17', '#86efac', '#fcd34d', '#fda4af'),
    },
  },
  {
    id: 'sunset',
    name: { zh: '落日陶土', en: 'Sunset Clay' },
    description: { zh: '温暖松弛的橙色光影', en: 'Warm, relaxed orange light' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#fff8f3', '#ffffff', '#fff0e5', '#2d1b16', '#745b4b', '#f0dfd1', '#c2410c', '#ffedd5', '#15803d', '#a16207', '#be123c'),
      dark: palette('#1c100b', '#28170f', '#361e13', '#fff3e9', '#d1ad96', '#4d2d1e', '#fdba74', '#4a2513', '#86efac', '#fcd34d', '#fda4af'),
    },
  },
  {
    id: 'rose',
    name: { zh: '蔷薇暮色', en: 'Rose Dusk' },
    description: { zh: '细腻优雅的玫瑰色调', en: 'A delicate, elegant rose palette' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#fdf7fa', '#ffffff', '#faeaf1', '#301d27', '#755560', '#efd9e3', '#be185d', '#fce7f3', '#15803d', '#a16207', '#b42318'),
      dark: palette('#1c0d15', '#29121e', '#381b29', '#fff0f7', '#d6aabc', '#563045', '#f9a8d4', '#4c1c35', '#86efac', '#fcd34d', '#fda4af'),
    },
  },
  {
    id: 'graphite',
    name: { zh: '石墨极简', en: 'Graphite Minimal' },
    description: { zh: '克制专注的中性灰阶', en: 'Restrained, focused neutral tones' },
    author: 'AWBotDSH',
    modes: {
      light: palette('#f7f7f8', '#ffffff', '#eeeef1', '#18181b', '#5f5f6b', '#dedee5', '#52525b', '#ececef', '#15803d', '#a16207', '#b42318'),
      dark: palette('#09090b', '#131316', '#1d1d21', '#f4f4f5', '#adaeb8', '#303036', '#d4d4d8', '#27272a', '#86efac', '#fcd34d', '#fda4af'),
    },
  },
]

export const THEME_PRESETS = PRESETS.map(theme => ({ format: THEME_FORMAT, schemaVersion: THEME_SCHEMA_VERSION, ...theme }))

const byId = new Map(THEME_PRESETS.map(theme => [theme.id, theme]))

function fail(message) { throw new Error(message) }
function record(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function exactKeys(value, keys) { return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)) }
function cleanText(value, field, max, required = true) {
  if (typeof value !== 'string') fail(`${field} 必须是字符串`)
  const result = value.trim()
  if ((required && !result) || result.length > max || /[\u0000-\u001f\u007f]/.test(result)) fail(`${field} 格式不正确`)
  return result
}
function localized(value, field) {
  if (!exactKeys(value, ['zh', 'en'])) fail(`${field} 必须同时提供 zh 和 en`)
  return { zh: cleanText(value.zh, `${field}.zh`, 60), en: cleanText(value.en, `${field}.en`, 60) }
}
function cleanColor(value, field) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) fail(`${field} 必须是六位十六进制颜色`)
  return value.toLowerCase()
}
function luminance(color) {
  const channels = color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
}
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((left, right) => right - left)
  return (light + 0.05) / (dark + 0.05)
}
function validatePalette(palette, field) {
  for (const surface of ['background', 'surface']) {
    if (contrast(palette.foreground, palette[surface]) < 4.5 || contrast(palette.foregroundMuted, palette[surface]) < 4.5) {
      fail(`${field} 的正文和背景对比度不足 4.5:1`)
    }
  }
  if (contrast(palette.primary, palette.surface) < 4.5 || contrast(palette.primary, palette.primarySoft) < 4.5) {
    fail(`${field} 的主色与卡片或浅色背景对比度不足 4.5:1`)
  }
}
function cleanPalette(value, field) {
  if (!exactKeys(value, THEME_COLOR_KEYS)) fail(`${field} 必须且只能包含主题包模板中的颜色字段`)
  const palette = Object.fromEntries(THEME_COLOR_KEYS.map(key => [key, cleanColor(value[key], `${field}.${key}`)]))
  validatePalette(palette, field)
  return palette
}

export function normalizeTheme(value) {
  if (!exactKeys(value, ['format', 'schemaVersion', 'id', 'name', 'description', 'author', 'modes'])) fail('主题包字段不完整或包含不支持的字段')
  if (value.format !== THEME_FORMAT || value.schemaVersion !== THEME_SCHEMA_VERSION) fail('不支持的主题包格式或版本')
  if (typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{2,47}$/.test(value.id) || byId.has(value.id)) fail('主题 ID 须为 3–48 位小写字母、数字或连字符，且不能与预设主题重名')
  if (!exactKeys(value.modes, ['light', 'dark'])) fail('主题包必须同时提供 light 和 dark 配色')
  return {
    format: THEME_FORMAT,
    schemaVersion: THEME_SCHEMA_VERSION,
    id: value.id,
    name: localized(value.name, 'name'),
    description: localized(value.description, 'description'),
    author: cleanText(value.author, 'author', 60),
    modes: { light: cleanPalette(value.modes.light, 'modes.light'), dark: cleanPalette(value.modes.dark, 'modes.dark') },
  }
}

export function parseThemePackage(content) {
  if (typeof content === 'string' && Buffer.byteLength(content, 'utf8') > MAX_THEME_PACKAGE_BYTES) fail('主题包不能超过 64 KB')
  if (typeof content !== 'string' || !content.trim()) fail('主题包内容为空')
  let value
  try { value = JSON.parse(content) } catch { fail('主题包不是有效的 JSON 文件') }
  return normalizeTheme(value)
}

export function getThemeTemplate() {
  return {
    format: THEME_FORMAT,
    schemaVersion: THEME_SCHEMA_VERSION,
    id: 'my-theme',
    name: { zh: '我的主题', en: 'My Theme' },
    description: { zh: '在这里描述你的主题', en: 'Describe your theme here' },
    author: 'Your Name',
    modes: structuredClone(THEME_PRESETS[0].modes),
  }
}

export function listThemes(store) {
  const custom = store.db.prepare("SELECT value FROM meta WHERE key LIKE 'theme_custom:%' ORDER BY key").all()
    .map(row => parseThemePackage(row.value))
  return [...THEME_PRESETS, ...custom]
}

export function getThemeState(store) {
  const themes = listThemes(store)
  const requested = store.setting('theme', 'indigo')
  const activeId = themes.some(theme => theme.id === requested) ? requested : 'indigo'
  return { themes, activeId, theme: themes.find(theme => theme.id === activeId) || THEME_PRESETS[0] }
}

export function setTheme(store, id) {
  const state = getThemeState(store)
  if (!state.themes.some(theme => theme.id === id)) fail('主题不存在')
  store.setSetting('theme', id)
  return getThemeState(store)
}

export function importTheme(store, content) {
  const theme = parseThemePackage(content)
  store.transaction(() => {
    store.set(`theme_custom:${theme.id}`, JSON.stringify(theme))
    store.setSetting('theme', theme.id)
  })
  return getThemeState(store)
}
