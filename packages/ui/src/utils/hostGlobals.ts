/**
 * Centralized accessor for globals injected by the host shell (VSCode Webview or
 * Electron Desktop Shell) onto `globalThis`.
 *
 * All components and stores should read host-injected globals via `UIHostContext`
 * or these typed helpers rather than scattering ad-hoc `(globalThis as unknown as ...)`
 * casts across the UI package.
 */
import type { UiLanguage } from '../types';

export interface HostInjectedGlobals {
  __vcoderHost?: string;
  __vcoderUserName?: string;
  __vcoderWorkspaceRoot?: string;
  __vcoderHomeDir?: string;
  __vcoderVersion?: string;
  __vcoderUiLanguage?: unknown;
  __vcoderModel?: unknown;
  __vcoderDebugThinking?: boolean;
  __vcoderDebugSessionTrace?: boolean;
  __vscodeLanguage?: string;
}

export function getHostGlobals(): HostInjectedGlobals {
  return globalThis as unknown as HostInjectedGlobals;
}

export function getHostKind(): 'vscode' | 'desktop' {
  return getHostGlobals().__vcoderHost === 'desktop' ? 'desktop' : 'vscode';
}

export function isExplicitVscodeHost(): boolean {
  return getHostGlobals().__vcoderHost === 'vscode';
}

export function getHostUserName(): string {
  return getHostGlobals().__vcoderUserName ?? '';
}

export function getHostWorkspaceRoot(): string {
  return getHostGlobals().__vcoderWorkspaceRoot ?? '';
}

export function getHostHomeDir(): string {
  return getHostGlobals().__vcoderHomeDir ?? '';
}

export function getHostVersion(): string | undefined {
  return getHostGlobals().__vcoderVersion;
}

export function getHostDisplayLanguage(): string | undefined {
  return getHostGlobals().__vscodeLanguage;
}

export function getHostInitialUiLanguage(): UiLanguage | undefined {
  const val = getHostGlobals().__vcoderUiLanguage;
  if (val === 'auto' || val === 'en-US' || val === 'zh-CN') return val;
  return undefined;
}

export function getHostInitialModel(): string | undefined {
  const val = getHostGlobals().__vcoderModel;
  if (typeof val === 'string' && val.trim()) return val;
  return undefined;
}

export function isDebugThinkingEnabled(): boolean {
  return getHostGlobals().__vcoderDebugThinking === true;
}

export function isDebugSessionTraceEnabled(): boolean {
  return getHostGlobals().__vcoderDebugSessionTrace === true;
}
