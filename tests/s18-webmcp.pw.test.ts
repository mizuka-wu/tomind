/**
 * S18 WebMCP e2e：demo 页注册的 MCP tools 全生命周期——
 * getTools 发现 / get_state 读树 / execute_command 编辑落库 / set_doc 夹具注入 /
 * add_sheet+switch_sheet 多画布
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

async function callTool(page: Page, name: string, input: Record<string, unknown> = {}) {
  return page.evaluate(async ([toolName, args]) => {
    const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
    if (!mc) return { __err: 'no modelContext' }
    const tools = await mc.getTools()
    const tool = tools.find((t: any) => t.name === toolName)
    if (!tool) return { __err: 'tool not found: ' + toolName }
    const raw = await mc.executeTool(tool, args)
    try { return JSON.parse(raw) } catch { return raw }
  }, [name, input])
}

test('WebMCP tools 注册与全链调用', async ({ page }) => {
  await boot(page)

  // 1) 发现
  const names = await page.evaluate(async () => {
    const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
    if (!mc) return []
    return (await mc.getTools()).map((t: any) => t.name)
  })
  for (const n of ['tomind_get_state', 'tomind_list_commands', 'tomind_execute_command', 'tomind_set_doc', 'tomind_add_sheet', 'tomind_switch_sheet']) {
    expect(names, `tool ${n} 应已注册`).toContain(n)
  }

  // 2) get_state 读树
  const st = await callTool(page, 'tomind_get_state')
  expect(st.tree?.id).toBeTruthy()
  expect(Array.isArray(st.tree?.children)).toBe(true)
  const rootId = st.tree.id as string

  // 3) list_commands 自描述目录
  const cmds = await callTool(page, 'tomind_list_commands')
  const cmdNames: string[] = (cmds.commands ?? []).map((c: any) => c.name)
  expect(cmdNames).toContain('topic.addChild')
  expect(cmdNames).toContain('topic.setHyperlink')

  // 4) execute_command 编辑落库（并回树验证）
  const add = await callTool(page, 'tomind_execute_command', { command: 'topic.addChild', args: { nodeId: rootId, title: 'WebMCP子题' } })
  expect(add.success).toBe(true)
  const flat = JSON.stringify(add.tree ?? {})
  expect(flat).toContain('WebMCP子题')
  // 与编辑器 state 一致性
  const inEditor = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return JSON.stringify(doc).includes('WebMCP子题')
  })
  expect(inEditor).toBe(true)

  // 5) set_doc 夹具注入
  const set = await callTool(page, 'tomind_set_doc', { tree: { title: '夹具根', children: [{ title: '甲' }, { title: '乙', children: [{ title: '乙一' }] }] } })
  expect(set.success).toBe(true)
  await page.waitForTimeout(300)
  const nowTitle = await page.evaluate(() => String((window as any).__tomind.workbook.getActiveSheet().state.doc.attrs?.title))
  expect(nowTitle).toBe('夹具根')

  // 6) add_sheet + switch_sheet 多画布
  const addS = await callTool(page, 'tomind_add_sheet', { name: 'WebMCP 画布', tree: { title: '新画布根' } })
  expect(addS.success).toBe(true)
  expect(addS.sheetId).toBeTruthy()
  const st2 = await callTool(page, 'tomind_get_state')
  expect((st2.sheets ?? []).map((s: any) => s.id)).toContain(addS.sheetId)
  // 切回原画布
  const sw = await callTool(page, 'tomind_switch_sheet', { sheetId: 'sheet-1' })
  expect(sw.success).toBe(true)
})
