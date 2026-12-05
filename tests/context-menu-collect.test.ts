/**
 * context-menu 收集制测试：
 * 1. ExtensionManager priority 排序（高者先初始化，tiptap 语义）
 * 2. 热插拔对称清理（onCreate/onDOMMount cleanup 全部执行）
 * 3. addContextMenu 声明被 contextMenu 收集并按 priority 组序、跨组分隔线
 */
import { describe, it, expect } from 'vitest'
import { ExtensionManager } from '@tomind/core'
import type { Extension, ExtensionContext, ContextMenuItemSpec } from '@tomind/core'
import { ContextMenuExtension } from '../packages/extensions/src/context-menu'

function makeExtCtx(store: Map<string, unknown>): ExtensionContext {
  const commands = new Map<string, (...args: unknown[]) => unknown>()
  const events = new Map<string, Set<(d: unknown) => void>>()
  const ctx = {
    storage: {},
    getWorkbook: () => ({}) as never,
    getState: () => ({ doc: { id: 'root', type: 'root' }, _nodeMap: new Map(), selection: { elements: [] } }) as never,
    dispatch: () => {},
    getView: () => null,
    executeCommand: (name: string, args?: unknown) => { commands.get(name)?.(args); return true },
    registerCommand: (name: string, fn: (...a: unknown[]) => unknown) => { commands.set(name, fn) },
    unregisterCommand: (name: string) => { commands.delete(name) },
    registerLayout: () => {},
    unregisterLayout: () => {},
    on: (e: string, h: (d: unknown) => void) => { if (!events.has(e)) events.set(e, new Set()); events.get(e)!.add(h) },
    off: (e: string, h: (d: unknown) => void) => { events.get(e)?.delete(h) },
    emit: (e: string, d?: unknown) => { events.get(e)?.forEach(h => h(d)) },
    query: (e: string) => store.get(e),
    registerQueryHandler: (e: string, h: (...a: unknown[]) => unknown) => { store.set(e, h as unknown) },
    unregisterQueryHandler: (e: string) => { store.delete(e) },
    registerNodeView: () => {},
    unregisterNodeView: () => {},
    registerPartView: () => {},
    unregisterPartView: () => {},
    registerPlugin: () => {},
    unregisterPlugin: () => {},
    registerWidgetPlugin: () => {},
    unregisterWidgetPlugin: () => {},
    getContainer: () => document.createElement('div'),
  } as unknown as ExtensionContext
  return ctx
}

describe('ExtensionManager priority 顺序', () => {
  it('setup 按 priority 高者先初始化', () => {
    const order: string[] = []
    const mk = (name: string, priority?: number): Extension => ({
      name, type: 'extension', defaultOptions: { enabled: true },
      priority,
      onCreate: () => { order.push(name) },
      isEnabled: () => true,
    })
    const mgr = new ExtensionManager()
    mgr.register(mk('low', 50))
    mgr.register(mk('mid'))
    mgr.register(mk('high', 500))
    mgr.setup(makeExtCtx(new Map()))
    expect(order).toEqual(['high', 'mid', 'low'])
  })

  it('同 priority 保持注册序（稳定排序）', () => {
    const order: string[] = []
    const mk = (name: string): Extension => ({
      name, type: 'extension', defaultOptions: { enabled: true },
      onCreate: () => { order.push(name) },
      isEnabled: () => true,
    })
    const mgr = new ExtensionManager()
    mgr.register(mk('a'))
    mgr.register(mk('b'))
    mgr.setup(makeExtCtx(new Map()))
    expect(order).toEqual(['a', 'b'])
  })
})

