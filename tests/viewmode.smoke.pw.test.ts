/**
 * 浏览模式（toolbar.setMode）实弹锁：
 * edit 态 Tab 加题生效 → view 态 Tab 无效、右键节点无菜单、topic.edit 被拦 → 切回 edit 恢复
 */
import { test, expect } from '@playwright/test'

test('浏览模式闸门：编辑交互被 editable 统一拦截', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(300)

  // 与 editor.pw 键盘链路同款靶子：零子题节点
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const out: { id: string; kids: number }[] = []
    const walk = (n: any) => {
      if (n.type === 'topic') out.push({ id: n.id, kids: (n.children?.attached ?? []).length })
      for (const c of n.children?.attached ?? []) walk(c)
    }
    walk(doc)
    return out.find((n) => n.kids === 0) ?? out[out.length - 1]
  })

  const kidCount = (id: string) => page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === nid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return ((find(doc)?.children?.attached ?? []) as any[]).length
  }, id)
  const setMode = (mode: string) => page.evaluate((m) => {
    ;(window as any).__tomind.workbook.executeCommand('toolbar.setMode', { mode: m })
  }, mode)

  // ---- edit 基线：Tab 加题生效 ----
  await page.evaluate((sel) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.setSelection({ elements: [{ id: sel.id, type: 'topic' }] })
  }, target)
  await page.waitForTimeout(100)
  const base = await kidCount(target.id)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(250)
  expect(await kidCount(target.id)).toBe(base + 1)

  // ---- 切浏览：Tab 失效 ----
  await setMode('view')
  const before = await kidCount(target.id)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(250)
  expect(await kidCount(target.id)).toBe(before)

  // ---- 浏览态右键节点：贡献全被 mode 过滤 → 无菜单 ----
  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.executeCommand('contextMenu.show', { x: 300, y: 300, targetId: id })
  }, target.id)
  await page.waitForTimeout(150)
  expect(await page.locator('.tomind-context-menu').count()).toBe(0)

  // ---- 浏览态 topic.edit 被拦 ----
  const editOk = await page.evaluate(() =>
    (window as any).__tomind.workbook.executeCommand('topic.edit'))
  expect(editOk).toBe(false)

  // ---- 切回 edit：编辑命令恢复生效（键盘 Tab 焦点行为不作断言）----
  await setMode('edit')
  await page.waitForTimeout(100)
  const cmdOk = await page.evaluate((id) =>
    (window as any).__tomind.workbook.executeCommand('topic.addChild', { nodeId: id }), target.id)
  expect(cmdOk).toBe(true)
  await page.waitForTimeout(250)
  expect(await kidCount(target.id)).toBe(before + 1)
})
