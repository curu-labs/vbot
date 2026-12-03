# Native Host & Homogeneous Runner (`crates/`)

Rust Cargo Workspace，承载 **Tauri 2 桌面原生宿主** 与 **端云同构工具执行引擎**。

## 目标成员包

| Crate | 职责 | 运行位置 |
| :--- | :--- | :--- |
| `vcoder-desktop` | Tauri 2 窗口、系统托盘、单实例、安全连接凭据持久化（`0600`）、内嵌本地 Runner 生命周期监管 | 用户桌面本机 |
| `vcoder-runner` | 出站 WSS JSON-RPC 执行引擎，支持 `idempotency_key` 幂等去重、流式输出上报与断线对账 | 用户桌面本机 + 云端持久 Machine |
| `vcoder-protocol` | Runner ↔ Cloud 控制面协议帧序列化与类型定义 | 共享基础库 |
| `vcoder-fs` | `Read-Before-Edit/Write` 冲突校验、多 Hunk LCS Unified Diff、Turn 级文件历史与原子 `/rewind` | 共享基础库 |
| `vcoder-pty` | 有状态持久 PTY 终端与 VTE 屏幕网格快照恢复（支撑交互式命令与人工终端接管） | 共享基础库 |
| `vcoder-sandbox` | 登录 Shell 环境变量安全快照、敏感密钥剔除、后台进程池（`TaskOutput / TaskStop`） | 共享基础库 |
| `vcoder-search` | 高性能文件 `Glob` 与 `Grep` 搜索 | 共享基础库 |

## 迁入来源

- 完整迁入自 `VCoder/crates/*`，移除原 `VCoder` 仓中历史遗留的兼容 Electron 依赖路径。
