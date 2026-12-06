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
  'topic.applyTextStyle': { desc: '选中态文本样式直打（Vana Cmd+B/I/U 语义：作用选中主题整标题，免入编辑态；多选单事务 undo 一步）', args: { mark: 'string — "bold" | "italic" | "underline" | "strikethrough"', on: 'boolean? — true 加上（缺省）false 移除', nodeId: 'string? — 缺省用当前选中，可多选' } },
  'topic.changeCase': { desc: '大小写批量改写（读当前标题写回纯文本，富文本标记将被展平）', args: { case: 'string — "uppercase" | "lowercase" | "capitalize"（词首字母大写）', nodeId: 'string? — 缺省用当前选中，可多选' } },
  'topic.changeFontSize': { desc: '标题字号步进（Vana Shift+Cmd+./, 等价面；基准=当前 fo:font-size 或 14）', args: { delta: 'number? — 步进像素，缺省 +2（负数缩小）', min: 'number? — 下限，缺省 10', max: 'number? — 上限，缺省 72', nodeId: 'string? — 缺省用当前选中，可多选' } },
  'topic.applyPresetStyle': { desc: '一键预设样式（Vana Shift+Alt+1/2/3：veryImportant 红粗 / important 橙 / crossOut 删除线；再次同 preset 撤销回默认）', args: { preset: 'string — "veryImportant" | "important" | "crossOut"', nodeId: 'string? — 缺省用当前选中，可多选' } },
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

    // ==================== 选中态文本样式组（Vana "Edit Text & Style" 类） ====================
    // 全部多选批处理：选中主题整标题 range，单 Transaction → undo 一步整批还原

    const selectedTopicIds = (state: SheetState, nodeId?: string): string[] =>
      nodeId ? [nodeId] : (state.selection?.elements ?? [])
        .filter((e: any) => e.type === 'topic').map((e: any) => e.id)

    // topic.applyTextStyle — bold/italic/underline/strikethrough 整标题直打
    const MARK_TO_FO: Record<string, [string, string, string]> = {
      bold: ['fo:font-weight', 'bold', 'normal'],
      italic: ['fo:font-style', 'italic', 'normal'],
      underline: ['fo:text-decoration', 'underline', 'none'],
      strikethrough: ['fo:text-decoration', 'line-through', 'none'],
    }
    ctx.registerCommand<SheetState>('topic.applyTextStyle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { mark, on = true, nodeId } = parseArgs<{ mark?: string; on?: boolean; nodeId?: string }>(params ?? {})
      const fo = mark ? MARK_TO_FO[mark] : undefined
      if (!fo) return false
      const doc = state.doc
      if (!doc) return false
      const steps: unknown[] = []
      for (const id of selectedTopicIds(state, nodeId)) {
        const target = findInTree(doc, id)
        if (!target) continue
        const current = getAttributeTitle(target.attrs as Record<string, unknown>)
        const plain = getPlainTextFromAttributeTitle(current)
        if (plain.length === 0) continue
        const next = applyStyleToAttributeTitle(current, plain, 0, plain.length, { [fo[0]]: on ? fo[1] : fo[2] })
        steps.push(new UpdateNodeStep(id,
          { attributeTitle: next, title: getPlainTextFromAttributeTitle(next) },
          { attributeTitle: (target.attrs ?? {}).attributeTitle, title: (target.attrs ?? {}).title }))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps as never))
      return true
    }, CMD_DOCS['topic.applyTextStyle'])

    // topic.changeCase — 大小写三态（展平富文本，desc 已注明）
    ctx.registerCommand<SheetState>('topic.changeCase', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { case: kase, nodeId } = parseArgs<{ case?: string; nodeId?: string }>(params ?? {})
      if (!kase || !['uppercase', 'lowercase', 'capitalize'].includes(kase)) return false
      const doc = state.doc
      if (!doc) return false
      const steps: unknown[] = []
      for (const id of selectedTopicIds(state, nodeId)) {
        const target = findInTree(doc, id)
        if (!target) continue
        const plain = getPlainTextFromAttributeTitle(getAttributeTitle(target.attrs as Record<string, unknown>))
        let nextPlain = plain
        if (kase === 'uppercase') nextPlain = plain.toUpperCase()
        else if (kase === 'lowercase') nextPlain = plain.toLowerCase()
        else nextPlain = plain.replace(/\S+/g, w => w[0]!.toUpperCase() + w.slice(1).toLowerCase())
        if (nextPlain === plain || !plain) continue
        const next = createAttributeTitleFromPlainText(nextPlain)
        steps.push(new UpdateNodeStep(id,
          { attributeTitle: next, title: nextPlain },
          { attributeTitle: (target.attrs ?? {}).attributeTitle, title: (target.attrs ?? {}).title }))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps as never))
      return true
    }, CMD_DOCS['topic.changeCase'])

    // topic.changeFontSize — 字号步进（写全标题 fo:font-size；基准 unit 现值或 14）
    ctx.registerCommand<SheetState>('topic.changeFontSize', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { delta = 2, min = 10, max = 72, nodeId } = parseArgs<{ delta?: number; min?: number; max?: number; nodeId?: string }>(params ?? {})
      const doc = state.doc
      if (!doc) return false
      const steps: unknown[] = []
      for (const id of selectedTopicIds(state, nodeId)) {
        const target = findInTree(doc, id)
        if (!target) continue
        const current = getAttributeTitle(target.attrs as Record<string, unknown>)
        const plain = getPlainTextFromAttributeTitle(current)
        if (!plain) continue
        const first = (Array.isArray(current) ? current[0] : null) as Record<string, unknown> | null
        const base = Number(first?.['fo:font-size']) || 14
        const nextSize = Math.min(max, Math.max(min, base + delta))
        if (nextSize === base) continue
        const next = applyStyleToAttributeTitle(current, plain, 0, plain.length, { 'fo:font-size': nextSize })
        steps.push(new UpdateNodeStep(id,
          { attributeTitle: next, title: getPlainTextFromAttributeTitle(next) },
          { attributeTitle: (target.attrs ?? {}).attributeTitle, title: (target.attrs ?? {}).title }))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps as never))
      return true
    }, CMD_DOCS['topic.changeFontSize'])

    // topic.applyPresetStyle — VeryImportant/Important/CrossOut（同族互斥，重按撤销该族键）
    const PRESETS: Record<string, { apply: Record<string, string>; clear: Record<string, string> }> = {
      veryImportant: { apply: { 'fo:color': '#F5222D', 'fo:font-weight': 'bold' }, clear: { 'fo:color': '', 'fo:font-weight': 'normal' } },
      important: { apply: { 'fo:color': '#FA8C16' }, clear: { 'fo:color': '' } },
      crossOut: { apply: { 'fo:text-decoration': 'line-through' }, clear: { 'fo:text-decoration': 'none' } },
    }
    ctx.registerCommand<SheetState>('topic.applyPresetStyle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { preset, nodeId } = parseArgs<{ preset?: string; nodeId?: string }>(params ?? {})
      const ps = preset ? PRESETS[preset!] : undefined
      if (!ps) return false
      const doc = state.doc
      if (!doc) return false
      const steps: unknown[] = []
      for (const id of selectedTopicIds(state, nodeId)) {
        const target = findInTree(doc, id)
        if (!target) continue
        const current = getAttributeTitle(target.attrs as Record<string, unknown>)
        const plain = getPlainTextFromAttributeTitle(current)
        if (!plain) continue
        const first = (Array.isArray(current) ? current[0] : null) as Record<string, unknown> | null
        // 已是该 preset（主键匹配）→ 撤销该族
        const probeKey = Object.keys(ps.apply)[0]!
        const isActive = first?.[probeKey] === ps.apply[probeKey]
        const style = isActive ? ps.clear : ps.apply
        const next = applyStyleToAttributeTitle(current, plain, 0, plain.length, style)
        steps.push(new UpdateNodeStep(id,
          { attributeTitle: next, title: getPlainTextFromAttributeTitle(next) },
          { attributeTitle: (target.attrs ?? {}).attributeTitle, title: (target.attrs ?? {}).title }))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps as never))
      return true
    }, CMD_DOCS['topic.applyPresetStyle'])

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
