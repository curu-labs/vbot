# AGENTS.md

本文件是 `vbot` 仓库内开发助手的入口。架构决策、模块职责、UI 跨仓共享规则、源仓迁移台账与阶段验收要求统一维护在 [架构与开发指南](docs/DEVELOPMENT.md)，动手修改前先阅读对应章节。

## 核心架构红线

- **桌面端纯度**：桌面宿主固定为 **Tauri 2（`crates/vcoder-desktop`）+ 纯前端 WebView（`apps/desktop-web`）+ 内嵌本地 Rust `vcoder-runner`**。严禁引入 Electron、Node 宿主运行时或本地 TypeScript 版 `agent-core`。
- **共享 UI 只读纪律**：[`packages/`](packages/README.md) 下的 `shared` 与 `ui` 以原 `VCoder` 仓库为唯一权威上游，通过 `pnpm sync:ui` 单向拉取；禁止在本仓直接修改 `packages/` 下文件（桌面/Bot 专属组件与 `cloudBotBridge` 一律放在 `apps/desktop-web`）。
- **控制与执行隔离**：模型请求、Agent Loop、会话持久化、多用户协调与凭据保管全部位于 `cloud/`（Go 控制面）；工具副作用在 `vcoder-runner`（本地或云端持久 Machine）执行。**模型密钥与第三方明文 Token 严禁进入 Machine 镜像或终端环境变量**。
- **契约先行**：跨边界消息与 RPC 修改先更新 [`specs/agent-rpc/`](specs/agent-rpc/README.md) 及测试样本，云端接口对已发布桌面客户端保持向后兼容。
- **原生 SWE 闭环**：仓库级代码修改与 PR 评审统一走原生 Go Loop + Runner Git Worktree 隔离 + 控制面受控发布，不引入外部 OpenHands 服务依赖。

## 开发与修改约定

1. 修改前检查 `git status`，保留无关工作区改动；按可独立验收的粒度拆分提交。
2. 从 `VCoder` 或 `bot-lite` 迁入模块时，**先迁入或补齐对应行为单测**（如断线对账、幂等去重、取消不连带、定时漏跑只补一次、休眠豁免条件），再做重构适配。
3. 严禁在多 Pod 控制面（`bot-controld`）中引入单机进程锁承载跨请求业务状态；协调状态统一落入 PostgreSQL / Redis。
4. 纯文档改动检查相对链接有效性、命令准确性及 `git diff --check`。
