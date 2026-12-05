/**
 * S2 范围把手拖拽锁：外框 end 把手向下拖过兄弟主题 → boundary.updateRange
 * （model rangeEnd 增长，undo 一步还原）
 */
import { test, expect } from '@playwright/test'

const exec = (page: import('@playwright/test').Page, name: string, params: unknown) =>
  page.evaluate(({ n, p }) => {
    const ed = (window as any).__tomind.workbook.getActiveSheet()
    const r = ed.executeCommand(n, p)
    return r?.success === true || r === true
  }, { n: name, p: params })

/** 找目标外框（rangeEnd===0 新加框）的 end 把手与兄弟几何（canvas 坐标，zoom=1 前提） */
async function probeHandles(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const app = sheet.app
    const kids = (n: any): any[] => (n?.children?.length ? n.children : n?.list ?? [])
    const acc = (n: any) => {
      let x = 0, y = 0
      let m = n
      while (m) { x += m.x ?? 0; y += m.y ?? 0; m = m.parent }
      return { x, y }
    }

    // doc 全槽扫 boundary，选 rangeEnd===0 的（测试新加的 [0..0]）
    const doc = sheet.state.doc
    const allBd: { node: any; parent: any }[] = []
    const findBd = (n: any, p: any) => {
      if (n.type === 'boundary') allBd.push({ node: n, parent: p })
      for (const slot of Object.values(n.children ?? {})) {
        for (const c of slot as any[]) findBd(c, n)
      }
    }
    findBd(doc, null)
    const target = allBd.find((b) => b.node.attrs?.rangeEnd === 0) ?? allBd[allBd.length - 1]
    if (!target) return { err: 'no boundary in doc' }
    const bd = target.node
    const parent = target.parent

    const layout = sheet.layoutEngine?.getLayoutResult?.() ?? app.layoutEngine?.getLayoutResult?.()
    const siblings = (parent?.children?.attached ?? []).map((c: any) => {
      const nl = layout?.nodes?.get(c.id)
      return nl ? { id: c.id, y: nl.y, height: nl.height, centerY: nl.y + nl.height / 2 } : null
    }).filter(Boolean)

    let endBar: any = null
    let startBar: any = null
    const walk = (n: any, d = 0) => {
      if (d > 60) return
      const nm = String(n?.name ?? '')
      if (nm === `range-handle-end-${bd.id}`) endBar = n
      if (nm === `range-handle-start-${bd.id}`) startBar = n
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    if (!endBar) return { err: `no end handle for ${bd.id}` }

    const eb = acc(endBar)
    const sb = startBar ? acc(startBar) : null
    // 移树进视口（zoom=1 假设）
    let ex = eb.x + 10, ey = eb.y + 3
    let dx = 0, dy = 0
    const pad = 140
    const vw = app.config?.width ?? 1280, vh = app.config?.height ?? 720
    if (ey < pad || ey > vh - pad || ex < pad || ex > vw - pad) {
      const t: any = app.tree
      dx = pad - (ex - (t.x ?? 0))
      dy = pad - (ey - (t.y ?? 0))
      t.x += dx
      t.y += dy
      ex = pad; ey = pad
      t.__updateRenderBounds?.()
    }

    // 兄弟 centerY 用场景标题元素的画布坐标（acc 法实测可靠，移树后现算）
    const centers: number[] = []
    for (const s of siblings) {
      let elHit: any = null
      const walk2 = (n: any, d = 0) => {
        if (elHit || d > 60) return
        if (String(n?.name ?? '') === `topic-title:${s.id}`) { elHit = n; return }
        for (const c of kids(n)) walk2(c, d + 1)
      }
      walk2(app.tree)
      if (elHit) centers.push(acc(elHit).y + 18)
    }
    return {
      bdId: bd.id,
      rangeStart: bd.attrs?.rangeStart ?? null,
      rangeEnd: bd.attrs?.rangeEnd ?? null,
      siblingCenters: centers,
      endBar: { x: ex, y: ey },
      startBar: sb ? { x: sb.x + 10 + dx, y: sb.y + 3 + dy } : null,
    }
  })
}

const findBdById = (page: import('@playwright/test').Page, id: string) =>
  page.evaluate((bid: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let bd: any = null
    const find = (n: any) => {
      if (bd) return
      if (n.id === bid) { bd = n; return }
      for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) find(c)
    }
    find(doc)
    return { start: bd?.attrs?.rangeStart ?? null, end: bd?.attrs?.rangeEnd ?? null }
  }, id)

test('外框 end 把手下拖 → rangeEnd 增长；undo 一步还原', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(800)

  // 准备：找一个无子叶子（小竖排 subtree 稳定），补 3 子题，括 [0..0]
  const leafId = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let leaf: any = null
    const walk = (n: any) => {
      if (leaf) return
      const att = n.children?.attached ?? []
      if (n.type === 'topic' && att.length === 0) { leaf = n; return }
      for (const c of att) walk(c)
    }
    walk(doc)
    return leaf?.id ?? null
  })
  expect(leafId).toBeTruthy()
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '拖范围A' })
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '拖范围B' })
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '拖范围C' })
  const added = await exec(page, 'boundary.add', { parentId: leafId, rangeStart: 0, rangeEnd: 0 })
  expect(added).toBeTruthy()
  await page.waitForTimeout(900) // layout 重排 + 把手渲染

  const probe = await probeHandles(page)
  console.log('probe:', JSON.stringify(probe))
  expect((probe as any).err).toBeUndefined()
  expect((probe as any).rangeEnd).toBe(0)
  const siblingCenters: number[] = (probe as any).siblingCenters
  expect(siblingCenters.length).toBe(3)

  // 触发拖拽：leafer 原生手势层由库保证，此处锁核心链
  // drag.start → 位移（越过 B/C 行）→ drag.end → onCommit → boundary.updateRange
  const committed = await page.evaluate((bdId: string) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const app = sheet.app
    let bar: any = null
    const walk = (n: any, d = 0) => {
      if (bar || d > 60) return
      if (String(n?.name ?? '') === `range-handle-end-${bdId}`) { bar = n; return }
      for (const c of (n?.children?.length ? n.children : n?.list ?? [])) walk(c, d + 1)
    }
    walk(app.tree)
    if (!bar) return { err: 'no end bar' }
    bar.emit('drag.start')
    bar.y += 400 // 子树可能有 scale，大步越过下方两行
    bar.emit('drag')
    bar.emit('drag.end')
    return { ok: true }
  }, (probe as any).bdId)
  expect((committed as any).ok).toBe(true)
  await page.waitForTimeout(500)

  const after = await findBdById(page, (probe as any).bdId)
  expect(after.end).toBe(2)

  // undo 一步还原
  await exec(page, 'history.undo', {})
  await page.waitForTimeout(400)
  const undone = await findBdById(page, (probe as any).bdId)
  expect(undone.end).toBe(0)
})
