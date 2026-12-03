/**
 * fixtures/ 弹药验收：scripts/fixture_forge.py 锻造的 17 发 .xmind 必须
 * 被 tomind parseXMind 按 manifest.json 声明的槽位口径读出。
 * 这是 SB 对拍（render-compare / 桌面 headless）的前置验收——弹药先要自家引擎咽得下。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseXMind } from '@tomind/formats/xmind'
import type { ModelNode } from '@tomind/formats/model-to-node'

const ROOT = join(__dirname, '..')

interface ManifestEntry {
  file: string
  targets: string[]
  expect: Record<string, number>
}
const manifest: { fixtures: ManifestEntry[] } = JSON.parse(
  readFileSync(join(ROOT, 'fixtures/manifest.json'), 'utf8')
)

/** 遍历六槽全树 */
function walk(n: ModelNode, fn: (n: ModelNode) => void): void {
  fn(n)
  n.children.forEach((c) => walk(c, fn))
  for (const slot of [n.callouts, n.detached, n.summaries, n.boundaries] as const) {
    ;(slot ?? []).forEach((c) => walk(c, fn))
  }
}

/** 统计各槽位发生数（slot entry 计 1，其子树继续走） */
function tally(root: ModelNode) {
  let callouts = 0
  let boundaries = 0
  let summaries = 0
  let detachedRoot = 0
  let detachedNested = 0
  let relationships = 0
  let markers = 0
  let depth = 0
  let attachedTotal = 0
  const attachedWalk = (n: ModelNode, d: number): void => {
    attachedTotal += 1
    depth = Math.max(depth, d)
    n.children.forEach((c) => attachedWalk(c, d + 1))
  }
  attachedWalk(root, 0)
  walk(root, (n) => {
    callouts += n.callouts?.length ?? 0
    boundaries += n.boundaries?.length ?? 0
    summaries += n.summaries?.length ?? 0
    relationships += n.relationships?.length ?? 0
    markers += n.markers?.length ?? 0
  })
  detachedRoot = root.detached?.length ?? 0
  walk(root, (n) => {
    if (n !== root) detachedNested += n.detached?.length ?? 0
  })
  return {
    attached_main: root.children.length,
    nodes_total: attachedTotal,
    callouts,
    boundaries,
    summaries,
    detached_root: detachedRoot,
    detached_nested: detachedNested,
    relationships,
    markers,
    depth,
  }
}

/** 所有 callout 子树的节点总数（含 callout 自身，去重）——SB 全递归解析的节点数对账口径 */
function calloutSubtreeCount(root: ModelNode): number {
  const seen = new Set<string>()
  const sub = (n: ModelNode): void => {
    if (seen.has(n.id)) return
    seen.add(n.id)
    n.children.forEach(sub)
    ;(n.callouts ?? []).forEach(sub)
    ;(n.detached ?? []).forEach(sub)
  }
  const visit = (n: ModelNode): void => {
    ;(n.callouts ?? []).forEach(sub)
    ;[...n.children, ...(n.callouts ?? []), ...(n.detached ?? []),
      ...(n.summaries ?? []), ...(n.boundaries ?? [])].forEach(visit)
  }
  visit(root)
  return seen.size
}

describe('fixtures/ 弹药库（fixture_forge 产物）', () => {
  it.each(manifest.fixtures)('$file', async (f) => {
    const buf = readFileSync(join(ROOT, 'fixtures', f.file))
    const tree = await parseXMind(new Uint8Array(buf))
    const t = tally(tree.root)
    for (const [key, want] of Object.entries(f.expect)) {
      if (key === 'num_right') {
        expect(tree.root.unbalancedRightNumber, `${f.file} num_right`).toBe(want)
      } else if (key === 'callout_sub_nodes') {
        expect(calloutSubtreeCount(tree.root), `${f.file} callout_sub_nodes`).toBe(want)
      } else {
        expect(t[key as keyof typeof t], `${f.file} ${key}`).toBe(want)
      }
    }
    // 全弹通用底线：解析不抛错且根有标题
    expect(tree.root.title.length).toBeGreaterThan(0)
  })
})
