# AGENTS.md

本文件是 `vbot-controld` 仓库内开发助手的入口。架构决策、模块职责、多仓协同关系与阶段验收要求统一维护在 [架构与开发指南](docs/DEVELOPMENT.md)，动手修改前先阅读对应章节。

## 核心架构红线

- **纯 Go 办公控制面纯度**：本仓库固定为 **100% 纯 Go 服务端仓库**（`cmd/controld`、`cmd/provisionerd`、`cmd/sandboxd` + 按领域划分的公开包 `control/*`、`sandbox/*`、`sandbox-provider/*`，不使用 `internal/`）。严禁在本仓重新引入前端 Web 构建（桌面客户端独立于 `curu-labs/vbot-app`）、Rust 工作区（`vcoder-runner` 权威源位于 `curu-labs/agent-core`）或嵌入式静态网页托管。
- **控制与执行隔离**：模型请求、办公 Agent Loop、会话持久化、多用户协调与凭据保管全部位于 Go 控制面；工具副作用在 `vcoder-runner`（桌面端内嵌本地 Runner 或云端持久 Office VM）执行。**模型密钥与第三方明文 Token 严禁进入 Machine 镜像或终端环境变量**，且外部连接发现/准备阶段不得读取或解密 Vault 密文。
- **Agent 内核来自 `agent-core`**：Agent Loop、模型网关、提示词、审批策略、命令队列、Runner Hub、会话存储、集群协调、`tenant` 鉴权原语、MCP/WebSearch/Hook，以及 `agent-rpc` 协议，统一由 `github.com/curu-labs/agent-core` 提供（版本见 `go.mod`）。**严禁在本仓复制或修补这些包**；内核改动提交到 agent-core，发版后在本仓升级版本。本仓通过 `loop.BotHooks` 接入业务，Bot 的 `Scenario` 为 `office`。
- **契约与声明式目录外置**：跨边界消息与 RPC 修改先在 agent-core 的 `specs/agent-rpc/` 更新规范及黄金样本；预置岗位包、技能与 MCP 应用连接模板统一沉淀在 `curu-labs/vbot-hub`，**严禁硬编码或 `go:embed` 编译打包进控制面二进制**（控制面通过 `-hub-dir` / `VBOT_HUB_DIR` 运行时外部加载与增量热更新入库，或由管理员通过 `admin.*` 接口在线维护）。
- **双核云端分工**：日常办公与跨系统协同由本仓 `controld` 驱动；仓库级重度代码开发、编译单测与 PR 提审通过 `control/vcodercloud` 以 HTTP 派发至 `curu-labs/vcoder-cloud`（唤醒用户常驻 K8s Coder Workspace + 锁定独立 Git Worktree）。两者只有这一条运行时服务调用，**不存在源码、Go module 或 CI 依赖**。

## 开发与修改约定

1. 修改前检查 `git status`，保留无关工作区改动；按可独立验收的粒度拆分提交。
2. 严禁在多 Pod 控制面（`controld`）中引入单机进程锁承载跨请求业务状态；协调状态统一落入 PostgreSQL / Redis。
3. 提交前确保 `go test -count=1 -race ./...` 全绿。真实 Runner E2E 需设置 `VCODER_RUNNER_BIN`，否则自动跳过；CI 会按 `go.mod` 中的 agent-core 版本编译 Runner 并始终运行 E2E。纯文档改动检查相对链接有效性、命令准确性及 `git diff --check`。
