/**
 * StyleEngine — 主题管理 + 样式计算引擎
 *
 * 职责：
 * 1. 管理主题（设置、切换、合成）
 * 2. 基于 Doc 树计算节点样式
 * 3. 提供样式查询 API
 *
 * 主题来源：
 * - 预设主题包（skeleton + color）
 * - 用户自定义主题
 * - 默认主题（硬编码）
 *
 * 解析优先级（高→低）：
 * 1. User Style        — topic.style（用户直接设置）
 * 2. User Class        — topic.classList → theme（显式分配的类样式）
 * 3. Sheet Style       — state.style（sheet 级别 user override）
 * 4. Parent Inherit    — 沿 doc 树向上查找（仅限继承属性）
 * 5. Theme Class Style — theme[className]（主题的类默认样式）
 * 6. Default Style     — 硬编码默认值
 *
 * 与旧系统对照：
 * - state.theme ↔ sheetModel.theme()（主题数据）
 * - state.style ↔ sheetModel.style()（sheet 级 user override）
 * - topic.style ↔ topicModel.style()（节点级 user style）
 * - topic.classList ↔ topicModel.classList()（显式类分配）
 *
 * inherit 规则：
 * - 值为 null/undefined 时跳过（不覆盖下层）
 * - 值为 "inherit" 时显式继承父级
 * - 值为 "none" 时表示"无"（不是继承，是显式无值）
 * - 值为 "initial" 时重置为默认值
 */

import type { SheetState } from '@tomind/state'
import type { NodeDesc } from '@tomind/schema'
import { numberingKey } from '@tomind/state'
import type { ResolvedStyle, ThemeData, StyleComputeOptions, NodeType, StyleValue, LeaferStyle } from './style-types'
import { isThemeClassEntry, resolveColorVariables } from './style-types'
import { classifyNode, getParentId, findById, getMainTopicAncestor, isAncestorFloating } from './classify'
import { getAvailableChildStructure, SIMILAR_STRUCTURE_MAP } from './structure-class'
import { DEFAULT_STYLES, getDefaultStyle } from './default-styles'
import { normalizeStyleObject, serializeStyleObject, normalizeClassName } from './style-converter'
import { parseClassList, getClassStyles } from '@tomind/state'
import { SKELETON_KEY_SET, COLOR_KEY_SET } from './style-keys'

/**
 * SB `topicstyleselector.protectedParentStyleValue`（BEFORE_THEME_GROUP）里特殊处理的键：
 * 父值压过本节点的默认值。见 applyParentProtectedKeys。
 */
const PARENT_PROTECTED_KEYS = ['lineColor', 'linePattern', 'arrowEndClass'] as const
// lineWidth 曾在此列（d81000b，SB=3pt 场景推断）——F03/BC live probe 翻案：
// SB callout resolved line-width ≡ `theme(calloutTopic) || default` 双例证实
// （BC theme 2pt⇒2pt；F03 无 theme⇒default 1pt，父 m1 的 2pt 不参与；
//  parent 分支 `target.parent() && isBranch(...)` 对 topicModel.parent() 恒 false）。
// 无父保护，lineWidth 走常规层序。
import { colord, extend } from 'colord'
import a11yPlugin from 'colord/plugins/a11y'

extend([a11yPlugin])

/** 空主题回退 — 集中边界断言 */
const EMPTY_THEME: ThemeData = {}

/** 空样式回退 — 集中边界断言 */
const EMPTY_STYLE: ResolvedStyle = {}

/** 安全解析 ThemeData（unknown → ThemeData，失败返回 EMPTY_THEME） */
function toThemeData(value: unknown): ThemeData {
  if (typeof value === 'object' && value !== null) return value as ThemeData
  return EMPTY_THEME
}

/** 安全解析 ResolvedStyle（unknown → ResolvedStyle，失败返回 EMPTY_STYLE） */
function toResolvedStyle(value: unknown): ResolvedStyle {
  if (typeof value === 'object' && value !== null) return value as ResolvedStyle
  return EMPTY_STYLE
}

/**
 * 从 node.attrs 获取类型化属性值
 */
function getAttr<T>(attrs: Readonly<Record<string, unknown>>, key: string): T | undefined {
  const val = attrs[key]
  return val !== undefined ? val as T : undefined
}

/** snowbrush TREE_TABLE_GROUP_LIST */
const TREETABLE_STRUCTURE_CLASSES: readonly string[] = [
  'org.xmind.ui.treetable',
  'org.xmind.ui.treetable.toptitle',
]

/** snowbrush BRACE_BRANCH_CONNECTION（normalizeClassName 后的短名） */
const BRACE_LINE_CLASSES: readonly string[] = ['brace', 'brace2', 'brace3', 'brace4', 'brace5']

/** snowbrush STRUCTURECLASS.BRACELEFT / BRACERIGHT */
const BRACE_STRUCTURE_CLASSES: readonly string[] = [
  'org.xmind.ui.brace.left',
  'org.xmind.ui.brace.right',
]

/** snowbrush DEAFULT_FONT_FAMILT */
const DEFAULT_FONT_FAMILY_CHAIN: readonly string[] = [
  'NeverMind',
  'Microsoft YaHei',
  'PingFang SC',
  'Microsoft JhengHei',
]

/**
 * 对齐 snowbrush mindmapstyleselector 的 fo:font-family 特殊处理：
 * 级联出来的值不是最终值，还要拼上 CJK 回退链 + 'sans-serif'，逐项去重并加引号。
 *
 * 缺了这一步，主题里写的裸字体名（如 "NeverMind"，本机未安装）会让浏览器
 * 逐字回退到系统默认字体，中日韩混排的 ASCII/数字部分宽度偏窄
 * （实测 "范围-50～150摄氏度" 14px：裸值 123.66 vs SB 链 131.106）。
 */
function buildFontFamilyChain(value: string): string {
  const parts = [value, ...DEFAULT_FONT_FAMILY_CHAIN]
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && v !== '$system$')
    .map((v) => (v[0] === "'" || v[0] === '"' ? v : `'${v}'`))
  parts.push('sans-serif')
  return Array.from(new Set(parts)).join(',')
}

const LINE_CLASS_BRACE = 'org.xmind.branchConnection.brace'

/**
 * 参与 smart color 派生的主题类（SB smartcolordescriptor 的 `utils.isBranch`）。
 * boundary / summary / relationship 不是 BranchView：SB 只给它们派生 TEXT_COLOR（rule 2），
 * fill 走各自的 figure.lineColor —— TM 这三类零 fixture 覆盖，本轮不实现。
 */
const SMART_COLOR_TOPIC_CLASSES: ReadonlySet<string> = new Set([
  'centralTopic',
  'mainTopic',
  'subTopic',
  'floatingTopic',
  'calloutTopic',
  'summaryTopic',
])

/** SB common/constants/styles.PRIVATE_TOPICSHAPE */
const SHAPE_CLASS_MATRIX_MAIN = 'org.xmind.topicShape.matrixMain'
const SHAPE_CLASS_TREETABLE_MAIN = 'org.xmind.topicShape.treetable.main'
/** SB MATRIX_GROUP_LIST */
const MATRIX_STRUCTURE_CLASSES: readonly string[] = [
  'org.xmind.ui.spreadsheet',
  'org.xmind.ui.spreadsheet.column',
]
const LINE_CLASS_ROUNDED_ELBOW = 'org.xmind.branchConnection.roundedElbow'
const LINE_CLASS_STRAIGHT = 'org.xmind.branchConnection.straight'

/** snowbrush STRUCTURECLASS.TIMELINETHROUGHVERTICAL */
const TIMELINE_THROUGH_VERTICAL_STRUCTURE_CLASS = 'org.xmind.ui.timeline.through.vertical'

function structureClassOf(doc: NodeDesc, topicId: string): string | undefined {
  const node = findById(doc, topicId)
  if (!node) return undefined
  const sc = getAttr<unknown>(node.attrs, 'structureClass')
  return typeof sc === 'string' ? sc : undefined
}

/**
 * 解析节点的生效 structureClass：
 * 自身 attrs.structureClass 优先，否则按 skeleton structure style
 * （centralTopic / mainTopic / subTopic）推导 —— 对齐 SB branchView.getStructureClass()。
 */
function resolveStructureClass(doc: NodeDesc, topicId: string, depth: number): string | null {
  const own = structureClassOf(doc, topicId)
  if (own) return own
  const sk = getAttr<Record<string, unknown>>(doc.attrs ?? {}, 'skeletonStructure')
  if (!sk) return null
  const role = depth === 0 ? 'centralTopic' : depth === 1 ? 'mainTopic' : 'subTopic'
  const sc = sk[role] ?? sk.mainTopic
  return typeof sc === 'string' && sc ? sc : null
}

/**
 * SB `getViewStructure` 的**继承**语义：preset 缺失时 `getChildStructure(parentStructure, …)`，
 * 而 AbstractStructure 的默认实现就是 `return parentStructure` ⇒ 生效结构会一路往下传。
 *
 * `resolveStructureClass` 没有这一步（它只有 `sk[role] ?? sk.mainTopic` 的兜底），
 * 于是「skeleton 没写 subTopic、父分支显式声明 brace.right」时深层节点拿不到 brace ⇒
 * `structuredescriptor[BEFORE_USER]` 的 line-class 覆盖只命中最外层。
 * 实测 test-brace-inherit（root=brace.right、**没有 skeleton**）：**222 条边**
 * SB lineClass=brace / TM=roundedElbow，连线几何 mean 6.40 / max 60.00（布局侧 Δ 全 0，
 * 因为布局用的是 @tomind/layout 自己那份 resolveStructures，早就按继承算了）。
 *
 * 实现取「最近的、有确定结构（自身声明或 skeleton 精确命中）的祖先」，
 * 与 SB 的逐层 available/镜像过滤在**本函数的用途上**等价：这一层只判
 * 「是不是 brace.*」和「是不是 timeline.through.vertical」，而镜像/available 只会在
 * 同族内部换向（logic.right↔left、brace.right↔left），不会跨族变成/变不成 brace。
 *
 * ⚠️ 唯一会错的是 `getChildStructure` 被覆写过、**子结构与父结构不同族**的宿主：
 * timeline.through.vertical 的子分支在 SB 里是 logic.left/right（交替），
 * timeline.horizontal 的是 timeline.horizontal.up/down，map 的是 logic.left/right。
 * 继承下来会误判成父结构（through.vertical 会把整棵子树的轴线都强制 straight）
 * ⇒ 这几类宿主**不参与继承**（返回 null = 不覆盖），需要时按 index/侧向另行解析。
 */
