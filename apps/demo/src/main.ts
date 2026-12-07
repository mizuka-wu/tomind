import { setLogSink, consoleSink } from '@tomind/log'
// 调试：URL 加 ?log=1 打开全量日志（scope:action 格式）
if (location.search.includes('log=1')) setLogSink(consoleSink)
import { WorkbookEditor } from '@tomind/editor'
import { StyleEngine, isSkeletonKey, isColorKey } from '@tomind/style'
import type { ThemeData } from '@tomind/style'
import { SheetState, Transaction } from '@tomind/state'
import { SheetBarUIExtension } from './sheet-bar'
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
    extensions: [StarterKit, SheetBarUIExtension],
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

  buildStylePanel(workbook)
}

// ==================== 样式面板（S7b） ====================
// 选中主题时浮现：填充/线色/线型/形状 四组，全部走 node.setStyle 命令（undo 一步）
function buildStylePanel(workbook: any) {
  const GROUPS: Array<{ label: string; key: string; items: Array<[string, string, string]> }> = [
    { label: '填充', key: 'fillColor', items: [['#fff2cc', '黄', '#fff2cc'], ['#f8cecc', '红', '#f8cecc'], ['#d5e8d4', '绿', '#d5e8d4'], ['#dae8fc', '蓝', '#dae8fc'], ['#e1d5e7', '紫', '#e1d5e7']] },
    { label: '线色', key: 'borderColor', items: [['#333333', '黑', '#333333'], ['#d94e5d', '红', '#d94e5d'], ['#4d90fe', '蓝', '#4d90fe']] },
    { label: '线型', key: 'borderPattern', items: [['solid', '实', '#fff'], ['dash', '虚', '#fff']] },
    { label: '形状', key: 'shapeClass', items: [['roundedRect', '圆', '#fff'], ['rect', '方', '#fff'], ['ellipse', '椭', '#fff'], ['underline', '线', '#fff']] },
  ]
  const panel = document.createElement('div')
  panel.id = 'style-panel'
  panel.style.cssText = 'position:fixed;right:12px;top:12px;z-index:999;background:#fff;border:1px solid #ddd;border-radius:8px;padding:10px 12px;font:12px/1.8 sans-serif;display:none;width:190px;box-shadow:0 2px 8px rgba(0,0,0,.15)'
  panel.innerHTML = GROUPS.map(g =>
    `<div style="display:flex;align-items:center;gap:6px"><span style="width:28px;color:#666">${g.label}</span>` +
    g.items.map(([v, t, c]) =>
      `<button class="style-chip" data-key="${g.key}" data-value="${v}" title="${t}" ` +
      `style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;background:${c};font-size:11px">${t}</button>`).join('') +
    '</div>').join('') +
    // 文本样式组（富文本 R4 轻量版：作用整题 attributeTitle）
    `<div style="display:flex;align-items:center;gap:6px"><span style="width:28px;color:#666">文本</span>` +
    `<button class="style-chip" data-rich="1" data-key="fo:font-weight" data-value="bold" title="加粗" style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;font-weight:bold;font-size:11px">B</button>` +
    `<button class="style-chip" data-rich="1" data-key="fo:font-style" data-value="italic" title="斜体" style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;font-style:italic;font-size:11px">I</button>` +
    `<button class="style-chip" data-rich="1" data-key="fo:color" data-value="#d94e5d" title="红字" style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;color:#d94e5d;font-size:11px">A</button>` +
    `<button class="style-chip" data-rich="1" data-key="fo:font-size" data-value="20" title="大号" style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;font-size:14px">大</button>` +
    `<button class="style-chip" data-rich-clear="1" title="清除文字样式" style="min-width:24px;height:22px;cursor:pointer;border:1px solid #bbb;border-radius:4px;font-size:11px">清</button>` +
    '</div>'
  document.body.appendChild(panel)

  // mousedown 不吃焦点：编辑态点面板时保住 contenteditable 选区
  panel.addEventListener('mousedown', (e) => e.preventDefault())

  panel.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest?.('.style-chip') as HTMLElement | null
    if (!btn) return
    const sheet = workbook.getActiveSheet()
    const nodeId = sheet?.state?.selection?.elements?.[0]?.id
    if (!nodeId) return
    if (btn.dataset.richClear) {
      workbook.executeCommand('title.clearStyle', { nodeId })
    } else if (btn.dataset.rich) {
      // 编辑态 → 作用编辑器选区；非编辑态 → 整题
      const editing = document.querySelector('[data-tomind-rich-editing]')
      const cmd = editing ? 'editor.applyStyle' : 'title.applyStyle'
      workbook.executeCommand(cmd, { nodeId, style: { [btn.dataset.key!]: btn.dataset.value } })
    } else {
      workbook.executeCommand('node.setStyle', { nodeId, style: { [btn.dataset.key!]: btn.dataset.value } })
    }
  })

  workbook.on('selection:changed', () => {
    const sheet = workbook.getActiveSheet()
    const el = sheet?.state?.selection?.elements?.[0]
    panel.style.display = el && ['topic', 'summary', 'detached', 'boundary'].includes(String(el.type)) ? 'block' : 'none'
  })
}

document.addEventListener('DOMContentLoaded', init)
