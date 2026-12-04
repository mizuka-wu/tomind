import { createExtension } from '@tomind/core'
import type { ThemeData } from '@tomind/style'
import { COLOR_THEMES, SKELETON_THEMES, getColorTheme, getSkeletonTheme } from './theme-data'
import type { ColorThemeData } from './theme-data'

// ==================== 默认主题组合 ====================

/** 将颜色主题转为 ThemeData，并附带 colorFieldsMap（颜色变量表） */
function toColorThemeData(colorTheme: ColorThemeData): ThemeData {
  if (!colorTheme.colorFieldsMap) return colorTheme.theme
  return { ...colorTheme.theme, colorFieldsMap: colorTheme.colorFieldsMap }
}

function createPresetTheme(colorThemeId: string, skeletonThemeId: string) {
  const colorTheme = getColorTheme(colorThemeId)
  const skeletonTheme = getSkeletonTheme(skeletonThemeId)

  if (!colorTheme || !skeletonTheme) {
    console.warn(`[PresetThemeExtension] Theme not found: color=${colorThemeId}, skeleton=${skeletonThemeId}`)
    return null
  }

  return {
    id: `preset-${colorThemeId}-${skeletonThemeId}`,
    name: `Preset (${colorTheme.tags.join(', ')})`,
    color: toColorThemeData(colorTheme),
    skeleton: skeletonTheme.theme,
  }
}

// ==================== 预设主题列表 ====================

export const PRESET_THEMES: Record<string, { id: string; name: string; color: ThemeData; skeleton: ThemeData }> = {}

/**
 * SB preset 补丁（defaultstyles.ts:291-304）：在全部主题合成完成后应用。
 * tomind 对齐 = 打进 preset 的 color 层（composeTheme 中 color 最后合并）。
 * 不注入 DEFAULT_STYLES——那在主题层之前，会被主题键覆盖（层级错位）。
 */
function applySbDefaultPatches(skeleton: ThemeData, color: ThemeData): { skeleton: ThemeData; color: ThemeData } {
  const skel: Record<string, unknown> = { ...skeleton }
  const colr: Record<string, unknown> = { ...color }
  const touch = (t: Record<string, unknown>, cls: string, props?: Record<string, string>, del: string[] = []) => {
    const entry = (t[cls] ?? { id: `patch-${cls}` }) as { id?: string; properties?: Record<string, string> }
    const p = { ...(entry.properties ?? {}) }
    if (props) Object.assign(p, props)
    for (const k of del) delete p[k]
    t[cls] = { ...entry, properties: p }
  }
  // shapeClass 是骨架键，color 层 merge 不收 → 必须打骨架层（顺带删 skeleton 写的 borderWidth，
  // SB 的删键发生在合成后，tomind 只能在合成前对来源层动手）。
  // 复核（2026-12 实测链）：SB subTopic resolved border-line-width=2pt 只能是 **theme 层缺席**
  // 才可能借到 own line-width（skeleton 0pt 若保留会短路成 0）；mainTopic 的 0pt 保留即直传。
  // 曾一度误撤销本删除，实测 width diff 全部复现，此删除是必要的。
  touch(skel, 'subTopic', { shapeClass: 'underline' }, ['borderWidth'])
  // fillColor/fontColor 是颜色键且属 color 层动态键，打在 color 层（最后合并，动态清洗不碰显式声明）
  touch(colr, 'subTopic', { fillColor: 'none', fontColor: '#0A0E16' })
  touch(colr, 'centralTopic', { textAlign: 'center' })
  return { skeleton: skel as ThemeData, color: colr as ThemeData }
}

// SB 默认 = DEFAULT_SKELETON_THEME_ID ⊕ DEAFULT_COLOR_THEME_FOR_SNOWBRUSH
// （snowbrush constant.ts:3-6）。此前按 [0] 位挑错对，导致实弹对拍全图 styleDiff。
const SB_DEFAULT_COLOR_ID = 'f079c1b6-809d-4e96-a846-bac157e0b71f'
const SB_DEFAULT_SKELETON_ID = 'db4a5df4db39a8cd1310ea55ea'
const defaultColorTheme = getColorTheme(SB_DEFAULT_COLOR_ID) ?? COLOR_THEMES[0]
const defaultSkeletonTheme = getSkeletonTheme(SB_DEFAULT_SKELETON_ID) ?? SKELETON_THEMES[0]

if (defaultColorTheme && defaultSkeletonTheme) {
  const patched = applySbDefaultPatches(defaultSkeletonTheme.theme, toColorThemeData(defaultColorTheme))
  PRESET_THEMES['preset-default'] = {
    id: 'preset-default',
    name: 'Preset Default',
    color: patched.color,
    skeleton: patched.skeleton,
  }
}

// 深色主题（查找标签包含 "Dark" 的主题）
const darkColorTheme = COLOR_THEMES.find(t => t.tags.some(tag => tag.toLowerCase().includes('dark')))
if (darkColorTheme && defaultSkeletonTheme) {
  PRESET_THEMES['preset-dark'] = {
    id: 'preset-dark',
    name: 'Preset Dark',
    color: toColorThemeData(darkColorTheme),
    skeleton: defaultSkeletonTheme.theme,
  }
}

// 浅色主题（查找标签包含 "Light" 但不包含 "Dark" 的主题，避免匹配 "Light Dark"）
const lightColorTheme = COLOR_THEMES.find(t =>
  t.tags.some(tag => tag.toLowerCase().includes('light')) &&
  !t.tags.some(tag => tag.toLowerCase().includes('dark'))
)
if (lightColorTheme && defaultSkeletonTheme) {
  PRESET_THEMES['preset-light'] = {
    id: 'preset-light',
    name: 'Preset Light',
    color: toColorThemeData(lightColorTheme),
    skeleton: defaultSkeletonTheme.theme,
  }
}

// ==================== 扩展定义 ====================

interface PresetThemeOptions extends Record<string, unknown> {
  enabled?: boolean
  themeId?: string
}

const DEFAULT_THEME_ID = 'preset-default'

export const PresetThemeExtension = createExtension({
  name: 'presetTheme',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    themeId: DEFAULT_THEME_ID,
  } satisfies PresetThemeOptions,

  onCreate(ctx) {
    const workbook = ctx.getWorkbook()
    const styleEngine = workbook.styleEngine

    if (!styleEngine) return

    // 从 defaultOptions 读取配置（ctx.storage 为空因为没有 addStorage）
    const themeId = DEFAULT_THEME_ID
    const theme = PRESET_THEMES[themeId]

    if (!theme) {
      console.warn(`[PresetThemeExtension] Theme "${themeId}" not found`)
      return
    }

    styleEngine.loadTheme(theme)

    if (!styleEngine.getActiveThemeId()) {
      styleEngine.setActiveTheme(themeId)
    }
  },
})

export { COLOR_THEMES, SKELETON_THEMES, getColorTheme, getSkeletonTheme }
