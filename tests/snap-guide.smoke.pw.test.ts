/**
 * 拖拽磁吸辅助线 e2e（对拍 XMind Vana 2026-12）
 *
 * Fixture：WebMCP tomind_set_doc 净场= root + attached 子题 + detached
 * 自由主题（detached 槽夹具已扩展）。显隐门控锁（用户拍板=对齐 Vana）：
 * detached 拖动阈值内 → 红辅线组实时亮、松手清除；attached 拖动同位置
 * → 无线（默认 off）；detached 阈值外 → 无线。
 * 计数口径=装饰层 red stroke Group（渲染细节归扩展，e2e 只锁存在性）。
 */
import { test, expect } from '@playwright/test'

async function load(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(800)
  const setRes = await page.evaluate(async () => {
    const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
    const tools = await Promise.resolve(mc.getTools?.() ?? [])
    const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
    if (!tool) return { success: false, error: 'no-set-doc' }
    const res = await mc.executeTool(tool, {
      tree: {
        title: 'ROOT',
        children: [{ title: 'AAA topic' }],
        detached: [
          { title: 'FREE topic', attrs: { position: { x: 200, y: 200 } } },
          { title: 'REF topic', attrs: { position: { x: 200, y: 380 } } },
        ],
      },
    })
    const out = res?.content?.find?.((c: any) => c.type === 'result')?.result?.value ?? res
    return typeof out === 'string' ? JSON.parse(out) : out
  })
  expect(setRes.success, `set_doc fixture: ${setRes.error ?? 'ok'}`).toBe(true)
  await page.waitForTimeout(700)
}

interface Scene {
  /** 拖拽目标（FREE）屏幕坐标与盒 */
  tx: number
  ty: number
  tBox: { x: number; y: number; width: number; height: number }
  /** 邻居（REF）盒 */
  refBox: { x: number; y: number; width: number; height: number }
  /** attached 子题屏幕坐标与盒 */
  ax: number
  ay: number
  aBox: { x: number; y: number; width: number; height: number }
}

async function scene(page: import('@playwright/test').Page): Promise<Scene | null> {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const layout = sheet.layoutEngine.getLayoutResult()
    const doc = sheet.state.doc
    const vp = sheet.viewport
    const scr = (b: any) => ({ sx: vp.x + (b.x + b.width / 2) * vp.zoom, sy: vp.y + (b.y + b.height / 2) * vp.zoom })
    const box = (b: any) => ({ x: b.x, y: b.y, width: b.width, height: b.height })
    const detached: any[] = doc.children?.detached ?? []
    if (detached.length < 2) return null
    // 盒源=渲染图盒（layout 盒与渲染位有已知错位，点击/几何一律渲染真相）
    const free = sheet.getWorldBounds(detached[0].id)
    const ref = sheet.getWorldBounds(detached[1].id)
    const firstAttached = doc.children?.attached?.[0]
    const aB = firstAttached ? sheet.getWorldBounds(firstAttached.id) : null
    if (!free || !ref || !aB || !Number.isFinite(free.x)) return null
    const t = scr(free)
    if (t.sx < 40 || t.sy < 40 || t.sx > 1400 || t.sy > 860) return null
    return {
      tx: t.sx, ty: t.sy, tBox: box(free), refBox: box(ref),
      ax: scr(aB).sx, ay: scr(aB).sy, aBox: box(aB),
    }
  })
}

async function guideCount(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const zl = sheet.app.tree.zoomLayer ?? sheet.app.tree
    const isRed = (el: any): boolean => {
      const s = String(el.stroke ?? el.fill ?? '')
      return s.toLowerCase() === '#ff0000'
    }
    let n = 0
    for (const c of zl.children ?? []) {
      if (c.stroke === undefined && c.fill === undefined && Array.isArray(c.children)) {
        if (c.children.some(isRed)) n++
      }
    }
    return n
  })
}

