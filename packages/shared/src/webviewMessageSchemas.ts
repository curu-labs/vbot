/**
 * webview → 宿主 关键消息的 zod schema —— **仅宿主侧** import（webview 由 lint 禁止，
 * 避免 zod 打进 bundle）。`./webviewMessages` 用 `import type` + `z.output` 从这里推导
 * 对应的 TS 类型，所以「类型」与「运行时校验」出自同一份定义。
 *
 * 约定：
 *  - 对象一律 `looseObject`：允许 `_protocol` 版本戳等额外字段，向前兼容新 webview。
 *  - 必填字段缺失 / 类型不符 → 入口拒绝（宿主丢弃并告警），处理器不再自己兜底。
 *  - 可选字段写成 `.optional()`；需要缺省值的在 schema 里给（处理器拿到的就是规范化结果）。
 *  - 未列入此表的消息类型仍走 `parseWebviewMessage` 的旧字段表 / 透传，逐步迁移。
 */
import { z } from 'zod';
import { EXTERNAL_PERMISSION_MODES } from '@vcoder/agent-core/permissions';

const id = z.string().min(1);

export const sendAttachmentSchema = z.looseObject({
    type: z.enum(['file', 'folder', 'image', 'selection', 'terminal']),
    path: z.string().optional(),
    content: z.string().optional(),
    name: z.string().optional(),
    lineRange: z.object({
        start: z.number().int().positive(),
        end: z.number().int().positive().optional(),
    }).optional(),
});

