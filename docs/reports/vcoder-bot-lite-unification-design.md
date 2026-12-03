# VCoder × bot-lite 融合与 vbot 架构设计方案

- **整理日期**：2026-12-01（2026-12-02 同步更新 M1–M4 实现状态与 M5/M6 收口规划）
- **前置调研**：[OpenHands 与 Grok Bot 架构演进及社区实战启示](openhands-and-grok-bot-analysis.md)
- **关联基线**：[vbot 架构与开发指南](../DEVELOPMENT.md)、[Cloud 控制面说明](../../cloud/README.md)、[Native & Runner 说明](../../crates/README.md)、[Shared UI 说明](../../packages/README.md)、[Agent RPC 规范](../../specs/agent-rpc/README.md)
- **对照来源仓**：原 `VCoder` 仓（分布式控制底座、同构 Rust Runner、共享对话 UI）与原 `bot-lite` 仓（`docs/proposals/0001`～`0011` 持久 AI 同事领域模型）

---

## 1. 背景与核心判断

在 **1～2 人长期维护整条产品线** 且目标支撑 **1000+ 并发云端用户** 的约束下，系统性对照 `VCoder` 与 `bot-lite` 两套代码仓后得出核心架构判断：

> **`bot-lite` 探明了“持久 AI 同事（Persistent AI Teammate）”的产品灵魂与业务闭环，而 `VCoder` 建好了 `bot-lite` 最缺的“工业级 SWE 编码内核、多 Pod 分布式无状态控制底座与统一 Tauri 工作台”。两者合流不是推倒重写，而是新建聚焦的 `vbot` 仓库，用 `VCoder` 的分布式骨架与同构 Rust Runner 承载 `bot-lite` 已验证成熟的领域层，并一次性砍掉双桌面壳包袱与外部 OpenHands 依赖。**

### 1.1 双源仓能力长板与短板对照

| 维度 | 原 `bot-lite` 积累与瓶颈 | 原 `VCoder` 积累与缺口 | `vbot` 融合后的形态 |
| :--- | :--- | :--- | :--- |
| **产品与业务模型** | **成熟**：完整 Bot 实体（`0001` 身份、岗位 `instructions`、工具白名单、叠加审批、首席标记）、单 Bot 唯一主会话、双层记忆（`user_facts + bot_memories`）、`botpkg` 导入导出 | **缺口**：云端仅有临时工程 `Session`，无持久岗位同事实体与分层记忆 | `cloud/internal/bot/` 完整承载持久 Bot、1:1 主会话、双层记忆与声明式模板 |
| **自治触发与人机协同** | **成熟**：`cron/once` 定时调度、`no_update` 静默完成、`wait_for(process_exit \| timer)` 自唤醒（`0005`）、紧急插话 1s 摘后台、统一待办表、飞书接入（`0006`） | **部分具备**：具备三档优先级队列（`now > next > later`）与零 Goroutine 占用的 `TurnCheckpoint`，但缺定时自唤醒与多入口待办同步 | 合并 `TurnCheckpoint` + 定时/自唤醒调度 + `allow_with_patch` + 桌面/飞书双向幂等同步 |
| **SWE 编码与 PR 评审** | **瓶颈明显**：机器端仅基础 shell/文件接口，导致 `0008`（PR 评审）与 `0010`（SWE）被迫外接自建 OpenHands，产生**密钥进容器**安全风险与黑盒排障负担 | **核心长板**：原生具备 `Read/Edit/Write/Glob/Grep/Bash`、`Read-Before-Edit` 防冲突、LCS Diff、`/rewind` 原子回滚、Git Worktree 隔离与流式 Thinking | **彻底废弃外部 OpenHands**：原生 Loop + Worktree + `Vault` 盲注凭据单卡 Diff 审批推 `swe/*` 分支提 PR |
| **水平扩展与多租户** | **瓶颈明显**：活跃状态、委派等待图、群锁 `groupMu`、桌面接管锁与 SQLite 强绑单进程内存，无法多实例扩容 | **核心长板**：Go + PostgreSQL (`pgx/v5`) + Redis Streams/Directory、跨 Pod `/internal/runner-rpc` 转发、租户与设备鉴权隔离 | 全部会话、检查点、委派防环图、凭据与飞书状态落库，支撑无状态多 Pod 水平扩展 |
| **执行环境与浏览器** | **互补性强**：`provisioner` 支持一人一机持久卷 `Stop/Start` 休眠唤醒；`machine` 内置零重依赖 CDP 可访问性树浏览器与 Xvnc 接管（`0007`） | **互补性强**：单二进制零依赖 Rust `vcoder-runner` 同构运行于本地桌面与云端 VM，但原 `sandboxpool` 偏临时销毁且无浏览器伴生 | Rust `vcoder-runner` 为主进程 + 持久 Machine 休眠唤醒 + 云端镜像伴生 `vm-browserd`（CDP + 接管） |

