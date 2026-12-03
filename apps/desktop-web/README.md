# Desktop Workbench Webview (`apps/desktop-web`)

Tauri 2 桌面端纯前端工作台（React 19 + TypeScript + Vite + Tailwind CSS v4）。

## 职责边界

- **无 Node / Electron 运行时**：前端仅运行在 Tauri WebView 中，不引入 Node I/O 模块，不内嵌本地 TypeScript `agent-core`。
- **复用 `@vcoder/ui` 底座 + 独占桌面与 Bot 业务层**：
  - 通用对话流、工具卡片与样式令牌直接消费 [`packages/ui`](../../packages/README.md)；
  - `cloudBotBridge`、`rustDesktopBridge`、多项目导航、**Bot 花名册**、**全局待办收件箱（Pending Inbox）**、**岗位设置抽屉（记忆/定时与唤醒/MCP 授权/交付物）** 与 **远程桌面 VNC 接管视图** 全部收归本目录独立维护。
- **Vite 与 Tailwind CSS v4 必配规则**：
  - `src/index.css` 显式声明 `@source "../../../packages/ui/src";` 确保 Tailwind v4 扫描共享组件类名；
  - `vite.config.ts` 固定配置 `resolve.dedupe: ['react', 'react-dom', 'zustand']` 防止跨路径联调产生多实例。
- **契约唯一来源**：所有跨边界消息与 RPC 类型对齐 [`specs/agent-rpc`](../../specs/agent-rpc/README.md)。
