# VBot

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/weank1984/VBot/actions/workflows/ci.yml/badge.svg)](https://github.com/weank1984/VBot/actions/workflows/ci.yml)

**VBot** 是一个开源的 **Tauri 2 桌面 AI 工作台 + 端云同构 Rust 执行引擎 + 7×24 常驻云端 AI 同事（Persistent AI Teammates）平台**。

它将多租户无状态 Go 控制面（`bot-controld`）、同构 Rust 工作区执行器（`vcoder-runner`）与原生 Tauri 桌面端（`vcoder-desktop` + `apps/desktop-web`）收敛在同一仓库内：你既可以让 AI 同事直接操作本机打开的代码目录，也可以交由每用户专属的持久云端电脑（Machine）在合上笔记本后继续 7×24 巡检、提 PR、查排障、跑浏览器与推送飞书审批。

---

## 核心特性

- **单一无状态控制内核 + 端云同构 Rust Runner**：模型推理、检查点持久化与权限网关集中在 Go 控制面；文件读写、多文件原子 Diff / Rewind、Git Worktree 隔离、PTY 终端与沙箱命令统一由 Rust `vcoder-runner` 在本机或云端 Machine 执行。
- **持久 AI 同事（Persistent AI Teammates）**：
  - 8 套开箱即用的声明式岗位模板（首席助理、SWE 研发工程师、PR 评审员、值班哨兵、Plane 项目管家、QA 走查员、提交守门员、飞书礼宾官）。
  - 双层长期记忆（跨同事共享 `user_facts` + 岗位私有 `bot_memories`）与云端技能库（内置引导技能 + 自建 SOP 技能 + SHA-256 乐观锁一键撤销）。
  - 5 段 Cron / 间隔例行任务（支持试跑 Dry Run）、`wait_for(timer | process_exit)` 事件自唤醒与 `no_update` 静默结束。
  - 支持声明式 `BotSpec` JSON 导入导出与 `XXXX-XXXX` 8 位分享码跨用户一键克隆岗位。
- **零密钥进沙箱的原生 SWE 与外部应用生态**：
  - 所有 GitHub / Gitea Token、Streamable HTTP MCP 凭据与用户级 BYOK 模型密钥均在控制面经 **AES-256-GCM** 加密存储，**零明文进入云电脑或终端环境变量**。
  - 原生 Git Worktree 代码隔离 + 单张 Diff 审批卡受控推送 `swe/*` 分支建 PR（`swe_propose_pr`），支持 PR 行级评审与历史未决线程复查关闭（`pr_fetch` / `pr_comment` / `pr_resolve_thread`）。
  - 内置 8 款常用外部应用目录、OAuth 授权码 / GitHub 设备码登录与 DNS 重绑定 SSRF 防护。
- **人工审批、飞书双向同步与云桌面接管**：
  - 等待人工审批、提问或桌面接管时，会话状态序列化为 SQL `TurnCheckpoint` 并**立即释放 Goroutine 与并发槽位**。
  - 支持全局待办收件箱在线微调命令参数放行（`allow_with_patch`）、飞书扫码建应用与双向幂等审批卡片同步、以及零重依赖 CDP 浏览器快照与 noVNC 人工接管续跑（`request_takeover`）。

---

## 系统架构

```text
Tauri 2 Desktop (apps/desktop-web + crates/vcoder-desktop)                 Feishu / Webhooks
  ├── 本地模式：内嵌本地 vcoder-runner 直接读写本机项目目录 ──┐                      │
  └── 云端模式：同事花名册 / 全局待办收件箱 / 云桌面接管视图  │                      │
                                │ WSS (单调 seq 事件流)       │                      ▼
                                ▼                             ▼                HTTPS 回调
              统一云端控制面：cloud/cmd/bot-controld (Go + SQLite/PostgreSQL + Redis)
              [SWE Agent Loop + TurnCheckpoint + Bots/双层记忆/云端技能/调度/Vault/MCP]
                                │                             ▲
                                │ HTTP 供给指令                │ 出站 WSS (/ws/runner, 幂等执行)
                                ▼                             │
                      cloud/cmd/provisionerd ──启停/休眠──▶ 每用户持久云端 Machine (/workspace)
                                                              ├── vcoder-runner (FS/Diff/Rewind/PTY/Worktree)
                                                              └── vm-browserd (按需 CDP 浏览器 & Xvnc 接管)
```

详细架构边界、模块职责与里程碑记录见 [架构与开发指南](docs/DEVELOPMENT.md)。

---

## 快速开始

### 环境要求

- **Go** `>= 1.24`
- **Rust** `>= 1.85`（Cargo）
- **Node.js** `>= 20.19`（或 `>= 22.12`）与 **pnpm** `10.x`

### 1. 安装依赖与构建前端 / Runner

```bash
pnpm install
pnpm build

cargo build --manifest-path crates/Cargo.toml -p vcoder-runner
go -C cloud build -o bin/ ./cmd/...
```

### 2. 本地一键启动（SQLite + 本地沙箱驱动）

复制环境变量模板并填入 `ANTHROPIC_API_KEY` 或 `OPENAI_API_KEY`（也可启动后在界面左下角「模型/管理」中配置个人 BYOK 密钥）：

```bash
cp .env.example .env

./cloud/bin/bot-controld \
  -addr 127.0.0.1:8787 \
  -db ./data/vbot.sqlite \
  -sandbox-driver local \
  -sandbox-runner-bin ./crates/target/debug/vcoder-runner \
  -web-dist ./apps/desktop-web/dist \
  -dev-sso
```

浏览器访问 `http://127.0.0.1:8787` 即可打开 Web 工作台；或运行 `pnpm start:app -- --workspace /path/to/repo` 启动原生 Tauri 桌面客户端。

### 3. Docker Compose 集群化部署（PostgreSQL + Redis + Provisioner）

```bash
docker build -f deploy/machine.Dockerfile -t vbot-machine:latest .
docker compose -f deploy/docker-compose.yml up --build
```

---

## 目录结构

| 目录 | 说明 |
| :--- | :--- |
| [`apps/desktop-web`](apps/desktop-web/README.md) | React + Vite + Tailwind CSS v4 工作台界面（同事花名册、待办收件箱、岗位抽屉、云桌面接管、BYOK/管理面板） |
| [`packages`](packages/README.md) | 通用对话渲染与前端协议类型底座（`@vcoder/shared`、`@vcoder/ui`） |
| [`crates`](crates/README.md) | Rust Cargo Workspace：`vcoder-desktop`（Tauri 2 宿主）与 `vcoder-runner` 等同构执行库 |
| [`cloud`](cloud/README.md) | Go 云端服务：`bot-controld`（控制面）、`provisionerd`（容器供给守护）、`vm-browserd`（CDP 浏览器与接管守护） |
| [`deploy`](deploy/README.md) | 持久云电脑 `machine.Dockerfile`、`docker-compose.yml` 与 Kubernetes 部署清单 |
| [`specs/agent-rpc`](specs/agent-rpc/README.md) | 客户端 ↔ 控制面 ↔ Runner JSON-RPC 2.0 协议契约与黄金测试样本 |
| [`docs`](docs/DEVELOPMENT.md) | 架构与开发指南及技术调研报告 |

---

## 开发与测试门禁

```bash
# 前端只读镜像校验、TypeScript 类型检查与构建
pnpm check:ui-sync
pnpm typecheck
pnpm build

# Rust 全工作区单测与 Tauri 宿主特性检查
cargo test --locked --workspace --manifest-path crates/Cargo.toml
cargo check --locked --manifest-path crates/Cargo.toml -p vcoder-desktop --features tauri-shell,custom-protocol

# Go 控制面全包竞态测试（含端到端测试）
go -C cloud test -count=1 -race ./...
```

---

## 参与贡献与安全

欢迎提交 Issue 与 Pull Request！动手前请先阅读：

- [贡献指南 (CONTRIBUTING.md)](CONTRIBUTING.md)
- [行为准则 (CODE_OF_CONDUCT.md)](CODE_OF_CONDUCT.md)
- [安全策略与漏洞报告 (SECURITY.md)](SECURITY.md)

## 开源许可

本项目基于 [MIT License](LICENSE) 开源。
