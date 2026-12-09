/**
 * @tomind/starter-vanilla — 默认扩展预装包
 */

// 引擎核心
import type { Extension, StarterKitOptions } from '@tomind/core'
import { createExtension } from '@tomind/core'

// 具体扩展
import { KeymapExtension, ViewportExtension, HistoryExtension, BoundaryExtension, SummaryExtension, RelationshipExtension, ToolbarExtension, CollapseExtension, TopicExtension, SelectionExtension, CopyPasteExtension, EditBridgeExtension, ContextMenuExtension, PresetThemeExtension, // Part 扩展
  ImageExtension, MarkersExtension, LabelsExtension, NoteExtension, NotePanelExtension, FindReplaceExtension, SheetOpsExtension, ExportExtension, LinkExtension, CommentsExtension, MathjaxExtension, LegendExtension, InformationIconExtension, IndicatorExtension, // 布局（一个大类一个文件夹，文件夹导出多个方向插件）
  TreeRightExtension, TreeLeftExtension, TreeDownExtension, TreeUpExtension, MapExtension, MapClockwiseExtension, MapAnticlockwiseExtension, MapUnbalancedExtension, LogicRightExtension, LogicLeftExtension, BraceRightExtension, BraceLeftExtension, OrgChartDownExtension, OrgChartUpExtension, TimelineHorizontalExtension, TimelineHorizontalUpExtension, TimelineHorizontalDownExtension, TimelineSidedHorizontalExtension, TimelineThroughVerticalExtension, TimelineVerticalExtension, FishboneLeftHeadedExtension, FishboneRightHeadedExtension, SpreadsheetExtension, SpreadsheetColumnExtension, TreeTableExtension, TreeTableTopTitleExtension, NumberingExtension, // 拖拽交互
  DragHandlerExtension, DraggableExtension, DropExtension, SelectDragExtension, FreeTopicExtension, StyleOpsExtension,
  SnapGuideExtension } from '@tomind/extensions'

// ==================== 内置扩展列表 ====================

const builtInExtensions: Extension<any, any, any>[] = [
  // 结构元素（节点类型）
  TopicExtension,

  // 布局（每个方向独立插件，按需选用）
  TreeRightExtension,
  TreeLeftExtension,
  TreeDownExtension,
  TreeUpExtension,
  MapExtension,
  MapClockwiseExtension,
  MapAnticlockwiseExtension,
  MapUnbalancedExtension,
  LogicRightExtension,
  LogicLeftExtension,
  BraceRightExtension,
  BraceLeftExtension,
  OrgChartDownExtension,
  OrgChartUpExtension,
  TimelineHorizontalExtension,
  TimelineHorizontalUpExtension,
  TimelineHorizontalDownExtension,
  TimelineSidedHorizontalExtension,
  TimelineThroughVerticalExtension,
  TimelineVerticalExtension,
  FishboneLeftHeadedExtension,
  FishboneRightHeadedExtension,
  SpreadsheetExtension,
  SpreadsheetColumnExtension,
  TreeTableExtension,
  TreeTableTopTitleExtension,

  // 核心编辑
  KeymapExtension,
  ViewportExtension,
  SelectionExtension,
  HistoryExtension,
  EditBridgeExtension,
  FreeTopicExtension,
  StyleOpsExtension,

  // 结构装饰
  BoundaryExtension,
  SummaryExtension,
  RelationshipExtension,
  ToolbarExtension,
  CollapseExtension,

  // 交互
  CopyPasteExtension,
  DragHandlerExtension,
  DraggableExtension,
  DropExtension,
  SelectDragExtension,
  SnapGuideExtension,

  // 编号
  NumberingExtension,
  ContextMenuExtension,

  // Part 扩展（topic 组件）
  ImageExtension,
  MarkersExtension,
  LabelsExtension,
  NoteExtension,
  NotePanelExtension,
  FindReplaceExtension,
  SheetOpsExtension,
  ExportExtension,
  LinkExtension,
  CommentsExtension,
  MathjaxExtension,
  LegendExtension,
  InformationIconExtension,
  IndicatorExtension,

  // 主题
  PresetThemeExtension,
]