const NO_INHERIT_PARENT_STRUCTURES: readonly string[] = [
  'org.xmind.ui.timeline.through.vertical',
  'org.xmind.ui.timeline.horizontal',
  'org.xmind.ui.timeline.horizontal.up',
  'org.xmind.ui.timeline.horizontal.down',
  'org.xmind.ui.timeline.sided.horizontal',
  'org.xmind.ui.timeline.vertical',
  'org.xmind.ui.spreadsheet',
  'org.xmind.ui.spreadsheet.column',
]

/**
 * SB `getViewStructure` 的 presetStructure —— **按 className 精确取，没有 subTopic→mainTopic 兜底**
 * （`resolveStructureClass` 那个 `?? sk.mainTopic` 是 TM 自己的近似，会把继承挡掉：
 *  实测 test-org-brace-branch 的 d2+ 拿到 skeleton.mainTopic = org-chart.down ⇒ 判不出 brace，
 *  28 条边 lineClass 仍错、几何 0.38/13.00）。
 */
function structurePresetExact(doc: NodeDesc, topicId: string, depth: number): string | null {
  const own = structureClassOf(doc, topicId)
  if (own) return own
  const sk = getAttr<Record<string, unknown>>(doc.attrs ?? {}, 'skeletonStructure')
  if (!sk) return null
  const role = depth === 0 ? 'centralTopic' : depth === 1 ? 'mainTopic' : 'subTopic'
  const sc = sk[role]
  return typeof sc === 'string' && sc ? sc : null
}

/**
 * SB `getViewStructure` 的第一关：preset 必须在**父结构**的 `getAvailableChildStructure` 里
 * （或它的镜像在），否则 preset 作废、走父结构的 `getChildStructure`。
 *
 * 侧向在这一层是未知的（要按 index / 落位才知道），所以两侧任一可用就算可用 ——
 * 镜像只在**同族**内换向（logic.left↔right、brace.left↔right、org-chart.up↔down、fishbone 左右），
 * 而本函数的消费方只判「是不是 brace.*」和「是不是 timeline.through.vertical」，同族换向不影响结论。
 */
function isPresetAvailableUnder(parentEff: string, preset: string): boolean {
  const usable = (childIsRight: boolean): boolean => {
    const available = getAvailableChildStructure(parentEff, { childIsRight })
    if (available.includes(preset)) return true
    const similar = SIMILAR_STRUCTURE_MAP[preset]
    return similar !== undefined && available.includes(similar)
  }
  return usable(true) || usable(false)
}

function resolveStructureClassInherited(state: SheetState, topicId: string): string | null {
  const doc = state.doc
  const own = structurePresetExact(doc, topicId, getDepthFromDoc(state, topicId))
  if (own) {
    const parentId = getParentId(doc, topicId)
    // 中央分支没有父结构 ⇒ preset 就是它自己的生效结构
    const parentEff = parentId ? resolveStructureClassInherited(state, parentId) : null
    if (parentEff === null || isPresetAvailableUnder(parentEff, own)) return own
    // preset 被父结构的 available 表否掉 ⇒ 生效结构由父结构的 getChildStructure 决定
    // （through.vertical → logic.left/right 交替、timeline.horizontal → .up/.down、
    //   sided.horizontal → .up/.down、spreadsheet → row → logic.right）
    // ⇒ 都不是 brace.*、也都不是 through.vertical ⇒ 落到下面的祖先继承（NO_INHERIT → null）
  }
  let id: string | null = getParentId(doc, topicId)
  while (id) {
    const sc = structurePresetExact(doc, id, getDepthFromDoc(state, id))
    if (sc) return NO_INHERIT_PARENT_STRUCTURES.includes(sc) ? null : sc
    id = getParentId(doc, id)
  }
  return null
}

/**
 * 对齐 snowbrush js_utils.isTreeTableCell（utils/branch.ts:181）：
 * 自身结构属于 treetable 组 ⇒ 是；否则沿祖先链向上——SB 迭代器只走 1 层但查的是
 * **运行时 structureClass**（单元格子树经 delegate 逐层 materialize 成 treetable.*，
 * 格内孙的"父"运行时也是 treetable 组）。tomind 静态 doc 里被委派层不落
 * structureClass，等效语义 = 跳过无显式结构的层，找**首个带显式 structureClass 的祖先**，
 * 属于 treetable 组才是单元格；detached 节点截断链（SB: model.type()===DETACHED → false）；
 * 链尽头无 treetable 祖先 ⇒ 否。
 * （旧实现只看一层显式父级，F11 实测格内子/格内孙 shapeClass 漏判 underline。）
 */
function isTreeTableCellNode(doc: NodeDesc, topicId: string): boolean {
  // SB iter 第一步查 target 自己的（运行时）结构，不在组里也会继续查父级——
  // 显式非 treetable 结构不截断链条，只有「祖先首个显式结构非 treetable」或 detached 才否。
  const own = structureClassOf(doc, topicId)
  if (own && TREETABLE_STRUCTURE_CLASSES.includes(own)) return true
  let id: string | null = getParentId(doc, topicId)
  while (id) {
    const node = findById(doc, id)
    if (node?.type === 'floating') return false // schema NodeKind='floating' ↔ SB TOPIC_TYPE.DETACHED
    const sc = structureClassOf(doc, id)
    if (sc) return TREETABLE_STRUCTURE_CLASSES.includes(sc)
    id = getParentId(doc, id)
  }
  return false
}

/**
 * 对齐 snowbrush utils/branch.isMatrixCell（iter(target, 2)）：
 * 自己 / 父 / 祖父里最近的一个 matrix 分支（spreadsheet | spreadsheet.column）决定是否为单元格，
 * 且距离 0/1 时要看该分支有没有折叠，距离 2（父是 row/column 头）恒为真。
 *
 * 结构类只看 attrs.structureClass 与 skeleton（centralTopic），
 * 因为 matrix 的根一定带显式 structureClass；row/column 是 SB getChildStructure 推出来的，
 * 这里用「祖父是 matrix 分支」等价表达。
 */
function matrixBranchDistance(state: SheetState, topicId: string): number | null {
  let id: string | null = topicId
  for (let distance = 0; distance <= 2 && id; distance++) {
    const node = findById(state.doc, id)
    if (!node) return null
    const sc = resolveStructureClass(state.doc, id, getDepthFromDoc(state, id))
    if (typeof sc === 'string' && MATRIX_STRUCTURE_CLASSES.includes(sc)) return distance
    id = getParentId(state.doc, id)
  }
  return null
}

function isMatrixCellNode(state: SheetState, topicId: string): boolean {
  const distance = matrixBranchDistance(state, topicId)
  if (distance === null) return false
  if (distance === 0) {
    const node = findById(state.doc, topicId)
    return node?.attrs.collapsed !== true
  }
  if (distance === 1) {
    const parentId = getParentId(state.doc, topicId)
    const parent = parentId ? findById(state.doc, parentId) : null
    return parent?.attrs.collapsed !== true
  }
  return true
}

/**
 * 对齐 snowbrush modules/overridedstyle/privatestyledescriptor 的 isOverrideStyleTreeTableCell：
 * treetable 单元格；其中 head 分支（自身就是 treetable 结构）折叠时不覆盖。
 */
function isOverrideStyleTreeTableCellNode(state: SheetState, topicId: string): boolean {
  if (!isTreeTableCellNode(state.doc, topicId)) return false
  const own = structureClassOf(state.doc, topicId)
  const isHead = typeof own === 'string' && TREETABLE_STRUCTURE_CLASSES.includes(own)
  if (!isHead) return true
  const node = findById(state.doc, topicId)
  return node?.attrs.collapsed !== true
}

/**
 * 对齐 snowbrush utils/branch.isTreeTableHeadBranch（branch.ts:203）：
 * 自身运行时结构 ∈ treetable 组，且（无父 / 是 detached / 父的运行时结构 ∉ 组）。
 * 静态等效：自身显式 ∈ 组，且祖先链首个显式结构 ∉ 组（floating 直接是 head）。
 * 用于 fixedStyleDescriptor 的 `not(isTreeTableHeadBranch)` 门。
 */
function isTreeTableHeadNode(doc: NodeDesc, topicId: string): boolean {
  const own = structureClassOf(doc, topicId)
  if (!own || !TREETABLE_STRUCTURE_CLASSES.includes(own)) return false
  const self = findById(doc, topicId)
  if (self?.type === 'floating') return true
  let id: string | null = getParentId(doc, topicId)
  while (id) {
    const anc = findById(doc, id)
    if (anc?.type === 'floating') return true
    const sc = structureClassOf(doc, id)
    if (sc) return !TREETABLE_STRUCTURE_CLASSES.includes(sc)
    id = getParentId(doc, id)
  }
  return true
}

/**
 * 主题包接口（外部主题来源实现）
 */
export interface ThemePackage {
  /** 主题 ID */
  id: string
  /** 主题名称 */
  name?: string
  /** 骨架主题（形状、间距等） */
  skeleton?: ThemeData
  /** 颜色主题（填充、描边等） */
  color?: ThemeData
}

export class StyleEngine {
  private _themes = new Map<string, ThemeData>()
  private _activeThemeId: string | null = null
  /** 布局模式样式映射：level → NodeType → 样式覆盖 */
  private _layoutModes = new Map<string, Record<NodeType, Partial<ResolvedStyle>>>()
  /** 默认单位（编辑器回写时使用） */
  defaultUnit = 'pt'

  /**
   * 序列化单个样式值
   * 编辑器保存时调用：16 → "16pt", 700 → "bold", null → "none" 等
   */
  serializeValue(key: string, value: unknown): unknown {
    const temp: Record<string, unknown> = { [key]: value }
    const result = serializeStyleObject(temp, this.defaultUnit)
    return result[key]
  }

