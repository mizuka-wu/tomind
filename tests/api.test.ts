// @vitest-environment node
/**
 * OpenAPI 写保护回归锁：per-sheet 串行锁 + ifRev 乐观锁 + body 限额。
 * 真起 http server（端口 0），fetch 打真请求。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

let dataDir: string
let base = ''
let closeServer: () => Promise<void>

const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
  const resp = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: resp.status, json: (await resp.json().catch(() => ({}))) as Record<string, unknown> }
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'tomind-api-'))
  process.env.DATA_DIR = dataDir
  const m = await import('../apps/api/src/server')
  const srv = m.server
  await new Promise<void>((r) => srv.listen(0, r))
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  closeServer = () => new Promise<void>((r) => srv.close(() => r()))
})

afterAll(async () => {
  await closeServer?.()
  rmSync(dataDir, { recursive: true, force: true })
})

const leaf = (id: string, title: string) => ({ id, type: 'topic', attrs: { title }, children: { attached: [] } })
const doc = { id: 'root', type: 'topic', attrs: { title: 'T' }, children: { attached: [leaf('c1', '甲'), leaf('c2', '乙')] } }

describe('api 写保护', () => {
  it('PUT 建档返回 rev=1', async () => {
    const r = await req('PUT', '/sheets/t1', { doc })
    expect(r.status).toBe(201)
    expect(r.json.rev).toBe(1)
  })

  it('并发命令串行化：rev 严格连续递增，无丢写', async () => {
    const rs = await Promise.all(
      [0, 1, 2, 3].map((i) => req('POST', '/sheets/t1/commands', { name: 'topic.addChild', args: { nodeId: 'c1', title: `并${i}` } })),
    )
    expect(rs.every((r) => r.status === 200)).toBe(true)
    expect(rs.map((r) => r.json.rev as number).sort((a, b) => a - b)).toEqual([2, 3, 4, 5])
    const get = await req('GET', '/sheets/t1')
    const kids = (get.json.doc as never as { children: { attached: { children: { attached: { attrs: { title: string } }[] } }[] } }).children.attached[0].children.attached
    expect(kids.length).toBe(4) // 无丢写
    expect(get.json.rev).toBe(5)
  })

  it('ifRev 乐观锁：旧 rev 的请求 409 rev-conflict', async () => {
    const r = await req('POST', '/sheets/t1/commands', { name: 'topic.addChild', args: { nodeId: 'c1', title: '抢' }, ifRev: 1 })
    expect(r.status).toBe(409)
    expect(r.json.error).toBe('rev-conflict')
    expect(r.json.current).toBe(5)
  })

  it('并发同 ifRev：恰好一个成功一个 409', async () => {
    const rs = await Promise.all(
      [0, 1].map(() => req('POST', '/sheets/t1/commands', { name: 'topic.addChild', args: { nodeId: 'c2', title: '夺' }, ifRev: 5 })),
    )
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('undo 也走锁与 rev 递增', async () => {
    const before = await req('GET', '/sheets/t1')
    const r = await req('POST', '/sheets/t1/undo')
    expect(r.status).toBe(200)
    expect(r.json.rev).toBe(Number(before.json.rev) + 1)
  })
})
