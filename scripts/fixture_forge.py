#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fixture_forge.py — tomind 对拍弹药锻造炉

按 AGENTS.md 已知坑位点名生成 .xmind fixture（新版 JSON 容器：content.json +
metadata.json + manifest.json，与 packages/formats/src/xmind.ts 的解析口径对齐）。
产出 fixtures/*.xmind + fixtures/manifest.json；tests/fixtures-forge.test.ts
按 manifest 逐发 parse 断言槽位结构。SB 端（MacBook render-compare / Studio
XMind 桌面 headless）加载同一批弹药 dump 实测坐标，即得布局/样式对拍基线。

用法：python3 scripts/fixture_forge.py   （零依赖，stdlib zipfile）
"""
import json
import zipfile
import os
from typing import Any, Dict

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fixtures")
os.makedirs(OUT, exist_ok=True)

# ---- 结构类 URI（与 packages/style/src/structure-class.ts SC 表一致） ----
SC = {
    "MAP": "org.xmind.ui.map",
    "MAP_UNBALANCED": "org.xmind.ui.map.unbalanced",
    "LOGIC_RIGHT": "org.xmind.ui.logic.right",
    "TREE_RIGHT": "org.xmind.ui.tree.right",
    "TIMELINE_SIDED_H": "org.xmind.ui.timeline.sided.horizontal",
    "TIMELINE_THROUGH_V": "org.xmind.ui.timeline.through.vertical",
    "FISHBONE_RIGHT": "org.xmind.ui.fishbone.rightHeaded",
    "SPREADSHEET": "org.xmind.ui.spreadsheet",
    "TREE_TABLE": "org.xmind.ui.treetable",
}

_counter = {}


def T(prefix, title, **kw) -> Dict[str, Any]:
    """topic 工厂：自动发号 id（每个 fixture 前缀重置）。"""
    n = _counter.get(prefix, 0) + 1
    _counter[prefix] = n
    t: Dict[str, Any] = {"id": f"{prefix}-t{n:03d}", "class": "topic", "title": title}
    for k, v in kw.items():
        if v is not None:
            t[k] = v
    return t


def reset(prefix):
    _counter[prefix] = 0


def kids(attached=None, **slots):
    c = {}
    if attached:
        c["attached"] = attached
    for k in ("callout", "detached", "summary", "boundary", "relationship"):
        if slots.get(k):
            c[k] = slots[k]
    return c or None


def sheet(prefix, root_title, structure, root_children=None, root_extra=None,
          topic_positioning=None, title="Forge Sheet"):
    reset(prefix)
    root = T(prefix, root_title, structureClass=structure)
    if root_children:
        root["children"] = root_children
    if root_extra:
        root.update(root_extra)
    s = {"id": f"{prefix}-sheet", "class": "sheet", "title": title, "rootTopic": root}
    if topic_positioning:
        s["topicPositioning"] = topic_positioning
    return [s]


def write(fname, sheets, targets, expect):
    path = os.path.join(OUT, fname)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("content.json", json.dumps(sheets, ensure_ascii=False))
        z.writestr("metadata.json", json.dumps({"creator": {"name": "tomind-fixture-forge"}}))
        z.writestr("manifest.json", json.dumps({"file-entries": {"content.json": {}, "metadata.json": {}}}))
    MANIFEST.append({"file": fname, "targets": targets, "expect": expect})
    print(f"  ✓ {fname}")


MANIFEST = []

# ==================== F01 map 基准 ====================
# 基线：map 三段式，Step a–g 冒烟
r = {"id": "F01-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [
         {"id": f"F01-m{i}", "class": "topic", "title": f"主干{i}",
          "children": {"attached": [
              {"id": f"F01-m{i}s{j}", "class": "topic", "title": f"枝{i}.{j}"}
              for j in range(1, i + 2)]}}
         for i in range(1, 4)]}}
write("F01-map-basic.xmind",
      [{"id": "F01-sheet", "class": "sheet", "title": "F01", "rootTopic": r}],
      ["map-basic", "step-a-g-smoke"],
      {"attached_main": 3, "nodes_total": 13})

# ==================== F02 unbalanced 分侧 ====================
# 坑：map.unbalanced right-number（calcNumRight 第一优先来源）；5 主干 5:0 强分侧
r = {"id": "F02-root", "class": "topic", "title": "中心", "structureClass": SC["MAP_UNBALANCED"],
     "extensions": [{"provider": "org.xmind.ui.map.unbalanced",
                     "content": [{"name": "right-number", "content": "2"}]}],
     "children": {"attached": [
         {"id": f"F02-m{i}", "class": "topic", "title": f"主干{i}",
          "children": {"attached": [{"id": f"F02-m{i}s1", "class": "topic", "title": f"枝{i}.1"}]}}
         for i in range(1, 6)]}}
write("F02-map-unbalanced.xmind",
      [{"id": "F02-sheet", "class": "sheet", "title": "F02", "rootTopic": r}],
      ["map.unbalanced-right-number", "calcNumRight", "left-right-split"],
      {"attached_main": 5, "num_right": 2})

# ==================== F03 callout 带子树 ====================
# 坑：callout bb 必须在 bottom-up 阶段并进父分支；曾整棵子树被解析丢弃(256vs238案)
m1 = {"id": "F03-m1", "class": "topic", "title": "主干1",
      "children": {"attached": [{"id": "F03-m1s1", "class": "topic", "title": "枝1.1"}]}}
co = {"id": "F03-co1", "class": "topic", "title": "呼出", "position": {"x": 10, "y": -50},
      "children": {
          "attached": [
              {"id": "F03-co1c1", "class": "topic", "title": "呼出子1",
               "children": {"attached": [{"id": "F03-co1c1g", "class": "topic", "title": "孙"}]}},
              {"id": "F03-co1c2", "class": "topic", "title": "呼出子2"}],
          "callout": [{"id": "F03-co2", "class": "topic", "title": "呼出上的呼出",
                       "children": {"attached": [{"id": "F03-co2c1", "class": "topic", "title": "其子"}]}}]}}
m1["children"]["callout"] = [co]
r = {"id": "F03-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m1, {"id": "F03-m2", "class": "topic", "title": "主干2"}]}}
write("F03-map-callout-subtree.xmind",
      [{"id": "F03-sheet", "class": "sheet", "title": "F03", "rootTopic": r}],
      ["callout-bb-bottomup", "callout-nested", "callout-subtree-parse-regression"],
      {"callouts": 2, "callout_sub_nodes": 6})

# ==================== F04 detached 嵌套 + free positioning ====================
# 坑：detached x<0 判左 vs callout x<=0；detached 挂 detached（四项Δ全0假象案）
d1 = {"id": "F04-d1", "class": "topic", "title": "自由1", "position": {"x": -300, "y": -120},
      "children": {
          "attached": [{"id": "F04-d1c1", "class": "topic", "title": "自由子1"}],
          "detached": [{"id": "F04-d2", "class": "topic", "title": "自由上的自由",
                        "position": {"x": -420, "y": 80},
                        "children": {"attached": [{"id": "F04-d2c1", "class": "topic", "title": "其子"}]}}]}}
d3 = {"id": "F04-d3", "class": "topic", "title": "自由右", "position": {"x": 350, "y": 200}}
r = {"id": "F04-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [{"id": "F04-m1", "class": "topic", "title": "主干1"}],
                  "detached": [d1, d3]}}
write("F04-map-detached-nested.xmind",
      [{"id": "F04-sheet", "class": "sheet", "title": "F04", "rootTopic": r,
        "topicPositioning": "free"}],
      ["detached-x<0-left-judge", "detached-in-detached", "topicPositioning-free"],
      {"detached_root": 2, "detached_nested": 1})

# ==================== F05 boundary 多层 + outsidePadding 帽 ====================
# 坑：boundary→outsidePadding 帽机制；boundary 套 boundary
atts = [{"id": f"F05-b{i}", "class": "topic", "title": f"被框{i}"} for i in range(1, 5)]
bd_outer = {"id": "F05-bd1", "class": "boundary", "title": "外框",
            "rangeStart": 0, "rangeEnd": 2,
            "style": {"properties": {"shape-class": "org.xmind.boundaryShape.roundedRect",
                                     "line-color": "#F19C99", "line-width": "2"}}}
bd_inner = {"id": "F05-bd2", "class": "boundary", "title": "内框",
            "rangeStart": 0, "rangeEnd": 1}
atts[0]["children"] = {"boundary": [bd_inner]}
m = {"id": "F05-m1", "class": "topic", "title": "主干1",
     "children": {"attached": atts, "boundary": [bd_outer]}}
r = {"id": "F05-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m, {"id": "F05-m2", "class": "topic", "title": "主干2"}]}}
write("F05-map-boundary-nested.xmind",
      [{"id": "F05-sheet", "class": "sheet", "title": "F05", "rootTopic": r}],
      ["boundary-outsidePadding-cap", "boundary-in-boundary", "boundary-title-wrap"],
      {"boundaries": 2})

# ==================== F06 summary 跨多级 + 大括号 ====================
# 坑：summary topic 轻量 range 节点；brace lineClass 覆盖（brace-lineclass-override 案）
atts = [{"id": f"F06-s{i}", "class": "topic", "title": f"子{i}"} for i in range(1, 5)]
sm1 = {"id": "F06-sm1", "class": "summary", "title": "总括跨3子",
       "rangeStart": 0, "rangeEnd": 2,
       "style": {"properties": {"line-class": "org.xmind.branchConnection.curve"}}}
sm2 = {"id": "F06-sm2", "class": "summary", "title": "总括全部", "rangeStart": 0, "rangeEnd": 3,
       "children": {"attached": [{"id": "F06-sm2c", "class": "topic", "title": "总括挂子"}]}}
atts[0]["children"] = {"summary": [sm2]}
m = {"id": "F06-m1", "class": "topic", "title": "主干1",
     "children": {"attached": atts, "summary": [sm1]}}
r = {"id": "F06-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m]}}
write("F06-map-summary-multilevel.xmind",
      [{"id": "F06-sheet", "class": "sheet", "title": "F06", "rootTopic": r}],
      ["summary-lightweight-range", "summary-topic-with-children", "brace-lineclass"],
      {"summaries": 2})

# ==================== F07 relationship 跨层 ====================
# 坑：CONNECTION 脏级无消费者（全量重算兜底）；端点在 collapsed 分支内部
r = {"id": "F07-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {
         "attached": [
             {"id": "F07-m1", "class": "topic", "title": "主干1", "branch": "folded",
              "children": {"attached": [{"id": "F07-m1s1", "class": "topic", "title": "折叠内"}]}},
             {"id": "F07-m2", "class": "topic", "title": "主干2",
              "children": {"attached": [{"id": "F07-m2s1", "class": "topic", "title": "枝2.1",
                                         "children": {"attached": [
                                             {"id": "F07-m2s1d", "class": "topic", "title": "孙2.1"}]}}]}}],
         "relationship": [
             {"id": "F07-rel1", "class": "relationship", "title": "跨折叠",
              "end1Id": "F07-m1s1", "end2Id": "F07-m2s1d",
              "style": {"properties": {"line-pattern": "dash", "arrow-end-class": "org.xmind.arrowShape.triangle"}}}]}}
write("F07-map-relationship-across-collapse.xmind",
      [{"id": "F07-sheet", "class": "sheet", "title": "F07", "rootTopic": r}],
      ["relationship-into-collapsed", "connection-dirty-fallback", "rel-dash-arrow"],
      {"relationships": 1})

# ==================== F08 深链树 ====================
# 坑：tree.right 递推；branchHeight 被改写为子树 bb 高
cur = {"id": "F08-leaf", "class": "topic", "title": "深十"}
for i in range(10, 1, -1):
    cur = {"id": f"F08-n{i}", "class": "topic", "title": f"深{i}",
           "children": {"attached": [cur, {"id": f"F08-x{i}", "class": "topic", "title": f"侧{i}"}]}}
r = {"id": "F08-root", "class": "topic", "title": "中心", "structureClass": SC["TREE_RIGHT"],
     "children": {"attached": [cur]}}
write("F08-tree-deep10.xmind",
      [{"id": "F08-sheet", "class": "sheet", "title": "F08", "rootTopic": r}],
      ["tree-right-deep-recursion", "branchHeight-rewrite"],
      {"depth": 10})

# ==================== F09 宽扁 realign 压力 ====================
# 坑：map realign 阈值（map-realign-threshold 锁的加强版）：10 个高矮不一兄弟
def tall(i):
    n = {"id": f"F09-m{i}", "class": "topic", "title": f"主干{i}" * (1 if i < 4 else 6)}
    n["children"] = {"attached": [{"id": f"F09-m{i}s{j}", "class": "topic", "title": "子"}
                                  for j in range(1, (i % 4) + 1)]}
    return n
r = {"id": "F09-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [tall(i) for i in range(1, 11)]}}
write("F09-map-wide-realign.xmind",
      [{"id": "F09-sheet", "class": "sheet", "title": "F09", "rootTopic": r}],
      ["map-realign-threshold", "dual-constraint-Y", "long-title-wrap"],
      {"attached_main": 10})

# ==================== F10 折叠混合 ====================
# 折叠主干内藏 callout+boundary+summary；关系线端点穿入
inner_atts = [{"id": "F10-a1", "class": "topic", "title": "内A"}, {"id": "F10-a2", "class": "topic", "title": "内B"}]
m = {"id": "F10-m1", "class": "topic", "title": "全能折叠", "branch": "folded",
     "children": {"attached": inner_atts,
                  "boundary": [{"id": "F10-bd", "class": "boundary", "title": "内框", "rangeStart": 0, "rangeEnd": 1}],
                  "summary": [{"id": "F10-sm", "class": "summary", "title": "内括", "rangeStart": 0, "rangeEnd": 1}],
                  "callout": [{"id": "F10-co", "class": "topic", "title": "内呼出", "position": {"x": 5, "y": -40}}]}}
r = {"id": "F10-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m, {"id": "F10-m2", "class": "topic", "title": "主干2"}],
                  "relationship": [{"id": "F10-rel", "class": "relationship", "title": "穿折叠",
                                    "end1Id": "F10-a1", "end2Id": "F10-m2"}]}}
write("F10-map-collapsed-mixed.xmind",
      [{"id": "F10-sheet", "class": "sheet", "title": "F10", "rootTopic": r}],
      ["collapsed-special-slots", "branch-folded-parse", "relationship-through-collapsed"],
      {"boundaries": 1, "summaries": 1, "callouts": 1, "relationships": 1})

# ==================== F11 treetable 宿主委派 ====================
# 坑：委派契约 children原点(0,0)/bb同形；toptitle 变体留待补
cells = []
for i in range(1, 4):
    cell = {"id": f"F11-c{i}", "class": "topic", "title": f"单元格{i}"}
    if i == 2:
        cell["children"] = {"attached": [
            {"id": f"F11-c{i}s1", "class": "topic", "title": "格内子1"},
            {"id": f"F11-c{i}s2", "class": "topic", "title": "格内子2",
             "children": {"attached": [{"id": f"F11-c{i}s2d", "class": "topic", "title": "格内孙"}]}}]}
    cells.append(cell)
r = {"id": "F11-root", "class": "topic", "title": "表头", "structureClass": SC["TREE_TABLE"],
     "children": {"attached": cells}}
write("F11-treetable-delegate.xmind",
      [{"id": "F11-sheet", "class": "sheet", "title": "F11", "rootTopic": r}],
      ["treetable-delegate-contract", "cell-subtree-recursion"],
      {"attached_main": 3})

# ==================== F12 spreadsheet ====================
rows = []
for i in range(1, 4):
    row = {"id": f"F12-r{i}", "class": "topic", "title": f"行{i}",
           "children": {"attached": [{"id": f"F12-r{i}c{j}", "class": "topic", "title": f"({i},{j})"}
                                     for j in range(1, 4)]}}
    rows.append(row)
r = {"id": "F12-root", "class": "topic", "title": "表", "structureClass": SC["SPREADSHEET"],
     "children": {"attached": rows}}
write("F12-spreadsheet-grid.xmind",
      [{"id": "F12-sheet", "class": "sheet", "title": "F12", "rootTopic": r}],
      ["spreadsheet-delegate", "cell-default-width"],
      {"attached_main": 3})

# ==================== F13 鱼骨 ====================
def bone(i, depth2=False):
    b = {"id": f"F13-b{i}", "class": "topic", "title": f"因素{i}"}
    if depth2:
        b["children"] = {"attached": [{"id": f"F13-b{i}s1", "class": "topic", "title": f"子因{i}.1",
                                       "children": {"attached": [
                                           {"id": f"F13-b{i}s1d", "class": "topic", "title": "孙因"}]}}]}
    else:
        b["children"] = {"attached": [{"id": f"F13-b{i}s1", "class": "topic", "title": f"子因{i}.1"}]}
    return b
r = {"id": "F13-root", "class": "topic", "title": "效果", "structureClass": SC["FISHBONE_RIGHT"],
     "children": {"attached": [bone(1, True), bone(2), bone(3, True), bone(4)]}}
write("F13-fishbone-causes.xmind",
      [{"id": "F13-sheet", "class": "sheet", "title": "F13", "rootTopic": r}],
      ["fishbone-delegate", "fishbone-two-level"],
      {"attached_main": 4})

# ==================== F14/F15 timeline 无锁双发 ====================
# 坑：timeline.sided.horizontal / through.vertical 是第五批委派入口且无测试锁
ev = lambda p, n: {"id": f"{p}-e{i}", "class": "topic", "title": f"事件{i}",
                   "children": {"attached": [{"id": f"{p}-e{i}s", "class": "topic", "title": "注"}]}}
for fname, sc, pfx in [("F14-timeline-sided-horizontal.xmind", SC["TIMELINE_SIDED_H"], "F14"),
                       ("F15-timeline-through-vertical.xmind", SC["TIMELINE_THROUGH_V"], "F15")]:
    r = {"id": f"{pfx}-root", "class": "topic", "title": "时间轴", "structureClass": sc,
         "children": {"attached": [dict(ev(pfx, i), id=f"{pfx}-e{i}") for i in range(1, 6)]}}
    write(fname, [{"id": f"{pfx}-sheet", "class": "sheet", "title": pfx, "rootTopic": r}],
          [f"{sc.split('.')[-2]}-delegate-no-lock", "timeline-subtree-contract"],
          {"attached_main": 5})

# ==================== F16 测宽地狱 ====================
# 坑：measureText 三级链路；CJK 长文 + label 挤压 shape 盒高（shapeBounds 案）+ markers
m = {"id": "F16-m1", "class": "topic",
     "title": "超长中文标题测试超长中文标题测试超长中文标题测试超长中文标题测试超长中文标题测试",
     "labels": ["标签A", "很长很长很长很长很长很长的标签"],
     "markers": [{"markerId": "priority-1"}, {"markerId": "tag-red"}],
     "notes": {"plain": {"content": "纯文本备注"}, "html": {"content": "<p>富文本备注</p>"}},
     "image": {"src": "xap:resources/probe.png", "width": 120, "height": 80, "align": "top"},
     "children": {"attached": [
         {"id": "F16-m1s1", "class": "topic", "title": "Mixed 中英混排 width test 1234567890", "labels": ["L"]}]}}
r = {"id": "F16-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m, {"id": "F16-m2", "class": "topic", "title": "对照短"}]}}
write("F16-measure-hell.xmind",
      [{"id": "F16-sheet", "class": "sheet", "title": "F16", "rootTopic": r}],
      ["measureText-fallback", "label-squeeze-shapeBounds", "markers-cjk-wrap"],
      {"markers": 2})

# ==================== F17 六槽怪兽 ====================
# 一个主干同时挂全六槽 + numbering
m = {"id": "F17-m1", "class": "topic", "title": "六槽宿主",
     "numbering": {"numberFormat": "bullet"},
     "children": {
         "attached": [
             {"id": "F17-a1", "class": "topic", "title": "子A"},
             {"id": "F17-a2", "class": "topic", "title": "子B"},
             {"id": "F17-a3", "class": "topic", "title": "子C"}],
         "callout": [{"id": "F17-co", "class": "topic", "title": "呼出", "position": {"x": 0, "y": -60},
                      "children": {"attached": [{"id": "F17-coc", "class": "topic", "title": "呼出子"}]}}],
         "summary": [{"id": "F17-sm", "class": "summary", "title": "括A-C", "rangeStart": 0, "rangeEnd": 2}],
         "boundary": [{"id": "F17-bd", "class": "boundary", "title": "框A-B", "rangeStart": 0, "rangeEnd": 1}],
         "relationship": [{"id": "F17-rel", "class": "relationship", "title": "A到C",
                           "end1Id": "F17-a1", "end2Id": "F17-a3"}]}}
det = {"id": "F17-det", "class": "topic", "title": "自由客", "position": {"x": 260, "y": -200},
       "children": {"attached": [{"id": "F17-detc", "class": "topic", "title": "其子"}]}}
r = {"id": "F17-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m, {"id": "F17-m2", "class": "topic", "title": "对照"}], "detached": [det]}}
write("F17-six-slot-monster.xmind",
      [{"id": "F17-sheet", "class": "sheet", "title": "F17", "rootTopic": r}],
      ["six-slots-on-one-node", "mixed-special-render", "numbering"],
      {"callouts": 1, "summaries": 1, "boundaries": 1, "relationships": 1, "detached_root": 1})

# ==================== F18 分侧小权重硬规则 ====================
# SB basemap.calcNumRight：index===0 权重已过半 + 两子皆小（w < (ln2+1)·200）⇒ return 2（全右）。
# m0 挂 tree.right 委派子树变高；对照口径 = snowbrush-render 实跑（2026-12-03），
# 推翻 tomind 旧简化版「权重过半即 numRight=1」的推断锁值。
_m0 = {"id": "F18-m0", "class": "topic", "title": "重侧", "structureClass": SC["TREE_RIGHT"],
       "children": {"attached": [
           {"id": f"F18-m0c{i}", "class": "topic", "title": f"塔{i}",
            "children": {"attached": [{"id": f"F18-m0c{i}s", "class": "topic", "title": "尖"}]}}
           for i in range(1, 5)]}}
r = {"id": "F18-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [_m0, {"id": "F18-m1", "class": "topic", "title": "轻侧"}]}}
write("F18-side-split-smallweight.xmind",
      [{"id": "F18-sheet", "class": "sheet", "title": "F18", "rootTopic": r}],
      ["numright-smallweight-return2", "delegated-subtree-weight"],
      {"nodes_total": 11})

# ==================== F19 分侧 allType 权重索引域 ====================
# SB calcNumRight 权重跑在 allType（attached+summary+detached+callout）拼接列表上，
# callout 子树参与权重与阈值 ⇒ 分侧点与 attached-only 口径不同。对照 = snowbrush 实跑。
_m0 = {"id": "F19-m0", "class": "topic", "title": "宿主",
       "children": {"attached": [
           {"id": f"F19-m0c{i}", "class": "topic", "title": f"柱{i}"} for i in range(1, 4)],
           "callout": [{"id": "F19-co", "class": "topic", "title": "呼出", "position": {"x": 0, "y": -80},
                        "children": {"attached": [
                            {"id": f"F19-coc{i}", "class": "topic", "title": f"呼子{i}"} for i in range(1, 3)]}}]}}
r = {"id": "F19-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [_m0, {"id": "F19-m1", "class": "topic", "title": "对侧"}]}}
write("F19-side-split-alltype-weight.xmind",
      [{"id": "F19-sheet", "class": "sheet", "title": "F19", "rootTopic": r}],
      ["numright-alltype-index-domain", "callout-weight-inclusion"],
      {"nodes_total": 6, "callouts": 1})

# ==================== F20 boundary×summary 同域共存 ====================
# 坑：同一父的 children 同时挂 boundary 与 summary；summary range 域与 boundary
# range 域重叠时 brace 定位、boundary 盒扩展互染（SB calSummaryChildrenPos 与
# calBoundaryPadding 先后次序耦合）。对照 = snowbrush 实跑。
atts = [{"id": f"F20-s{i}", "class": "topic", "title": f"子{i}"} for i in range(1, 5)]
atts[2]["children"] = {"attached": [{"id": "F20-s3a", "class": "topic", "title": "孙3"}]}
bd = {"id": "F20-bd", "class": "boundary", "title": "框1-3", "rangeStart": 0, "rangeEnd": 2}
sm = {"id": "F20-sm", "class": "summary", "title": "括2-4", "rangeStart": 1, "rangeEnd": 3}
m = {"id": "F20-m1", "class": "topic", "title": "主干1",
     "children": {"attached": atts, "boundary": [bd], "summary": [sm]}}
r = {"id": "F20-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m]}}
write("F20-boundary-summary-overlap.xmind",
      [{"id": "F20-sheet", "class": "sheet", "title": "F20", "rootTopic": r}],
      ["boundary-summary-coexist", "range-overlap"],
      {"boundaries": 1, "summaries": 1})

# ==================== F21 boundary 套 boundary + 内层 summary ====================
# 坑：外层 boundary range 含子 topic，该子自己又挂 内boundary+内summary；
# 三层 outPadding 帽叠加顺序（F05 只做 boundary 双帽，无 summary 进域）。
inner_kids = [{"id": f"F21-k{i}", "class": "topic", "title": f"内子{i}"} for i in range(1, 4)]
inner_bd = {"id": "F21-bd2", "class": "boundary", "title": "内框", "rangeStart": 0, "rangeEnd": 2}
inner_sm = {"id": "F21-sm2", "class": "summary", "title": "内括", "rangeStart": 0, "rangeEnd": 1}
host = {"id": "F21-h", "class": "topic", "title": "宿主",
        "children": {"attached": inner_kids, "boundary": [inner_bd], "summary": [inner_sm]}}
atts = [host] + [{"id": f"F21-a{i}", "class": "topic", "title": f"旁支{i}"} for i in range(1, 3)]
outer_bd = {"id": "F21-bd1", "class": "boundary", "title": "外框", "rangeStart": 0, "rangeEnd": 1}
m = {"id": "F21-m1", "class": "topic", "title": "主干1",
     "children": {"attached": atts, "boundary": [outer_bd]}}
r = {"id": "F21-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m]}}
write("F21-boundary-in-boundary-with-summary.xmind",
      [{"id": "F21-sheet", "class": "sheet", "title": "F21", "rootTopic": r}],
      ["boundary-in-boundary", "nested-summary-in-domain", "outpadding-stack"],
      {"boundaries": 2, "summaries": 1})

# ==================== F22 内容超容器：域内高/宽失控 ====================
# 坑：boundary range 内塞 深子树（列高爆炸）与 超宽标题（宽爆炸），
# 容器必须整体扩张且外层再套一层 boundary 双帽；summary 括住爆炸域。
deep = {"id": "F22-deep", "class": "topic", "title": "深塔",
        "children": {"attached": [
            {"id": f"F22-d{i}", "class": "topic", "title": f"层{i}",
             "children": {"attached": [
                 {"id": f"F22-d{i}a", "class": "topic", "title": f"枝{i}a"},
                 {"id": f"F22-d{i}b", "class": "topic", "title": f"枝{i}b"}]}}
            for i in range(1, 7)]}}
wide = {"id": "F22-wide", "class": "topic",
        "title": "横向怪物标题横向怪物标题横向怪物标题横向怪物标题横向怪物标题横向怪物标题"}
atts = [deep, wide, {"id": "F22-tail", "class": "topic", "title": "尾巴"}]
bd = {"id": "F22-bd", "class": "boundary", "title": "包容器", "rangeStart": 0, "rangeEnd": 2}
sm = {"id": "F22-sm", "class": "summary", "title": "全括", "rangeStart": 0, "rangeEnd": 2}
m = {"id": "F22-m1", "class": "topic", "title": "主干1",
     "children": {"attached": atts, "boundary": [bd], "summary": [sm]}}
r = {"id": "F22-root", "class": "topic", "title": "中心", "structureClass": SC["MAP"],
     "children": {"attached": [m, {"id": "F22-m2", "class": "topic", "title": "对侧"}]}}
write("F22-domain-overflow.xmind",
      [{"id": "F22-sheet", "class": "sheet", "title": "F22", "rootTopic": r}],
      ["domain-height-explosion", "domain-width-overflow", "boundary-wrap-overflow"],
      {"boundaries": 1, "summaries": 1})

# ==================== manifest ====================
os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump({"generated_by": "scripts/fixture_forge.py", "fixtures": MANIFEST}, f, ensure_ascii=False, indent=2)
print(f"\n共 {len(MANIFEST)} 发 → fixtures/")
