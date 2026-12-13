/**
 * dirty-analysis — 从 Transaction steps 推理标脏类型
 *
 * 根据变化的属性决定每个节点需要标记的 DirtyFlag
 */

import type { Step } from '@tomind/state'
import { UpdateNodeStep, InsertNodeStep, RemoveNodeStep } from '@tomind/state'
import { DirtyFlag } from './view-desc'

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object'
}

// ==================== 属性 → 标脏映射 ====================

/** style 子属性 → 额外标脏 */
const STYLE_LAYOUT_KEYS = new Set([
  'spacingMajor',
  'spacingMinor',
])

const STYLE_SIZE_KEYS = new Set([
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
])


// ==================== 分析结果 ====================

export interface DirtyAnalysis {
  /** 节点 ID → 标脏标记 */
  nodeFlags: Map<string, DirtyFlag>
  /** 是否需要全局刷新（所有节点都脏） */
  globalDirty: boolean
  /** 全局标脏标记（仅当 globalDirty=true 时有效） */
  globalFlag: DirtyFlag
}

// ==================== 辅助 ====================

/**
 * RemoveNodeStep 的真实父 id：优先构造参数 parentId；缺省回退 apply 记录
 * （_foundParentId 为私有运行时字段，鸭子读取——analyze 发生在 doc 已变更后，
 * 无法再反查树）。两处都拿不到时返回 null（保守：只走原全局重建路径）。
 */
function removedParentId(step: RemoveNodeStep): string | null {
  const s = step as unknown as { parentId?: string; _foundParentId?: string | null }
  return s.parentId ?? s._foundParentId ?? null
}

// ==================== 分析函数 ====================

/**
 * 分析 Transaction 的 steps，推理每个节点的标脏类型
 */
export function analyzeSteps(steps: readonly Step[]): DirtyAnalysis {
  const nodeFlags = new Map<string, DirtyFlag>()
  let globalDirty = false
  let globalFlag = DirtyFlag.CLEAN

  for (const step of steps) {
    if (step instanceof UpdateNodeStep) {
      const { nodeId, attrs, oldAttrs } = step
      let flag = analyzeAttrsChange(attrs, oldAttrs)

      // 特殊处理：compactLayoutModeLevel 变化 → 全局刷新
      if ('compactLayoutModeLevel' in attrs) {
        const oldLevel = oldAttrs['compactLayoutModeLevel'] || 'Third'
        const newLevel = attrs['compactLayoutModeLevel'] || 'Third'
        if (oldLevel !== newLevel) {
          globalDirty = true
          globalFlag = DirtyFlag.STYLE | DirtyFlag.LAYOUT | DirtyFlag.SIZE
          return { nodeFlags, globalDirty, globalFlag }
        }
      }

      if (flag !== DirtyFlag.CLEAN) {
        mergeFlag(nodeFlags, nodeId, flag)
      }
    } else if (step instanceof InsertNodeStep) {
      const { parentId, node } = step
      // 新节点标记 ALL
      mergeFlag(nodeFlags, node.id, DirtyFlag.ALL)
      // 父节点标记 CHILDREN
      mergeFlag(nodeFlags, parentId, DirtyFlag.CHILDREN)
    } else if (step instanceof RemoveNodeStep) {
      // removeNode 步骤：doc 此刻已是删除后状态，遍历定位真实父节点标 CHILDREN。
      // （历史 bug：只标被删节点自身——父与兄弟 ViewDesc 无人更新，
      // boundary/summary 下标漂移后 updateContent 不运行，盒永久冻结）
      const { nodeId } = step
      mergeFlag(nodeFlags, nodeId, DirtyFlag.ALL)
      const parentId = removedParentId(step)
      if (parentId) mergeFlag(nodeFlags, parentId, DirtyFlag.CHILDREN | DirtyFlag.CONTENT)
    }
    // setSelection, setViewport 不影响标脏
  }

  return { nodeFlags, globalDirty, globalFlag }
}

/**
 * 分析 attrs 变化，返回标脏标记
 */
function analyzeAttrsChange(
  attrs: Record<string, unknown>,
  oldAttrs: Record<string, unknown>,
): DirtyFlag {
  let flag = DirtyFlag.CLEAN

  for (const [key, newValue] of Object.entries(attrs)) {
    const oldValue = oldAttrs[key]
    if (newValue === oldValue) continue

    switch (key) {
      case 'style':
        flag |= analyzeStyleChange(newValue, oldValue)
        break

      case 'title':
        flag |= DirtyFlag.CONTENT | DirtyFlag.SIZE
        break

      case 'attributeTitle':
        // 富文本 title 与 plain title 同权：既重绘文字也重测尺寸
        flag |= DirtyFlag.CONTENT | DirtyFlag.SIZE
        break

      case 'collapsed':
        flag |= DirtyFlag.LAYOUT | DirtyFlag.SIZE | DirtyFlag.CHILDREN
        // 折叠/展开时父节点连线需要重画，标记父子都脏
        break

      case 'class':
        flag |= DirtyFlag.STYLE
        break

      case 'compactLayoutModeLevel':
        // 由调用方特殊处理
        break

      default:
        // 未登记键保守标 CONTENT|SIZE：宁可多测多画一帧，不可静默冻结画面
        // （attributeTitle 事故教训：旧默认只标 STYLE，富文本改完画布死静）
        flag |= DirtyFlag.CONTENT | DirtyFlag.SIZE
        break
    }
  }

  return flag
}

/**
 * 分析 style 子属性变化，返回标脏标记
 */
function analyzeStyleChange(
  newStyle: unknown,
  oldStyle: unknown,
): DirtyFlag {
  if (!isRecord(newStyle) && !isRecord(oldStyle)) return DirtyFlag.CLEAN
  if (!isRecord(newStyle) || !isRecord(oldStyle)) return DirtyFlag.STYLE | DirtyFlag.SIZE | DirtyFlag.LAYOUT
  return analyzeStyleChangeRecords(newStyle, oldStyle)
}

function analyzeStyleChangeRecords(
  newStyle: Record<string, unknown>,
  oldStyle: Record<string, unknown>,
): DirtyFlag {
  let flag = DirtyFlag.STYLE

  // 检查影响布局的属性
  for (const key of STYLE_LAYOUT_KEYS) {
    if (newStyle[key] !== oldStyle[key]) {
      flag |= DirtyFlag.LAYOUT
      break
    }
  }

  // 检查影响尺寸的属性
  for (const key of STYLE_SIZE_KEYS) {
    if (newStyle[key] !== oldStyle[key]) {
      flag |= DirtyFlag.SIZE
      break
    }
  }

  return flag
}

/**
 * 合并标脏标记到 Map
 */
function mergeFlag(map: Map<string, DirtyFlag>, nodeId: string, flag: DirtyFlag): void {
  const existing = map.get(nodeId) ?? DirtyFlag.CLEAN
  map.set(nodeId, existing | flag)
}
