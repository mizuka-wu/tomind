import { test, expect } from '@playwright/test'

/**
 * attached 拖拽结构移动（对拍 Vana/Xmind：拖到目标主题上=挂为其子）：
 * 松手命中附树目标盒 → Remove+Insert 单事务（undo 一步回原父原位）；
 * 命中禁地（自身子树/空区）=回位不落库。
 */

async function load(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  // 直连 vite dev（file://dist 有绝对 /assets 路径坑，加载源成谜——统一走5199）
  await page.goto('http://localhost:5199/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
  const setRes = await page.evaluate(async () => {
    const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
    const tools = await Promise.resolve(mc.getTools?.() ?? [])
    const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
    if (!tool) return { success: false, error: 'no-set-doc' }
    const res = await mc.executeTool(tool, {
      tree: {
        title: 'ROOT',
        children: [
          { title: 'AAA topic' },
          { title: 'BBB topic', children: [{ title: 'B1 topic' }] },
        ],
      },
    })
    const out = res?.content?.find?.((c: any) => c.type === 'result')?.result?.value ?? res
    return typeof out === 'string' ? JSON.parse(out) : out
  })
  expect(setRes.success, `set_doc fixture: ${setRes.error ?? 'ok'}`).toBe(true)
  // 布局稳定判定：set_doc 后 view 重建+viewport 归位有二次刷新，未稳就取
  // scene 坐标会基于中间态（实测差 34px=拖拽命中飘出目标盒）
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
  await page.waitForTimeout(200)
}

interface Sc {
  ax: number; ay: number
  bx: number; by: number
  ids: Record<string, string>
}

async function scene(page: import('@playwright/test').Page): Promise<Sc | null> {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    const vp = sheet.viewport
    // 盒源=layout（getWorldBounds 对有子树主题是 subtree 合并盒，不可作
    // 点击基准；layout 盒全节点同准且与 drag 命中判定同空间）
    const layout = sheet.layoutEngine.getLayoutResult()
    const scr = (id: string) => {
      const b = layout.nodes.get(id)
      return b && Number.isFinite(b.x) ? { sx: vp.x + (b.x + b.width / 2) * vp.zoom, sy: vp.y + (b.y + b.height / 2) * vp.zoom } : null
    }
    const att = doc.children?.attached ?? []
    const aaa = att.find((c: any) => c.attrs.title === 'AAA topic')
    const bbb = att.find((c: any) => c.attrs.title === 'BBB topic')
    if (!aaa || !bbb) return null
    const a = scr(aaa.id); const b = scr(bbb.id)
    if (!a || !b) return null
    return { ax: a.sx, ay: a.sy, bx: b.sx, by: b.sy,
      ids: { root: String(doc.id), aaa: String(aaa.id), bbb: String(bbb.id) } }
  })
}

const treeShape = () => {
  const sheet = (window as any).__tomind.workbook.getActiveSheet()
  const doc = sheet.state.doc
  const shape = (n: any): any => ({ id: String(n.id).slice(0, 8), t: n.attrs?.title, kids: (n.children?.attached ?? []).map(shape) })
  return shape(doc)
}

