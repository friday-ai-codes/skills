---
name: friday-solution
description: "由 feature list 生成技术方案（技术蓝图）：判定每个功能点是新增还是改造，经仓库调研给出关联仓库，再由人逐关确认——澄清作答、仓库确认门、评审阻塞项处置、终审批准——最后得到「分仓方案 + 整体方案」（含落点文件与伪代码）。典型触发：「根据这份 feature list 出技术方案」「这些需求要改哪些仓库」「帮我看看这批功能哪些是新增哪些是改造」「基于当前分支的需求清单做技术方案」，以及用户明确说要「创建/生成技术方案」。核心机制：服务端技术蓝图是唯一事实源，下一步能做什么以 get_blueprint_status 的 next_actions 为准；四类人工决策绝不替用户拍板。反向边界：单个零散需求走 friday-code；飞书工作项（含其技术方案、多仓执行）走 friday-feishu。"
---

# Friday Solution

把一份 feature list 变成经人确认的技术方案。与 `friday-code`（单需求 → 编码计划 → MR）不同，本技能处理的是**成批功能点**，产物是给人看的技术蓝图：每个功能点是新增还是改造、落在哪些仓库、改哪些文件、关键逻辑长什么样。

## 前置门槛

看不到 `friday` MCP 工具，或调用返回 401，引导用户运行 `npx -y @friday-ai-codes/mcp@0.8.0 setup`（见 `friday` 技能「环境未就绪」一节）。MCP 客户端会把 401 和 403 都报成 `mcp_authentication_failed`，用错误结果 `_meta['friday/error'].http_status` 区分：401 是令牌失效，引导重跑 setup；403 多半是项目权限（不是项目成员、服务账号令牌调了写入工具），如实告诉用户，不要让用户重建令牌。保留首个响应的 `run_id`。

本技能依赖蓝图工具（`get_blueprint_status`、仓库确认门三件套、finding 处置、`approve_technical_blueprint`）。运行时里没有这些工具，说明 MCP 版本过旧：告诉用户升级 MCP 并停止，**不要**退回旧的三段式链路绕过人审。

## 第一性原理：谁说了算

1. **状态与可做的动作只认服务端**。蓝图当前在哪一步、下一步允许调哪些工具，以 `get_blueprint_status` 返回的 `status` / `waiting_on` / `next_actions` 为准。`next_actions` 里没有的工具不要调；不要根据自己对流程的印象猜下一步。
2. **四类决策只属于用户**，Agent 只负责把材料原样摆出来、把用户的原话交回去：
   - 澄清作答（AI 提的待澄清问题）；
   - 仓库确认门（这次到底动哪些仓、每个仓干什么）；
   - 评审阻塞项处置（AI 评审提出的 BLOCKER：修还是判误报）；
   - 终审（批准，或打回返工）。
3. **`completed` 不等于批准**。只有 `current_status=confirmed` 的蓝图才能拿去编码；`pending_review` 是「方案已出、还没人审」，只能当草稿展示。
4. **轮询听服务端的节奏**：按 `poll_after_ms` 间隔再查；只有终态（`confirmed`、`failed` 等）时 `poll_after_ms=0`，停止轮询。等人时（`waiting_on` 非空，如澄清、仓库确认门、终审）服务端会把间隔拉长到 10 秒以上——这时先把关口材料交给用户、等用户回话，不要空转轮询；429 按 `_meta` 里的 `friday/retry_after_ms` 退避。

## 第一步：发起

三种取数源，选一个（优先级 `feature_list_text` > `project_id` > `branch_name`）：

| 场景 | 参数 |
| --- | --- |
| 用户在本地分支上说「基于这个需求出方案」 | `branch_name=<当前分支>`（先 `git rev-parse --abbrev-ref HEAD`） |
| 用户给了 Friday 项目 | `project_id` |
| 用户直接贴了 feature list 原文 / 本地有需求文档 | `feature_list_text`（读文件内容传进去） |

```
create_feature_tech_plan(branch_name="feat/xxx")
```

需求里有「涉及端：」「页面入口：」两行（全角冒号）时原样保留在 `feature_list_text` 里——路由会把它们当选仓证据。可选 `repository_ids` 收窄候选仓范围，但只是收窄，最终选仓仍由用户在仓库确认门决定。

返回里要关注：

