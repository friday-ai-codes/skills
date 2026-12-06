---
name: friday-recall
description: "跨仓库代码召回：需要看别的仓库的代码时用它，按最短路径拿到「哪个仓、哪个文件、哪几行」。典型触发：(1) 写前端页面要知道某个接口传什么、回什么、后端在哪（有接口路径）；(2) 线上日志 / 报错里有服务名、文件:行号、错误码，要看出错代码和上下游；(3) 方案调研要知道一个业务功能涉及哪些仓、相关代码在哪；(4) 问题点名了另一个仓库，或者要找一个字面量（错误码、配置键、函数名）在哪些仓出现。反向边界：只关于当前本地工作区已 checkout 的代码时，直接用本地 Grep / Read，不调用 Friday。"
---

# Friday Recall

目标：用最少的调用把**准确的位置**交给你（调用方 agent），由你决定要不要继续深挖。默认最多调用 6 次 Friday 工具。

## 先看问题，选最短路径

| 问题里有什么 | 第一步 | 通常就够了 |
| --- | --- | --- |
| 接口路径（`/study-practice/training/...`），想知道传什么、回什么、后端在哪 | `describe_api(path, method?)` | 是：一次返回后端仓、路由、实现位置、请求 / 响应字段 |
| 日志里的服务名 + `文件:行号` | `find_code(query=整行日志)` | 再 `get_repository_file` 读报错行前后各约 15 行 |
| 错误码、配置键、函数名等字面量，不知道在哪个仓 | `find_code(query, scope="all")` | 结果是精确匹配的文件位置 |
| 业务描述（「例句发音怎么播放」「小节进度怎么算」） | `find_code(query)` | 读排名前 1～2 的文件相关行 |
| 已经有了一个代码位置，要看它调用了谁、谁调用它、用了哪些类型 | `expand_code_context(repository_id, file_path, line)` | 接口方法会直接展开到实现 |
| 只想知道该找哪个仓，不要文件 | `route_repositories(query)` | — |

`find_code` 会自动带上你当前所在的仓（MCP 从启动目录的 git remote 推出来），并在问题点名仓库时跳过选仓。不要先调 `route_repositories` 再搜：`find_code` 已经包含这一步。

## 读结果的方式

- `find_code` 每条结果只有位置和一行预览。挑**排名最前、预览看起来最相关**的 1～2 个文件，用 `get_repository_file(repository_id, file_path, start_line, end_line)` 按行号范围读（一般 ±20 行），不要读整个文件。
- `ranker.files = "jev"` 表示文件顺序经过 jev 判断；`"fallback"` 表示 jev 不可用、按检索分数排序，要多看一两个候选。
- `repositories[].tags`：`named` 问题点名、`endpoint` 接口表命中、`service_prefix` 按路径首段对上服务（路由未抽取）、`semantic` 语义匹配。确定性的标签比 `semantic` 可信。
- 结果不够时用 `next_cursor` 续页；需要直接看代码片段时 `detail="snippets"`（每条附 20 行）。
- `status = "no_results"` 时按 `suggestions` 换问法，不要自己猜标识符去 grep。

## 停止规则

1. 能回答用户的问题就停。不去追用户没问的调用层、没问的仓。
2. 默认最多 6 次 Friday 调用。到了预算还没答完：先回答已知部分，写清楚缺什么，由用户决定是否继续。
3. 不猜标识符去 `grep_repository`；`grep_repository` 先用 `output_mode="files_only"` 看分布。
4. 读文件必须带行号范围。
5. 简单查找不交给子代理，直接在主对话里做。

## 交给调用方的格式

```
结论：一两句话回答问题。
位置：
- backend/study-practice:internal/service/training.go:116  BatchGetSubsectionProgress（处理入口）
- backend/study-practice:api/study_practice/study_practice.proto:1324  rpc 定义
依据：describe_api 接口表命中 / find_code 精确匹配 / expand_code_context SCIP
未覆盖：例如「缓存层没看」「该仓索引是 N 天前的快照」
```

## 常见情况

- **接口在多个仓都有（status=ambiguous）**：通常是 BFF / 网关转发。看 `candidates`，结合当前仓实际调用的服务挑一个，或在回答里列出来。
- **status 为 route_unresolved**：接口表没抽到这条路由，但已按路径首段给出后端仓。在该仓用 `find_code(query=接口路径, scope="repositories", repositories=[仓])` 精确找。
- **`precision: "approximate"`**（`expand_code_context`）：该仓没有 SCIP 索引，调用关系是按名字匹配的，可能有遗漏。
- **看不到这些工具**：MCP 版本低于 0.8.0，按 `friday` 技能的「环境未就绪」升级；或者 MCP 启动时没开 recall 工具集（`--toolsets`）。