test.describe('attached 拖拽结构移动', () => {
  test('拖到目标主题上=挂为其子；undo 一步回原父', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Sc

    await page.mouse.move(sc.ax, sc.ay)
    await page.mouse.down()
    await page.mouse.move((sc.ax + sc.bx) / 2, (sc.ay + sc.by) / 2, { steps: 10 })
    await page.mouse.move(sc.bx, sc.by, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(300)

    const after = await page.evaluate(treeShape)
    // AAA 成为 BBB 的子（BBB 原有 B1，AAA 追加末位）
    const bbbNode = after.kids.find((k: any) => k.t === 'BBB topic')
    expect(bbbNode.kids.map((k: any) => k.t)).toEqual(['B1 topic', 'AAA topic'])
    expect(after.kids.map((k: any) => k.t)).toEqual(['BBB topic'])

    // undo 一步：AAA 回 root 首位（原索引 0）。注意曾坑：祖先 group 冒泡
    // 重复 dragStart 让 root 建幽灵会话→松手多发 UpdateNodeStep 入栈，
    // undo 一步撤幽灵（已修：drag.start 按 target 归属过滤）
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    const undone = await page.evaluate(treeShape)
    expect(undone.kids.map((k: any) => k.t)).toEqual(['AAA topic', 'BBB topic'])
    const bbb2 = undone.kids.find((k: any) => k.t === 'BBB topic')
    expect(bbb2.kids.map((k: any) => k.t)).toEqual(['B1 topic'])
  })

  test('拖到兄弟缝隙=插到该位（非末位追加）；undo 回原', async ({ page }) => {
    await load(page)
    // 换 3 子 fixture：root[A,B,C]
    await page.evaluate(async () => {
      const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
      const tools = await Promise.resolve(mc.getTools?.() ?? [])
      const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
      await mc.executeTool(tool, { tree: { title: 'ROOT', children: [{ title: 'AAA' }, { title: 'BBB' }, { title: 'CCC' }] } })
    })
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
    await page.waitForTimeout(200)
    const pts = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const [a, b, c] = doc.children.attached
      const la = L.nodes.get(String(a.id)); const lc = L.nodes.get(String(c.id))
      const scr = (x: number, y: number) => ({ x: vp.x + x * vp.zoom, y: vp.y + y * vp.zoom })
      // 缝=A 下缘与 B 上缘的中线；起=C 中心
      // 缝带后 3/4 处（带界=相邻盒边中点，取中点会骑线命中前一带）
      const gap = scr(la.x + la.width / 2, la.y + la.height + (L.nodes.get(String(b.id)).y - (la.y + la.height)) * 0.75)
      const c0 = scr(lc.x + lc.width / 2, lc.y + lc.height / 2)
      return { gap, c0 }
    })
    await page.mouse.move(pts.c0.x, pts.c0.y)
    await page.mouse.down()
    await page.mouse.move((pts.c0.x + pts.gap.x) / 2, (pts.c0.y + pts.gap.y) / 2, { steps: 8 })
    await page.mouse.move(pts.gap.x, pts.gap.y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const order = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children.attached.map((c: any) => c.attrs.title)
    })
    expect(order).toEqual(['AAA', 'CCC', 'BBB'])
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    const back = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children.attached.map((c: any) => c.attrs.title)
    })
    expect(back).toEqual(['AAA', 'BBB', 'CCC'])
  })

  test('无子题右侧扩槽=挂为其子（childless slot 对拍 Vana）', async ({ page }) => {
    await load(page)
    await page.evaluate(async () => {
      const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
      const tools = await Promise.resolve(mc.getTools?.() ?? [])
      const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
      await mc.executeTool(tool, { tree: { title: 'ROOT', children: [{ title: 'AAA' }, { title: 'BBB' }] } })
    })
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
    await page.waitForTimeout(200)
    const pts = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const [a, b] = doc.children.attached
      const la = L.nodes.get(String(a.id)); const lb = L.nodes.get(String(b.id))
      const scr = (x: number, y: number) => ({ x: vp.x + x * vp.zoom, y: vp.y + y * vp.zoom })
      // 目标=AAA 右缘外 8px 稳健位（偏内落 body=收子语义同过，偏外仍
      // 在 24 扩槽内）；起=BBB 中心
      return { slot: scr(la.x + la.width + 8, la.y + la.height / 2), b0: scr(lb.x + lb.width / 2, lb.y + lb.height / 2) }
    })
    await page.mouse.move(pts.b0.x, pts.b0.y)
    await page.mouse.down()
    await page.mouse.move((pts.b0.x + pts.slot.x) / 2, (pts.b0.y + pts.slot.y) / 2, { steps: 8 })
    await page.mouse.move(pts.slot.x, pts.slot.y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const tree = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      const shape = (n: any): any => ({ t: n.attrs?.title, a: (n.children?.attached ?? []).map(shape) })
      return shape(doc)
    })
    expect(JSON.stringify(tree)).toContain('AAA')
    const aaaKids = (tree.a as any[]).find((k: any) => k.t === 'AAA')?.a.map((k: any) => k.t) ?? []
    expect(aaaKids).toEqual(['BBB'])
  })

  test('map 双侧：拖进左列兄弟缝=按视觉位插入（附列索引换算正确）', async ({ page }) => {
    await load(page)
    await page.evaluate(async () => {
      const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
      const tools = await Promise.resolve(mc.getTools?.() ?? [])
      const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
      await mc.executeTool(tool, { tree: { title: 'ROOT', children: [{ title: 'T1' }, { title: 'T2' }, { title: 'T3' }, { title: 'T4' }] } })
    })
    await page.waitForFunction(() => {
      const w = (window as any).__tomind?.workbook
      if (!w) return false
      const sheet = w.getActiveSheet()
      const doc = sheet?.state?.doc
      if (!doc || (sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < 5) return false
      const b = sheet.getWorldBounds(doc.id)
      if (!b || !Number.isFinite(b.y)) return false
      const key = `${Math.round(b.x)}:${Math.round(b.y)}`
      const st = (window as any).__layoutStable as { key: string; n: number } | undefined
      if (st && st.key === key) { st.n += 1; return st.n >= 2 }
      ;(window as any).__layoutStable = { key, n: 0 }
      return false
    }, undefined, { timeout: 20_000, polling: 300 })
    await page.waitForTimeout(200)
    const pts = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const kids = doc.children.attached
      const rc = L.nodes.get(String(doc.id))!
      const [t1, , t3, t4] = kids
      const l1 = L.nodes.get(String(t1.id))!; const l3 = L.nodes.get(String(t3.id))!; const l4 = L.nodes.get(String(t4.id))!
      // 布局均衡应已有左列（探针实证 4 子=右2左2）
      const pcx = rc.x + rc.width / 2
      const leftKids = kids.filter((k: any) => L.nodes.get(String(k.id))!.x + L.nodes.get(String(k.id))!.width / 2 < pcx)
      if (leftKids.length < 2) return null
      const scr = (x: number, y: number) => ({ x: vp.x + x * vp.zoom, y: vp.y + y * vp.zoom })
      // 左列两子的缝（视觉下邻之后 3/4 带处）；起=右列 T1 中心。
      // 左列 y 序方向不定（结构族差异）——动态算期望：T1 应落在
      // "视觉下邻"之前（下邻=两子中 y 大者）
      const lower = l3.y > l4.y ? t3 : t4
      const upper = l3.y > l4.y ? t4 : t3
      const lu = L.nodes.get(String(upper.id))!
      const llo = L.nodes.get(String(lower.id))!
      const gap = scr(lu.x + lu.width / 2, (lu.y + lu.height) + (llo.y - (lu.y + lu.height)) * 0.75)
      const titles = kids.map((k: any) => String(k.attrs.title)).filter((t: string) => t !== 'T1')
      const li = titles.indexOf(String(lower.attrs.title))
      const expected = [...titles.slice(0, li), 'T1', ...titles.slice(li)]
      return { t1: scr(l1.x + l1.width / 2, l1.y + l1.height / 2), gap, expected }
    })
    test.skip(pts === null, '布局未出现左列')
    const p0 = pts as { t1: { x: number; y: number }; gap: { x: number; y: number }; expected: string[] }
    await page.mouse.move(p0.t1.x, p0.t1.y)
    await page.mouse.down()
    await page.mouse.move((p0.t1.x + p0.gap.x) / 2, (p0.t1.y + p0.gap.y) / 2, { steps: 10 })
    await page.mouse.move(p0.gap.x, p0.gap.y, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const order = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children.attached.map((c: any) => c.attrs.title)
    })
    // T1 落在视觉下邻之前（先删后插坐标系索引换算隐含在槽里）
    expect(order).toEqual(p0.expected)
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    const back = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children.attached.map((c: any) => c.attrs.title)
    })
    expect(back).toEqual(['T1', 'T2', 'T3', 'T4'])
  })

  test('落库指示条：拖主题进兄弟缝拖中显条，松手清除', async ({ page }) => {
    await load(page)
    const pts = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const kids = doc.children.attached
      const k0 = kids[0]
      const k1 = kids[1]
      const b0 = L.nodes.get(String(k0.id))!
      const b1 = L.nodes.get(String(k1.id))!
      const scr = (x: number, y: number) => ({ x: vp.x + x * vp.zoom, y: vp.y + y * vp.zoom })
      return {
        src: scr(b0.x + b0.width / 2, b0.y + b0.height / 2),
        // k0/k1 兄弟缝的 k1 前位（k1 顶边上方=位置线，落 k1 前缝隙带）
        gap: scr(b0.x + b0.width / 2, (b0.y + b0.height + b1.y) / 2 + (b1.y - (b0.y + b0.height)) * 0.3),
      }
    })
    // 只数 Group 且排除 hover 边框 Rect——decor 层常驻 demo 装饰
    const decorCount = () => page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const layer = (sheet as any).getDecorLayer?.()
      return (layer?.children ?? []).filter((c: any) => c.tag === 'Group' && c.name !== 'hover-border').length
    })
    const base = await decorCount()
    await page.mouse.move(pts.src.x, pts.src.y)
    await page.mouse.down()
    await page.mouse.move((pts.src.x + pts.gap.x) / 2, (pts.src.y + pts.gap.y) / 2, { steps: 8 })
    await page.mouse.move(pts.gap.x, pts.gap.y, { steps: 8 })
    await page.waitForTimeout(150)
    // 增量断言：decor 层常驻 demo 装饰，hint Group=净增
    const mid = await decorCount()
    expect(mid).toBeGreaterThan(base)
    await page.mouse.up()
    // 指针移离主题消 hover 边框（hover Rect 与本用例无关，会虚增计数）
    await page.mouse.move(50, 50)
    await page.waitForTimeout(300)
    const after = await decorCount()
    expect(after).toBe(base)
  })

  test('折叠题闸门：扩槽区不吞（防 index0 错插），body 面仍末位收子', async ({ page }) => {
    await load(page)
    await page.evaluate(async () => {
      const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
      const tools = await Promise.resolve(mc.getTools?.() ?? [])
      const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
      await mc.executeTool(tool, { tree: { title: 'ROOT', children: [
        { title: 'A' },
        { title: 'C', attrs: { collapsed: true }, children: [{ title: 'C1' }] },
      ] } })
    })
    await page.waitForFunction(() => {
      const w = (window as any).__tomind?.workbook
      if (!w) return false
      const sheet = w.getActiveSheet()
      const doc = sheet?.state?.doc
      if (!doc || (sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < 3) return false
      const b = sheet.getWorldBounds(doc.id)
      if (!b || !Number.isFinite(b.y)) return false
      const key = `${Math.round(b.x)}:${Math.round(b.y)}`
      const st = (window as any).__layoutStable as { key: string; n: number } | undefined
      if (st && st.key === key) { st.n += 1; return st.n >= 2 }
      ;(window as any).__layoutStable = { key, n: 0 }
      return false
    }, undefined, { timeout: 20_000, polling: 300 })
    await page.waitForTimeout(200)
    const pts = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const [a, c] = doc.children.attached
      const ba = L.nodes.get(String(a.id))!
      const bc = L.nodes.get(String(c.id))!
      const scr = (x: number, y: number) => ({ x: vp.x + x * vp.zoom, y: vp.y + y * vp.zoom })
      return {
        src: scr(ba.x + ba.width / 2, ba.y + ba.height / 2),
        // 折叠题右扩槽区（旧逻辑=childless 扩槽吞 index0 的点位）
        expand: scr(bc.x + bc.width + 12, bc.y + bc.height / 2),
        body: scr(bc.x + bc.width / 2, bc.y + bc.height / 2),
      }
    })
    const treeTitles = () => page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      const kids = (n: any) => (n.children?.attached ?? []).map((c: any) => c.attrs.title)
      const c = doc.children.attached.find((k: any) => k.attrs.title === 'C')
      return { root: kids(doc), c: kids(c) }
    })
    // ① 折叠题右扩区被 root 的末缝槽合法接管=插 C 后（特征化：不得
    // 被折叠题当 childless 吞成 index0 插到 C1 前）
    await page.mouse.move(pts.src.x, pts.src.y)
    await page.mouse.down()
    await page.mouse.move((pts.src.x + pts.expand.x) / 2, (pts.src.y + pts.expand.y) / 2, { steps: 8 })
    await page.mouse.move(pts.expand.x, pts.expand.y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(250)
    expect(await treeTitles()).toEqual({ root: ['C', 'A'], c: ['C1'] })
    // 复位（A 回原位，pts.src 坐标才仍指 A）
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(250)
    expect(await treeTitles()).toEqual({ root: ['A', 'C'], c: ['C1'] })
    // ② 拖到 body 面=末位收子（子随折叠隐藏，树里可见）
    await page.mouse.move(pts.src.x, pts.src.y)
    await page.mouse.down()
    await page.mouse.move((pts.src.x + pts.body.x) / 2, (pts.src.y + pts.body.y) / 2, { steps: 8 })
    await page.mouse.move(pts.body.x, pts.body.y, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(250)
    expect(await treeTitles()).toEqual({ root: ['C'], c: ['C1', 'A'] })
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(200)
    expect(await treeTitles()).toEqual({ root: ['A', 'C'], c: ['C1'] })
  })

  test('拖进自己子树=禁挂回位；松空区也回位', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Sc
    // 禁地测试：把 BBB（其子树含 B1）拖到其子 B1 的盒=子孙盒 → 应回位
    const layout = () => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const bbb = doc.children.attached.find((c: any) => c.attrs.title === 'BBB topic')
      const b1 = bbb.children.attached[0]
      const vp = sheet.viewport
      const l = sheet.layoutEngine.getLayoutResult().nodes.get(String(b1.id))
      return { sx: vp.x + l.x + l.width / 2, sy: vp.y + l.y + l.height / 2 }
    }
    const bbbPos = await page.evaluate(layout)
    // BBB 起点
    const before = await page.evaluate(treeShape)
    await page.mouse.move(sc.bx, sc.by)
    await page.mouse.down()
    await page.mouse.move(bbbPos.sx, bbbPos.sy, { steps: 10 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const after = await page.evaluate(treeShape)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))

    // 拖到空区（右下远端）→ 脱离为浮动主题（对拍 Vana：attached 拖空白
    // =detached 落位），undo 一步回附树原位
    await page.mouse.move(sc.bx, sc.by)
    await page.mouse.down()
    await page.mouse.move(1250, 750, { steps: 12 })
    await page.mouse.up()
    await page.waitForTimeout(300)
    const detached = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      const shape = (n: any): any => ({ t: n.attrs?.title, a: (n.children?.attached ?? []).map(shape) })
      return {
        att: (doc.children?.attached ?? []).map(shape),
        det: (doc.children?.detached ?? []).map((n: any) => ({ ...shape(n), p: n.attrs?.position })),
      }
    })
    expect(detached.att.map((k: any) => k.t)).toEqual(['AAA topic'])
    expect(detached.det).toHaveLength(1)
    expect(detached.det[0].t).toBe('BBB topic')
    expect(detached.det[0].a.map((k: any) => k.t)).toEqual(['B1 topic'])
    expect(Number.isFinite(detached.det[0].p?.x)).toBe(true)
    expect(Number.isFinite(detached.det[0].p?.y)).toBe(true)

    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    const reverted = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return {
        att: (doc.children?.attached ?? []).map((c: any) => c.attrs.title),
        det: (doc.children?.detached ?? []).length,
      }
    })
    expect(reverted.att).toEqual(['AAA topic', 'BBB topic'])
    expect(reverted.det).toBe(0)
  })
})
