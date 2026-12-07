/**
 * PartViewDesc — Part 视图描述（对标 ProseMirror MarkViewDesc）
 *
 * Part 是 topic 内部的组级元素（容器），用 Group 渲染
 * Part 的数据来自 Node attrs
 *
 * 职责：
 * 1. 渲染 Part（标题、图片、标记等）
 * 2. 管理 PartItemViewDesc（Part 内部的单个条目）
 * 3. 处理 Part 数据更新
 */

import { Group, Text, Image as LeaferImage, Rect } from 'leafer-ui'
import { HTMLText } from '@leafer-in/html'
import { ViewDesc } from './view-desc'
import type { NodeDesc } from '@tomind/schema'
import { getTitleText } from '@tomind/schema'
import { MarkersRenderer } from './renderers/markers-renderer'
import { LabelsRenderer } from './renderers/labels-renderer'

// ==================== 工具函数 ====================

/** 类型安全的 attrs 访问器（与 style-engine 相同模式） */
function getAttr<T>(attrs: Readonly<Record<string, unknown>>, key: string): T | undefined {
  const val = attrs[key]
  return val !== undefined ? (val as T) : undefined
}

// ==================== PartViewDesc ====================

export abstract class PartViewDesc extends ViewDesc {
  readonly partType: string
  readonly position: 'top' | 'bottom' | 'left' | 'right' | 'outside' | 'center'
  readonly order: number

  constructor(
    node: NodeDesc,
    role: string,
    partType: string,
    position: 'top' | 'bottom' | 'left' | 'right' | 'outside' | 'center',
    order: number,
  ) {
    super(node, role)
    this.partType = partType
    this.position = position
    this.order = order
  }

  protected getPartData(): unknown {
    return this.node.attrs[this.partType]
  }

  protected updatePartData(_data: unknown): void {
    // 通过 SheetEditor 的 dispatch 更新
  }

  override update(newNode: NodeDesc): boolean {
    if (this._destroyed) return false

    const oldData = this.getPartData()
    const newData = newNode.attrs[this.partType]

    this.updateNode(newNode)

    if (oldData !== newData) {
      this.updatePart(newData)
    }

    this.clearDirty()
    return true
  }

  protected abstract updatePart(data: unknown): void
}

// ==================== TitlePartViewDesc ====================

export class TitlePartViewDesc extends PartViewDesc {
  private _text: Text | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'title', 'center', 0)
  }

  protected createElement(): Group {
    const group = new Group()
    this._text = new Text({
      text: getTitleText(this.node.attrs),
      fontSize: 14,
      fill: '#333',
    })
    group.add(this._text)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(data: unknown): void {
    if (this._text) {
      this._text.text = typeof data === 'string' ? data : ''
    }
  }
}

// ==================== ImagePartViewDesc ====================

export class ImagePartViewDesc extends PartViewDesc {
  private _image: LeaferImage | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'image', 'center', 10)
  }

  protected createElement(): Group {
    const group = new Group()
    const imageData = getAttr<{ url?: string }>(this.node.attrs, 'image')
    if (imageData?.url) {
      this._image = new LeaferImage({ url: imageData.url, width: 100, height: 100 })
      group.add(this._image)
    }
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(data: unknown): void {
    const imageData = (typeof data === 'object' && data !== null && 'url' in data)
      ? data as { url?: string; width?: number; height?: number } : undefined
    if (!imageData?.url) {
      if (this._image) { this._image.visible = false }
      return
    }
    if (!this._image) {
      // 后挂图（插入图片命令晚于首渲染）：动态创建，否则永远不显示
      this._image = new LeaferImage({ url: imageData.url, width: imageData.width ?? 100, height: imageData.height ?? 100 })
      ;(this as any)._element?.add(this._image)
      return
    }
    this._image.visible = true
    this._image.url = imageData.url
    if (imageData.width) this._image.width = imageData.width
    if (imageData.height) this._image.height = imageData.height
  }
}

