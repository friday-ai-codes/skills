# Friday Skills

为 [Friday AI](https://github.com/friday-ai-codes/friday-ai) 提供的 Agent Skills：把「需求 → 可追溯 MR」的自动化能力带进 Cursor / Claude Code / Codex / Gemini CLI / OpenCode 等本地 AI 助手。

npm 包：[`@friday-ai-codes/skills`](https://www.npmjs.com/package/@friday-ai-codes/skills)。自带中文安装向导（不依赖第三方 skills CLI），也是一个 Claude Code 插件（skills + SessionStart hook + 捆绑 MCP server 声明）。

## 设计

- **好记**：10 个 skill，全部 `friday` 开头、一个词收尾，按用户意图划分职责。
- **分包安装**：默认只装核心包（`friday` / `friday-recall` / `friday-dev` / `friday-memory` + `friday-research` 子代理），覆盖跨仓代码召回和本地分支项目上下文；可编程工作流技能用 `--pack sop` 追加（`friday-sop`）；交付类全套技能（编码执行、路由矩阵、技术方案、飞书、方案环节、`friday-sop` + `friday-plan` 子代理）用 `--pack delivery` 追加。
- **中文优先**：skill 正文与描述全部 zh-CN，名字保留英文 slug。
- **MCP 优先**：细粒度能力（95 个工具，配套 `@friday-ai-codes/mcp@0.9.0`；MCP 默认开启 `recall,project` 工具集，工作流用 `--toolsets sop`）全部由 [`@friday-ai-codes/mcp`](https://github.com/friday-ai-codes/mcp) stdio server 提供；skill 负责编排、护栏与轨迹纪律，HTTP 直调仅作兜底。
- **配置下沉 CLI**：安装、配置、连接、修复全部由 CLI 完成（`mcp setup` 交互式向导），不再需要 setup 技能。

## Skills（10 个）

| Skill | 包 | 用途 |
| --- | --- | --- |
| `friday` | 核心 | 总入口：技能路由表 + 轨迹纪律 + 环境未就绪指引；也可直接把任意需求交给它一条龙跑完（hook / Cursor rule 自动注入） |
| `friday-recall` | 核心 | 跨仓库代码召回：接口路径 → `describe_api`，日志 / 字面量 / 业务描述 → `find_code`，已有位置看上下游 → `expand_code_context`；默认最多 6 次调用，能答就停 |
| `friday-dev` | 核心 | 本地开发上下文面：在本地分支上问「开发到哪一步了 / 继续开发 / 现在有什么问题 / PRD·feature list」时，按当前分支召回 Friday 项目上下文；编码开工先召回、收工沉淀回写 |
| `friday-routing` | 交付 | 由 feature list / PRD 出仓库路由与落点判定矩阵：目标仓库（含 monorepo 子应用）→ 落点文件 → 新增/改造 → 证据 → 置信度；判不准主动带选项批量问，不猜 |
| `friday-solution` | 交付 | 由 feature list 出技术方案（技术蓝图）：状态与下一步只认服务端 `get_blueprint_status`，四道人工关口（澄清作答 → 仓库确认门 → AI 评审阻塞项 → 终审批准/打回）都由用户拍板；没到 `confirmed` 的方案不能拿去编码 |
| `friday-code` | 交付 | 远端已索引仓库：找仓库 → 分析 → 计划 → 执行/MR，可分阶段也可一条龙 |
| `friday-feishu` | 交付 | 飞书工作项闭环：读上下文 → 技术方案 → 多仓执行 → 结果回写，可分阶段也可一条龙 |
| `friday-memory` | 核心 | Friday 的记忆层：LearningCase 经验记录/检索 + 交付知识检索（相似需求、版本时间线、关联链、as_of） |
| `friday-blueprint-stages` | 交付 | 技术方案编排环节单跑：需求规格 / 三分量仓库路由 / 沙箱仓库调研三个环节可基于上游产物单独触发（dry-run 提案），仓库集写回项目关联必须经用户显式裁决 |
| `friday-sop` | SOP / 交付 | Friday 可编程工作流（SOP）闭环开发：发现节点契约与空间资产、局部编排草稿、静态校验与体检、草稿隔离试运行、排查运行日志与脱敏产物、按显式授权发布 |

## Subagents（2 个）

Skill 教主 agent「怎么做」，subagent 让宿主把整段流程**委托出去**——本地 subagent 只当薄壳司机（发起 → 转达澄清 → 轮询取件），重活全在 Friday 服务端编排，主对话上下文不被轮询与海量中间结果污染。安装器会把它们装进 Cursor / Claude Code 的原生 agents 目录（其余 agent 无 subagent 机制，自动跳过，由 skill 正文引导主 agent 直接驱动）：

| Subagent | 职责 | 关键约束 |
| --- | --- | --- |
| `friday-plan`（交付包） | 技术方案编排专员：发起技术蓝图、按服务端 `poll_after_ms` 轮询、读仓库确认门快照与评审意见，执行用户已明确授权的动作（作答、改仓、锁定、处置评审、返工、单仓 / 融合重试） | 每到人工关口把材料**原样带回**，绝不代用户决定；**绝不调 `approve_technical_blueprint`**（终审由主 agent 在用户面前完成）；轮询超限如实返回 `artifact_id` 续跑 |
| `friday-research`（核心包） | 调研专员：多仓、多链路的调研（一个功能前后端全链路、多个接口逐个核对）、项目上下文召回、历史交付查询，返回带 ID 出处的证据摘要 | 只读工具白名单；代码召回最多 8 次调用；单个字面量 / 单个接口 / 一行日志不委托，在主对话按 `friday-recall` 做 |

分发形态：包内 `agents/*.md` 为 canonical（Claude Code 格式，含 `tools:` 白名单）；装进 Cursor 时自动剥离 Claude 专属 frontmatter 键（`tools` / `color` / `effort` / `model`），工具约束由正文协议兜底。

| Agent | 项目级 | 全局 |
| --- | --- | --- |
| Cursor | `.cursor/agents/` | `~/.cursor/agents/` |
| Claude Code | `.claude/agents/` | `~/.claude/agents/` |

Claude Code 插件形态经 `.claude-plugin/plugin.json` 的 `"agents"` 字段自动带上，无需单独安装。

## 安装

**推荐顺序：先配 MCP 连接，再装 Skills。**

### 第一步 — 配置 Friday 连接

```bash
npx -y @friday-ai-codes/mcp@0.9.0 setup
```

交互式中文向导：凭证问答 → 注册进本机 agent → 连通性测速（ms 高亮）→ 能力演示。访问令牌在 Friday Web 控制台「个人资料 → 访问令牌」创建（明文只显示一次）。

### 第二步 — 安装 Skills（交互式向导）

```bash
npx @friday-ai-codes/skills
```

向导会：展示渐变 banner → 选择安装范围（当前项目 / 全局）→ 自动嗅探本机 agent（Cursor / Claude Code / Codex / Gemini CLI / OpenCode）并默认勾选 → 把核心包技能（加 `--pack delivery` 时含交付包）拷进各 agent 原生技能目录、把对应 subagent 装进 Cursor / Claude Code 原生 agents 目录 → 检测 MCP 配置，未配置时直接接力拉起 `mcp setup`。

### 非交互（脚本 / CI）

```bash
npx @friday-ai-codes/skills install -y                          # 嗅探到的全部 agent，全局
npx @friday-ai-codes/skills install --project --agent cursor    # 当前项目，仅 Cursor
npx @friday-ai-codes/skills install --agent claude-code -g      # 全局，仅 Claude Code
npx @friday-ai-codes/skills install -y --no-bootstrap           # 只装技能，不注入指令文件
npx @friday-ai-codes/skills install -y --pack sop               # 追加可编程 SOP 工作流技能（单空间令牌配 --toolsets sop）
npx @friday-ai-codes/skills install -y --pack delivery          # 追加交付与 SOP 全套技能（MCP 需改成 --toolsets all）
npx @friday-ai-codes/skills list                                # 列出打包技能
```

### Claude Code — 插件形式（推荐，本地上下文回流全自动）

插件形式额外提供三样：

1. **SessionStart hook**：每个会话自动注入 `friday` 入口技能；
2. **UserPromptSubmit / Stop hooks**：每条消息前按当前 git 分支自动召回 Friday 项目上下文（feature list / 需求 / 记忆）注入对话，轮次结束把改动摘要静默沉淀回项目记忆——「我们开发到哪一步了」「继续开发」开箱即答；(session, branch) 级缓存防重复注入，`FRIDAY_HOOKS_DISABLED=1` / `FRIDAY_STOP_WRITEBACK=0` 可关闭；
3. **捆绑 MCP server 声明**（装插件即注册 `friday` MCP server，插件带全部 10 个技能，所以以 `--toolsets all` 启动）。

```bash
claude plugin marketplace add friday-ai-codes/skills
claude plugin install friday-ai@friday-ai-codes
```

在 Claude Code 会话里也可以用 `/plugin marketplace add friday-ai-codes/skills` 和 `/plugin install friday-ai@friday-ai-codes`。插件形态下 MCP 工具名带插件前缀（`mcp__plugin_friday-ai_friday__*`），两个 subagent 的 `tools:` 白名单已同时列出两种写法。

### 兼容社区 skills CLI

```bash
npx skills add friday-ai-codes/skills --skill '*' -g -y
```

注意：此路径不会引导后续配置——请务必先完成第一步（`mcp setup`）。

## 自动注入

安装器默认把一段精简的 friday 入口引导注入各 agent 的原生指令文件（marker 幂等，可用 `--no-bootstrap` 关闭）：

| Agent | 项目级 | 全局 |
| --- | --- | --- |
| Cursor | `.cursor/rules/friday.mdc`（`alwaysApply`） | `~/.cursor/rules/friday.mdc`（注：文件方式偶有不生效，官方推荐 Settings → Rules） |
| Claude Code | `CLAUDE.md` | `~/.claude/CLAUDE.md` |
| Codex | `AGENTS.md` | `~/.codex/AGENTS.md` |
| Gemini CLI | `GEMINI.md` | `~/.gemini/GEMINI.md` |
| OpenCode | `AGENTS.md`（与 Codex 共用，自动去重） | `~/.config/opencode/AGENTS.md` |

项目级注入使用相对路径（文件会进 git，队友机器同样生效）。另外 Claude Code 插件形式自带 SessionStart hook，把 `friday` 入口技能全文注入每个会话。

## 本地验证

```bash
node bin/friday-ai-skills.mjs list        # 默认列出核心包 4 个技能 + friday-research；FRIDAY_SKILLS_PACKS=delivery 时 10 个技能 + 2 个 subagent
npm run pack:dry-run                       # 检查 npm tarball 内容（应含 agents/）
bash hooks/session-start | head -1         # 合法 JSON 上下文注入
```

## 发布（维护者）

改 `package.json` / `package-lock.json` / `.claude-plugin/plugin.json` 的版本号后推 `main`，GitHub Actions 发现版本未占用即发布到 npm。

## License

MIT
