/**
 * StyleOpsExtension — 节点样式读写命令（样式面板/拷贝样式的命令引擎）
 *
 * - node.setStyle { nodeId?, style }：白名单 style 键合入 attrs（单 tr，undo 一步）
 *   节点级覆盖走 SB 同款直写路径：style-engine 读 attrs[key]（style-engine.ts:84）
 * - node.getStyle { nodeId? }：读回当前生效的节点级覆盖（dry-run 查询）
 *
 * 键名 = @tomind/style style-keys 白名单子集（渲染层实际消费的）。
 */
import {
  createExtension, parseArgs, Transaction, UpdateNodeStep,
  getAttributeTitle, getPlainTextFromAttributeTitle, createAttributeTitleFromPlainText,
  applyStyleToAttributeTitle,
} from '@tomind/core'
import type { SheetState, ExtensionContext } from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'node.setStyle': { desc: '设置/合并节点样式', args: { nodeId: 'string?', style: 'object — fillColor/borderColor/lineWidth… 键值，null 删键' } },
  'style.copy': { desc: '复制节点样式到内存剪贴板', args: { nodeId: 'string?' } },
  'style.paste': { desc: '把剪贴板样式贴到节点集', args: { nodeIds: 'string[]? — 缺省当前选中' } },
  'title.applyStyle': { desc: '给标题文本区间应用富文本样式', args: { nodeId: 'string?', range: '[number, number]? — 字符区间，缺省全文', style: 'object — bold/italic/color/fontSize…' } },
  'title.clearStyle': { desc: '清除标题富文本样式', args: { nodeId: 'string?' } },
  'marker.addPriority': {
    desc: '给选中主题添加优先级标记 priority-N（同族互斥替换，重复同键幂等；Vana Cmd+1~7）',
    args: { index: 'number — 1-7 对应 priority-1..7 图标', nodeId: 'string? — 缺省用当前选中，可多选' },
  },
}

/** 渲染层消费的节点级样式键（与 style-keys.ts 对齐） */
const STYLE_KEY_WHITELIST = new Set([
  'fillColor', 'fillPattern', 'fillGradient',
  'borderColor', 'borderWidth', 'borderPattern',
  'shapeClass', 'shapeCorner',
  'lineColor', 'lineWidth', 'linePattern',
  'foreColor', 'fontSize', 'fontWeight', 'fontStyle', 'textAlignment',
])

function findInTree(node: any, id: string): any {
  if (!node) return null
  if (node.id === id) return node
  for (const key of Object.keys(node.children ?? {})) {
    for (const c of (node.children as Record<string, any[]>)[key] ?? []) {
      const hit = findInTree(c, id)
      if (hit) return hit
    }
  }
  return null
}

function getSelectedNodeId(state: SheetState): string | null {
  const els = (state as any).selection?.elements
  return els?.[0]?.id ?? null
}

function getSelectedIds(state: SheetState): string[] {
  const els = (state as any).selection?.elements ?? []
  return els.map((e: any) => e.id).filter(Boolean)
}

/** 样式剪贴板（模块级：跨 editor setup/teardown 存活，同一次会话内粘贴） */
let styleClipboard: Record<string, unknown> | null = null