// ==================== MarkersPartViewDesc ====================

export class MarkersPartViewDesc extends PartViewDesc {
  private renderer: MarkersRenderer | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'markers', 'top', 20)
  }

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new MarkersRenderer()
    this.renderer.create(group)
    this.syncMarkerIcons()
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(_data: unknown): void {
    this.syncMarkerIcons()
  }

  private syncMarkerIcons(): void {
    if (!this.renderer) return

    const markers = getAttr<{ id: string; icon?: string; color?: string }[]>(this.node.attrs, 'markers') ?? []
    this.renderer.updateMarkers(markers)
  }
}

// ==================== LabelsPartViewDesc ====================

export class LabelsPartViewDesc extends PartViewDesc {
  private renderer: LabelsRenderer | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'labels', 'bottom', 30)
  }

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new LabelsRenderer()
    this.renderer.create(group)
    this.syncLabelTexts()
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(_data: unknown): void {
    this.syncLabelTexts()
  }

  private syncLabelTexts(): void {
    if (!this.renderer) return

    const labels = getAttr<{ id: string; text: string; color?: string }[]>(this.node.attrs, 'labels') ?? []
    this.renderer.updateLabels(labels)
  }
}

// ==================== NotePartViewDesc ====================

/** NoteData 结构（对齐 schema NoteData） */
interface NoteData {
  readonly content: string
  readonly format?: 'plain' | 'markdown' | 'html'
  readonly htmlContent?: string
}

export class NotePartViewDesc extends PartViewDesc {
  private _noteIcon: Rect | null = null
  private _htmlText: HTMLText | null = null
  private _plainText: Text | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'note', 'right', 40)
  }

  protected createElement(): Group {
    const group = new Group()
    this._noteIcon = new Rect({
      width: 16,
      height: 16,
      fill: '#FFC107',
      cornerRadius: 2,
    })
    group.add(this._noteIcon)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(data: unknown): void {
    let note: NoteData | undefined
    if (typeof data === 'object' && data !== null) {
      const d = data as { content?: string; htmlContent?: string }
      if (typeof d.content === 'string' || typeof d.htmlContent === 'string') {
        note = { content: d.content ?? '', ...(d.htmlContent ? { htmlContent: d.htmlContent, format: 'html' as const } : {}) }
      }
    }
    const hasNote = !!note && (!!note.content || !!note.htmlContent)

    // 图标可见性
    if (this._noteIcon) {
      this._noteIcon.visible = hasNote
    }

    if (!hasNote || !note) {
      // 清除内容
      this._clearContent()
      return
    }

    // 优先使用 HTML 内容（对齐 snowbrush realHTML）
    if (note.htmlContent) {
      this._renderHtml(note.htmlContent)
    } else if (note.content) {
      this._renderPlain(note.content)
    }
  }

  private _renderHtml(html: string): void {
    // 清除纯文本
    if (this._plainText) {
      this.element?.remove(this._plainText)
      this._plainText = null
    }

    if (!this._htmlText) {
      this._htmlText = new HTMLText({
        text: html,
        width: 280,
        fill: '#333',
        fontSize: 13,
        fontFamily: 'Microsoft YaHei, PingFang SC, sans-serif',
        y: 20, // 图标下方
      })
      this.element?.add(this._htmlText)
    } else {
      this._htmlText.text = html
    }
  }

  private _renderPlain(text: string): void {
    // 清除 HTML
    if (this._htmlText) {
      this.element?.remove(this._htmlText)
      this._htmlText = null
    }

    if (!this._plainText) {
      this._plainText = new Text({
        text,
        width: 280,
        fill: '#333',
        fontSize: 13,
        fontFamily: 'Microsoft YaHei, PingFang SC, sans-serif',
        y: 20, // 图标下方
      })
      this.element?.add(this._plainText)
    } else {
      this._plainText.text = text
    }
  }

  private _clearContent(): void {
    if (this._htmlText) {
      this.element?.remove(this._htmlText)
      this._htmlText = null
    }
    if (this._plainText) {
      this.element?.remove(this._plainText)
      this._plainText = null
    }
  }

  override destroy(): void {
    this._htmlText = null
    this._plainText = null
    this._noteIcon = null
    super.destroy()
  }
}

