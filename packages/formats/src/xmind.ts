/**
 * XMind 格式解析器
 *
 * XMind 8+ 文件是 ZIP 包，包含：
 * - content.json: 思维导图数据（JSON 格式）
 * - metadata.json: 元数据
 * - manifest.json: 清单
 *
 * content.json 结构：
 * [{
 *   "id": "...",
 *   "class": "sheet",
 *   "title": "Sheet 1",
 *   "rootTopic": {
 *     "id": "...",
 *     "class": "topic",
 *     "title": "Central Topic",
 *     "children": { "attached": [...] }
 *   }
 * }]
 */

import JSZip from 'jszip'
import type { ModelTree, ModelNode } from './model-to-node'

// ==================== XMind JSON 类型 ====================

interface XMindTopic {
  id: string
  class: string
  title: string
  structureClass?: string
  collapsed?: boolean
  /** 旧版 xmind 折叠标记（branch='folded'） */
  branch?: string
  /** summary/boundary 覆盖的子节点下标 [start, end] */
  range?: number[]
  rangeStart?: number
  rangeEnd?: number
  /** relationship 端点 */
  end1Id?: string
  end2Id?: string
  numbering?: {
    numberFormat?: string
    numberSeparator?: string
    prefix?: string
    suffix?: string
    prependingNumbers?: string
  }
  children?: {
    attached?: XMindTopic[]
    summary?: XMindTopic[]
    boundary?: XMindTopic[]
    callout?: XMindTopic[]
    /** 自由主题（floating topic）—— 带 position，只挂在中央主题下 */
    detached?: XMindTopic[]
    relationship?: XMindTopic[]
  }
  markers?: { markerId: string }[]
  labels?: string[]
  hyperlink?: string
  /** free positioning 下拖拽写回的位置 */
  position?: { x: number; y: number }
  image?: {
    src: string
    width: number
    height: number
    align?: string
    borderWidth?: number
    borderColor?: string
    opacity?: number
    shadowVisible?: boolean
    lockRatio?: boolean
    flipAndRotateRecords?: string
  }
  notes?: { plain?: { content: string }; html?: { content: string } }
  href?: string
  style?: { properties?: Record<string, string> }
  comments?: Array<{ author: string; content: string; time?: number }>
  /**
   * topic 级扩展（与 sheet 级同名不同物）。目前只消费 map.unbalanced 的分侧数：
   * SB `models/topic.unBalancedInfo()` = `extensions().getExtension('org.xmind.ui.map.unbalanced')`
   * 的 `content[0]`（`{ name: 'right-number', content: '<n>' }`）。
   */
  extensions?: Array<{ provider?: string; content?: unknown }>
}

/** SB EXTENSION_PROVIDER.UNBALANCED_MAP */
const UNBALANCED_MAP_PROVIDER = 'org.xmind.ui.map.unbalanced'

/**
 * SB `models/topic.unBalancedInfo()` + `view/branchview` 构造函数里的那段：
 * ```js
 * if (this.model.unBalancedInfo()) {
 *   const info = this.model.unBalancedInfo()
 *   if (info.name === 'right-number') {
 *     const content = parseInt(info.content)
 *     this.setUnbalanceRightNumber(isNaN(content) ? 0 : content)
 *   }
 * }
 * ```
 * 没有这个扩展 ⇒ 返回 undefined（由布局侧走 SB 的兜底口径）。
 */
function parseUnbalancedRightNumber(topic: XMindTopic): number | undefined {
  const exts = topic.extensions
  if (!Array.isArray(exts)) return undefined
  const ext = exts.find((e) => e?.provider === UNBALANCED_MAP_PROVIDER)
  const content = ext?.content
  if (!Array.isArray(content) || content.length === 0) return undefined
  const info = content[0] as { name?: string; content?: string }
  if (!info?.name || info.content === undefined || info.content === null || info.content === '') return undefined
  if (info.name !== 'right-number') return undefined
  const n = parseInt(String(info.content), 10)
  return Number.isNaN(n) ? 0 : n
}

interface XMindThemeEntry {
  id?: string
  properties?: Record<string, string>
}

interface XMindSheet {
  id: string
  class: string
  title: string
  /** 'free' | 'fixed' —— free 时 mainTopic 可携带 position 自由定位（SB isFreePositionEnabled） */
  topicPositioning?: 'free' | 'fixed'
  rootTopic: XMindTopic
  theme?: {
    id?: string
    centralTopic?: XMindThemeEntry
    mainTopic?: XMindThemeEntry
    subTopic?: XMindThemeEntry
    rootTopic?: XMindThemeEntry
    floatingTopic?: XMindThemeEntry
    calloutTopic?: XMindThemeEntry
    summaryTopic?: XMindThemeEntry
    map?: XMindThemeEntry
    importantTopic?: XMindThemeEntry
    minorTopic?: XMindThemeEntry
    expiredTopic?: XMindThemeEntry
    [key: string]: XMindThemeEntry | string | undefined
  }
}

