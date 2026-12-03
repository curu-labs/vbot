/**
 * Tool permission context + rule extraction.
 *
 * Ported from the upstream CLI (`cli/src/utils/permissions/permissions.ts`),
 * keeping only the host-agnostic, side-effect-free rule extraction/matching
 * helpers. The interactive decision flow (mode transforms, prompting, AI
 * classifier) stays in the host.
 */

import type {
  PermissionBehavior,
  PermissionMode,
  PermissionRule,
  PermissionRuleSource,
} from './types.js'
import { permissionRuleValueFromString } from './rules.js'
import { getToolNameForPermissionCheck, mcpInfoFromString } from './mcp.js'

/**
 * Rule-source precedence order. Later application is irrelevant to the final
 * behavior (deny/ask short-circuit on existence; allow takes the first match),
 * but keeping a stable order makes attribution (`decisionReason.rule`)
 * deterministic. Policy settings are listed last among settings sources but
 * `deny` is always evaluated before `allow`, so a policy `deny` still wins.
 */
export const PERMISSION_RULE_SOURCES: readonly PermissionRuleSource[] = [
  'policySettings',
  'userSettings',
  'projectSettings',
  'localSettings',
  'flagSettings',
  'cliArg',
  'command',
  'session',
] as const

/** Permission rules grouped by their source. */
export type ToolPermissionRulesBySource = {
  [T in PermissionRuleSource]?: string[]
}

/**
 * Minimal, host-agnostic permission context consumed by the matcher.
 * Mirrors the CLI's `ToolPermissionContext` but only the fields the pure
 * matching core needs.
 */
export type ToolPermissionContext = {
  readonly mode: PermissionMode
  readonly alwaysAllowRules: ToolPermissionRulesBySource
  readonly alwaysDenyRules: ToolPermissionRulesBySource
  readonly alwaysAskRules: ToolPermissionRulesBySource
}

/** Reference to a tool for permission matching. */
export type PermissionToolRef = {
  name: string
  mcpInfo?: { serverName: string; toolName: string }
}

const FILE_EDIT_PERMISSION_TOOL_NAMES = new Set([
  'edit',
  'write',
  'multiedit',
  'notebookedit',
])

/** CLI treats Edit/Write variants as one file-mutation permission family. */
function permissionToolNamesMatch(ruleName: string, requestedName: string): boolean {
  if (ruleName === requestedName) return true
  return (
    FILE_EDIT_PERMISSION_TOOL_NAMES.has(ruleName.toLowerCase()) &&
    FILE_EDIT_PERMISSION_TOOL_NAMES.has(requestedName.toLowerCase())
  )
}

function rulesForBehavior(
  context: ToolPermissionContext,
  behavior: PermissionBehavior,
): PermissionRule[] {
  const bySource =
    behavior === 'allow'
      ? context.alwaysAllowRules
      : behavior === 'deny'
        ? context.alwaysDenyRules
        : context.alwaysAskRules
  return PERMISSION_RULE_SOURCES.flatMap((source) =>
    (bySource[source] || []).map((ruleString) => ({
      source,
      ruleBehavior: behavior,
      ruleValue: permissionRuleValueFromString(ruleString),
    })),
  )
}

export function getAllowRules(context: ToolPermissionContext): PermissionRule[] {
  return rulesForBehavior(context, 'allow')
}

export function getDenyRules(context: ToolPermissionContext): PermissionRule[] {
  return rulesForBehavior(context, 'deny')
}

export function getAskRules(context: ToolPermissionContext): PermissionRule[] {
  return rulesForBehavior(context, 'ask')
}

/**
 * Whether a rule matches the *entire* tool (no content), e.g. `Bash` matches
 * BashTool but `Bash(npm:*)` does not. Also matches MCP tools by server name:
 * `mcp__server1` and `mcp__server1__*` both match `mcp__server1__tool1`.
 */
export function toolMatchesRule(
  tool: PermissionToolRef,
  rule: PermissionRule,
): boolean {
  // A content-bearing rule never matches the whole tool.
  if (rule.ruleValue.ruleContent !== undefined) {
    return false
  }

  const nameForRuleMatch = getToolNameForPermissionCheck(tool)

  // Direct tool-name match. Edit/Write variants intentionally share one
  // permission family, matching the CLI's checkWritePermissionForTool.
  if (permissionToolNamesMatch(rule.ruleValue.toolName, nameForRuleMatch)) {
    return true
  }

  // MCP server-level / wildcard match.
  const ruleInfo = mcpInfoFromString(rule.ruleValue.toolName)
  const toolInfo = mcpInfoFromString(nameForRuleMatch)
  return (
    ruleInfo !== null &&
    toolInfo !== null &&
    (ruleInfo.toolName === undefined || ruleInfo.toolName === '*') &&
    ruleInfo.serverName === toolInfo.serverName
  )
}

export function toolAlwaysAllowedRule(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
): PermissionRule | null {
  return getAllowRules(context).find((rule) => toolMatchesRule(tool, rule)) || null
}

export function getDenyRuleForTool(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
): PermissionRule | null {
  return getDenyRules(context).find((rule) => toolMatchesRule(tool, rule)) || null
}

export function getAskRuleForTool(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
): PermissionRule | null {
  return getAskRules(context).find((rule) => toolMatchesRule(tool, rule)) || null
}

/**
 * Deny rule targeting a specific agent via `Agent(agentType)` syntax.
 */
export function getDenyRuleForAgent(
  context: ToolPermissionContext,
  agentToolName: string,
  agentType: string,
): PermissionRule | null {
  return (
    getDenyRules(context).find(
      (rule) =>
        rule.ruleValue.toolName === agentToolName &&
        rule.ruleValue.ruleContent === agentType,
    ) || null
  )
}

/**
 * Map of rule content → rule for a given tool name and behavior.
 * e.g. content `"npm:*"` for a `Bash(npm:*)` rule.
 */
export function getRuleByContentsForToolName(
  context: ToolPermissionContext,
  toolName: string,
  behavior: PermissionBehavior,
): Map<string, PermissionRule> {
  const ruleByContents = new Map<string, PermissionRule>()
  const rules = rulesForBehavior(context, behavior)
  for (const rule of rules) {
    if (
      permissionToolNamesMatch(rule.ruleValue.toolName, toolName) &&
      rule.ruleValue.ruleContent !== undefined &&
      rule.ruleBehavior === behavior
    ) {
      ruleByContents.set(rule.ruleValue.ruleContent, rule)
    }
  }
  return ruleByContents
}

export function getRuleByContentsForTool(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
  behavior: PermissionBehavior,
): Map<string, PermissionRule> {
  return getRuleByContentsForToolName(
    context,
    getToolNameForPermissionCheck(tool),
    behavior,
  )
}