export const webviewMessageSchemas = {
    /**
     * content 缺省为 ''、attachments 缺省为 []；无文本也无附件的空发送被拒绝。
     * 纯附件消息（content 为空、attachments 非空）合法。
     */
    send: z.looseObject({
        type: z.literal('send'),
        content: z.string().default(''),
        attachments: z.array(sendAttachmentSchema).default([]),
        includeEditorContext: z.boolean().optional(),
        resumeSessionId: z.string().optional(),
        messageId: z.string().optional(),
    }).refine(
        (m) => m.content.trim().length > 0 || m.attachments.length > 0,
        'send has neither content nor attachments',
    ),

    /**
     * Legacy approval entry, kept until 0.8.0 (then replaced by the approval
     * RPC). Hosts turn it into an ApprovalCommand (services/approvalCommands).
     */
    confirmTool: z.looseObject({
        type: z.literal('confirmTool'),
        toolCallId: id,
        confirmed: z.boolean(),
        sessionId: z.string().optional(),
        /** Session instance generation of the prompt (envelope v2 extension). */
        generation: z.number().int().positive().optional(),
        /** Echo of confirmation_request.request.confirmationId; mismatches are dropped. */
        confirmationId: z.string().optional(),
        options: z.looseObject({
            /** session 仅保留在该实例内存，global 持久化；未传时兼容旧 trustAlways。 */
            remember: z.enum(['session', 'global']).optional(),
            trustAlways: z.boolean().optional(),
            permissionScope: z.literal('directory').optional(),
            /** Bash 两级信任：时长 + 范围；规则由宿主按审批快照重算。 */
            trust: z.object({
                duration: z.enum(['session', 'persist']),
                scope: z.enum(['full-command', 'base-command', 'entire-tool', 'custom']),
                customRule: z.string().max(4096).optional(),
            }).optional(),
            editedContent: z.string().optional(),
        }).optional(),
    }),

    /** Legacy question answer, kept until 0.8.0 like `confirmTool`. */
    answerQuestion: z.looseObject({
        type: z.literal('answerQuestion'),
        toolCallId: id,
        answer: z.string(),
        /** Session that asked; optional only for older webview bundles (then: current session). */
        sessionId: z.string().optional(),
        generation: z.number().int().positive().optional(),
        /** Echo of confirmation_request.request.confirmationId, like confirmTool. */
        confirmationId: z.string().optional(),
    }),

    cancel: z.looseObject({
        type: z.literal('cancel'),
        /** Optional for compatibility with older webview bundles. */
        sessionId: z.string().optional(),
    }),

    newSession: z.looseObject({
        type: z.literal('newSession'),
        title: z.string().optional(),
        contextFromSessionId: z.string().optional(),
        contextMaxChars: z.number().optional(),
    }),
    switchSession: z.looseObject({ type: z.literal('switchSession'), sessionId: id }),
    forkSession: z.looseObject({ type: z.literal('forkSession'), sourceSessionId: id }),
    deleteSession: z.looseObject({ type: z.literal('deleteSession'), sessionId: id }),
    restoreSession: z.looseObject({
        type: z.literal('restoreSession'),
        sessionId: id,
        cliSessionId: z.string().default(''),
    }),

    /** before / limit：历史消息分页（尾页优先）；都缺省时宿主返回尾页（webview）或整段。 */
    loadHistory: z.looseObject({
        type: z.literal('loadHistory'),
        sessionId: id,
        before: id.optional(),
        limit: z.number().int().positive().max(2000).optional(),
    }),
    deleteHistory: z.looseObject({ type: z.literal('deleteHistory'), sessionId: id, requestId: id.optional() }),
    resumeHistory: z.looseObject({
        type: z.literal('resumeHistory'),
        sessionId: id,
        title: z.string().optional(),
    }),

    setPermissionMode: z.looseObject({
        type: z.literal('setPermissionMode'),
        mode: z.enum(EXTERNAL_PERMISSION_MODES),
        // 会话级：带 sessionId 时只改该会话；缺省（尚无会话）退回宿主默认值。
        sessionId: id.optional(),
    }),
    deletePermissionRule: z.looseObject({ type: z.literal('deletePermissionRule'), ruleId: id }),

    compactContext: z.looseObject({
        type: z.literal('compactContext'),
        customInstructions: z.string().optional(),
    }),

    // ── 消息队列（server 为权威数据源，webview 只发指令、收 queue_changed 快照）──

    /**
     * 会话忙碌时的输入入队。id 由 webview 生成，送达后即为用户消息卡的 id
     * （与 `send.messageId` 同一身份，供内联编辑定位）。规则同 `send`：
     * 无文本也无附件的空入队被拒绝。
     */
    queueEnqueue: z.looseObject({
        type: z.literal('queueEnqueue'),
        id,
        content: z.string().default(''),
        attachments: z.array(sendAttachmentSchema).default([]),
        includeEditorContext: z.boolean().optional(),
        priority: z.enum(['now', 'next']).optional(),
        sessionId: z.string().optional(),
    }).refine(
        (m) => m.content.trim().length > 0 || m.attachments.length > 0,
        'queueEnqueue has neither content nor attachments',
    ),
    queueRemove: z.looseObject({ type: z.literal('queueRemove'), id, sessionId: z.string().optional() }),
    /** 将指定排队行提权为 priority: 'now' 并温和打断当前流式输出，立即转向响应（保留其余排队项）。 */
    queueSteer: z.looseObject({ type: z.literal('queueSteer'), id, sessionId: z.string().optional() }),
    queueUpdate: z.looseObject({
        type: z.literal('queueUpdate'),
        id,
        content: z.string(),
        sessionId: z.string().optional(),
    }),
    /** 按 id 重排（而非下标）：快照可能已过期，下标会指错行。 */
    queueReorder: z.looseObject({
        type: z.literal('queueReorder'),
        id,
        /** 移动到该 id 所在行之前；缺省表示移到队尾。 */
        beforeId: z.string().min(1).optional(),
        sessionId: z.string().optional(),
    }),
    queueClear: z.looseObject({ type: z.literal('queueClear'), sessionId: z.string().optional() }),
} as const;

export type WebviewMessageSchemas = typeof webviewMessageSchemas;
export type SchemaMessageType = keyof WebviewMessageSchemas;

export function hasMessageSchema(type: string): type is SchemaMessageType {
    return Object.prototype.hasOwnProperty.call(webviewMessageSchemas, type);
}
