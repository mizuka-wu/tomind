/**
 * WebMCP — 把 workbook 命令层暴露成浏览器内 MCP tools（W3C WebMCP 草案）
 *
 * 页面即工具生产者：document.modelContext.registerTool（原生缺失时官方 polyfill 兜底）。
 * 消费方：Chrome 内置 agent / MCP-B 扩展 / 测试脚本 getTools()+executeTool()。
 * 工具面（稳定门面，命令细节走 toMCPTools 自描述目录）：
 *   tomind_get_state / tomind_list_commands / tomind_execute_command /
 *   tomind_set_doc / tomind_add_sheet / tomind_switch_sheet
 */

import { installWebMCP } from '@w3c/webmcp-polyfill'
import { createAttributeTitleFromPlainText } from '@tomind/schema'
import { SheetState, Transaction } from '@tomind/state'
import type { WorkbookEditor } from '@tomind/editor'

interface TreeInput { title?: string; id?: string; attrs?: Record<string, unknown>; children?: TreeInput[]; detached?: TreeInput[] }

const uid = () => (crypto.randomUUID?.() ?? 'n-' + Math.random().toString(36).slice(2, 10))

function treeToNodeDesc(t: TreeInput): any {
  const title = String(t.title ?? '')
  const attrs: Record<string, unknown> = { title, attributeTitle: createAttributeTitleFromPlainText(title), ...(t.attrs ?? {}) }
  // 叶子也须带 children:{attached:[]}（SheetState.buildNodeMap walk 对 undefined children 不设防）
  // detached 槽=自由定位主题（attrs.position 必填，layout detached-placement 消费；
  // type 保持 'topic'——槽位定语义，正规建法见 free-topic.ts，乱改 type 打崩渲染）
  const children: Record<string, any[]> = { attached: (t.children ?? []).map(treeToNodeDesc) }
  if (t.detached?.length) children.detached = t.detached.map(treeToNodeDesc)
  const node: any = { id: t.id ?? uid(), type: 'topic', attrs, children }
  return node
}

function nodeSummary(n: any): any {
  const attrs = n.attrs ?? {}
  const out: any = { id: n.id, title: String(attrs.title ?? '') }
  const keep: Record<string, unknown> = {}
  if (attrs.note) keep.note = attrs.note
  if (attrs.link) keep.link = attrs.link
  if (attrs.image) keep.image = { url: String((attrs.image as any).url ?? '').slice(0, 48), width: (attrs.image as any).width, height: (attrs.image as any).height }
  if (attrs.labels) keep.labels = attrs.labels
  if (attrs.markers) keep.markers = attrs.markers
  if (Object.keys(keep).length) out.attrs = keep
  const kids = n.children?.attached ?? []
  if (kids.length) out.children = kids.map(nodeSummary)
  return out
}

function sheetIdOf(workbook: WorkbookEditor, sheet: any): string | null {
  if (!sheet) return null
  for (const id of workbook.getSheetIds()) {
    if (workbook.getSheet(id) === sheet) return id
  }
  return null
}

function describeSelection(sheet: any): any[] {
  return (sheet?.state?.selection?.elements ?? []).map((e: any) => ({ type: e.type, id: e.id }))
}

function describeState(workbook: WorkbookEditor) {
  const active = workbook.getActiveSheet()
  const sheets: any[] = []
  // workbook 无公开列表 API 时用已知 id 探（addSheet 记录在 __tomindSheets）
  const ids: string[] = (window as any).__tomindSheetIds ?? []
  for (const id of ids) {
    const s = workbook.getSheet(id)
    if (s) sheets.push({ id, name: (s as any)._name ?? (s as any).name ?? id })
  }
  return {
    sheets,
    activeSheetId: sheetIdOf(workbook, active),
    selection: describeSelection(active),
    tree: active ? nodeSummary(active.state.doc) : null,
  }
}

function activeCommandManager(workbook: WorkbookEditor): any {
  // 嵌入态单 manager 架构：命令注册在 workbook 层；standalone 兜底 sheet 私有表
  const wb: any = workbook
  return wb.extensionManager?.commandManager ?? wb.getActiveSheet()?.commandManager ?? null
}