// ==================== LinkPartViewDesc ====================

export class LinkPartViewDesc extends PartViewDesc {
  private _linkIcon: Text | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'link', 'right', 5)
  }

  protected createElement(): Group {
    const group = new Group({ cursor: 'pointer' })
    // 链环 glyph（Vana 图标语义）；旧版 16×16 纯蓝方块是占位丑物已换
    this._linkIcon = new Text({
      text: '\u{1F517}',
      fontSize: 13,
      y: -8,
      cursor: 'pointer',
    })
    group.add(this._linkIcon)
    // 点击开链接的桥在 TopicNodeViewDesc.syncParts（part 元素级 tap，PartViewDesc
    // 无 ctx 不能自桥）
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(data: unknown): void {
    if (this._linkIcon) {
      this._linkIcon.visible = !!data
    }
  }
}

// ==================== CommentsPartViewDesc ====================

/** CommentData 结构（对齐 schema CommentData） */
interface CommentItemData {
  readonly author: string
  readonly content: string
  readonly time?: number
}

export class CommentsPartViewDesc extends PartViewDesc {
  private _icon: Rect | null = null
  private _badge: Text | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'comments', 'right', 45)
  }

  protected createElement(): Group {
    const group = new Group()
    // 评论图标（绿色方块）
    this._icon = new Rect({
      width: 16,
      height: 16,
      fill: '#4CAF50',
      cornerRadius: 2,
    })
    group.add(this._icon)
    // 评论数量角标
    this._badge = new Text({
      text: '',
      fontSize: 10,
      fill: '#fff',
      x: 10,
      y: -2,
    })
    group.add(this._badge)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(data: unknown): void {
    const comments = Array.isArray(data)
      ? data.filter((c): c is CommentItemData => typeof c === 'object' && c !== null)
      : undefined
    const hasComments = !!comments && comments.length > 0

    if (this._icon) {
      this._icon.visible = hasComments
    }
    if (this._badge) {
      if (hasComments && comments) {
        this._badge.text = String(comments.length)
        this._badge.visible = comments.length > 1
      } else {
        this._badge.visible = false
      }
    }
  }

  override destroy(): void {
    this._icon = null
    this._badge = null
    super.destroy()
  }
}

// ==================== InformationIconPartViewDesc ====================

export class InformationIconPartViewDesc extends PartViewDesc {
  private _text: Text | null = null

  constructor(node: NodeDesc, role: string) {
    super(node, role, 'informationIcon', 'right', 50)
  }

  protected createElement(): Group {
    const group = new Group()
    this._text = new Text({
      text: '',
      fontSize: 12,
    })
    group.add(this._text)
    this._updateIcon()
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updatePart(_data: unknown): void {
    this._updateIcon()
  }

  private _updateIcon(): void {
    if (!this._text) return

    const attrs = this.node.attrs
    const hasNote = !!attrs['note']
    const hasComments = !!attrs['comments']
    const hasLink = !!attrs['link']
    const hasTaskInfo = !!attrs['taskInfo']

    const count = (hasNote ? 1 : 0) + (hasComments ? 1 : 0) + (hasLink ? 1 : 0) + (hasTaskInfo ? 1 : 0)

    if (count === 0) {
      this.element!.visible = false
      return
    }

    this.element!.visible = true

    if (count > 1) {
      this._text.text = 'ℹ️'
    } else if (hasNote) {
      this._text.text = '📝'
    } else if (hasComments) {
      this._text.text = '💬'
    } else if (hasLink) {
      this._text.text = '🔗'
    } else {
      this._text.text = '✅'
    }
  }

  override destroy(): void {
    this._text = null
    super.destroy()
  }
}
