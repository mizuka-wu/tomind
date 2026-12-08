/**
 * ImageExtension — 主题图片（Vana insertImage，真值键 Shift+Cmd+I）
 *
 * - topic.setImage：写/清 attrs.image = { url, width?, height? }（空 url=清除）
 * - image.openPicker：本地文件选择 → dataURL 落库（读原图尺寸随存）
 * - 渲染：ImagePartViewDesc（center 位，支持后挂图动态创建）
 */

import { createExtension, parseArgs, Transaction } from '@tomind/core'
import type { ExtensionContext, SheetState } from '@tomind/core'
import { ImagePartViewDesc } from '@tomind/view'

interface SetImageArgs { nodeId?: string; url?: string; width?: number; height?: number }

const findNode = (doc: any, id: string): any => {
  let hit: any = null
  const walk = (n: any) => {
    if (hit || !n) return
    if (n.id === id) { hit = n; return }
    for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
  }
  walk(doc)
  return hit
}

export const ImageExtension = createExtension({
  name: 'image',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    ctx.registerPartView('image', ImagePartViewDesc)

    ctx.registerCommand<any>('topic.setImage', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { nodeId, url, width, height } = parseArgs<SetImageArgs>(params ?? {})
      const doc = state?.doc
      if (!doc) return false
      const ids = nodeId ? [nodeId]
        : (state.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id)
      if (ids.length === 0 || url === undefined) return false
      let touched = false
      let tr = new Transaction(doc)
      for (const id of ids as string[]) {
        const target = findNode(doc, id)
        if (!target) continue
        const before = (target.attrs?.image ?? null) as { url?: string } | null
        const next = url ? { url, ...(width ? { width } : {}), ...(height ? { height } : {}) } : null
        if ((before?.url ?? null) === (next?.url ?? null)) continue
        tr = tr.setAttrs(id, { image: next })
        touched = true
      }
      if (!touched) return false
      dispatch(tr)
      return true
    }, { desc: '给主题设置/清除图片（空 url=清除）；缺省作用当前选中', args: { nodeId: 'string? — 目标主题，缺省当前选中', url: 'string — 图片地址（http/dataURL）；空串清除', width: 'number? — 显示宽', height: 'number? — 显示高' } })

    // 本地文件选择器：file → dataURL（读原图尺寸随存）→ topic.setImage
    ctx.registerCommand('image.openPicker', (_state, dispatch) => {
      if (!dispatch) return true
      if (typeof document === 'undefined') return false
      const targetId = selectedTopicId()
      if (!targetId) return false
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = 'image/*'
      input.style.cssText = 'position:fixed;left:-9999px;'
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        input.remove()
        if (!file) return
        const reader = new FileReader()
        reader.addEventListener('load', () => {
          const url = String(reader.result ?? '')
          if (!url) return
          const probe = new window.Image()
          probe.addEventListener('load', () => {
            const scale = Math.min(1, 240 / Math.max(probe.naturalWidth, 1))
            ctx.executeCommand('topic.setImage', {
              nodeId: targetId,
              url,
              width: Math.round(probe.naturalWidth * scale),
              height: Math.round(probe.naturalHeight * scale),
            })
          })
          probe.addEventListener('error', () => {
            ctx.executeCommand('topic.setImage', { nodeId: targetId, url })
          })
          probe.src = url
        })
        reader.readAsDataURL(file)
      })
      document.body.appendChild(input)
      input.click()
      return true
    }, { desc: '打开本地图片文件选择器并插入到当前主题（Shift+Cmd+I 键位）', args: {} })

    const selectedTopicId = (): string | null => {
      const els = ctx.getState<SheetState>()?.selection?.elements ?? []
      const topics = els.filter(e => e.type === 'topic')
      return topics.length > 0 ? topics[0].id : null
    }

    return () => {
      ctx.unregisterPartView('image')
      ctx.unregisterCommand('topic.setImage')
      ctx.unregisterCommand('image.openPicker')
    }
  },
})
