# VBot Controld (`vbot-controld`)

[![CI](https://github.com/curu-labs/vbot-controld/actions/workflows/ci.yml/badge.svg)](https://github.com/curu-labs/vbot-controld/actions/workflows/ci.yml)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue.svg)](LICENSE)

**100% 纯 Go 实现的无状态多租户 AI 同事办公控制面、持久办公沙箱供给器与云桌面伴生守护。**

`vbot-controld` 承载常驻 AI 同事的会话循环（Agent Loop）、SSO 登录与租户鉴权、双层记忆、统一待办收件箱（Pending Hub）、周期与事件自唤醒调度、跨同事防环委派、AES-256-GCM 凭据金库、飞书渠道以及外部 MCP 连接；桌面客户端统一由独立仓库 **[`vbot-app`](https://github.com/curu-labs/vbot-app)** 提供，仓库级软件工程任务可委托 **[`vcoder-cloud`](https://github.com/curu-labs/vcoder-cloud)**（依托 K8s Coder）执行。

Agent 内核（Agent Loop、模型网关、提示词、审批策略、Runner Hub、会话存储）与 `vcoder-runner` 执行器来自共享库 **[`agent-core`](https://github.com/curu-labs/agent-core)**，本仓通过 `loop.BotHooks` 接入办公业务。

## 二进制入口（`cmd/`）

| 二进制 | 职责 | 部署位置 |
| :--- | :--- | :--- |
| [`cmd/bot-controld`](cmd/bot-controld/) | 无状态控制面服务（PostgreSQL/SQLite + Redis Streams）：账号鉴权、办公 Agent Loop、`TurnCheckpoint` 挂起恢复、岗位/记忆/技能、Pending 审批、Cron 调度、飞书与 MCP、轻办公 VM 生命周期控制 | K8s / Docker 控制层（`:8787`） |
| [`cmd/provisionerd`](cmd/provisionerd/) | 独立持久办公机器供给进程（唯一持有宿主机容器控制权）：执行每用户办公机器的 `Create / Start / Stop / Destroy / Status` | 机器宿主机 / 供给节点（`:8795`） |
| [`cmd/vm-browserd`](cmd/vm-browserd/) | 云工作区内伴生浏览器与远程桌面守护：提供 CDP 可访问性树浏览器工具（`browser_*`）与 Xvnc 人工接管回环接口 | 持久办公 VM 容器内（`127.0.0.1:9330`） |

## 本地构建与启动

需要 **Go ≥ 1.26.2**（见 [`go.mod`](go.mod)）。若本机使用本地进程执行器模式，还需准备一个 `vcoder-runner` 二进制：从 [`agent-core` Releases](https://github.com/curu-labs/agent-core/releases) 下载与 `go.mod` 中 agent-core 版本一致的预编译文件，或在 agent-core 仓库内用 `cargo build -p vcoder-runner` 编译。

```bash
go build -o bin/bot-controld ./cmd/bot-controld

mkdir -p data
./bin/bot-controld \
  -addr 127.0.0.1:8787 \
  -db ./data/vbot.sqlite \
  -hub-dir ../vbot-hub \
  -dev-sso
```

随后启动 **[`vbot-app`](https://github.com/curu-labs/vbot-app)** 桌面工作台连接 `http://127.0.0.1:8787`。

## 运行全量竞态测试

```bash
go test -count=1 -race ./...

# （可选）连同真实 Rust Runner 的端到端测试；未设置时 e2e 用例自动跳过（CI 始终运行）
VCODER_RUNNER_BIN=/absolute/path/to/vcoder-runner go test -count=1 -race ./e2e/...
```

## 关联仓库

- **[`vbot-app`](https://github.com/curu-labs/vbot-app)**：Tauri 2 原生桌面工作台客户端与内嵌本地执行器
- **[`agent-core`](https://github.com/curu-labs/agent-core)**：共享 Go Agent 内核、Rust `vcoder-runner` 执行器与 `agent-rpc` 协议
- **[`vcoder-cloud`](https://github.com/curu-labs/vcoder-cloud)**：K8s Coder 云端编程控制面
- **[`vbot-hub`](https://github.com/curu-labs/vbot-hub)**：声明式岗位包（`bots/`）、技能（`skills/`）与 MCP 应用目录（`mcp/*.json`）
- **[`vbot-deploy`](https://github.com/curu-labs/vbot-deploy)**：Docker 镜像、Helm / K8s 部署清单与 Coder Terraform 模块

基于 [PolyForm Noncommercial License 1.0.0](LICENSE) 发布，仅限非商业用途。