---

## 2. 仓库切分与演进归属决策

为彻底消除“一个仓库同时维护 TS CLI、VSCode 插件、Rust Runner、Tauri 壳、Go 云端四套工具链”的心智与构建负担，产品线切分为两个职责纯粹的工程仓：

1. **独立仓库 `vbot`（本仓：承载 Tauri 桌面端 App + 同构 Rust Runner + 7×24 Bot 云）**：
   - **桌面端**：固定为 **纯 Tauri 2（[`crates/vcoder-desktop`](../../crates/README.md)）+ 独立前端（[`apps/desktop-web`](../../apps/desktop-web/README.md)）+ 单向只读镜像的共享对话 UI 底座（[`packages/{core-contracts,shared,ui}`](../../packages/README.md)）+ 内嵌本地 Rust `vcoder-runner`**，不保留兼容 Electron 壳与本地 Node/TS `agent-core`。
   - **云端（[`cloud/`](../../cloud/README.md)）**：单一 Go Module 承载无状态控制面 `bot-controld`、独立机器供给守护 `provisionerd` 与云电脑浏览器伴生守护 `vm-browserd`。
2. **原 `VCoder` 仓库纯化减负（待执行 M6 收口）**：
   - 迁出 `crates/`、`services/agent-core/`、`apps/desktop-shell/` 与 `cloudBotBridge.ts`，纯化为 **100% TypeScript 的本地轻量编码工具仓（CLI + VSCode 插件）**，并继续作为 `@vcoder/shared` 与 `@vcoder/ui` 的权威上游源（本仓通过 `pnpm sync:ui` 单向同步、`pnpm check:ui-sync` SHA-256 守卫）。
3. **原 `bot-lite` 原型仓平稳归档（待执行 M6 收口）**：
   - 执行 Feature Freeze（终止 `0010` 外部 OpenHands 对接），核心领域能力已在 `vbot` 闭环验证后标记为只读归档（Archive）。

```mermaid
flowchart TD
    subgraph DesktopHost["用户本机：Tauri 2 Desktop App"]
        Web["apps/desktop-web (React + Vite)<br/>本地工程轨 + 云端 Bot 花名册/Pending 收件箱/接管窗"]
        Tauri["crates/vcoder-desktop<br/>原生窗口 / 托盘 / 0600 凭据存储"]
        LocalRunner["内嵌本地 vcoder-runner<br/>操作当前打开的本机代码目录"]
        Web <-->|"Loopback"| Tauri
        Tauri --> LocalRunner
    end

    subgraph Ext["外部协作与生态"]
        Feishu["飞书私聊 & 交互审批卡<br/>(/webhooks/feishu/*)"]
        ForgeMCP["GitHub / Gitea API & Streamable HTTP MCP"]
    end

    subgraph Cloud["vbot 云端：cloud/ (Go 多 Pod)"]
        Ctrl["bot-controld<br/>无状态 SWE Loop + TurnCheckpoint + StuckDetector<br/>Bots / 双层记忆 / Pending Hub / Schedules & Wakeups<br/>SQL 防环委派 / AES-256-GCM Vault / 飞书桥接"]
        Prov["provisionerd<br/>持久 Machine Create / Start / Stop + Warm Pool"]
        PG[("PostgreSQL / SQLite")]
        RD[("Redis Streams & Directory")]
        Ctrl <--> PG
        Ctrl <--> RD
        Ctrl -->|"HTTP 供给 API"| Prov
        Ctrl -->|"控制面盲注凭据 + SSRF 防护"| ForgeMCP
    end

    subgraph CloudMachine["每用户持久云端 Machine (持久 /workspace)"]
        VMRunner["vcoder-runner (Rust 主进程)<br/>出站 WSS + 幂等执行 + 文件/LCS Diff/Rewind/PTY/Worktree"]
        BrowserD["vm-browserd (Go 伴生守护)<br/>CDP 可访问性树浏览器 & Xvnc 远程桌面"]
        VMRunner -->|"127.0.0.1:9330"| BrowserD
    end

    Web <-->|"WSS JSON-RPC (单调 seq)"| Ctrl
    LocalRunner <-->|"出站 WSS /ws/runner"| Ctrl
    Feishu <-->|"HTTPS Webhook & OpenAPI"| Ctrl
    Prov -.->|"Create / Start / Stop"| CloudMachine
    VMRunner <-->|"出站 WSS /ws/runner"| Ctrl
```

