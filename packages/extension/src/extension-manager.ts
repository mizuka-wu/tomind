/**
 * ExtensionManager — 扩展管理器
 *
 * 生命周期：
 *   register(ext) → 存储扩展，若 ctx 已就绪则立即初始化
 *   setup(ctx)    → 设置上下文，批量初始化所有已注册扩展
 *   destroy()     → 清理所有扩展
 *
 * 初始化路径唯一：所有扩展通过 initializeExtension() 完成完整生命周期
 */
import type {
  Extension,
  ExtensionContext,
  EventHandler,
  KeyboardShortcutHandler,
  CommandFn
} from './types'

export class ExtensionManager {
  private _extensions = new Map<string, Extension<any, any>>
  private _initialized = new Set<string>()
  private _cleanupFns = new Map<string, () => void>()
  private _ctx: ExtensionContext | null = null
  private _eventHandlers = new Map<string, Set<EventHandler>>()
  private _commands = new Map<string, CommandFn>()
  /** 命令元数据（desc/args 人话说明）——嵌入态 registerCommand 的 meta 留存，供 WebMCP/LLM 目录 */
  private _commandMeta = new Map<string, { desc?: string; args?: Record<string, string> }>()
  private _keyboardShortcuts = new Map<string, KeyboardShortcutHandler>()
  private _domCleanupFns = new Map<string, () => void>()
  private _domMountedExts = new Set<string>()
  private _queryHandlers = new Map<string, (...args: unknown[]) => unknown>()
  /** mountDOM 记住的容器：热插拔（setup 后 register）的 DOM 型扩展立即挂载用 */
  private _container: HTMLElement | null = null
  /** 框架级注册台账（nodeView/layout）：unregister 时对称反注册，杜绝幽灵注册 */
  private _owned = new Map<string, { nodeView?: boolean; layoutName?: string }>()

  /**
   * 按 priority 稳定排序（Tiptap 语义：高者先初始化/靠前；同值保持注册序）。
   * PM plugin 数组顺序即优先级的显式化版本。
   */
  private _sortedExtensions(): Extension<any, any>[] {
    return Array.from(this._extensions.values())
      .map((ext, i) => ({ ext, i }))
      .sort((a, b) => (b.ext.priority ?? 100) - (a.ext.priority ?? 100) || a.i - b.i)
      .map(x => x.ext)
  }

  // ==================== 注册 / 注销 ====================

  /**
   * 注册扩展
   * - 若 ctx 未就绪（setup 前）：仅存储，等 setup 批量初始化
   * - 若 ctx 已就绪（setup 后）：存储 + 立即初始化
   */
  register(extension: Extension): void {
    if (this._extensions.has(extension.name)) {
      console.warn(`Extension "${extension.name}" is already registered, replacing...`)
      this.unregister(extension.name)
    }

    this._extensions.set(extension.name, extension)

    // 注册旧式 commands（兼容）
    if (extension.commands) {
      for (const [cmdName, cmdFactory] of Object.entries(extension.commands)) {
        const fullName = `${extension.name}.${cmdName}`
        this._commands.set(fullName, cmdFactory)
      }
    }

    // ctx 已就绪 → 立即初始化（热插拔）
    if (this._ctx) {
      this.initializeExtension(extension, this._ctx)
      // DOM 型扩展热插拔：容器已就绪则立即补挂 onDOMMount（useEffect 即时运行语义）
      if (this._container && extension.onDOMMount && !this._domMountedExts.has(extension.name)) {
        this.mountOneExtension(extension, this._container)
      }
      this.rebuildKeyboardShortcuts()
    }
  }

  /**
   * 注销扩展
   */
  unregister(name: string): void {
    const extension = this._extensions.get(name)
    if (!extension) return

    this.cleanupExtension(name)

    if (extension.commands) {
      for (const cmdName of Object.keys(extension.commands)) {
        const fullName = `${name}.${cmdName}`
        this._commands.delete(fullName)
        this._commandMeta.delete(fullName)
      }
    }

    this._extensions.delete(name)
    this._initialized.delete(name)
    this._domMountedExts.delete(name)

    // 重建快捷键（移除该扩展的快捷键）
    if (this._ctx) {
      this.rebuildKeyboardShortcuts()
    }
  }

  // ==================== 查询 ====================

  getExtension(name: string): Extension | undefined {
    return this._extensions.get(name)
  }

  getExtensions(): Extension[] {
    // flatten 容器扩展（StarterKit 的 getChildren）：收集视图看得到全部子扩展
    const out: Extension[] = []
    const walk = (ext: Extension): void => {
      out.push(ext)
      if (typeof ext.getChildren === 'function') {
        for (const child of ext.getChildren()) walk(child)
      }
    }
    for (const ext of this._extensions.values()) walk(ext)
    return out
  }

  /** 顶层扩展（不 flatten）：容器转发场景（registerExtensionsToSheet）用，避免子扩展二次注册 */
  getRootExtensions(): Extension[] {
    return Array.from(this._extensions.values())
  }

  isSetup(): boolean {
    return this._ctx !== null
  }

