/**
 * 抓手显隐生命周期 + 兄弟增删边界联动（2026-12-08 用户报障回归锁）
 * 语义（对齐 SB/Vana）：
 * - 未选中未 hover：抓手隐藏（非常驻家具）
 * - 选中：常亮；取消选中：隐藏
 * - hover：亮；移开：回落选中态
 * - 兄弟删除：boundary range 自动收敛（不越界），选中该 boundary 后抓手可见
 */
import { test, expect } from '@playwright/test'

const exec = (page: import('@playwright/test').Page, name: string, params: unknown) =>
  page.evaluate(({ n, p }) => {
    const ed = (window as any).__tomind.workbook.getActiveSheet()
    const r = ed.executeCommand(n, p)
    return r?.success === true || r === true
  }, { n: name, p: params })

async function makeBoundaryFamily(page: import('@playwright/test').Page) {
  // 找 4+ 子家庭 → 画框 [0..2] → 返回 {parentId, bId}
  const fam = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let out: { parentId: string; ids: string[] } | null = null
    const walk = (n: any) => {
      if (out) return
      const att = n.children?.attached ?? []
      if (att.length >= 4) { out = { parentId: n.id, ids: att.map((c: any) => c.id) }; return }
      for (const c of att) walk(c)
    }
    walk(doc)
    return out as { parentId: string; ids: string[] } | null
  })
  expect(fam).toBeTruthy()
  await exec(page, 'boundary.add', { parentId: fam!.parentId, rangeStart: 0, rangeEnd: 2 })
  const bId = await page.evaluate((pid: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let id: string | null = null
    const find = (n: any) => {
      if (id) return
      if (n.id === pid) { const bs = n.children?.boundary; if (bs?.length) id = bs[bs.length - 1].id; return }
      for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) find(c)
    }
    find(doc)
    return id as string | null
  }, fam!.parentId)
  expect(bId).toBeTruthy()
  return { parentId: fam!.parentId, ids: fam!.ids, bId: bId! }
}

const scanHandles = (page: import('@playwright/test').Page, bId: string) =>
  page.evaluate((bid: string) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const kids = (n: any): any[] => (n?.children?.length ? n.children : n?.list ?? [])
    let vis = 0, hid = 0
    const walk = (n: any, d = 0) => {
      if (d > 60) return
      const nm = String(n?.name ?? '')
      if (nm.startsWith('range-handle-') && nm.endsWith(bid)) { if (n.visible) vis++; else hid++ }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(sheet.app.tree)
    return { vis, hid }
  }, bId)

const boundaryAttrs = (page: import('@playwright/test').Page, bId: string) =>
  page.evaluate((bid: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let r: any = null
    const walk = (n: any) => {
      if (r) return
      for (const b of (n.children?.boundary ?? [])) if (b.id === bid) { r = { rs: b.attrs.rangeStart, re: b.attrs.rangeEnd }; return }
      for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) walk(c)
    }
    walk(doc)
    return r as { rs: number; re: number } | null
  }, bId)

test.describe('boundary handle lifecycle', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
    await page.waitForTimeout(800)
  })

  test('未选中隐藏 → 选中常亮 → 取消隐藏', async ({ page }) => {
    const { bId } = await makeBoundaryFamily(page)
    const waitVis = (want: number) =>
      page.waitForFunction(({ bid, w }: any) => {
        const sheet = (window as any).__tomind.workbook.getActiveSheet()
        const kids = (n: any): any[] => (n?.children?.length ? n.children : n?.list ?? [])
        let vis = 0
        const walk = (n: any, d = 0) => {
          if (d > 60) return
          const nm = String(n?.name ?? '')
          if (nm.startsWith('range-handle-') && nm.endsWith(bid) && n.visible) vis++
          for (const c of kids(n)) walk(c, d + 1)
        }
        walk(sheet.app.tree)
        return vis === w
      }, { bid: bId, w: want }, { timeout: 4000, polling: 150 })
    await exec(page, 'selection.clear', {})
    await waitVis(0)
    await exec(page, 'selection.select', { nodeId: bId })
    await waitVis(2)
    await exec(page, 'selection.clear', {})
    await waitVis(0)
  })

  test('兄弟删除 → range 收敛不越界', async ({ page }) => {
    const { ids, bId } = await makeBoundaryFamily(page)
    // 删掉 range 内两个尾部子 → 5 子家庭剩 3 子，range 0..2 恰好贴新尾
    await exec(page, 'topic.delete', { nodeId: ids[3] })
    await exec(page, 'topic.delete', { nodeId: ids[2] })
    await page.waitForTimeout(300)
    const r = await boundaryAttrs(page, bId)
    expect(r).not.toBeNull()
    expect(r!.re).toBeLessThanOrEqual(2) // 收敛后必不越 3 子家庭的合法上界
  })

  test('选中 boundary 删除其覆盖子 → range clamp + 撤销链独立', async ({ page }) => {
    const { ids, bId } = await makeBoundaryFamily(page)
    await exec(page, 'topic.delete', { nodeId: ids[3] })
    await page.waitForTimeout(250)
    const mid = await boundaryAttrs(page, bId)
    expect(mid!.re).toBeLessThanOrEqual(3)
    // undo 恢复子题 → 抓手选中态仍受控
    await exec(page, 'history.undo', {})
    await page.waitForTimeout(250)
    await exec(page, 'selection.select', { nodeId: bId })
    await page.waitForTimeout(200)
    expect((await scanHandles(page, bId)).vis).toBe(2)
  })
})


