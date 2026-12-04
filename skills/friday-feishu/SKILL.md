---
name: friday-feishu
description: "当用户给出飞书项目（Feishu Project）工作项——需求或缺陷——并希望 Friday 处理时使用：读取工作项上下文与关联文档、生成技术蓝图并经人确认（澄清、仓库确认门、评审阻塞项、终审）、把批准后的多仓任务执行成 PR/MR 并回写结果，或一条龙跑完整个闭环（人工关口仍会停下来问）。反向边界：纯本地代码改动、不涉及飞书工作项时，不必走本技能。"
---

# Friday Feishu

从一个飞书工作项到回写完成的 PR/MR 的完整流水线，按阶段分节。用户只要某一个阶段就停在那个阶段；用户要的是闭环结果，就按"一条龙模式"跑完。执行单元是工作项，看板只是入口视图。全程使用 `friday` MCP server 工具。

## 前置门槛

看不到 `friday` MCP 工具，或调用返回 401，引导用户运行 `npx -y @friday-ai-codes/mcp@0.7.0 setup`（见 `friday` 技能「环境未就绪」一节）。此外：

- 读工作项需要飞书项目插件凭证已在 Friday 服务端配置；
- 创建方案文档需要飞书 Docs 应用凭证和 `feishu_doc_folder_token`；
- 执行需要仓库 Git 凭证。

凭证缺失时给出指向 Friday 设置页的具体清单，不要在本地重试。MCP 客户端会把 401 和 403 都报成 `mcp_authentication_failed`，用错误结果 `_meta['friday/error'].http_status` 区分：401 是令牌失效，引导重跑 setup；403 多半是项目权限问题，如实告诉用户，不要让用户重建令牌。运行时里没有蓝图工具（`get_blueprint_status`、仓库确认门、`approve_technical_blueprint`）时，说明 MCP 版本过旧，提示升级并停止。

## 模式判定

| 用户意图 | 跑到哪 |
| --- | --- |
| "看看这个工作项 / 把需求和关联文档拉出来" | 阶段一 |
| "给这个工作项出技术方案并回写飞书" | 阶段二（到批准为止） |
| "方案已有，把多仓任务跑了、建 MR、回写结果" | 阶段三 |
| 给了工作项，要的是闭环结果 | 一条龙模式 |

第一个成功响应返回的 `run_id` 全程保留；`context_id`、`technical_plan_id`、`blueprint_artifact_id` 跨阶段传递。

## 阶段一 — 读工作项上下文

1. 从用户输入解析工作项引用（URL，或 项目 + 类型 + ID）。
2. `get_feishu_work_item_context`，传 `project_id`/`project_key`、`work_item_type`、`work_item_id`，可选 `fields`、`include_comments`。
3. 保存 `run_id`、`context_id`、工作项源 URL、文档读取状态、关联关系摘要。

护栏：

- 文档状态 `partial`：缺失文档不阻塞用户目标时继续；否则报告确切缺失的权限或配置。
- 保留 `context_id`——阶段二要用。

## 阶段二 — 技术方案（技术蓝图）

前置：阶段一的 `context_id`，复用同一个 `run_id`。服务端默认把飞书工作项送进技术蓝图流程：方案由服务端编排，经四道人工关口（澄清作答、仓库确认门、评审阻塞项、终审）后才成为可执行的方案。

### 发起

1. 推荐先做：`search_learning_cases`，用工作项标题/描述加仓库/文件提示检索——相似历史案例显著提升方案质量。
2. 调 `create_feishu_technical_plan`，传 `context_id`，按下面规则带身份参数：
   - `idempotency_key`：用稳定的事件键（例如「工作项 ID + 本次请求」的固定组合），**重试必须复用同一个键**，否则会重复建蓝图。
   - `blueprint_project_id`：只有上游显式给出可信的 Friday Project UUID 时才传。`get_feishu_work_item_context` 返回的 `project_id` / `space_id` 是 Space 身份，**不能**拿来当 Project 传。缺少可信 Project 时允许创建 Space-scoped unbound blueprint，不得仅因此阻断。
   - `primary_team`：工作项快照里有明确且唯一的团队字段时，把它人类可读的值原样传入；缺失或有歧义就留空，服务端会出团队澄清题，原样交给用户。
   - 可选：`repository_ids` 或 `repo_hints`、`context_chunks`、`similar_cases`；`create_document` / `write_comment` / `folder_token` 控制回写飞书。工作项里的「涉及端」「页面入口」字段服务端会自动当选仓证据，不用另传。
3. 保存 `technical_plan_id`（终审和多仓执行都要用）、`blueprint_artifact_id`、文档 URL、`status`、`retry_state`。

