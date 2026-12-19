---
name: friday-sop
description: 通过 Friday MCP 自主发现、编排、静态校验、草稿隔离试运行、排查日志产物并提交发布 Friday SOP 工作流的标准规程。当用户要求创建、修改、调试、试跑或发布 Friday 工作流（SOP）时阅读本技能。
---

# Friday 可编程工作流（SOP）Agent 闭环开发规程

本技能指导外部 AI Agent（Claude Code、Codex、Cursor、Antigravity 等）在用户授予的最小权限空间令牌范围内，通过 Friday MCP 完成**「读契约与资产 → 编排草稿 → 静态校验与预检 → 隔离试运行（Draft Run）→ 读日志与产物定位问题 → 局部修补草稿 → 再试跑验证 → 汇报用户或凭显式授权发布」**的完整自主工程闭环。

## 1. 接入配置、工具集开启与版本兼容说明

Friday MCP 客户端读取环境变量 **`FRIDAY_BASE_URL`** 与 **`FRIDAY_ACCESS_TOKEN`**（或 `~/.friday/config.json`），且默认仅开启 `recall,project` 工具集。使用本技能**必须显式开启 `sop` 工具集**：

- **单空间工作流 Agent 接口令牌（`kind="api"`，推荐）**：服务端仅放行 21 个 `sop_*` 工具与清单接口，启动参数请传 `serve --toolsets sop`（或设环境变量 `FRIDAY_MCP_TOOLSETS=sop`）。
- **个人全局令牌（`kind="personal"`）**：如需同时使用代码召回与工作流编排，启动参数传 `serve --toolsets recall,project,sop`（或 `--toolsets all`）。

> **版本要求**：本技能要求 **`@friday-ai-codes/mcp@0.9.4` 及以上版本**（`0.8.0` 及更早版本不包含新增的 12 个可编程工作流工具与 `sop` 独立工具集）。

### 方式 A：标准 npm 接入（推荐）

在 Agent 的 MCP 配置中注册 `@friday-ai-codes/mcp@0.9.4` 并显式开启 `sop` 工具集：

```json
{
  "mcpServers": {
    "friday": {
      "command": "npx",
      "args": ["-y", "@friday-ai-codes/mcp@0.9.4", "serve", "--toolsets", "sop"],
      "env": {
        "FRIDAY_BASE_URL": "https://friday.example.com",
        "FRIDAY_ACCESS_TOKEN": "<单空间访问令牌 friday_pat_...>"
      }
    }
  }
}
```

### 方式 B：内网离线或源码构建接入

若内网环境无法访问 npm 源，可在仓库 `mcp/` 目录执行 `pnpm install --frozen-lockfile && pnpm build`，并将 `command` / `args` 指向本地 `dist/cli.js`（`"command": "node", "args": ["/path/to/friday-ai/mcp/dist/cli.js", "serve", "--toolsets", "sop"]`）。

连通性与契约对齐自检：

```bash
FRIDAY_BASE_URL="https://friday.example.com" \
FRIDAY_ACCESS_TOKEN="<friday_pat_...>" \
FRIDAY_MCP_TOOLSETS="sop" \
npx -y @friday-ai-codes/mcp@0.9.4 doctor
```

当输出 `doctor=exact`（或 `doctor=additive`）且 `toolsets=sop` 时，21 个 SOP 工具即可被完整发现与调用。

### 权限模型与正交能力边界

Friday SOP 采用**正交能力（Capability）权限模型**（不存在 `author > execute` 隐式继承）：

- **工作流研发预设（`workflow_developer`：`read + author + debug`）**：可读取契约与资产、创建/合并草稿、执行静态校验与体检、启动隔离草稿试运行（`sop_draft_run`）、读取日志/事件/脱敏产物并对试运行做取消与重跑控制；**不能**启动正式生产运行（`sop_start`）、**不能**正式发布修订（`sop_publish`）、**不能**推送远端 Git 分支（`sop_push`）或修改触发器（`sop_triggers`）。
- **运行值班预设（`run_operator`：`read + execute + approve`）**：可启动与看护正式发布的工作流运行并回应普通待办，**不能**修改定义草稿。
- **只读观察预设（`observer`：`read`）**：只读查看定义、运行状态、日志与脱敏产物。

> 遇到权限不足（REST 返回 `403 capability_denied` 及 `missing_capabilities`；MCP stdio 客户端统一映射为 `http_status: 403` / `mcp_authentication_failed`）时，若确需正式发布（`publish`）或生产运行（`execute`），向用户如实说明当前令牌缺失的能力项，切勿尝试绕过。

## 2. 标准 7 步自主开发与调试闭环

### 第 1 步：先读契约与空间资产，严禁盲猜字段

动笔写任何节点前，先调用：

