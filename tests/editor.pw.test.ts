/**
 * 编辑器端到端测试（Playwright + 真实 demo 装配）
 *
 * 验证对象不是渲染像素，而是装配层的命令链路：
 *   executeCommand / keyboard → extension 注册的命令 → Transaction → state.doc
 * 断言全部落在模型（doc）上 —— PM 原则：变更必须体现在文档上。
 * 目标节点一律运行时动态选取（fixture 可能是 sample-data 或真实 xmind）。
 */
import { test, expect } from '@playwright/test'

/* eslint-disable @typescript-eslint/no-explicit-any */

async function boot(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(300)
}

/** root 的直接子级（xmind fixture = 中心主题；sample-data 亦为 central） */
function roots(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return ((doc.children?.attached ?? []) as any[]).map((c) => ({ id: c.id, title: c.attrs?.title ?? '' }))
  })
}

/** 全文档找指定 id 节点，返回其子级数量 */
const kidCount = (page: import('@playwright/test').Page, id: string) =>
  page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === nid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return ((find(doc)?.children?.attached ?? []) as any[]).length
  }, id)

/** 全文档按 title 查找 */
const findById = (page: import('@playwright/test').Page, id: string) =>
  page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === nid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    const hit = find(doc)
    return hit ? { id: hit.id, attrs: hit.attrs } : null
  }, id)

const exec = (page: import('@playwright/test').Page, name: string, params: unknown) =>
  page.evaluate(
    ([n, p]) => {
      const ed = (window as any).__tomind.workbook.getActiveSheet()
      const r = ed.executeCommand(n, p)
      return { success: r?.success === true }
    },
    [name, params] as const,
  )

/** 挑一个可安全增删子题的节点（优先零子题的 topic） */
async function pickTopicTarget(page: import('@playwright/test').Page) {
  const nodes = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const out: { id: string; kids: number }[] = []
    const walk = (n: any) => {
      if (n.type === 'topic') out.push({ id: n.id, kids: (n.children?.attached ?? []).length })
      for (const c of n.children?.attached ?? []) walk(c)
    }
    walk(doc)
    return out
  })
  const target = nodes.find((n) => n.kids === 0) ?? nodes[nodes.length - 1]
  expect(target).toBeTruthy()
  return target
}

test('装配层冒烟：__tomind 就绪且文档非空', async ({ page }) => {
  await boot(page)
  const rs = await roots(page)
  expect(rs.length).toBeGreaterThan(0)
})

test('topic.addChild 命令 → doc 落节点（真实装配下的模型变更）', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)

  const r = await exec(page, 'topic.addChild', { nodeId: target.id, title: 'E2E 子题' })
  expect(r.success).toBe(true)

  // id 由命令生成，用子级计数断言落地；富文本 run 数组另测一条
  const kids = await kidCount(page, target.id)
  expect(kids).toBe(target.kids + 1)
})

test('addChild 写入 attributeTitle（模型层富文本 run 数组同步）', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)
  await exec(page, 'topic.addChild', { nodeId: target.id, title: '富文本题' })

  const ok = await page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === nid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    const parent = find(doc)
    const kids = (parent?.children?.attached ?? []) as any[]
    const last = kids[kids.length - 1]
    return {
      title: last?.attrs?.title,
      runs: Array.isArray(last?.attrs?.attributeTitle) ? last.attrs.attributeTitle : null,
    }
  }, target.id)
  expect(ok.title).toBe('富文本题')
  expect(ok.runs).toBeTruthy()
  expect(ok.runs!.length).toBeGreaterThan(0)
  expect(ok.runs![0].text).toBe('富文本题')
})

test('undo 命令一步还原 addChild', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)

  await exec(page, 'topic.addChild', { nodeId: target.id, title: '将被撤销' })
  expect(await kidCount(page, target.id)).toBe(target.kids + 1)

  const r = await exec(page, 'history.undo', {})
  expect(r.success).toBe(true)
  expect(await kidCount(page, target.id)).toBe(target.kids)
})

