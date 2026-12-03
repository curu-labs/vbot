/**
 * webview 侧 RPC 客户端：传输无关（VS Code postMessage / Electron preload 都只需提供 post + subscribe）。
 * 请求默认有超时，等待用户交互时可显式关闭；可经 AbortSignal 取消；dispose 拒绝全部挂起请求。
 */
import {
    RpcError,
    isRpcResponse,
    type RpcMethod,
    type RpcParams,
    type RpcRequestEnvelope,
    type RpcResult,
} from './protocol.js';

export interface RpcClientTransport {
    /** 发送信封（调用方负责盖 `_protocol` 版本戳）。 */
    post(envelope: RpcRequestEnvelope): void;
    /** 订阅宿主消息，返回取消订阅函数。 */
    subscribe(listener: (message: unknown) => void): () => void;
}

export interface RpcRequestOptions {
    /** 默认 30 秒；null 用于等待用户交互，不设超时，仍支持 signal/dispose 取消。 */
    timeoutMs?: number | null;
    signal?: AbortSignal;
}

export interface RpcClient {
    request<M extends RpcMethod>(method: M, params: RpcParams<M>, options?: RpcRequestOptions): Promise<RpcResult<M>>;
    dispose(): void;
}

export const DEFAULT_RPC_TIMEOUT_MS = 30_000;

interface Pending {
    resolve(value: unknown): void;
    reject(error: RpcError): void;
}

let counter = 0;
function nextId(): string {
    counter += 1;
    const random = typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : Math.random().toString(36).slice(2);
    return `${random}-${counter}`;
}

export function createRpcClient(transport: RpcClientTransport): RpcClient {
    const pending = new Map<string, Pending>();

    const unsubscribe = transport.subscribe((message) => {
        if (!isRpcResponse(message)) return;
        const entry = pending.get(message.id);
        if (!entry) return; // 已超时 / 已取消 / 不属于本客户端
        if (message.ok) entry.resolve(message.result);
        else entry.reject(new RpcError(message.error.code, message.error.message));
    });

    return {
        request(method, params, options = {}) {
            const { timeoutMs = DEFAULT_RPC_TIMEOUT_MS, signal } = options;
            return new Promise((resolve, reject) => {
                if (signal?.aborted) {
                    reject(new RpcError('aborted', `RPC ${method} aborted`));
                    return;
                }
                const id = nextId();
                const cleanup = () => {
                    pending.delete(id);
                    if (timer !== undefined) clearTimeout(timer);
                    signal?.removeEventListener('abort', onAbort);
                };
                const onAbort = () => {
                    cleanup();
                    reject(new RpcError('aborted', `RPC ${method} aborted`));
                };
                const timer = timeoutMs === null ? undefined : setTimeout(() => {
                    cleanup();
                    reject(new RpcError('timeout', `RPC ${method} timed out after ${timeoutMs}ms`));
                }, timeoutMs);
                signal?.addEventListener('abort', onAbort, { once: true });
                pending.set(id, {
                    resolve: (value) => { cleanup(); resolve(value as RpcResult<typeof method>); },
                    reject: (error) => { cleanup(); reject(error); },
                });
                transport.post({ type: 'rpc:req', id, method, params });
            });
        },
        dispose() {
            unsubscribe();
            for (const entry of [...pending.values()]) {
                entry.reject(new RpcError('aborted', 'RPC client disposed'));
            }
            pending.clear();
        },
    };
}
