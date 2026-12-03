/**
 * RPC 入参 / 返回值的 zod schema —— **仅宿主侧** import（webview 由 lint 禁止）。
 * webview 只通过 `./protocol` 拿到 `z.infer` 推导出的类型，类型在编译期擦除，zod 不进 bundle。
 */
import { z } from 'zod';
import type { MetricsQueryResult } from '../protocol.js';
import type { AuditStatsData, ProviderCatalogData, WorkspaceEntry } from '../hostMessages.js';
import type { EcosystemData } from '../webviewMessages.js';

/** 与宿主既有上限一致（插件 router / 桌面 runtime 均为 200k）。 */
export const MAX_EDIT_CONTENT_LENGTH = 200_000;

const nonEmpty = z.string().min(1);

export const rpcSchemas = {
    editHistoryMessage: {
        params: z.object({
            /** 关联 conversation_edited / edit_generation_failed 事件的键（由 webview 生成）。 */
            requestId: nonEmpty,
            sessionId: nonEmpty,
            targetMessageId: nonEmpty,
            content: z.string()
                .refine((s) => s.trim().length > 0, '编辑内容不能为空。')
                .refine((s) => s.length <= MAX_EDIT_CONTENT_LENGTH, `编辑内容超过 ${MAX_EDIT_CONTENT_LENGTH} 字符上限。`),
            /** 缺省 conversation（编辑并重跑，不动文件）。 */
            rewindMode: z.enum(['both', 'conversation', 'code']).optional(),
            operation: z.enum(['edit', 'retry']).optional(),
        }).refine(
            (params) => params.operation !== 'retry' || !params.rewindMode || params.rewindMode === 'conversation',
            '重新生成只支持对话回退。',
        ),
        /** 宿主已受理；最终结果仍由 conversation_edited 事件驱动。 */
        result: z.object({ accepted: z.literal(true) }),
    },
    rewindPreview: {
        params: z.object({
            sessionId: nonEmpty,
            targetMessageId: nonEmpty,
        }),
        result: z.object({
            canRestore: z.boolean(),
            filesChanged: z.array(z.string()),
            insertions: z.number(),
            deletions: z.number(),
        }),
    },
    /** VSCode：宿主原生文件选择框选取附件；普通文件仅路径引用，图片附带 base64 data URL；取消返回空列表，不可读/超限项进入 rejected。 */
    pickAttachments: {
        params: z.object({ allowImages: z.boolean() }),
        result: z.object({
            attachments: z.array(z.object({
                type: z.enum(['file', 'image']),
                name: z.string(),
                path: z.string(),
                content: z.string().optional(),
            })),
            rejected: z.array(z.object({ name: z.string(), reason: z.string() })),
        }),
    },
    queryMetrics: {
        params: z.object({
            timeRange: z.object({ from: z.number(), to: z.number() }),
        }),
        /** 返回值不做运行时校验（宿主可信），仅用于类型推导。 */
        result: z.custom<MetricsQueryResult>(),
    },
    getProviderCatalog: {
        params: z.object({}).optional().default({}),
        result: z.custom<ProviderCatalogData>(),
    },
    getEcosystemData: {
        params: z.object({}).optional().default({}),
        result: z.custom<EcosystemData>(),
    },
    getWorkspaceEntries: {
        params: z
            .object({
                query: z.string().optional(),
                recursive: z.boolean().optional(),
            })
            .optional()
            .default({}),
        result: z.custom<WorkspaceEntry[]>(),
    },
    getAuditStats: {
        params: z.object({}).optional().default({}),
        result: z.custom<AuditStatsData | null>(),
    },
} as const;

export type RpcSchemas = typeof rpcSchemas;