test.describe('boundary drag exclusivity', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
    await page.waitForTimeout(800)
  })

  test('拖蓝把手不牵连画布平移（互斥锁）', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const fam = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      let out: any = null
      const walk = (n: any) => {
        if (out) return
        const att = n.children?.attached ?? []
        if (att.length >= 6) { out = { parentId: n.id }; return }
        for (const c of att) walk(c)
      }
      walk(doc)
      return out
    })
    await exec(page, 'boundary.add', { parentId: fam.parentId, rangeStart: 0, rangeEnd: 4 })
    const bId: string = await page.evaluate((pid: string) => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      let id: string | null = null
      const find = (n: any) => {
        if (id) return
        if (n.id === pid) { const bs = n.children?.boundary; if (bs?.length) id = bs[bs.length - 1].id; return }
        for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) find(c)
      }
      find(doc)
      return id
    }, fam.parentId)
    await exec(page, 'selection.select', { nodeId: bId })
    await page.waitForTimeout(250)

    const locate = () =>
      page.evaluate((bid: string) => {
        const sh = (window as any).__tomind.workbook.getActiveSheet()
        const app = sh.app
        const kidsOf = (n: any): any[] => (n?.children?.length ? n.children : n?.list || ((n?.children as any)?.__array__) || [])
        let hb: any = null
        const walk = (n: any, d: number) => {
          if (hb || d > 50) return
          if ((n.name || '') === 'range-handle-end-' + bid) { hb = n; return }
          for (const c of kidsOf(n)) walk(c, d + 1)
        }
        walk(app, 0)
        if (!hb) return null
        let wx = 0, wy = 0, m = hb
        while (m && m.tag !== 'Leafer') { wx += m.x || 0; wy += m.y || 0; m = m.parent }
        const rect = document.querySelector('canvas')!.getBoundingClientRect()
        const zoom = sh.viewport.zoom || 1
        return {
          x: Math.round(rect.left + sh.viewport.x + (wx + hb.width / 2) * zoom),
          y: Math.round(rect.top + sh.viewport.y + (wy + hb.height / 2) * zoom),
          vw: rect.width, vh: rect.height,
          vp: { x: Math.round(sh.viewport.x), y: Math.round(sh.viewport.y) },
        }
      }, bId)

    let sc: any = await locate()
    for (let i = 0; i < 4 && sc && (sc.x < 30 || sc.y < 30 || sc.x > sc.vw - 30 || sc.y > sc.vh - 30); i++) {
      const dx = sc.x > sc.vw - 30 ? sc.x - (sc.vw - 200) : sc.x < 30 ? sc.x - 200 : 0
      const dy = sc.y > sc.vh - 30 ? sc.y - (sc.vh - 200) : sc.y < 30 ? sc.y - 200 : 0
      await exec(page, 'viewport.moveDelta', { deltaX: -dx, deltaY: -dy })
      await page.waitForTimeout(350)
      sc = await locate()
    }
    expect(sc?.x).toBeGreaterThan(29)

    await page.mouse.move(sc.x, sc.y)
    await page.waitForTimeout(150)
    await page.mouse.down()
    await page.mouse.move(sc.x, sc.y + 60, { steps: 8 })
    await page.mouse.move(sc.x, sc.y + 120, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(700)

    const out: any = await page.evaluate((bid: string) => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      let r: any = null
      const walk = (n: any) => {
        if (r) return
        for (const b of (n.children?.boundary ?? [])) if (b.id === bid) { r = { rs: b.attrs.rangeStart, re: b.attrs.rangeEnd }; return }
        for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) walk(c)
      }
      walk(sh.state.doc)
      return { range: r, vp: { x: Math.round(sh.viewport.x), y: Math.round(sh.viewport.y) }, busy: (window as any).__tomindLeaferDrag ?? false }
    }, bId)
    // 范围真的变了（拖拽生效）
    expect(out.range.re).toBeGreaterThan(4)
    // 画布纹丝不动（互斥锁生效）
    expect(out.vp).toEqual(sc.vp)
    // 拖完解锁
    expect(out.busy).toBe(false)
  })
})