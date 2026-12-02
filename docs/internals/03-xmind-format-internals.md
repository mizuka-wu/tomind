# C — tomind XMind 格式与样式层架构笔记

> 仓库：`/Users/wuyiwei/Projects/tomind`（只读调研，未改动任何文件）。
> 路径均相对仓库根。SB = Snowbrush（XMind 桌面版内部代号），TM = tomind。
> 注意：任务描述里的 `packages/extension/packages/extensions` 实际是仓库里平级的两个包：`packages/extension`（扩展框架）与 `packages/extensions`（扩展集合）。

---

## 0. 包结构总览

- `packages/formats`：9 个文件、纯函数无副作用、支持子路径摇树导入（`packages/formats/src/index.ts:1-20`）。所有解析器统一输出中间格式 `ModelTree`/`ModelNode`，再由 `modelToNodeDesc` 转成 `NodeDesc`（`packages/formats/src/model-to-node.ts:1-5`）。
- `packages/style`：类型 + style-keys + 转换器 + StyleEngine + classify + structure-class + default-styles（`packages/style/src/index.ts:31-115`）。
- `packages/xap`：只定义 `XAPSystem` 接口契约（`packages/xap/src/index.ts:1-2` 仅 re-export types）。
- `packages/assets`：静态资源数据表（markers/stickers/illustrations/addons）。
- `packages/extension`：createExtension/ExtensionManager 框架（Tiptap 风格）。
- `packages/extensions`：51 个条目的具体扩展集合（含 7 个布局目录，`packages/extensions/src/index.ts:5-46`）。

---

## 1. XMind 文件格式全链路

### 1.1 容器结构与版本兼容策略

`.xmind` 是 ZIP 包。tomind **只支持新版 JSON 格式**：`content.json`（sheet 数组）+ `metadata.json` + `manifest.json`，可选 `comments.xml`（`packages/formats/src/xmind.ts:1-21`）。解析入口 `parseXMind(data, sheetIndex=0)` 用 JSZip 读取，**找不到 `content.json` 直接抛错**（`xmind.ts:397-410`）——即对 XMind 8 时代 XML 容器（content.xml）没有任何回退/兼容路径，仓库内唯一 XML 相关逻辑是 comments.xml 的正则解析（`xmind.ts:354-389`）与导出的 comments 命名空间 `urn:xmind:xmap:xmlns:comments:2.0`（`xmind.ts:519`）。多 sheet 只按 `sheetIndex` 取一个（`xmind.ts:416`）。

### 1.2 解析链路（导入）

```
.xmind(ZIP) → parseXMind (xmind.ts:397)
  ├─ content.json → XMindSheet[]（类型定义 xmind.ts:28-142）
  ├─ sheet.theme → convertXMindThemeEntries → camelCase ThemeData（xmind.ts:214-230）
  ├─ rootTopic → convertTopic 递归 → ModelNode（xmind.ts:235-343）
  ├─ comments.xml → attachComments 正则挂载到节点（xmind.ts:353-389）
  ├─ sheet.extensions['org.xmind.ui.skeleton.structure.style'] → skeletonStructure（xmind.ts:452-466）
  └─ topic.extensions['org.xmind.ui.map.unbalanced'] → unbalancedRightNumber（xmind.ts:86-113）
→ ModelTree（model-to-node.ts:90-102）
→ modelToNodeDesc → NodeDesc（model-to-node.ts:215-234）
```

关键点：

