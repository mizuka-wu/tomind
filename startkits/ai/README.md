# @tomind/starter-ai — AI 接入套件（skill 形态）

**定位**：教任何 agent 通过 `@tomind/starter-api` 的 HTTP 面操作脑图。
纯文档、零代码、零进程。

## 为什么 skills over MCP

- API 本就自描述（`GET /openapi.json` 的 `x-commands` 带全部命令中文注释、
  参数形状、返回语义），agent 用 curl/web 工具即可驱动——MCP 进程只是多一层壳。
- MCP 要常驻进程、要宿主支持 stdio/SSE 协议；SKILL.md 塞进 Claude Code /
  Hermes / 任何 system prompt 就能用，还能随 git 版本化评审。
- 真要 MCP：拿 openapi.json 过一遍 openapi→mcp 生成器即可，语义零增量。

## 用法

| 宿主 | 接法 |
|---|---|
| Hermes | 拷贝 SKILL.md 到 `~/.hermes/skills/tomind-sheet-api/SKILL.md` |
| Claude Code | 放 `~/.claude/skills/tomind-sheet-api/SKILL.md` |
| OpenAI / 其他 | SKILL.md 正文整段进 system prompt |

前提：starter-api 服务在跑（见 apps/api/README.md）。
命令目录以运行中服务的 `x-commands` 为准，本文档过期不背锅。
