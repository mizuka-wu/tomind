/**
 * WorkbookEditor — 工作簿编辑器
 *
 * 管理多个 SheetEditor 实例，对标 ProseMirror 的多文档编辑
 *
 * 职责：
 * 1. 管理多个 SheetEditor 实例
 * 2. 全局扩展管理（安装到 Workbook 级别）
 * 3. Sheet 间的协调（如复制粘贴、拖拽）
 *
 * 设计原则：
 * - Workbook 级别的扩展管理
 * - Sheet 级别的状态管理
 * - 共享的 StyleEngine 和 LayoutEngine
 */

import type { SheetState } from '@tomind/state'
import { Transaction } from '@tomind/state'
import { SheetEditor, createNodeViewDescRegistry, createPartViewDescRegistry } from './sheet-editor'
import { ExtensionManager } from '@tomind/extension'
import type { Extension, ExtensionContext, CommandFn, EventHandler, WorkbookEditorInterface, ViewDescConstructor, PluginLike, WidgetPluginLike } from '@tomind/extension'
import { buildExtensionContext } from '@tomind/extension'
import type { StyleEngine } from '@tomind/style'
import { COMPACT_LAYOUT_PARAMS } from '@tomind/style'
import type { ResolvedStyle, NodeType } from '@tomind/style'
import type { LayoutEngine } from '@tomind/layout'
import type { CommandManager } from '@tomind/commands'
import type { XAPSystem } from '@tomind/xap'

// ==================== 类型定义 ====================

/** Sheet 配置 */
export interface SheetConfig {
  /** Sheet ID */
  id: string
  /** Sheet 名称 */
  name: string
  /** 初始状态 */
  state: SheetState
  /** DOM 容器 */
  dom: HTMLElement
}

/** OverridedStyle 配置 */
export interface OverridedStyleConfig {
  /** 布局模式样式映射：level → NodeType → 样式覆盖 */
  layoutModes?: Record<string, Record<NodeType, Partial<ResolvedStyle>>>
}

/** 显示配置 */
export interface DisplayConfig {
  /** 主题列表 */
  themes: import('@tomind/style').ThemePackage[]
  /** 默认颜色主题 ID */
  defaultThemeId?: string
  /** 默认骨架主题 ID */
  defaultSkeletonId?: string
}

/** WorkbookEditor 选项 */
export interface WorkbookEditorOptions {
  /** 共享的 StyleEngine */
  styleEngine: StyleEngine
  /** 共享的 LayoutEngine */
  layoutEngine: LayoutEngine
  /** 共享的 CommandManager */
  commandManager?: CommandManager
  /** 扩展列表（参考 Tiptap） */
  extensions?: Extension<any>[]
  /** 是否可编辑（默认 false） */
  editable?: boolean
  /** 样式覆盖配置 */
  overridedStyle?: OverridedStyleConfig
  /** XAP 资源管理器 */
  xap?: XAPSystem
  /** 显示配置 */
  displayConfig?: DisplayConfig
}

// ==================== WorkbookEditor ====================

/**
 * WorkbookEditor — 工作簿编辑器
 *
 * 管理多个 SheetEditor 实例，提供全局扩展管理
 *
 * @example
 * ```typescript
 * const workbook = new WorkbookEditor({
 *   styleEngine,
 *   layoutEngine,
 *   editable: true,
 *   extensions: [
 *     StarterKit,
 *     SelectionExtension.configure({ multiSelect: true }),
 *     DragHandlerExtension,
 *   ],
 * })
 *
 * // 添加 Sheet
 * const sheet1 = workbook.addSheet({
 *   id: 'sheet-1',
 *   name: 'Main Sheet',
 *   state: initialState,
 *   dom: container1,
 * })
 *
 * // 切换活动 Sheet
 * workbook.setActiveSheet('sheet-1')
 *
 * // 设置只读模式
 * workbook.editable = false
 *
 * // 销毁
 * workbook.destroy()
 * ```
 */
