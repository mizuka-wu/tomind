import { test, expect } from '@playwright/test'

// 复制粘贴/剪切 + 跨 sheet 回归：粘贴增量精确、cut+paste 计数闭环、undo 还原、
// 跨 sheet 数据隔离与几何不变量（背景：copy-paste 曾有 insertNode 返回值丢弃 /
// cut 调不存在命令 两枚"从未工作"级 bug，2026-12-08）
test('剪贴板与跨sheet不变量', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
  await page.waitForTimeout(2000)

  const probe = () => page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const L = (sheet as any).layoutEngine.getLayoutResult()
    const doc = sheet.state.doc
    const problems: string[] = []
    let count = 0
    const ids = new Set<string>()
    const walk = (n: any) => {
      count++
      if (ids.has(n.id)) problems.push(`id 重复 ${n.id.slice(0, 6)}`)
      ids.add(n.id)
      for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    L.nodes.forEach((n: any, id: string) => {
      if (!Number.isFinite(n.x) || !Number.isFinite(n.width) || n.width <= 0 || n.height <= 0) problems.push(`坏盒 ${id.slice(0, 6)}`)
    })
    return { count, layoutN: L.nodes.size, problems }
  })

  const exec = (name: string, params: unknown = {}) => page.evaluate(({ name, params }) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return JSON.stringify((sheet as any).executeCommand(name, params) ?? null).slice(0, 60)
  }, { name, params })

  const bad: string[] = []
  const note = async (label: string) => {
    const p = await probe()
    bad.push(...p.problems.map((x) => `[${label}] ${x}`))
    console.log(`STEP[${label}] n=${p.count} L=${p.layoutN} bad=${p.problems.length}`)
    return p
  }

  const p0 = await note('初始')

  // 1) 复制 attached[0] 子树 → 粘贴到 attached[1] 下
  const sub = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const t = sheet.state.doc.children.attached[0]
    let sz = 0
    const w = (n: any) => { sz++; for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) w(c) }
    w(t)
    // 选中源节点（copy 无参走选区）
    sheet.setSelection({ elements: [{ id: t.id, type: 'topic' }] } as never)
    return { id: t.id, size: sz, target: sheet.state.doc.children.attached[1].id }
  })
  console.log('SRC size=', sub.size)
  let r = await exec('clipboard.copy')
  console.log('COPY-R:', r)
  const selNow: string = await page.evaluate(() => JSON.stringify((window as any).__tomind.workbook.getActiveSheet().state.selection).slice(0, 120))
  console.log('SEL:', selNow)
  r = await exec('clipboard.paste', { nodeId: sub.target })
  console.log('PASTE-R:', r)
  await page.waitForTimeout(800)
  const p1 = await note('粘贴后')
  if (p1.count !== p0.count + sub.size) bad.push(`粘贴增量错 ${p0.count}->${p1.count} 期望+${sub.size} r=${r}`)

  // 2) 撤销粘贴
  r = await exec('history.undo')
  await page.waitForTimeout(800)
  const p2 = await note('撤销粘贴')
  if (p2.count !== p0.count) bad.push(`撤销粘贴未还原 ${p2.count}`)

  // 3) 剪切→计数减→粘贴还原（粘贴位置=撤销位可能不同，只测计数闭环）
  const cutTarget = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const v = doc.children.attached[1].children.attached[1] ?? doc.children.attached[1].children.attached[0]
    let sz = 0
    const w = (n: any) => { sz++; for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) w(c) }
    w(v)
    const sheet2 = (window as any).__tomind.workbook.getActiveSheet()
    sheet2.setSelection({ elements: [{ id: v.id, type: 'topic' }] } as never)
    void 0
    return { id: v.id, size: sz, back: doc.children.attached[2].id }
  })
  const cutR = await exec('clipboard.cut')
  console.log('CUT-R:', cutR, 'target=', JSON.stringify(cutTarget))
  await page.waitForTimeout(600)
  const p3 = await note('剪切后')
  if (p3.count !== p0.count - cutTarget.size) bad.push(`剪切减量错 ${p0.count}->${p3.count} -${cutTarget.size}`)
  await exec('clipboard.paste', { nodeId: cutTarget.back })
  await page.waitForTimeout(700)
  const p4 = await note('剪贴还原')
  if (p4.count !== p0.count) bad.push(`cut+paste 未闭环 ${p4.count}`)
  await exec('history.undo')
  await exec('history.undo')
  await page.waitForTimeout(700)
  const p5 = await note('双撤销')
  if (p5.count !== p0.count) bad.push(`双撤销后 ${p5.count} 期望 ${p0.count}`)

  // 4) 跨 sheet：新建 → 编辑 → 切回 → 双 sheet 各自数据在
  r = await exec('sheet.add')
  await page.waitForTimeout(900)
  const s1 = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return { title: sheet.state.doc.title ?? sheet.state.doc.attrs?.title, n: (() => { let c = 0; const w = (n: any) => { c++; for (const k of ['attached', 'detached']) for (const x of (n.children?.[k] ?? [])) w(x) }; w(sheet.state.doc); return c })() }
  })
  console.log('SHEET2:', JSON.stringify(s1), 'r=', r)
  await note('新sheet几何')
  void 0
  const s2root: string = await page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.id)
  await exec('topic.addChild', { nodeId: s2root, title: 'sheet2编辑验证' })
  await page.waitForTimeout(600)
  await exec('sheet.prev')
  await page.waitForTimeout(900)
  const s0 = await note('切回sheet1')
  if (s0.count !== p0.count) bad.push(`切回后 sheet1 节点数 ${s0.count} 期望 ${p0.count}`)
  await exec('sheet.next')
  await page.waitForTimeout(800)
  const s2 = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    let found = false
    const w = (n: any) => { if (n.attrs?.title === 'sheet2编辑验证') found = true; for (const k of ['attached', 'detached']) for (const x of (n.children?.[k] ?? [])) w(x) }
    w(sheet.state.doc)
    return found
  })
  if (!s2) bad.push('sheet2 编辑内容切走后丢失')
  console.log('SHEET2-PERSIST:', s2)

  console.log('BAD TOTAL:', bad.length, JSON.stringify(bad.slice(0, 6)))
  expect(bad.slice(0, 8), bad.join('\n')).toEqual([])
})