  /**
   * 序列化整个样式对象为 SVG/HTML 格式
   * 编辑器保存时调用
   */
  serializeStyle(style: ResolvedStyle): ResolvedStyle {
    return toResolvedStyle(serializeStyleObject(style, this.defaultUnit))
  }

  /**
   * 加载主题包（如预设主题）
   */
  /**
   * 设置布局模式样式映射
   */
  setLayoutModes(modes: Record<string, Record<NodeType, Partial<ResolvedStyle>>>): void {
    this._layoutModes.clear()
    for (const [key, value] of Object.entries(modes)) {
      this._layoutModes.set(key, value)
    }
  }

  /**
   * 获取布局模式样式映射
   */
  getLayoutModes(): Record<string, Record<NodeType, Partial<ResolvedStyle>>> {
    const result: Record<string, Record<NodeType, Partial<ResolvedStyle>>> = {}
    for (const [key, value] of this._layoutModes) {
      result[key] = value
    }
    return result
  }

  loadTheme(pkg: ThemePackage): void {
    const composed = this.composeTheme(
      this.buildDefaultTheme(),
      pkg.skeleton,
      pkg.color,
    )
    this._themes.set(pkg.id, composed)
  }

  /**
   * 设置当前活跃主题
   */
  setActiveTheme(themeId: string | null): void {
    if (themeId && !this._themes.has(themeId)) {
      console.warn(`[StyleEngine] Theme "${themeId}" not loaded`)
      return
    }
    this._activeThemeId = themeId
  }

  /**
   * 获取当前活跃主题 ID
   */
  getActiveThemeId(): string | null {
    return this._activeThemeId
  }

  /**
   * 获取当前活跃主题数据
   */
  getActiveTheme(): ThemeData | null {
    if (!this._activeThemeId) return null
    return this._themes.get(this._activeThemeId) || null
  }

  /**
   * 获取已加载的主题列表
   */
  getLoadedThemes(): string[] {
    return Array.from(this._themes.keys())
  }

  // 注意：修改 state.style / state.theme 应通过 Transaction 操作
  // StyleEngine 只负责读取和计算
  /**
   * 计算节点的完整解析样式
   *
   * 解析链：
   * 1. Default（基础）
   * 2. Theme Class（主题的类默认样式）
   * 3. Parent Inherit（继承父级）
   * 4. Sheet Style（sheet 级 override）
   * 5. User Class（显式类分配 → theme）
   * 6. User Style（用户直接设置）
   *
   * 特殊值处理：
   * - "inherit" → 继承父级值
   * - "initial" → 重置为默认值
   * - "none" → 保留为"无"
   */
  computeStyle(
    state: SheetState,
    topicId: string,
    options: StyleComputeOptions = {},
  ): ResolvedStyle {
    const node = findById(state.doc, topicId)
    if (!node) return {}

    const theme: ThemeData = options.themeOverride ?? this.getActiveTheme() ?? toThemeData(state.theme)
    const sheetStyle = toResolvedStyle(state.style)
    const nodeType = options.className || classifyNode(state.doc, topicId)

    // 层 6: Default
    let result: ResolvedStyle = options.ignoreDefault
      ? {}
      : { ...DEFAULT_STYLES[nodeType] }

    // 层 5: Theme Class（主题的类默认样式）
    if (!options.ignoreTheme) {
      const classStyle = this.getClassStyle(theme, nodeType)
      if (classStyle) {
        result = { ...result, ...classStyle }
      }
      // per-level 主题（level3, level4, ...）
      const depth = getDepthFromDoc(state, topicId)
      if (depth > 2) {
        const levelStyle = this.getClassStyle(theme, `level${depth}`)
        if (levelStyle) {
          result = { ...result, ...levelStyle }
        }
      }

    }

    // 层 5.5: Structure Override
    // 对齐 snowbrush modules/overridedstyle/structuredescriptor.beforeTheme：
    // treetable 单元格里的 mainTopic，margin-left/right 改用 subTopic 的值
    // （主题优先，回退 default 6pt）；margin-top/bottom 不覆盖（仍为 mainTopic 的 10pt）。
    // 该层优先级高于主题/默认，低于 sheet/userClass/user style（SB beforeTheme 语义）。
    if (!options.ignoreTheme && nodeType === 'mainTopic' && isTreeTableCellNode(state.doc, topicId)) {
      const subStyle = this.getClassStyle(theme, 'subTopic')
      const subLeft = subStyle?.marginLeft ?? getDefaultStyle('subTopic', 'marginLeft')
      const subRight = subStyle?.marginRight ?? getDefaultStyle('subTopic', 'marginRight')
      if (subLeft !== undefined) result = { ...result, marginLeft: subLeft }
      if (subRight !== undefined) result = { ...result, marginRight: subRight }
    }

    // 层 4.5: Layout Mode（布局模式覆盖，如 compact/loose）
    const compactLevel = getAttr<string>(state.doc.attrs, 'compactLayoutModeLevel') || 'Third'
    const modeStyles = this._layoutModes.get(compactLevel)
    if (modeStyles) {
      const override = modeStyles[nodeType]
      if (override) {
        result = { ...result, ...filterNullish(toResolvedStyle(override)) }
      }
    }

    // 层 4.6: Multi-Line Colors（按 mainTopic 分支索引分配颜色）
    // SB 门 isInMultiLineColorsMode（branch.ts:1226）：sheet 有效 multiLineColors 才开启，
    // 空串/"none"/缺失 = 整个彩虹体系关闭（smart 色派生同样不跑）
    if (!options.ignoreTheme) {
      const mlc = theme['map'] && isThemeClassEntry(theme['map'])
        ? String(theme['map'].properties.multiLineColors ?? '')
        : ''
      if (mlc && mlc !== 'none') {
        result = this.resolveMultiLineColors(result, state, topicId, theme)
      }
    }

    // 层 4: Parent Inherit（继承父级）
    if (!options.ignoreParent) {
      const parentId = getParentId(state.doc, topicId)
      if (parentId) {
        const parentStyle = this.computeStyle(state, parentId, {
          ...options,
          ignoreParent: false,
        })
        // SB 的父继承只覆盖 protectedParentStyleValue 里那几个键（line-* / border-line-* /
        // alignment-by-level），**类专属**键不会从父节点漏下来。TM 的 `{...parentStyle, ...result}`
        // 对 result 里没有的键会直接透传父值 → callout 的 calloutShapeClass 泄漏给它的所有后代
        // （style-parity 实测 test-callout-children 18 个后代 / test-callout-branch 6 个：
        //   SB calloutShapeClass = null，TM = balloon.roundedRect）。
        const inheritableParentStyle: ResolvedStyle = { ...parentStyle }
        delete inheritableParentStyle.calloutShapeClass
        result = { ...inheritableParentStyle, ...result }
        result = this.applyParentProtectedKeys(state, topicId, nodeType, parentId, parentStyle, result, options)
      }
    }

    // SB BORDER_LINE_* 推导（topicstyleselector case BORDER_LINE_*）：主题/user 没给 border 时
    // → own/parent line-*（parent 继承后已在 result）→ default border → default line-*。
    // 常驻机制，与彩虹/smart 门无关。level 类的 border 声明也算「给了」。
    {
      const themeClsB = this.getClassStyle(theme, nodeType)
      const depthB = getDepthFromDoc(state, topicId)
      const levelClsB = depthB > 2 ? this.getClassStyle(theme, `level${depthB}`) : null
      const userB = options.ignoreUser ? undefined : getAttr<ResolvedStyle>(node.attrs, 'style')
      const borderPairs: Array<['borderColor' | 'borderWidth' | 'borderPattern', 'lineColor' | 'lineWidth' | 'linePattern']> = [
        ['borderColor', 'lineColor'],
        ['borderWidth', 'lineWidth'],
        ['borderPattern', 'linePattern'],
      ]
      for (const [bKey, lKey] of borderPairs) {
        if (themeClsB?.[bKey] !== undefined || levelClsB?.[bKey] !== undefined || userB?.[bKey] !== undefined) continue
        const lVal = result[lKey]
        const defaultB = getDefaultStyle(nodeType, bKey)
        const defaultL = getDefaultStyle(nodeType, lKey)
        // SB 链序：theme || own/parent line-* || **defaultB** || defaultL —— default 表
        // 给了显式 border 值（含 'none'，如 centralTopic）时轮不到借 line-*。
        // F16 实证：theme 注入后 centralTopic borderColor 曾被本层借成 #141414。
        if (defaultB !== undefined) {
          if (result[bKey] === undefined || result[bKey] === null) {
            result = { ...result, [bKey]: defaultB }
          }
        } else if (lVal !== undefined && lVal !== null && lVal !== defaultL) {
          result = { ...result, [bKey]: lVal }
        } else if (result[bKey] === undefined || result[bKey] === null) {
          result = { ...result, [bKey]: defaultB ?? defaultL }
        }
      }
    }

    // 层 4.7: Smart Colors（没有 mainTopic 祖先的分支）
    // 层 4.6 的 resolveMultiLineColors 在 getMainTopicAncestor 返回 null 时整个早退，
    // 而 SB 的 smartcolordescriptor 是**按 figure.lineColor 派生**的，与有没有 mainTopic 祖先无关：
    // 挂在中央主题上的 callout 子树、detached（自由主题）自己及其子树都拿「继承到的 line-color」
    // 当分支色（实测 test-callout-children：line-color #000229 → fill #ccccd4 =
    // blendAlpha(#000229, 0.2, #FFFFFF)、border #000229、fontColor #000466）。
    // 必须放在层 4（parent-inherit）之后，否则拿不到继承来的 lineColor。
    // 同受 isInMultiLineColorsMode 门控（isInSmartColorMode = hasColorTheme && isInMultiLineColorsMode）
    if (!options.ignoreTheme) {
      const mlcSmart = theme['map'] && isThemeClassEntry(theme['map'])
        ? String(theme['map'].properties.multiLineColors ?? '')
        : ''
      if (mlcSmart && mlcSmart !== 'none') {
        result = this.applyOrphanBranchColors(result, state, topicId, theme, nodeType, options)
      }
    }

    // 处理显式 "inherit" 和 "initial" 值
    result = this.resolveSpecialValues(result, state, topicId, options)

    // 层 3: Sheet Style（sheet 级 user override）
    if (!options.ignoreTheme && Object.keys(sheetStyle).length > 0) {
      result = { ...result, ...filterNullish(sheetStyle) }
    }

    // 层 2: User Class（显式类分配 → theme）
    // 从 node.attrs.class 解析类名，查找 theme 样式
    const classString = getAttr<string>(node.attrs, "class")
    if (classString) {
      const classList = parseClassList(classString)
      const classStyles = getClassStyles(classList, theme)
      if (Object.keys(classStyles).length > 0) {
        result = { ...result, ...filterNullish(toResolvedStyle(classStyles)) }
      }
    }
    // 层 1: User Style（用户直接设置，最高优先级）
    const userStyle = getAttr<ResolvedStyle>(node.attrs, "style")
    if (!options.ignoreUser && userStyle) {
      result = { ...result, ...filterNullish(userStyle) }
    }

    // 最终清理：处理 User 层可能引入的 inherit/initial 值
    result = this.resolveSpecialValues(result, state, topicId, options)

    // 层 0: Structure Override（对齐 snowbrush structureDescriptor[STYLE_LAYER.BEFORE_USER]）
    // brace 结构强制用 brace 连接线；反过来，brace 连接线只能出现在 brace 结构里，
    // 否则回落 roundedElbow。该层优先级最高（SB BEFORE_USER 在 user style 之前命中）。
    // 布局侧依赖它：logic/brace 的 calcSpacingMajor 只对 curve/straight/fold/bight 翻倍，
    // brace 线不翻倍（brace-right 中央分支 spacingMajor = 50 + 16 = 66，而非 50*2 + 16）。
    if (!options.ignoreUser) {
      const lineClass = result.lineClass
      // 用**带继承**的版本：SB isBraceStructure / structureClassIs 看的是 branchView.getStructureClass()
      const sc = resolveStructureClassInherited(state, topicId)
      if (typeof lineClass === 'string') {
        const isBraceStructure = sc !== null && BRACE_STRUCTURE_CLASSES.includes(sc)
        // 主题里可能是完整 URI，DEFAULT_STYLES 里是短名，统一归一化后比较
        const isBraceLine = BRACE_LINE_CLASSES.includes(normalizeClassName(lineClass) ?? lineClass)
        if (isBraceStructure && !isBraceLine) {
          result = { ...result, lineClass: LINE_CLASS_BRACE }
        } else if (!isBraceStructure && isBraceLine) {
          result = { ...result, lineClass: LINE_CLASS_ROUNDED_ELBOW }
        }
      }
      // SB 同一个 BEFORE_USER 数组的最后一条（顺序在 brace 两条之后 → 命中时覆盖上面的结果）：
      //   { type: LINE_CLASS, value: BRANCHCONNECTION.STRAIGHT,
      //     test: structureClassIs(STRUCTURECLASS.TIMELINETHROUGHVERTICAL) }
      // 生效结构类是 timeline.through.vertical 的分支（穿透时间线的轴头）轴线强制直线。
      // 实测 test-arrow-through-vertical：12 条轴边 SB straight / TM curve。
      if (sc === TIMELINE_THROUGH_VERTICAL_STRUCTURE_CLASS) {
        result = { ...result, lineClass: LINE_CLASS_STRAIGHT }
      }
    }

    // 层 0.6: callout 主题的 shape-class（对齐 SB topicstyleselector.protectedHandleKey：
    // className === calloutTopic 时，读取 shape-class 会被改写成 callout-shape-class）
    if (nodeType === 'calloutTopic') {
      const calloutShape = result.calloutShapeClass ?? getDefaultStyle('calloutTopic', 'calloutShapeClass')
      if (typeof calloutShape === 'string' && calloutShape) {
        result = { ...result, shapeClass: calloutShape }
      }
    }

    // 层 0.5: Private Shape（对齐 SB privateStyleDescriptor[STYLE_LAYER.BEFORE_USER]）
    // matrix 单元格 → matrixMain、treetable 单元格 → treetable.main。
    // 两者在 SB 里都是 NoBorderTopicShape：不画边框、方角填充
    // （旧实现按主题解析成 roundedRect → 63 个 matrix + 13 个 treetable 单元格多画了 8px 圆角）。
    if (!options.ignoreUser) {
      if (isMatrixCellNode(state, topicId)) {
        result = { ...result, shapeClass: SHAPE_CLASS_MATRIX_MAIN }
      } else if (isOverrideStyleTreeTableCellNode(state, topicId)) {
        result = { ...result, shapeClass: SHAPE_CLASS_TREETABLE_MAIN }
      }
    }

    // 层 0.4: Fixed Style（对齐 SB fixedStyleDescriptor[STYLE_LAYER.BEFORE_USER]，
    // modules/overridedstyle/fixedstyledescriptor.ts:26-38）：
    // ① treetable 单元格且非 head（row/column/格内子树）⇒ BORDER_LINE_WIDTH 强制 '0'；
    //    head（treetable 根表头）不受此规则。F11 实测格内子/格内孙 SB '0' / TM 默认 '2'。
    // ② calloutTopic ⇒ BORDER_LINE_WIDTH 强制 '0'（callout 边框由 calloutShape 自绘）。
    if (isOverrideStyleTreeTableCellNode(state, topicId) && !isTreeTableHeadNode(state.doc, topicId)) {
      result = { ...result, borderWidth: '0pt' }
    }
    if (nodeType === 'calloutTopic') {
      result = { ...result, borderWidth: '0pt' }
    }

    // borderColor 借 lineColor 仅限「默认表也不给 border 值」的节点（对齐 SB
    // topicstyleselector 链尾 `defaultB || defaultL` 兜底）：
    // SB centralTopic 稳定表 BORDER_LINE_COLOR='none'（explicit）⇒ 直接返回 none，
    // 绝不借 lineColor。F16 实测 SB=none vs TM=#141414 即旧版无差别借用所致。
    // 注：583 行 borderPairs 派生层是 SB「主题/user 都没给 ⇒ 借 own/parent line-*」
    // 那一段，其触发条件同样须让位给 default 表的显式值（含 'none'）。
    const defaultBc = getDefaultStyle(nodeType, 'borderColor')
    if (!result.borderColor && defaultBc === undefined && result.lineColor) {
      result.borderColor = result.lineColor
    }

    // fontColor 根据 fillColor 自动计算对比色
    if (result.fillColor && result.fillColor !== 'none' && !result.fontColor) {
      const bg = colord(String(result.fillColor))
      if (bg.isValid()) {
        const white = colord('#ffffff')
        const ratio = bg.contrast(white)
        result.fontColor = ratio >= 3 ? '#ffffff' : '#000000'
      }
    }

    // 解析颜色变量引用（$PRIMARY_COLOR_0$ 等 → 主题 colorFieldsMap）
    result = this.resolveColorVarsInStyle(result, theme.colorFieldsMap)

    // 规范化所有值：解析单位、处理 NaN、过滤无效值
    const normalized = toResolvedStyle(normalizeStyleObject(result, this.defaultUnit))

    // fontFamily 走 SB 的特殊处理：拼接 CJK 回退链（布局测宽与渲染都依赖它）
    if (typeof normalized.fontFamily === 'string' && normalized.fontFamily.length > 0) {
      return { ...normalized, fontFamily: buildFontFamilyChain(normalized.fontFamily) }
    }
    return normalized
  }