export class WorkbookEditor implements WorkbookEditorInterface {
  readonly styleEngine: StyleEngine
  readonly layoutEngine: LayoutEngine
  readonly commandManager: CommandManager | undefined
  readonly extensionManager: ExtensionManager
  /** XAP 资源管理器 */
  readonly xap: XAPSystem | undefined

  /** 是否可编辑（初始值创建时决定，默认 false） */
  editable: boolean

  private _sheets = new Map<string, SheetEditor>()
  /** sheet 显示名（addSheet config.name 留存，插入序即标签栏序） */
  private _sheetNames = new Map<string, string>()
  private _activeSheetId: string | null = null
  private _extensionContext: ExtensionContext | null = null
  /** workbook 层扩展注册的插件（画布维度 state，广播到现有与未来画布） */
  private _sharedPlugins: PluginLike[] = []
  private _sharedWidgetPlugins: WidgetPluginLike[] = []
  private _nodeViewDescRegistry = createNodeViewDescRegistry()
  private _partViewDescRegistry = createPartViewDescRegistry()

  constructor(options: WorkbookEditorOptions) {
    this.styleEngine = options.styleEngine
    this.layoutEngine = options.layoutEngine
    this.commandManager = options.commandManager
    this.editable = options.editable ?? false
    this.xap = options.xap

    // 加载主题
    if (options.displayConfig) {
      const { themes, defaultThemeId } = options.displayConfig
      if (themes && themes.length > 0) {
        for (const theme of themes) {
          this.styleEngine.loadTheme(theme)
        }
        // 设置默认主题
        if (defaultThemeId) {
          this.styleEngine.setActiveTheme(defaultThemeId)
        } else {
          this.styleEngine.setActiveTheme(themes[0].id)
        }
      }
    }

    // 初始化布局模式样式（自动注册 COMPACT_LAYOUT_PARAMS）
    const defaultLayoutModes = {
      Third: COMPACT_LAYOUT_PARAMS,
    }
    const userLayoutModes = options.overridedStyle?.layoutModes || {}
    this.styleEngine.setLayoutModes({ ...defaultLayoutModes, ...userLayoutModes })

    // 注入 StyleEngine 到 LayoutEngine
    this.layoutEngine.setStyleEngine(this.styleEngine)

    // 初始化扩展管理器
    this.extensionManager = new ExtensionManager()

    // 注册扩展（参考 Tiptap）
    if (options.extensions) {
      for (const ext of options.extensions) {
        this.extensionManager.register(ext)
      }
    }
  }

  // ==================== Sheet 管理 ====================

  /**
   * 添加 Sheet
   */
  addSheet(config: SheetConfig): SheetEditor {
    if (this._sheets.has(config.id)) {
      throw new Error(`Sheet "${config.id}" already exists`)
    }

    // 创建 SheetEditor
    const sheet = new SheetEditor({
      dom: config.dom,
      state: config.state,
      styleEngine: this.styleEngine,
      layoutEngine: this.layoutEngine,
      commandManager: this.commandManager,
      nodeViewDescRegistry: this._nodeViewDescRegistry,
      partViewDescRegistry: this._partViewDescRegistry,
    })

    // 注入 WorkbookEditor 引用（sheet 为纯画布：零扩展实例，UI 事件直通 workbook 层 extensionManager 总线）
    sheet._workbookEditor = this
    sheet.sheetId = config.id

    // 画布状态事件桥：stateUpdate/viewportChange 等仅转发活动画布（workbook 总线订阅方
    // ——note-panel 选区跟随等——在单 manager 架构下依赖这条，缺桥则选区事件静默失联）
    sheet.setEventForward((event, data) => {
      if (this._activeSheetId === config.id) this.emit(event, data)
    })

    // workbook 层扩展已注册的插件补挂到新建画布
    for (const p of this._sharedPlugins) sheet.registerPlugin(p)
    for (const p of this._sharedWidgetPlugins) sheet.registerWidgetPlugin(p)

    // 画布创建事件：扩展 onCreate 只跑一次，动态建画布需事件驱动补挂
    // 画布级监听（snap-guide 等；setActiveSheet 才有 sheet:change，
    // addSheet 不激活的场景此前无任何事件=监听静默失联）
    this.emit('sheet:created', { id: config.id } as never)

    this._sheets.set(config.id, sheet)
    this._sheetNames.set(config.id, config.name || config.id)

    // 如果是第一个 Sheet，设为活动 Sheet
    if (this._activeSheetId === null) {
      this._activeSheetId = config.id
    }

    // sheet 为纯画布：零扩展实例（双注册已删——双 onCreate/双监听/双弹的根因）。
    // ViewDesc UI 事件经 sheet._ctx.eventEmitter 直通 workbook 层 extensionManager 总线（见 sheet-editor）。

    return sheet
  }