test.describe('拖拽磁吸辅助线（Vana 对拍）', () => {
  test('detached 拖动阈值内红辅线实时亮，松手清除', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 终点：FREE 左缘 = REF 左缘 + 4px（阈值内横轴吸附）
    const endX = sc.tx - (sc.tBox.x - sc.refBox.x - 4)
    await page.mouse.move(sc.tx, sc.ty)
    await page.mouse.down()
    await page.mouse.move((sc.tx + endX) / 2, sc.ty, { steps: 10 })
    await page.mouse.move(endX, sc.ty, { steps: 10 })
    await page.waitForTimeout(100)
    expect(await guideCount(page)).toBeGreaterThan(0)
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(await guideCount(page)).toBe(0)
  })

  test('attached 拖动默认无辅助线（Vana 门控 off）', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 把 attached 子题拖到 REF 左缘+4 同阈值内位置
    const endX = sc.ax + (sc.refBox.x + 4 - sc.aBox.x)
    const endY = sc.ay + (sc.refBox.y - sc.aBox.y)
    await page.mouse.move(sc.ax, sc.ay)
    await page.mouse.down()
    await page.mouse.move((sc.ax + endX) / 2, (sc.ay + endY) / 2, { steps: 8 })
    await page.mouse.move(endX, endY, { steps: 8 })
    await page.waitForTimeout(100)
    expect(await guideCount(page)).toBe(0)
    await page.mouse.up()
  })

  test('磁吸落库：阈值内松手 attrs.position 被修正到对齐位', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 同一目标：阈值内(+4px) 拖一次、阈值外(+30px 不吸附区) 拖一次，
    // 落库 position 差=磁吸修正量。第一次：阈值内
    const snapEndX = sc.tx - (sc.tBox.x - sc.refBox.x - 4)
    await page.mouse.move(sc.tx, sc.ty)
    await page.mouse.down()
    await page.mouse.move((sc.tx + snapEndX) / 2, sc.ty, { steps: 10 })
    await page.mouse.move(snapEndX, sc.ty, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(200)
    const posAfterSnap = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      const d = doc.children?.detached?.[0]
      return { ...(d?.attrs?.position ?? {}), id: String(d?.id).slice(0, 8) }
    })
    // undo 回原位再阈值外拖（+4px 摆位但落点距 REF 对齐轴 >10px：改用
    // 纵向错开使 y 轴对齐全部失配，x 方向 4px 摆位不再生效——直接横向
    // 拖到 REF+14px=阈值外）
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(200)
    const s2 = await scene(page)
    const sc2 = s2 as Scene
    const freeEndX = sc2.tx - (sc2.tBox.x - sc2.refBox.x - 14)
    await page.mouse.move(sc2.tx, sc2.ty)
    await page.mouse.down()
    await page.mouse.move((sc2.tx + freeEndX) / 2, sc2.ty + 120, { steps: 10 })
    await page.mouse.move(freeEndX, sc2.ty + 120, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(200)
    const posFree = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children?.detached?.[0]?.attrs?.position ?? null
    })
    // 两次都落库了（position 通道打通）
    expect(typeof posAfterSnap.x, '阈值内拖拽后 attrs.position 已落库').toBe('number')
    expect(typeof posFree.x).toBe('number')
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    const posUndo = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children?.detached?.[0]?.attrs?.position ?? null
    })
    // 强断言：摆位差=10px(4 vs 14)，但阈值内那次被磁吸修正到与 REF 左缘
    // 严丝对齐（+0）→ 落库 position 差应≈14px。若磁吸没落库差=10px
    const dx = posFree.x - posAfterSnap.x
    expect(dx, `磁吸修正未生效：dx=${dx}（期望≈14，裸摆位=10）`).toBeGreaterThan(12.5)
    expect(dx).toBeLessThan(15.5)
  })

  test('detached 阈值外（双轴均 >10px）无线', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 摆到离 REF 各对齐点都 >10px 的空区（右下 200/40 偏移）
    const endX = sc.tx + 200
    const endY = sc.ty + 40
    await page.mouse.move(sc.tx, sc.ty)
    await page.mouse.down()
    await page.mouse.move((sc.tx + endX) / 2, (sc.ty + endY) / 2, { steps: 8 })
    await page.mouse.move(endX, endY, { steps: 8 })
    await page.waitForTimeout(100)
    expect(await guideCount(page)).toBe(0)
    await page.mouse.up()
  })
})
