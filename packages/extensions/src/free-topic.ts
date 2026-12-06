/**
 * FreeTopicExtension — 双击画布空白 → 自由主题闭环
 *
 * - `topic.addFree { position, title? }`：自由主题挂 doc 的 children.detached 槽，
 *   attrs.position 为**中央主题盒原点相对**坐标（布局引擎 detached-placement 消费）。
 * - 入口：canvas DOM dblclick → layout 盒命中判定，命中任何节点则跳过；
 *   空白 → 画布坐标换算成中央原点相对坐标执行命令，随后自动改名（Xmind 行为）。
 * 布局落位早已存在（packages/layout/src/detached-placement.ts），本扩展只补命令与入口。
 */

import { createExtension, Transaction, InsertNodeStep, parseArgs, createAttributeTitleFromPlainText } from '@tomind/core'
import type { ExtensionContext, NodeDesc, SheetState } from '@tomind/core'
import { type ViewLike, getViewLike } from './shared-types'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'topic.addFree': { desc: '在选中节点旁添加自由主题（独立于主干）' },
}

interface AddFreeParams {
  position?: { x: number; y: number }
  title?: string
}

function generateId(): string {
  return `topic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export const FreeTopicExtension = createExtension<Record<string, unknown>, Record<string, unknown>>({
  name: 'free-topic',
  type: 'extension',

  onCreate(ctx: ExtensionContext<Record<string, unknown>, Record<string, unknown>>) {
    const canEdit = () => ctx.getWorkbook()?.editable !== false

    // ==================== topic.addFree ====================
    ctx.registerCommand<SheetState>('topic.addFree', (
      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const p = parseArgs<AddFreeParams>(params)
      if (!dispatch) return true

      const id = generateId()
      const title = p?.title ?? '自由主题'
      const position = p?.position ?? { x: 200, y: 140 }
      const node: NodeDesc = {
        id,
        type: 'topic',
        attrs: {
          title,
          attributeTitle: createAttributeTitleFromPlainText(title),
          position: { x: position.x, y: position.y },
        },
        children: {},
      }
      let tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(sheetState.doc.id, node, undefined, 'detached'),
      ])
      tr = tr.setSelection({ elements: [{ id, type: 'topic' }] })
      dispatch(tr)
      // 插完直接改名（与 addParent 同款交互）
      ;(ctx as unknown as { emit: (e: string, p: unknown) => void }).emit('edit:start', { nodeId: id, node })
      return true
    }, CMD_DOCS['topic.addFree'])
  },

  // DOM 接线属视图生命周期（架构铁律：onCreate 零浏览器 API，headless 执行面）
  onDOMMount(ctx: ExtensionContext<Record<string, unknown>, Record<string, unknown>>) {
    const canEdit = () => ctx.getWorkbook()?.editable !== false
    // ==================== 空白 dblclick 入口 ====================
    let canvas: HTMLElement | null = null
    let handler: ((e: MouseEvent) => void) | null = null

    const tryWire = (): boolean => {
      const view = getViewLike(ctx) as ViewLike | null
      const container = ctx.query<HTMLElement>('getContainer')
        ?? (view as unknown as { $el?: HTMLElement })?.$el ?? null
      canvas = container?.querySelector?.('canvas') ?? null
      if (!canvas) return false

      // document 级 dblclick：canvas 上的点击可能先被 leafer/tap 链消化，
      // DOM dblclick 冒泡到 document 最稳；坐标用 canvas rect 换算。
      handler = (e: MouseEvent) => {
        if (!canEdit() || !canvas) return
        const rect = canvas.getBoundingClientRect()
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return
        const offsetX = e.clientX - rect.left
        const offsetY = e.clientY - rect.top
        const sheet = ctx.getWorkbook()?.getActiveSheet?.() as { state?: SheetState } | undefined
        const state = sheet?.state
        const viewNow = getViewLike(ctx)
        const layout = viewNow?.layoutEngine?.getLayoutResult?.() as
          { nodes?: Map<string, { x: number; y: number; width: number; height: number }> } | undefined
        if (!state || !layout?.nodes) return

        // 画布坐标 → layout 坐标（tree pan = Σ 平移层）
        const app = viewNow?.app as any
        let panX = 0, panY = 0
        let n: any = app?.tree
        while (n) { panX += n.x ?? 0; panY += n.y ?? 0; n = n.parent }
        const wx = offsetX - panX
        const wy = offsetY - panY

        // 命中任何已布局节点（含主题/part 盒）→ 不是空白
        for (const nl of layout.nodes.values()) {
          if (wx >= nl.x && wx <= nl.x + nl.width && wy >= nl.y && wy <= nl.y + nl.height) return
        }

        // 自由主题 position = 中央主题盒原点相对
        const center = layout.nodes.get(state.doc.id)
        const pos = center
          ? { x: Math.round(wx - center.x), y: Math.round(wy - center.y) }
          : { x: Math.round(wx), y: Math.round(wy) }
        ctx.executeCommand('topic.addFree', { position: pos })
      }
      document.addEventListener('dblclick', handler)
      return true
    }

    // view/app 在 onCreate 时序里可能未就绪：rAF 重试挂载
    let attempts = 0
    const retry = () => {
      if (tryWire() || attempts++ > 120) return
      requestAnimationFrame(retry)
    }
    retry()

    return () => {
      if (handler) document.removeEventListener('dblclick', handler)
    }
  },
})
