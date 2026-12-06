/**
 * @tomind/starter-api — OpenAPI 套件
 *
 * HeadlessEditor 的 HTTP 面：OpenAPI 3.0 文档、per-sheet 串行锁、
 * ifRev 乐观锁、批量命令、CORS。零第三方运行时依赖（node:http）。
 *
 * 用法（宿主壳）：
 *   import { startApi } from '@tomind/starter-api'
 *   startApi({ port: 8790, dataDir: './data' })
 *
 * 写保护：per-sheet 锁（读body→校验→执行→落盘整块互斥）+ ifRev 乐观锁
 * （409 rev-conflict）+ body 限额（413）。认证归网关层，不在本套件。
 */
import http from 'node:http'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { NodeDesc } from '@tomind/schema'
import type { Extension } from '@tomind/extension'
import { createLogger } from '@tomind/log'
import { HeadlessEditor } from '@tomind/starter-headless'
import { COMMAND_DOCS } from './command-catalog'

const apiLog = createLogger('api.kit')

/** 命令中文目录（desc/args/returns）——AI 接入文档元数据 */
export { COMMAND_DOCS, type CommandDoc } from './command-catalog'

export interface ApiOptions {
  port?: number
  dataDir: string
  maxBodyBytes?: number
  /** 覆盖 headless 数据扩展集 */
  extensions?: Extension[]
  logger?: boolean
}

interface Stored { rev: number; doc: NodeDesc }

class PayloadTooLarge extends Error {}

