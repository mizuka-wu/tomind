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
  const m = await import('../startkits/api/src/index')
  const srv = m.createApiServer({ dataDir })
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

  it('batch：顺序执行一次落盘，rev 只 +1', async () => {
    await req('PUT', '/sheets/t2', { doc })
    const r = await req('POST', '/sheets/t2/commands/batch', {
      commands: [
        { name: 'topic.addChild', args: { nodeId: 'c1', title: 'B1' } },
        { name: 'topic.addChild', args: { nodeId: 'c1', title: 'B2' } },
        { name: 'node.setStyle', args: { nodeId: 'c1', style: { fillColor: '#123456' } } },
      ],
      wantDoc: true,
    })
    expect(r.status).toBe(200)
    expect(r.json.ok).toBe(true)
    expect(r.json.rev).toBe(2) // 三条命令只 +1
    const doc2 = r.json.doc as never as { children: { attached: { children: { attached: unknown[] }, attrs: { style?: { fillColor?: string } } }[] } }
    const c1 = doc2.children.attached[0]
    expect(c1.children.attached.length).toBe(2)
    expect(c1.attrs.style?.fillColor).toBe('#123456')
  })

  it('batch 混入坏命令：ok=false 但好命令已生效，undo 逐步回退', async () => {
    const r = await req('POST', '/sheets/t2/commands/batch', {
      commands: [
        { name: 'topic.addChild', args: { nodeId: 'c2', title: 'G' } },
        { name: 'no.such.cmd', args: {} },
      ],
    })
    expect(r.status).toBe(200)
    expect(r.json.ok).toBe(false)
    expect(r.json.results).toEqual([{ name: 'topic.addChild', ok: true }, { name: 'no.such.cmd', ok: false }])
    // undo 一步只回一条命令（history 逐步语义）：回到 batch#1 落盘后状态（style 还在，G 没了）
    const u = await req('POST', '/sheets/t2/undo')
    expect(u.status).toBe(200)
    const c2 = (u.json.doc as never as { children: { attached: { children: { attached: unknown[] } }[] } }).children.attached[1]
    expect(c2.children.attached.length).toBe(0)
  })

  it('x-commands：extension 注册处 meta 经 kit 拼装透出，全目录有中文描述', async () => {
    const r = await req('GET', '/openapi.json')
    const xc = r.json['x-commands'] as { name: string; desc: string; args: Record<string, string>; returns: string }[]
    expect(xc.length).toBeGreaterThanOrEqual(38)
    expect(xc.every((c) => c.desc.length > 0 && !c.desc.includes('未编目'))).toBe(true)
    const del = xc.find((c) => c.name === 'topic.delete')
    expect(del.desc).toContain('删除')
    expect(del.args.promoteChildren).toContain('上提')
    // returns 兜底信封语义（注册处没写 returns 的命令由 kit 补 HTTP 信封）
    expect(xc.every((c) => c.returns.length > 0)).toBe(true)
  })

  it('undo 也走锁与 rev 递增', async () => {
    const before = await req('GET', '/sheets/t1')
    const r = await req('POST', '/sheets/t1/undo')
    expect(r.status).toBe(200)
    expect(r.json.rev).toBe(Number(before.json.rev) + 1)
  })
})