  // ==================== 初始化 ====================

  /**
   * 初始化所有扩展（幂等：已 setup 则跳过）
   */
  setup(ctx: ExtensionContext): void {
    this._ctx = ctx

    // priority 高者先初始化（依赖方先就位；tiptap 同款语义）
    for (const extension of this._sortedExtensions()) {
      if (this._initialized.has(extension.name)) continue
      this.initializeExtension(extension, ctx)
    }

    this.rebuildKeyboardShortcuts()
  }

  /**
   * 挂载 DOM（sheet 容器就绪后调用）
   * 为所有已初始化且有 onDOMMount 的扩展调用 DOM 挂载
   */
  mountDOM(container: HTMLElement): void {
    if (!this._ctx) return
    this._container = container
    // 幂等按扩展粒度而非全局闸门：workbook 场景下 sheet 构造时扩展表还是空的，
    // 扩展由 registerExtensionsToSheet 迟到注册——全局闸门会把这批迟到扩展的
    // onDOMMount（toolbar/legend 等所有 DOM 型）永久挡在门外（实测空挂载烧闸门）
    for (const extension of this._sortedExtensions()) {
      if (!extension.isEnabled()) continue
      if (!this._initialized.has(extension.name)) continue
      if (!extension.onDOMMount) continue
      if (this._domMountedExts.has(extension.name)) continue
      this.mountOneExtension(extension, container)
    }
  }

  /** 单扩展 DOM 挂载（批量与热插拔共用路径） */
  private mountOneExtension(extension: Extension, container: HTMLElement): void {
    if (!this._ctx) return
    this._domMountedExts.add(extension.name)
    const storage = extension.storage ?? {}
    const extensionCtx: ExtensionContext = { ...this._ctx, storage }
    try {
      const cleanup = extension.onDOMMount!(extensionCtx, container)
      if (cleanup) {
        this._domCleanupFns.set(extension.name, cleanup)
      }
    } catch (e) {
      console.error(`onDOMMount error "${extension.name}":`, e)
    }
  }

  /** 单个扩展的完整初始化（唯一初始化路径） */
  private initializeExtension(extension: Extension, ctx: ExtensionContext): void {
    if (!extension.isEnabled()) return
    if (this._initialized.has(extension.name)) return

    // 1. addOptions
    if (extension.addOptions) {
      const extraOptions = extension.addOptions()
      extension.defaultOptions = { ...extension.defaultOptions, ...extraOptions }
    }

    // 2. addStorage
    if (extension.addStorage) {
      const storage = extension.addStorage()
      extension.storage = storage
    }

    // 3. addNodeView
    if (extension.type === 'node' && extension.addNodeView) {
      const NodeViewClass = extension.addNodeView()
      ctx.registerNodeView(extension.name, NodeViewClass)
      this._owned.set(extension.name, { ...this._owned.get(extension.name), nodeView: true })
    }

    // 4. addCommands
    if (extension.addCommands) {
      const commands = extension.addCommands()
      for (const [cmdName, cmdFn] of Object.entries(commands)) {
        const fullName = `${extension.name}.${cmdName}`
        ctx.registerCommand(fullName, cmdFn)
      }
    }

    // 5. addLayout
    if (extension.addLayout) {
      const layoutAlgorithm = extension.addLayout()
      ctx.registerLayout(layoutAlgorithm)
      this._owned.set(extension.name, { ...this._owned.get(extension.name), layoutName: layoutAlgorithm.name })
    }

    // 6. onCreate
    if (extension.onCreate) {
      const storage = extension.storage ?? {}
      const extensionCtx: ExtensionContext = { ...ctx, storage }
      const cleanup = extension.onCreate(extensionCtx)
      if (cleanup) {
        this._cleanupFns.set(extension.name, cleanup)
      }
    }

    this._initialized.add(extension.name)
  }

  /**
   * 重建所有快捷键（清除 + 从所有已启用扩展重新收集）
   */
  private rebuildKeyboardShortcuts(): void {
    this._keyboardShortcuts.clear()

    // 低优先级先写、高优先级后写覆盖 → 同快捷键高优先级扩展胜出
    const ordered = [...this._sortedExtensions()].reverse()
    for (const extension of ordered) {
      if (!extension.isEnabled()) continue

      // Tiptap 风格：addKeyboardShortcuts()
      if (extension.addKeyboardShortcuts) {
        const shortcuts = extension.addKeyboardShortcuts()
        for (const [key, handler] of Object.entries(shortcuts)) {
          this._keyboardShortcuts.set(key, handler)
        }
      }

      // 旧方式：shortcuts（string → command name 映射）
      if (extension.shortcuts) {
        for (const [shortcut, commandName] of Object.entries(extension.shortcuts)) {
          this._keyboardShortcuts.set(shortcut, () => {
            this.executeCommand(commandName)
            return true
          })
        }
      }
    }
  }

  // ==================== 销毁 ====================

