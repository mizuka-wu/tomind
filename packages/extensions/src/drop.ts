/**
 * DropExtension — 外部文件拖入扩展
 *
 * 功能：
 * 1. 监听 DOM 拖拽事件（dragenter/dragover/dragleave/drop）
 * 2. 文件类型判断（图片、附件、文件夹）
 * 3. 拖拽到分支 — 添加为子主题
 * 4. 拖拽到画布 — 添加为浮动主题
 *
 * 事件：
 * - drop:file — 文件拖入完成
 * - drop:image — 图片拖入
 * - drop:attachment — 附件拖入
 * - drop:folder — 文件夹拖入
 */

import { createExtension } from '@tomind/core'
import { getCanvasElement } from './shared-types'

import type { CommandFn } from '@tomind/core'
import type { TopicEvents } from './topic'


export interface DropEvents {
  'drop:image': Record<string, unknown>
  'drop:folder': Record<string, unknown>
  'drop:attachment': unknown
  'drop:onDragMoving': unknown
  'drop:getDropView': unknown
  'drop:finish': void
}

// ==================== 类型定义 ====================

interface DropOptions {
  [key: string]: unknown
  enabled?: boolean
}

/** 文件信息 */
interface FileInfo {
  name: string
  type: string
  path?: string
  size: number
}

/** 拖拽位置 */
interface Position {
  x: number
  y: number
}

/** 拖拽状态 */
interface DropState {
  isDragging: boolean
  dropView: any | null
  transferOptions: any | null
  dragTimeout: ReturnType<typeof setTimeout> | null
}

// ==================== 文件类型工具 ====================

const FileTypeTools = {
  isImage(dataTransfer: DataTransfer): boolean {
    if (!this.isFile(dataTransfer)) return false
    return dataTransfer.files[0].type.startsWith('image/')
  },

  isAttachment(dataTransfer: DataTransfer): boolean {
    return this.isFile(dataTransfer) && !this.isImage(dataTransfer)
  },

  isFile(dataTransfer: DataTransfer): boolean {
    return dataTransfer.files.length !== 0
  },

  isFolder(dataTransfer: DataTransfer): boolean {
    return Boolean(
      dataTransfer.files.length && dataTransfer.files[0].type === ''
    )
  },

  isDragEnterFileIllegal(dataTransfer: DataTransfer | null): boolean {
    if (!dataTransfer) return true
    // 应该全部是文件
    if (dataTransfer.types.every((type) => type === 'Files')) {
      // 只支持图片
      const isFileImage = Array.from(dataTransfer.items).every((item: any) => {
        return item.type.startsWith('image/')
      })
      return !isFileImage
    } else {
      return true
    }
  },

  getFileInfo(dataTransfer: DataTransfer): FileInfo | null {
    if (!dataTransfer.files.length) return null
    const file = dataTransfer.files[0]
    return {
      name: file.name,
      type: file.type,
      path: (file as unknown as { path?: string }).path, // Electron 环境
      size: file.size,
    }
  },
}

// ==================== DropExtension ====================

