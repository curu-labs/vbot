export {
    BASH_RISK_I18N_KEYS,
    classifyBashCommand,
    getBashRiskI18nKeys,
    type BashRiskAssessment,
    type BashRiskCode,
    type BashRiskLevel,
    buildMcpToolName,
    extractMcpToolDisplayName,
    getMcpDisplayName,
    getMcpPrefix,
    getToolNameForPermissionCheck,
    isExternalPermissionMode,
    isMcpToolName,
    mcpInfoFromString,
    mcpToolDetailsFromString,
    normalizeNameForMCP,
    validatePermissionRule,
    type McpToolDetails,
    type McpToolInfo,
    type PermissionRuleValidationResult,
    // Bash 两级信任：webview 用同一套范围矩阵渲染第二层选项
    computeBashTrustScopeChoices,
    type BashTrustScopeChoice,
} from '@vcoder/agent-core/permissions';

import type { PermissionRule } from './protocol';

export type PermissionRulePatch = Partial<PermissionRule>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

export function toPermissionRulePatch(value: unknown): PermissionRulePatch {
    if (!isRecord(value)) return {};
    const patch: PermissionRulePatch = {};
    if (typeof value.id === 'string') patch.id = value.id;
    if (typeof value.toolName === 'string') patch.toolName = value.toolName;
    if (typeof value.pattern === 'string') patch.pattern = value.pattern;
    if (value.action === 'allow' || value.action === 'deny') patch.action = value.action;
    if (typeof value.createdAt === 'string') patch.createdAt = value.createdAt;
    if (typeof value.updatedAt === 'string') patch.updatedAt = value.updatedAt;
    if (typeof value.expiresAt === 'string') patch.expiresAt = value.expiresAt;
    if (typeof value.description === 'string') patch.description = value.description;
    return patch;
}

export function createPermissionRule(
    rule: PermissionRulePatch,
    options: { id: string; now: string },
): PermissionRule {
    return {
        id: options.id,
        action: rule.action === 'deny' ? 'deny' : 'allow',
        createdAt: options.now,
        updatedAt: options.now,
        toolName: rule.toolName,
        pattern: rule.pattern,
        description: rule.description,
        expiresAt: rule.expiresAt,
    };
}

export function normalizePermissionRule(
    rule: PermissionRulePatch,
    options: { id: string; now: string },
): PermissionRule {
    return {
        ...createPermissionRule(rule, options),
        id: rule.id ?? options.id,
        createdAt: rule.createdAt ?? options.now,
        updatedAt: rule.updatedAt ?? options.now,
    };
}

export function mergePermissionRuleUpdate(
    current: PermissionRule | undefined,
    ruleId: string,
    updates: PermissionRulePatch,
    now: string,
): PermissionRule {
    return {
        id: ruleId,
        action: updates.action ?? current?.action ?? 'allow',
        createdAt: current?.createdAt ?? now,
        updatedAt: now,
        toolName: updates.toolName ?? current?.toolName,
        pattern: updates.pattern ?? current?.pattern,
        description: updates.description ?? current?.description,
        expiresAt: updates.expiresAt ?? current?.expiresAt,
    };
}
