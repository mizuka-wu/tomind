# 10 · DOM 扩展生命周期三部曲（2026-12 悬浮工具栏战役）

新增 onDOMMount 型扩展（toolbar/legend 这类往渲染层注入 DOM 控制区的）曾"命令在、DOM 永远不出现"。
根因是三层独立缺陷叠加，逐个记住：

## 1. starterKit 包装器必须转发 onDOMMount
`startkits/vanilla` 把 builtInExtensions 包成单个 starterKit，只转发 commands/addLayout/onCreate。
任何子扩展的 `onDOMMount` 都被吞掉。修法：starterKit.onDOMMount 遍历 allExtensions 逐个调用并聚合 cleanup。

## 2. mountDOM 幂等必须按扩展粒度
workbook 流程：`addSheet`（sheet 构造即 setupExtensions）→ `registerExtensionsToSheet`（扩展迟到注册）。
sheet 构造时扩展表为空，旧版 `if (_domMounted) return` 全局闸门被空挂载烧死，迟到扩展永远错过 DOM 挂载。
修法：`_domMountedExts: Set<string>` 逐扩展记账；sheet.setupExtensions 即使已 setup 也总是再调 mountDOM。

## 3. 子扩展 storage 必须各自引导
manager 只对顶层 starterKit 调 addStorage，所有子扩展曾共享 starterKit 的空 `{}` —— 有状态扩展
（如 toolbar 的 mode）全部串台，且每次 mountDOM 的 `{ ...this._ctx, storage }` 还是新空对象。
修法：starterKit.onCreate 里对每个子扩展 `ext.storage ??= ext.addStorage()`，onCreate/onDOMMount
都按 `{ ...ctx, storage: ext.storage }` 传专属 ctx。

## 排障速查
- `ed.executeCommand` → commandManager（正门）；`sheet.extensionManager._commands` 空是**正常现象**，别拿它判断命令注册。
- 判断扩展生命周期是否跑到：临时 console.log 直接埋 onCreate/onDOMMount，比对 `ctx.storage` 的 JSON。
- vite dev 全是 src alias（apps/demo/vite.config.ts），改包源码页面刷新即生效，无 dist 缓存问题。

## ToolbarExtension 契约
- 命令 `toolbar.setMode {mode:'edit'|'view'}`；query `toolbar:mode`；事件 `toolbar:modeChanged`。
- mode 是 UI 态：放 storage，**不进 Transaction/undo**。
- 浏览模式只留缩放/适应/1:1/面包屑，编辑组隐藏；交互型扩展应监听 modeChanged 自行收手。
- 面包屑数据源：`state._parentMap` + `state._nodeMap`，selection 取 `elements[0].id`。
