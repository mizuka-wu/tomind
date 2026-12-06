/**
 * @tomind/host — headless 命令宿主
 *
 * 架构铁律（AGENTS.md「数据与渲染分离」）的执行核心：
 * 无 DOM、无 leafer，只依赖 state 数据层，把 @tomind/extensions 的
 * 数据扩展装起来并提供与编辑器同名的 executeCommand —— 这就是
 * 服务端 OpenAPI 更新文档的执行面。编辑器 UI 能做的修改，这里等价可跑。
 *
 * 用法：
 *   const wb = createHeadlessWorkbook(doc, createDataExtensions())
 *   wb.executeCommand('topic.addChild', { nodeId, title: '新主题' })
 *   wb.getDoc()
 */
import { createLogger } from '@tomind/log'
import type { NodeDesc } from '@tomind/schema'
import type { Extension, ExtensionContext, CommandFn, PluginLike } from '@tomind/extension'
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
} from '@tomind/extensions'

const hostLog = createLogger('host.workbook')

/** headless 默认可用的数据扩展集（view/DOM 依赖型扩展不在其中） */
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
  ] as unknown as Extension[]
}

type CommandEntry = { fn: CommandFn<SheetState> }

export interface HeadlessWorkbook {
  /** 与编辑器同签名的命令执行面；返回命令是否生效 */
  executeCommand: (name: string, args?: unknown) => boolean
  /** 当前命令名列表（OpenAPI 目录可直接枚举） */
  listCommands: () => string[]
  getState: () => SheetState
  getDoc: () => NodeDesc
}

/**
 * 无 DOM 装配：跑各扩展 onCreate（扩展的 DOM 逻辑在 onDOMMount，headless 不调用），
 * 收集 registerPlugin/registerCommand，然后构建 headless SheetState。
 */
export function createHeadlessWorkbook(
  doc: NodeDesc,
  extensions: Extension[] = createDataExtensions(),
): HeadlessWorkbook {
  const commands = new Map<string, CommandEntry>()
  const plugins: PluginLike[] = []
  const queries = new Map<string, (...args: unknown[]) => unknown>()
  const eventBus = new Map<string, Set<(data: unknown) => void>>()
  let state!: SheetState

  const noop = () => {}

  const ctx = ({
    storage: {},
    getWorkbook: () => ({
      editable: true,
      styleEngine: undefined,
      layoutEngine: undefined,
      toggleEditable: () => true,
      getActiveSheet: () => null,
      executeCommand: (name: string, args?: unknown) => executeCommand(name, args),
      on: noop, off: noop, emit: noop,
    }),
    getState: () => state ?? null,
    dispatch: (tr: unknown) => {
      state = state.apply(tr as never)
    },
    getView: () => null,
    executeCommand: (name: string, args?: unknown) => executeCommand(name, args),
    registerCommand: (name: string, fn: CommandFn<unknown>) => {
      commands.set(name, { fn: fn as CommandFn<SheetState> })
    },
    unregisterCommand: (name: string) => { commands.delete(name) },
    registerLayout: noop,
    unregisterLayout: noop,
    on: (event: string, handler: (data: unknown) => void) => {
      if (!eventBus.has(event)) eventBus.set(event, new Set())
      eventBus.get(event)!.add(handler)
    },
    off: (event: string, handler: (data: unknown) => void) => {
      eventBus.get(event)?.delete(handler)
    },
    emit: (event: string, ...args: unknown[]) => {
      // 事件语义对齐 SheetEditor 单参 data 约定
      for (const h of eventBus.get(event) ?? []) h(args[0])
    },
    query: (event: string, ...args: unknown[]) => queries.get(event)?.(...args),
    registerQueryHandler: (event: string, handler: (...args: unknown[]) => unknown) => {
      queries.set(event, handler)
    },
    unregisterQueryHandler: (event: string) => { queries.delete(event) },
    registerNodeView: noop,
    unregisterNodeView: noop,
    registerPartView: noop,
    unregisterPartView: noop,
    registerPlugin: (plugin: PluginLike) => {
      // 幂等去重（同 SheetEditor.registerPlugin 语义）
      if (!plugins.some((p) => (p as { key?: unknown }).key === (plugin as { key?: unknown }).key)) {
        plugins.push(plugin)
      }
    },
    unregisterPlugin: (plugin: PluginLike) => {
      const i = plugins.findIndex((p) => (p as { key?: unknown }).key === (plugin as { key?: unknown }).key)
      if (i >= 0) plugins.splice(i, 1)
    },
    registerWidgetPlugin: noop,
    unregisterWidgetPlugin: noop,
    // headless 无容器：数据命令不会触达；类型上撒谎换运行时不炸
    getContainer: () => null as unknown as HTMLElement,
  } as unknown) as ExtensionContext<any, any>

  for (const ext of extensions) {
    ext.onCreate?.(ctx)
  }

  state = createHeadlessSheetState({ doc, plugins: plugins as unknown as Plugin[] })

  function executeCommand(name: string, args?: unknown): boolean {
    const entry = commands.get(name)
    if (!entry) return false
    try {
      return entry.fn(state, (tr: unknown) => {
        state = state.apply(tr as never)
      }, args)
    } catch (err) {
      hostLog.error('command.fail', { name, err: (err as Error) })
      return false
    }
  }

  return {
    executeCommand,
    listCommands: () => [...commands.keys()],
    getState: () => state,
    getDoc: () => state.doc,
  }
}
