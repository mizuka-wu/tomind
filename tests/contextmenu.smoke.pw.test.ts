/**
 * 冒烟：收集制右键菜单真实渲染
 * 1. contextMenu.show 命令触发节点菜单 → 收集计算正确（root：有添加/复制、无删除无剪切）
 * 2. 点"添加子主题" → 模型节点 +1
 * 3. 鼠标右键画布空白角 → DOM 兜底 → canvas 组（适应画布）
 */
import { test, expect } from '@playwright/test'

test('收集制右键菜单：节点菜单计算 + 动作生效 + 空白区兜底', async ({ page }) => {
  await page.goto('/')
  await page.waitForSelector('.tomind-toolbar')

  const rootId: string = await page.evaluate(() =>
    (window as any).__tomind.workbook.getActiveSheet().state.doc.id)

  // ---- 1) 节点菜单（root）：走 contextMenu.show 命令，渲染/收集链全真 ----
  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.executeCommand('contextMenu.show', { x: 300, y: 300, targetId: id })
  }, rootId)

  const menu = page.locator('.tomind-context-menu')
  await expect(menu).toBeVisible({ timeout: 3000 })
  const text = await menu.innerText()
  console.log('MENU@root:\n' + text)
  expect(text).toContain('添加子主题')
  expect(text).toContain('复制')
  expect(text).not.toContain('删除')
  expect(text).not.toContain('剪切')

  // ---- 2) 添加子主题 → 模型 +1 ----
  const countNodes = () => page.evaluate(() => {
    const st = (window as any).__tomind.workbook.getActiveSheet().state
    return (st._nodeMap as Map<string, unknown>).size
  })
  const before = await countNodes()
  await menu.getByText('添加子主题').click()
  await expect(page.locator('.tomind-context-menu')).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await countNodes()).toBe(before + 1)

  // ---- 2b) 非根零子题节点菜单：重命名/上移/下移/剪切/删除齐，无折叠项 ----
  const targetId: string = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const out: { id: string; kids: number }[] = []
    const walk = (n: any) => {
      if (n.type === 'topic') out.push({ id: n.id, kids: (n.children?.attached ?? []).length })
      for (const c of n.children?.attached ?? []) walk(c)
    }
    walk(doc)
    return (out.find((n) => n.kids === 0) ?? out[out.length - 1]).id
  })
  await page.evaluate((id) => {
    ;(window as any).__tomind.workbook.executeCommand('contextMenu.show', { x: 320, y: 320, targetId: id })
  }, targetId)
  const menuN = page.locator('.tomind-context-menu')
  await expect(menuN).toBeVisible({ timeout: 3000 })
  const tN = await menuN.innerText()
  console.log('MENU@topic:\n' + tN)
  for (const want of ['添加子主题', '上移', '下移', '折叠', '重命名', '剪切', '删除', '复制']) {
    if (want === '折叠') expect(tN).not.toContain('折叠子树')
    else expect(tN).toContain(want)
  }
  // flaky 免疫锚（2026-12-11）：topic 右键后的渲染竞态窗里菜单可被
  // onDocDown(capture) 瞬时自关再重开，'可见即已挂监听'不保——以
  // contextMenu.show 开放通道为锚（可见+存活 250ms 才算状态就绪），
  // 不碰焦点链语义本身
  const escMenu = page.locator('.tomind-context-menu')
  await expect(escMenu).toBeVisible({ timeout: 3_000 })
  await page.waitForTimeout(250)
  await page.keyboard.press('Escape')
  await expect(page.locator('.tomind-context-menu')).toHaveCount(0)

  // ---- 3) 空白区：鼠标真右键画布角（y 避开 36px 顶栏带）----
  const canvas = page.locator('canvas').first()
  const box = await canvas.boundingBox()
  await page.mouse.click(box!.x + 10, box!.y + 60, { button: 'right' })
  const menu2 = page.locator('.tomind-context-menu')
  await expect(menu2).toBeVisible({ timeout: 3000 })
  const t2 = await menu2.innerText()
  console.log('MENU@canvas:\n' + t2)
  expect(t2).toContain('适应画布')
})