  destroy(): void {
    for (const [name, cleanup] of this._domCleanupFns) {
      try { cleanup() } catch (e) { console.error(`DOM cleanup error "${name}":`, e) }
    }
    this._domCleanupFns.clear()

    for (const [name, cleanup] of this._cleanupFns) {
      try { cleanup() } catch (e) { console.error(`Cleanup error "${name}":`, e) }
    }
    this._cleanupFns.clear()

    for (const [name, extension] of this._extensions) {
      try { extension.destroy?.() } catch (e) { console.error(`Destroy error "${name}":`, e) }
    }

    this._extensions.clear()
    this._initialized.clear()
    this._commands.clear()
    this._commandMeta.clear()
    this._eventHandlers.clear()
    this._keyboardShortcuts.clear()
    this._ctx = null
  }

  // ==================== 事件系统 ====================

  emit(event: string, data?: unknown): void {
    const handlers = this._eventHandlers.get(event)
    if (handlers) {
      for (const handler of handlers) {
        try { handler(data) } catch (e) { console.error(`Event error "${event}":`, e) }
      }
    }
  }

  on(event: string, handler: (data: unknown) => void): void {
    if (!this._eventHandlers.has(event)) {
      this._eventHandlers.set(event, new Set())
    }
    this._eventHandlers.get(event)!.add(handler)
  }

  off(event: string, handler: (data: unknown) => void): void {
    this._eventHandlers.get(event)?.delete(handler)
  }

  updateState(state: unknown): void {
    this.emit('stateUpdate', state)
  }

  // ==================== 命令系统 ====================

  executeCommand(name: string, args?: unknown): boolean {
    const command = this._commands.get(name)
    if (!command) { console.warn(`Command "${name}" not found`); return false }
    if (!this._ctx) { console.warn('ExtensionManager not setup'); return false }

    const state = this._ctx.getState()
    const dispatch = this._ctx.dispatch
    return command(state, dispatch, args)
  }

  registerCommand(name: string, command: CommandFn, meta?: { desc?: string; args?: Record<string, string> }): void {
    this._commands.set(name, command)
    if (meta) this._commandMeta.set(name, meta)
  }

  /** 命令目录（name + 描述 + 参数说明），排序稳定，供工具目录/文档生成 */
  getCommandCatalog(): Array<{ name: string; description: string; args?: Record<string, string> }> {
    return [...this._commands.keys()].sort().map((name) => {
      const meta = this._commandMeta.get(name)
      const argHint = meta?.args
        ? Object.entries(meta.args).map(([k, v]) => `${k}=${v}`).join('; ')
        : undefined
      let description = meta?.desc ?? ''
      if (argHint) description += `（参数：${argHint}）`
      return { name, description: description || name, ...(meta?.args ? { args: meta.args } : {}) }
    })
  }

  unregisterCommand(name: string): void {
    this._commands.delete(name)
      this._commandMeta.delete(name)
  }

  handleKeyboardShortcut(shortcut: string): boolean {
    const handler = this._keyboardShortcuts.get(shortcut)
    if (!handler || !this._ctx) return false
    try { return handler(this._ctx) } catch (e) {
      console.error(`Shortcut error "${shortcut}":`, e)
      return false
    }
  }

  getKeyboardShortcuts(): Map<string, KeyboardShortcutHandler> {
    return new Map(this._keyboardShortcuts)
  }

  // ==================== Query（请求-响应模式）====================

  /** 注册 query handler（一个 event 只能有一个 handler，后注册覆盖前注册） */
  registerQueryHandler(event: string, handler: (...args: unknown[]) => unknown): void {
    this._queryHandlers.set(event, handler)
  }

  /** 注销 query handler */
  unregisterQueryHandler(event: string): void {
    this._queryHandlers.delete(event)
  }

  /** 执行 query，返回 handler 的返回值；无 handler 返回 undefined */
  query<R = unknown>(event: string, ...args: unknown[]): R | undefined {
    const handler = this._queryHandlers.get(event)
    if (!handler) return undefined
    try {
      return handler(...args) as R
    } catch (e) {
      console.error(`Query error "${event}":`, e)
      return undefined
    }
  }

  // ==================== 内部工具 ====================

  private cleanupExtension(name: string): void {
    // onDOMMount cleanup（此前漏清 → 注销 DOM 型扩展留幽灵 DOM 与监听）
    const domCleanup = this._domCleanupFns.get(name)
    if (domCleanup) {
      try { domCleanup() } catch (e) { console.error(`DOM cleanup error "${name}":`, e) }
      this._domCleanupFns.delete(name)
    }

    // onCreate cleanup
    const cleanup = this._cleanupFns.get(name)
    if (cleanup) {
      try { cleanup() } catch (e) { console.error(`Cleanup error "${name}":`, e) }
      this._cleanupFns.delete(name)
    }

    // 框架级注册对称反注册（nodeView/layout 台账）
    const owned = this._owned.get(name)
    if (owned && this._ctx) {
      if (owned.nodeView) {
        try { this._ctx.unregisterNodeView(name) } catch { /* noop */ }
      }
      if (owned.layoutName) {
        try { this._ctx.unregisterLayout(owned.layoutName) } catch { /* noop */ }
      }
    }
    this._owned.delete(name)
  }
}