export const StyleOpsExtension = createExtension<{ enabled?: boolean }>({
  name: 'style-ops',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    // node.setStyle — 白名单样式键合入 attrs
    ctx.registerCommand<SheetState>('node.setStyle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      const p = parseArgs<{ nodeId?: string; style?: Record<string, unknown> }>(params)
      const nodeId = p?.nodeId ?? getSelectedNodeId(state)
      if (!nodeId || !p?.style) return false

      const target = findInTree(state.doc, nodeId)
      if (!target) return false

      const merged: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(p.style)) {
        if (STYLE_KEY_WHITELIST.has(k)) merged[k] = v
      }
      // boundary/summary 键位映射：SB 渲染器吃 lineColor/linePattern（borderColor/
      // borderPattern 是 topic 键）；shapeClass 对框类无意义不写
      if (target.type === 'boundary' || target.type === 'summary') {
        if (merged.borderColor !== undefined) { merged.lineColor = merged.borderColor; delete merged.borderColor }
        if (merged.borderPattern !== undefined) { merged.linePattern = merged.borderPattern; delete merged.borderPattern }
        delete merged.shapeClass
        delete merged.shapeCorner
      }
      if (Object.keys(merged).length === 0) return false

      if (!dispatch) return true
      // 渲染吃 attrs.style 嵌套（style-engine 层1 user style 最高优先级），
      // attrs 顶层 style 键不参与样式 resolution —— 必须 merge 进 style 对象
      const prevUser = ((target.attrs as Record<string, unknown>)?.style ?? {}) as Record<string, unknown>
      ctx.dispatch(new Transaction(state.doc).setAttrs(nodeId, {
        style: { ...prevUser, ...merged },
      }))
      return true
    }, CMD_DOCS['node.setStyle'])

    // style.copy — 选中节点样式 → 剪贴板
    ctx.registerCommand<SheetState>('style.copy', (state, _dispatch, params?: unknown) => {
      const p = parseArgs<{ nodeId?: string }>(params)
      const nodeId = p?.nodeId ?? getSelectedNodeId(state)
      if (!nodeId) return false
      const style = getNodeStyle(state.doc, nodeId)
      if (!style || Object.keys(style).length === 0) return false
      styleClipboard = style
      return true
    }, CMD_DOCS['style.copy'])

    // style.paste — 剪贴板样式 → 全部选中主题（单 tr，undo 一步）
    ctx.registerCommand<SheetState>('style.paste', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!styleClipboard) return false
      const p = parseArgs<{ nodeIds?: string[] }>(params)
      const ids = p?.nodeIds?.length ? p.nodeIds : getSelectedIds(state)
      const valid = ids.filter(id => findInTree(state.doc, id))
      if (valid.length === 0) return false
      if (!dispatch) return true
      let tr = new Transaction(state.doc)
      for (const id of valid) {
        const node = findInTree(state.doc, id)
        const prevUser = ((node?.attrs as Record<string, unknown>)?.style ?? {}) as Record<string, unknown>
        tr = tr.setAttrs(id, { style: { ...prevUser, ...styleClipboard } })
      }
      ctx.dispatch(tr)
      return true
    }, CMD_DOCS['style.paste'])

    // title.applyStyle — 富文本选区样式（range 缺省 = 整题）
    ctx.registerCommand<SheetState>('title.applyStyle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      const p = parseArgs<{ nodeId?: string; range?: [number, number]; style?: Record<string, string | number> }>(params)
      const nodeId = p?.nodeId ?? getSelectedNodeId(state)
      if (!nodeId || !p?.style || Object.keys(p.style).length === 0) return false
      const target = findInTree(state.doc, nodeId)
      if (!target) return false

      const current = getAttributeTitle(target.attrs as Record<string, unknown>)
      const plain = getPlainTextFromAttributeTitle(current)
      const s = Math.max(0, Math.min(p?.range?.[0] ?? 0, plain.length))
      const e = Math.max(s, Math.min(p?.range?.[1] ?? plain.length, plain.length))
      if (plain.length === 0) return false

      if (!dispatch) return true
      const next = applyStyleToAttributeTitle(current, plain, s, e, p.style)
      // title 镜像同步 plain（渲染/搜索依赖 plain）
      ctx.dispatch(new Transaction(state.doc).setAttrs(nodeId, {
        attributeTitle: next,
        title: getPlainTextFromAttributeTitle(next),
      }))
      return true
    }, CMD_DOCS['title.applyStyle'])

    // title.clearStyle — 清除全部富文本样式回 plain（href 等挂链信息一并清）
    ctx.registerCommand<SheetState>('title.clearStyle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      const p = parseArgs<{ nodeId?: string }>(params)
      const nodeId = p?.nodeId ?? getSelectedNodeId(state)
      if (!nodeId) return false
      const target = findInTree(state.doc, nodeId)
      if (!target) return false
      const current = getAttributeTitle(target.attrs as Record<string, unknown>)
      const plain = getPlainTextFromAttributeTitle(current)

      if (!dispatch) return true
      ctx.dispatch(new Transaction(state.doc).setAttrs(nodeId, {
        attributeTitle: createAttributeTitleFromPlainText(plain),
        title: plain,
      }))
      return true
    }, CMD_DOCS['title.clearStyle'])

    // marker.addPriority — 优先级标记（Vana Cmd+1~7；渲染读 attrs.markers: {id}[]）
    ctx.registerCommand<SheetState>('marker.addPriority', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { index, nodeId } = parseArgs<{ index?: number; nodeId?: string }>(params ?? {})
      if (typeof index !== 'number' || index < 1 || index > 7) return false
      const doc = state.doc
      if (!doc) return false
      const ids = nodeId
        ? [nodeId]
        : (state.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id)
      if (ids.length === 0) return false

      const markerId = `priority-${index}`
      const steps: unknown[] = []
      for (const id of ids) {
        const node = doc.id === id ? doc : findInTree(doc, id)
        if (!node) continue
        const orig = ((node.attrs ?? {}).markers ?? []) as Array<{ id: string }>
        if (orig.some(mm => mm.id === markerId)) continue // 已是该标记，幂等跳过（查原数组非过滤后）
        const markers = orig.filter(mm => !mm.id.startsWith('priority-'))
        steps.push(new UpdateNodeStep(
          id,
          { markers: [...markers, { id: markerId }] },
          { markers: (node.attrs ?? {}).markers },
        ))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps as never))
      return true
    }, CMD_DOCS['marker.addPriority'])
  },
})

/** 读回节点级样式覆盖（面板回显 / 拷贝样式用，非命令） */
export function getNodeStyle(doc: any, nodeId: string): Record<string, unknown> | null {
  const target = findInTree(doc, nodeId)
  if (!target) return null
  const user = (target.attrs as Record<string, unknown> | undefined)?.style as Record<string, unknown> | undefined
  if (!user) return {}
  const out: Record<string, unknown> = {}
  for (const k of STYLE_KEY_WHITELIST) {
    if (user[k] !== undefined) out[k] = user[k]
  }
  return out
}