  /**
   * 获取单个样式值
   */
  getStyleValue(
    state: SheetState,
    topicId: string,
    key: keyof ResolvedStyle,
  ): StyleValue {
    return this.computeStyle(state, topicId)[key]
  }

  /**
   * 获取节点的 LeaferJS 格式样式
   * 
   * 直接返回可用于 LeaferJS 元素的属性：
   * - fill (不是 fillColor)
   * - stroke (不是 borderColor)
   * - lineStrokeWidth (不是 lineWidth，连线宽度)
   * - strokeWidth (不是 borderWidth，Rect 边框宽度)
   * - lineCornerRadius (不是 lineCorner，连线圆角)
   * - cornerRadius (不是 shapeCorner，Rect 圆角)
   */
  /**
   * (state 对象身份) → (themeId|topicId → LeaferStyle) memo。
   * state 是不可变 apply 产物（sheet-editor `this._state = this._state.apply(tr)`），
   * 身份变化即内容变化，缓存自然失效；热路径（layout 轮 + view 轮）在同一 state 上
   * 对全树重复计算 3-5 轮，memo 后只算一轮。仅默认 options 参与缓存（热消费点
   * 全部传空 options）；返回值 shallow-freeze，消费方按只读约定使用。
   */
  private _leaferStyleCache = new WeakMap<SheetState, Map<string, LeaferStyle>>()

  getLeaferStyle(
    state: SheetState,
    topicId: string,
    options: StyleComputeOptions = {},
  ): LeaferStyle {
    if (Object.keys(options).length > 0) return this._getLeaferStyleImpl(state, topicId, options)
    let byNode = this._leaferStyleCache.get(state)
    if (!byNode) {
      byNode = new Map()
      this._leaferStyleCache.set(state, byNode)
    }
    const key = `${this._activeThemeId ?? ''}|${topicId}`
    const hit = byNode.get(key)
    if (hit) return hit
    const result = this._getLeaferStyleImpl(state, topicId, options)
    Object.freeze(result)
    byNode.set(key, result)
    return result
  }