- **属性名映射**：XMind 的 kebab/FO 属性（`svg:fill`、`fo:font-size`、`callout-shape-class` 等）经 `XMIND_PROP_MAP` 统一转 camelCase（`xmind.ts:146-200`）。注释明确记录了历史坑：callout 家族键漏映射会留在原始 kebab 键上导致 StyleEngine 永远读不到（`xmind.ts:170-178`）。
- **children 六槽**：`attached/summary/boundary/callout/detached/relationship`（`xmind.ts:48-56`）。summary/boundary 读取 `rangeStart/rangeEnd ?? range[0..1]`（`xmind.ts:245-272`）；relationship 读 `end1Id/end2Id`（`xmind.ts:288-298`）；折叠兼容 `collapsed` 与 XMind 原生 `branch:'folded'` 两种写法（`xmind.ts:313-314`）。
- **sheet 级 relationships** 独立于 topic 级，二者在 `modelToNodeDesc` 合并挂到根节点 `children.relationship`（`model-to-node.ts:224-232`）。
- `topicPositioning:'free'|'fixed'` 上提为根 attrs，控制自由定位（`xmind.ts:124-125`、`model-to-node.ts:217-219`）；`skeletonStructure` 也挂根 attrs 供布局按层级选子结构（`model-to-node.ts:220-223`）。
- `convertTopic` 对普通子节点逐字段搬运的清单值得记牢，它是导入保真度的正面基线：markers/labels/image（含 borderWidth、opacity、shadowVisible、lockRatio、flipAndRotateRecords 七个渲染细节字段）/hyperlink/position/notes（plain 与 html 双轨，html 对应 SB 的 realHTML）/href/numbering（numberFormat 缺省补 arabic）/style，全部条件展开避免空键污染（`xmind.ts:300-342`）。note 到 NodeDesc 时会合成 `{content, format:'html', htmlContent}` 结构（`model-to-node.ts:113-121`）。
- unbalanced 分侧扩展的解析注释直接贴了 SB `view/branchview` 构造函数的等价片段，明确"无扩展⇒返回 undefined、由布局侧兜底"的语义（`xmind.ts:89-113`），最终落成 `attrs.numRight`（`model-to-node.ts:158`）——这是布局 `calcNumRight` 的第一优先来源。

### 1.3 modelSpecialToNodeDesc —— 曾经的坑（现修复形态）

`modelSpecialToNodeDesc(node, type)`（`model-to-node.ts:169-198`）按 type 分三条路：

- `callout`：**走完整 `modelNodeToNodeDesc` 递归**再改 type。注释记录了旧实现只留 title/range/position、`children:{}`，导致 callout 整棵子树在解析阶段被丢掉（SB 256 节点 vs TM 238，`model-to-node.ts:170-177`）。
- `detached`（自由主题）：同理走完整递归；旧实现连 `children.detached` 槽都不读（SB 244 vs TM 235，四项 Δ 全 0 是假象），`model-to-node.ts:178-184`。
- `summary`/`boundary`：**保持轻量节点**——attrs 只有 title+rangeStart/rangeEnd+style+position，`children:{}`（`model-to-node.ts:185-197`）。这与 `tests/formats.test.ts:122`（'summary/boundary 仍然是轻量节点'）互为锚定。
- 下游一致性：`classifyNode` 认 `node.type === 'callout'/'detached'`，也认**父槽位归属**（xmind 解析出的 callout 子节点没有 topicType，须看父分支 children 槽，否则 callout 被当 subTopic、calloutTopic 主题类全丢，`packages/style/src/classify.ts:36-61`）。
- 回归锚：`tests/special-nodes.test.ts:41-60` 验证 summary/boundary/relationship 落槽与 range。

### 1.4 导出方向（exportXMind）

`exportXMind(tree)`（`xmind.ts:571-602`）写 `content.json`（单 sheet `sheet-0`）+ `metadata.json`（creator=tomind）+ 可选 `comments.xml`（`generateCommentsXml`，`xmind.ts:503-520`）+ `manifest.json`。`modelToXMindTopic`（`xmind.ts:523-566`）回写 id/class/title/structureClass/collapsed(含 `branch:'folded'`)/markers/labels/image/notes/href/numbering/attached 子树。

**导出保真度远低于导入**（重大缺口，详见 §7）：不回写节点 `style`、主题 `themeData`、topicPositioning、skeletonStructure、unbalanced 扩展、position，以及 summaries/boundaries/callouts/detached/relationships 五个特殊槽——即**导入→导出再导入会丢特殊节点与全部样式**。且 `exportXMind` 目前无生产调用方（全仓 grep 仅 formats 内部与无引用；`apps/` 只 import parseXMind，如 `apps/demo/src/main.ts:7,43`）。

---

## 2. formats 其他格式：入口与保真度

