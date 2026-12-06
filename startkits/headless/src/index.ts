/**
 * @tomind/starter-headless — HeadlessEditor
 *
 * 架构铁律（AGENTS.md「数据与渲染分离」）的正式套件：
 * 无 DOM、无 leafer，与 WorkbookEditor 同一条命令契约（executeCommand 面）
 * 与同一事件订阅面（command:executed）。服务端 OpenAPI、导出、对比、
 * 布局服务从这里装配。
 *
 * 用法：
 *   const editor = new HeadlessEditor({ doc })
 *   editor.executeCommand('topic.addChild', { nodeId, title: '新主题' })
 *   editor.undo()
 *   editor.getDoc()
 */
import { createLogger } from '@tomind/log'
import type { NodeDesc } from '@tomind/schema'
import type { Extension, ExtensionContext, CommandFn, CommandMeta, PluginLike } from '@tomind/extension'
import type { Plugin, SheetState } from '@tomind/state'
import { createHeadlessSheetState } from '@tomind/state'
import {
  TopicExtension,
  BoundaryExtension,
  SummaryExtension,
  RelationshipExtension,
  FreeTopicExtension,
  StyleOpsExtension,
  HistoryExtension,
  CollapseExtension,
  LabelsExtension,
  NotePanelExtension,
  FindReplaceExtension,
  SelectionExtension,
  ExportExtension,
} from '@tomind/extensions'

const kitLog = createLogger('kit.headless')

/** headless 默认数据扩展集（view/DOM 依赖型扩展不在其中） */
export function createDataExtensions(): Extension[] {
  return [
    HistoryExtension,
    TopicExtension,
    BoundaryExtension,
    SummaryExtension,
    RelationshipExtension,
    FreeTopicExtension,
    StyleOpsExtension,
    CollapseExtension,
    LabelsExtension,
    NotePanelExtension,
    FindReplaceExtension,
    ExportExtension,
    SelectionExtension,
  ] as unknown as Extension[]
}

type CommandEntry = { fn: CommandFn<SheetState>; meta?: CommandMeta }

export interface HeadlessEditorOptions {
  doc: NodeDesc
  /** 覆盖默认数据扩展集 */
  extensions?: Extension[]
  /** 编辑器可编辑标记（默认 true；false 时 canEdit 型命令自行拦截） */
  editable?: boolean
}

/**
 * 无 DOM 编辑器：跑各扩展 onCreate（DOM 逻辑在 onDOMMount，本类不调用），
 * 收集 registerPlugin/registerCommand，构建 headless SheetState。
 */
export class HeadlessEditor {
  private commands = new Map<string, CommandEntry>()
  private plugins: PluginLike[] = []
  private queries = new Map<string, (...args: unknown[]) => unknown>()
  private eventBus = new Map<string, Set<(data: unknown) => void>>()
  private listeners = new Map<string, Set<(data: unknown) => void>>()
  private state!: SheetState
  private editable: boolean

