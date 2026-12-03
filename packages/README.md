# Shared UI Mirror (`packages/`)

本目录存放从上游 `VCoder` 仓库单向同步的纯前端基础包镜像（`packages/shared` 与 `packages/ui`），供 [`apps/desktop-web`](../apps/desktop-web/README.md) 在本地 pnpm workspace 中零私服、零构建差异地直接复用。

## 共享边界与维护铁律

1. **只放通用对话与设计系统底座**：
   - 包含：设计令牌（`tokens.css`）、基础 UI 原语、消息气泡、Markdown/Mermaid/Shiki 代码块、流式 Thinking、工具与子代理卡片、Composer 输入框及窄宿主上下文（`UIHostContext`）。
   - 不包含：`cloudBotBridge`、本地 Rust 宿主桥接、多项目侧栏、Bot 花名册、Pending 待办收件箱、定时/唤醒/MCP 抽屉与 VNC 远程桌面视图（以上均归属 `apps/desktop-web`）。
2. **零 `agent-core` 依赖**：`packages/shared` 保持 100% 浏览器安全与无本地运行时依赖。
3. **单向上游同步（禁止本仓手改）**：
   - 需要修改通用对话组件或设计令牌时，在 `VCoder` 仓库修改验证后执行同步脚本更新本目录，并由本仓 CI 守卫只读一致性。
   - 同机双端联调样式时，可临时通过本地未提交的 `pnpm.overrides` 指向 `../../VCoder/packages/*`（配合 Vite `resolve.dedupe: ['react', 'react-dom', 'zustand']` 与 Tailwind v4 `@source` 指令）。