export function setupWebMCP(workbook: WorkbookEditor): void {
  installWebMCP()
  const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
  if (!mc) {
    console.warn('[demo][webmcp] modelContext unavailable — tools skipped')
    return
  }

  const reg = (tool: any) => {
    try { mc.registerTool(tool) } catch (e) { console.warn('[demo][webmcp] register failed:', tool.name, e) }
  }

  reg({
    name: 'tomind_get_state',
    description: '读取当前思维导图状态：sheet 列表、活动 sheet、选中节点、主题树摘要（id/title/note/link/image/labels）。只读。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async execute() {
      return describeState(workbook)
    },
  })

  reg({
    name: 'tomind_list_commands',
    description: '列出当前 sheet 全部可用编辑命令（name/description/inputSchema），供 tomind_execute_command 挑选。只读。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    async execute() {
      const em: any = (workbook as any).extensionManager
      const catalog = em?.getCommandCatalog?.() ?? []
      if (catalog.length) return { commands: catalog }
      const mgr = activeCommandManager(workbook)
      return { commands: mgr?.toMCPTools?.() ?? [] }
    },
  })

  reg({
    name: 'tomind_execute_command',
    description: '执行一条编辑命令（先 tomind_list_commands 查名字与参数说明）。返回 success 与执行后的主题树摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '命令名，如 topic.addChild / topic.setHyperlink' },
        args: { type: 'object', description: '命令参数（见 list_commands 的 description）' },
      },
      required: ['command'],
    },
    async execute(input: { command: string; args?: Record<string, unknown> }) {
      const success = workbook.executeCommand(String(input.command), input.args ?? {})
      return { success, ...(success ? { tree: describeState(workbook).tree } : {}) }
    },
  })

  reg({
    name: 'tomind_set_doc',
    description: '整体替换当前 sheet 的文档树（测试夹具注入）。输入嵌套 tree：{title, attrs?, children?[]}。不可撤销，慎用。',
    inputSchema: {
      type: 'object',
      properties: {
        tree: { type: 'object', description: '根主题：{title, id?, attrs?, children?: [...同结构]}' },
      },
      required: ['tree'],
    },
    async execute(input: { tree: TreeInput }) {
      try {
        const sheet: any = workbook.getActiveSheet()
        if (!sheet) return { success: false, error: 'no active sheet' }
        const doc = treeToNodeDesc(input.tree)
        const cur = sheet.state
        const newState = SheetState.create({
          doc,
          viewport: cur.viewport,
          plugins: (cur as any).plugins,
          decorations: (cur as any).decorations,
        })
        // 空事务初始化全部 plugin states（对齐 SheetEditor 建 sheet 的出生路径）
        const initialized = newState.apply(Transaction.empty(doc))
        if (typeof sheet.updateState === 'function') sheet.updateState(initialized)
        else sheet._state = initialized
        return { success: true, tree: nodeSummary(doc) }
      } catch (e) {
        const err = e as Error
        return { success: false, error: String(err.message ?? e) }
      }
    },
  })

  reg({
    name: 'tomind_add_sheet',
    description: '新增一个画布 sheet 并切为活动（多画布）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '画布名' },
        tree: { type: 'object', description: '可选初始树 {title, children?[]}' },
      },
      required: ['name'],
    },
    async execute(input: { name: string; tree?: TreeInput }) {
      try {
      const id = 'sheet-' + uid().slice(0, 8)
      const doc = treeToNodeDesc(input.tree ?? { title: input.name })
      const state = SheetState.create({ doc })
      const container = document.createElement('div')
      container.style.cssText = 'position:absolute;inset:0;'
      ;(document.getElementById('app') ?? document.body).appendChild(container)
      workbook.addSheet({ id, name: String(input.name), state, dom: container } as any)
      ;((window as any).__tomindSheetIds ??= []).push(id)
      workbook.setActiveSheet(id)
      return { success: true, sheetId: id }
      } catch (e) {
        return { success: false, error: String(e instanceof Error ? e.message ?? e : e) }
      }
    },
  })

  reg({
    name: 'tomind_switch_sheet',
    description: '切换活动画布 sheet（id 见 tomind_get_state.sheets）。',
    inputSchema: {
      type: 'object',
      properties: { sheetId: { type: 'string' } },
      required: ['sheetId'],
    },
    async execute(input: { sheetId: string }) {
      const target = String(input.sheetId)
      workbook.setActiveSheet(target)
      const ok = sheetIdOf(workbook, workbook.getActiveSheet()) === target
      return { success: !!ok, ...describeState(workbook) }
    },
  })

  console.log(`[demo] WebMCP ready: ${mc.getTools ? 'full context' : 'register-only context'}`)
}
