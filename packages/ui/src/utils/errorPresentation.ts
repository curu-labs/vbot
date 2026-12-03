/**
 * ErrorCode → 用户可见呈现的单一映射（toast 标题 i18n key + 级别）。
 *
 * 此前聊天错误展示分散在各组件里各自判断；新增错误码时只需在这里补一行
 * （Record 强制全覆盖，漏配会编译报错），两个 locale 的 `Error.*` 同步补文案。
 */
import type { ErrorCode } from '@vcoder/shared';

export interface ErrorPresentation {
    /** i18n `Error.*` 下的标题 key */
    titleKey: string;
    /** 会话可继续、更像提醒的错误用 warning，其余用 error */
    toastType: 'error' | 'warning';
}

const PRESENTATION: Record<ErrorCode, ErrorPresentation> = {
    AGENT_CRASHED: { titleKey: 'AgentCrashed', toastType: 'error' },
    CONNECTION_LOST: { titleKey: 'ConnectionLost', toastType: 'error' },
    TOOL_TIMEOUT: { titleKey: 'ToolTimeout', toastType: 'error' },
    TOOL_FAILED: { titleKey: 'ToolFailed', toastType: 'error' },
    PERMISSION_DENIED: { titleKey: 'PermissionDenied', toastType: 'error' },
    SESSION_CANCELLED: { titleKey: 'Cancelled', toastType: 'warning' },
    RATE_LIMITED: { titleKey: 'RateLimited', toastType: 'error' },
    CONTEXT_TOO_LARGE: { titleKey: 'ContextTooLarge', toastType: 'error' },
    INVALID_REQUEST: { titleKey: 'InvalidRequest', toastType: 'error' },
    UNKNOWN_ERROR: { titleKey: 'Unknown', toastType: 'error' },
    CLI_ERROR: { titleKey: 'CliError', toastType: 'error' },
    AUTH_REQUIRED: { titleKey: 'AuthRequired', toastType: 'error' },
    CLI_NOT_FOUND: { titleKey: 'CliNotFound', toastType: 'error' },
    PREFLIGHT_FAILED: { titleKey: 'PreflightFailed', toastType: 'error' },
    PERSISTENT_SESSION_CLOSED: { titleKey: 'SessionClosed', toastType: 'error' },
    HOT_RESTART_FAILED: { titleKey: 'HotRestartFailed', toastType: 'error' },
    MODEL_ERROR: { titleKey: 'ModelError', toastType: 'error' },
    COMPACT_ERROR: { titleKey: 'CompactFailed', toastType: 'warning' },
    SESSION_BUSY: { titleKey: 'SessionBusy', toastType: 'warning' },
    NO_MESSAGES_TO_COMPACT: { titleKey: 'NothingToCompact', toastType: 'warning' },
    MCP_CONNECTION_ERROR: { titleKey: 'McpConnectionFailed', toastType: 'warning' },
    UNSUPPORTED_IMAGE_INPUT: { titleKey: 'ImageModelUnsupported', toastType: 'warning' },
    ATTACHMENT_ERROR: { titleKey: 'AttachmentFailed', toastType: 'warning' },
};

export function errorPresentation(code: ErrorCode): ErrorPresentation {
    return PRESENTATION[code] ?? PRESENTATION.UNKNOWN_ERROR;
}
