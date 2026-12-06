/**
 * 服务端模式闭环 e2e：真起 @tomind/api（dist），
 * 双向验证 —— 编辑器命令上报服务端、服务端外部写回流到编辑器加载。
 */
import { test, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

const API = 'http://127.0.0.1:8795'
let proc: ChildProcess | undefined
let dataDir: string

const leaf = (id: string, title: string) => ({ id, type: 'topic', attrs: { title }, children: { attached: [] } })
const makeDoc = () => ({
  id: 'root', type: 'topic', attrs: { title: '根' },
  children: { attached: [leaf('c1', '甲'), leaf('c2', '乙')] },
})

const api = async (method: string, path: string, body?: unknown) =>
  fetch(API + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'tomind-sync-e2e-'))
  proc = spawn('node', [resolve(import.meta.dirname, '../apps/api/dist/server.js')], {
    env: { ...process.env, PORT: '8795', DATA_DIR: dataDir },
    stdio: 'ignore',
  })
  await expect
    .poll(async () => { try { return (await api('GET', '/healthz')).ok } catch { return false } }, { timeout: 15_000 })
    .toBe(true)
})

test.afterAll(() => {
  proc?.kill()
  rmSync(dataDir, { recursive: true, force: true })
})

test('编辑器命令实时上报服务端（含 undo 同步）', async ({ page }) => {
  await api('PUT', '/sheets/e2e1', { doc: makeDoc() })
  await page.goto('/?server=http://127.0.0.1:8795&sheet=e2e1')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })

  await page.evaluate(() => {
    ;(window as any).__tomind.workbook.executeCommand('topic.addChild', { nodeId: 'c1', title: '同步孩' })
  })
  await expect
    .poll(async () => {
      const body = await (await api('GET', '/sheets/e2e1')).json()
      return JSON.stringify(body.doc).includes('同步孩')
    }, { timeout: 10_000 })
    .toBe(true)

  // undo 同样同步：服务端子题消失、rev 继续递增
  await page.evaluate(() => {
    ;(window as any).__tomind.workbook.executeCommand('history.undo')
  })
  await expect
    .poll(async () => {
      const body = await (await api('GET', '/sheets/e2e1')).json()
      return JSON.stringify(body.doc).includes('同步孩')
    }, { timeout: 10_000 })
    .toBe(false)
})

test('服务端外部写 → 编辑器加载可见', async ({ page }) => {
  await api('PUT', '/sheets/e2e2', { doc: makeDoc() })
  const cmd = await api('POST', '/sheets/e2e2/commands', { name: 'boundary.add', args: { nodeId: 'c1' } })
  expect(cmd.status).toBe(200)

  await page.goto('/?server=http://127.0.0.1:8795&sheet=e2e2')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForFunction(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children.boundary ?? []).length === 1
  }, undefined, { timeout: 10_000, polling: 500 })
})
