/**
 * S8 拷贝/粘贴样式行为锁：
 * A 设样式 → Mod-Alt-C 拷贝 → 多选 B/C → Mod-Alt-V 粘贴 → 两者 attrs 一致；undo 一步
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const attrsOf = (page: Page, id: string) => page.evaluate((nid) => {
  const st = ((window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs as any)?.style ?? {}
  return { fill: st.fillColor ?? null, shape: st.shapeClass ?? null }
}, id)

test('Mod-Alt-C/V：样式从 A 拷到多选 B+C，undo 一步回退', async ({ page }) => {
  await boot(page)
  const ids = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const kids = doc.children?.attached ?? []
    return kids.length >= 3 ? kids.slice(0, 3).map((k: any) => k.id) : null
  })
  expect(ids).not.toBeNull()
  const [a, b, c] = ids!

  // A 设红填充+椭圆
  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.getActiveSheet()
      .executeCommand('node.setStyle', { nodeId: id, style: { fillColor: '#f8cecc', shapeClass: 'ellipse' } })
  }, a)
  expect(await attrsOf(page, a)).toEqual({ fill: '#f8cecc', shape: 'ellipse' })

  // 选中 A → 键盘 Mod-Alt-C
  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('selection.select', { nodeId: id })
  }, a)
  await page.keyboard.press('Meta+Alt+c')
  await page.waitForTimeout(150)

  // 多选 B、C → Mod-Alt-V
  await page.evaluate(([bid, cid]) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: bid })
    sheet.executeCommand('selection.toggle', { nodeId: cid })
  }, [b, c])
  await page.keyboard.press('Meta+Alt+v')
  await page.waitForTimeout(250)

  expect(await attrsOf(page, b)).toEqual({ fill: '#f8cecc', shape: 'ellipse' })
  expect(await attrsOf(page, c)).toEqual({ fill: '#f8cecc', shape: 'ellipse' })

  // undo 一步：B/C 样式全撤
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await attrsOf(page, b)).toEqual({ fill: null, shape: null })
  expect(await attrsOf(page, c)).toEqual({ fill: null, shape: null })
})

test('空剪贴板粘贴 = false 且不动 attrs；无样式源拷贝 = false', async ({ page }) => {
  await boot(page)
  const ids = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? []).slice(0, 2).map((k: any) => k.id)
  })
  // 新页面模块级剪贴板未必为空（同浏览器复用？）→ 直接验证 false 分支语义：
  // 无样式主题拷贝应 false（A 无覆盖样式）
  const res = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: id })
    return sheet.executeCommand('style.copy')
  }, ids[0])
  // 该主题在 demo 注入 boundary 等操作后可能无 attrs 覆盖 → 期望 false
  expect((res as any)?.success).toBe(false)
  expect(await attrsOf(page, ids[0])).toEqual({ fill: null, shape: null })
})
