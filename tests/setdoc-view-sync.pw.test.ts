import { test, expect } from '@playwright/test'
import { fileURLToPath } from 'node:url'

/**
 * set_doc 换文档视图回归（装配层对拍）：
 * ViewDesc 根 subtree in-place 复用换挂新 doc 时——
 * 1. element 位置必须重写为新布局位（历史雷：updateNode 不标脏 →
 *    updateStyle 跳过 → 整棵树停留旧布局位，全局 y 错位 44px）
 * 2. renderer 命中名 topic-shape:<id> 必须同步新 doc id（历史雷：
 *    renderer 实例复用 nodeId 残留旧 doc，hit/调试误导）
 */

async function load(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(fileURLToPath(new URL('../apps/demo/dist/index.html', import.meta.url)))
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
        children: [{ title: 'AAA topic' }],
        detached: [
          { title: 'FREE topic', attrs: { position: { x: 200, y: 200 } } },
        ],
      },
    })
    const out = res?.content?.find?.((c: any) => c.type === 'result')?.result?.value ?? res
    return typeof out === 'string' ? JSON.parse(out) : out
  })
  expect(setRes.success, `set_doc fixture: ${setRes.error ?? 'ok'}`).toBe(true)
  await page.waitForTimeout(700)
}

test.describe('set_doc 视图装配回归', () => {
  test('换 doc 后渲染位=布局位且命中名同步新 id', async ({ page }) => {
    await load(page)
    const snap = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const layout = sheet.layoutEngine.getLayoutResult()
      const shapeNames: string[] = []
      const walk = (n: any) => {
        const nm = String(n.name ?? '')
        if (nm.startsWith('topic-shape:')) shapeNames.push(nm.slice(12))
        for (const c of n.children ?? []) walk(c)
      }
      walk(sheet.app.tree)
      // 每个 doc 节点：element 世界链 vs layout 绝对位
      const mismatches: string[] = []
      const ids = [doc.id,
        ...(doc.children?.attached ?? []).map((c: any) => c.id),
        ...(doc.children?.detached ?? []).map((c: any) => c.id)]
      for (const id of ids) {
        const wb = sheet.getWorldBounds(id)
        const lb = layout.nodes.get(id)
        if (!wb || !lb) { mismatches.push(`${String(id).slice(0, 8)}:wb=${!!wb},lb=${!!lb}`); continue }
        // world 与 layout 两空间允许整体常数平移（viewport 折算语义），
        // 逐节点比对差值一致性在断言层做：这里先导出
        mismatches.push(`${String(id).slice(0, 8)}:${Math.round(wb.x - lb.x)},${Math.round(wb.y - lb.y)}`)
      }
      return {
        shapeNames,
        docIds: ids.map((x: string) => String(x)),
        deltas: mismatches,
      }
    })
    // 命中名=新 doc id 集合（旧 id 残留=0）
    expect(new Set(snap.shapeNames)).toEqual(new Set(snap.docIds))
    // world−layout 位移差全节点一致（无逐节点错位；常数项=view 空间定义差）
    const deltas = snap.deltas.map(d => d.split(':')[1])
    expect(new Set(deltas).size).toBe(1)
  })
})