1. `sop_catalog`：获取全部节点类型（`script`、`agent`、`llm`、`judge`、`approval`、`human`、`sop`）的权威 `config` 字段契约、平台内置步骤（`friday.intake`、`friday.route-repos`、`friday.freeze-baseline`、`friday.publish`、`friday.reuse-artifacts` 等）的参数 Schema，以及平台硬规则（如禁止使用 `opus` 模型）。
2. `sop_assets`：获取当前空间可用的角色（`roles`）、技能（`skills`）、沙箱镜像（`images`）、已登记密钥与变量名称清单（仅含名称不含明文）及已注册代码仓标识（`repositories`）。
3. 若修改已有流程，先调 `sop_definitions`（传 `include_drafts=true` 可见尚未发布的新草稿）定位目标，再调 `sop_get`：
   - 默认 `include_code=false` 返回轻量拓扑与脚本摘要，节省上下文；
   - 需要修改某几个节点时，传 `node_keys=["step_a", "step_b"]` 定向拉取这几个节点的完整源码；
   - 需要将工作流导出为可读可移植的 `friday.ai/sop-v1` YAML 文件（如纳入 Git 或跨空间迁移）时，传 `export_yaml=true`（可选叠加 `include_dependencies=true` 一并打包引用的全部子工作流与 AI 角色，输出自动剥离密钥明文并保持多行脚本/Prompt 的 `|` 原生代码块排版）。

### 第 2 步：遵循节点契约编写或局部合并草稿（`sop_save_draft`）

- **内置步骤 vs 自定义脚本**：
  - 使用平台内置步骤时，`builtin` 与 `params` 写在**节点顶层**（如 `{"key": "intake", "name": "需求接入", "type": "script", "builtin": "friday.intake", "params": {"readDocuments": true}}`），不要把 `params` 塞进 `config`。
  - 自定义脚本写在 `node.config.script`，解释器选 `config.interpreter`（`"bash"` 或 `"python"`）。
- **代码仓输入声明**：
  - 需要挂载空间代码仓时，在 `content.inputs` 中声明 `type: "repository"` 输入项（如 `{"name": "target_repo", "type": "repository", "required": true}`），运行时传入空间内已注册代码仓的名称或 UUID（如 `inputs={"target_repo": "demo-service"}`），容器内即可在 `/workspace/repos/<仓名>` 访问检出的代码仓。
- **脚本结果协议（`$FRIDAY_RESULT_FILE`）**：
  - 脚本退出码 `0` 且未写结果文件时默认视为 `{"outcome": "pass"}`；
  - 需要返回摘要、条件路由标签或门禁打回时，向环境变量 `$FRIDAY_RESULT_FILE` 写入 JSON：
    ```bash
    printf '{"outcome":"pass","summary":"构建与单测通过","routes":["verified"]}\n' > "$FRIDAY_RESULT_FILE"
    ```
  - 产出下游要读的文件时，在节点顶层 `artifactOutputs: [{"name": "report", "path": "out/report.json", "required": true}]` 声明工作区相对路径并把内容写到对应路径；下游节点通过环境变量 `$FRIDAY_ARTIFACTS`（JSON 索引）或共享环境工作区路径读取。
- **优先局部合并，保护历史字段（或直接导入 YAML）**：
  - 修改已有草稿时优先使用 `upsert_nodes` / `remove_nodes` + `draft_version` 乐观锁，不要每次整图覆盖，以免误删老流程里的 `config.runIn` 或未触碰节点的配置；
  - 大改动前可先传 `dry_run=true` 预览结构化 `diff` 与校验问题，确认无误再落库；
  - 若已有 `friday.ai/sop-v1` YAML（单工作流 `kind: Workflow` 或完整包 `kind: WorkflowBundle`），可直接向 `sop_save_draft` 传入 `yaml_text`、`space_id` 与冲突策略 `on_conflict`（`"copy"` 另存副本并重写包内引用 / `"overwrite_draft"` 覆盖同名草稿 / `"fail"` 拒绝，支持 `dry_run=true` 预检）。

### 第 3 步：静态校验与启动前体检（`sop_validate`）

保存草稿后调用 `sop_validate`（默认 `target="draft"`，即使从未发布过任何正式修订也可完整体检）：

- 检查 `static_valid` 与 `violations`（拓扑连通性、条件边完备性、打回目标合法性、内置步骤参数 Schema、禁用模型拦截）；
- 检查 `preflight`（必填输入、代码仓空间归属、角色与子 SOP 引用、变量循环引用、沙箱镜像与 Runner 在线容量）；
- 查看四态 `readiness`：`draft_savable` → `static_valid` → `preflight_ready` → `verified_by_run`。

### 第 4 步：启动草稿隔离试运行（`sop_draft_run`）

无需发布正式修订，直接调 `sop_draft_run` 在真实解释器与容器沙箱中试跑当前草稿：

