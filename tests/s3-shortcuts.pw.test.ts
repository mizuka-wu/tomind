/**
 * S3 快捷键族行为锁：
 * Mod-Enter 加父题 / Mod-Delete 删单题(子题上移) / Mod-Shift-B 外框 / F3 标签编辑
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  // 冷启动 demo.xmind 异步载入+viewport 归位多段刷新——节点数下限挡空态
  // +world 盒三连采样同值再放行取点位（统一稳定判定，防并发时序 flaky）
  await page.waitForFunction(() => {
    const w = (window as any).__tomind?.workbook
    if (!w) return false
    const sheet = w.getActiveSheet()
    const doc = sheet?.state?.doc
    if (!doc) return false
    const min = (window as any).__minNodes ?? 2
    if ((sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < min) return false
    const b = sheet.getWorldBounds(doc.id)
    if (!b || !Number.isFinite(b.y)) return false
    const key = `${Math.round(b.x)}:${Math.round(b.y)}`
    const st = (window as any).__layoutStable as { key: string; n: number } | undefined
    if (st && st.key === key) { st.n += 1; return st.n >= 2 }
    ;(window as any).__layoutStable = { key, n: 0 }
    return false
  }, undefined, { timeout: 20_000, polling: 300 })
  await page.waitForTimeout(300)
}

/** 找一个 parent 非中心的子题（kind=childWithParent）或 ≥2 子且有父的节点（kind=nodeWithKids） */
async function docProbe(page: Page, kind: 'childWithParent' | 'nodeWithKids') {
  return page.evaluate((k) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    if (!doc) return null
    const kids = (n: any) => (n?.children?.attached ?? [])
    const title = (n: any) => String(n?.attrs?.title ?? '')
    let hit: any = null
    const walk = (n: any, parent: any) => {
      if (hit || !n) return
      const cs = kids(n)
      if (k === 'childWithParent' && parent && parent.id !== doc.id) {
        hit = { id: n.id, parentId: parent.id, title: title(n) }
        return
      }
      if (k === 'nodeWithKids' && parent && parent.id !== doc.id && cs.length >= 2) {
        hit = { id: n.id, parentId: parent.id, title: title(n), kidTitles: cs.map(title) }
        return
      }
      for (const c of cs) walk(c, n)
    }
    walk(doc, null)
    return hit
  }, kind)
}

/** 按 nodeId 定位标题元素（必要时平移 tree 入画）并点击选中 */
async function clickTopicById(page: Page, nodeId: string) {
  const pos = await page.evaluate((id) => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    let hit: any = null
    const walk = (n: any, d = 0) => {
      if (hit || d > 40) return
      if (String(n?.name ?? '') === 'topic-title:' + id) { hit = n; return }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    if (!hit) return null
    let sx = 0, sy = 0
    const chain: any[] = []
    let n = hit
    while (n) { chain.push(n); n = n.parent }
    for (const m of chain) { sx += m.x ?? 0; sy += m.y ?? 0 }
    const pad = 220
    const vw = app.config?.width ?? 1280, vh = app.config?.height ?? 720
    if (sx < pad || sy < pad || sx > vw - pad || sy > vh - pad) {
      const t = chain.find((m) => m.tag === 'Leafer') ?? app.tree
      t.x = pad - (sx - (t.x ?? 0))
      t.y = pad - (sy - (t.y ?? 0))
      sx = pad; sy = pad
      app.tree.__updateRenderBounds?.()
    }
    return { x: sx, y: sy }
  }, nodeId)
  expect(pos, `topic element ${nodeId} not found`).not.toBeNull()
  await page.mouse.click(pos!.x, pos!.y)
  await page.waitForTimeout(250)
}

/** doc 快照：每个 attached 节点的标题层级 */
async function docTitles(page: Page) {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    const kids = (n: any) => (n?.children?.attached ?? [])
    const snap = (n: any): any => ({ id: n.id, title: String(n?.attrs?.title ?? ''), kids: kids(n).map(snap) })
    return snap(doc)
  })
}

