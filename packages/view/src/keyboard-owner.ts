/**
 * 键盘归属的 view 侧契约：view 键盘链（keyboard-event-manager）不许反向
 * 依赖 extensions，也不许再用 DOM 标记（data-tomind-passthrough 旧病）猜
 * "现在是不是文字编辑"——归属真相由驱动方（edit-bridge 的 keyboard 插件
 * state）经 setKeyboardOwnerReader 注入，view 只读闭包。
 */

export interface KeyboardOwner {
  readonly owner: 'canvas' | 'editing'
  readonly editingNodeId: string | null
  /** 画布归属下：隐形坞是否 armed（键入换台由编辑链处理；组合键照走快捷键链） */
  readonly armed?: boolean
}

export const CANVAS_KEYBOARD_OWNER: KeyboardOwner = { owner: 'canvas', editingNodeId: null }

/** 权威读出口（驱动方注入；未注入默认 canvas=键正常转发） */
let readOwner: () => KeyboardOwner = () => CANVAS_KEYBOARD_OWNER

export function setKeyboardOwnerReader(fn: () => KeyboardOwner): void {
  readOwner = fn
}

export function getKeyboardOwner(): KeyboardOwner {
  return readOwner()
}
