# Curu Labs 双核分仓架构：`vbot`（日常办公）× `vcoder-cloud`（K8s Coder 云端编程）

- **更新日期**：2026-12-07
- **关联基线**：[VBot 架构与开发指南](../DEVELOPMENT.md) · [VCoder × bot-lite 早期融合方案](vcoder-bot-lite-unification-design.md) · [OpenHands & Grok Bot 调研](openhands-and-grok-bot-analysis.md)

> **2026-12-09 更新**：Go Agent 内核、Rust `vcoder-runner` 执行器与 `specs/agent-rpc` 已从 `vbot-controld` / `vcoder-cloud` 抽出到共享仓库 [`curu-labs/agent-core`](https://github.com/curu-labs/agent-core)，两套控制面与 `vbot-app` 均按版本引用。下文中“`vcoder-cloud` 为权威 Rust 执行器源”“`sync-runner.mjs` SHA-256 单向镜像”等描述已被取代，现以 [架构与开发指南 §1.3](../DEVELOPMENT.md) 为准。

---

## 1. 架构演进与分仓决策

围绕 **“1～2 人长期维护整条产品线 + 支撑 1000+ 并发用户 + 充分利用现有 K8s Coder 研发集群”** 的工程目标，产品线进一步按 **「日常办公协同（`vbot`）」** 与 **「云端自主软件工程（`vcoder-cloud`）」** 拆分为职责纯粹的双云端仓库，配合本地 `vcoder`（CLI + VSCode）：

1. **新建独立仓库 `curu-labs/vcoder-cloud`（云端自主编程 Agent 平台）**：
   - **直接复用已验证成熟的 Go SWE Agent Core + Rust `vcoder-runner`**：无需包装不稳定、不可控的 Node/TS 无头 CLI，由 Go 无状态服务 `vcoder-cloudd` 承载 1:1 CLI-Parity SWE Loop、`Explore/Plan` 代码子代理、`StuckDetector`、`TurnCheckpoint` 审批挂起与零密钥 `gitforge` PR 发布；
   - **依托既有 K8s `Coder` 常驻主力工作区**：在 Coder Terraform 模板中通过 `coder_script (run_on_start = true)` 自动拉起零依赖静态单二进制 `vcoder-runner` 反向连入 `vcoder-cloudd`；`vcoder-cloudd` 使用用户授权的个人 Coder Token 按需唤醒休眠 Workspace（`transition = "start"`），并通过 `vcoder-runner` 的 `WorkspaceGuard` 将每次研发任务物理锁定在 `~/.vcoder/worktrees/<repo>-<task_id>` 独立 Git Worktree 中，共享既有编译缓存且绝不污染开发者主目录 `~/workspace/*`。
2. **纯化 `curu-labs/vbot`（7×24 日常办公与团队协同工作台）**：
   - **提示词与工具彻底去 SWE 化**：常驻 Bot 采用日常办公系统提示词（`BuildOfficeBotSystemPrompt`）与办公工具集（`OfficeBotToolSpecs`），专注跨 SaaS 应用协同（飞书、Plane、Jira、Confluence、MCP）、结构化文档与报表产出（`deliver_file`）、定时巡检（`no_update`）与统一待办收件箱（Pending Hub）；
   - **保留每用户专属轻办公 VM 池**：`1~2C / 2Gi` + `5Gi` 持久办公 PVC，作为数字同事常驻的日常办公桌面（`/workspace` 存放汇报文档、历史巡检基线、Python 数据处理脚本与持久浏览器登录态）；轻办公 Agent Loop 始终挂载在该轻办公 VM 上运行；
   - **标准跨服务研发派单**：遇到仓库级编码、编译排错与提 PR 任务时，像 Grok Bot 调用云端 Coding Agent 一样，通过标准任务接口委托 `vcoder-cloud` 执行，利用 `wait_for(event="vcoder_task")` 零协程等待，并将方案审批、PR Diff 审批与 **一键打开 Coder Web IDE / VS Code 直连 Worktree** 卡片统一汇聚回 VBot 工作台与飞书。

---

## 2. 全组织 7 仓库职责矩阵与单向复用流

| 仓库 | 定位 | 核心职责与代码归属 |
| :--- | :--- | :--- |
| **`vbot`** | 7×24 日常办公与协同工作台 | Go 办公控制面 `bot-controld`、`vm-browserd`、轻量办公容器池调度、`vcoder-cloud` 派单客户端、Tauri 2 桌面壳 `vcoder-desktop` 与 `apps/desktop-web` |
| **`vcoder-cloud`** | K8s Coder 云端编程 Agent 平台 | Go SWE 控制面 `vcoder-cloudd`、Coder `/api/v2` 唤醒与 Worktree 隔离器、**权威 Rust 执行器 `crates/vcoder-{protocol,fs,search,pty,sandbox,runner}`** 及可复用的公共 Go 底座 `pkg/*` |
| **`vcoder`** | 本地 CLI 与 IDE 编程副驾 | 100% TypeScript 本地终端 CLI、VSCode 插件及权威共享对话 UI 上游源（`@vcoder/shared`、`@vcoder/ui`） |
| **`vbot-deploy`** | K8s + Coder + Compose 运维仓 | `vbot` + `vcoder-cloud` 的 K8s/Compose 部署清单、镜像构建文件及 **`coder/vcoder-runner.tf`（`coder_script` 自启动模块）** |
| **`vbot-hub`** | 声明式岗位模板与 Skills 集市 | `vcoderbot.grok/1` 办公与研发协同岗位包、标准 `Skills` SOP 唯一事实源 |
| **`curu-labs.github.io`** | 官方门户与在线集市 | 产品矩阵导览、`vbot-hub` 在线浏览下载集市、静态安装脚本托管 |
| **`.github`** | 组织门面与治理规范 | 组织主页与通用开源治理策略（另按需保留 `obsidian-vcoder` 独立上架仓） |

### 零双份手改铁律
- **Rust 执行器唯一源 + SHA-256 单向镜像**：6 个基础与 Runner Crate 唯一维护在 `vcoder-cloud/crates/`；`vbot` 通过 `scripts/sync-runner.mjs`（含 `.runner-sync-manifest.json` SHA-256 只读守卫）单向同步，确保两仓各自 CI 与 Docker 镜像构建完全自包含且零代码漂移。
- **双环境同构执行、双人设物理隔离**：`vbot` 轻办公 Loop 绑定轻办公 VM 与办公提示词/工具集；`vcoder-cloud` SWE Loop 绑定 K8s Coder 研发工作站、强制 Git Worktree 隔离与 1:1 `VCoder` 程序员提示词。
- **共享 UI 单向镜像**：保持 `vcoder` → `vbot/packages/` 的 `pnpm sync:ui` SHA-256 只读同步不变。
