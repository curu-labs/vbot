/**
 * UIHostContext —— `@vcoder/ui` 与宿主外壳（VSCode Webview / Electron Desktop Workbench）之间的类型化能力契约。
 *
 * 设计目的：
 * 1. 让 `@vcoder/ui` 内的通用组件（EmptyState / MarkdownContent / SlashMenu / Composer 等）
 *    通过 `useUIHost()` 获取宿主类型、环境变量与宿主动作回调，消除对 `globalThis.__vcoderHost`
 *    和裸 `window.dispatchEvent(new CustomEvent('vcoder:*'))` 的直接硬编码依赖。
 * 2. 保持向后兼容：当组件在独立单测或未包裹 `UIHostProvider` 的环境中渲染时，
 *    自动回退读取 `globalThis.__vcoder*` 与派发 `CustomEvent`。
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  getHostHomeDir,
  getHostKind,
  getHostUserName,
  getHostVersion,
  getHostWorkspaceRoot,
} from '../utils/hostGlobals';

export type UIHostType = 'vscode' | 'desktop';

export type DesktopQuickAction = 'openProject' | 'newWorktree' | 'openChanges' | 'openTerminal';

export interface UIHostCapabilities {
  /** 当前运行宿主类型 */
  hostType: UIHostType;
  /** OS 用户名（用于问候语） */
  userName: string;
  /** 当前工作区根目录路径 */
  workspaceRoot: string;
  /** 用户 Home 目录（用于 `~` 缩写） */
  homeDir: string;
  /** 宿主版本号（可选） */
  version?: string;
  /** 是否支持将 Shell 代码块直接发送到内置终端 */
  canRunShellInTerminal: boolean;
  /** 将代码发送到宿主内置终端 */
  onRunInTerminal: (code: string, execute?: boolean) => void;
  /** 触发桌面端工作台快捷动作 */
  onQuickAction: (action: DesktopQuickAction) => void;
}

function defaultRunInTerminal(code: string, execute = false): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('vcoder:desktopTerminalRun', { detail: { code, execute } }),
    );
  }
}

function defaultQuickAction(action: DesktopQuickAction): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('vcoder:desktopQuickAction', { detail: { action } }),
    );
  }
}

export function resolveDefaultUIHostCapabilities(
  overrides?: Partial<UIHostCapabilities>,
): UIHostCapabilities {
  const hostType: UIHostType = overrides?.hostType ?? getHostKind();
  return {
    hostType,
    userName: overrides?.userName ?? getHostUserName(),
    workspaceRoot: overrides?.workspaceRoot ?? getHostWorkspaceRoot(),
    homeDir: overrides?.homeDir ?? getHostHomeDir(),
    version: overrides?.version ?? getHostVersion(),
    canRunShellInTerminal: overrides?.canRunShellInTerminal ?? hostType === 'desktop',
    onRunInTerminal: overrides?.onRunInTerminal ?? defaultRunInTerminal,
    onQuickAction: overrides?.onQuickAction ?? defaultQuickAction,
  };
}

const UIHostContext = createContext<UIHostCapabilities | null>(null);

export interface UIHostProviderProps extends Partial<UIHostCapabilities> {
  children: ReactNode;
}

export function UIHostProvider({
  children,
  hostType,
  userName,
  workspaceRoot,
  homeDir,
  version,
  canRunShellInTerminal,
  onRunInTerminal,
  onQuickAction,
}: UIHostProviderProps) {
  const value = useMemo(
    () =>
      resolveDefaultUIHostCapabilities({
        hostType,
        userName,
        workspaceRoot,
        homeDir,
        version,
        canRunShellInTerminal,
        onRunInTerminal,
        onQuickAction,
      }),
    [
      hostType,
      userName,
      workspaceRoot,
      homeDir,
      version,
      canRunShellInTerminal,
      onRunInTerminal,
      onQuickAction,
    ],
  );

  return <UIHostContext.Provider value={value}>{children}</UIHostContext.Provider>;
}

export function useUIHost(): UIHostCapabilities {
  const ctx = useContext(UIHostContext);
  if (ctx) return ctx;
  return resolveDefaultUIHostCapabilities();
}

/**
 * 解析当前聊天舞台的顶层容器（用于 Portal 挂载），
 * 兼容 `#panel`、`[data-slot="desktop-stage"]` 与 `[data-slot="chat-view"]`，消除对单一 `#panel` ID 的硬编码依赖。
 */
export function resolvePortalContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return (
    document.getElementById('panel') ??
    document.querySelector<HTMLElement>('[data-slot="desktop-stage"], [data-slot="chat-view"]')
  );
}

