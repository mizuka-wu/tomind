import { test, expect } from '@playwright/test'

// 编辑链路不变量：折叠/删除/undo/redo 后布局无坏盒、同层无重叠，
// 且每步操作必须真实生效（防命令通道静默 no-op 的假通过）。
test('编辑链路几何不变量', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
  await page.waitForTimeout(2000)

  const probe = () => page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const L = (sheet as any).layoutEngine.getLayoutResult()
    const doc = sheet.state.doc
    const problems: string[] = []
    let count = 0
    const walk = (n: any) => {
      count++
      for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    L.nodes.forEach((n: any, id: string) => {
      if (!Number.isFinite(n.x) || !Number.isFinite(n.width) || n.width <= 0 || n.height <= 0)
        problems.push(`坏盒 ${id.slice(0, 6)}`)
    })
    const byParent = new Map<string, any[]>()
    const walk2 = (n: any) => {
      const arr: any[] = []
      for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) { arr.push(c); walk2(c) }
      if (arr.length > 1) byParent.set(n.id, arr)
    }
    walk2(doc)
    byParent.forEach((sibs) => {
      const boxes = sibs.map((s: any) => L.nodes.get(s.id)).filter(Boolean)
      for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j]
          const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
          const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
          if (ox > 3 && oy > 3) problems.push(`重叠 ${sibs[i].attrs?.title?.slice(0, 8)}×${sibs[j].attrs?.title?.slice(0, 8)} ${Math.round(ox)}x${Math.round(oy)}`)
        }
    })
    return { count, layoutN: L.nodes.size, problems }
  })

  const bad: string[] = []
  const seen: string[] = []
  const log = async (label: string) => {
    const p = await probe()
    seen.push(`${label}:n=${p.count}/L=${p.layoutN}`)
    bad.push(...p.problems.map((x) => `[${label}] ${x}`))
    return p
  }
  const exec = (name: string, params: unknown = {}) => page.evaluate(({ name, params }) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const r = (sheet as any).executeCommand(name, params)
    return JSON.stringify(r).slice(0, 80)
  }, { name, params })

  const p0 = await log('初始')

  // 1) 折叠第一个主分支
  const firstId = await page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached[0].id)
  const r1 = await exec('collapse.toggle', { nodeId: firstId })
  await page.waitForTimeout(600)
  const p1 = await log('折叠后')
  if (p1.layoutN >= p0.layoutN) bad.push(`折叠未生效 layoutN ${p0.layoutN}->${p1.layoutN} r=${r1}`)

  // 2) 展开回来
  await exec('collapse.toggle', { nodeId: firstId })
  await page.waitForTimeout(600)
  const p2 = await log('展开后')
  if (p2.layoutN !== p0.layoutN) bad.push(`展开未还原 ${p0.layoutN}->${p2.layoutN}`)

  // 3) 删除孙节点 → layoutN 精确 -1
  const { victim, subtree } = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const v = doc.children.attached[1].children.attached[0]
    let sz = 0
    const w = (n: any) => { sz++; for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) w(c) }
    w(v)
    return { victim: v.id, subtree: sz }
  })
  const r3 = await exec('topic.delete', { nodeId: victim })
  await page.waitForTimeout(700)
  const p3 = await log('删除后')
  if (p3.layoutN !== p0.layoutN - subtree) bad.push(`删除后 layoutN ${p0.layoutN}->${p3.layoutN} 期望-${subtree} r=${r3}`)

  // 4) 撤销还原
  const r4 = await exec('history.undo')
  await page.waitForTimeout(700)
  const p4 = await log('撤销后')
  if (p4.layoutN !== p0.layoutN || p4.count !== p0.count) bad.push(`撤销未还原 n=${p4.count}/L=${p4.layoutN} r=${r4}`)

  // 5) redo 再删一次
  const r5 = await exec('history.redo')
  await page.waitForTimeout(700)
  const p5 = await log('重做后')
  if (p5.layoutN !== p0.layoutN - subtree) bad.push(`重做未生效 ${p0.layoutN}->${p5.layoutN} r=${r5}`)
  await exec('history.undo')
  await page.waitForTimeout(500)
  await log('终态')

  console.log('SEQ:', seen.join(' | '))
  expect(bad, bad.join('\n')).toEqual([])
})
