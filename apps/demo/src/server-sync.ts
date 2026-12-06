/**
 * demo 服务端模式 — 编辑器命令实时同步到 @tomind/api
 *
 * 铁律闭环演示：UI 改动全部经 executeCommand（数据与渲染分离契约面），
 * 宿主订阅 command:executed 把数据命令重放到服务端 OpenAPI。
 *
 * URL 参数：?server=http://host:port  [&sheet=demo]
 */
import type { NodeDesc } from '@tomind/schema'

interface CommandBus {
  on: (event: string, handler: (data: unknown) => void) => void
}

/** 同步白名单：纯数据命令（UI/交互命令不同步） */
const SYNC_PREFIXES = ['topic.', 'boundary.', 'summary.', 'relationship.', 'node.', 'style.', 'history.', 'collapse.', 'editor.applyStyle', 'labels.']
const SYNC_EXCLUDE = new Set(['topic.edit', 'topic.editLabels'])

export async function serverLoadDoc(base: string, id: string, fallback: NodeDesc): Promise<NodeDesc> {
  const get = await fetch(`${base}/sheets/${id}`)
  if (get.ok) {
    const body = await get.json() as { doc: NodeDesc }
    console.log(`[sync] loaded server doc ${id} rev=${(body as { rev?: number }).rev}`)
    return body.doc
  }
  const put = await fetch(`${base}/sheets/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc: fallback }),
  })
  if (put.ok) console.log(`[sync] created server sheet ${id} from local doc`)
  else console.warn(`[sync] cannot create server sheet ${id}:`, put.status)
  return fallback
}

export async function installServerSync(bus: CommandBus, base: string, id: string): Promise<void> {
  let rev = -1
  try {
    const get = await fetch(`${base}/sheets/${id}`)
    if (get.ok) rev = (await get.json() as { rev: number }).rev
  } catch { /* 服务端模式降级为只读展示 */ }
  console.log(`[sync] attached ${id} rev=${rev}`)

  const queue: { name: string; args: unknown }[] = []
  let running = false

  const pump = async (): Promise<void> => {
    if (running) return
    running = true
    while (queue.length > 0) {
      const cmd = queue[0]
      try {
        const resp = await fetch(`${base}/sheets/${id}/commands`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: cmd.name, args: cmd.args, ifRev: rev }),
        })
        if (resp.ok) {
          rev = (await resp.json() as { rev: number }).rev
          queue.shift() // 成功才出队
        } else if (resp.status === 409) {
          // 外部写过：刷新基线。本地视图可能与服务端分歧 —— v1 单客户端，记日志
          console.warn('[sync] rev conflict, rebasing rev from server; local divergence possible')
          const get = await fetch(`${base}/sheets/${id}`)
          if (get.ok) rev = (await get.json() as { rev: number }).rev
          queue.shift()
        } else {
          // 422 服务端不识别/空操作、其它错误：丢弃该条继续（v1 尽力同步）
          console.warn(`[sync] server rejected ${cmd.name}: ${resp.status}`)
          queue.shift()
        }
      } catch (err) {
        console.warn('[sync] network error, dropping queue:', err)
        queue.length = 0
      }
    }
    running = false
  }

  bus.on('command:executed', (data) => {
    const { name, args } = (data ?? {}) as { name?: string; args?: unknown }
    if (!name || !SYNC_PREFIXES.some((p) => name.startsWith(p)) || SYNC_EXCLUDE.has(name)) return
    // 参数可能携带视图对象（cycle），不可序列化则跳过
    try { JSON.stringify({ args }) } catch { return }
    queue.push({ name, args })
    void pump()
  })
}
