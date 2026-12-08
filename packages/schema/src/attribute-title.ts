/**
 * AttributeTitle 富文本格式
 *
 * 从 y-mindmap/packages/core/src/types/topic.ts 直接迁移
 * 用于 topic/relationship/boundary/summary 的标题
 */

// ==================== 类型定义 ====================

export type AttributeTitle = AttributeTitleUnit[]

export interface AttributeTitleStyle {
  'fo:font-family'?: string
  'fo:font-weight'?: string | number
  'fo:font-style'?: string
  'fo:font-size'?: string | number
  'fo:color'?: string
  'fo:text-decoration'?: string
  'fo:background-color'?: string
}

export interface AttributeTitleUnit extends Partial<AttributeTitleStyle> {
  text: string
  href?: string
  embedLink?: string
  embedLinkIcon?: string
  mention?: string
  formula?: string
}

// ==================== 工具函数 ====================

/** 类型安全的 Record<string, unknown> 属性访问 */
function getAttr<T>(attrs: Record<string, unknown>, key: string): T | undefined {
  return attrs[key] as T | undefined
}

export function isAttributeTitleEmpty(title: AttributeTitle | undefined): boolean {
  return !title || title.length === 0
}

export function isRichAttributeTitle(title: AttributeTitle | undefined): boolean {
  if (!title || title.length === 0) return false
  return title.some(unit => {
    const keys = Object.keys(unit).filter(k => k !== 'text')
    return keys.length > 0
  })
}

export function getPlainTextFromAttributeTitle(title: AttributeTitle | undefined): string {
  if (!title || title.length === 0) return ''
  return title.map(unit => unit.text).join('')
}

export function createAttributeTitleFromPlainText(text: string): AttributeTitle {
  if (!text) return [{ text: '' }]
  return [{ text }]
}

export function createAttributeTitleUnit(
  text: string,
  styles?: Partial<AttributeTitleStyle>,
  extras?: Partial<Omit<AttributeTitleUnit, 'text' | keyof AttributeTitleStyle>>
): AttributeTitleUnit {
  return {
    text,
    ...styles,
    ...extras,
  }
}

export function normalizeAttributeTitle(
  title: AttributeTitle | undefined,
  plainTitle: string
): { title: string; attributeTitle: AttributeTitle } {
  if (isAttributeTitleEmpty(title)) {
    return { title: plainTitle, attributeTitle: createAttributeTitleFromPlainText(plainTitle) }
  }
  return {
    title: getPlainTextFromAttributeTitle(title),
    attributeTitle: title!,  // 已在 isAttributeTitleEmpty 检查后，非空
  }
}

export function isEqualAttributeTitle(
  a: AttributeTitle | undefined,
  b: AttributeTitle | undefined
): boolean {
  if (a === b) return true
  if (!a && !b) return true
  if (!a || !b) return false
  if (a.length !== b.length) return false

  for (let i = 0; i < a.length; i++) {
    const unitA = a[i]!
    const unitB = b[i]!

    if (unitA.text !== unitB.text) return false
    if (unitA.href !== unitB.href) return false
    if (unitA.formula !== unitB.formula) return false
    if (unitA.embedLink !== unitB.embedLink) return false
    if (unitA.mention !== unitB.mention) return false

    const styleKeys: (keyof AttributeTitleStyle)[] = [
      'fo:font-family', 'fo:font-weight', 'fo:font-style',
      'fo:font-size', 'fo:color', 'fo:text-decoration', 'fo:background-color',
    ]

    for (const key of styleKeys) {
      if (unitA[key] !== unitB[key]) return false
    }
  }

  return true
}

export function extractGlobalStyle(title: AttributeTitle | undefined): Partial<AttributeTitleStyle> | undefined {
  if (!title || title.length === 0) return undefined

  const globalStyle: Partial<AttributeTitleStyle> = {}
  let hasGlobalStyle = false

  const firstUnit: AttributeTitleUnit | undefined = title[0]
  if (!firstUnit) return undefined

  const checkKey = (key: keyof AttributeTitleStyle) => {
    const firstValue = firstUnit[key]
    if (firstValue === undefined) return

    const allSame = title.every(unit => unit[key] === firstValue)
    if (allSame) {
      // firstValue 类型为 AttributeTitleStyle[key]，但 TS 无法推导
      ;(globalStyle as Record<string, unknown>)[key] = firstValue
      hasGlobalStyle = true
    }
  }

  checkKey('fo:font-family')
  checkKey('fo:font-weight')
  checkKey('fo:font-style')
  checkKey('fo:font-size')
  checkKey('fo:color')
  checkKey('fo:text-decoration')
  checkKey('fo:background-color')

  return hasGlobalStyle ? globalStyle : undefined
}