export function createApiServer(options: ApiOptions): http.Server {
  const DATA_DIR = options.dataDir
  const MAX_BODY = options.maxBodyBytes ?? 2 * 1024 * 1024

  // ==================== 存储 ====================

  const sheetFile = (id: string): string => join(DATA_DIR, `${id.replace(/[^a-zA-Z0-9_-]/g, '')}.json`)

  const readStored = (): ((id: string) => Stored | null) => (id) => {
    try {
      const raw = JSON.parse(readFileSync(sheetFile(id), 'utf8'))
      return { rev: Number(raw.rev) || 0, doc: raw.doc as NodeDesc }
    } catch {
      return null
    }
  }
  const stored = readStored()

  const writeStored = (id: string, doc: NodeDesc, rev: number): void => {
    mkdirSync(DATA_DIR, { recursive: true })
    const tmp = sheetFile(id) + '.tmp'
    writeFileSync(tmp, JSON.stringify({ rev, doc }))
    renameSync(tmp, sheetFile(id)) // 原子落盘
  }

  // ==================== 写保护 ====================

  const locks = new Map<string, Promise<unknown>>()

  function withSheetLock<T>(id: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = locks.get(id) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => undefined, () => undefined)
    locks.set(id, tail)
    void tail.finally(() => { if (locks.get(id) === tail) locks.delete(id) })
    return run
  }

  const revConflict = (body: { ifRev?: unknown }, cur: number): object | null =>
    typeof body.ifRev === 'number' && body.ifRev !== cur
      ? { error: 'rev-conflict', expected: body.ifRev, current: cur }
      : null

  // ==================== 实例与命令目录 ====================

  const instances = new Map<string, HeadlessEditor>()

  const getEditor = (id: string): HeadlessEditor | null => {
    let ed = instances.get(id)
    if (ed) return ed
    const s = stored(id)
    if (!s) return null
    ed = new HeadlessEditor({ doc: s.doc, extensions: options.extensions })
    instances.set(id, ed)
    return ed
  }

  const EMPTY_DOC: NodeDesc = { id: 'x', type: 'topic', attrs: {}, children: {} }
  const COMMAND_CATALOG = new HeadlessEditor({ doc: EMPTY_DOC, extensions: options.extensions }).listCommands()

  // ==================== OpenAPI ====================

  const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } }
  const revProp = { type: 'number', description: '乐观锁：携带则要求与服务端当前 rev 一致，否则 409 rev-conflict' }
  const jsonBody = (schema: object): object => ({ required: true, content: { 'application/json': { schema } } })

  const openapiDoc = (): object => ({
    openapi: '3.0.3',
    info: { title: 'tomind Sheet API', version: '0.1.0', description: 'headless 命令执行面：任何编辑器修改的等价更新入口' },
    // 命令目录：中文名 + 参数形状 + 返回语义（编辑器命令契约的自描述面）
    'x-commands': COMMAND_CATALOG.map((name) => ({
      name,
      ...(COMMAND_DOCS[name] ?? { desc: '（未编目：新命令请补 startkits/api/src/command-catalog.ts）', args: {}, returns: '写命令：成功 200 {ok:true, rev}' }),
    })),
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
      '/sheets/{id}/commands/batch': {
        post: { summary: '批量顺序执行命令：一次锁一次落盘（history 逐步，undo 逐条回退）；单条失败不中断', parameters: [idParam],
          requestBody: jsonBody({ type: 'object', required: ['commands'], properties: {
            commands: { type: 'array', items: { type: 'object', required: ['name'], properties: { name: { type: 'string', enum: COMMAND_CATALOG }, args: {} } } },
            ifRev: revProp, wantDoc: { type: 'boolean' } } }) },
      },
      '/sheets/{id}/{action}': {
        post: { summary: 'history 操作（body 可带 ifRev）', parameters: [idParam, { name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['undo', 'redo'] } }] },
      },
    },
    components: { schemas: { DocumentResponse: { type: 'object', properties: { id: { type: 'string' }, rev: { type: 'number' }, doc: { type: 'object' } } } } },
  })

  // ==================== HTTP ====================

  interface Res { statusCode: number; setHeader: (k: string, v: string) => void; end: (b?: string) => void }

  const send = (res: Res, code: number, body: unknown): void => {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json')
    // CORS：局域网自服务 API（认证与来源收紧归网关层）
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,OPTIONS')
    res.end(JSON.stringify(body))
  }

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
    if (req.method === 'OPTIONS') { send(res, 204, {}); return }
    const seg = url.pathname.split('/').filter(Boolean)
    void handle(req.method ?? 'GET', seg, req, res).catch((err) =>
      (err instanceof PayloadTooLarge ? send(res, 413, { error: 'payload too large' }) : send(res, 500, { error: String(err) })))
  })

  async function handle(method: string, seg: string[], req: NodeJS.ReadableStream, res: Res): Promise<void> {
    if (method === 'GET' && seg[0] === 'openapi.json') return send(res, 200, openapiDoc())
    if (method === 'GET' && seg.length === 1 && seg[0] === 'healthz') return send(res, 200, { ok: true, commands: COMMAND_CATALOG.length })

    if (seg[0] !== 'sheets') return send(res, 404, { error: 'not found' })
    const id = seg[1]
    if (!id) return send(res, 400, { error: 'sheet id required' })

    if (method === 'GET' && seg.length === 2) {
      const s = stored(id)
      if (!s) return send(res, 404, { error: 'sheet not found' })
      return send(res, 200, { id, rev: s.rev, doc: s.doc })
    }

    if (method === 'PUT' && seg.length === 2) {
      return withSheetLock(id, async () => {
        const body = await readBody(req) as { doc?: NodeDesc; ifRev?: unknown }
        if (!body?.doc?.id) return send(res, 400, { error: 'body.doc (NodeDesc) required' })
        const cur = stored(id)?.rev ?? 0
        const conflict = revConflict(body, cur)
        if (conflict) return send(res, 409, conflict)
        const rev = cur + 1
        writeStored(id, body.doc, rev)
        instances.set(id, new HeadlessEditor({ doc: body.doc, extensions: options.extensions }))
        return send(res, 201, { id, ok: true, rev })
      })
    }

    // batch 在单条之前判定（/commands 前缀会吞 /commands/batch）
    if (method === 'POST' && seg[2] === 'commands' && seg[3] === 'batch') {
      return withSheetLock(id, async () => {
        const body = await readBody(req) as { commands?: { name?: string; args?: unknown }[]; ifRev?: unknown; wantDoc?: boolean }
        if (!Array.isArray(body?.commands) || body.commands.length === 0) {
          return send(res, 400, { error: 'body.commands (non-empty array) required' })
        }
        const ed = getEditor(id)
        if (!ed) return send(res, 404, { error: 'sheet not found' })
        const cur = stored(id)?.rev ?? 0
        const conflict = revConflict(body, cur)
        if (conflict) return send(res, 409, conflict)
        const results: { name: string; ok: boolean }[] = []
        let anyOk = false
        for (const c of body.commands) {
          if (!c?.name) { results.push({ name: String(c?.name ?? ''), ok: false }); continue }
          const ok = ed.executeCommand(c.name, c.args)
          if (ok) anyOk = true
          results.push({ name: c.name, ok })
        }
        if (!anyOk) return send(res, 422, { ok: false, results, rev: cur })
        const rev = cur + 1
        writeStored(id, ed.getDoc(), rev)
        return send(res, 200, { ok: results.every((r) => r.ok), results, rev, ...(body.wantDoc ? { doc: ed.getDoc() } : {}) })
      })
    }

    if (method === 'POST' && seg[2] === 'commands') {
      return withSheetLock(id, async () => {
        const body = await readBody(req) as { name?: string; args?: unknown; wantDoc?: boolean; ifRev?: unknown }
        if (!body?.name) return send(res, 400, { error: 'body.name required' })
        const ed = getEditor(id)
        if (!ed) return send(res, 404, { error: 'sheet not found' })
        const cur = stored(id)?.rev ?? 0
        const conflict = revConflict(body, cur)
        if (conflict) return send(res, 409, conflict)
        const ok = ed.executeCommand(body.name, body.args)
        if (!ok) return send(res, 422, { ok, rev: cur })
        const rev = cur + 1
        writeStored(id, ed.getDoc(), rev)
        return send(res, 200, { ok, rev, ...(body.wantDoc ? { doc: ed.getDoc() } : {}) })
      })
    }

    if (method === 'POST' && (seg[2] === 'undo' || seg[2] === 'redo')) {
      return withSheetLock(id, async () => {
        const body = await readBody(req) as { ifRev?: unknown }
        const ed = getEditor(id)
        if (!ed) return send(res, 404, { error: 'sheet not found' })
        const cur = stored(id)?.rev ?? 0
        const conflict = revConflict(body, cur)
        if (conflict) return send(res, 409, conflict)
        const ok = ed.executeCommand(`history.${seg[2]}`)
        if (!ok) return send(res, 422, { ok, rev: cur })
        const rev = cur + 1
        writeStored(id, ed.getDoc(), rev)
        return send(res, 200, { ok, rev, doc: ed.getDoc() })
      })
    }

    return send(res, 404, { error: 'not found' })
  }

  if (options.logger) apiLog.log('kit.start', { dataDir: DATA_DIR, commands: COMMAND_CATALOG.length })
  return server
}

/** 建服 + 监听，返回 server（host 壳一行起服务） */
export function startApi(options: ApiOptions & { port?: number }): http.Server {
  const server = createApiServer(options)
  server.listen(options.port ?? 8790, () => {
    console.log(`tomind api listening :${options.port ?? 8790} (data: ${options.dataDir})`)
  })
  return server
}