- `artifact_id` + `current_status`：**有就说明走的是技术蓝图（服务端默认）**，记下 `artifact_id`，进入「蓝图推进循环」。
- `session_id`：方案会话 ID，和 `artifact_id` 一起保留。
- `classification`：功能点分类。`summary` 是 `{new, modify, unclear}` 计数；`items[]` 每项含 `change_type`、`evidence_files`（判 modify 的证据文件）、`suggested_location`（判 new 的建议落点）。
- `feature_count` / `truncated`：`truncated=true` 说明 feature list 过大被截断，要告知用户。
- `questions[]`：蓝图模式下每题的 `question_id` 就是蓝图线程 `thread_id`，`kind` 标明题型，`recommended` 恒为空——**没有「按推荐兜底」这回事**。

**分支未绑定项目**（`error_code="branch_not_bound"`）：提示用户去项目工作台「关联分支」绑定，或改用 `project_id` / `feature_list_text`。不要自己瞎猜项目。

**项目没录 feature list**（`error_code="empty_feature_list"`）：如实告诉用户，别拿空清单硬跑。

返回里**没有** `artifact_id` 时，服务端被切回了旧链，见文末「旧三段式（仅服务端切回旧链时）」。

## 蓝图推进循环

```
get_blueprint_status(artifact_id=...)
```

按 `status` 分派，处理完回到这里再查一次：

| `status` / `waiting_on` | 含义 | 怎么做 |
| --- | --- | --- |
| `accepted` / `running` | 服务端在路由、调研、拟方案 | 按 `poll_after_ms` 等，再查 |
| `needs_clarification` | AI 有待澄清问题 | `next_actions` 里有 `answer_blueprint_clarification` 时见「关口一：澄清作答」；没有作答工具说明是阶段切换中的瞬时状态，继续按 `poll_after_ms` 轮询 |
| `awaiting_repository_confirmation` | 仓库确认门开着 | 见「关口二：仓库确认门」 |
| `waiting_on=repository_research_failed` | 有候选仓调研失败 | 见「仓库确认的调研证据门禁」 |
| `recovering` | 某仓方案或融合失败，正在恢复 | `next_actions` 里有 `retry_blueprint_repo_plan` / `retry_blueprint_merge` 时，先告诉用户哪个仓失败、为什么，用户同意再重试；否则继续等 |
| `pending_review` | 方案已出，等人审 | 见「关口三」「关口四」 |
| `confirmed` / `done` | 已批准 | 见「交付给用户」 |
| `failed` | 失败 | 读错误原文告诉用户，不要自己重新发起 |

`next_actions` 里出现 `resolve_blueprint_finding` / `dismiss_blueprint_finding` 时，说明有未处置的 AI 评审 finding，进「关口三」。

### 关口一：澄清作答

1. `get_technical_blueprint(artifact_id)`，读 `pending_clarifications`。
2. 把每道题的问题、选项、上下文**原样**呈现给用户，讲清楚它在问什么；拿到用户真实答复。
3. 逐条调 `answer_blueprint_clarification(thread_id, body=用户原话)`，一次只答一个 `thread_id`。
4. 回到 `get_blueprint_status`。

不要把仓库确认题（`kind=repo_confirmation`）拿来作答——它会返回 `not_answerable`，仓库走关口二。AI 评审 finding 也不能作答，走关口三。

### 关口二：仓库确认门

1. `get_blueprint_repository_gate(artifact_id)` 读快照：逐仓 `role`（direct / indirect）、`responsibility`、`fitness`（`verdict`、`task_status`、`current_state_summary`）、`pending_research`、`removed`，以及 `gate_token`、`ready_to_lock`、`lock_blockers`。
2. 先过「仓库确认的调研证据门禁」（下一节）。证据不全时不得请用户确认。
3. 证据齐全时，把每个仓的角色、职责、适配结论和现状摘要列给用户，问：要不要增删仓、改角色、改职责。
4. 用户要改的，逐条调 `apply_blueprint_repository_gate_action`：
   - `add_repo`（可带 `role`、`confidence`）、`remove_repo`（带 `reason`）、`reclassify_role`（必带 `role`）、`edit_responsibility`（带 `responsibility`，需要重新调研时 `rerun=true`）、`upgrade_research`（升级深度调研）；
   - 改动可能触发后台调研（`requires_research`），等 `pending_research` 清空后**重新读快照**，把新结果再给用户看。