  private _getLeaferStyleImpl(
    state: SheetState,
    topicId: string,
    options: StyleComputeOptions,
  ): LeaferStyle {
    const style = this.computeStyle(state, topicId, options)
    const leaferStyle = this.toLeaferStyle(style)

    // SB view/topicview.refreshFillColor：treetable 单元格（未折叠）的 figure.fillColor 强制 'none'
    // （单元格底色由 treetable 视图自己画；originalFillColor 仍保留样式解析值）。
    // 旧实现直接用样式里的分支色填充 → test-treetable 有 13 个节点（中央主题 + 12 个 head）
    // 多画了一层彩色底。
    if (isTreeTableCellNode(state.doc, topicId)) {
      const cellNode = findById(state.doc, topicId)
      if (cellNode && cellNode.attrs.collapsed !== true) {
        leaferStyle.fill = null
      }
    }

    // 从 node.attrs.image 读取图片属性
    const node = findById(state.doc, topicId)
    if (node) {
      const imageData = getAttr<Record<string, unknown>>(node.attrs, "image")
      if (imageData) {
        if (imageData.url) {
          leaferStyle.imageUrl = imageData.url
        }
        if (typeof imageData.width === 'number') {
          leaferStyle.imageWidth = imageData.width
        }
        if (typeof imageData.height === 'number') {
          leaferStyle.imageHeight = imageData.height
        }
        if (typeof imageData.borderWidth === 'number') {
          leaferStyle.imageBorderWidth = imageData.borderWidth
        }
        if (imageData.borderColor) {
          leaferStyle.imageBorderColor = imageData.borderColor
        }
        if (typeof imageData.opacity === 'number') {
          leaferStyle.imageOpacity = imageData.opacity
        }
        if (imageData.shadowVisible != null) {
          leaferStyle.imageShadowVisible = imageData.shadowVisible
        }
      }
    }

    // 从 NumberingPlugin state 读取编号文本
    try {
      const numberingState = state.field(numberingKey)
      if (numberingState) {
        const numberingText = numberingState.texts.get(topicId)
        if (numberingText) {
          leaferStyle.numberingText = numberingText
          leaferStyle.numberingVisible = true
        } else {
          leaferStyle.numberingVisible = false
        }
      }
    } catch {
      // Plugin 未注册时 field() 会抛异常，忽略
    }

    return leaferStyle as LeaferStyle
  }

  /**
   * ResolvedStyle → LeaferJS 属性映射
   *
   * 关键区别：
   * - SVG 用 fillColor/borderColor/lineColor，LeaferJS 用 fill/stroke
   * - SVG 用 "none"/"solid" 字符串，LeaferJS 用 null/undefined
   * - SVG 用 "16pt" 单位，LeaferJS 用数字（px）
   * - SVG 用 linePattern: "dash"，LeaferJS 用 strokeDash: [5, 3]
   * - SVG 用 borderPattern: "dash"，LeaferJS 用 dashPattern: [5, 3]
   * - fontColor 和 fillColor 都映射到 fill，但作用于不同元素：
   *   Rect.fill = 背景色，Text.fill = 字体色
   */
  /** @internal — 测试可直接调用，生产代码请用 getLeaferStyle */
  toLeaferStyle(style: ResolvedStyle): Record<string, unknown> {
    // ── LeaferJS 属性映射规则 ──
    // 旧映射（存在冲突，后者覆盖前者）：
    //   lineWidth   → strokeWidth    borderWidth  → strokeWidth
    //   lineCorner  → cornerRadius   shapeCorner  → cornerRadius
    // 新映射（分离，避免覆盖）：
    //   lineWidth   → lineStrokeWidth（连线宽度，供 ConnectionRenderer 使用）
    //   borderWidth → strokeWidth（Rect 边框宽度）
    //   lineCorner  → lineCornerRadius（连线圆角）
    //   shapeCorner → cornerRadius（Rect 圆角）
    // 向后兼容：lineWidth 仍同步写 strokeWidth，lineCorner 仍同步写 cornerRadius（已废弃，勿依赖）
    //
    // pt→px：parsePtToPx 基于未规范化的原始值（如 "16pt"）转换；
    // 已被 normalizeStyleObject 剥单位的数字值则原样传递（无法再区分 pt/px）。
    const result: Record<string, unknown> = {}

    for (const [key, value] of Object.entries(style)) {
      if (value === null || value === undefined) continue

      // "none" → null（LeaferJS 不识别 "none" 字符串）
      if (value === 'none') {
        // 保留某些 key 的 "none" 语义（如 linePattern "solid"）
        if (key === 'linePattern' || key === 'borderPattern') continue
        // fillGradient: "none" 表示取消渐变填充 → 覆盖 fill 为 null
        if (key === 'fillGradient') {
          result.fill = null
          continue
        }
        result[key] = null
        continue
      }

      switch (key) {
        // ── 颜色映射 ──
        case 'fillColor':
          result.fill = value  // Rect 背景色
          break
        case 'fillPattern':
          // LeaferJS 不直接支持 fillPattern（hachure/cross-hatch/zigzag 等矢量图案），
          // 暂时保留直通，后续可通过自定义渲染实现
          result.fillPattern = value
          break
        case 'fillGradient':
          // "linear(...)" 字符串 → LeaferJS IGradientPaint 对象（覆盖 fill）
          if (typeof value === 'string') {
            const gradient = parseLinearGradient(value)
            if (gradient) {
              result.fill = gradient
            }
          }
          break
        case 'fontColor':
          // fontColor 不直接设到 result，由 TopicRenderer 从 style.fontColor 读取
          // 避免和 fillColor 的 fill 冲突
          if (typeof value === 'string') result.fontColor = value
          break
        case 'borderColor':
          if (typeof value === 'string') result.stroke = value  // Rect 边框色
          break
        case 'borderPattern':
          // "solid" → 无虚线，"dash" → [5, 3]（类似 linePattern，供 Rect 边框使用）
          if (value === 'solid') {
            result.dashPattern = null
          } else if (typeof value === 'string') {
            result.dashPattern = parseLinePattern(value)
          }
          break
        case 'lineColor':
          if (typeof value === 'string') result.lineColor = value  // 连线颜色，由 ConnectionRenderer 使用
          break

        // ── 线条映射 ──
        case 'lineWidth':
          result.lineStrokeWidth = parsePtToPx(value)  // 连线宽度（新键）
          result.strokeWidth = parsePtToPx(value)       // 向后兼容（已废弃）
          break
        case 'borderWidth':
          result.strokeWidth = parsePtToPx(value)  // Rect 边框宽度
          break
        case 'linePattern':
          // "solid" → 无虚线，"dash" → [5, 3]
          result.strokeDash = value === 'solid' ? null : parseLinePattern(value)
          break
        case 'lineDash':
          result.strokeDash = parseLineDash(value)
          break

        // ── 形状/箭头/连线类名映射（XMind URI → 短名） ──
        case 'shapeClass':
          result.shapeClass = normalizeClassName(value)
          break
        case 'arrowEndClass':
          result.arrowEndClass = normalizeClassName(value)
          break
        case 'arrowBeginClass':
          result.arrowBeginClass = normalizeClassName(value)
          break
        case 'lineClass':
          result.lineClass = normalizeClassName(value)
          break
        case 'calloutShapeClass':
          result.calloutShapeClass = normalizeClassName(value)
          break
        case 'calloutLineClass':
          result.calloutLineClass = normalizeClassName(value)
          break

        // ── 形状映射 ──
        case 'lineCorner':
          result.lineCornerRadius = parsePtToPx(value)  // 连线圆角（新键）
          result.cornerRadius = parsePtToPx(value)       // 向后兼容（已废弃）
          break
        case 'shapeCorner':
          result.cornerRadius = parsePtToPx(value)  // Rect 圆角
          break

        // ── 字体映射 ──
        case 'fontSize':
          result.fontSize = typeof value === 'string' ? parseInt(value) : value
          break
        case 'fontWeight':
          result.fontWeight = parseFontWeight(value)
          break
        case 'fontStyle':
          if (typeof value === 'string') result.fontStyle = value  // "italic" | "normal"，LeaferJS 直接支持
          break
        case 'textAlign':
          if (typeof value === 'string') result.textAlign = value  // "left" | "center" | "right"
          break

        // ── 透明度 ──
        case 'opacity':
          result.opacity = parseOpacity(value)
          break

        // ── 间距（布局使用，不直接映射到 LeaferJS 属性） ──
        case 'marginLeft':
        case 'marginRight':
        case 'marginTop':
        case 'marginBottom':
        case 'spacingMajor':
        case 'spacingMinor':
          result[key] = parsePtToPx(value)
          break

        // ── 其他：直接传递 ──
        default:
          result[key] = value
      }
    }

    return result
  }

  /**
   * 获取全局样式（从主题的 global 类读取）
   */
  getGlobalStyle(state: SheetState, key: string): StyleValue {
    const theme: ThemeData = this.getActiveTheme() ?? toThemeData(state.theme)
    const globalEntry = theme['global']
    if (!isThemeClassEntry(globalEntry)) return undefined
    const value = Object.fromEntries(Object.entries(globalEntry.properties))[key]
    return resolveColorVariables(value, theme.colorFieldsMap)
  }

  /**
   * 获取主题类样式值（不经过继承计算）
   */
  getThemeStyleValue(
    state: SheetState,
    topicId: string,
    key: keyof ResolvedStyle,
  ): StyleValue {
    const theme: ThemeData = this.getActiveTheme() ?? toThemeData(state.theme)
    const nodeType = classifyNode(state.doc, topicId)
    const classStyle = this.getClassStyle(theme, nodeType)
    if (!classStyle) return undefined
    return resolveColorVariables(classStyle[key], theme.colorFieldsMap)
  }

  /**
   * 合成主题数据
   */
  composeTheme(
    base: ThemeData,
    skeletonTheme?: ThemeData,
    colorTheme?: ThemeData,
  ): ThemeData {
    let result = { ...base }
    // 骨架主题显式声明的 fillColor: "none"（透明填充）优先级高于颜色主题
    const skeletonNoneFills = new Set<string>()
    if (skeletonTheme) {
      for (const [className, entry] of Object.entries(skeletonTheme)) {
        if (isThemeClassEntry(entry) && entry.properties.fillColor === 'none') {
          skeletonNoneFills.add(className)
        }
      }
      result = mergeThemeData(result, skeletonTheme, 'skeleton')
    }
    if (colorTheme) {
      result = mergeThemeData(result, colorTheme, 'color', skeletonNoneFills)
    }
    // 保留颜色变量表（colorFieldsMap），优先级：colorTheme > skeletonTheme > base
    const colorFieldsMap = colorTheme?.colorFieldsMap ?? skeletonTheme?.colorFieldsMap ?? base.colorFieldsMap
    if (colorFieldsMap) {
      result.colorFieldsMap = colorFieldsMap
    }
    return result
  }

  /**
   * 从 DEFAULT_STYLES 构建默认主题数据
   */
  private buildDefaultTheme(): ThemeData {
    const theme: ThemeData = {}
    for (const [nodeType, styles] of Object.entries(DEFAULT_STYLES)) {
      theme[nodeType] = {
        id: `default-${nodeType}`,
        properties: { ...styles },
      }
    }
    return theme
  }