  /**
   * 移除 Sheet
   */
  removeSheet(id: string): void {
    const sheet = this._sheets.get(id)
    if (!sheet) return
    this._sheetNames.delete(id)

    // 销毁 Sheet
    sheet.destroy()
    this._sheets.delete(id)

    // 如果移除的是活动 Sheet，切换到其他 Sheet
    if (this._activeSheetId === id) {
      const remaining = Array.from(this._sheets.keys())
      this._activeSheetId = remaining.length > 0 ? remaining[0] : null
    }
  }

  /**
   * 获取 Sheet
   */
  getSheet(id: string): SheetEditor | undefined {
    return this._sheets.get(id)
  }

  /**
   * 获取所有 Sheet ID
   */
  getSheetIds(): string[] {
    return Array.from(this._sheets.keys())
  }

  /**
   * 获取活动 Sheet
   */
  getActiveSheet(): SheetEditor | null {
    if (!this._activeSheetId) return null
    return this._sheets.get(this._activeSheetId) ?? null
  }

  /**
   * 设置活动 Sheet
   */
  setActiveSheet(id: string): void {
    if (!this._sheets.has(id)) {
      throw new Error(`Sheet "${id}" not found`)
    }
    this._activeSheetId = id
    this.emit('sheet:change', { id } as never)
  }

  /** 全部 sheet（插入序）：标签栏/遍历用 */
  getSheetList(): Array<{ id: string; name: string }> {
    return [...this._sheets.keys()].map(id => ({ id, name: this._sheetNames.get(id) ?? id }))
  }

  /** 主题/样式变更后强制所有 Sheet 重绘 */
  refreshStyles(): void {
    for (const sheet of this._sheets.values()) {
      sheet.refreshStyles()
    }
  }

  /**
   * 获取活动 Sheet ID
   */
  get activeSheetId(): string | null {
    return this._activeSheetId
  }

  // ==================== 事件系统 ====================

  /**
   * 监听事件
   */
  on(event: string, handler: EventHandler): void {
    this.extensionManager.on(event, handler)
  }

  /**
   * 注销事件监听
   */
  off(event: string, handler: EventHandler): void {
    this.extensionManager.off(event, handler)
  }

  /**
   * 触发事件
   */
  emit(event: string, ...args: unknown[]): void {
    this.extensionManager.emit(event, ...args)
  }

  // ==================== 命令系统 ====================

  /**
   * 执行命令
   */
  executeCommand(name: string, args?: unknown): boolean {
    const ok = this.runCommand(name, args)
    // 成功执行的命令对外广播（宿主订阅面：服务端同步、审计等）。
    // 数据命令 = 铁律契约面；UI 交互命令可能也经此，由订阅方按名字过滤。
    if (ok) this.emit('command:executed', { name, args })
    return ok
  }

  private runCommand(name: string, args?: unknown): boolean {
    // 先在 Workbook 级别执行
    const result = this.extensionManager.executeCommand(name, args)
    if (result) return true

    // 如果 Workbook 级别没有，在活动 Sheet 执行（Local：不走宿主路由，避免回环）
    const activeSheet = this.getActiveSheet()
    if (activeSheet) {
      const sheetResult = activeSheet.executeCommandLocal(name, args)
      return sheetResult.success
    }

    return false
  }

