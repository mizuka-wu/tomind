import { setLogSink, consoleSink } from '@tomind/log'
// 调试：URL 加 ?log=1 打开全量日志（scope:action 格式）
if (location.search.includes('log=1')) setLogSink(consoleSink)
import { WorkbookEditor } from '@tomind/editor'
import { StyleEngine, isSkeletonKey, isColorKey } from '@tomind/style'
import type { ThemeData } from '@tomind/style'
import { SheetState, Transaction } from '@tomind/state'
import { SheetBarUIExtension } from './sheet-bar'
import { MenuBarUIExtension } from './menubar'
import { InspectorUIExtension } from './inspector'
import { FloatingCapsuleExtension } from './floating-capsule'
import { LayoutEngine } from '@tomind/layout'
import { StarterKit } from '@tomind/starter-vanilla'
import { parseXMind } from '@tomind/formats/xmind'
import { modelToNodeDesc } from '@tomind/formats/model-to-node'

// 全局调试接口
declare global {
  interface Window {
    __tomind: {
      workbook: WorkbookEditor
      styleEngine: StyleEngine
      layoutEngine: LayoutEngine
      state: SheetState
      doc: any
      rawXMind: any
      themeData: any
      getStyle: (nodeId: string) => any
      getClassStyle: (nodeType: string) => any
    }
  }
}

async function init() {
  const container = document.getElementById('app')
  if (!container) {
    throw new Error('Container #app not found')
  }

  const styleEngine = new StyleEngine()
  const layoutEngine = new LayoutEngine()

  // 加载 xmind 文件
  let doc: any
  let rawXMind: any
  let xmindThemeData: Record<string, unknown> | undefined
  try {
    const resp = await fetch('./demo.xmind')
    const buffer = await resp.arrayBuffer()
    rawXMind = await parseXMind(new Uint8Array(buffer))
    const topicNode = modelToNodeDesc(rawXMind)
    doc = topicNode
    xmindThemeData = rawXMind.themeData
    console.log('[demo] loaded xmind:', rawXMind.title)
  } catch (e) {
    console.error('[demo] failed to load xmind, using sample data:', e)
    const { createSampleDoc } = await import('./sample-data')
    doc = createSampleDoc()
  }

  // 服务端模式：?server=<apiBase>[&sheet=id] —— 文档从 OpenAPI 加载，命令实时同步上报
  const urlParams = new URLSearchParams(location.search)
  const serverBase = urlParams.get('server')
  const serverSheetId = urlParams.get('sheet') ?? 'demo'
  if (serverBase) {
    const { serverLoadDoc } = await import('./server-sync')
    doc = await serverLoadDoc(serverBase, serverSheetId, doc)
  }

  const state = SheetState.create({ doc })

  const workbook = new WorkbookEditor({
    styleEngine,
    layoutEngine,
    editable: true,
    extensions: [StarterKit, SheetBarUIExtension, MenuBarUIExtension, InspectorUIExtension, FloatingCapsuleExtension],
  })

  workbook.addSheet({
    id: 'sheet-1',
    name: 'Main Sheet',
    state,
    dom: container,
  })

  workbook.setup()

  if (serverBase) {
    const { installServerSync } = await import('./server-sync')
    await installServerSync(workbook, serverBase, serverSheetId)
  }

  // XMind 主题必须在 workbook.setup() 之后加载，否则会被 PresetThemeExtension 覆盖
  if (xmindThemeData) {
    const themeId = (xmindThemeData as any).map?.id || (xmindThemeData as any).centralTopic?.id || 'xmind'
    
    const skeleton: ThemeData = {}
    const color: ThemeData = {}
    
    for (const [className, entry] of Object.entries(xmindThemeData)) {
      if (typeof entry !== 'object' || entry === null) continue
      const skeletonProps: Record<string, unknown> = {}
      const colorProps: Record<string, unknown> = {}
      // entry 形如 { id, properties } —— 必须遍历 properties，否则主题完全不生效
      for (const [key, value] of Object.entries((entry as Record<string, any>).properties ?? {})) {
        if (isSkeletonKey(key)) {
          skeletonProps[key] = value
        } else {
          colorProps[key] = value
        }
      }
      if (Object.keys(skeletonProps).length > 0) {
        skeleton[className] = { id: (entry as any).id, properties: skeletonProps as any }
      }
      if (Object.keys(colorProps).length > 0) {
        color[className] = { id: (entry as any).id, properties: colorProps as any }
      }
    }
    
    styleEngine.loadTheme({
      id: themeId,
      skeleton,
      color,
    })
    styleEngine.setActiveTheme(themeId)
    console.log('[demo] loaded xmind theme:', Object.keys(xmindThemeData))
  }

  // 主题在 renderInitial 之后加载，必须强制重绘才能应用新样式
  workbook.refreshStyles()

  // 注入外框+概要演示结构（走发布命令，覆盖 boundary/summary 渲染与编辑链路）
  {
    const activeSheet = workbook.getActiveSheet()
    const d = activeSheet?.state.doc
    const kids = d?.children?.attached ?? []
    if (d && kids.length >= 3) {
      workbook.executeCommand('boundary.add', { nodeId: kids[1].id, title: '外框要点' })
      workbook.executeCommand('summary.add', { nodeId: kids[2].id, label: '阶段小结' })
      console.log('[demo] boundary+summary injected')
    }
  }

  // 暴露调试接口到 window
  window.__tomind = {
    workbook,
    styleEngine,
    layoutEngine,
    state,
    doc,
    rawXMind,
    themeData: xmindThemeData,
    getStyle: (nodeId: string) => {
      const activeSheet = workbook.getActiveSheet()
      if (!activeSheet) return null
      return styleEngine.getLeaferStyle(activeSheet.state, nodeId)
    },
    getClassStyle: (nodeType: string) => {
      const theme = styleEngine.getActiveTheme()
      if (!theme) return null
      return theme[nodeType] ?? null
    },
  }

  // WebMCP：把命令层暴露成浏览器内 MCP tools（供 agent 操控在线 demo）
  {
    const { setupWebMCP } = await import('./webmcp')
    ;(window as any).__tomindSheetIds = workbook.getSheetIds?.() ?? ['sheet-1']
    setupWebMCP(workbook)
  }

  console.log('[demo] debug interface ready: window.__tomind')
  console.log('[demo] try: __tomind.doc, __tomind.state.doc, __tomind.getStyle("nodeId"), __tomind.getClassStyle("mainTopic")')
}

document.addEventListener('DOMContentLoaded', init)
