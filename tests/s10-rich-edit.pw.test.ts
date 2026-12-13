/**
 * R2 编辑器内选区富文本行为锁：
 * 1) topic.edit 打开 → 富文本浮层可见且已应用旧样式（WYSIWYG 渲染）
 * 2) 编辑器内选区 → editor.applyStyle 上色 → Enter 提交写回 attributeTitle 两段
 * 3) 编辑中 Mod+B 快捷键 → 整题加粗（execCommand 链路）
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const firstTopic = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  return (doc.children?.attached ?? [])[0]?.id ?? null
})

const titleUnits = (page: Page, id: string) => page.evaluate((nid) => {
  const st = (window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs
  const at = st?.attributeTitle as Array<Record<string, unknown>> | undefined
  return (at ?? []).map(u => ({
    text: u.text,
    bold: u['fo:font-weight'] ?? null,
    color: u['fo:color'] ?? null,
  }))
}, id)

/** 选中主题并打开编辑器（命令入口，同双击同一条 openEdit 路径） */
async function openEditor(page: Page, id: string) {
  await page.evaluate((nid) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: nid })
    sheet.executeCommand('topic.edit')
  }, id)
  await page.waitForTimeout(300)
}

test('编辑浮层 WYSIWYG：旧富文本样式渲染进 contenteditable', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  // 先给第 1 字加红（整题级命令路）
  await page.evaluate((nid) => {
    ;(window as any).__tomind.workbook.getActiveSheet()
      .executeCommand('title.applyStyle', { nodeId: nid, range: [0, 1], style: { 'fo:color': '#ff0000' } })
  }, id!)
  await openEditor(page, id!)

  const overlay = page.locator('[data-tomind-rich-editing="1"]')
  await expect(overlay).toBeVisible({ timeout: 3000 })
  const spans = await overlay.locator('span').evaluateAll(
    els => els.map(el => ({ text: el.textContent, color: (el as HTMLElement).style.color })))
  expect(spans.length).toBeGreaterThanOrEqual(1)
  expect(spans[0].color).toBe('rgb(255, 0, 0)')

  // Esc 放弃 → 浮层收起、数据未变
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await expect(overlay).toHaveCount(0)
  const units = await titleUnits(page, id!)
  expect(units[0].color).toBe('#ff0000')
})

test('编辑器内选区上色 → Enter 提交写回 attributeTitle 分段', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  const plain = await page.evaluate((nid) =>
    String((window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs?.title ?? ''), id!)
  expect(plain.length).toBeGreaterThan(1)

  await openEditor(page, id!)
  // 编辑器内选前 1 字（真 Range，模拟选字）
  const selOk = await page.evaluate(() => {
    const el = document.querySelector('[data-tomind-rich-editing="1"]')
    const tn = el?.firstChild
    if (!tn || tn.nodeType !== 3) return false
    const r = document.createRange()
    r.setStart(tn, 0); r.setEnd(tn, 1)
    const sel = window.getSelection()
    sel?.removeAllRanges(); sel?.addRange(r)
    return true
  })
  expect(selOk).toBe(true)

  const applied = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('editor.applyStyle', { style: { 'fo:color': '#ff0000' } })
  })
  expect((applied as any)?.success).toBe(true)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  const units = await titleUnits(page, id!)
  expect(units.length).toBeGreaterThanOrEqual(2)
  expect(units[0].color).toBe('rgb(255, 0, 0)')
  expect(units[1].color).toBeNull()
  expect(units.map(u => u.text).join('')).toBe(plain)
})

test('编辑中 Mod+B → 整题加粗写回', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  await openEditor(page, id!)
  await page.keyboard.press('Meta+a') // 编辑器内全选
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  const units = await titleUnits(page, id!)
  expect(units.length).toBeGreaterThanOrEqual(1)
  expect(units.every(u => u.bold === 'bold')).toBe(true)
})

test('混排字号 → 布局盒同构响应（measureNodeTitle 富路径在 canvas 环境生效）', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  const before = await page.evaluate((nid) => {
    const n = (window as any).__tomind.layoutEngine.getLayoutResult().nodes.get(nid)
    return { w: n.width, h: n.height }
  }, id!)

  // 首字放大到 32px（整题级 applyStyle 命令路）
  await page.evaluate((nid) => {
    ;(window as any).__tomind.workbook.getActiveSheet()
      .executeCommand('title.applyStyle', { nodeId: nid, range: [0, 1], style: { 'fo:font-size': '32' } })
  }, id!)
  await page.waitForTimeout(400)

  const after = await page.evaluate((nid) => {
    const n = (window as any).__tomind.layoutEngine.getLayoutResult().nodes.get(nid)
    return { w: n.width, h: n.height }
  }, id!)
  // 混排行高大 = max(run fs)×1.34 → 32px 行高 42 > 基线行高；首字 32px 也拉宽
  expect(after.h).toBeGreaterThan(before.h)
  expect(after.w).toBeGreaterThan(before.w)

  // 单位数组回读：第一 unit 带 32 字号（富路径数据面）
  const units = await titleUnits(page, id!)
  void units
  const u0 = await page.evaluate((nid) => {
    const st = (window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs
    return (st?.attributeTitle as Array<Record<string, unknown>>)?.[0]?.['fo:font-size'] ?? null
  }, id!)
  expect(String(u0)).toBe('32')
})
