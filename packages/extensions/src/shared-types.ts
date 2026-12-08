/**
 * Extensions 共享类型
 *
 * 定义 extensions 层访问 view 层的类型接口，
 * 避免 `ctx.getView() as any` 模式。
 */
import type { LayoutResult } from '@tomind/layout'
import type { Group } from 'leafer-ui'

/** view 层最小接口 — extensions 需要的属性 */
/** leafer App 使用面（类型包缺 stageEl 等声明，按消费字段收窄） */
export interface LeaferAppHost {
  tree?: import('leafer-ui').Group
  stageEl?: HTMLElement
  config?: { width?: number; height?: number }
}

export interface ViewLike {
  /** view 宿主（SheetEditor）：真实 DOM 容器与 leafer App 都挂在宿主上 */
  app?: LeaferAppHost
  $el?: HTMLElement
  layoutEngine?: { getLayoutResult(): LayoutResult } | null
}

/** LeaferJS 视图最小接口 */
export interface LeaferViewLike {
  $el?: unknown
  parent?: Group | null
  app?: unknown
}

/** 类型安全的 getView 包装 */
export function getViewLike(ctx: { getView(): unknown | null }): ViewLike | null {
  const v = ctx.getView()
  return (v && typeof v === 'object') ? v as ViewLike : null
}

/** 获取 LeaferJS canvas 的 DOM 元素 */
export function getCanvasElement(leaferView: { $el?: unknown }): HTMLElement | null {
  const el = leaferView.$el
  return (el && typeof el === 'object') ? el as HTMLElement : null
}
