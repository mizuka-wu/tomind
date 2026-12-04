/**
 * SB `structures/helper/hitdetect.ts`（OldHitDetect）的忠实移植。
 *
 * 帧语义（F03 活体黄金数据实证）：SB 排版是单趟自下而上——跑到某 branch 的
 * calCalloutChildrenPos 时整棵子树尚未落位，getRealPosition 全 (0,0)，
 * 所以 occupancy 里**每个 topic box 都以原点 (0,0) 为中心**，callout 的
 * coord = modelPos + boundaryBounds。位移 = correct - coord(infl)。
 *
 * 首版只接 basemap 系（map 未覆写 checkCalloutPosition = 无方向 clamp，
 * custom checkCoord 恒 true 只变异 coord——map 下变异量恒 0）。
 * logic/tree/timeline 的 clamp 覆写未接，调用方勿在非 map 结构使用。
 *
 * ⚠️ 脏语义照抄：move() 用 `if (newPos.bottom)` 判存在——值为 0 的边被跳过
 * （非刚体形变来源）；候选 48 个允许重复入池；sortByDis 比较含 0.0001 容差。
 */

export interface HdRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** SB move：falsy 跳过语义原样保留（0 值边不设） */
function hdMove(source: HdRect, newPos: Partial<HdRect>): HdRect {
  const target = { ...source }
  let offset: number
  if (newPos.bottom) {
    offset = newPos.bottom - source.bottom
    target.top += offset
  }
  if (newPos.top) {
    offset = newPos.top - source.top
    target.bottom += offset
  }
  if (newPos.left) {
    offset = newPos.left - source.left
    target.right += offset
  }
  if (newPos.right) {
    offset = newPos.right - source.right
    target.left += offset
  }
  return { ...target, ...newPos }
}

export interface HdClampResult {
  isAvailable: boolean
  top: number
  bottom: number
  left: number
  right: number
}

/**
 * 方向约束回调（= SB abstractstructure.calCalloutChildrenPos 里的 checkCoord）。
 * 入参 coord 可就地变异（SB 的 if(result.left) falsy 跳过语义照抄——0 值不挪）；
 * 返回值 = isCoordAvaliable 入池判定（SB 恒 true）。
 */
export type HdCoordChecker = (coord: HdRect) => boolean

/**
 * SB structuresUtil.restrictCalloutToLeft（logic.left 为 isRTL 镜像；map 不覆写
 * checkCalloutPosition = 无约束；logic 系只查水平，timeline/tree 系的 Top 版未接）。
 * 帧：parentCenter = 宿主（callout 的父）real；parentTB = 宿主 topic bounds；
 * bb = callout boundaryBounds。
 */
export function hdRestrictCalloutToLeft(
  position: { x: number; y: number },
  bb: { x: number },
  parentTB: { x: number },
): HdClampResult {
  const result: HdClampResult = { isAvailable: true, top: 0, bottom: 0, left: 0, right: 0 }
  const offset = position.x + bb.x - parentTB.x
  if (offset >= 0) return result
  result.isAvailable = false
  result.right = Math.abs(offset)
  return result
}

/** SB restrictCalloutToRight（logic.left 用）：bb 右缘不得越过宿主 topic 右缘 */
export function hdRestrictCalloutToRight(
  position: { x: number; y: number },
  bb: { x: number; width: number },
  parentTB: { x: number; width: number },
): HdClampResult {
  const result: HdClampResult = { isAvailable: true, top: 0, bottom: 0, left: 0, right: 0 }
  const offset = position.x + bb.x + bb.width - (parentTB.x + parentTB.width)
  if (offset <= 0) return result
  result.isAvailable = false
  result.left = Math.abs(offset)
  return result
}

/**
 * SB checkCoord：0 值 falsy 跳过，逐边挪 coord
 * 预留给 logic/tree/timeline 系 clamp 覆写接线（checker 内消费
 * hdRestrictCalloutToRight 等的 HdClampResult）；map 系无 clamp 暂不消费。
 */
export function applyClampToCoord(coord: HdRect, result: HdClampResult): void {
  if (result.left) {
    coord.left -= result.left
    coord.right -= result.left
  }
  if (result.right) {
    coord.left += result.right
    coord.right += result.right
  }
  if (result.top) {
    coord.top -= result.top
    coord.bottom -= result.top
  }
  if (result.bottom) {
    coord.top += result.bottom
    coord.bottom += result.bottom
  }
}