test('topic.exchangeSibling 命令：组内换位反映到 doc', async ({ page }) => {
  await boot(page)
  const sib = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find2 = (n: any): any => {
      const kids = (n.children?.attached ?? []) as any[]
      if (kids.length >= 2) return kids.map((k) => ({ id: k.id }))
      for (const c of kids) {
        const r = find2(c)
        if (r) return r
      }
      return null
    }
    return find2(doc)
  })
  test.skip(!sib, 'fixture 无 ≥2 兄弟的分组')

  const [a, b] = sib!
  const r = await exec(page, 'topic.exchangeSibling', { nodeId: b.id, direction: 'up' })
  expect(r.success).toBe(true)

  const order = await page.evaluate(([aid, bid]) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any => {
      const kids = (n.children?.attached ?? []) as any[]
      const ia = kids.findIndex((k) => k.id === aid)
      const ib = kids.findIndex((k) => k.id === bid)
      if (ia >= 0 && ib >= 0) return [ia, ib]
      for (const c of kids) {
        const r = find(c)
        if (r) return r
      }
      return null
    }
    return find(doc)
  }, [a.id, b.id] as const)
  expect(order).toEqual([1, 0])
})

test('add_floating_topic 命令：root 直子级 +1 且带 position', async ({ page }) => {
  await boot(page)
  const before = await roots(page)

  const r = await exec(page, 'add_floating_topic', { x: 300, y: -120, title: 'E2E 浮动' })
  expect(r.success).toBe(true)

  const after = await roots(page)
  expect(after.length).toBe(before.length + 1)
  const added = after.find((m) => m.title === 'E2E 浮动')
  expect(added).toBeTruthy()

  const hit = await findById(page, added!.id)
  expect(hit?.attrs.position).toEqual({ x: 300, y: -120 })
})

// ==================== Viewport 逐键/逐事件验证 ====================

const vp = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const v = (window as any).__tomind.workbook.getActiveSheet().state.viewport
    return { x: v.x, y: v.y, zoom: v.zoom }
  })

test('viewport 命令组：zoomIn/zoomOut/move/reset 逐键落 state', async ({ page }) => {
  await boot(page)
  const v0 = await vp(page)

  await exec(page, 'viewport.zoomIn', {})
  expect((await vp(page)).zoom).toBeCloseTo(v0.zoom + 0.1, 5)

  await exec(page, 'viewport.zoomOut', {})
  expect((await vp(page)).zoom).toBeCloseTo(v0.zoom, 5)

  await exec(page, 'viewport.move', { x: 123, y: -45 })
  const moved = await vp(page)
  expect(moved.x).toBe(123)
  expect(moved.y).toBe(-45)

  await exec(page, 'viewport.reset', {})
  const reset = await vp(page)
  expect(reset.x).toBe(0)
  expect(reset.y).toBe(0)
  expect(reset.zoom).toBeCloseTo(1, 5)
})

test('viewport 快捷键：Mod-= / Mod-- 经 keymap 装配生效', async ({ page }) => {
  await boot(page)
  const v0 = await vp(page)

  // headless 平台 Mod 解析不确定，两种修饰键都试
  const tryZoom = async (mod: 'Control' | 'Meta') => {
    await page.keyboard.down(mod)
    await page.keyboard.press('=')
    await page.keyboard.up(mod)
  }
  await tryZoom('Meta')
  let v1 = await vp(page)
  if (v1.zoom === v0.zoom) {
    await tryZoom('Control')
    v1 = await vp(page)
  }
  expect(v1.zoom).toBeGreaterThan(v0.zoom)
})

test('滚轮：普通滚动平移、Ctrl+滚轮缩放（wheel → moveDelta/zoomIn）', async ({ page }) => {
  await boot(page)
  const box = await page.locator('canvas').first().boundingBox()
  expect(box).toBeTruthy()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)

  const v0 = await vp(page)
  await page.mouse.wheel(0, 200)
  await page.waitForTimeout(150)
  const v1 = await vp(page)
  expect(v1.y).toBeLessThan(v0.y) // deltaY 取负 → 视口上移

  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await page.waitForTimeout(150)
  expect((await vp(page)).zoom).toBeGreaterThan(v1.zoom)
})