test('Mod-Enter 加父题：新父题包住目标、原位置替换、undo 一步还原', async ({ page }) => {
  await boot(page)
  const probe = await docProbe(page, 'childWithParent')
  expect(probe).not.toBeNull()
  const before = await docTitles(page)

  await clickTopicById(page, probe!.id)
  await page.keyboard.press('Meta+Enter')
  await page.waitForTimeout(400)
  // addParent 后自动进改名编辑 → Escape 撤编辑，保留默认标题「父主题」
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)

  const after = await docTitles(page)
  const wrap = findNodeById(after, probe!.parentId)
  expect(wrap, 'parent slot missing').not.toBeNull()
  // 原位置现在是新父题（title=父主题），其唯一子 = 目标
  expect(wrap!.kids.length).toBeGreaterThan(0)
  const newParent = wrap!.kids.find((k: any) => k.title === '父主题' && k.kids.length === 1 && k.kids[0].id === probe!.id)
  expect(newParent, 'new parent wrapping target not found').toBeTruthy()

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const undone = await docTitles(page)
  expect(JSON.stringify(undone)).toBe(JSON.stringify(before))
})

test('Mod-Delete 删单题：子题上移到原位置，undo 一步还原', async ({ page }) => {
  await boot(page)
  const probe = await docProbe(page, 'nodeWithKids')
  expect(probe, 'no node with >=2 kids under non-root parent').not.toBeNull()
  const before = await docTitles(page)

  await clickTopicById(page, probe!.id)
  await page.keyboard.press('Meta+Backspace')
  await page.waitForTimeout(400)

  const after = await docTitles(page)
  const gp = findNodeById(after, probe!.parentId)
  expect(gp).not.toBeNull()
  const titles = gp!.kids.map((k: any) => k.title)
  expect(titles.includes(probe!.title), 'deleted node still present').toBe(false)
  for (const kt of probe!.kidTitles) {
    expect(titles.includes(kt), `promoted kid ${kt} missing`).toBe(true)
  }
  // 子题落位数 = 原目标位置的 index 起
  const firstKidIdx = titles.indexOf(probe!.kidTitles[0])
  expect(firstKidIdx).toBeGreaterThanOrEqual(0)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const undone = await docTitles(page)
  expect(JSON.stringify(undone)).toBe(JSON.stringify(before))
})

test('Mod-Shift-B 外框：boundary 节点 +1，undo 还原', async ({ page }) => {
  await boot(page)
  const probe = await docProbe(page, 'childWithParent')
  expect(probe).not.toBeNull()
  const countBoundary = () => page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    let c = 0
    const walk = (n: any) => {
      if (!n) return
      if (n.type === 'boundary') c++
      const slot = n?.children
      for (const key of ['attached', 'boundary', 'summary']) for (const x of slot?.[key] ?? []) walk(x)
    }
    walk(doc)
    return c
  })
  const b0 = await countBoundary()
  await clickTopicById(page, probe!.id)
  await page.keyboard.press('Meta+Shift+b')
  await page.waitForTimeout(400)
  expect(await countBoundary()).toBe(b0 + 1)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await countBoundary()).toBe(b0)
})

test('F3 标签：隐形编辑器 labels 态键入逗号分隔，Enter 提交 attrs.labels，undo 还原', async ({ page }) => {
  await boot(page)
  const probe = await docProbe(page, 'childWithParent')
  expect(probe).not.toBeNull()

  await clickTopicById(page, probe!.id)
  await page.keyboard.press('F3')
  await page.waitForFunction(() => {
    const el = document.querySelector<HTMLInputElement>('.tomind-hidden-editor')
    return el !== null && el === document.activeElement
  }, undefined, { timeout: 5_000, polling: 100 })

  await page.keyboard.type('重要,紧急')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)

  const readNode = () => page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === id) { hit = n; return }
      for (const c of (n?.children?.attached ?? [])) walk(c)
    }
    walk(doc)
    return hit ? { labels: hit.attrs?.labels ?? null, title: String(hit.attrs?.title ?? '') } : null
  }, probe!.id)

  const after = await readNode()
  expect(after).not.toBeNull()
  expect(after!.labels).not.toBeNull()
  expect(after!.labels.length).toBe(2)
  expect(after!.labels[0].text).toBe('重要')
  expect(after!.labels[1].text).toBe('紧急')
  // labels 编辑严禁串写 title（blur 重入双提交回归锁）
  expect(after!.title).not.toBe('重要,紧急')

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const undone = await readNode()
  expect(undone!.labels == null || undone!.labels.length === 0).toBe(true)
})