  /** 从主题获取类样式（过滤 nullish） */
  /** (theme 对象身份, className) → 解析结果 memo。theme 换版靠新对象身份自然失效
   * （buildDefaultTheme/mergeThemeData 都产新对象，无原地突变——1071 写的是新建表）。
   * 热点账：235 节点全文重排 × 每节点 2-4 次查类 = 每命令上千次 toResolvedStyle。 */
  private _classStyleCache = new WeakMap<ThemeData, Map<string, ResolvedStyle | null>>()

  private getClassStyle(theme: ThemeData, className: string): ResolvedStyle | null {
    let byClass = this._classStyleCache.get(theme)
    if (!byClass) {
      byClass = new Map()
      this._classStyleCache.set(theme, byClass)
    }
    const hit = byClass.get(className)
    if (hit !== undefined) return hit
    const entry = theme[className]
    const result = isThemeClassEntry(entry) ? filterNullish(toResolvedStyle(entry.properties)) : null
    byClass.set(className, result)
    return result
  }

  /** 处理 "inherit" 和 "initial" 特殊值 */
  /**
   * SB `topicstyleselector.protectedParentStyleValue` 的 BEFORE_THEME_GROUP 层。
   *
   * 这几个键的优先级与 TM 的通用 cascade **相反**：
   *   本节点的主题显式值（≠ 'inherited'） > 父的值（**排除父的默认层**） > 本节点的默认值
   * 即「父值压过本节点的默认值」。TM 的 `{ ...parentStyle, ...result }` 里 result 已经含
   * DEFAULT_STYLES，默认值反而盖住父值 —— 只有当节点自己**没有**主题值时才看得出差别，
   * 实测就是 callout：calloutTopic 的默认 line-width 1pt / line-color #333333，主题不给值，
   * 挂在 line-width 3pt / line-color #000229 的中央主题下 →
   * SB 3pt/#000229，TM 1pt/#232323（callout 子树里 18 条连线全是错的线宽/线色）。
   *
   * SB 的 LINE_COLOR 链首位是 `getMultiLineColor(target)`，TM 的 multiLineColors 在层 4.6
   * 已经写进 result，所以「本节点主题显式值」这一路用 `ignoreDefault + ignoreParent`
   * 再算一次（非递归，代价可控）就能覆盖。
   *
   * 未覆盖：SB 的 border-line-color / border-line-width / border-line-pattern 走的是
   * 「回退到 line-* 同名键」的交叉链，且 alignment-by-level 直接取父值（无主题回退）——
   * TM 的 ResolvedStyle 没有这几个 border-line 键（用 borderColor/borderWidth），
   * calloutTopic 的 borderColor 又是 'none'（不画边框）→ 视觉影响 0，未实现。
   */
  private applyParentProtectedKeys(
    state: SheetState,
    topicId: string,
    nodeType: NodeType,
    parentId: string,
    parentStyle: ResolvedStyle,
    result: ResolvedStyle,
    options: StyleComputeOptions,
  ): ResolvedStyle {
    // 本节点「排除默认层、排除父继承」的显式值（主题类 / level / structure override /
    // layout mode / multiLineColors 都还在里面）
    const own = this.computeStyle(state, topicId, {
      ...options,
      ignoreDefault: true,
      ignoreParent: true,
    })
    const parentType = classifyNode(state.doc, parentId)
    // SB 实况（topicstyleselector parent 链）：attached mainTopic 的 branchView.parent()
    // 不是 BranchView（central 的 branch 不在其 parent 指针上）→ 不继承 central 的 line-*；
    // 而挂 central 的 callout/detached 子树 parent() = centralBranchView，继承成立
    // （callout-style-inherit/orphan-smart-colors 实测锁值）。
    if (nodeType === 'mainTopic' && parentType === 'centralTopic') {
      return result
    }
    const out: ResolvedStyle = { ...result }
    const rec = out as Record<string, StyleValue | undefined>
    const ownRec = own as Record<string, StyleValue | undefined>
    const parentRec = parentStyle as Record<string, StyleValue | undefined>
    for (const key of PARENT_PROTECTED_KEYS) {
      const ownValue = ownRec[key]
      if (ownValue !== undefined && ownValue !== null && ownValue !== 'inherited') {
        rec[key] = ownValue
        continue
      }
      // SB 取父值时用 ignoreDefault：父值恰好等于父的默认值就视作「父没给」
      const parentValue = parentRec[key]
      const parentDefault = getDefaultStyle(parentType, key)
      if (parentValue !== undefined && parentValue !== null && parentValue !== parentDefault) {
        rec[key] = parentValue
        continue
      }
      // 都没给 → 保留 result 里已有的值（= 本节点默认值或继承来的父默认值）
      void nodeType
    }
    return out
  }

  private resolveSpecialValues(
    style: ResolvedStyle,
    state: SheetState,
    topicId: string,
    options: StyleComputeOptions,
  ): ResolvedStyle {
    const entries = Object.entries(style)
    if (entries.length === 0) return style

    const specialKeys: Array<{ key: string; type: 'inherit' | 'initial' }> = []
    for (const [key, value] of entries) {
      if (value === 'inherit') {
        specialKeys.push({ key, type: 'inherit' })
      } else if (value === 'initial') {
        specialKeys.push({ key, type: 'initial' })
      }
    }

    if (specialKeys.length === 0) return style

    const parentId = getParentId(state.doc, topicId)
    const nodeType = classifyNode(state.doc, topicId)
    const result: Record<string, StyleValue> = Object.fromEntries(Object.entries(style))

    for (const { key, type } of specialKeys) {
      if (type === 'inherit') {
        // inherit: 继承父级值
        if (parentId) {
          const parentStyle = this.computeStyle(state, parentId, {
            ...options,
            ignoreParent: false,
          })
          const parentEntries: Record<string, StyleValue> = Object.fromEntries(Object.entries(parentStyle))
          const parentVal = parentEntries[key]
          if (parentVal !== undefined && parentVal !== null) {
            result[key] = parentVal
          } else {
            delete result[key]
          }
        } else {
          delete result[key]
        }
      } else if (type === 'initial') {
        // initial: 重置为默认值
        const defaultVal = getDefaultStyle(nodeType, key)
        if (defaultVal !== undefined) {
          result[key] = defaultVal
        } else {
          delete result[key]
        }
      }
    }

    return toResolvedStyle(result)
  }

  /** 解析样式对象中所有值的颜色变量引用（未命中变量名时保持原样） */
  private resolveColorVarsInStyle(
    style: ResolvedStyle,
    colorFieldsMap: Record<string, string> | undefined,
  ): ResolvedStyle {
    if (!colorFieldsMap) return style
    let result: Record<string, StyleValue> | undefined
    for (const [key, value] of Object.entries(style)) {
      const resolved = resolveColorVariables(value, colorFieldsMap)
      if (resolved !== value) {
        if (!result) result = { ...style }
        result[key] = resolved
      }
    }
    return (result ? toResolvedStyle(result) : style)
  }

  /**
   * 解析 multiLineColors：按 mainTopic 分支索引分配颜色
   *
   * 逻辑：
   * 1. 跳过 centralTopic / floatingTopic
   * 2. 从 map 主题读取 multiLineColors（空格分隔的颜色列表）
   * 3. 向上查找 mainTopic 祖先，途中遇到 user lineColor 则放弃
   * 4. 按 mainTopic 在兄弟中的索引取色
   * 5. 应用到 lineColor / borderColor / fillColor / fontColor
   */
  private resolveMultiLineColors(
    result: ResolvedStyle,
    state: SheetState,
    topicId: string,
    theme: ThemeData,
  ): ResolvedStyle {
    const nodeType = classifyNode(state.doc, topicId)
    if (nodeType === 'centralTopic' || nodeType === 'floatingTopic') return result

    const mapEntry = theme['map']
    if (!isThemeClassEntry(mapEntry)) return result

    // SB getMultiLineColor（topicstyleselector.ts:217）：空/none 已在上层闸门拦下；
    // 无 Rainbow 兜底——未声明彩列表时回退到 DEFAULT_MULTI_LINE_COLORS 是臆造行为
    const multiLineColors = mapEntry.properties.multiLineColors
    const colors =
      multiLineColors && multiLineColors !== 'none'
        ? String(multiLineColors).split(' ').filter(Boolean)
        : []
    if (colors.length === 0) return result

    const ancestor = getMainTopicAncestor(state.doc, topicId, (id) => {
      const node = findById(state.doc, id)
      return getAttr<Record<string, unknown>>(node?.attrs ?? {}, "style")
    })
    if (!ancestor) return result

    const color = colors[ancestor.index % colors.length]
    if (!color) return result

    const derived = this.applySmartColors(result, state, topicId, theme, nodeType, color)
    return {
      ...derived,
      // 供 ConnectionRenderer 按 mainTopic 分支索引取色
      multiLineColors: colors.join(' '),
    }
  }

  /**
   * 没有 mainTopic 祖先的分支（挂在中央主题上的 callout 子树 / detached 自己及其子树）：
   * 用**已解析（含父继承）的 lineColor** 当分支色，跑同一套 smart color 派生。
   *
   * SB 侧对应 `smartcolordescriptor[BEFORE_THEME]`：它的 test 只要求
   * `isBranch && isInMultiLineColorsMode && !isTopicFillColorNone && hasColorTheme`，
   * 派生用的 `branchView.figure.lineColor` 就是级联（含 protectedParentStyleValue 的父继承）
   * 之后的值 —— 与「有没有 mainTopic 祖先」无关。
   */
  private applyOrphanBranchColors(
    result: ResolvedStyle,
    state: SheetState,
    topicId: string,
    theme: ThemeData,
    nodeType: NodeType,
    options: StyleComputeOptions,
  ): ResolvedStyle {
    if (!SMART_COLOR_TOPIC_CLASSES.has(nodeType)) return result
    // 有 mainTopic 祖先的节点已经由层 4.6 处理（别重复派生）
    const ancestor = getMainTopicAncestor(state.doc, topicId, (id) => {
      const node = findById(state.doc, id)
      return getAttr<Record<string, unknown>>(node?.attrs ?? {}, 'style')
    })
    if (ancestor) return result
    // SB isInMultiLineColorsMode / hasColorTheme：TM 用「主题里有 map 类」近似（与层 4.6 同口径）
    if (!isThemeClassEntry(theme['map'])) return result
    const branchColor = result.lineColor
    if (typeof branchColor !== 'string' || !branchColor || branchColor === 'none') return result
    void options
    return this.applySmartColors(result, state, topicId, theme, nodeType, branchColor)
  }