---

## 3. 五大核心子系统融合设计

### 3.1 用原生 SWE 内核彻底替代外部 OpenHands（重构 `0008` 与 `0010`）

1. **零密钥进沙箱**：
   - 模型 API Key、GitHub/Gitea PAT、Streamable HTTP MCP Bearer Token 与飞书 `App Secret` 统一经 `cloud/internal/ecosystem/vault.go`（AES-256-GCM）加密存储，仅在控制面出网请求瞬间解密使用；沙箱环境变量在 `vcoder-sandbox` 中主动清洗剥离敏感 Git/云凭据。
2. **Worktree 硬隔离开发**：
   - 日常轻量探查与文档沉淀直接在持久云电脑 `/workspace` 执行；
   - 仓库级编码修改切入独立 **Git Worktree**（`.vcoder/worktrees/swe-<task_id>`），使用原生 `Read/Edit/Write/Glob/Grep/Bash` 完成编码与单测，防止多任务或多同事并发踩踏同一工作树。
3. **单卡 Diff 审批受控发布（`swe_propose_pr` & `pr_fetch / pr_comment`）**：
   - 策略与岗位规则硬拦截沙箱内直接执行 `git push`；
   - 开发就绪后调用 `swe_propose_pr`：控制面通过 `fs.read_raw` 与 `git diff` 采集改动清单、LCS Diff 预览，并由 `DetectSensitivePaths` 自动扫描 `.env`、`*.pem`、`*.key`、`.github/workflows/*` 等敏感路径高亮预警；
   - 用户在桌面端（支持在线微调 `swe/*` 分支名、PR 标题与描述）或飞书卡片批准后，由 `cloud/internal/gitforge/` 直接通过远端 Git Trees/Commits/Refs API 原子提交新分支并创建 Pull Request（永不自动合并）。
   - 代码评审角色同理通过只读 `pr_fetch` 拉取 PR 元数据与文件级 Patch，输出分层结论，经用户审批后通过 `pr_comment` 发布行级评审。

### 3.2 控制面领域层：从单机内存态升级为多 Pod 无状态架构

| 核心机制 | 设计规范与吸收要点 | 实现落点与演进状态 |
| :--- | :--- | :--- |
| **1. Bot 实体与单主会话模型** | `bots` 表维护身份、头像、角色、`instructions`、工具白名单、叠加正则审批规则与单首席置顶约束；**严格坚持单 Bot 唯一主会话**，消除跨会话记忆撕裂。 | 已完成（`cloud/internal/bot/store.go`） |
| **2. 双层记忆与容量守卫** | `user_facts`（仅用户可维护，全 Bot 只读共享）+ `bot_memories`（所属 Bot 通过 `memory_save / memory_forget` 维护，单条 ≤ 500B，注入上限 50 条 / 4KB，超出部分显式附加省略提示）。 | 已完成（`cloud/internal/bot/store.go`） |
| **3. 统一待办中心（Pending Hub）** | 统一汇聚 `approval`、`question`（`AskUserQuestion`）、`takeover`（远程桌面/终端接管），与 `TurnCheckpoint` 绑定实现**等待期零 Goroutine 占用**；支持 `allow_with_patch` 在线改参放行；桌面端与飞书共用 `ClaimCheckpoint` 事务级原子消解。 | 核心已完成；**24h 过期自动清理与飞书提问卡列入 M5** |
| **4. 定时与事件自唤醒闭环** | 支持 `cron`、`interval_minutes`、`once_at_ms`（最小间隔 ≥ 3 分钟，停机漏跑只补一次）、`wait_for(process_exit \| timer, minutes, note)` 自唤醒、`no_update` 静默结束不标红点，以及多 Pod 安全抢占调度。 | 核心已完成（`cloud/internal/bot/scheduler.go`）；**渐进式一键提炼 Routine + Dry Run 列入 M5** |
| **5. 紧急插话与前台转后台** | 支持 `now > next > later` 优先级队列；收到 `now` 级紧急插话时立即切断当前未完流式模型输出（发 `step_cut` 保留已生成内容），并在 1s 宽限期后将阻塞的前台 `Bash` 平滑摘入后台任务池返回 `process_id`。 | 轮次间隙插话已完成；**流式实时切断 + 1s 前台命令摘后台列入 M5** |
| **6. 无人值守防跑飞与污点护栏** | 滑动窗口 `StuckDetector`、陈旧大体积 `Observation` 首尾折叠掩码、以及摄入 `WebSearch` / `browser_*` 后的 `tainted` 动态污点追踪（强制单次审批并禁用会话免审）。 | 已完成（`cloud/internal/loop/`） |