| 格式 | 入口 | 容器 | 导出 | 保真度要点 |
|---|---|---|---|---|
| FreeMind/Freeplane | `parseFreeMind(xml)` `freemind.ts:46` | XML `.mm`（DOMParser） | `exportFreeMind` `freemind.ts:102` | 只读 TEXT/ID/NOTE/LINK/FOLDED（`freemind.ts:19-41`）；样式、图标全丢 |
| OPML | `parseOPML(xml)` `opml.ts:48` | XML | `exportOPML` `opml.ts:108` | text/_note/url；取 body 第一个 outline 为根（`opml.ts:65-69`）；id 每次随机生成（`opml.ts:37`）——往返不保 id |
| Markdown | `parseMarkdown(md)` `markdown.ts:102` | 文本 | `exportMarkdown` `markdown.ts:149` | 标题层级 + 无序列表缩进（2 空格/级，`markdown.ts:54-57`）栈式建树（`markdown.ts:70-97`） |
| Lighten | `parseLighten(json)` `lighten.ts:60` | JSON `topicTree` | `exportLighten` `lighten.ts:96` | note/url/isCollapsed/labels 子集 |
| MindNode | `parseMindNode(json)` `mindnode.ts:60` | JSON `nodeTree` | `exportMindNode` `mindnode.ts:96` | labels 只保 1 个（`mindnode.ts:84`） |
| MindManager | `parseMindManager(zip)` `mindmanager.ts:53` | ZIP 内 Document.xml（多文件名试探，`mindmanager.ts:59-62`） | **无导出** | Topic/Topics/SubTopics 结构；CentralTopic/MainTopic 兜底找根（`mindmanager.ts:78-80`） |
| model-to-node | `modelToNodeDesc(tree)` `model-to-node.ts:215` | — | 单向 | 所有格式通往 NodeDesc 的唯一桥；`ModelNode` 字段即全仓"最大公约数"（`model-to-node.ts:19-87`） |

规律：非 XMind 格式只保留 标题/备注/链接/折叠/标签 五件套，XML 类依赖浏览器 `DOMParser`（环境要求），测试覆盖为 round-trip 结构不丢（`tests/formats.test.ts:209-346`）。

---

## 3. 主题系统（packages/style + extensions/theme-data）

### 3.1 数据结构

- `ThemeClassEntry = { id?, properties }`；`ThemeData = 类名→ThemeClassEntry | colorFieldsMap`（`packages/style/src/style-types.ts:74-90`）。`isThemeClassEntry` 用 `properties` 字段做类型守卫（`:93-98`）。
- `colorFieldsMap` 是颜色变量表（`PRIMARY_COLOR_0` 等），样式值以 `$NAME$` 占位，`resolveColorVariables` 正则替换、未命中原样保留（`style-types.ts:104-110`；引擎侧 `style-engine.ts:636-637,913,1102-1107`）。
- 主题类名体系 `NodeType`：centralTopic/mainTopic/subTopic/floatingTopic/calloutTopic/summaryTopic/boundary/summary/relationship/map（`style-types.ts:113-124`），由 `classifyNode` 从 doc 树推断（`classify.ts:24-67`；depth 0/1/≥2 → central/main/sub，`:63-66`）。

### 3.2 style-keys 双色表

`COLOR_KEYS` 28 键（fill/border/line/font 系 + callout 七件套 + colorList，`style-keys.ts:10-39`）；`SKELETON_KEYS` 15 键（shapeClass/lineClass/structureClass/margin/spacing/arrow/alignmentByLevel，`style-keys.ts:43-59`）；并集 `ALL_STYLE_KEYS` + Set 快查 + `getKeyCategory`（`:63-106`）。这两张表是 XMind「骨架主题 vs 颜色主题」分离的落地机制。注意 classify 判定的两路兜底：`node.type` 直接是 callout/detached（formats 解析写入）优先，其次 attrs.topicType，最后看父槽位归属——三路都为了同一件事：让样式类名与 SB 的 `getSuggestedClassName` 一致，任何一路缺失都会让 callout 掉回 subTopic 默认样式。

### 3.3 合并规则（composeTheme + mergeThemeData）

`loadTheme(pkg)` = `composeTheme(buildDefaultTheme(), pkg.skeleton, pkg.color)`（`style-engine.ts:391-397`；base 由 DEFAULT_STYLES 逐 NodeType 造出，`:964-973`）。merge 规则（`mergeThemeData`，`style-engine.ts:1422-1462`）：

