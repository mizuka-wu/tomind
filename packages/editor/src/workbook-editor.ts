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
import type { Extension, ExtensionContext, CommandFn, EventHandler, WorkbookEditorInterface, ViewDescConstructor } from '@tomind/extension'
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
  private _activeSheetId: string | null = null
  private _extensionContext: ExtensionContext | null = null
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

    // 注入 WorkbookEditor 引用
    sheet._workbookEditor = this

    this._sheets.set(config.id, sheet)

    // 如果是第一个 Sheet，设为活动 Sheet
    if (this._activeSheetId === null) {
      this._activeSheetId = config.id
    }

    // 注册 Workbook 级别的扩展到 Sheet
    this.registerExtensionsToSheet(sheet)

    // ViewDesc 事件桥：ViewDesc 的 eventEmitter 打在 sheet emitter 上，
    // 而 starterKit 场景 UI 扩展（contextMenu 等）监听的是 workbook manager 总线——
    // 不桥接则右键事件到不了扩展（历史上 righttap 从未真正接通的原因之一）
    // ViewDesc 事件桥：ViewDesc 的 eventEmitter 打在 sheet emitter 上。
    // contextmenu:show 转发给 wb——收集制菜单是 wb 层统一收集各扩展贡献；
    // edit:start 不转：sheet 层 kit 实例直接吃 sheet 原始事件，双转发会双实例双处理（prompt 双弹根因）
    const VIEW_EVENT_BRIDGE: string[] = ['contextmenu:show']
    for (const ev of VIEW_EVENT_BRIDGE) {
      sheet.on(ev as 'stateUpdate', ((data: unknown) => {
        this.extensionManager.emit(ev, data)
      }) as never)
    }

    return sheet
  }

  /**
   * 移除 Sheet
   */
  removeSheet(id: string): void {
    const sheet = this._sheets.get(id)
    if (!sheet) return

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

  /**
   * 将 Workbook 级别的扩展注册到 Sheet
   */
  private registerExtensionsToSheet(sheet: SheetEditor): void {
    // 只转发顶层容器扩展：子扩展生命周期由容器（starterKit）自己管，
    // 逐个再注册会在 sheet manager 上双份初始化（命令重复、DOM 双挂）
    const extensions = this.extensionManager.getRootExtensions()
    for (const ext of extensions) {
      sheet.registerExtension(ext)
    }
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
    // 先在 Workbook 级别执行
    const result = this.extensionManager.executeCommand(name, args)
    if (result) return true

    // 如果 Workbook 级别没有，在活动 Sheet 执行
    const activeSheet = this.getActiveSheet()
    if (activeSheet) {
      const sheetResult = activeSheet.executeCommand(name, args)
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

    // 初始化 Workbook 级别的扩展
    this.extensionManager.setup(this._extensionContext)

    // 初始化所有 Sheet 的扩展
    for (const sheet of this._sheets.values()) {
      sheet.setupExtensions()
    }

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
      registerCommand: (name: string, command: CommandFn) => {
        workbook.extensionManager.registerCommand?.(name, command)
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
      registerPlugin: (_plugin: unknown) => {
        // Plugin registration is handled at SheetEditor level
      },
      unregisterPlugin: (_plugin: unknown) => {
        // Plugin unregistration is handled at SheetEditor level
      },
      registerWidgetPlugin: (_plugin: unknown) => {
        // ViewPlugin registration is handled at SheetEditor level
      },
      unregisterWidgetPlugin: (_name: string) => {
        // ViewPlugin unregistration is handled at SheetEditor level
      },
      getContainer: () => document.body, // Workbook 级无 DOM 容器，实际由 SheetEditor 提供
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
