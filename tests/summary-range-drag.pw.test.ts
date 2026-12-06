/**
 * S2b 概要范围把手拖拽锁：summary end 把手下拖越过兄弟 → summary.updateRange
 * （model rangeEnd 增长，undo 一步还原）。移植自 range-drag.pw.test.ts 外框锁。
 */
import { test, expect } from '@playwright/test'

const exec = (page: import('@playwright/test').Page, name: string, params: unknown) =>
  page.evaluate(({ n, p }) => {
    const ed = (window as any).__tomind.workbook.getActiveSheet()
    const r = ed.executeCommand(n, p)
    return r?.success === true || r === true
  }, { n: name, p: params })

async function probeSummaryHandles(page: import('@playwright/test').Page) {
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

    const doc = sheet.state.doc
    const allSum: { node: any; parent: any }[] = []
    const findSum = (n: any, p: any) => {
      if (n.type === 'summary') allSum.push({ node: n, parent: p })
      for (const slot of Object.values(n.children ?? {})) {
        for (const c of slot as any[]) findSum(c, n)
      }
    }
    findSum(doc, null)
    const target = allSum.find((s) => s.node.attrs?.rangeEnd === 0) ?? allSum[allSum.length - 1]
    if (!target) return { err: 'no summary in doc' }
    const sm = target.node

    let endBar: any = null
    const walk = (n: any, d = 0) => {
      if (endBar || d > 60) return
      if (String(n?.name ?? '') === `range-handle-end-${sm.id}`) { endBar = n; return }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    if (!endBar) return { err: `no end handle for ${sm.id}` }

    const eb = acc(endBar)
    return { smId: sm.id, rangeEnd: sm.attrs?.rangeEnd ?? null, endBar: { x: eb.x + 10, y: eb.y + 3 } }
  })
}

const findSummaryById = (page: import('@playwright/test').Page, id: string) =>
  page.evaluate((sid: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let sm: any = null
    const find = (n: any) => {
      if (sm) return
      if (n.id === sid) { sm = n; return }
      for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) find(c)
    }
    find(doc)
    return { start: sm?.attrs?.rangeStart ?? null, end: sm?.attrs?.rangeEnd ?? null }
  }, id)

test('概要 end 把手下拖 → rangeEnd 增长；undo 一步还原', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(800)

  // 准备：找一个无子叶子，补 3 子题，概要括 [0..0]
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
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '概要范围A' })
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '概要范围B' })
  await exec(page, 'topic.addChild', { nodeId: leafId, title: '概要范围C' })
  // summary.add 语义：nodeId=被括主题（内部 findParent 挂其父）——传 childA 才括 leaf 的 [0..0]
  const childA = await page.evaluate((lid: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let parent: any = null
    const walk = (n: any) => {
      if (parent) return
      if (n.id === lid) { parent = n; return }
      for (const slot of Object.values(n.children ?? {})) for (const c of slot as any[]) walk(c)
    }
    walk(doc)
    return parent?.children?.attached?.[0]?.id ?? null
  }, leafId)
  expect(childA).toBeTruthy()
  const added = await exec(page, 'summary.add', { nodeId: childA, rangeStart: 0, rangeEnd: 0, label: '括一下' })
  expect(added).toBeTruthy()
  await page.waitForTimeout(900) // layout 重排 + 把手渲染

  const probe = await probeSummaryHandles(page)
  console.log('probe:', JSON.stringify(probe))
  expect((probe as any).err).toBeUndefined()
  expect((probe as any).rangeEnd).toBe(0)

  // 拖拽提交链：drag.start → 位移越两行 → drag.end → summary:updateRange → 命令
  const committed = await page.evaluate((sid: string) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const app = sheet.app
    let bar: any = null
    const walk = (n: any, d = 0) => {
      if (bar || d > 60) return
      if (String(n?.name ?? '') === `range-handle-end-${sid}`) { bar = n; return }
      for (const c of (n?.children?.length ? n.children : n?.list ?? [])) walk(c, d + 1)
    }
    walk(app.tree)
    if (!bar) return { err: 'no end bar' }
    bar.emit('drag.start')
    bar.y += 400
    bar.emit('drag')
    bar.emit('drag.end')
    return { ok: true }
  }, (probe as any).smId)
  expect((committed as any).ok).toBe(true)
  await page.waitForTimeout(500)

  const after = await findSummaryById(page, (probe as any).smId)
  expect(after.end).toBe(2)

  await exec(page, 'history.undo', {})
  await page.waitForTimeout(400)
  const undone = await findSummaryById(page, (probe as any).smId)
  expect(undone.end).toBe(0)
})
