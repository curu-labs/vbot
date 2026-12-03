/**
 * Host Bridge
 *
 * Abstracts communication between the shared Webview and its host environment.
 * The host provides an `acquireVsCodeApi()` compatible object regardless of
 * whether the Webview is running inside VSCode or the Desktop Shell (Electron).
 * See `packages/shared/src/hostBridge.ts` for the canonical interface definition.
 */
/// <reference path="./vscode.d.ts" />
import {
    BRIDGE_PROTOCOL_VERSION,
    type HostBridgeApi,
    type HostCapabilities,
    type KnownWebviewMessage,
} from '@vcoder/shared';
import { createRpcClient, type RpcClient } from '@vcoder/shared/rpc';
import { subscribeHostMessages, type HostMessageListener } from './hostMessageBus';

// In ESM webviews (`<script type="module">`), globals exposed as `window.acquireVsCodeApi`
// are not guaranteed to be available as an unqualified identifier `acquireVsCodeApi`.
// VSCode provides a real global function, while Electron preload typically attaches it
// to the global object. Prefer `globalThis` for compatibility.
const acquire =
    typeof (globalThis as unknown as { acquireVsCodeApi?: unknown }).acquireVsCodeApi === 'function'
        ? ((globalThis as unknown as { acquireVsCodeApi: () => HostBridgeApi }).acquireVsCodeApi)
        : typeof acquireVsCodeApi === 'function'
          ? acquireVsCodeApi
          : undefined;

const vscode: HostBridgeApi =
    acquire
        ? acquire()
        : {
              postMessage: () => {},
              getState: () => undefined,
              setState: () => {},
          };

if (!acquire) {
    // Helps debug cases where the webview is running but host wiring is missing.
    console.warn('[VCoder UI][bridge] Host API not found (acquireVsCodeApi). postMessage is a no-op.');
}

export function postMessage(message: KnownWebviewMessage): void {
    // Envelope 版本戳：宿主在桥边界比对 BRIDGE_PROTOCOL_VERSION，
    // 双端发版错位时给出告警（消息本身始终放行，向后兼容）。
    vscode.postMessage({ ...message, _protocol: BRIDGE_PROTOCOL_VERSION });
}

/**
 * 类型化请求/响应（见 packages/shared/src/rpc）。回包可能被宿主批量合并，
 * 经 normalizeHostMessages 展开后再交给客户端按 id 匹配。
 */
let rpcClientInstance: RpcClient | undefined;

function getOrCreateRpcClient(): RpcClient {
    if (!rpcClientInstance) {
        rpcClientInstance = createRpcClient({
            post: (envelope) => vscode.postMessage({ ...envelope, _protocol: BRIDGE_PROTOCOL_VERSION }),
            subscribe: (listener) => subscribeHostMessages((message) => listener(message)),
        });
    }
    return rpcClientInstance;
}

export const rpc: RpcClient = {
    request(method, params, options) {
        return getOrCreateRpcClient().request(method, params, options);
    },
    dispose() {
        rpcClientInstance?.dispose();
        rpcClientInstance = undefined;
    },
};

export { subscribeHostMessages, type HostMessageListener };

export function getState<T>(): T | undefined {
    return vscode.getState() as T | undefined;
}

export function setState<T>(state: T): void {
    vscode.setState(state);
}

export function getCapabilities(): HostCapabilities {
    return vscode.getCapabilities ? vscode.getCapabilities() : {};
}

export { vscode };