// ==================== XMind 属性名 → camelCase 映射（渲染层使用） ====================

const XMIND_PROP_MAP: Record<string, string> = {
  'fo:font-family': 'fontFamily',
  'fo:font-weight': 'fontWeight',
  'fo:font-size': 'fontSize',
  'fo:font-style': 'fontStyle',
  'fo:color': 'fontColor',
  'fo:text-decoration': 'textDecoration',
  'fo:text-transform': 'textTransform',
  'fo:text-align': 'textAlign',
  'svg:fill': 'fillColor',
  'fill-pattern': 'fillPattern',
  'border-line-color': 'borderColor',
  'border-line-width': 'borderWidth',
  'border-line-pattern': 'borderPattern',
  'line-color': 'lineColor',
  'line-width': 'lineWidth',
  'line-class': 'lineClass',
  'line-pattern': 'linePattern',
  'line-corner': 'lineCorner',
  'shape-class': 'shapeClass',
  'shape-corner': 'shapeCorner',
  'arrow-end-class': 'arrowEndClass',
  'arrow-begin-class': 'arrowBeginClass',
  'multi-line-colors': 'multiLineColors',
  // callout 家族（SB STYLE_KEYS.CALLOUT_*）：漏映射会让主题里的 callout-shape-class
  // 以原始 kebab 键留在 theme properties 里，StyleEngine 永远读不到 calloutShapeClass
  'callout-shape-class': 'calloutShapeClass',
  'callout-fill-color': 'calloutFillColor',
  'callout-line-color': 'calloutLineColor',
  'callout-line-class': 'calloutLineClass',
  'callout-line-corner': 'calloutLineCorner',
  'callout-line-pattern': 'calloutLinePattern',
  'callout-line-width': 'calloutLineWidth',
  // 其余 SB STYLE_KEYS（此前全部以原始键透传，StyleEngine 读不到）
  'line-tapered': 'lineTapered',
  'svg:opacity': 'opacity',
  'fo:background-color': 'textBackgroundColor',
  'fo:text-bullet': 'textBullet',
  'fo:margin-left': 'marginLeft',
  'fo:margin-right': 'marginRight',
  'fo:margin-top': 'marginTop',
  'fo:margin-bottom': 'marginBottom',
  'spacing-major': 'spacingMajor',
  'spacing-minor': 'spacingMinor',
  'structure-class': 'structureClass',
  'alignment-by-level': 'alignmentByLevel',
  'color-list': 'colorList',
  'color-gradient': 'gradientColor',
  'fill-gradient': 'fillGradient',
  'border-gradient': 'borderGradient',
  'cjk-font-family': 'cjkFontFamily',
  'allow-overlap': 'allowOverlap',
  'allow-free-position': 'allowFreePosition',
  'background': 'background',
}

/** 将 XMind 属性对象转为 camelCase（供 style engine / view 层调用） */
export function convertXMindProps(
  props: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(props)) {
    const mapped = XMIND_PROP_MAP[key]
    result[mapped || key] = value
  }
  return result
}

/** 将 XMind 主题条目转为 ThemeData 格式（属性名转为 camelCase，供 StyleEngine 识别） */
function convertXMindThemeEntries(
  theme: NonNullable<XMindSheet['theme']>,
): Record<string, { id?: string; properties: Record<string, string> }> {
  const result: Record<string, { id?: string; properties: Record<string, string> }> = {}
  for (const [className, entry] of Object.entries(theme)) {
    if (className === 'id') continue
    if (typeof entry !== 'object' || !entry || !entry.properties) continue
    result[className] = {
      id: entry.id,
      // XMind 使用 kebab-case 属性名（如 "svg:fill"、"fo:font-size"），
      // 这里统一转换为 camelCase（如 "fillColor"、"fontSize"），使 StyleEngine 能正确识别和应用
      properties: convertXMindProps(entry.properties),
    }
  }
  return result
}

// ==================== 解析 ====================