  // ==================== 快捷键系统 ====================

  /**
   * 切换编辑模式
   */
  toggleEditable(): boolean {
    this.editable = !this.editable
    return this.editable
  }

  /**
   * 处理键盘快捷键
   *
   * @param shortcut - 快捷键字符串（如 'Mod-z'）
   * @returns 是否处理了该快捷键
   */
  handleKeyboardShortcut(shortcut: string): boolean {
    return this.extensionManager.handleKeyboardShortcut(shortcut)
  }

  // ==================== 生命周期 ====================

  /**
   * 初始化扩展系统
   *
   * 在所有 Sheet 添加后调用
   */
  setup(): void {
    // 创建扩展上下文
    this._extensionContext = this.createExtensionContext()

    // 扩展声明收集（tiptap extensionManager 式）：contextMenu 等 UI 扩展右键时统一取全部扩展
    // （注意：starterKit 场景扩展宿主在 workbook manager，收集 query 必须挂这层；sheet 层同名注册是双保险）
    this.extensionManager.registerQueryHandler('extensions:list', () => this.extensionManager.getExtensions())

    // 画布维度 query（与 ctx 工厂字段同源，宿主 = 活动画布）：
    // 缺 getContainer 曾致 wb 层 viewport 扩展拿不到容器、wheel/drop 监听静默不绑
    this.extensionManager.registerQueryHandler('getContainer', () => this.getActiveSheet()?.dom ?? null)
    this.extensionManager.registerQueryHandler('getLeaferApp', () => this.getActiveSheet()?.app ?? null)
    this.extensionManager.registerQueryHandler('getLeaferView', () => {
      const sheet = this.getActiveSheet()
      return sheet ? { $el: sheet.dom } : null
    })
    // client 坐标 → 场景（mindmap）坐标：缺它 drop 命中测试错位（client 当 scene 用）
    this.extensionManager.registerQueryHandler('coordinate:viewportToMindMap', (clientPos: unknown) => {
      const sheet = this.getActiveSheet()
      const p = clientPos as { x?: number; y?: number } | null
      if (!sheet || !p || typeof p.x !== 'number' || typeof p.y !== 'number') return null
      const rect = sheet.dom.getBoundingClientRect()
      const { x, y, zoom } = sheet.state.viewport
      return { x: (p.x - rect.left - x) / zoom, y: (p.y - rect.top - y) / zoom }
    })

    // 初始化 Workbook 级别的扩展
    this.extensionManager.setup(this._extensionContext)

    // workbook 扩展的 DOM 挂载宿主 = 活动画布容器（toolbar/legend 等 onDOMMount；
    // mountDOM 按扩展粒度幂等）。setup 后调用保证扩展已实例化。
    const activeDom = this.getActiveSheet()?.dom
    if (activeDom) this.extensionManager.mountDOM(activeDom)

    // 触发所有 Sheet 的初始渲染（需在扩展注册完成后）
    for (const sheet of this._sheets.values()) {
      sheet.renderInitial()
    }
  }

  /**
   * 获取活动 Sheet，若为 null 则输出警告
   *
   * 扩展上下文的方法大多委托给活动 Sheet，如果在没有活动 Sheet
   * 的情况下调用会静默失败。统一在此处检查并报警，方便排查。
   */
  private _requireActiveSheet(method: string): SheetEditor | null {
    const sheet = this.getActiveSheet()
    if (!sheet) {
      console.warn(`[WorkbookEditor] ${method}: 没有活动 Sheet，操作被忽略`)
    }
    return sheet
  }

