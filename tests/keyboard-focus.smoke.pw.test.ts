/**
 * Esc-失焦事故回归锁（2026-12-09 用户报障）：
 * Esc 清选区后焦点掉 body → 方向键/Tab/Enter 全失联。
 * 修：①空选区导航键回选根 ②Tab/Enter 空选区先锚根 ③Esc 后焦点按回画布锚。
 */
import { test, expect } from '@playwright/test'

const selCount = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const sh = (window as any).__tomind.workbook.getActiveSheet()
    return (sh.state.selection?.elements ?? []).length
  })

async function rootScreenPoint(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const layout =
      (sheet as any).layoutEngine?.getLayoutResult?.() ??
      (window as any).__tomind.workbook.layoutEngine?.getLayoutResult?.()
    const box = layout!.nodes.get(sheet.state.doc.id)
    const t = sheet.app.tree
    const rect = document.querySelector('canvas')!.getBoundingClientRect()
    return {
      x: Math.round(rect.left + t.x + (box.x + box.width / 2) * t.scaleX),
      y: Math.round(rect.top + t.y + (box.y + box.height / 2) * t.scaleY),
    }
  })
}

test.describe('keyboard focus resilience', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
    // 冷启动 demo.xmind 异步加载后 viewport 归位有二次布局刷新，未稳就
    // click=点位基于中间态空挥（sel=0 flaky）——等 world 盒两次同值
    await page.waitForFunction(() => {
      const w = (window as any).__tomind?.workbook
      if (!w) return false
      const sheet = w.getActiveSheet()
      const doc = sheet?.state?.doc
      if (!doc) return false
      // 载入完成前初始空态两采样也同值——先见足量布局节点
      const min = (window as any).__minNodes ?? 2
      if ((sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < min) return false
      const b = sheet.getWorldBounds(doc.id)
      if (!b || !Number.isFinite(b.y)) return false
      // world 盒连续三采样同值才放行（二次刷新窗口 300ms 级）
      const key = `${Math.round(b.x)}:${Math.round(b.y)}`
      const st = (window as any).__layoutStable as { key: string; n: number } | undefined
      if (st && st.key === key) { st.n += 1; return st.n >= 2 }
      ;(window as any).__layoutStable = { key, n: 0 }
      return false
    }, undefined, { timeout: 20_000, polling: 300 })
    await page.waitForTimeout(300)
  })

  test('Esc 后 Tab 仍能加子题（焦点回锚 + 空选区兜底）', async ({ page }) => {
    const pt = await rootScreenPoint(page)
    await page.mouse.click(pt.x, pt.y)
    await page.waitForTimeout(200)
    expect(await selCount(page)).toBe(1)

    await page.keyboard.press('Tab')
    await page.waitForTimeout(250)
    const afterFirstTab = await selCount(page)
    expect(afterFirstTab).toBe(1)

    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    expect(await selCount(page)).toBe(0)
    // Esc 后焦点驻留画布锚（非 body）
    const ae = await page.evaluate(() => document.activeElement?.tagName)
    expect(ae).not.toBe('BODY')

    // 无选区直接 Tab —— 一步即达：锚根 + 加子题
    await page.keyboard.press('Tab')
    await page.waitForTimeout(300)
    expect(await selCount(page)).toBe(1)
    const childCount = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return (sh.state.doc.children?.attached ?? []).length
    })
    expect(childCount).toBeGreaterThanOrEqual(3) // 初始≥2 + 新题
  })

  test('Esc 后方向键回选根，再走位连续导航', async ({ page }) => {
    const pt = await rootScreenPoint(page)
    await page.mouse.click(pt.x, pt.y)
    await page.waitForTimeout(200)
    await page.keyboard.press('Tab')
    await page.waitForTimeout(250)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    expect(await selCount(page)).toBe(0)

    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(250)
    expect(await selCount(page)).toBe(1) // 兜底=根被选中
    await page.keyboard.press('ArrowRight')
    await page.waitForTimeout(250)
    expect(await selCount(page)).toBe(1) // 根→首子
    const ids = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      const root = sh.state.doc
      const sel = (sh.state.selection?.elements ?? [])[0]?.id
      return { sel, firstChild: root.children?.attached?.[0]?.id }
    })
    expect(ids.sel).toBe(ids.firstChild)
  })
})
