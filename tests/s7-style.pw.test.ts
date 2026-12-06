/**
 * S7 样式命令行为锁：
 * 1) node.setStyle 白名单键合入 attrs（fillColor/shapeClass），undo 一步回退
 * 2) 非白名单键拒绝（返回 false，attrs 不动）
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

test('node.setStyle 写白名单键 → attrs 生效；undo 一步回退', async ({ page }) => {
  await boot(page)
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? [])[0]?.id ?? null
  })
  expect(target).toBeTruthy()

  const applied = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const r = sheet.executeCommand('node.setStyle', { nodeId: id, style: { fillColor: '#ff0000', shapeClass: 'ellipse' } })
    const st = (sheet.state._nodeMap?.get(id)?.attrs as any)?.style ?? {}
    return { r, fill: st?.fillColor, shape: st?.shapeClass }
  }, target!)
  expect((applied.r as any)?.success).toBe(true)
  expect(applied.fill).toBe('#ff0000')
  expect(applied.shape).toBe('ellipse')

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const after = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const st = (sheet.state._nodeMap?.get(id)?.attrs as any)?.style ?? {}
    return { fill: st?.fillColor ?? null, shape: st?.shapeClass ?? null }
  }, target!)
  expect(after.fill).toBeNull()
  expect(after.shape).toBeNull()
})

test('非白名单键被拒（命令 false，attrs 不脏）', async ({ page }) => {
  await boot(page)
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? [])[0]?.id ?? null
  })
  const res = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const r = sheet.executeCommand('node.setStyle', { nodeId: id, style: { title: 'HACKED', evilKey: 1 } })
    const attrs = sheet.state._nodeMap?.get(id)?.attrs as any
    const st = attrs?.style ?? {}
    return { r, title: String(attrs?.title ?? ''), evil: st?.evilKey ?? (attrs as any)?.evilKey ?? null }
  }, target!)
  expect((res.r as any)?.success).toBe(false)
  expect(res.title).not.toBe('HACKED')
  expect(res.evil).toBeNull()
})

test('样式面板：选中主题面板浮现，点填充色 chip → attrs 落地', async ({ page }) => {
  await boot(page)
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? [])[0]?.id ?? null
  })
  const panel = page.locator('#style-panel')
  await expect(panel).toBeHidden()

  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('selection.select', { nodeId: id })
  }, target!)
  await expect(panel).toBeVisible({ timeout: 3000 })

  await panel.locator('.style-chip[data-key="fillColor"][data-value="#f8cecc"]').click()
  await page.waitForTimeout(200)
  const fill = await page.evaluate((id) =>
    ((window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(id)?.attrs as any)?.style?.fillColor ?? null, target!)
  expect(fill).toBe('#f8cecc')
})

test('boundary 用户样式四键真实落地场景 + undo 回主题（大红砖防护保留）', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(500)
  const findShape = () => page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const root = (sheet as any)._docRootView?._element
    let found: any = null
    const w = (g: any, d: number) => {
      if (found || !g || d > 12) return
      const kids = g.list?.length ? g.list : g.children || []
      for (const c of kids) {
        if (String(c?.name ?? '').includes('boundary-shape')) { found = { fill: c.fill, stroke: c.stroke, sw: c.strokeWidth, dash: c.dashPattern }; return }
        w(c, d + 1)
      }
    }
    w(root, 0); return found
  })
  const initial = await findShape()
  expect(initial.fill).toBe('none') // 大红砖防护：无用户样式必须无填充
  await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    let bdId: string | null = null
    const walk = (n: any) => {
      if (bdId || !n) return
      for (const b of n.children?.boundary ?? []) { bdId = b.id; return }
      for (const c of n.children?.attached ?? []) walk(c)
    }
    walk(sheet.state.doc)
    sheet.executeCommand('node.setStyle', { nodeId: bdId, style: { borderColor: '#ff0000', fillColor: '#ffff00', borderPattern: 'dash', borderWidth: '2pt' } })
  })
  await expect.poll(async () => { const sh = await findShape(); return sh && `${sh.fill}|${sh.stroke}|${sh.sw}|${JSON.stringify(sh.dash)}` }, { timeout: 5000 }).toBe('#ffff00|#ff0000|2|[5,3]')
  await page.keyboard.press('Meta+z')
  await expect.poll(async () => { const sh = await findShape(); return sh && `${sh.fill}|${sh.stroke}` }, { timeout: 5000 }).toBe('none|#F9423A')
})