### 3.3 执行面与持久 Machine 生命周期融合

1. **一人一机持久云电脑（`EnsureUserMachine` + 休眠唤醒）**：
   - `sandboxpool` 与独立供给守护 `provisionerd` 支持 `Create / Start / Stop / Destroy / Status` 全生命周期管理，挂载每用户持久 `/workspace` 目录；
   - 连续 30 分钟空闲且**不存在活跃 `process_exit` 自唤醒等待**时自动 `Stop` 休眠保卷；下次发起对话、定时触发或唤醒机器时自动 `Start` 并推送 `machine_woken` 事件（**空白 Warm Pool 预热与休眠前 Git 增量快照归档列入 M5**）。
2. **主从伴生分工（本地零图形包袱）**：
   - Rust `vcoder-runner` 统一承接全部文件读写、LCS Diff、`/rewind`、有状态 PTY、搜索与 Git Worktree；
   - `vm-browserd`（基于纯 CDP 可访问性树快照 `[e1]` 元素引用的浏览器工具 `browser_*` 与 Xvnc 远程桌面）仅封装在云端持久 Machine 镜像（`deploy/machine.Dockerfile`）内按需使用；遇到登录或 CAPTCHA 人机验证时严禁绕过，主动提示调用 `request_takeover` 挂起交由用户手动完成。

### 3.4 跨同事结构化协作与群聊克制策略

1. **聚焦 B2 结构化协作，不做端内原生多 Bot 群聊**：
   - 吸取 Grok Bot 下架多 Bot 群聊的教训，一期不引入端内多 Bot 群聊室，完整保住单会话 KV Cache 命中率、单调 `seq` 与清晰审批归属；
   - 提供 SQL 持久化账本（`bot_delegations`，深度上限 `<= 3` + 跨链传递互等死锁检测）支撑的 `send_message(bot, message)`（同步问询）与 `handoff(bot, task)`（携带上下文摘要移交并收尾当前回合），辅以桌面端顶栏一键 `bot.handoff_fork` 转交单聊（**将 `send_message` 等待期进一步升级为零协程 `TurnCheckpoint` 异步恢复列入 M5**）。

### 3.5 桌面工作台视图与纯声明式 `BotSpec` 市场

1. **Bot-First 桌面工作台（[`apps/desktop-web`](../../apps/desktop-web/README.md)）**：
   - **左侧花名册（`BotRosterSidebar`）**：展示首席与专职同事实时状态（空闲 / 执行中 / 待审批 / 未读完成红点）、本机工作区与持久云电脑状态切换；
   - **全局待办收件箱（`PendingInboxModal`）**：跨所有同事集中处理命令审批、单卡 PR Diff 审批、远程桌面接管与追问，支持在线微调参数放行；
   - **岗位详情抽屉（`BotDetailDrawer`）**：管理岗位设定与审批规则、双层记忆、定时与自唤醒任务、MCP/Git/飞书连接授权，并在 M5 进一步补齐 **Deliverables（会话交付物）视图** 与 **单 Bot Token 账单及日预算熔断**。
2. **纯声明式 `BotSpec` 模板包**：
   - 内置 **首席助理**、**SWE 工程师**、**代码评审员**、**巡检值班员** 4 套官方声明式模板，并在 M5 提供纯 JSON `BotSpec` 清单导入/导出能力，无需任何动态后端插件即可安全分享自定义岗位。

---

## 4. 阶段演进与完整收口路线

- **M1～M4（已完成）**：完成独立仓底座、持久 Machine 与 AI 同事自治闭环、零密钥原生 SWE/PR 与多用户 MCP、跨同事防死锁协作与飞书/浏览器接管全链路。
- **M5（实战体验与高并发无人值守护栏精炼）**：闭合两份前置文档中的高价值实战细节——Deliverables 交付物视图、从成功对话一键提炼 Routine + Dry Run、单 Bot Token 账单与日预算熔断、`BotSpec` JSON 导入导出、前端粘贴密钥防呆与污点审批醒目提示、以及 `send_message` 零协程检查点化与 `now` 级紧急插话流式抢占。
- **M6（双源仓纯化与原型归档收口）**：将原 `VCoder` 仓剥离非 TS 目录纯化为 `CLI + VSCode 插件 + 共享 UI 底座`，并将 `bot-lite` 原型仓正式标记只读归档。