  /**
   * SB 的 smart color 派生（`utils/style.getSmartFillColorByLineColor` +
   * `modules/overridedstyle/smartcolordescriptor[BEFORE_THEME]`）。
   *
   * @param branchColor 分支色：multiLineColors 路径 = colors[mainTopicIndex]，
   *                    orphan 路径 = 已解析的 lineColor（SB 都是拿 figure.lineColor 派生）
   *
   * 三个键各自的优先级（**主题值先命中，smart 派生只在主题没给值时生效**）：
   * - FILL_COLOR：SB 的 `parent(BEFORE_THEME_GROUP)` 分支直接 `return getThemeStyleValue(target, key)`，
   *   排在 BEFORE_THEME 层之前 → 主题给了 fill（含 'none' 透明填充）就用主题的；
   *   没给才走 getSmartFillColorByLineColor：mainTopic → lineColor、
   *   subTopic → blendingColor({...lineColor, a: 0.2}, sheetFillColor)、其他 → lineColor。
   *   （旧实现无条件覆盖 fillColor → 挂在主分支上的 callout 被涂成分支色 #F9423A，
   *     而 SB 用主题的 calloutTopic fill #000229；test-callout-branch 3 个节点 fill+border 全错）
   * - BORDER_LINE_COLOR：theme(border-line-color) || 自己的 line-color(ignoreDefault) || 父的 || default
   * - TEXT_COLOR：theme(fo:color) 优先，否则按 smartcolordescriptor 的四条规则取候选色表
   */
  private applySmartColors(
    result: ResolvedStyle,
    state: SheetState,
    topicId: string,
    theme: ThemeData,
    nodeType: NodeType,
    branchColor: string,
  ): ResolvedStyle {
    const mapEntry = theme['map']
    const mapFill = isThemeClassEntry(mapEntry) ? String(mapEntry.properties.fillColor ?? '#ffffff') : '#ffffff'
    const themeClass = this.getClassStyle(theme, nodeType)
    const next: ResolvedStyle = { ...result, lineColor: branchColor }

    const themeFill = themeClass?.fillColor
    if (typeof themeFill !== 'string' || themeFill === '') {
      next.fillColor = nodeType === 'subTopic' ? blendAlpha(branchColor, 0.2, mapFill) : branchColor
    }

    const themeBorder = themeClass?.borderColor
    if (typeof themeBorder !== 'string' || themeBorder === '') {
      next.borderColor = branchColor
    }

    const themeText = themeClass?.fontColor
    if (typeof themeText !== 'string' || themeText === '') {
      // SB smartcolordescriptor_getSmartTextColor：fill === 'none' → 用 sheet 背景色
      const fill = typeof next.fillColor === 'string' && next.fillColor && next.fillColor !== 'none'
        ? next.fillColor
        : mapFill
      next.fontColor = getSmartTextColorSb(fill, this.smartTextCandidates(theme, nodeType, branchColor, state, topicId))
    }
    return next
  }

  /**
   * smartcolordescriptor[BEFORE_THEME] 里 TEXT_COLOR 的四条规则（互斥，按 className 分派）：
   * - rule 3 mainTopic（multiLineColors 模式）→ [white, #000000]
   * - rule 4 subTopic 且**祖先不是 floating** → [white, hsl(分支色 h/s, l=20)]
   *   ⚠️ hsl 要用 SB 的浮点版（hexToHslSb/hslToHex），colord 的 toHsl() 会取整 → 每通道差 ±1
   * - rule 2 其余（boundary / relationship / 非 multiLineColors 模式 / 祖先 floating 的 subTopic /
   *   floatingTopic / calloutTopic / summaryTopic）→ 主题的 color-list，缺省 [#000000, #ffffff]
   * （rule 1 是「centralTopic 且 fill 为 none」的特例，需要 colorTheme 的中央主题填充色，未实现）
   */
  private smartTextCandidates(
    theme: ThemeData,
    nodeType: NodeType,
    branchColor: string,
    state: SheetState,
    topicId: string,
  ): string[] {
    if (nodeType === 'mainTopic') return [SMART_TEXT_WHITE, '#000000']
    if (nodeType === 'subTopic' && !isAncestorFloating(state.doc, topicId)) {
      const branchHsl = hexToHslSb(branchColor)
      const dark = branchHsl ? hslToHex(branchHsl.h, branchHsl.s, 20) : SMART_TEXT_BLACK
      return [SMART_TEXT_WHITE, dark]
    }
    const mapEntry = theme['map']
    const colorList = isThemeClassEntry(mapEntry) ? mapEntry.properties.colorList : undefined
    const parsed = typeof colorList === 'string' ? colorList.split(' ').filter(Boolean) : []
    // SB: colorList ?? [smartcolordescriptor_blackTextColor(#000000), whiteTextColor(#ffffff)]
    return parsed.length > 0 ? parsed : ['#000000', '#ffffff']
  }
}

function blendAlpha(foreground: string, alpha: number, background: string): string {
  // "none"/透明按白色画布混合，避免 colord("none") 变黑导致整体发暗
  const bgSource = !background || background === 'none' || background === 'transparent' ? '#ffffff' : background
  const fg = colord(foreground).toRgb()
  const bg = colord(bgSource).toRgb()
  const r = Math.round(alpha * fg.r + (1 - alpha) * bg.r)
  const g = Math.round(alpha * fg.g + (1 - alpha) * bg.g)
  const b = Math.round(alpha * fg.b + (1 - alpha) * bg.b)
  return colord({ r, g, b }).toHex()
}

function hslToHex(h: number, s: number, l: number): string {
  h = h / 360
  s = s / 100
  l = l / 100
  let t2: number
  let t3: number
  let val: number
  if (s === 0) {
    val = l * 255
    const v = parseInt(`${val}`, 10)
    return '#' + ((1 << 24) + (v << 16) + (v << 8) + v).toString(16).slice(1)
  }
  if (l < 0.5) {
    t2 = l * (1 + s)
  } else {
    t2 = l + s - l * s
  }
  const t1 = l * 2 - t2
  const rgb = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    t3 = h + (1 / 3) * -(i - 1)
    if (t3 < 0) t3++
    if (t3 > 1) t3--
    if (t3 * 6 < 1) {
      val = t1 + (t2 - t1) * 6 * t3
    } else if (t3 * 2 < 1) {
      val = t2
    } else if (t3 * 3 < 2) {
      val = t1 + (t2 - t1) * (2 / 3 - t3) * 6
    } else {
      val = t1
    }
    rgb[i] = parseInt(`${val * 255}`, 10)
  }
  return '#' + ((1 << 24) + (rgb[0] << 16) + (rgb[1] << 8) + rgb[2]).toString(16).slice(1)
}

// ==================== SB snowball 色彩工具（精确对齐，禁止用 colord 的取整结果） ====================

/** SB snowball constant.TEXT_MIN_RATIO */
const TEXT_MIN_RATIO = 3
/** SB snowball constant.SMART_TEXT_FALLBACK_COLOR */
const SMART_TEXT_WHITE = '#ffffff'
const SMART_TEXT_BLACK = '#101010'

interface SbRgb { r: number; g: number; b: number }

/** SB snowballUtil.hexStringToRgbObject（解析失败按白色） */
function hexToRgbSb(hex: string): SbRgb {
  const shorthand = /^#?([a-f\d])([a-f\d])([a-f\d])([a-f\d])?$/i
  const expanded = hex.replace(shorthand, (_m, r: string, g: string, b: string) => r + r + g + g + b + b)
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})?$/i.exec(expanded)
  if (!m) return { r: 255, g: 255, b: 255 }
  return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) }
}

/** SB snowballUtil.rgbObjectToHslObject —— h/s/l 全程浮点（s、l 为 0-100） */
function rgbToHslSb({ r, g, b }: SbRgb): { h: number; s: number; l: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const min = Math.min(rn, gn, bn)
  const max = Math.max(rn, gn, bn)
  const delta = max - min
  let h = 0
  let s = 0
  if (max === min) {
    h = 0
  } else if (rn === max) {
    h = (gn - bn) / delta
  } else if (gn === max) {
    h = 2 + (bn - rn) / delta
  } else if (bn === max) {
    h = 4 + (rn - gn) / delta
  }
  h = Math.min(h * 60, 360)
  if (h < 0) h += 360
  const l = (min + max) / 2
  if (max === min) {
    s = 0
  } else if (l <= 0.5) {
    s = delta / (max + min)
  } else {
    s = delta / (2 - max - min)
  }
  return { h, s: s * 100, l: l * 100 }
}

/** SB snowballUtil.hexStringToHSLObject */
function hexToHslSb(hex: string): { h: number; s: number; l: number } | null {
  if (typeof hex !== 'string' || !hex) return null
  if (!/^#?[a-f\d]{3,8}$/i.test(hex)) return null
  return rgbToHslSb(hexToRgbSb(hex))
}

/** SB snowballUtil.calculateRatio —— WCAG 对比度 */
function calculateRatioSb(hex1: string, hex2: string): number {
  const luminance = (hex: string): number => {
    const { r, g, b } = hexToRgbSb(hex)
    const channel = (v: number): number => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    }
    return channel(r) * 0.2126 + channel(g) * 0.7152 + channel(b) * 0.0722
  }
  const l1 = luminance(hex1)
  const l2 = luminance(hex2)
  return l1 > l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05)
}

/** SB snowball getMaxRatioColorFromList */
function maxRatioColorFromListSb(baseColor: string, colorList: string[]): string {
  const ratios = colorList.map((c) => calculateRatioSb(baseColor, c))
  return colorList[ratios.indexOf(Math.max(...ratios))]
}

