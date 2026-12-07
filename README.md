# VBot

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/curu-labs/vbot/actions/workflows/ci.yml/badge.svg)](https://github.com/curu-labs/vbot/actions/workflows/ci.yml)

**可自行部署的 AI 同事工作台，让 AI 参与代码开发、PR 评审和例行巡检。**

为 AI 配置岗位、记忆、工具权限和定时任务，在桌面或 Web 工作台中交办任务、查看结果并处理审批。任务可以在本机目录中执行，也可以交给云端工作区处理。VBot 面向希望管理自己的 AI 工作环境、把重复工作交给 AI 的开发者与小团队。

[开始试用](#从源码本地运行) · [项目状态](#项目状态) · [架构与开发指南](docs/DEVELOPMENT.md) · [反馈问题](https://github.com/curu-labs/vbot/issues)

## 可以用来做什么

| 场景 | 交给 AI 的任务 | 你来确认的结果 |
| :--- | :--- | :--- |
| **代码开发** | 阅读仓库、修复问题，在独立 Git 工作树中修改代码并运行测试 | 审阅 Diff，批准后创建分支和 PR |
| **PR 评审** | 分析变更、定位风险，复查尚未解决的评审意见 | 查看带文件与行号的分析，审批后回写评审意见 |
| **例行巡检** | 按计划检查构建、日志或项目状态，整理异常与建议 | 查看报告和待办；无变化时可静默结束 |

岗位模板提供首席助理、SWE 工程师、代码评审员、巡检值班员等起点。每位同事可维护岗位记忆与技能，也可向其他同事请教或移交任务。外部协作支持 GitHub/Gitea、MCP 应用与飞书；这些集成需要单独连接和授权，浏览器接管还需要部署云端浏览器服务。

## 项目状态

**开发中，适合开发者从源码试用与参与贡献。** 仓库已包含工作台、任务控制、本地/云端执行、岗位、审批和定时任务等功能，目前重点完善故障恢复、定时任务可靠投递与日常使用体验。

- “7×24 常驻 AI 同事”和“1000+ 并发用户”是建设目标；长期运行可靠性、真实任务完成率和并发容量仍需验证。
- 下方使用 **单机控制面 + SQLite + 本地进程执行器**，用于体验基本流程。云端持久工作区与多实例部署仍需完成存储、恢复和运维验收，部署清单应作为开发参考。
- 定时任务的“试跑”会实际调用模型并执行工具，仍受权限与审批规则约束，并非无副作用模拟。

功能迁移记录、后续工作与验收要求见[架构与开发指南](docs/DEVELOPMENT.md)。

## 从源码本地运行

先通过 Web 工作台体验，无需编译桌面窗口。以下命令适用于 macOS / Linux 的 Bash 或 Zsh，均在仓库根目录执行。

### 1. 准备环境并构建

需要 **Go ≥ 1.26.2**（以 [go.mod](cloud/go.mod) 为准）、**Rust stable / Cargo**、**Node.js 20.19+ 或 22.12+**、**pnpm 10.x** 和 Git。运行任务还需要可用的 Anthropic 或 OpenAI 兼容模型服务及 API Key，模型费用由所选服务收取。

```bash
git clone https://github.com/curu-labs/vbot.git
cd vbot

pnpm install --frozen-lockfile
pnpm build
cargo build --locked --manifest-path crates/Cargo.toml -p vcoder-runner
go -C cloud build -o bin/bot-controld ./cmd/bot-controld
```

### 2. 启动本地控制面

首次运行时复制配置模板；已有 `.env` 会保留。按本指南使用界面配置个人模型时，模板中的模型 API Key 可留空。

```bash
test -f .env || cp .env.example .env
mkdir -p data

# bot-controld 默认自动读取当前目录的 .env（不会覆盖已导出的同名环境变量）
./cloud/bin/bot-controld \
  -addr 127.0.0.1:8787 \
  -db ./data/vbot.sqlite \
  -sandbox-driver local \
  -sandbox-runner-bin ./crates/target/debug/vcoder-runner \
  -web-dist ./apps/desktop-web/dist \
  -dev-sso
```

保持该终端运行。示例配置与开发登录仅供本机试用；对外部署需要配置正式身份认证和独立密钥。本地进程执行器以当前用户权限运行，不提供容器级隔离。

### 3. 登录、配置模型并完成第一次任务

1. 打开 [Web 工作台 (`http://127.0.0.1:8787`)](http://127.0.0.1:8787)，点击左侧栏的 **「一键开发登录」**（也可直接访问[开发登录入口](http://127.0.0.1:8787/auth/login?origin=http%3A%2F%2F127.0.0.1%3A8787)）。
2. 打开左下角 **「模型/管理」→「自定义模型 (BYOK)」**（或右上角齿轮按钮），选择服务类型、填写 API Key 和可用的默认模型，勾选 **「启用自定义模型」** 后保存。官方服务的 Base URL 可留空；自定义网关填写根地址，当前实现会追加 `/v1/messages` 或 `/v1/chat/completions`，不要重复填写 `/v1`。
3. 选择花名册中的 **「首席助理」**，发送下面的只读任务；如需手动创建同事，可使用同名模板。首次连接会按需启动本地执行器。

   > 请只读检查当前执行工作区：报告工作区路径，列出顶层文件与目录；如果为空，请如实说明。不要修改文件或安装依赖。

看到实际工具执行记录与目录结果，即完成了第一轮基本验证。若岗位单独指定了模型，请确保它与所选服务兼容；未指定时使用个人默认模型。

此启动方式的云端沙箱目录默认位于系统临时目录下的 `vcoder-cloud-sandboxes/<machine_id>`，并不是克隆下来的 VBot 仓库，也不应作为重要数据的长期存储位置。要直接操作本机项目目录，可启动下方 Tauri 桌面工作台并在岗位设定中切换至本机执行器。

<details>
<summary>开发者可选：启动 Tauri 桌面工作台</summary>

先安装[桌面端平台依赖](CONTRIBUTING.md#prerequisites)，保持控制面运行，再在仓库根目录打开另一个终端。将路径替换为要操作的项目目录：

```bash
pnpm start:app -- \
  --cloud-url http://127.0.0.1:8787 \
  --workspace /absolute/path/to/repo
```

该命令会构建前端和 Tauri 宿主后启动窗口。首次打开时点击左侧栏 **「一键开发登录」**（或 SSO 登录），登录完成后凭据会自动以 `0600` 权限保存至本机并重连内嵌本地执行器（`desktop-...`）；也可在「云端控制面连接」中手动粘贴令牌。模块说明见 [Rust 工作区文档](crates/README.md)。

</details>

## 本地与云端如何协作

```text
桌面 / Web 工作台 / 飞书
            │ 任务、审批、结果
            ▼
      Go 控制面 ────────── 模型服务与外部应用
      会话、岗位、记忆、调度、凭据
            │ 工具调用
            ├── 本地 Rust Runner → 本机项目目录
            └── 云端 Rust Runner → 云端工作区
```

**本地与云端指的是工具执行位置。** 两种模式都由控制面组织任务并请求模型，控制面可以自行部署。本地执行时，任务使用的代码片段、工具输出等上下文仍会传到控制面和配置的模型服务；数据处理范围取决于你的部署与模型配置。

桌面端采用 **Tauri 2 + React WebView**，工具执行统一使用 **Rust Runner**。云端部署还需要配置机器供给与工作区存储；本仓内的 [Compose 示例](deploy/docker-compose.yml)与 [Kubernetes 清单](cloud/deploy/k8s/agent-core-stack.yaml)用于本地源码联调参考，独立镜像构建与自托管部署清单见 **[vbot-deploy](https://github.com/curu-labs/vbot-deploy)**，完整边界见[架构与开发指南](docs/DEVELOPMENT.md)。

## 文档与开发

| 想了解什么 | 从这里开始 |
| :--- | :--- |
| 开发环境、测试与提交规范 | [贡献指南](CONTRIBUTING.md) |
| 产品边界、架构、迁移记录与后续计划 | [架构与开发指南](docs/DEVELOPMENT.md) |
| 控制面与云端服务 | [Cloud 文档](cloud/README.md) |
| 桌面界面与 Rust 执行器 | [前端工作台](apps/desktop-web/README.md) · [Rust 工作区](crates/README.md) |
| 客户端、控制面与执行器之间的协议 | [Agent RPC 契约](specs/agent-rpc/README.md) |
| 共享 UI 的上游与同步规则 | [Packages 文档](packages/README.md) |
| 官方与社区岗位模板、可复用技能库 | [vbot-hub](https://github.com/curu-labs/vbot-hub) |
| 云工作区镜像构建与独立自托管部署 | [vbot-deploy](https://github.com/curu-labs/vbot-deploy) |

## 参与贡献

欢迎通过 [Issue](https://github.com/curu-labs/vbot/issues) 报告问题或讨论需求，通过 Pull Request 贡献改进。反馈运行问题时，请附上系统环境、启动方式、复现步骤与脱敏日志。

提交改动前请阅读[贡献指南](CONTRIBUTING.md)和[行为准则](CODE_OF_CONDUCT.md)。安全漏洞请按[安全策略](SECURITY.md)报告。

VBot 基于 [MIT License](LICENSE) 开源。