- `levelN` 类：全键放行（`:1431,1434-1435`）；
- skeleton 主题：合所有键，但 **`fillColor` 仅当值为 `'none'`** 才合入（透明填充语义，`:1436-1442`）；
- color 主题：只合 COLOR_KEYS，且若 skeleton 已声明该类 `fillColor:'none'`，color 不得覆盖（`skeletonNoneFills` 保护，`:941-951,1443-1446`）；
- 未知键双向放行（`:1448-1450`）；`colorFieldsMap` 优先级 color > skeleton > base（`:953-957`）。

### 3.4 235 色彩 + 43 骨架主题数据在哪

`packages/extensions/src/theme-data.ts`（31786 行，文件头标注"自动生成，请勿手动编辑"，`:1-4`）：`COLOR_THEMES` 于 `:25`（实测 235 个 `"tags"` 条目），`SKELETON_THEMES` 于 `:24954`（43 个，均带 `structureStyle` 角色→结构类映射，如 `:24971` 附近 `"structureStyle"`），查询函数 `getColorTheme/getSkeletonTheme/getColorThemeIds/getSkeletonThemeIds` 在 `:31769-31787`。颜色主题结构 `{id, tags, colorFieldsMap, theme}`（`:9-15`），骨架 `{id, structureStyle, theme}`（`:18-22`）。骨架主题末尾可见 XMind 官方 `NeverMind` 字体族声明。

组合与加载：`preset-theme.ts` 造 `PRESET_THEMES`（preset-default/dark/light，按 tags 匹配 dark/light，`preset-theme.ts:33-71`），`PresetThemeExtension.onCreate` 取 `styleEngine.loadTheme` 并在无活跃主题时 setActiveTheme（`:82-111`）。**从 XMind 文件来的主题**走另一条路：parse 出的 `themeData` 已 camelCase，宿主按 `isSkeletonKey/isColorKey` 把每个类 entry 的 properties 拆成 skeleton/color 两包再 `loadTheme`（`apps/demo/src/main.ts:71-103`），注释强调两点：必须在 `workbook.setup()` 之后加载否则被 PresetTheme 覆盖；必须遍历 `properties` 否则主题完全不生效；随后要 `refreshStyles()` 强制重绘（`apps/demo/src/main.ts:107`）。

### 3.5 computeStyle 级联（StyleEngine 的心脏）

`StyleEngine`（`style-engine.ts:341`）的 `computeStyle`（`:451`）注释声明六层，实际代码层序（代码是"低优先级先铺"）：

1. 层 6 Default（`DEFAULT_STYLES[nodeType]`，`:463-466`，值对齐 SB stableStyles，带单位字符串，`default-styles.ts:1-13`）
2. 层 5 Theme Class + per-level `levelN`（depth>2，`:468-481`）
3. 层 5.5 Structure Override：treetable 单元格 mainTopic 的 margin-left/right 改用 subTopic 值（SB `structuredescriptor.beforeTheme`，`:485-496`）
4. 层 4.5 Layout Mode（compact/loose，`:498-506`）
5. 层 4.6 Multi-Line Colors：按 mainTopic 分支索引分配 `map.multiLineColors`，缺省 Rainbow 6 色（`:508-511`，实现 `:1126+`）
6. 层 4 Parent Inherit：`{...parentStyle, ...result}` 但**删掉 `calloutShapeClass` 防泄漏**（SB 只继承 protectedParentStyleValue 白名单键，`:513-531`）+ `applyParentProtectedKeys`（SB BEFORE_THEME_GROUP：line-*/border-line-* 键"父值压过本节点默认值"的逆序链，`:529,1003+`）
7. 层 4.7 Smart Colors：无 mainTopic 祖先的孤儿分支（callout 子树、detached 子树）从继承的 lineColor 派生 fill/border/font（`blendAlpha(branchColor,0.2,mapFill)`，`:533-542`、`:1176-1231`）
8. 特殊值 `inherit`/`initial`/`none` 处理（`:544-545`、`:1052+`）
9. 层 3 Sheet Style → 层 2 User Class（`attrs.class` 解析类列表查主题）→ 层 1 User Style（`attrs.style`，最高优先级）（`:547-566`）
10. 末尾统一 color 变量替换 + `normalizeClassName`（`:636-637,840-855`）

