/**
 * S6 概要主题可加子题行为锁：summary.add → 选中 summary → Tab 加子题挂 summary 下 + undo
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

test('概要主题可选中加子题（挂 summary.children.attached），undo 移除', async ({ page }) => {
  await boot(page)
  // 1) 造一个概要（覆盖某父下前两个子）
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any, parent: any) => {
      if (hit || !n) return
      const kids = n.children?.attached ?? []
      if (parent && kids.length >= 2) { hit = kids[0].id; return }
      for (const c of kids) walk(c, n)
    }
    walk(doc, null)
    return hit
  })
  expect(target).toBeTruthy()

  const added = await page.evaluate((pid) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const r = sheet.executeCommand('summary.add', { nodeId: pid, rangeStart: 0, rangeEnd: 1, label: '概要' })
    const parentId = sheet.state._parentMap?.get(pid)
    const parent = parentId ? sheet.state._nodeMap?.get(parentId) : null
    const summary = parent?.children?.summary?.[0]
    return { r, summaryId: summary?.id ?? null }
  }, target!)
  expect(added.summaryId, 'summary not created').toBeTruthy()

  // 2) 选中 summary → addChild
  const kid = await page.evaluate((sid) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: sid })
    const r = sheet.executeCommand('topic.addChild', { nodeId: sid, title: '概要子题' })
    const doc = sheet.state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === sid) { hit = (n.children?.attached ?? []).map((c: any) => String(c.attrs?.title ?? '')); return }
      for (const key of ['attached', 'summary', 'boundary', 'detached']) for (const c of n.children?.[key] ?? []) walk(c)
    }
    walk(doc)
    return { r, kids: hit }
  }, added.summaryId!)
  expect((kid.r as any)?.success, 'topic.addChild on summary failed').toBe(true)
  expect(kid.kids).toContain('概要子题')

  // 3) undo 一步移除子题（summary 还在）
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const after = await page.evaluate((sid) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    let kids: any = null, summaryGone = true
    const walk = (n: any) => {
      if (!n) return
      if (n.id === sid) { kids = (n.children?.attached ?? []).length; summaryGone = false; return }
      for (const key of ['attached', 'summary', 'boundary', 'detached']) for (const c of n.children?.[key] ?? []) walk(c)
    }
    walk(doc)
    return { kids, summaryGone }
  }, added.summaryId!)
  expect(after.summaryGone).toBe(false)
  expect(after.kids).toBe(0)
})
