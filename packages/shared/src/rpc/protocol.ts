/**
 * webview ↔ 宿主 类型化 RPC 协议（webview 可安全 import：本文件不含 zod 运行时）。
 *
 * - 协议表由 `./schemas` 推导（`import type`，编译期擦除）。新增请求：在 schemas 加一项即可，
 *   两端类型自动对齐；宿主漏注册 handler 时调用方收到 `unknown_method`。
 * - 信封与旧消息并存于同一通道，用 `type: 'rpc:req' | 'rpc:res'` 区分，沿用 `_protocol` 版本戳。
 * - 只有“需要结果的请求”走 RPC；runtimeEvent 等单向推送不变。
 */
import type { z } from 'zod';
import type { RpcSchemas } from './schemas.js';

export type RpcMethod = keyof RpcSchemas;
export type RpcParams<M extends RpcMethod> = z.input<RpcSchemas[M]['params']>;
export type RpcResult<M extends RpcMethod> = z.output<RpcSchemas[M]['result']>;

export type RpcErrorCode =
    | 'invalid_params'
    | 'rejected'
    | 'timeout'
    | 'aborted'
    | 'unknown_method'
    | 'internal';

export class RpcError extends Error {
    readonly code: RpcErrorCode;

    constructor(code: RpcErrorCode, message: string) {
        super(message);
        this.code = code;
        this.name = 'RpcError';
    }
}

export interface RpcRequestEnvelope {
    type: 'rpc:req';
    id: string;
    method: string;
    params: unknown;
    _protocol?: number;
}

export type RpcResponseEnvelope =
    | { type: 'rpc:res'; id: string; ok: true; result: unknown }
    | { type: 'rpc:res'; id: string; ok: false; error: { code: RpcErrorCode; message: string } };

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

export function isRpcRequest(value: unknown): value is RpcRequestEnvelope {
    return isObject(value) && value.type === 'rpc:req'
        && typeof value.id === 'string' && typeof value.method === 'string';
}

export function isRpcResponse(value: unknown): value is RpcResponseEnvelope {
    return isObject(value) && value.type === 'rpc:res' && typeof value.id === 'string'
        && typeof value.ok === 'boolean';
}