5. 用户明确说「就这些仓，确认」且 `ready_to_lock=true` 时，调 `confirm_blueprint_repository_gate`，原样回传**最近一次读快照**得到的 `gate_token.gate_version` → `expected_gate_version`、`gate_token.gate_snapshot_hash` → `expected_gate_snapshot_hash`。
   - `409 blueprint_gate_stale`：快照变了，重读、重新给用户看、重新确认；
   - `409 blueprint_gate_pending_research` / `blueprint_gate_pending_clarification`：先等调研 / 先过关口一；
   - `409 blueprint_gate_already_locked`：已经锁定成功，**不要重试**，回到 `get_blueprint_status`。
6. 锁定后服务端异步拟分仓方案，回到推进循环。

### 关口三：评审阻塞项

`approve_technical_blueprint` 返回 `409 blocked`，或 `next_actions` 里出现 finding 处置工具时：

1. `get_blueprint_review(artifact_id)`，读 `finding_groups`（按规则归并的意见组）、`findings` 与 `unresolved_blockers`。
2. **按组**给用户看：每组说明规则含义、条数、代表性原文和是否阻塞，先列阻塞组；用户要看细节时再展开组内逐条。同一组往往是同一个根因（例如一批「接口缺交付信息」其实都是「这些不是本次交付的接口」），优先问用户这一组该怎么定，再按决定逐条处置。问用户：
   - 需要改方案 → `request_technical_blueprint_changes`（见关口四的返工范围），改完重新评审；
   - 已经采纳并修好 → `resolve_blueprint_finding(thread_id, reason)`；
   - 判为误报 → `dismiss_blueprint_finding(thread_id, reason)`。
   `reason` 写用户的理由，不能空。
3. 回到 `get_blueprint_status`。

### 关口四：终审

1. `get_technical_blueprint(artifact_id)`，把 `markdown` **完整**给用户（首行「未经确认」水印如实保留），并记下这次读到的 `artifact_version_id` 与 `content_hash`。
2. 用户要改：调 `request_technical_blueprint_changes(artifact_id, comment=用户原话, rework_scope=...)`，Agent 不得私改正文。`rework_scope`：
   - `review` 只重跑 AI 评审；
   - `merge` 重新融合（默认，不重跑分仓方案）；
   - `repos` 只重跑 `rework_repository_ids` 指定的仓；
   - `full` 从路由与逐仓调研重来。
   按用户意见选最小范围，拿不准时问用户。
3. 用户明确批准：
   - **feature list 发起的蓝图没有 `technical_plan_id`，MCP 里批不了**——告诉用户到 Friday Web 控制台的技术方案页面批准，批完回来 `get_blueprint_status` 确认已是 `confirmed`。
   - 带 `technical_plan_id` 的蓝图（飞书工作项发起，见 `friday-feishu`）才调 `approve_technical_blueprint`，四个坐标 `technical_plan_id`、`artifact_id`、`artifact_version_id`、`content_hash` 用**刚展示给用户的那一版**。`stale` 表示版本已变，必须重新取件、重新展示、重新确认。

## 仓库确认的调研证据门禁

`repo_confirmation` 只有在候选仓调研成功且证据可读时才是可以交给人类回答的确认题。读 `get_blueprint_repository_gate` 快照时，若任一 direct 候选的 `task_status` 为 `failed`，或者候选的 `responsibility` 为空、`fitness.verdict` / `fitness.reasons` 为空、`current_state_summary` 为空，必须标记为调研失败并停止在研究恢复门禁：

- 不得发布或展示为可回答的 `repo_confirmation`，不得要求人类在无证据时盲选仓库。
- 不得调用 `answer_blueprint_clarification`，也不得把路由分数或 `matched_domains` 冒充仓库现状证据。
- 必须明确列出失败仓库与缺失字段，并重跑 repo_research：经用户同意后对这些仓调 `apply_blueprint_repository_gate_action`（`upgrade_research`，或 `edit_responsibility` + `rerun=true`）。**不要用 `start_repo_research`**——那是独立的沙箱单跑，不会写回这个蓝图。
- 恢复成功后重新读快照，只有所有 direct 候选具备职责、适配结论和现状摘要，才可请用户确认。
- 研究恢复期间不得批准、生成 Coding envelope 或派发 Coding。

## Project、Space、Team 与仓库职责边界