/** XMindTopic → ModelNode */
function convertTopic(topic: XMindTopic): ModelNode {
  const children: ModelNode[] = []
  const summaries: ModelNode[] = []
  const boundaries: ModelNode[] = []

  if (topic.children?.attached) {
    for (const child of topic.children.attached) {
      children.push(convertTopic(child))
    }
  }
  if (topic.children?.summary) {
    for (const s of topic.children.summary) {
      const rangeStart = s.rangeStart ?? s.range?.[0] ?? 0
      const rangeEnd = s.rangeEnd ?? s.range?.[1] ?? rangeStart
      summaries.push({
        id: s.id,
        title: s.title || '',
        children: [],
        rangeStart,
        rangeEnd,
        ...(s.style?.properties ? { style: convertXMindProps(s.style.properties) } : {}),
      })
    }
  }
  if (topic.children?.boundary) {
    for (const b of topic.children.boundary) {
      const rangeStart = b.rangeStart ?? b.range?.[0] ?? 0
      const rangeEnd = b.rangeEnd ?? b.range?.[1] ?? rangeStart
      boundaries.push({
        id: b.id,
        title: b.title || '',
        children: [],
        rangeStart,
        rangeEnd,
        ...(b.style?.properties ? { style: convertXMindProps(b.style.properties) } : {}),
      })
    }
  }
  const callouts: ModelNode[] = []
  if (topic.children?.callout) {
    for (const c of topic.children.callout) {
      callouts.push(convertTopic(c))
    }
  }
  // detached 与 callout 一样是**正常 topic**（有自己的子树），要走 convertTopic 递归；
  // 只读 title/position 会把整棵子树丢掉
  const detached: ModelNode[] = []
  if (topic.children?.detached) {
    for (const d of topic.children.detached) {
      detached.push(convertTopic(d))
    }
  }
  const relationships: ModelNode[] = []
  if (topic.children?.relationship) {
    for (const r of topic.children.relationship) {
      relationships.push({
        id: r.id,
        title: r.title || '',
        children: [],
        sourceId: r.end1Id,
        targetId: r.end2Id,
      })
    }
  }

  return {
    id: topic.id,
    title: topic.title || '',
    children,
    ...(summaries.length ? { summaries } : {}),
    ...(callouts.length ? { callouts } : {}),
    ...(detached.length ? { detached } : {}),
    ...(boundaries.length ? { boundaries } : {}),
    ...(relationships.length ? { relationships } : {}),
    ...(topic.structureClass ? { structureClass: topic.structureClass } : {}),
    ...(parseUnbalancedRightNumber(topic) !== undefined
      ? { unbalancedRightNumber: parseUnbalancedRightNumber(topic) }
      : {}),
    // XMind 原生折叠表示为 branch: 'folded'（snowbrush topic.isCollapse 同）
    ...((topic.collapsed || topic.branch === 'folded') ? { collapsed: true } : {}),
    ...(topic.markers?.length ? { markers: topic.markers.map((m) => m.markerId) } : {}),
    ...(topic.labels?.length ? { labels: topic.labels } : {}),
    ...(topic.image ? { image: {
      url: topic.image.src,
      width: topic.image.width,
      height: topic.image.height,
      ...(topic.image.align ? { align: topic.image.align } : {}),
      ...(topic.image.borderWidth != null ? { borderWidth: topic.image.borderWidth } : {}),
      ...(topic.image.borderColor ? { borderColor: topic.image.borderColor } : {}),
      ...(topic.image.opacity != null ? { opacity: topic.image.opacity } : {}),
      ...(topic.image.shadowVisible != null ? { shadowVisible: topic.image.shadowVisible } : {}),
      ...(topic.image.lockRatio != null ? { lockRatio: topic.image.lockRatio } : {}),
      ...(topic.image.flipAndRotateRecords ? { flipAndRotateRecords: topic.image.flipAndRotateRecords } : {}),
    } } : {}),
    ...(topic.hyperlink ? { link: topic.hyperlink } : {}),
    ...(topic.position && typeof topic.position.x === 'number' ? { position: { x: topic.position.x, y: topic.position.y } } : {}),
    ...(topic.notes?.plain?.content ? { note: topic.notes.plain.content } : {}),
    ...(topic.notes?.html?.content ? { noteHtml: topic.notes.html.content } : {}),
    ...(topic.href ? { href: topic.href } : {}),
    ...(topic.style?.properties ? { style: convertXMindProps(topic.style.properties) } : {}),
    ...(topic.numbering ? { numbering: {
      numberFormat: topic.numbering.numberFormat ?? 'org.xmind.numbering.arabic',
      ...(topic.numbering.numberSeparator ? { numberSeparator: topic.numbering.numberSeparator } : {}),
      ...(topic.numbering.prefix ? { prefix: topic.numbering.prefix } : {}),
      ...(topic.numbering.suffix ? { suffix: topic.numbering.suffix } : {}),
      ...(topic.numbering.prependingNumbers ? { prependingNumbers: topic.numbering.prependingNumbers } : {}),
    } } : {}),
  }
}