// ==================== StarterKit ====================

function createStarterKit(options: StarterKitOptions = {}) {
  const { extensions: extraExtensions = [], ...extensionConfigs } = options

  const allExtensions: Extension<any, any, any>[] = []

  for (const ext of builtInExtensions) {
    const config = extensionConfigs[ext.name]
    if (config === false) continue
    if (config && typeof config === 'object') {
      allExtensions.push(ext.configure(config as Record<string, unknown>))
    } else {
      allExtensions.push(ext)
    }
  }

  for (const ext of extraExtensions) {
    if (ext !== false) {
      allExtensions.push(ext)
    }
  }

  return createExtension({
    name: 'starterKit',
    type: 'extension',
    defaultOptions: { enabled: true },

    // 子扩展对收集视图可见（getExtensions flatten）：右键菜单等统一收集依赖
    getChildren: () => allExtensions,

    addKeyboardShortcuts() {
      const shortcuts: Record<string, import('@tomind/core').KeyboardShortcutHandler> = {}
      for (const ext of allExtensions) {
        if (!ext.isEnabled()) continue
        if (ext.addKeyboardShortcuts) {
          Object.assign(shortcuts, ext.addKeyboardShortcuts())
        }
      }
      return shortcuts
    },

    onCreate(ctx) {
      const cleanupFns: (() => void)[] = []

      for (const ext of allExtensions) {
        if (!ext.isEnabled()) continue

        // 每个子扩展要自己的 storage（addStorage 引导 + 挂到 ext 上）：
        // 此前所有子扩展共享 starterKit 的空 storage，有状态扩展（toolbar 等）全部串台
        if (ext.addStorage && !ext.storage) {
          ext.storage = ext.addStorage()
        }
        const extCtx = ext.storage ? { ...ctx, storage: ext.storage } : ctx

        if (ext.commands) {
          for (const [cmdName, cmdFactory] of Object.entries(ext.commands)) {
            const fullName = `${ext.name}.${cmdName}`
            ctx.registerCommand(fullName, cmdFactory as unknown as import('@tomind/core').CommandFn)
          }
        }

        if (ext.addLayout) {
          const algorithm = ext.addLayout()
          ctx.registerLayout(algorithm)
        }

        if (ext.onCreate) {
          const cleanup = ext.onCreate(extCtx as never)
          if (cleanup) {
            cleanupFns.push(cleanup)
          }
        }
      }

      return () => {
        for (const cleanup of cleanupFns) {
          cleanup()
        }
      }
    },

    // 子扩展的 DOM 挂载生命周期必须转发（此前只转发 commands/addLayout/onCreate，
    // 所有 onDOMMount 型扩展——legend/toolbar 等——整体漏挂载）
    onDOMMount(ctx: import('@tomind/core').ExtensionContext, container: HTMLElement) {
      const domCleanups: (() => void)[] = []
      for (const ext of allExtensions) {
        if (!ext.isEnabled() || !ext.onDOMMount) continue
        try {
          // 必须携带各子扩展自己的 storage（initializeExtension 时 addStorage 的结果），
          // 否则子扩展拿到的是 starterKit 的空 storage，mode 等状态全部失联
          const extCtx = ext.storage ? { ...ctx, storage: ext.storage } : ctx
          const cleanup = ext.onDOMMount(extCtx as never, container as never)
          if (cleanup) domCleanups.push(cleanup as () => void)
        } catch (e) {
          console.error(`starterKit: onDOMMount "${ext.name}" failed:`, e)
        }
      }
      return () => {
        for (const cleanup of domCleanups) cleanup()
      }
    },
  })
}

export const StarterKit = createStarterKit()

export const StarterKitFactory = {
  create: createStarterKit,
  configure: (options: StarterKitOptions) => createStarterKit(options),
}

export type { StarterKitOptions } from '@tomind/core'
