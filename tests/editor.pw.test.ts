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
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 20_000 })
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