export const DropExtension = createExtension<DropOptions, Record<string, unknown>, TopicEvents & DropEvents>({
  name: 'drop',
  type: 'extension',
  defaultOptions: {
    enabled: true,
  },

  onCreate(ctx) {
    // drop:getDropView —— 历史上本扩展只 query 从不注册，命中测试从未生效
    // （文件拖入永远走浮动分支且坐标错位）。SB 语义：模型坐标命中最小 topic
    // 盒 = 落点目标；上/中/下三区 = before/child/after。
    ctx.registerQueryHandler('drop:getDropView', (realPosition: unknown) => {
      const pos = realPosition as { x?: number; y?: number }
      if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') return null

      const wb = ctx.getWorkbook() as unknown as {
        getActiveSheet?: () => unknown
        layoutEngine?: { getLayoutResult?: () => { nodes: Map<string, { x: number; y: number; width: number; height: number }> } }
      }
      const engine = wb?.layoutEngine
      const result = engine?.getLayoutResult?.()
      if (!result) return null

      const sheetState = ctx.getState() as { doc: { id: string } } | null
      const rootId = sheetState?.doc?.id

      let hitId: string | null = null
      let hitBox: { x: number; y: number; width: number; height: number } | null = null
      for (const [id, box] of result.nodes) {
        if (id === rootId) continue
        if (
          pos.x >= box.x && pos.x <= box.x + box.width &&
          pos.y >= box.y && pos.y <= box.y + box.height
        ) {
          const area = box.width * box.height
          if (!hitBox || area < hitBox.width * hitBox.height) {
            hitId = id
            hitBox = box
          }
        }
      }
      if (!hitId || !hitBox) return null

      const rel = (pos.y - hitBox.y) / Math.max(1, hitBox.height)
      const direction = rel < 0.25 ? 'before' : rel > 0.75 ? 'after' : 'center'
      return { id: hitId, type: 'topic', direction, box: hitBox }
    })

    // 状态
    const state: DropState = {
      isDragging: false,
      dropView: null,
      transferOptions: null,
      dragTimeout: null,
    }

    // 获取 LeaferView
    const getLeaferView = (): any => {
      return ctx.query<any>('getLeaferView')
    }

    // 获取视口遮罩层
    const getViewPortCover = (): HTMLElement | null => {
      return ctx.query<HTMLElement>('getViewPortCover') ?? null
    }

    // 坐标转换
    const viewportToMindMap = (clientPos: Position): Position => {
      return ctx.query<Position>('coordinate:viewportToMindMap', clientPos) ?? clientPos
    }

    // 事件处理器
    let onDragEnter: ((e: DragEvent) => void) | null = null
    let onDragOver: ((e: DragEvent) => void) | null = null
    let onDragLeave: ((e: DragEvent) => void) | null = null
    let onDrop: ((e: DragEvent) => void) | null = null

    // 绑定事件
    const bindEvents = () => {
      const leaferView = getLeaferView()
      if (!leaferView) return

      const el = getCanvasElement(leaferView)
      if (!el) return

      onDragEnter = (e: DragEvent) => {
        e.preventDefault()
        if (!state.isDragging && e.dataTransfer) {
          state.isDragging = true
        }
        if (!FileTypeTools.isDragEnterFileIllegal(e.dataTransfer)) {
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'copy'
          }
        }
      }

      onDragOver = (e: DragEvent) => {
        e.preventDefault()
        if (!e.dataTransfer) return

        const realPosition = viewportToMindMap({
          x: e.clientX,
          y: e.clientY,
        })

        // 获取拖拽经过的视图
        const dropView = ctx.query<any>('drop:getDropView', realPosition) ?? null

        state.dropView = dropView

        // 传输选项：drop:onDragMoving 历史上无应答且 transferOptions 无消费方，
        // 清理死查询（保留 state 字段兼容外部读取）
        state.transferOptions = null

        // 检测拖拽取消
        clearTimeout(state.dragTimeout!)
        state.dragTimeout = setTimeout(() => {
          dragFinish()
        }, 300)
      }

      onDragLeave = (e: DragEvent) => {
        e.preventDefault()
        // 拖拽离开
      }

      onDrop = (e: DragEvent) => {
        e.preventDefault()
        if (!e.dataTransfer) return

        const realPosition = viewportToMindMap({
          x: e.clientX,
          y: e.clientY,
        })

        // 处理文件
        handleFileDrop(e.dataTransfer, realPosition, state.dropView)
        dragFinish()
      }

      el.addEventListener('dragenter', onDragEnter)
      el.addEventListener('dragover', onDragOver)
      el.addEventListener('dragleave', onDragLeave)
      el.addEventListener('drop', onDrop)
    }

    // 解绑事件
    const unbindEvents = () => {
      const leaferView = getLeaferView()
      if (!leaferView) return

      const el = getCanvasElement(leaferView)
      if (!el) return

      if (onDragEnter) el.removeEventListener('dragenter', onDragEnter)
      if (onDragOver) el.removeEventListener('dragover', onDragOver)
      if (onDragLeave) el.removeEventListener('dragleave', onDragLeave)
      if (onDrop) el.removeEventListener('drop', onDrop)

      onDragEnter = null
      onDragOver = null
      onDragLeave = null
      onDrop = null
    }

    // 拖拽完成
    const dragFinish = () => {
      state.isDragging = false
      state.dropView = null
      state.transferOptions = null
      clearTimeout(state.dragTimeout!)
      state.dragTimeout = null

      ctx.emit('drop:finish')
    }

    // 处理文件拖入
    const handleFileDrop = (dataTransfer: DataTransfer, position: Position, dropView: any | null) => {
      const fileInfo = FileTypeTools.getFileInfo(dataTransfer)
      if (!fileInfo) return

      if (FileTypeTools.isFolder(dataTransfer)) {
        // 文件夹
        handleFolderDrop(fileInfo, position, dropView)
      } else if (FileTypeTools.isImage(dataTransfer)) {
        // 图片
        handleImageDrop(dataTransfer, fileInfo, position, dropView)
      } else if (FileTypeTools.isAttachment(dataTransfer)) {
        // 附件
        handleAttachmentDrop(dataTransfer, fileInfo, position, dropView)
      }
    }

    // 处理文件夹拖入
    const handleFolderDrop = (fileInfo: FileInfo, position: Position, dv: any | null) => {
      if (!fileInfo.path) return

      ctx.emit('drop:folder', {
        path: fileInfo.path,
        name: fileInfo.name,
        position,
        dropView: dv,
        transferOptions: state.transferOptions,
      })

      // 如果有 dropView，添加为子主题
      if (dv) {
        ctx.executeCommand('topic.addChild', {
          nodeId: dv.id,
          title: fileInfo.name,
          extraAttrs: { href: `file://${fileInfo.path}` },
        })
      } else {
        // 添加为浮动主题
        ctx.executeCommand('add_floating_topic', {
          x: position.x,
          y: position.y,
          title: fileInfo.name,
          extraAttrs: { href: `file://${fileInfo.path}` },
        })
      }
    }

    // 处理图片拖入
    const handleImageDrop = (dataTransfer: DataTransfer, fileInfo: FileInfo, position: Position, dv: any | null) => {
      ctx.emit('drop:image', {
        file: fileInfo,
        position,
        dropView: dv,
        transferOptions: state.transferOptions,
      })

      // 读取图片
      const reader = new FileReader()
      reader.onload = (e) => {
        const result = e.target?.result
        if (typeof result !== 'string') return
        const dataUrl = result

        if (dv) {
          // 添加为子主题
          ctx.executeCommand('topic.addChild', {
            nodeId: dv.id,
            title: fileInfo.name,
            extraAttrs: { image: { src: dataUrl } },
          })
        } else {
          // 添加为浮动主题
          ctx.executeCommand('add_floating_topic', {
            x: position.x,
            y: position.y,
            title: fileInfo.name,
            extraAttrs: { image: { src: dataUrl } },
          })
        }
      }
      reader.readAsDataURL(dataTransfer.files[0])
    }

    // 处理附件拖入
    const handleAttachmentDrop = (dataTransfer: DataTransfer, fileInfo: FileInfo, position: Position, dv: any | null) => {
      ctx.emit('drop:attachment', {
        file: fileInfo,
        position,
        dropView: dv,
        transferOptions: state.transferOptions,
      })

      // 读取附件
      const reader = new FileReader()
      reader.onload = (e) => {
        const result = e.target?.result
        if (typeof result !== 'string') return
        const dataUrl = result

        if (dv) {
          // 添加为子主题
          ctx.executeCommand('topic.addChild', {
            nodeId: dv.id,
            title: fileInfo.name,
            extraAttrs: { href: dataUrl },
          })
        } else {
          // 添加为浮动主题
          ctx.executeCommand('add_floating_topic', {
            x: position.x,
            y: position.y,
            title: fileInfo.name,
            extraAttrs: { href: dataUrl },
          })
        }
      }
      reader.readAsDataURL(dataTransfer.files[0])
    }

    // 注册命令
    const commands: Record<string, CommandFn> = {
      'drop.bind': () => {
        bindEvents()
        return true
      },
      'drop.unbind': () => {
        unbindEvents()
        return true
      },
    }

    for (const [name, command] of Object.entries(commands)) {
      ctx.registerCommand(name, command)
    }

    // 自动绑定
    bindEvents()

    // 返回清理函数
    return () => {
      for (const name of Object.keys(commands)) {
        ctx.unregisterCommand(name)
      }
      unbindEvents()
    }
  },
})

export default DropExtension
