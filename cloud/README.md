# Unified Bot Cloud (`cloud/`)

单一 Go 模块承载的多租户云端控制面、持久机器供给器与云端机器浏览器守护进程。

## 入口二进制（`cloud/cmd/`）

| 二进制 | 职责 | 部署位置 |
| :--- | :--- | :--- |
| `bot-controld` | 无状态多 Pod 控制面（PostgreSQL + Redis）：账号/租户鉴权、SWE Agent Loop、`TurnCheckpoint` 挂起恢复、Bot 实体、双层记忆、统一待办（Pending Hub）、定时与事件自唤醒、B2 跨 Bot 委派、多用户 MCP 与飞书回调 | 云端 K8s / Docker 控制层 |
| `provisionerd` | 独立机器供给进程（唯一持有容器/VM 控制权限）：执行每用户持久 Machine 的 `Create / Start / Stop / Destroy / Status` 与预热池分配 | 云端机器宿主机 / 集群调度节点 |
| `vm-browserd` | 轻量伴生守护进程：提供零重依赖 CDP 可访问性树浏览器工具（`browser_*`）与按需 Xvnc 反向隧道桌面接管 | 云端持久 Machine 镜像内（按岗位白名单拉起） |

## 内部包边界（`cloud/internal/`）

- `loop/`：多租户可恢复 Agent Loop、滑动窗口 `StuckDetector`、陈旧 `Observation` 视图掩码、`Autocompact`、污点追踪（`WebSearch` 触发动态 `taintedTurn` 升级确认）、Bot 内置工具（`memory_save` / `memory_forget` / `wait_for` / `no_update` / `send_message` / `handoff` / `notify_feishu` / `request_takeover` / `browser_*`）与 `allow_with_patch` 参数微调放行。
- `bot/`：Bot 唯一主会话绑定、岗位配置（`instructions`、工具白名单、叠加正则审批规则、单首席置顶）、官方声明式岗位模板（`chief-assistant` / `swe-engineer` / `pr-reviewer` / `oncall-sentinel`）、双层记忆（`user_facts` + `bot_memories` 500B 上限与 50 条/4KB 截断注入），以及 5 段 Cron / 间隔例行任务与 `wait_for(timer | process_exit)` 自唤醒调度。
- `delegate/`：持久化跨同事委派与移交账本（`bot_delegations`，深度上限 `<= 3`、有向等待图传递环检测与异步移交链追踪）。
- `channel/`：飞书私聊入口 Webhook 验签去重、6 位一次性绑定码、`notify_feishu` 私聊推送，以及与桌面端 Pending Hub 幂等双向同步的交互式审批卡片。
- `browser/`：零重依赖 CDP 可访问性树快照（`[eN]` 引用定位、反爬/人机验证自动提示切换人工接管）与浏览器交互执行器。
- `takeover/`：云桌面人工接管租约协调器（`Acquire / Touch / Release`、3 分钟静默超时自动回收与释放时自动恢复挂起 Turn）。
- `gitforge/`：零密钥入沙箱 GitHub / Gitea 原子多文件分支提交与 PR 创建（`swe_propose_pr`）及 PR Diff 拉取与行级评审（`pr_fetch` / `pr_comment`）。
- `sandboxpool/`：每用户持久云电脑（`EnsureUserMachine`、`HibernatableDriver` `StopSandbox / StartSandbox` 保留 `/workspace` 卷、`ProvisionerHTTPDriver` 独立供给守护对接、活跃 `process_exit` 等待休眠豁免与自动唤醒）。
- `server/`：WebSocket/HTTP JSON-RPC 控制面（含 `bot.*`、`user.facts.*`、`pending.list`、`machine.{status,wake}`、`takeover.*`、`channel.feishu.*`、`ecosystem.*`、`/webhooks/feishu/*` 及 `session.*`）。
- `ecosystem/`：AES-256-GCM 凭据金库（`Vault`）、防 DNS 重绑定 SSRF 安全出网、多用户 Streamable HTTP MCP 客户端（`readOnlyHint` 写操作拦截）、受控 WebSearch、Command Hooks、遥测审计。
- `session/`：SQLite/PostgreSQL 双栈持久化与 Redis Streams 单调 `seq` 无缝事件流。
- `tenant/`：账号/OIDC/JWT 设备归属校验与集群级配额限流。