export function removeGlobalStyleFromAttributeTitle(
  title: AttributeTitle,
  globalStyle: Partial<AttributeTitleStyle>
): AttributeTitle {
  const styleKeys = Object.keys(globalStyle) as (keyof AttributeTitleStyle)[]  // Object.keys 返回 string[]

  return title.map(unit => {
    const newUnit = { ...unit }
    for (const key of styleKeys) {
      delete newUnit[key]
    }
    return newUnit
  })
}

// ==================== 辅助函数 ====================

/**
 * 获取节点的标题纯文本
 * 优先取 attributeTitle 的纯文本，fallback 到 title
 */
export function getTitleText(attrs: Record<string, unknown>): string {
  const attributeTitle = getAttr<AttributeTitle>(attrs, 'attributeTitle')
  if (attributeTitle && attributeTitle.length > 0) {
    return getPlainTextFromAttributeTitle(attributeTitle)
  }
  return getAttr<string>(attrs, 'title') ?? ''
}

/**
 * 获取节点的 attributeTitle
 * 必定返回 AttributeTitle（不返回 undefined）
 * 如果没有 attributeTitle，从 title 创建 [{ text: title原文 }]
 */
export function getAttributeTitle(attrs: Readonly<Record<string, unknown>>): AttributeTitle {
  const attributeTitle = getAttr<AttributeTitle>(attrs, 'attributeTitle')
  if (attributeTitle && attributeTitle.length > 0) {
    return attributeTitle
  }
  const plainTitle = getAttr<string>(attrs, 'title') ?? ''
  return createAttributeTitleFromPlainText(plainTitle)
}

// ==================== 选区样式（富文本 R1） ====================

function unitStyleKey(u: AttributeTitleUnit): string {
  return JSON.stringify(
    Object.entries(u)
      .filter(([k]) => k !== 'text')
      .sort(([a], [b]) => a.localeCompare(b)),
  )
}

/**
 * 对文本区间 [start, end) 应用样式：跨界 unit 三段分裂，
 * 相邻同风格 run 合并，空 text run 剔除。纯函数不改入参。
 */
export function applyStyleToUnits(
  units: AttributeTitle,
  start: number,
  end: number,
  style: Partial<AttributeTitleStyle>,
): AttributeTitle {
  const out: AttributeTitle = []
  let cursor = 0
  for (const u of units) {
    const uStart = cursor
    const uEnd = cursor + u.text.length
    cursor = uEnd
    const s = Math.max(start, uStart)
    const e = Math.min(end, uEnd)
    if (s >= e) {
      out.push({ ...u })
      continue
    }
    if (uStart < s) out.push({ ...u, text: u.text.slice(0, s - uStart) })
    out.push({ ...u, ...style, text: u.text.slice(s - uStart, e - uStart) })
    if (e < uEnd) out.push({ ...u, text: u.text.slice(e - uStart) })
  }
  const merged: AttributeTitle = []
  for (const u of out) {
    const prev = merged[merged.length - 1]
    if (prev && prev.text.length > 0 && u.text.length > 0 &&
        !prev.href && !u.href && unitStyleKey(prev) === unitStyleKey(u)) {
      merged[merged.length - 1] = { ...prev, text: prev.text + u.text }
    } else {
      merged.push({ ...u })
    }
  }
  return merged.filter(u => u.text.length > 0)
}

/** 应用样式到文本区间（attrs 视角便捷入口），产出新 attributeTitle */
export function applyStyleToAttributeTitle(
  title: AttributeTitle | undefined,
  plainFallback: string,
  start: number,
  end: number,
  style: Partial<AttributeTitleStyle>,
): AttributeTitle {
  const units = title && title.length > 0 ? title : createAttributeTitleFromPlainText(plainFallback)
  return applyStyleToUnits(units, start, end, style)
}