- Project 是可选业务身份，只能来自显式可信 UUID 或唯一严格工作项关联；Space 只定义当前调用者可访问的仓库宇宙，绝不能把 Space 首个 Project 当身份，也不能把 Space 全仓当 Team。缺少可信 Project 时允许创建 Space-scoped unbound blueprint，不得仅因 Project 缺失而阻断。
- Team 只能来自可信 work-item/team 字段、Repository facets 或已确认的项目仓库关联。Team 缺失或存在歧义时，必须在仓库路由前向人类澄清，禁止依赖 Space、项目相似度或历史名称猜测。
- 路由上下文必须包含 PRD、feature list、测试 case、飞书字段、技术文档与显式仓库名，并保留来源和置信度。显式仓、可信 Team 核心仓、项目确认仓与可信历史可突破 Top-N 候选预算；Project/知识相似度只作软证据，不能形成 hard scope。
- route 阶段只产 candidate，不得按路由置信度或 charter 命中预判 `direct`。最终 `direct`/`indirect`/`irrelevant` 必须由逐仓 research 决定；`direct` 必须给出唯一职责和具体 file/API/model 拟修改位置。`unsuitable` 必须归为 `irrelevant` 并在人工确认前排除，`partial` 必须明确按 `indirect` 或待裁决处理。

飞书工作项发起蓝图时的 `idempotency_key`、`blueprint_project_id`、`primary_team` 规则见 `friday-feishu`。

## Subagent 委托（Cursor / Claude Code 优先走这条）

宿主里存在 `friday-plan` subagent 时，把「发起、轮询、读快照/读评审、按用户原话执行动作」委托给它，**主对话只做与用户的确认**：

1. **派发起单**：feature list 原文 / project_id / 分支名交给 `friday-plan`。它发起后轮询到第一个需要人决策的关口，把材料原样带回。
2. **主对话做确认**：按对应关口把材料给用户，拿到真实答复（包括「确认锁定这些仓」「批准」这类明确授权）。
3. **派续跑单**：`artifact_id` + 用户答复原文 + 要执行的动作交给 `friday-plan`。它执行后继续轮询到下一个关口或终态。

`friday-plan` 被禁止替用户作答、锁定仓库、处置 finding 或批准。没有 subagent 机制的宿主按上文直接驱动工具，流程与护栏完全一致。

## 交付给用户

方案到 `confirmed` 后，把 `markdown` 完整给出来，别只给摘要。然后补充：

- `artifact_id`、`artifact_version_id`、`session_id`、`run_id`
- 分类统计：新增 N 个、改造 M 个、待定 K 个
- 涉及仓库清单与各自职责
- `truncated=true` 时说明有功能点未纳入

方案停在 `pending_review` 时也可以先给用户看，但必须明说「这是未经批准的草稿」，并告诉用户去哪批准。

方案已自动沉淀进 Friday，可在项目里检索到，不用另外保存。

## 与其它技能的边界

| 情况 | 去哪 |
| --- | --- |
| 成批功能点 / feature list → 技术方案 | 本技能 |
| 只要仓库路由与落点判定矩阵，不要完整方案 | `friday-routing` |
| 单个需求 → 编码计划 → 执行 → MR | `friday-code` |
| 飞书工作项 → 技术方案 → 多仓 MR | `friday-feishu` |
| 想知道项目现在做到哪、需求在哪 | `friday-dev` |

`friday-routing` 的矩阵可以作为仓库确认门里和用户讨论的参考，但以蓝图快照为准。

**只有 `confirmed` 的方案才能接着编码。** `pending_review` 或更早的状态一律不得转给 `friday-code` / `execute_coding_plan`。

## 护栏

- **不替用户决策**：澄清作答、仓库集、finding 处置、批准与返工，一律经用户明确答复。
- **不编造落点**：`evidence_files` 里没有的文件路径，不要写进给用户的说明。判 `unclear` 就如实说判不出。
- **不越过服务端**：`next_actions` 里没有的动作不调；坐标（`gate_token`、`artifact_version_id`、`content_hash`）一律用最近一次读到的原值。
- **fail-soft**：Friday 不可用时向用户说明并退回本地处理，不阻断他的工作。
- 输出里绝不回显 Access Token。

## 外部编排宿主专用：宿主 Issue 的取消与 CAS

本节只在本技能被外部编排系统驱动、且存在「宿主 Issue」时适用；Cursor / Claude Code 里直接对话使用时没有宿主 Issue，跳过本节。