  /**
   * 创建扩展上下文
   */
  private createExtensionContext(): ExtensionContext {
    const workbook = this
    return buildExtensionContext({
      storage: {},
      getWorkbook: () => workbook,
      getState: <T = unknown>(): T | null => {
        const activeSheet = workbook._requireActiveSheet('getState')
        return (activeSheet?.state ?? null) as T | null
      },
      dispatch: (tr: unknown) => {
        const activeSheet = workbook._requireActiveSheet('dispatch')
        if (!activeSheet) return
        if (tr instanceof Transaction) {
          activeSheet.dispatch(tr)
        }
      },
      getView: () => {
        // 返回 view 宿主（SheetEditor：持 dom 与 leafer App），不是场景树根。
        // 注意返回宿主本体而非 .value 包装——若经 query 层请 unwrap 一次
        const activeSheet = workbook._requireActiveSheet('getView')
        return activeSheet ?? null
      },
      executeCommand: (name: string, args?: unknown) => {
        return workbook.executeCommand(name, args)
      },
      registerCommand: (name: string, command: CommandFn, meta?: { desc?: string; args?: Record<string, string> }) => {
        workbook.extensionManager.registerCommand?.(name, command, meta)
      },
      unregisterCommand: (name: string) => {
        workbook.extensionManager.unregisterCommand?.(name)
      },
      on: (event: string, handler: EventHandler) => {
        workbook.on(event, handler)
      },
      off: (event: string, handler: EventHandler) => {
        workbook.off(event, handler)
      },
      emit: (event: string, data?: unknown) => {
        workbook.emit(event, data)
      },
      registerNodeView: (nodeType: string, viewDesc: ViewDescConstructor) => {
        workbook._nodeViewDescRegistry.set(nodeType, viewDesc)
      },
      unregisterNodeView: (nodeType: string) => {
        workbook._nodeViewDescRegistry.delete(nodeType)
      },
      registerPartView: (partType: string, viewDesc: ViewDescConstructor) => {
        workbook._partViewDescRegistry.set(partType, viewDesc)
      },
      unregisterPartView: (partType: string) => {
        workbook._partViewDescRegistry.delete(partType)
      },
      registerLayout: (algorithm: { name: string; layout: (node: any, options: any, styleEngine: any, state: any) => any }) => {
        workbook.layoutEngine.register?.(algorithm)
      },
      unregisterLayout: (name: string) => {
        workbook.layoutEngine.unregister?.(name)
      },
      registerPlugin: (plugin: unknown) => {
        // 插件 state 是画布维度：记入共享表并广播到所有画布（新建画布在 _createSheet 补挂）
        this._sharedPlugins.push(plugin as PluginLike)
        for (const sheet of this._sheets.values()) sheet.registerPlugin(plugin as PluginLike)
      },
      unregisterPlugin: (plugin: unknown) => {
        this._sharedPlugins = this._sharedPlugins.filter((p) => p !== plugin)
        for (const sheet of this._sheets.values()) sheet.unregisterPlugin(plugin as PluginLike)
      },
      registerWidgetPlugin: (plugin: unknown) => {
        this._sharedWidgetPlugins.push(plugin as WidgetPluginLike)
        for (const sheet of this._sheets.values()) sheet.registerWidgetPlugin(plugin as WidgetPluginLike)
      },
      unregisterWidgetPlugin: (name: string) => {
        this._sharedWidgetPlugins = this._sharedWidgetPlugins.filter((p) => p.name !== name)
        for (const sheet of this._sheets.values()) sheet.unregisterWidgetPlugin(name)
      },
      // 容器是画布维度：宿主 = 活动画布 dom（菜单挂载/事件命中都应以画布为界）
      getContainer: () => workbook.getActiveSheet()?.dom ?? document.body,
      query: <R = unknown>(event: string, ...args: unknown[]) => workbook.extensionManager.query<R>(event, ...args),
      registerQueryHandler: (event: string, handler: (...args: unknown[]) => unknown) => {
        workbook.extensionManager.registerQueryHandler(event, handler)
      },
      unregisterQueryHandler: (event: string) => {
        workbook.extensionManager.unregisterQueryHandler(event)
      },
    })
  }

  /**
   * 销毁
   */
  destroy(): void {
    // 销毁所有 Sheet
    for (const sheet of this._sheets.values()) {
      sheet.destroy()
    }
    this._sheets.clear()

    // 销毁扩展管理器
    this.extensionManager.destroy()

    this._activeSheetId = null
    this._extensionContext = null
  }
}