test('历史语义：viewport 变更不入 undo 栈（addChild → zoom×3 → undo 直接撤子题）', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)

  await exec(page, 'topic.addChild', { nodeId: target.id, title: '历史哨兵' })
  expect(await kidCount(page, target.id)).toBe(target.kids + 1)

  for (let i = 0; i < 3; i++) await exec(page, 'viewport.zoomIn', {})
  const zBefore = (await vp(page)).zoom

  const r = await exec(page, 'history.undo', {})
  expect(r.success).toBe(true)
  // undo 撤的必须是编辑（子题消失），而不是那 3 次缩放
  expect(await kidCount(page, target.id)).toBe(target.kids)
  expect((await vp(page)).zoom).toBeCloseTo(zBefore, 5)
})

// ==================== 文件拖拽（drop 链路） ====================

/** 把模型坐标转成视口(client)坐标 */
const modelToClient = (page: import('@playwright/test').Page, mx: number, my: number) =>
  page.evaluate(([x, y]) => {
    const wb = (window as any).__tomind.workbook
    const ed = wb.getActiveSheet()
    const vp = ed.state.viewport
    const canvas = document.querySelector('canvas') as HTMLCanvasElement
    const rect = canvas.getBoundingClientRect()
    return { x: rect.left + vp.x + x * vp.zoom, y: rect.top + vp.y + y * vp.zoom }
  }, [mx, my])

const dropFileAt = (page: import('@playwright/test').Page, cx: number, cy: number) =>
  page.evaluate(([sx, sy]) => {
    const el = document.querySelector('canvas') as HTMLElement
    const dt = new DataTransfer()
    dt.items.add(new File(['\x89PNG fake bytes'], 'drop-test.png', { type: 'image/png' }))
    for (const type of ['dragenter', 'dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, clientX: sx, clientY: sy, bubbles: true, cancelable: true }))
    }
  }, [cx, cy])

test('文件拖入命中 topic 盒 → 子题 +1（dropView 命中测试生效）', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)

  // 坐标与 ids 同源（fixture 可能是真实 xmind 文件，ids 为 UUID）
  const box = await page.evaluate((id) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    const node = find(doc)
    if (!node) return null
    const b = (window as any).__tomind.layoutEngine.getLayoutResult().nodes.get(id)
    return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null
  }, target.id)
  test.skip(!box, 'layout 结果中无该节点')

  const c = await modelToClient(page, box!.x + box!.width / 2, box!.y + box!.height / 2)
  await dropFileAt(page, c.x, c.y)
  await page.waitForTimeout(500)

  expect(await kidCount(page, target.id)).toBe(target.kids + 1)
})

test('文件拖入任意位置 → 文档节点总数 +1（drop 链路端到端落地）', async ({ page }) => {
  await boot(page)

  const countAll = () =>
    page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      let n = 0
      const walk = (x: any) => { n++; for (const c of x.children?.attached ?? []) walk(c) }
      walk(doc)
      return n
    })

  const before = await countAll()

  // 画布中央：可能命中 topic（子题分支）也可能空白（浮动分支），两条路都要求 doc +1
  const canvas = await page.locator('canvas').first().boundingBox()
  await dropFileAt(page, canvas!.x + canvas!.width / 2, canvas!.y + canvas!.height / 2)
  await page.waitForTimeout(500)

  expect(await countAll()).toBe(before + 1)
})

// ==================== 装饰功能三连（boundary / summary / collapse） ====================

/** SB 语义：boundary/summary 挂在"有兄弟的节点组"的父级上（跳过 topic 数为 1 的层） */
async function pickGroupParent(page: import('@playwright/test').Page) {
  const hit = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let out: { id: string; kids: number } | null = null
    const walk = (n: any) => {
      for (const c of n.children?.attached ?? []) {
        const kids = (c.children?.attached ?? []).filter((x: any) => x.type === 'topic')
        if (!out && kids.length >= 2) out = { id: c.id, kids: kids.length }
        walk(c)
      }
    }
    walk(doc)
    return out
  })
  expect(hit).toBeTruthy()
  return hit!
}

