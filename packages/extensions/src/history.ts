/**
 * HistoryExtension — Undo/Redo 扩展
 *
 * 包装 @tomind/plugins 的 HistoryState + HistoryPlugin：
 * - 注册 history.undo / history.redo / history.canUndo / history.canRedo 命令
 * - 注册 Mod-z / Mod-Shift-z 快捷键
 * - 自动将 dispatch 的 Transaction 入栈
 *
 * 依赖 @tomind/plugins 的 createHistoryPlugin / HistoryState / createUndoTransaction / createRedoTransaction
 */

import { createExtension, Transaction, PluginKey } from '@tomind/core'
import type { SheetState, ExtensionContext, Plugin } from '@tomind/core'
import {
  HistoryState,
  createHistoryPlugin,
  createUndoTransaction,
  createRedoTransaction,
} from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'history.undo': { desc: '撤销一步', returns: '成功响应带最新 doc；栈空 422' },
  'history.redo': { desc: '重做一步', returns: '同 undo' },
  'history.canUndo': { desc: '查询：可撤销吗（ok 字段即答案）', returns: '可=ok:true；不可=422' },
  'history.canRedo': { desc: '查询：可重做吗（ok 字段即答案）', returns: '同 canUndo' },
}

// ==================== 类型 ====================

export interface HistoryOptions extends Record<string, unknown> {
  enabled?: boolean
  maxDepth?: number
}

// ==================== PluginKey ====================
/** History 插件键（全局唯一） */
export const historyPluginKey = new PluginKey<HistoryState>('history')
// ==================== 工具函数 ====================

/** 从 SheetState 中获取 HistoryState（boundary cast 集中于此） */
function getHistory(state: SheetState): HistoryState | undefined {
  const s = state.field(historyPluginKey)
  return (s && typeof s === 'object') ? s as HistoryState : undefined
}

// ==================== Extension ====================

export const HistoryExtension = createExtension<HistoryOptions>({
  name: 'history',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    maxDepth: 100,
  },

  onCreate(ctx: ExtensionContext<any, any>) {
    // 自带 state plugin 注册（registerPlugin 幂等去重）——历史上本扩展
    // 只注册命令不挂 state field，state.field(historyPluginKey) 恒
    // undefined，undo/redo 在真实装配下从未生效（e2e 坐实）。
    // maxDepth 与 defaultOptions 对齐（onCreate 无 options 通道，见 types 备注）。
    ctx.registerPlugin(createHistoryPluginWithKey(100))

    // 注册 undo 命令
    ctx.registerCommand<SheetState>('history.undo', (state, dispatch: ((tr: unknown) => void) | null) => {
      if (!dispatch) return true
      const sheetState = state
      const history = getHistory(sheetState)
      if (!history || !history.canUndo) return false

      const doc = sheetState.doc
      const undoTr = createUndoTransaction(history, doc)
      if (!undoTr) return false

      dispatch(undoTr)
      return true
    }, CMD_DOCS['history.undo'])

    // 注册 redo 命令
    ctx.registerCommand<SheetState>('history.redo', (state, dispatch: ((tr: unknown) => void) | null) => {
      if (!dispatch) return true
      const sheetState = state
      const history = getHistory(sheetState)
      if (!history || !history.canRedo) return false

      const redoTr = createRedoTransaction(history)
      if (!redoTr) return false

      dispatch(redoTr)
      return true
    }, CMD_DOCS['history.redo'])

    // 注册 canUndo 检查命令
    ctx.registerCommand<SheetState>('history.canUndo', (state) => {
      const sheetState = state
      const history = getHistory(sheetState)
      return history?.canUndo ?? false
    }, CMD_DOCS['history.canUndo'])

    // 注册 canRedo 检查命令
    ctx.registerCommand<SheetState>('history.canRedo', (state) => {
      const sheetState = state
      const history = getHistory(sheetState)
      return history?.canRedo ?? false
    }, CMD_DOCS['history.canRedo'])
  },

  destroy() {
    // 清理（HistoryState 由 Plugin 管理，无需手动清理）
  },
})

// ==================== Plugin 工厂 ====================

/**
 * 创建 History Plugin（传给 SheetEditor 的 plugins 选项）
 *
 * @example
 * ```ts
 * const editor = new SheetEditor({
 *   plugins: [createHistoryPluginWithKey()],
 *   extensions: [HistoryExtension, ...],
 * })
 * ```
 */
export function createHistoryPluginWithKey(maxDepth = 100): Plugin<HistoryState> {
  return createHistoryPlugin(historyPluginKey, { maxDepth })
}

