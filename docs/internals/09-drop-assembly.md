# 09 — 装配层第三轮：拖拽链路歼灭战（2026-12-05）

> 手段升级：全仓死链静态盘点（emit/on、query/registerQueryHandler、
> executeCommand/registerCommand 三方对账）+ e2e 实证。
> 静态盘点会把对象工厂/数组工厂注册的命令误报为死——一律以 e2e 实证为准。

## 战果

1. **拖拽四件套从未装配**（最大鱼）：DropExtension / DragHandlerExtension /
   DraggableExtension / SelectDragExtension 存在于 @tomind/extensions，
   但 StarterKit builtInExtensions 从未挂载 —— demo 里文件拖入、分支拖动、
   框选拖拽移动全是隐形。已挂装（drag 修复此前仅在 vitest leafer-stub 下测过，
   从未在真实装配验证）。
2. **drop.ts 三连环死锁**（StarterKit 修复后仍不落子题的根因链）：
   - `getLeaferView`/`coordinate:viewportToMindMap` query 无应答 →
     bindEvents 静默 return，**drag 事件从未绑定**（sheet-editor 已补 handler，
     逆变换 = applyViewport 的正运算逆）
   - `drop:getDropView` 只 query 不自注册 → dropView 恒 null，命中测试从未
     生效（drop.ts 现自注册：模型坐标命中最小 topic 盒 + 上/中/下三区语义）
   - **FileReader 异步 vs dragFinish 同步清空**：onDrop 先 `dragFinish()`
     清 `state.dropView`，`reader.onload` 稍后触发时看到 null →
     **一切文件 drop 必落浮动分支**。修复：onDrop 快照 dropView 传参
     （handleFileDrop/handleFolderDrop/handleImageDrop/handleAttachmentDrop
     全链 dv 参数化）。e2e 双分支（命中子题 / 浮动）验证通过。
3. **node.move 死命令**：select-drag 的 `executeCommand('node.move')` 全仓
   无注册 = 框选组拖拽移动死信。drag-handler 现注册：多节点单 Transaction
   （moveNode × N，一次 undo 整组还原）。
4. **`drop:onDragMoving` 死查询清理**：transferOptions 全仓无消费方，
   去掉每次 dragover 的死 query。
5. LayoutEngine 取结果方法是 `getLayoutResult()`（不是 getResult）——
   写 handler 时踩过，e2e 数据侧坐实。

## 装饰功能验证（boundary/summary/collapse）
- collapse 命令组（toggle/expand/collapseAll...）模型层**真实有效**
  （docs/08 拔投毒后首次 e2e 实证）：attrs.collapsed 翻转 + undo 还原。
- boundary/summary 命令模型层活（节点入 attached + undo），但为**占位实现**：
  - 节点塞 `children.attached`（SB/xmind 语义应为 `children.boundaries/
    summaries` 独立键 + attrs.range {from,to} 括题范围）——InsertNodeStep
    无 children key 参数，改造涉及 step/insertNodeInTree/schema
  - view 层 boundary-renderer/summary-renderer 存在但**无人喂数据**
    （全仓无 'boundaries' 键消费方）
  → 完整对齐 SB 外框/摘要 = 独立功能工程（step 扩展 + 装配喂数据 +
    range 语义 + xmind 格式往返 + 渲染），非 bug 修，排期另议。
  e2e 三连已锁当前模型层语义（命令落地 + undo），改造时当回归网。

## 静态盘点余项（定性，非全修）
- 死事件大头是**对外 API emit**（navigation:*、relationship:*、miniMap:* 等，
  消费方=宿主应用/插件），无害保留。
- 其余死 query（getViewPortCover、miniMap:* 等）随对应功能装配再验。
- 命令注册双命名体系（工厂对象 vs registerCommand 字面量）让静态扫描
  误报率高——长期可统一；短期以 e2e 为准。

## 验证
vitest 436/436；e2e 13/13（+2 文件拖入双分支）；typecheck 全绿。
调试法沉淀：合成 `new DataTransfer()+File+DragEvent(dispatchEvent)` 可在
headless Chromium 全真模拟文件拖入；`ev.defaultPrevented` 是 handler
是否绑上的唯一硬证据。