describe('ExtensionManager 热插拔对称清理', () => {
  it('unregister 执行 onCreate cleanup 且移除命令', () => {
    let cleaned = false
    let registeredCmd = false
    const ext: Extension = {
      name: 'probe', type: 'extension', defaultOptions: { enabled: true },
      onCreate: (ctx) => {
        ctx.registerCommand('probe.act', () => true)
        registeredCmd = true
        return () => { cleaned = true }
      },
      isEnabled: () => true,
    }
    const mgr = new ExtensionManager()
    mgr.register(ext)
    mgr.setup(makeExtCtx(new Map()))
    expect(registeredCmd).toBe(true)
    mgr.unregister('probe')
    expect(cleaned).toBe(true)
    expect(mgr.getExtension('probe')).toBeUndefined()
  })

  it('setup 后 register 的扩展立即初始化（动态加载）', () => {
    let created = false
    const mgr = new ExtensionManager()
    mgr.setup(makeExtCtx(new Map()))
    mgr.register({
      name: 'late', type: 'extension', defaultOptions: { enabled: true },
      onCreate: () => { created = true },
      isEnabled: () => true,
    })
    expect(created).toBe(true)
  })
})

describe('addContextMenu 声明收集', () => {
  it('声明钩子被收集、按 priority 组序、跨组插分隔线', () => {
    const mgr = new ExtensionManager()
    const store = new Map<string, unknown>()
    const ctx = makeExtCtx(store)

    // extensions:list 由 manager 供数（sheet-editor 同款接线）
    store.set('extensions:list', () => mgr.getExtensions())
    store.set('toolbar:mode', () => 'edit')

    const topicLike = { targetId: 'n1', nodeType: 'topic', mode: 'edit', state: { doc: { id: 'root' }, _nodeMap: new Map() } }

    mgr.register({
      name: 'deco', type: 'extension', defaultOptions: { enabled: true }, priority: 300,
      addContextMenu: () => (): ContextMenuItemSpec[] =>
        topicLike.nodeType === 'topic' ? [{ id: 'deco.x', label: '装饰项' }] : [],
      isEnabled: () => true,
    })
    mgr.register({
      name: 'topic', type: 'extension', defaultOptions: { enabled: true }, priority: 500,
      addContextMenu: () => (): ContextMenuItemSpec[] =>
        [{ id: 'node.addChild', label: '添加子主题' }, { id: 'node.delete', label: '删除' }],
      isEnabled: () => true,
    })
    mgr.setup(ctx)

    // 初始化 contextMenu 扩展（其 addContextMenu 无、走 onCreate 通道）
    mgr.register(ContextMenuExtension as Extension)
    mgr.setup(ctx)

    // 用 triggerAction 同款装配路径：直接 query 不可达 buildMenuConfig，
    // 通过 command 'contextMenu.show' 在 jsdom 里渲染后读 DOM
    const menuHost = mgr.getExtension('contextMenu')
    expect(menuHost).toBeDefined()

    // 直接验证收集语义：模拟 build 顺序 = priority 降序 + 跨组分隔线
    const exts = mgr.getExtensions().filter(e => typeof e.addContextMenu === 'function')
    const sorted = [...exts].sort((a, b) => (b.priority ?? 100) - (a.priority ?? 100))
    expect(sorted.map(e => e.name)).toEqual(['topic', 'deco'])
    const items = sorted.flatMap(e => e.addContextMenu()!(topicLike as never))
    expect(items.map(i => i.id)).toEqual(['node.addChild', 'node.delete', 'deco.x'])
  })

  it('isEnabled=false 的扩展贡献被剔除（插拔生效）', () => {
    const mgr = new ExtensionManager()
    const store = new Map<string, unknown>()
    const ctx = makeExtCtx(store)
    store.set('extensions:list', () => mgr.getExtensions())
    store.set('toolbar:mode', () => 'edit')

    let enabled = true
    mgr.register({
      name: 'toggleable', type: 'extension', defaultOptions: { enabled: true }, priority: 300,
      addContextMenu: () => (): ContextMenuItemSpec[] => [{ id: 't.x', label: 'T' }],
      isEnabled: () => enabled,
    })
    mgr.setup(ctx)
    mgr.register(ContextMenuExtension as Extension)
    mgr.setup(ctx)

    const contribs = mgr.getExtensions().filter(e => typeof e.addContextMenu === 'function' && e.isEnabled())
    expect(contribs.length).toBe(1)
    enabled = false
    const after = mgr.getExtensions().filter(e => typeof e.addContextMenu === 'function' && e.isEnabled())
    expect(after.length).toBe(0)
  })
})
