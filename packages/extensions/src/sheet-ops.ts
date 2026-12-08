/**
 * SheetOpsExtension — 多画布命令层（Vana addSheet/previousSheet/nextSheet）
 *
 * - sheet.add / sheet.setActive / sheet.remove / sheet.next / sheet.prev
 * - DOM pane 编排解耦：宿主经 query('createSheetPane' | 'showSheetPane' | 'removeSheetPane') 提供
 *   （demo 的 SheetBarUIExtension 实现；headless 无 pane 时 createSheetPane 缺席 → sheet.add 拒绝）
 * - 真值键：Cmd+Alt+N 新建、Shift+Cmd+[ / ] 上/下一画布（keymap 绑）
 */

import { createExtension, parseArgs } from '@tomind/core'
import type { ExtensionContext } from '@tomind/core'
import { SheetState } from '@tomind/state'

/** ctx.getWorkbook() 宿主中 sheet 操作面的单点窄化（对应 WorkbookEditor 实现） */
interface SheetOpsHost {
  addSheet(config: { id: string; name: string; state: SheetState; dom: HTMLElement }): unknown
  removeSheet(id: string): void
  setActiveSheet(id: string): void
  getSheetList(): Array<{ id: string; name: string }>
  readonly activeSheetId: string | null
}

const genId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

const emptySheetDoc = () => ({
  id: genId('root'),
  type: 'topic',
  attrs: { title: '中心主题', structureClass: 'org.xmind.ui.map.unbalanced', topicPositioning: 'fixed' },
  children: { attached: [], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
})

export const SheetOpsExtension = createExtension({
  name: 'sheet-ops',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
      // 单点收窄：extension 包零依赖设计不含 sheet 操作面，宿主真实实现
  // WorkbookEditor 有这些方法（addSheet(SheetConfig) 等），按实现签名建模
  const wb = () => ctx.getWorkbook() as unknown as SheetOpsHost | null

    // sheet.add — 新建画布并切入
    ctx.registerCommand('sheet.add', (_state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { name } = parseArgs<{ name?: string }>(params ?? {})
      const workbook = wb()
      if (!workbook) return false
      const list = workbook.getSheetList?.() ?? []
      const id = genId('sheet')
      const dom = ctx.query<HTMLElement>('createSheetPane', id)
      if (!dom) return false
      const sheetName = name ?? `画布 ${list.length + 1}`
      try {
        workbook.addSheet({ id, name: sheetName, state: SheetState.create({ doc: emptySheetDoc() as never }), dom })
      } catch { return false }
      workbook.setActiveSheet(id)
      ctx.query('showSheetPane', id)
      return true
    }, { desc: '新建画布并切换过去（需宿主提供 pane 容器）', args: { name: 'string? — 画布名，缺省"画布 N"' } })

    // sheet.setActive — 切画布
    ctx.registerCommand('sheet.setActive', (_state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { id } = parseArgs<{ id?: string }>(params ?? {})
      const workbook = wb()
      if (!id || !workbook) return false
      const exists = (workbook.getSheetList?.() ?? []).some((s: { id: string }) => s.id === id)
      if (!exists) return false
      if (workbook.activeSheetId === id) return false
      workbook.setActiveSheet(id)
      ctx.query('showSheetPane', id)
      return true
    }, { desc: '切换活动画布（点击标签栏/快捷键循环均走此命令）', args: { id: 'string — 目标画布 id' } })

    // sheet.remove — 关画布（最后一个不许关；关后落相邻）
    ctx.registerCommand('sheet.remove', (_state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { id } = parseArgs<{ id?: string }>(params ?? {})
      const workbook = wb()
      if (!id || !workbook) return false
      const list = workbook.getSheetList?.() ?? []
      if (list.length <= 1) return false
      const idx = list.findIndex((s: { id: string }) => s.id === id)
      if (idx < 0) return false
      const neighbor = list[idx === 0 ? 1 : idx - 1]!
      const wasActive = workbook.activeSheetId === id
      workbook.removeSheet(id)
      ctx.query('removeSheetPane', id)
      if (wasActive) {
        workbook.setActiveSheet(neighbor.id)
        ctx.query('showSheetPane', neighbor.id)
      }
      return true
    }, { desc: '关闭画布（仅剩最后一个时拒绝；关闭活动画布自动落到相邻画布）', args: { id: 'string — 目标画布 id' } })

    // sheet.next / sheet.prev — 循环切换
    const step = (dir: 1 | -1) => {
      const workbook = wb()
      const list = workbook?.getSheetList?.() ?? []
      if (list.length < 2) return false
      const cur = list.findIndex(s => s.id === workbook?.activeSheetId)
      const next = list[(((cur + dir) % list.length) + list.length) % list.length]
      return ctx.executeCommand('sheet.setActive', { id: next!.id })
    }
    ctx.registerCommand('sheet.next', (_state, dispatch) => {
      if (!dispatch) return true
      return step(1)
    }, { desc: '切到下一个画布（循环）', args: {} })
    ctx.registerCommand('sheet.prev', (_state, dispatch) => {
      if (!dispatch) return true
      return step(-1)
    }, { desc: '切到上一个画布（循环）', args: {} })

    return () => {
      for (const n of ['sheet.add', 'sheet.setActive', 'sheet.remove', 'sheet.next', 'sheet.prev']) ctx.unregisterCommand(n)
    }
  },
})
