/**
 * 命令目录（AI 接入文档元数据）— 单一事实源
 *
 * 每条命令：中文描述 + 参数形状 + 返回语义。经 openapi.json 的 x-commands
 * 透出给任何 AI 客户端；startkits/ai/SKILL.md 的速查表以此为准。
 *
 * 维护规则：新命令在注册处生效后，此处补一行；两边不一致以运行时
 * listCommands() 为准（openapi 会把目录里没有的命令原样列出）。
 */

export interface CommandDoc {
  /** 中文一句话：做什么 */
  desc: string
  /** 参数名 → `类型 — 说明`；空表示无参数 */
  args: Record<string, string>
  /** 返回语义（HTTP 面统一信封下的个体差异） */
  returns: string
}

/** 写命令统一成功响应：{ ok: true, rev, doc? }；未知/失败 422；ifRev 不符 409 */
const W = '写命令：成功 200 {ok:true, rev}，wantDoc=true 附 doc'

export const COMMAND_DOCS: Record<string, CommandDoc> = {
  // ===== 主题结构 =====
  'topic.addChild': { desc: '给目标节点添加子主题（末尾追加）', args: { nodeId: 'string? — 缺省用当前选中节点', title: 'string? — 初始标题，缺省"未命名主题"', extraAttrs: 'object? — 附加 attrs' }, returns: W },
  'topic.addSibling': { desc: '在目标节点之后添加同级主题', args: { nodeId: 'string?', title: 'string?' }, returns: W },
  'topic.addSiblingBefore': { desc: '在目标节点之前添加同级主题', args: { nodeId: 'string?', title: 'string?' }, returns: W },
  'topic.addParent': { desc: '给目标节点添加父主题（目标降为唯一子节点，根不可用）', args: { nodeId: 'string?' }, returns: W },
  'topic.delete': { desc: '删除主题', args: { nodeId: 'string?', promoteChildren: 'boolean? — true 时子节点上提补位，false（默认）连子树删除' }, returns: W },
  'topic.exchangeSibling': { desc: '与同级兄弟交换位置', args: { nodeId: 'string?', direction: "'up' | 'down' — 移动方向" }, returns: W },
  'topic.addFree': { desc: '在选中节点旁添加自由主题（独立于主干）', args: {}, returns: W },
  'add_floating_topic': { desc: '在画布指定坐标添加悬浮主题框', args: { x: 'number?', y: 'number?', title: 'string?', extraAttrs: 'object?' }, returns: W },

  // ===== 折叠 =====
  'collapse.collapse': { desc: '折叠目标节点子树', args: { nodeId: 'string?' }, returns: W },
  'collapse.expand': { desc: '展开目标节点子树', args: { nodeId: 'string?' }, returns: W },
  'collapse.toggle': { desc: '翻转折叠状态', args: { nodeId: 'string?' }, returns: W },
  'collapse.collapseAll': { desc: '折叠全树（根的一层子节点全折）', args: {}, returns: W },
  'collapse.expandAll': { desc: '展开全树', args: {}, returns: W },

  // ===== 外框 =====
  'boundary.add': { desc: '给一批兄弟主题加外框', args: { parentId: 'string? — 父节点（框的成员是其 children）', nodeId: 'string? — 起点成员', nodeIdEnd: 'string? — 终点成员', rangeStart: 'number? — 成员序号起点', rangeEnd: 'number?', title: 'string? — 框标签' }, returns: W },
  'boundary.remove': { desc: '删除外框（成员回归普通子节点）', args: { nodeId: 'string? — 外框节点 id' }, returns: W },
  'boundary.updateRange': { desc: '调整外框覆盖范围', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?' }, returns: W },
  'boundary.updateLabel': { desc: '修改外框标签', args: { nodeId: 'string?', label: 'string?' }, returns: W },

  // ===== 概要 =====
  'summary.add': { desc: '给一批兄弟主题加概要（带括号+概要主题）', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?', label: 'string? — 概要主题标题' }, returns: W },
  'summary.remove': { desc: '删除概要', args: { nodeId: 'string? — 概要节点 id' }, returns: W },
  'summary.updateRange': { desc: '调整概要覆盖范围', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?' }, returns: W },

  // ===== 联系线 =====
  'relationship.add': { desc: '两主题间加联系线', args: { sourceId: 'string?', targetId: 'string?', title: 'string?', controlPoints: 'array? — 曲线控制点' }, returns: W },
  'relationship.remove': { desc: '删除联系线', args: { nodeId: 'string? — 联系线节点 id' }, returns: W },

  // ===== 样式 =====
  'node.setStyle': { desc: '给节点设置/合并节点样式', args: { nodeId: 'string?', style: 'object — 样式键值（fillColor, borderColor, lineWidth…），null 值删键' }, returns: W },
  'title.applyStyle': { desc: '给标题文本区间应用富文本样式', args: { nodeId: 'string?', range: '[number, number]? — 字符区间，缺省全文', style: 'object — { bold, italic, color, fontSize… }' }, returns: W },
  'title.clearStyle': { desc: '清除标题富文本样式', args: { nodeId: 'string?' }, returns: W },
  'style.copy': { desc: '复制节点样式到内存剪贴板', args: { nodeId: 'string?' }, returns: W },
  'style.paste': { desc: '把剪贴板样式贴到节点集', args: { nodeIds: 'string[]? — 缺省当前选中' }, returns: W },

  // ===== 选择与导航（只动 selection，doc 内容不变，但成功仍占 rev+1）=====
  'navigation.up': { desc: '选中焦点上移', args: {}, returns: '选择命令：成功 {ok:true, rev}；无可移动目标 422' },
  'navigation.down': { desc: '选中焦点下移', args: {}, returns: '同上' },
  'navigation.left': { desc: '选中焦点移向父/左', args: {}, returns: '同上' },
  'navigation.right': { desc: '选中焦点移向子/右', args: {}, returns: '同上' },
  'selection.extendUp': { desc: '向上扩展多选', args: {}, returns: '同上' },
  'selection.extendDown': { desc: '向下扩展多选', args: {}, returns: '同上' },

  // ===== history =====
  'history.undo': { desc: '撤销一步', args: {}, returns: '成功 {ok:true, rev, doc}；栈空 422' },
  'history.redo': { desc: '重做一步', args: {}, returns: '同 undo' },
  'history.canUndo': { desc: '查询：可撤销吗（ok 字段即答案）', args: {}, returns: '可=200 {ok:true}；不可=422 {ok:false}' },
  'history.canRedo': { desc: '查询：可重做吗（ok 字段即答案）', args: {}, returns: '同 canUndo' },

  // ===== 文件 =====
  'file.save': { desc: '触发保存事件（服务端数据本就随命令落盘，headless 下近似 no-op）', args: {}, returns: W },
}