  constructor(options: HeadlessEditorOptions) {
    this.editable = options.editable !== false
    const noop = () => {}
    const executeCommand = (name: string, args?: unknown): boolean => this.executeCommand(name, args)

    const ctx = ({
      storage: {},
      getWorkbook: () => ({
        editable: this.editable,
        styleEngine: undefined,
        layoutEngine: undefined,
        toggleEditable: () => (this.editable = !this.editable),
        getActiveSheet: () => null,
        executeCommand,
        on: noop, off: noop, emit: noop,
      }),
      getState: () => this.state ?? null,
      dispatch: (tr: unknown) => {
        this.state = this.state.apply(tr as never)
      },
      getView: () => null,
      executeCommand,
      registerCommand: (name: string, fn: CommandFn<unknown>, meta?: CommandMeta) => {
        this.commands.set(name, { fn: fn as CommandFn<SheetState>, meta })
      },
      unregisterCommand: (name: string) => { this.commands.delete(name) },
      registerLayout: noop,
      unregisterLayout: noop,
      on: (event: string, handler: (data: unknown) => void) => {
        if (!this.eventBus.has(event)) this.eventBus.set(event, new Set())
        this.eventBus.get(event)!.add(handler)
      },
      off: (event: string, handler: (data: unknown) => void) => {
        this.eventBus.get(event)?.delete(handler)
      },
      emit: (event: string, ...args: unknown[]) => {
        for (const h of this.eventBus.get(event) ?? []) h(args[0])
      },
      query: (event: string, ...args: unknown[]) => this.queries.get(event)?.(...args),
      registerQueryHandler: (event: string, handler: (...args: unknown[]) => unknown) => {
        this.queries.set(event, handler)
      },
      unregisterQueryHandler: (event: string) => { this.queries.delete(event) },
      registerNodeView: noop,
      unregisterNodeView: noop,
      registerPartView: noop,
      unregisterPartView: noop,
      registerPlugin: (plugin: PluginLike) => {
        if (!this.plugins.some((p) => (p as { key?: unknown }).key === (plugin as { key?: unknown }).key)) {
          this.plugins.push(plugin)
        }
      },
      unregisterPlugin: (plugin: PluginLike) => {
        const i = this.plugins.findIndex((p) => (p as { key?: unknown }).key === (plugin as { key?: unknown }).key)
        if (i >= 0) this.plugins.splice(i, 1)
      },
      registerWidgetPlugin: noop,
      unregisterWidgetPlugin: noop,
      // headless 无容器：数据命令不会触达；类型上撒谎换运行时不炸
      getContainer: () => null as unknown as HTMLElement,
    } as unknown) as ExtensionContext<any, any>

    for (const ext of (options.extensions ?? createDataExtensions())) {
      ext.onCreate?.(ctx)
    }

    this.state = createHeadlessSheetState({ doc: options.doc, plugins: this.plugins as unknown as Plugin[] })
  }

  /** 与 WorkbookEditor 同签名的命令执行面；成功时广播 command:executed */
  executeCommand(name: string, args?: unknown): boolean {
    const entry = this.commands.get(name)
    if (!entry) return false
    let ok = false
    try {
      ok = entry.fn(this.state, (tr: unknown) => {
        this.state = this.state.apply(tr as never)
      }, args)
    } catch (err) {
      kitLog.error('command.fail', { name, err: err as Error })
      return false
    }
    if (ok) this.emit('command:executed', { name, args })
    return ok
  }

  undo(): boolean { return this.executeCommand('history.undo') }
  redo(): boolean { return this.executeCommand('history.redo') }

  /** 宿主事件订阅面（command:executed 等，与 WorkbookEditor.on 同形） */
  on(event: string, handler: (data: unknown) => void): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(handler)
  }

  off(event: string, handler: (data: unknown) => void): void {
    this.listeners.get(event)?.delete(handler)
  }

  emit(event: string, ...args: unknown[]): void {
    for (const h of this.listeners.get(event) ?? []) h(args[0])
  }

  listCommands(): string[] { return [...this.commands.keys()] }

  /** query 面（与 ctx.query 同形）：export.* 等数据通道在 Node 环境的取数入口 */
  query<T = unknown>(name: string, ...args: unknown[]): T | undefined {
    return this.queries.get(name)?.(...args) as T | undefined
  }

  /**
   * 命令文档目录（AI/HTTP 面拼装源）：desc/args/returns 均来自各扩展注册处。
   * 未挂 meta 的命令以占位 desc 暴露——补齐责任在注册方，测试会点名。
   */
  getCommandDocs(): Record<string, Required<Pick<CommandMeta, 'desc'>> & CommandMeta> {
    const out: Record<string, Required<Pick<CommandMeta, 'desc'>> & CommandMeta> = {}
    for (const [name, entry] of this.commands) {
      out[name] = { desc: entry.meta?.desc ?? '（未编目：请在注册处补 meta）', args: entry.meta?.args ?? {}, returns: entry.meta?.returns ?? '' }
    }
    return out
  }
  getState(): SheetState { return this.state }
  getDoc(): NodeDesc { return this.state.doc }
}

/** 工厂形式（与 createHeadlessWorkbook 旧调用兼容） */
export function createHeadlessEditor(options: HeadlessEditorOptions): HeadlessEditor {
  return new HeadlessEditor(options)
}