const countType = (page: import('@playwright/test').Page, type: string) =>
  page.evaluate((t) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let n = 0
    const walk = (x: any) => {
      for (const k of Object.keys(x.children || {})) for (const c of x.children[k]) { if (c.type === t) n++; walk(c) }
    }
    walk(doc)
    return n
  }, type)

test('boundary.add → children.boundary 独立槽 + attrs.range，undo 一步移除', async ({ page }) => {
  await boot(page)
  const parent = await pickGroupParent(page)
  const before = await countType(page, 'boundary')

  // 括 parent 的第一个子题（有兄弟 → 合法目标）
  const kid = await page.evaluate((pid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === pid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return (find(doc)?.children?.attached ?? [])[0]?.id
  }, parent.id)
  expect(kid).toBeTruthy()

  const r = await exec(page, 'boundary.add', { nodeId: kid, label: 'E2E 外框' })
  expect(r.success).toBe(true)
  expect(await countType(page, 'boundary')).toBe(before + 1)

  // 落在 parent 的 boundary 独立槽（不是 attached），attrs 带 range
  const shape = await page.evaluate(([pid, kidId]) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === pid ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    const p = find(doc)
    const b = (p?.children?.boundary ?? [])[0]
    const attachedIds = (p?.children?.attached ?? []).map((c: any) => c.id)
    return {
      inBoundarySlot: !!b,
      attachedHasBoundary: (p?.children?.attached ?? []).some((c: any) => c.type === 'boundary'),
      range: b ? [b.attrs?.rangeStart, b.attrs?.rangeEnd] : null,
      expectedIdx: attachedIds.indexOf(kidId),
      attachedCount: attachedIds.length,
    }
  }, [parent.id, kid] as const)
  expect(shape.inBoundarySlot).toBe(true)
  expect(shape.attachedHasBoundary).toBe(false)
  expect(shape.range).toEqual([shape.expectedIdx, shape.expectedIdx])
  expect(shape.attachedCount).toBe(parent.kids)

  const u = await exec(page, 'history.undo', {})
  expect(u.success).toBe(true)
  expect(await countType(page, 'boundary')).toBe(before)
})

test('summary.add → doc 出现 summary 节点', async ({ page }) => {
  await boot(page)
  const parent = await pickGroupParent(page)
  const before = await countType(page, 'summary')

  const r = await exec(page, 'summary.add', { nodeId: parent.id, rangeStart: 0, rangeEnd: 1, label: 'E2E 摘要' })
  expect(r.success).toBe(true)
  expect(await countType(page, 'summary')).toBe(before + 1)
})

test('collapse.toggle → attrs.collapsed 翻转且 undo 还原', async ({ page }) => {
  await boot(page)
  const parent = await pickGroupParent(page)

  const r = await exec(page, 'collapse.toggle', { nodeId: parent.id })
  expect(r.success).toBe(true)
  const collapsed = await page.evaluate((id) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return !!find(doc)?.attrs?.collapsed
  }, parent.id)
  expect(collapsed).toBe(true)

  const u = await exec(page, 'history.undo', {})
  expect(u.success).toBe(true)
  const after = await page.evaluate((id) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return !!find(doc)?.attrs?.collapsed
  }, parent.id)
  expect(after).toBe(false)
})

test('键盘链路：selection → Tab → doc +1（keymap 装配生效）', async ({ page }) => {
  await boot(page)
  const target = await pickTopicTarget(page)

  await page.evaluate((sel) => {
    const ed = (window as any).__tomind.workbook.getActiveSheet()
    ed.setSelection({ elements: [{ id: sel.id, type: 'topic' }] })
  }, target)
  await page.waitForTimeout(100)

  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)

  expect(await kidCount(page, target.id)).toBe(target.kids + 1)
})