/**
 * SB snowball/lib/manager/color.getSmartTextColor
 * （smartcolordescriptor 传入的 backColor 是 figure.visualFillColor 与 #FFFFFF 混合后的值，
 *   不透明色混合后等于自身，"none" 已在调用前换成 sheet 背景色）
 */
function getSmartTextColorSb(backColor: string, colorList: string[]): string {
  const bg = !backColor || backColor === 'none' || backColor === 'transparent' ? '#ffffff' : backColor
  if (calculateRatioSb(bg, SMART_TEXT_WHITE) > TEXT_MIN_RATIO) return SMART_TEXT_WHITE
  const target = maxRatioColorFromListSb(bg, colorList)
  if (calculateRatioSb(bg, target) > TEXT_MIN_RATIO) return target
  if (calculateRatioSb(bg, SMART_TEXT_WHITE) > TEXT_MIN_RATIO) return SMART_TEXT_WHITE
  return SMART_TEXT_BLACK
}

/** 按类型合并主题数据：skeleton 合并结构键和颜色键，color 只合并颜色键 */
/**
 * SB 动态键清洗（snowball combiner.ts:10-22/183-199）：
 * merge 时 topic 类逐 dynamic key——本层没显式声明的，把继承值从结果里删除，
 * 回落到默认层再推导。骨架层洗线形系，颜色层洗色系；boundary/relationship 强制删 fontColor。
 */
const TOPIC_CLASS_SET = new Set([
  'centralTopic',
  'mainTopic',
  'subTopic',
  'detachedTopic',
  'summaryTopic',
  'calloutTopic',
  'importantTopic',
  'minorTopic',
])
const SKELETON_DYNAMIC_KEYS = ['lineWidth', 'borderWidth', 'linePattern', 'arrowEndClass', 'borderPattern']
const COLOR_DYNAMIC_KEYS = ['lineColor', 'borderColor', 'fillColor', 'fontColor']

function mergeThemeData(
  base: ThemeData,
  override: ThemeData,
  type: 'skeleton' | 'color',
  protectedNoneFills?: Set<string>,
): ThemeData {
  const result: ThemeData = { ...base }
  for (const [className, entry] of Object.entries(override)) {
    if (!isThemeClassEntry(entry)) continue
    const isLevelClass = /^level\d+$/.test(className)
    const filtered: Record<string, StyleValue> = {}
    for (const [key, value] of Object.entries(entry.properties)) {
      if (isLevelClass) {
        filtered[key] = value
      } else if (type === 'skeleton') {
        // skeleton 主题合并所有键：结构键 + 颜色键（lineWidth/fontFamily 等）
        // 但 fillColor 仅限 "none"（透明填充语义）
        if (SKELETON_KEY_SET.has(key) || COLOR_KEY_SET.has(key) || (!SKELETON_KEY_SET.has(key) && !COLOR_KEY_SET.has(key))) {
          if (key === 'fillColor' && value !== 'none') continue
          filtered[key] = value
        }
      } else if (type === 'color' && COLOR_KEY_SET.has(key)) {
        if (key === 'fillColor' && protectedNoneFills?.has(className)) {
          continue
        }
        filtered[key] = value
      } else if (!SKELETON_KEY_SET.has(key) && !COLOR_KEY_SET.has(key)) {
        filtered[key] = value
      }
    }
    const existing = result[className]
    const mergedProps: Record<string, StyleValue> = {
      ...(isThemeClassEntry(existing) ? existing.properties : {}),
      ...filtered,
    }
    // SB 动态键清洗：topic 类逐层洗（level 类不参与，SB 中 level 样式走独立通道）
    if (TOPIC_CLASS_SET.has(className) && !isLevelClass) {
      const dynKeys = type === 'skeleton' ? SKELETON_DYNAMIC_KEYS : COLOR_DYNAMIC_KEYS
      for (const k of dynKeys) {
        if (filtered[k] === undefined) {
          // skeleton 显式 none 填充的保护位不被颜色层清洗（tomind 特有 skeletonNoneFills 机制）
          if (k === 'fillColor' && type === 'color' && protectedNoneFills?.has(className)) continue
          delete mergedProps[k]
        }
      }
    }
    if (className === 'boundary' || className === 'relationship') {
      delete mergedProps.fontColor
    }
    result[className] = {
      ...(isThemeClassEntry(existing) ? existing : undefined),
      ...(entry.id ? { id: entry.id } : {}),
      properties: mergedProps,
    }
  }
  return result
}

/** 过滤 null/undefined（保留 "none" 和 falsy 值如 0） */
function filterNullish(style: ResolvedStyle): ResolvedStyle {
  const result: Record<string, StyleValue> = Object.fromEntries(
    Object.entries(style).filter(([, v]) => v !== null && v !== undefined)
  )
  return toResolvedStyle(result)
}

/** 从 doc 树获取深度 */
function getDepthFromDoc(state: SheetState, topicId: string): number {
  let depth = 0
  let currentId = topicId
  while (currentId) {
    const parentId = getParentId(state.doc, currentId)
    if (!parentId) break
    depth++
    currentId = parentId
  }
  return depth
}

// ==================== LeaferJS 样式转换辅助函数 ====================

/** 渐变停靠点（对应 LeaferJS IColorStop） */
interface GradientStop {
  offset: number
  color: string
}

/** 线性渐变填充（对应 LeaferJS IGradientPaint 子集） */
interface LinearGradientPaint {
  type: 'linear'
  from?: { type: 'percent'; x: number; y: number }
  to?: { type: 'percent'; x: number; y: number }
  stops: GradientStop[]
  /** 渐变角度（度数，用于调试/序列化） */
  angle?: number
}

/**
 * 解析 linear(...) 渐变字符串为 LeaferJS 渐变对象
 *
 * 语法：linear(45deg, #ff0000, #00ff00)
 * 角度遵循 CSS 约定：0deg 自下而上，90deg 自左而右（顺时针）
 * 转换为 from/to 百分比点，使 LeaferJS 线性渐变按角度渲染
 */
function parseLinearGradient(value: string): LinearGradientPaint | null {
  const match = value.match(/^linear\(\s*(-?\d+(?:\.\d+)?)\s*(?:deg)?\s*,\s*(.+)\)$/i)
  if (!match) return null

  const angle = parseFloat(match[1])
  if (isNaN(angle)) return null

  const colorStrings = splitGradientStops(match[2])
  if (colorStrings.length < 2) return null

  const stops: GradientStop[] = colorStrings.map((color, i, arr) => ({
    offset: i / (arr.length - 1),
    color,
  }))

  const { from, to } = angleToFromTo(angle)
  return { type: 'linear', from, to, stops, angle }
}

/** 按逗号分割颜色列表，忽略括号内的逗号（支持 rgba() 等） */
function splitGradientStops(str: string): string[] {
  const result: string[] = []
  let depth = 0
  let current = ''
  for (const ch of str) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      if (current.trim()) result.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) result.push(current.trim())
  return result
}

/** 角度 → LeaferJS from/to 百分比点 */
function angleToFromTo(
  angle: number,
): { from: { type: 'percent'; x: number; y: number }; to: { type: 'percent'; x: number; y: number } } {
  const rad = (angle * Math.PI) / 180
  const dx = Math.sin(rad)
  const dy = -Math.cos(rad)
  return {
    from: { type: 'percent', x: 0.5 - 0.5 * dx, y: 0.5 - 0.5 * dy },
    to: { type: 'percent', x: 0.5 + 0.5 * dx, y: 0.5 + 0.5 * dy },
  }
}

/**
 * pt/数字 → px 数值
 * 支持："16pt"、"16"、16
 */
function parsePtToPx(value: unknown): number {
  if (typeof value === 'number') return isFinite(value) ? value : 0
  if (typeof value !== 'string') return 0
  const trimmed = value.trim()
  if (trimmed.endsWith('pt')) {
    const num = parseFloat(trimmed)
    return isNaN(num) ? 0 : Math.round(num * 96 / 72)
  }
  const num = parseFloat(trimmed)
  return isNaN(num) ? 0 : num
}

/**
 * linePattern → strokeDash 数组
 * "dash" → [5, 3], "dot" → [2, 2], "dashDot" → [5, 3, 2, 3]
 */
function parseLinePattern(value: unknown): number[] | null {
  if (typeof value !== 'string') return null
  switch (value) {
    case 'dash': return [5, 3]
    case 'dot': return [2, 2]
    case 'dash-dot': case 'dashDot': return [5, 3, 2, 3]
    case 'dash-dot-dot': case 'dashDotDot': return [5, 3, 2, 3, 2, 3]
    case 'round-dot': case 'roundDot': return [2, 3]
    // 手绘线型：solid 无虚线，dash 用略不规则的虚线
    case 'solid': case 'handdrawn-solid': return null
    case 'handdrawn-dash': return [6, 3, 2, 3]
    default: return null
  }
}

/**
 * lineDash → strokeDash 数组
 * [5, 3] → [5, 3], "5,3" → [5, 3]
 */
function parseLineDash(value: unknown): number[] | null {
  if (Array.isArray(value)) return value.length > 0 ? value : null
  if (typeof value === 'string') {
    const arr = value.split(/[\s,]+/).map(Number).filter(n => !isNaN(n))
    return arr.length > 0 ? arr : null
  }
  return null
}

/**
 * fontWeight 规范化
 * "bold" → "bold", "700" → 700, 400 → 400
 */
function parseFontWeight(value: unknown): string | number {
  if (typeof value === 'number') return isFinite(value) ? value : 'normal'
  if (typeof value === 'string') {
    const num = parseInt(value, 10)
    if (!isNaN(num)) return num
    return value  // "bold", "normal" 等
  }
  return 'normal'
}

/**
 * opacity 规范化
 * "50%" → 0.5, "0.5" → 0.5, 50 → 0.5 (>1 视为百分比)
 */
function parseOpacity(value: unknown): number {
  if (typeof value === 'number') {
    if (!isFinite(value)) return 1
    return value > 1 ? value / 100 : value
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed.endsWith('%')) {
      const num = parseFloat(trimmed)
      return isNaN(num) ? 1 : num / 100
    }
    const num = parseFloat(trimmed)
    if (isNaN(num)) return 1
    return num > 1 ? num / 100 : num
  }
  return 1
}