/** 收集树中所有节点 ID → ModelNode 的映射 */
function collectTopicIds(node: ModelNode, map: Map<string, ModelNode>): void {
  map.set(node.id, node)
  for (const child of node.children) {
    collectTopicIds(child, map)
  }
}

/** 从 comments.xml 解析评论并挂载到对应节点 */
function attachComments(root: ModelNode, commentsXml: string): void {
  // 使用正则解析 XML（避免引入 DOMParser 依赖）
  // 匹配 <comment object-id="..." time="..." author="...">...<content>...</content>...</comment>
  const commentRegex = /<comment\s[^>]*object-id="([^"]*)"[^>]*>([\s\S]*?)<\/comment>/g
  const topicMap = new Map<string, ModelNode>()
  collectTopicIds(root, topicMap)

  let match: RegExpExecArray | null
  while ((match = commentRegex.exec(commentsXml)) !== null) {
    const commentTag = match[0]
    const objectId = match[1]

    // 提取 time 和 author 属性
    const timeMatch = commentTag.match(/time="(\d+)"/)
    const authorMatch = commentTag.match(/author="([^"]*)"/)

    // 提取 <content>...</content>
    const contentMatch = commentTag.match(/<content[^>]*>([\s\S]*?)<\/content>/)

    if (!contentMatch) continue

    const node = topicMap.get(objectId)
    if (!node) continue

    const comment = {
      author: authorMatch?.[1] ?? '',
      content: contentMatch[1] ?? '',
      ...(timeMatch ? { time: Number(timeMatch[1]) } : {}),
    }

    if (!node.comments) {
      node.comments = []
    }
    node.comments.push(comment)
  }
}

/**
 * 从 XMind ZIP 文件解析
 *
 * @param data - ZIP 文件的 ArrayBuffer 或 Uint8Array
 * @param sheetIndex - 要解析的 sheet 索引（默认 0）
 */
export async function parseXMind(
  data: ArrayBuffer | Uint8Array,
  sheetIndex = 0,
): Promise<ModelTree> {
  const zip = await JSZip.loadAsync(data)

  // 读取 content.json
  const contentFile = zip.file('content.json')
  if (!contentFile) {
    throw new Error('Invalid XMind file: content.json not found')
  }

  const contentText = await contentFile.async('text')
  const sheets: XMindSheet[] = JSON.parse(contentText)

  if (!sheets || sheets.length === 0) {
    throw new Error('XMind file contains no sheets')
  }

  const sheet = sheets[sheetIndex]
  if (!sheet?.rootTopic) {
    throw new Error('XMind sheet has no root topic')
  }

  // 提取主题数据（保留 XMind 原始属性名，转换由渲染层负责）
  let themeData: ModelTree['themeData'] | undefined
  if (sheet.theme) {
    const converted = convertXMindThemeEntries(sheet.theme)
    themeData = Object.keys(converted).length > 0 ? converted : undefined
  }

  const root = convertTopic(sheet.rootTopic)

  // 关联连线（sheet 级 relationships）
  const rawRels = (sheet as { relationships?: XMindTopic[] }).relationships
  const relationships: ModelNode[] = []
  if (rawRels?.length) {
    for (const r of rawRels) {
      relationships.push({
        id: r.id,
        title: r.title || '',
        children: [],
        sourceId: r.end1Id,
        targetId: r.end2Id,
      })
    }
  }

  // 读取 comments.xml（可选文件）
  const commentsFile = zip.file('comments.xml')
  if (commentsFile) {
    const commentsXml = await commentsFile.async('text')
    attachComments(root, commentsXml)
  }

  // 解析 skeleton 结构样式（org.xmind.ui.skeleton.structure.style）：
  // content: { centralTopic: 'org.xmind.ui.map.clockwise', mainTopic: 'org.xmind.ui.logic.right', ... }
  let skeletonStructure: Record<string, string> | undefined
  const rawExts = (sheet as { extensions?: Array<{ provider?: string; content?: unknown }> }).extensions
  if (Array.isArray(rawExts)) {
    for (const ext of rawExts) {
      if (ext?.provider === 'org.xmind.ui.skeleton.structure.style' && ext.content && typeof ext.content === 'object') {
        const map: Record<string, string> = {}
        for (const [role, sc] of Object.entries(ext.content as Record<string, unknown>)) {
          if (typeof sc === 'string' && sc) map[role] = sc
        }
        if (Object.keys(map).length > 0) skeletonStructure = map
      }
    }
  }

  return {
    root,
    title: sheet.title,
    themeData,
    ...(relationships.length ? { relationships } : {}),
    ...(skeletonStructure ? { skeletonStructure } : {}),
    ...(sheet.topicPositioning ? { topicPositioning: sheet.topicPositioning } : {}),
  }
}

