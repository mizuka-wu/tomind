/**
 * Style 模块 — 主题管理 + 样式计算
 *
 * 核心组件：
 * - StyleEngine: 主题管理器 + 样式计算引擎
 * - classifyNode: 从 doc 树推断节点类型
 * - DEFAULT_STYLES: 默认样式值
 * - ThemePackage: 主题包接口
 *
 * 使用示例：
 * ```ts
 * import { StyleEngine, classifyNode, DEFAULT_STYLES } from '@/core/style'
 *
 * const engine = new StyleEngine()
 *
 * // 加载预设主题
 * engine.loadTheme({
 *   id: 'preset-dark',
 *   skeleton: skeletonTheme,
 *   color: colorTheme,
 * })
 *
 * // 设置为当前主题
 * engine.setActiveTheme('preset-dark')
 *
 * // 计算节点样式
 * const style = engine.computeStyle(state, topicId)
 * ```
 */

// 核心引擎
export { StyleEngine } from './style-engine'
export type { ThemePackage } from './style-engine'

// 工具函数
export { classifyNode, getParentId, findById } from './classify'

// SB 的结构类常量表 + 子分支生效结构解析（layout 的 child-structure.ts 从这里 re-export）
export {
  SC,
  EXPOSED_STRUCTURE,
  MAP_LIKE_STRUCTURES,
  ATTACHED_EXPOSED_STRUCTURE,
  LEFT_EXPOSED_STRUCTURE,
  RIGHT_EXPOSED_STRUCTURE,
  TOP_EXPOSED_STRUCTURE,
  DOWN_EXPOSED_STRUCTURE,
  TREE_LEFT_EXPOSED_STRUCTURE,
  TREE_RIGHT_EXPOSED_STRUCTURE,
  TREE_TABLE_EXPOSED_STRUCTURE,
  TREE_TABLE_GROUP_LIST,
  MATRIX_GROUP_LIST,
  TABLE_LIKE_STRUCTURE_LIST,
  SIMILAR_STRUCTURE_MAP,
  getAvailableChildStructure,
  resolveChildStructure,
  getStartDirectionOf,
  isHorizontalStart,
} from './structure-class'
export type { StructureClass } from './structure-class'
export { isThemeClassEntry, resolveColorVariables } from './style-types'

// 默认样式
export { DEFAULT_STYLES, COMPACT_LAYOUT_PARAMS, getDefaultStyle, defaultStyleEntry } from './default-styles'

// 类型定义
export type {
  StyleValue,
  ResolvedStyle,
  LeaferStyle,
  ThemeData,
  ThemeClassEntry,
  StyleComputeOptions,
  NodeType,
} from './style-types'

// 样式键常量
export {
  COLOR_KEYS,
  SKELETON_KEYS,
  ALL_STYLE_KEYS,
  COLOR_KEY_SET,
  SKELETON_KEY_SET,
  ALL_STYLE_KEY_SET,
  isColorKey,
  isSkeletonKey,
  isStyleKey,
  getKeyCategory,
} from './style-keys'
export type {
  ColorKey,
  SkeletonKey,
  StyleKey,
} from './style-keys'

// 样式转换器（双向转换）
export {
  normalizeColor,
  serializeColor,
  parseUnit,
  serializeUnit,
  parseStrokeDash,
  serializeStrokeDash,
  normalizeTextAlign,
  serializeTextAlign,
  normalizeFontWeight,
  serializeFontWeight,
  normalizeOpacity,
  serializeOpacity,
  parseTransform,
  serializeTransform,
  normalizeStyleObject,
  serializeStyleObject,
} from './style-converter'
export type { TransformValues } from './style-converter'