### Cancelled/orphan 只读不变量

宿主 Issue 状态为 `cancelled` 但 artifact 仍为非终态时按 orphan 处理并停止自动推进，不能伪造完成或批准。一旦宿主 Issue 为 `cancelled`，无论 Friday artifact 处于什么状态，Issue 状态与 Friday artifact 均为只读。只读取两侧状态、报告 orphan 并立即退出：

- 禁止把 `cancelled` 改为 `blocked`、`in_progress` 或 `done`，也禁止任何等价的 Issue 状态迁移或复活操作。
- 禁止调用 `create_feishu_technical_plan`。
- 禁止调用 `answer_blueprint_clarification`。
- 禁止调用 `approve_technical_blueprint`。
- 禁止调用 `request_technical_blueprint_changes`。
- 禁止调用 `start_repo_research`。
- 禁止调用仓库确认门与 finding 处置的写工具。
- 禁止派发 Coding，也禁止创建或唤醒任何后续任务。

只有宿主策略明确允许时，才能追加不改变状态的 reconciliation `metadata` 或评论；否则只在当前执行结果中报告 orphan 后退出。即使通用 Agent 规则要求把阻塞任务设为 `blocked`，本只读不变量仍优先，必须保持 `cancelled`。

这个优先级同样适用于 HTTP fallback。canonical 工具缺失时应报告运行时版本过旧并停止，不能退回三段式链路绕过人审或 Coding 门禁。

### 写时取消 preflight / CAS

不得依赖 run 启动时或上一步缓存的 Issue 状态。每一次写操作都必须独立执行以下门禁：

1. 紧邻写入前重新读取宿主 Issue 的 `status` 与 `revision`，把该 revision 作为 `expected_revision`；读取与写入之间不得执行其他操作。
2. 下列动作全部算写操作：Issue 状态写入、Issue metadata 写入、Issue 评论写入，以及 `create_feishu_technical_plan`、`answer_blueprint_clarification`、`apply_blueprint_repository_gate_action`、`confirm_blueprint_repository_gate`、`resolve_blueprint_finding`、`dismiss_blueprint_finding`、`approve_technical_blueprint`、`request_technical_blueprint_changes`、`start_repo_research`、legacy `create_feature_tech_plan` / `confirm_feature_tech_plan` 和 Coding 派发。
3. 若最新 `status=cancelled`，必须 fail-closed，立即按只读不变量退出；若 revision 已变化，必须立即重新预检，禁止沿用旧快照。
4. 宿主写接口支持 `expected_revision` 时必须使用 CAS；CAS 冲突后重新读取并重新判定，绝不能把冲突当作成功或退回无条件写入。宿主仅提供非 CAS CLI 时，也必须执行紧邻写入的重检，并且不得在重检与写入之间插入轮询、模型调用或其他副作用。

这里的 Issue 评论写入指 Agent 主动调用评论接口；宿主自动投递 run 最终结果不属于 Agent 可控制的 mutation，但最终结果在 cancelled 场景只能报告 orphan，不能宣称或触发状态推进。

## 旧三段式（仅服务端切回旧链时）

`create_feature_tech_plan` 返回里没有 `artifact_id`，说明服务端把 feature list 入口切回了旧链，这时按三段式走：

1. `create_feature_tech_plan` 返回 `status="awaiting_confirmation"` 和 `questions`（含 `recommended`）。把问题原样给用户：仓库确认题、改造复核题、待定指认题，并附上 `classification.items` 的证据文件。
2. 拿到真实答复后 `confirm_feature_tech_plan(session_id, answers=[{question_id, selected, freeform_text}])`。用户明说「按推荐来」时才可传 `answers=[]`。
3. 返回 `researching` 时按十几到几十秒间隔调 `get_feature_tech_plan(session_id)` 轮询（每次调用都会推进编排），直到 `completed` / `failed`；多次仍未完成就把 `session_id` 给用户稍后再查。

蓝图会话调 `confirm_feature_tech_plan` 会返回 `blueprint_thread_answer_required`——看到这个错误就说明应该走上面的蓝图流程。

## HTTP 兜底

MCP 不可用时，所有工具都是 `POST {FRIDAY_BASE_URL}/api/mcp/tools/{tool_name}/` + Bearer 认证；`run_id` 经 `X-Friday-Run-ID` 头传递。完整契约见 [references/http-fallback.md](references/http-fallback.md)。