// ==================== 导出 ====================

/** XML 特殊字符转义 */
function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 收集树中所有评论（object-id → comments） */
function collectAllComments(
  node: ModelNode,
  map: Map<string, Array<{ author: string; content: string; time?: number }>>,
): void {
  if (node.comments?.length) {
    map.set(node.id, node.comments)
  }
  for (const child of node.children) {
    collectAllComments(child, map)
  }
}

/** 生成 comments.xml 内容 */
function generateCommentsXml(
  commentsMap: Map<string, Array<{ author: string; content: string; time?: number }>>,
): string {
  if (commentsMap.size === 0) return ''

  const comments: string[] = []
  for (const [objectId, commentList] of commentsMap) {
    for (const comment of commentList) {
      const timeAttr = comment.time != null ? ` time="${comment.time}"` : ''
      comments.push(
        `<comment author="${escapeXml(comment.author)}"${timeAttr} object-id="${objectId}"><content>${escapeXml(comment.content)}</content></comment>`,
      )
    }
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?><comments xmlns="urn:xmind:xmap:xmlns:comments:2.0" version="2.0">${comments.join('')}</comments>`
}

/** ModelNode → XMindTopic */
function modelToXMindTopic(node: ModelNode): XMindTopic {
  const topic: XMindTopic = {
    id: node.id,
    class: 'topic',
    title: node.title,
  }

  if (node.structureClass) topic.structureClass = node.structureClass
  if (node.collapsed) {
    topic.collapsed = true
    topic.branch = 'folded'
  }
  if (node.markers?.length) topic.markers = node.markers.map((m) => ({ markerId: m }))
  if (node.labels?.length) topic.labels = node.labels
  if (node.image) {
    topic.image = {
      src: node.image.url,
      width: node.image.width,
      height: node.image.height,
      ...(node.image.align ? { align: node.image.align } : {}),
      ...(node.image.borderWidth != null ? { borderWidth: node.image.borderWidth } : {}),
      ...(node.image.borderColor ? { borderColor: node.image.borderColor } : {}),
      ...(node.image.opacity != null ? { opacity: node.image.opacity } : {}),
      ...(node.image.shadowVisible != null ? { shadowVisible: node.image.shadowVisible } : {}),
      ...(node.image.lockRatio != null ? { lockRatio: node.image.lockRatio } : {}),
      ...(node.image.flipAndRotateRecords ? { flipAndRotateRecords: node.image.flipAndRotateRecords } : {}),
    }
  }
  if (node.note || node.noteHtml) {
    topic.notes = {}
    if (node.note) topic.notes.plain = { content: node.note }
    if (node.noteHtml) topic.notes.html = { content: node.noteHtml }
  }
  if (node.href) topic.href = node.href
  if (node.numbering) topic.numbering = node.numbering

  if (node.children.length > 0) {
    topic.children = {
      attached: node.children.map((child) => modelToXMindTopic(child)),
    }
  }

  return topic
}

/**
 * 将 ModelTree 导出为 XMind ZIP
 */
export async function exportXMind(
  tree: ModelTree,
  _filename = 'mindmap.xmind',
): Promise<Blob> {
  const zip = new JSZip()

  const sheet: XMindSheet = {
    id: 'sheet-0',
    class: 'sheet',
    title: tree.title || 'Sheet 1',
    rootTopic: modelToXMindTopic(tree.root),
  }

  zip.file('content.json', JSON.stringify([sheet], null, 2))
  zip.file('metadata.json', JSON.stringify({ creator: { name: 'tomind', version: '0.1.0' } }))

  // 收集并导出 comments.xml
  const commentsMap = new Map<string, Array<{ author: string; content: string; time?: number }>>()
  collectAllComments(tree.root, commentsMap)

  const manifestEntries: Record<string, unknown> = { 'content.json': {}, 'metadata.json': {} }

  if (commentsMap.size > 0) {
    const commentsXml = generateCommentsXml(commentsMap)
    zip.file('comments.xml', commentsXml)
    manifestEntries['comments.xml'] = {}
  }

  zip.file('manifest.json', JSON.stringify({ 'file-entries': manifestEntries }))

  return zip.generateAsync({ type: 'blob', mimeType: 'application/x-xmind' })
}
