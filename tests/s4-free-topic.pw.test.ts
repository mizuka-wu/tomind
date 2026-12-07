/**
 * S4 自由主题闭环行为锁：双击画布空白 → doc.children.detached +1（带 position），undo 一步还原
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

// 样例内容铺满视口角落：真空白点要从 layout 命中判定反查（同 free-topic 公式）
const findBlankPoint = (page: Page) => page.evaluate(() => {
  const sheet = (window as any).__tomind.workbook.getActiveSheet()
  const canvas = document.querySelector('canvas') as HTMLCanvasElement
  const rect = canvas.getBoundingClientRect()
  const layout = (sheet as any).layoutEngine.getLayoutResult()
  const view = (sheet as any).app?.tree?.parent ?? (sheet as any).app?.tree
  const zoom = (sheet as any).app?.zoom ?? (view as any)?.zoom ?? 1
  const vx = (view as any)?.world?.x ?? (view as any)?.x ?? 0
  const vy = (view as any)?.world?.y ?? (view as any)?.y ?? 0
  for (let gy = 0.85; gy > 0.1; gy -= 0.08) {
    for (let gx = 0.05; gx < 0.95; gx += 0.05) {
      const ox = rect.width * gx, oy = rect.height * gy
      const wx = (ox - vx) / zoom, wy = (oy - vy) / zoom
      let hit = false
      layout.nodes.forEach((n: any) => {
        if (!hit && wx >= n.x - 6 && wx <= n.x + n.width + 6 && wy >= n.y - 6 && wy <= n.y + n.height + 6) hit = true
      })
      if (!hit) return { x: rect.x + ox, y: rect.y + oy }
    }
  }
  return null
})

const countDetached = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  return (doc.children?.detached ?? []).length
})

test('双击空白 → 自由主题入 detached 槽（attrs.position 存在），Escape 后 undo 还原', async ({ page }) => {
  await boot(page)
  const d0 = await countDetached(page)

  const blank = await findBlankPoint(page)
  expect(blank, '画布上应有可双击的空白点').not.toBeNull()
  await page.mouse.dblclick(blank!.x, blank!.y)
  await page.waitForTimeout(500)

  // addFree 自动进改名编辑：Escape 撤编辑保留默认标题
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  expect(await countDetached(page)).toBe(d0 + 1)
  const info = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const d = (doc.children?.detached ?? []) as any[]
    const last = d[d.length - 1]
    return { type: last?.type, hasPos: !!last?.attrs?.position, title: String(last?.attrs?.title ?? '') }
  })
  expect(info.type).toBe('topic')
  expect(info.hasPos).toBe(true)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await countDetached(page)).toBe(d0)
})

test('双击主题盒内不产生自由主题（命中判定）', async ({ page }) => {
  await boot(page)
  const d0 = await countDetached(page)
  // 中心主题位置（首层 attached[0]，通常视图中央）
  const c = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const id = sheet.state.doc.id
    const kidsE = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    let hit: any = null
    const walk = (n: any, dep = 0) => {
      if (hit || dep > 40) return
      if (String(n?.name ?? '') === 'topic-title:' + id) { hit = n; return }
      for (const k of kidsE(n)) walk(k, dep + 1)
    }
    walk(sheet.app.tree)
    if (!hit) return null
    let sx = 0, sy = 0, n = hit
    while (n) { sx += n.x ?? 0; sy += n.y ?? 0; n = n.parent }
    return { x: sx, y: sy }
  })
  expect(c, 'central title element not found').not.toBeNull()
  await page.mouse.dblclick(c!.x + 10, c!.y + 5)
  await page.waitForTimeout(500)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  expect(await countDetached(page)).toBe(d0)
})