### 3.6 XMind URI 类名 normalizeClassName

XMind 类属性是 URI 全名（`org.xmind.topicShape.roundedRect`）。`XMIND_CLASS_PREFIXES` 五个前缀（topicShape/arrowShape/branchConnection/boundaryShape/calloutTopicShape，`style-converter.ts:399-405`），`normalizeClassName` 剥前缀得短名（`:414-422`）；StyleEngine 在 shapeClass/arrowEnd/arrowBegin/lineClass/calloutShapeClass/calloutLineClass 六个键上应用（`style-engine.ts:840-855`），渲染层拿短名分发（如 `balloon.roundedRect`，`tests/topic-style-parity.test.ts:214`）。`normalizeStyleObject/serializeStyleObject` 负责 LeaferJS↔SVG 双向（颜色 none→null、单位剥离、dash、opacity、transform，`style-converter.ts:444-560`）。

### 3.7 结构类表

`structure-class.ts` 逐条对齐 SB `structures.ts`/`getViewStructure`/`getStartDirection`（`:1-13`）：`SC` 常量 31 个结构 URI（含 spreadsheet.row 等私有类，`:15-47`），EXPOSED/方向分组 + `resolveChildStructure/getAvailableChildStructure`（`:52+`）。放 style 不放 layout 的原因写在注释：style 层的 line-class 覆盖判据也要"生效结构"，而 layout 依赖 style（`:8-12`）。

---

## 4. topic-style-parity 测试模式

`tests/topic-style-parity.test.ts`（250 行）是"与 XMind 桌面版像素级对齐"的回归样板，模式：

1. **来源**：每条期望值都注明是 SB 实测（量尺脚本 `render-compare/scripts/style-parity-dump.mjs` 与 `scripts/conn-parity.mjs`，`:4-5`），如 SB 页面 `styleManager.getStyleValue` 读数（`:58`）。
2. **构造**：手工 `node()` 工厂造极小 doc（`:26-31`），主题用刻意"残缺"的 fixture——`mainTopic/subTopic 不能写 fillColor`，因为 SB smart 色只在主题没给 fill 时派生（`:35-43`）。
3. **断言面**：直接 `engine.computeStyle(state,id)` / `getLeaferStyle` 断逐键：subTopic fontColor 逐分支色表（浮点 HSL l=20，反对 colord 取整，`:57-116`）、treetable 单元格 fill=null 且折叠例外（`:118-155`）、matrix/treetable 私有 shape-class 三层覆盖（`privateStyleDescriptor[BEFORE_USER]`，`:157-191`）、callout 按 calloutTopic 类取样式且 shape-class 被改写成 callout-shape-class（`protectedHandleKey`，`:193-216`）、labels 挤压 shape 盒高（SB shapeBounds，`:218-249`）。
4. **反向断言**：显式断"不是旧实现的错误值"（`:111-115`）。同族测试：`tests/callout-style-inherit.test.ts`、`tests/orphan-branch-smart-colors.test.ts`、`tests/brace-lineclass-override.test.ts`、`tests/line-end-spacing-patch.test.ts`。

**给后续优化的启示**：任何动 computeStyle 层序/merge 规则的改动，都要同步看这批 parity 测试的期望值是否还是 SB 实测口径。

---

## 5. xap 资源包与 assets 的供给链

先澄清名实：这里没有真正的 "xap 包解析器"。XMind 生态的 .xap 是扩展资源包，而 tomind 的 `packages/xap` 只是把"资源怎么定位、怎么上传、怎么查目录"抽象成宿主注入的接口契约，具体资源全部由 `packages/assets` 的内置静态表兜住。