test('Mod-L 联系线：选中两个主题后 Mod-L → relationship 节点 +1', async ({ page }) => {
  await boot(page)
  const two = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    const kids = (doc.children?.attached ?? []).filter((c: any) => c.type === 'topic')
    return kids.slice(0, 2).map((k: any) => k.id)
  })
  expect(two.length).toBe(2)

  await page.evaluate((ids) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: ids[0] })
    sheet.executeCommand('selection.toggle', { nodeId: ids[1] })
  }, two)
  await page.waitForTimeout(200)
  const selCount = await page.evaluate(() =>
    ((window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? []).length)
  expect(selCount, 'selection should hold 2 topics').toBeGreaterThanOrEqual(2)

  const countRel = () => page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (JSON.stringify(doc).match(/\"relationship\"/g) ?? []).length
  })
  const r0 = await countRel()

  await page.keyboard.press('Meta+l')
  await page.waitForTimeout(400)
  expect(await countRel()).toBeGreaterThan(r0)
})

test('关系线 Delete 键：选中 relationship 按 Delete 删除，undo 还原', async ({ page }) => {
  await boot(page)
  const two = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    const kids = (doc.children?.attached ?? []).filter((c: any) => c.type === 'topic')
    return kids.slice(0, 2).map((k: any) => k.id)
  })
  expect(two.length).toBe(2)
  const relIds = () => page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.relationship ?? []).map((r: any) => String(r.id))
  })
  // 基线增量法：demo 样例自带关系线，锚"新增那条"的 id
  const base = await relIds()
  await page.evaluate((ids) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('relationship.add', { sourceId: ids[0], targetId: ids[1] })
  }, two)
  await page.waitForTimeout(250)
  const after = await relIds()
  expect(after.length).toBe(base.length + 1)
  const relId = after.find((id: string) => !base.includes(id))!
  expect(relId).toBeTruthy()

  // 程序化选中关系线，按 Delete
  await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('selection.select', { nodeId: id })
  }, relId)
  await page.waitForTimeout(150)
  await page.keyboard.press('Delete')
  await page.waitForTimeout(300)
  expect((await relIds()).includes(relId), 'Delete 应删掉选中关系线（旧病=isTopicNode 闸门静默 no-op）').toBe(false)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect((await relIds()).includes(relId), 'undo 一步还原').toBe(true)

  // 回归：选中主题按 Delete 仍走 topic.delete
  const kidsBefore = await page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached.length)
  await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    // 先清选区：undo 后 selection 可能仍挂已删关系线的幽灵 id（残留不阻断改选，此处求净态）
    sheet.executeCommand('selection.clear')
    const kid = sheet.state.doc.children.attached[1]
    sheet.executeCommand('selection.select', { nodeId: String(kid.id) })
  })
  await page.waitForTimeout(150)
  await page.keyboard.press('Delete')
  await page.waitForTimeout(300)
  const kidsAfter = await page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached.length)
  expect(kidsAfter).toBe(kidsBefore - 1)
})

test('选区卫生：元素被删后 selection 死 id 在 state 出口自动剔除（undo 不带幽灵）', async ({ page }) => {
  await boot(page)
  const r = await page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    const kids = (doc.children?.attached ?? []).filter((c: any) => c.type === 'topic')
    sheet.executeCommand('relationship.add', { sourceId: String(kids[0].id), targetId: String(kids[1].id) })
    const rid = String((doc.children?.relationship ?? []).slice(-1)[0].id)
    sheet.executeCommand('selection.select', { nodeId: rid })
    const beforeDel = (sheet.state.selection?.elements ?? []).length
    sheet.executeCommand('relationship.remove', { nodeId: rid })
    const elsAfterDel = (sheet.state.selection?.elements ?? []).map((e: any) => String(e.id ?? e))
    return { beforeDel, elsAfterDel }
  })
  expect(r.beforeDel).toBe(1)
  expect(r.elsAfterDel, '删除 tr 落 state 时死 id 应被出口卫生剔除').toHaveLength(0)
})

// ==================== helpers ====================

function findNodeById(snap: any, id: string): any | null {
  if (!snap) return null
  if (snap.id === id) return snap
  for (const k of snap.kids ?? []) {
    const hit = findNodeById(k, id)
    if (hit) return hit
  }
  return null
}