返回 `status="partial"` + `blueprint_artifact_id` **是正常的**：蓝图在后台编排，还没经过人审，`repository_tasks` 此时为空或不可执行。它不是「文档写失败但方案有效」，**不能**据此进入阶段三。

### 推进到批准

按 `friday-solution` 的「蓝图推进循环」走，寻址键是 `blueprint_artifact_id`：

1. `get_blueprint_status(artifact_id=blueprint_artifact_id)`，按 `status` 和 `next_actions` 分派，按 `poll_after_ms` 轮询。
2. 四道关口逐一停下来问用户（做法见 `friday-solution` 对应小节）：
   - `needs_clarification` → 把澄清题原样给用户，按答复逐条 `answer_blueprint_clarification(thread_id, body)`；
   - `awaiting_repository_confirmation` → `get_blueprint_repository_gate` 读快照、先过调研证据门禁，用户改仓用 `apply_blueprint_repository_gate_action`，用户确认后 `confirm_blueprint_repository_gate`（原样回传 `gate_token`）；
   - 有未处置的 AI 评审 BLOCKER → `get_blueprint_review` 给用户看，按用户决定 `resolve_blueprint_finding` / `dismiss_blueprint_finding` 或返工；
   - `pending_review` → `get_technical_blueprint` 完整展示 `markdown`，记下 `artifact_version_id` 与 `content_hash`；用户要改调 `request_technical_blueprint_changes`，用户明确批准才调 `approve_technical_blueprint`（四坐标：`technical_plan_id`、`blueprint_artifact_id`、刚展示的 `artifact_version_id`、`content_hash`）。
3. 批准成功返回 `confirmed` 后才进入阶段三。需要完整交接包时，用同一组四坐标调 `get_confirmed_blueprint_handoff`。

宿主有 `friday-plan` subagent 时，把轮询、读快照、读评审和执行用户已授权的动作委托给它，四道关口的用户确认留在主对话。

护栏：

- 绝不替用户作答澄清、锁定仓库、处置 finding 或批准。
- 绝不暴露飞书插件 secret 或应用 secret——它们都在 Friday 服务端。
- 文档回写失败（`retry_state` 里有回写重试）不影响蓝图本身，报告重试状态即可。

## 阶段三 — 多仓执行与回写

前置：阶段二的蓝图已 `confirmed`（`approve_technical_blueprint` 成功）、拿到 `technical_plan_id`，复用同一个 `run_id`。

1. `create_work_item_repo_tasks`，传 `technical_plan_id`——任务已存在时跳过。
2. `execute_work_item_repo_tasks`，传 `technical_plan_id`，可选 `task_ids`、`create_merge_requests`、`write_back`、`reviewer_usernames`、`timeout_seconds`。
3. 长任务用 `get_coding_execution` 轮询对应的 `execution_id`。
4. 每个仓库任务的状态单独跟踪：分支、commit、推送、MR 状态逐仓报告，绝不合并成一个状态。

护栏：

- 蓝图没到 `confirmed` 绝不执行——服务端也会拒绝（仓库集未锁定、未批准），回到阶段二。
- 单仓失败不得中断其他仓库，保留部分成功。
- 执行完成但 MR 失败：用已持久化的分支/commit 重试 `summarize_branch` / `create_merge_request`，不要重跑编码。
- 回写失败不影响执行结果有效性，报告重试状态即可。

## 一条龙模式

按 阶段一 → `search_learning_cases` → 阶段二（发起 → 推进到批准）→ 阶段三 顺序跑完，全程共用第一个 `run_id`。编码成功后服务端会自动提炼学习案例，不用再手动 `create_learning_case`。

**必须停下来问用户的情况**（一条龙也不能跳过）：

- 蓝图需要澄清作答；
- 仓库确认门开着（这次动哪些仓、每个仓干什么）；
- 有未处置的 AI 评审阻塞项；
- 方案待终审（批准或返工）；
- 工作项或必需文档因权限不可读；
- 所有仓库任务都失败且没有可重试的恢复状态。

其余一律继续。部分失败不停流水线：单仓失败不影响其他仓库；文档回写失败不阻塞执行。

最终报告：逐仓任务的分支、commit、推送、MR URL 或恢复动作；外加技术方案文档 URL、飞书回写状态、`context_id`、`technical_plan_id`、`blueprint_artifact_id`、`run_id`。

## HTTP 兜底

MCP 不可用时，所有工具都是 `POST {FRIDAY_BASE_URL}/api/mcp/tools/{tool_name}/` + Bearer 认证；`run_id` 通过 `X-Friday-Run-ID` 头传递。完整契约与多仓任务规则见 [references/http-fallback.md](references/http-fallback.md)。