/** SB setNewPos：48 候选（left/right/top/bottom 各 12 条）；checker 缺省全量入池 */
function hdSetNewPos(target: HdRect, rect: HdRect, gap: number, checker?: HdCoordChecker): HdRect[] {
  const g = Math.abs(parseInt(String(gap), 10) || 0)
  const list: HdRect[] = [
    // left
    hdMove(target, { right: rect.left - g }),
    hdMove(target, { right: rect.left - g, bottom: rect.top - g }),
    hdMove(target, { right: rect.left - g, top: rect.top }),
    hdMove(target, { right: rect.left - g, top: rect.top + (rect.bottom - rect.top) / 2 }),
    hdMove(target, { right: rect.left - g, top: rect.bottom }),
    hdMove(target, { right: rect.left - g, top: rect.bottom + g }),
    // right
    hdMove(target, { left: rect.right + g }),
    hdMove(target, { left: rect.right + g, bottom: rect.top - g }),
    hdMove(target, { left: rect.right + g, top: rect.top }),
    hdMove(target, { left: rect.right + g, top: rect.top + (rect.bottom - rect.top) / 2 }),
    hdMove(target, { left: rect.right + g, top: rect.bottom }),
    hdMove(target, { left: rect.right + g, top: rect.bottom + g }),
    // top
    hdMove(target, { bottom: rect.top - g }),
    hdMove(target, { bottom: rect.top - g, left: rect.left - g }),
    hdMove(target, { bottom: rect.top - g, left: rect.left }),
    hdMove(target, { bottom: rect.top - g, left: rect.left + (rect.right - rect.left) / 2 }),
    hdMove(target, { bottom: rect.top - g, left: rect.right }),
    hdMove(target, { bottom: rect.top - g, left: rect.right + g }),
    // bottom
    hdMove(target, { top: rect.bottom + g }),
    hdMove(target, { top: rect.bottom + g, left: rect.left - g }),
    hdMove(target, { top: rect.bottom + g, left: rect.left }),
    hdMove(target, { top: rect.bottom + g, left: rect.left + (rect.right - rect.left) / 2 }),
    hdMove(target, { top: rect.bottom + g, left: rect.right }),
    hdMove(target, { top: rect.bottom + g, left: rect.right + g }),
  ]
  // SB: isCoordAvaliable → custom checkCoord（可变异 coord；map 下无约束恒 true）
  if (!checker) return list
  const pooled: HdRect[] = []
  for (const pos of list) {
    if (checker(pos)) pooled.push(pos)
  }
  return pooled
}

/** SB sortByDis：中心距原 coord 中心最近优先；距离差 <0.0001 视为相等按 top 排 */
function hdSortByDis(source: HdRect, rects: HdRect[]): HdRect[] {
  const origin = {
    x: source.left + (source.right - source.left) / 2,
    y: source.top + (source.bottom - source.top) / 2,
  }
  return rects.sort((rectA, rectB) => {
    const centrlA = {
      x: rectA.left + (rectA.right - rectA.left) / 2,
      y: rectA.top + (rectA.bottom - rectA.top) / 2,
    }
    const centrlB = {
      x: rectB.left + (rectB.right - rectB.left) / 2,
      y: rectB.top + (rectB.bottom - rectB.top) / 2,
    }
    const disA = Math.pow(origin.x - centrlA.x, 2) + Math.pow(origin.y - centrlA.y, 2)
    const disB = Math.pow(origin.x - centrlB.x, 2) + Math.pow(origin.y - centrlB.y, 2)
    if (Math.abs(disA - disB) < 0.0001) return rectA.top - rectB.top
    return disA - disB
  })
}

/** SB isIntersect（边界相碰算相交） */
function hdIsIntersect(target: HdRect, source: HdRect): boolean {
  const isXIntersect = !(target.left > source.right) && !(target.right < source.left)
  const isYIntersect = !(target.bottom < source.top) && !(target.top > source.bottom)
  return isXIntersect && isYIntersect
}

/**
 * SB calPosition：coord 就地 inflate 5px；与 occupancy 无相交 → 返回 inflate 后
 * coord（位移=0）；否则 48 候选 × occupancy 逐条、按中心距取首个无相交候选。
 * 全部候选都相交时 SB 返回 undefined → 调用方按位移 0 处理。
 */
export function hitDetectCalPosition(
  oriPosition: HdRect,
  usedPositionList: HdRect[],
  checker?: HdCoordChecker,
): HdRect | undefined {
  const defaultGap = 1
  const space = 5
  let intersect = false
  let newPosList: HdRect[] = []
  oriPosition.left -= space
  oriPosition.top -= space
  oriPosition.right += space
  oriPosition.bottom += space
  const position = { ...oriPosition }
  for (const pos of usedPositionList) {
    if (hdIsIntersect(position, pos)) intersect = true
    newPosList = newPosList.concat(hdSetNewPos(position, pos, defaultGap, checker))
  }
  if (!intersect) return position
  newPosList = hdSortByDis(position, newPosList)
  for (const newPos of newPosList) {
    let hit = false
    for (const pos of usedPositionList) {
      if (hdIsIntersect(newPos, pos)) {
        hit = true
        break
      }
    }
    if (!hit) return newPos
  }
  return undefined
}
