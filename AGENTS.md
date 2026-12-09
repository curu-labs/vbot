# AGENTS.md

本文件是 `vbot-controld` 仓库内开发助手的入口。架构决策、模块职责、多仓协同关系与阶段验收要求统一维护在 [架构与开发指南](docs/DEVELOPMENT.md)，动手修改前先阅读对应章节。

## 核心架构红线

- **纯 Go 办公控制面纯度**：本仓库固定为 **100% 纯 Go 服务端仓库**（`cmd/bot-controld`、`cmd/provisionerd`、`cmd/vm-browserd` + `internal/*` + `specs/agent-rpc`）。严禁在本仓重新引入前端 Web 构建（桌面客户端独立于 `curu-labs/vbot-app`）、Rust 工作区（权威 Runner 位于 `curu-labs/vcoder-cloud`）或嵌入式静态网页托管。
- **控制与执行隔离**：模型请求、办公 Agent Loop、会话持久化、多用户协调与凭据保管全部位于 Go 控制面；工具副作用在 `vcoder-runner`（桌面端内嵌本地 Runner 或云端持久 Office VM）执行。**模型密钥与第三方明文 Token 严禁进入 Machine 镜像或终端环境变量**，且外部连接发现/准备阶段不得读取或解密 Vault 密文。
- **契约与声明式目录外置**：跨边界消息与 RPC 修改先更新 [`specs/agent-rpc/`](specs/agent-rpc/README.md) 及测试样本；预置岗位包、技能与 MCP 应用连接模板统一沉淀在 `curu-labs/vbot-hub`，**严禁硬编码或 `go:embed` 编译打包进控制面二进制**（控制面通过 `-hub-dir` / `VBOT_HUB_DIR` 运行时外部加载与增量热更新入库，或由管理员通过 `admin.*` 接口在线维护）。
- **双核云端分工**：日常办公与跨系统协同由本仓 `bot-controld` 驱动；仓库级重度代码开发、编译单测与 PR 提审通过 `internal/coder` 派发至 `curu-labs/vcoder-cloud`（唤醒用户常驻 K8s Coder Workspace + 锁定独立 Git Worktree）。
- **与 `vcoder-cloud` 各自维护**：`internal/*` 与 `specs/agent-rpc` 中源自 `vcoder-cloud` 的代码已归本仓所有；严禁重新引入源码同步、跨仓 Go module 依赖或 CI checkout。协议兼容以本仓 `golden_vectors.json` 契约测试为准（详见 [DEVELOPMENT §1.3](docs/DEVELOPMENT.md#13-与-vcoder-cloud-的代码边界各自维护)）。

## 开发与修改约定

1. 修改前检查 `git status`，保留无关工作区改动；按可独立验收的粒度拆分提交。
2. 严禁在多 Pod 控制面（`bot-controld`）中引入单机进程锁承载跨请求业务状态；协调状态统一落入 PostgreSQL / Redis。
3. 提交前确保 `go test -count=1 -race ./...` 全绿（真实 Runner E2E 需自行设置 `VCODER_RUNNER_BIN`，否则自动跳过）；纯文档改动检查相对链接有效性、命令准确性及 `git diff --check`。
