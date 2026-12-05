/**
 * S5 多主题加外框行为锁：
 * 1) 同父多选三兄弟 → 一个 boundary，range = min..max
 * 2) 跨父多选 → 按父分框；undo 一步全撤
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const countBoundaries = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  let c = 0
  const walk = (n: any) => {
    if (!n) return
    if (n.type === 'boundary') c++
    const slot = n?.children
    for (const key of ['attached', 'boundary', 'summary', 'detached']) for (const x of slot?.[key] ?? []) walk(x)
  }
  walk(doc)
  return c
})

test('同父三兄弟多选 → 一个 boundary 且 range 覆盖 min..max；undo 一步', async ({ page }) => {
  await boot(page)
  const pick = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    // 找一个 attached>=3 且自身有父的主题（避开中心主题约束）
    let hit: any = null
    const walk = (n: any, parent: any) => {
      if (hit || !n) return
      const kids = n.children?.attached ?? []
      if (parent && kids.length >= 3) { hit = { parentId: n.id, ids: kids.slice(0, 3).map((k: any) => k.id) }; return }
      for (const c of kids) walk(c, n)
    }
    walk(doc, null)
    return hit
  })
  expect(pick).not.toBeNull()
  const b0 = await countBoundaries(page)

  const applied = await page.evaluate((p) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('boundary.add', { nodeIds: p.ids })
  }, pick!)
  expect((applied as any)?.success).toBe(true)
  await page.waitForTimeout(200)

  expect(await countBoundaries(page)).toBe(b0 + 1)
  const bAttrs = await page.evaluate((pid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      for (const b of n.children?.boundary ?? []) if (n.id === pid) { hit = b.attrs; return }
      for (const c of n.children?.attached ?? []) walk(c)
    }
    walk(doc)
    return hit ? { rangeStart: hit.rangeStart, rangeEnd: hit.rangeEnd } : null
  }, pick!.parentId)
  expect(bAttrs).not.toBeNull()
  expect(bAttrs!.rangeStart).toBe(0)
  expect(bAttrs!.rangeEnd).toBe(2)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await countBoundaries(page)).toBe(b0)
})

test('跨父多选 → 按父分框（两个 boundary）；undo 一步全撤', async ({ page }) => {
  await boot(page)
  const pick = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    // 取两个不同的一级分支，各取其第一个子题（不同父）
    const branches = (doc.children?.attached ?? []).filter((c: any) => (c.children?.attached ?? []).length >= 1)
    if (branches.length < 2) return null
    return {
      ids: [branches[0].children.attached[0].id, branches[1].children.attached[0].id],
      parentIds: [branches[0].id, branches[1].id],
    }
  })
  expect(pick).not.toBeNull()
  const b0 = await countBoundaries(page)

  const applied = await page.evaluate((p) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('boundary.add', { nodeIds: p.ids })
  }, pick!)
  expect((applied as any)?.success).toBe(true)
  await page.waitForTimeout(200)

  expect(await countBoundaries(page)).toBe(b0 + 2)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await countBoundaries(page)).toBe(b0)
})
