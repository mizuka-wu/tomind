/**
 * tomind OpenAPI 服务 — headless 命令执行面
 *
 * 架构铁律「数据与渲染分离」的服务端落地：文档更新一律走 executeCommand，
 * 与编辑器 UI 同一条命令契约。零运行时依赖（node:http + vite 打包）。
 *
 * 存储：DATA_DIR（默认 ./data）下每 sheet 一个 JSON（{ doc }）。
 * undo/redo 依赖内存中的 history 栈：进程重启后 history 清空（doc 保留）。
 */
import http from 'node:http'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { NodeDesc } from '@tomind/schema'
import { createHeadlessWorkbook, type HeadlessWorkbook } from '@tomind/host'
import { createLogger, setLogSink, consoleSink } from '@tomind/log'

const PORT = Number(process.env.PORT ?? 8790)
const DATA_DIR = process.env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname

// ==================== 存储 ====================

const sheetFile = (id: string): string => join(DATA_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`)

interface Stored { rev: number; doc: NodeDesc }

const readStored = (id: string): Stored | null => {
  try {
    const raw = JSON.parse(readFileSync(sheetFile(id), 'utf8'))
    return { rev: Number(raw.rev) || 0, doc: raw.doc as NodeDesc }
  } catch {
    return null
  }
}

const writeStored = (id: string, doc: NodeDesc, rev: number): void => {
  mkdirSync(DATA_DIR, { recursive: true })
  const tmp = sheetFile(id) + '.tmp'
  writeFileSync(tmp, JSON.stringify({ rev, doc }))
  renameSync(tmp, sheetFile(id)) // 原子落盘
}

// ==================== 写保护 ====================
// per-sheet 串行锁：读 body→校验 rev→执行→落盘 作为整体互斥，
// 不同 sheet 互不阻塞。配合 ifRev 乐观锁（客户端防覆盖）双保险。

const locks = new Map<string, Promise<unknown>>()

function withSheetLock<T>(id: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.then(() => undefined, () => undefined)
  locks.set(id, tail)
  void tail.finally(() => { if (locks.get(id) === tail) locks.delete(id) })
  return run
}

class PayloadTooLarge extends Error {}

/** 乐观锁校验：body.ifRev（数字）与当前 rev 不符 → 返回冲突响应体 */
const revConflict = (body: { ifRev?: unknown }, cur: number): object | null =>
  typeof body.ifRev === 'number' && body.ifRev !== cur
    ? { error: 'rev-conflict', expected: body.ifRev, current: cur }
    : null

// workbook 缓存：命令语义 + undo 栈连续性都在实例上
const instances = new Map<string, HeadlessWorkbook>()

const getWorkbook = (id: string): HeadlessWorkbook | null => {
  let wb = instances.get(id)
  if (wb) return wb
  const stored = readStored(id)
  if (!stored) return null
  wb = createHeadlessWorkbook(stored.doc)
  instances.set(id, wb)
  return wb
}

// 命令目录（供 openapi.json 枚举）：空壳 doc 装配一次，只取命令名表
const EMPTY_DOC_PLACEHOLDER: NodeDesc = { id: 'x', type: 'topic', attrs: {}, children: {} }
const COMMAND_CATALOG = createHeadlessWorkbook(EMPTY_DOC_PLACEHOLDER).listCommands()

// ==================== OpenAPI ====================

const openapiDoc = (): object => ({
  openapi: '3.0.3',
  info: { title: 'tomind Sheet API', version: '0.1.0', description: 'headless 命令执行面：任何编辑器修改的等价更新入口' },
  paths: {
    '/sheets/{id}': {
      get: { summary: '读取文档', parameters: [idParam] },
      put: { summary: '创建/整文档覆盖（新 sheet 的唯一创建入口）；可选 ifRev 乐观锁，冲突 409', parameters: [idParam],
        requestBody: jsonBody({ type: 'object', required: ['doc'], properties: { doc: { type: 'object', description: 'NodeDesc' }, ifRev: revProp } }) },
    },
    '/sheets/{id}/commands': {
      post: { summary: '执行一条命令（编辑器同款命令契约）', parameters: [idParam],
        requestBody: jsonBody({ type: 'object', required: ['name'], properties: { name: { type: 'string', enum: COMMAND_CATALOG }, args: {}, wantDoc: { type: 'boolean', description: '为 true 时响应携带最新 doc' }, ifRev: revProp } }) },
    },
    '/sheets/{id}/{action}': {
      post: { summary: 'history 操作（body 可带 ifRev）', parameters: [idParam, { name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['undo', 'redo'] } }] },
    },
  },
  components: { schemas: { DocumentResponse: { type: 'object', properties: { id: { type: 'string' }, doc: { type: 'object' } } } } },
})

const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
const revProp = { type: 'number', description: '乐观锁：携带则要求与服务端当前 rev 一致，否则 409 rev-conflict' }
const jsonBody = (schema: object): object => ({ required: true, content: { 'application/json': { schema } } })

// ==================== HTTP ====================

interface Res { statusCode: number; setHeader: (k: string, v: string) => void; end: (b?: string) => void }

const send = (res: Res, code: number, body: unknown): void => {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

const MAX_BODY = Number(process.env.MAX_BODY_BYTES ?? 2 * 1024 * 1024) // 2MB

const readBody = (req: NodeJS.ReadableStream): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (c: unknown) => {
      raw += String(c)
      if (raw.length > MAX_BODY) { raw = ''; reject(new PayloadTooLarge()) }
    })
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}) } catch (e) { reject(e) } })
    req.on('error', reject)
  })

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const seg = url.pathname.split('/').filter(Boolean)
  void handle(req.method ?? 'GET', seg, req, res).catch((err) => (err instanceof PayloadTooLarge ? send(res, 413, { error: 'payload too large' }) : send(res, 500, { error: String(err) })))
})

const apiLog = createLogger('api.http')
if (process.env.API_LOG) setLogSink(consoleSink)

async function handle(method: string, seg: string[], req: NodeJS.ReadableStream, res: Res): Promise<void> {
  apiLog.log('route', { method, seg })
  if (method === 'GET' && seg[0] === 'openapi.json') return send(res, 200, openapiDoc())
  if (method === 'GET' && seg.length === 1 && seg[0] === 'healthz') return send(res, 200, { ok: true, commands: COMMAND_CATALOG.length })

  if (seg[0] !== 'sheets') return send(res, 404, { error: 'not found' })
  const id = seg[1]
  if (!id) return send(res, 400, { error: 'sheet id required' })

  // GET /sheets/:id —— 同步读快照（readStored 单 tick，rev+doc 天然一致）
  if (method === 'GET' && seg.length === 2) {
    const stored = readStored(id)
    if (!stored) return send(res, 404, { error: 'sheet not found' })
    return send(res, 200, { id, rev: stored.rev, doc: stored.doc })
  }

  // PUT /sheets/:id —— 创建/覆盖（锁内：ifRev 校验 → 落盘 rev+1 → 重建实例）
  if (method === 'PUT' && seg.length === 2) {
    return withSheetLock(id, async () => {
      const body = await readBody(req) as { doc?: NodeDesc; ifRev?: unknown }
      if (!body?.doc?.id) return send(res, 400, { error: 'body.doc (NodeDesc) required' })
      const cur = readStored(id)?.rev ?? 0
      const conflict = revConflict(body, cur)
      if (conflict) return send(res, 409, conflict)
      const rev = cur + 1
      writeStored(id, body.doc, rev)
      instances.set(id, createHeadlessWorkbook(body.doc))
      return send(res, 201, { id, ok: true, rev })
    })
  }

  // POST /sheets/:id/commands —— 锁内：执行 + 落盘 + rev 递增原子化
  if (method === 'POST' && seg[2] === 'commands') {
    return withSheetLock(id, async () => {
      const body = await readBody(req) as { name?: string; args?: unknown; wantDoc?: boolean; ifRev?: unknown }
      if (!body?.name) return send(res, 400, { error: 'body.name required' })
      const wb = getWorkbook(id)
      if (!wb) return send(res, 404, { error: 'sheet not found' })
      const cur = readStored(id)?.rev ?? 0
      const conflict = revConflict(body, cur)
      if (conflict) return send(res, 409, conflict)
      const ok = wb.executeCommand(body.name, body.args)
      if (!ok) return send(res, 422, { ok, rev: cur })
      const rev = cur + 1
      writeStored(id, wb.getDoc(), rev)
      return send(res, 200, { ok, rev, ...(body.wantDoc ? { doc: wb.getDoc() } : {}) })
    })
  }

  // POST /sheets/:id/undo | redo
  if (method === 'POST' && (seg[2] === 'undo' || seg[2] === 'redo')) {
    return withSheetLock(id, async () => {
      const body = await readBody(req) as { ifRev?: unknown }
      const wb = getWorkbook(id)
      if (!wb) return send(res, 404, { error: 'sheet not found' })
      const cur = readStored(id)?.rev ?? 0
      const conflict = revConflict(body, cur)
      if (conflict) return send(res, 409, conflict)
      const ok = wb.executeCommand(`history.${seg[2]}`)
      if (!ok) return send(res, 422, { ok, rev: cur })
      const rev = cur + 1
      writeStored(id, wb.getDoc(), rev)
      return send(res, 200, { ok, rev, doc: wb.getDoc() })
    })
  }

  return send(res, 404, { error: 'not found' })
}

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`tomind api listening :${PORT} (data: ${DATA_DIR}, commands: ${COMMAND_CATALOG.length})`)
  })
}

export { server }
