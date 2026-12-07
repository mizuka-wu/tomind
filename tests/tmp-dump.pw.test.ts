import { test } from '@playwright/test'

// temporary: first-child connection geometry + group order
test('first-child connection dump', async ({ page }) => {
  await page.goto(process.env.PROBE_URL ?? '/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
  await page.waitForTimeout(1000)
  const out = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const root = sheet.state.doc
    const firstChild = root.children.attached[0].id
    const app = sheet.app
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    let conn: any = null
    const walk = (n: any, d: number) => {
      if (d > 18 || conn) return
      if (String(n?.name ?? '') === `connection:${firstChild}`) { conn = n; return }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree, 0)
    if (!conn) return { err: 'nf' }
    const raw: Record<string, unknown> = {}
    for (const k of ['path', 'points', 'x', 'y', 'stroke', 'strokeWidth', 'zIndex']) {
      try { raw[k] = JSON.stringify((conn as any)[k])?.slice(0, 200) } catch { raw[k] = '?' }
    }
    const abs = (n: any) => { let sx = 0, sy = 0, m = n; while (m) { sx += m.x ?? 0; sy += m.y ?? 0; m = m.parent } return [Math.round(sx), Math.round(sy)] }
    const parent = conn.parent
    return {
      connAbs: abs(conn),
      parentKidsOrder: kids(parent).map((c: any) => String(c.name ?? c.__type__ ?? '?').slice(0, 40)),
      raw,
      rootShapeAbs: (() => { let hit: any = null; const w2 = (n: any, d: number) => { if (hit || d > 18) return; if (String(n?.name ?? '') === `topic-shape:${root.id}`) { hit = n; return } for (const c of kids(n)) w2(c, d + 1) }; w2(app.tree, 0); return hit ? abs(hit) : null })(),
    }
  })
  console.log('DUMP =', JSON.stringify(out, null, 1))
})
