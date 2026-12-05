# 11. Xmind 快捷键族 + blur 重入坑（2026-12）

## 交付
- keymap 新增：`Mod-Enter` 加父题 / `Mod-Delete` 删单题（子题上移）/ `Mod-B` 外框 /
  `Mod-L` 联系线（多选两题）/ `F3` 标签编辑；getShortcutFromEvent 放行 F1-F12。
- `topic.addParent`：RemoveNodeStep + InsertNodeStep 同 tr 原子（原位置换新父题包目标），
  undo 一步还原；随后 emit `edit:start` 直接改名（Xmind 行为）。一级子题允许加父题=拆新主分支。
- `topic.delete { promoteChildren: true }`：走新 `RemoveNodePromoteChildrenStep`。
- `topic.editLabels`：隐形编辑器 editField='labels' 态，键入「a,b」逗号分隔，
  提交写 attrs.labels=[{id,text}]（渲染层 LabelsRenderer 早已就绪）。

## 坑一：input.blur() 同步派发 blur → commit 重入双提交（P0）
`commit()` 原顺序：`input.blur()` **先**执行，`blurByCommit=true` **后**置位；
blur 事件是**同步**派发的——blur 处理器看到 flag 未置且 isEditing 仍 true，
重入 `commit()`。内层 commit 完成本次字段的写入并把 `storage.editField` 重置为
title；外层醒来读到已被重置的 field，**把编辑文本再写一遍 title**。
labels 编辑必现（labels tr + title tr 双入栈）；title 编辑靠同值
`finalText === before` guard 恰好隐身。
**修：commit 开头一次性置完全部状态与 blurByCommit，`input.blur()` 挪到最后。**
教训：DOM blur()/focus() 的同步事件重入是隐形编辑器状态机的一等公民坑，
任何「先动作后置防重入标志」的顺序都等于没标志。

## 坑二：RemoveNode+InsertNode 组合做「删题留子」undo 会子题双引用
Insert(kids)+Remove(target) 两 step：RemoveNodeStep 快照的 target 子树**仍含 kids**，
undo 逆序恢复后 parent 里上移副本与 target 子树里的原件同时存在。
**修：`RemoveNodePromoteChildrenStep` 原子替换 parent.children 快照对**
（`_newChildren`/`_oldChildren` 互换即 invert），undo/redo 都只是换快照。

## 坑三：框选扩展是空挂的（待接线）
`MouseBoxSelectExtension` 靠 `ctx.emit('mouseBoxSelect:start')` 驱动，
全仓无触发源——Xmind 式「拖空白画框选」目前不可达（拖空白=平移）。
e2e 多选暂用程序化 `selection.select` + `selection.toggle`。
后续要在 view 层把「空白 mousedown+drag 超阈值」接到该事件（需与平移仲裁）。
