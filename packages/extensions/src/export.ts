/**
 * ExportExtension — 导出能力插件（无 UI 依赖：命令/query 直调，浏览器与 Node 双环境）
 *
 * 文本通道（零 DOM，headless/node 直接可用）：
 *   query('export.markdown') → string
 *   query('export.opml')     → xml string
 *   query('export.freeplane')→ FreeMind xml string
 *   query('export.tree')     → doc → ModelNode 树（供宿主自行序列化）
 *
 * 图像通道（需宿主提供 leafer 实例：web = setup 内建；node = 宿主用 @leafer/node 起后端后
 * 覆盖注册 query('getLeaferApp')）：
 *   await query('export.image', { format?, scale?, width?, height?, padding?, fill?, fileName?, download? })
 *     → dataURL string（download:true 且浏览器环境时同时触发下载）
 *   Vana Cmd+Shift+P 快照键 → keymap 走 command 'export.image'
 *
 * 尺寸控制：scale（倍率，默认 2）与 width/height（像素上限，等比收缩）透传 leafer IExportOptions。
 */

import { createExtension } from '@tomind/core'
import type { ExtensionContext } from '@tomind/core'
import { exportMarkdown } from '@tomind/formats/markdown'
import { exportOPML } from '@tomind/formats/opml'
import { exportFreeMind } from '@tomind/formats/freemind'

/** doc 节点 → formats ModelNode */
function docToModel(n: any): any {
  const labelOf = (c: any) => String(c?.attrs?.text ?? c?.attrs?.title ?? c?.text ?? '')
  return {
    id: String(n.id),
    title: String(n.attrs?.title ?? ''),
    href: n.attrs?.link?.href ? String(n.attrs.link.href) : undefined,
    children: (n.children?.attached ?? []).map(docToModel),
    labels: (n.children?.label ?? []).map(labelOf).filter(Boolean),
    notes: n.attrs?.note ? String(n.attrs.note) : undefined,
  }
}

const treeOf = (ctx: ExtensionContext<any, any>) => {
  const state = ctx.getState?.() ?? (ctx.getWorkbook() as any)?.getActiveSheet?.()?.state
  const doc = state?.doc
  return doc ? { root: docToModel(doc) } : null
}

export interface ExportImageOptions {
  format?: 'png' | 'jpg'
  /** 倍率（默认 2） */
  scale?: number
  /** 输出像素上限（等比收缩） */
  width?: number
  height?: number
  padding?: number
  fill?: string
  fileName?: string
  /** 浏览器环境触发下载（默认 false） */
  download?: boolean
}

export const ExportExtension = createExtension({
  name: 'export',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    // ---------- 文本通道（headless/node 可用） ----------
    ctx.registerQueryHandler('export.tree', () => treeOf(ctx))
    ctx.registerQueryHandler('export.markdown', () => {
      const t = treeOf(ctx)
      return t ? exportMarkdown(t as never) : null
    })
    ctx.registerQueryHandler('export.opml', () => {
      const t = treeOf(ctx)
      return t ? exportOPML(t as never) : null
    })
    ctx.registerQueryHandler('export.freeplane', () => {
      const t = treeOf(ctx)
      return t ? exportFreeMind(t as never) : null
    })

    // ---------- 图像通道（宿主注入 leafer app：web 内建 / node 用 @leafer/node） ----------
    ctx.registerQueryHandler('export.image', async (params: unknown) => {
      const o = (params ?? {}) as ExportImageOptions
      const app = ctx.query<any>('getLeaferApp')
      if (!app?.tree?.export) return null
      const target = app.tree
      const opts: Record<string, unknown> = {}
      if (o.scale != null) opts.scale = o.scale
      if (o.width != null || o.height != null) opts.size = { width: o.width, height: o.height }
      if (o.padding != null) opts.padding = o.padding
      if (o.fill != null) opts.fill = o.fill
      const format = o.format === 'jpg' ? 'jpg' : 'png'
      if (o.download && typeof document !== 'undefined') {
        // 带文件名调用 = leafer 原生下载链路
        target.export(`${o.fileName || 'mindmap'}.${format}`, { ...opts, download: true })
        return null
      }
      const r = await target.export(format, opts)
      return typeof r === 'string' ? r : null
    })

    // ---------- 命令（键触发下载） ----------
    ctx.registerCommand<any>('export.image', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const o = (params ?? {}) as ExportImageOptions
      void ctx.query<Promise<string> | string | null>('export.image', { download: true, ...o })
      return true
    }, {
      desc: '导出当前画布为图片（浏览器下载；Cmd+Shift+P 键位）',
      args: {
        format: "'png' | 'jpg'，缺省 png",
        scale: 'number? — 输出倍率（默认 2）',
        width: 'number? — 输出宽像素上限',
        height: 'number? — 输出高像素上限',
        fileName: 'string? — 下载文件名（缺省 mindmap）',
      },
    })

    return () => {
      ctx.unregisterQueryHandler('export.tree')
      ctx.unregisterQueryHandler('export.markdown')
      ctx.unregisterQueryHandler('export.opml')
      ctx.unregisterQueryHandler('export.freeplane')
      ctx.unregisterQueryHandler('export.image')
      ctx.unregisterCommand('export.image')
    }
  },
})