- **草稿试运行副作用隔离边界**：
  1. 不读取也不注入空间/项目/定义级长期密钥（若脚本调试确需临时凭据，仅能在 `sop_draft_run` 的 `secrets` 参数传入本次试运行专用的一次性测试值，所有日志与产物自动脱敏）；
  2. 隔离在 `workspaces/drafts/<run_id>/` 工作区，不写 Git 远端推送凭据，`sop_push` 一律拒绝（`409 push_refused`）；
  3. `friday.publish` 自动以本地 `dry_run` 模式核对清单，不推分支、不建 MR；
  4. 飞书工作项评论/状态流转与项目分支/报告回写全部跳过；
  5. 强制容器环境执行，拒绝 `runIn: "worker"` 宿主机执行；
  6. 人工待办仅投递发起人控制台站内信，不发飞书群或打扰其他成员；
  7. 试运行不污染正式修订（`SopRevision` 零新增），不计入正式修订效能指标，受独立草稿并发上限与正式运行保底槽位约束，工作区按 72 小时保留期自动清扫。
- **单节点与子图快速迭代**：
  - 多节点长流程只改了后半段某个节点时，无需从头重跑全图：使用 `only_nodes=["step_analyze"]`（单节点）或 `start_from_node="step_analyze"`（子图），并配合 `seed_from_run_id="<上次运行的 sop_run_id>"` 只读复用同空间已登记的 `SopArtifact` 上游产物，或用 `mock_artifacts={"raw-data": "{\"items\":[1,2]}"}` 注入模拟产物。

### 第 5 步：等待并诊断日志与产物（`sop_wait` → `sop_status` → `sop_logs` → `sop_artifacts`）

1. 调用 `sop_wait(sop_run_id=...)` 阻塞等待试运行到达终态或需要人工交互：
   - 若返回 `reason="needs_human"`，向用户展示 `human_tasks` 的问题与 `response_schema`，取得答复后用 `sop_respond` 回应（注意：访问令牌回应 `secret` 任务时仅允许 `layer="run"`，禁止写长期密钥库）。
2. 运行结束后调用 `sop_status(sop_run_id=..., view="digest", include_log_tail=20)` 一次性拿到失败节点、错误原因及末尾 20 行脱敏日志；
3. 如需完整输出或检索关键字，调 `sop_logs(sop_run_id=..., node_key=..., grep="ERROR")`（智能体节点可传 `list_sessions=true` 查看会话清单），必要时配合 `sop_events` 查看状态流转事件；
4. 调用 `sop_artifacts(sop_run_id=...)` 列出产物并用 `artifact_id` 分页读取脱敏后的产物内容，核对脚本输出结构是否符合下游预期。

### 第 6 步：局部修补并复跑直至全图通过

定位脚本退出码、路径错误或路由标签失配后：

1. 用 `sop_save_draft`（`upsert_nodes` + 最新 `draft_version`）修补失败节点；
2. 先用 `sop_draft_run(only_nodes=[...], seed_from_run_id=...)` 快速验证单点修复；
3. 单点通过后，执行一次**全图** `sop_draft_run`（不带 `only_nodes` / `start_from_node`），确认全链路跑通且 `sop_validate(target="draft")` 中的 `readiness` 四态全部就绪。

### 第 7 步：汇报验证结论或按授权正式发布（`sop_publish`）

- 若当前令牌仅具备 `workflow_developer`（无 `publish` 权限）：向用户汇报草稿版本号（`draft_version`）、规范化内容哈希（`content_hash`）、与上一正式版的变更摘要（`diff_vs_published`）以及试运行通过的 `sop_run_id`，请用户在 Web 工作台一键发布或授予发布确认。
- 若当前令牌已被显式授予 `publish` 权限且用户已授权发布：必须传入 `sop_validate` 返回的精确 `draft_version` 与 `expected_content_hash` 调用 `sop_publish`（防止盲发并发修改过的草稿）。

### 第 8 步（可选）：运行期现场热修、延时与受控放行（`sop_control`）

对已停在失败或等待态的运行，可通过 `sop_control` 执行受控治理：

- **现场局部热修**（`action="patch_node"`，需 `author` 权限）：对非 `running` 态节点（支持子流程路径如 `node_path="stage1/verify"`）叠加脚本/Prompt/模型/超时覆盖补丁（`patch={"config":{"script":"..."}}`，可选 `retry_after=true` 立即重试），不篡改原修订与基线哈希；验证通过后可用 `action="sync_patch_to_draft"` 安全合回对应定义草稿（若他人已并发改动草稿会返回 `409 draft_node_conflict` 保护）；对含热修补丁的运行执行 `action="refresh"` 时须显式传 `override_policy="reapply"` 或 `"drop"`。
- **延长节点时限**（`action="extend_deadline"`）：传入 `node_key`、`extra_seconds`（60～86400 秒）与 `reason`，为正在运行或等待审批的节点延长截止时间。
- **受控放行**（`action="force_pass"`）：正式运行仅限具备 `execute + approve` 且为空间管理员的操作人，必填至少 4 字审计理由 `reason`（若有条件路由出边须传匹配的 `routes`），将失败或卡住的节点标记为人工受控放行并继续推进下游。