- `packages/xap` 是**纯接口契约包**：`XAPType(image/attachment/sticker)`、`AssetItem/AssetGroup/AssetProvider/AssetsManager`、核心 `XAPSystem = { loader, generator, linkResolver?, assets? }`（`xap/src/types.ts:8-128`）。`loader` 把 `xap:resources/hash.png`、`markers/tagMarkers/tag-red.svg` 这类逻辑路径解析为真实 URL（`:102-108`）；`isXapResource` 判 `xap:` 前缀（`:131-133`）。注入点在 `WorkbookEditor` options（`packages/editor/src/workbook-editor.ts:75,124`）。view 层目前没有直接消费 loader 的代码（grep 无命中）——接缝已留、消费多走 assets provider 数据表。
- `packages/assets`：静态数据。markers 按 16 个 GROUP_ID 分组（tag/priority/smiley/task/flag/star/people/arrow/academic/social/celebration/symbol/month/week/halfStar/other，`assets/src/lib/markers/constant.ts:1-16`），每项含 `markerId/groupId/resource("markers/.../x.svg")/hidden`（`markers/markers.ts:1-12`）+ i18n 表；stickers 是分组素材名列表（`stickers/stickers.ts:1+`）。聚合器 `getAssetsProvider()` 返回 {stickers,markers,addons,illustrations} 四个模块命名空间（`assets/src/index.ts:13-20`），经 `@tomind/core` 再导出（`packages/core/src/index.ts:26`）。
- 供给渲染的最后一公里：`AssetsExtension.onCreate` 把 provider 塞进 `ctx.storage.assetsProvider` 供其他扩展取用（`packages/extensions/src/assets.ts:33-37`）；markers/legend 等 part 在 view 侧渲染（`packages/view/src/renderers/legend-renderer.ts:26-36` 的 marker 图尺寸常量）。

---

## 6. Extension 注册机制全貌

### 6.1 createExtension 可注册的面

`createExtension({name, type, ...})`，type ∈ `'extension'|'node'|'part'`（`packages/extension/src/types.ts:147`）。定义面（`packages/extension/src/create-extension.ts:23-37`）：`defaultOptions/configure(返回新实例，不可变风格 :53-62)`、`onCreate(ctx)→cleanup`、`onDOMMount(ctx,container)`、`addOptions/addStorage`、`commands`（旧式表）、`shortcuts`（旧式 string→命令名）、`addKeyboardShortcuts()`（Tiptap 风格）、**`addLayout()`（注册布局算法 {name, layout(node,options,styleEngine,state)}）**、**`addNodeView()`（注册 NodeView 类）**、`destroy`。便捷壳：`createNodeExtension`（`:94-110`）、`createPartExtension`（`:115-129`）、`isExtension` 守卫（`:134-136`）。格式转换器**不在**扩展注册面里——formats 是独立纯函数包。

### 6.2 ExtensionManager 生命周期

`packages/extension/src/extension-manager.ts`：

- `register(ext)`：重名先 unregister 再替换；setup 前仅存储，setup 后立即初始化（`:38-59`）；`setup(ctx)` 批量初始化（幂等）+ 重建快捷键（`:105-114`）。
- 单扩展初始化唯一路径 `initializeExtension`（`:144-192`）：addOptions → addStorage → **type==='node' 时 addNodeView→ctx.registerNodeView** → addCommands（`名.命令` 全名注册）→ **addLayout→ctx.registerLayout** → onCreate（cleanup 入表）。
- `mountDOM(container)` 只对已启用且已初始化的扩展跑 onDOMMount（`:120-141`）；快捷键统一由 `rebuildKeyboardShortcuts` 收集 addKeyboardShortcuts + shortcuts 两种（`:197-221`）；`destroy` 依次跑 DOM cleanup → cleanup → ext.destroy 并清空（`:225-246`）。
- 运行期设施：事件总线 `on/off/emit/updateState`（`:250-272`）、命令 `executeCommand(name,args)` 以 `(state,dispatch,args)` 执行（`:276-288`）、请求-响应 `registerQueryHandler/query`（`:310-329`）。

### 6.3 extensions/ 清单（51 条目，按职责一句话）

交互与选择：keymap(快捷键表)、viewport(平移缩放)、selection(选中集)、select-box/topic-select-box/mouse-box-select(框选)、select-drag/draggable/drag-handler/drop(拖放体系)、resize-box(尺寸手柄)、context-menu、edit-bridge(DOM 输入桥)、copy-paste、history(undo/redo, ProseMirror 插件键)、pre-add-floating-topic。
特殊节点：relationship/add-relationship(关联线)、boundary、summary、collapse。
内容 part：note、labels、markers、image、mathjax、link、comments、numbering、information-icon、indicator、legend、spreadsheet/treetable/matrix(表格族宿主)、mini-map、assets(资源 provider)、edit 相关 viewport。
主题：preset-theme(加载预设)、theme-exporter(从当前文档反抽 ThemeData：`theme.export/exportColor/exportSkeleton` 三命令，NODE_TYPE_TO_CLASS 十类映射，`theme-exporter.ts:16-56`)。
布局扩展（每目录 = 一 SB 结构族，经 addLayout 注册）：tree(4 向)、map(4 变体含 unbalanced)、logic(左右)、brace(左右)、org-chart(上下)、timeline(6 变体)、fishbone(双头)、spreadsheet(2)、treetable(2)——导出清单见 `packages/extensions/src/index.ts:38-46`。

---

## 7. 坑清单

**XMind 兼容已知缺口（代码实测）**
1. 无 content.xml（XMind 8 XML 容器）支持，缺 content.json 直接抛错（`xmind.ts:404-407`）。
2. 导出严重降保真：`modelToXMindTopic` 丢 style、主题、skeletonStructure、unbalanced 扩展、position、五个特殊子槽（`xmind.ts:523-566`）；exportXMind 无 themeData/multi-sheet/topicPositioning（`:571-602`）；且全仓无调用方、无 round-trip 测试（tests/ 无 exportXMind 用例）。
3. 导出 metadata 固定 `version:'0.1.0'`、sheet id 固定 `sheet-0`（`:578-585`）。
4. comments.xml 用正则解析，无实体/CDATA 处理（`:354-389`）。
5. 非 XMind 格式的 parse 依赖浏览器 DOMParser，Node 环境需 polyfill（`freemind.ts:47` 等）；OPML/Lighten 等 id 随机化，往返不保 id（`opml.ts:37`）。
6. `ModelTree.themeData` 不带 `colorFieldsMap`（XMind sheet theme 无独立变量表通道，`xmind.ts:214-230`），依赖 `$VAR$` 的 XMind 主题在 TM 里变量不会被解析。

**历史坑（注释里沉淀，改解析/样式前必读）**
7. callout/detached 子树曾被解析层丢弃（Δ 计数假象）、calloutShapeClass 曾泄漏给后代、protectedParentStyleValue 逆序优先级——见 `model-to-node.ts:170-184`、`style-engine.ts:521-531,984-999`。
8. demo 加载 XMind 主题的三个强制条件（setup 后、遍历 properties、refreshStyles）——`apps/demo/src/main.ts:71-107`；这段拆分逻辑目前散在宿主，未被引擎吸收，属明显可收编点。

**TODO.md 未完成项**（`docs/TODO.md`）
9. P2：全仓 ~375+ 处 `as` 断言违规，大头 `packages/extensions` ~270（`state as SheetState`）、view ~40（`:90-109`）。
10. P3：布局算法对齐验证残留 TODO——tree 3 项（含 summary/boundary 联动）、fishbone 2、logic 2、org-chart 2、timeline 2、matrix 1（`:113-126`）。
11. P1 里 `applyParentProtectedKeys` 自述未覆盖 SB 的 border-line-* 交叉回退链与 alignment-by-level 纯父值语义（`style-engine.ts:998-999`）。

---

## 总结（≈200 字）

XMind 链路是一条清晰的漏斗：`parseXMind`（ZIP→content.json，仅新 JSON 格式，无 content.xml 兼容）→ `ModelTree`（camelCase 属性、themeData、skeletonStructure）→ `modelSpecialToNodeDesc` 把 callout/detached 按完整 branchView 递归、summary/boundary 保持轻量 range 节点——这三条分支全是被踩坑后定型的。主题系统按 COLOR/SKELETON 双表分治（mergeThemeData：骨架只许 fillColor:'none'、色表只走 COLOR_KEYS、skeleton none 填充受保护），235+43 套预设数据自动生成在 `packages/extensions/src/theme-data.ts`，级联在 `computeStyle` 十步层序里逐条对齐 SB（smart colors、protected 键、私有 shape-class），并以 topic-style-parity 的 SB 实测值锁死。最大风险面在导出方向：exportXMind 丢样式与全部特殊节点且无调用方无测试，是后续优化最该先补的洞。
