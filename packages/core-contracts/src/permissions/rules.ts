import type { PermissionRuleValue } from './types.js'
import {
  AGENT_TOOL_NAME,
  BRIEF_TOOL_NAME,
  LEGACY_AGENT_OUTPUT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
  LEGACY_BASH_OUTPUT_TOOL_NAME,
  LEGACY_BRIEF_TOOL_NAME,
  LEGACY_KILL_SHELL_TOOL_NAME,
  TASK_OUTPUT_TOOL_NAME,
  TASK_STOP_TOOL_NAME,
} from '../tools/catalog.js'

export const LEGACY_PERMISSION_TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  [LEGACY_AGENT_TOOL_NAME]: AGENT_TOOL_NAME,
  [LEGACY_KILL_SHELL_TOOL_NAME]: TASK_STOP_TOOL_NAME,
  [LEGACY_AGENT_OUTPUT_TOOL_NAME]: TASK_OUTPUT_TOOL_NAME,
  [LEGACY_BASH_OUTPUT_TOOL_NAME]: TASK_OUTPUT_TOOL_NAME,
  [LEGACY_BRIEF_TOOL_NAME]: BRIEF_TOOL_NAME,
}

export type PermissionRuleParserOptions = {
  /**
   * Optional legacy-name map supplied by host adapters. Values override the
   * built-in catalog aliases.
   */
  legacyToolNames?: Record<string, string>
}

export function normalizePermissionToolName(
  name: string,
  options?: PermissionRuleParserOptions,
): string {
  return options?.legacyToolNames?.[name] ?? LEGACY_PERMISSION_TOOL_NAME_ALIASES[name] ?? name
}

export function getLegacyPermissionToolNames(canonicalName: string): string[] {
  const result: string[] = []
  for (const [legacy, canonical] of Object.entries(LEGACY_PERMISSION_TOOL_NAME_ALIASES)) {
    if (canonical === canonicalName) result.push(legacy)
  }
  return result
}

export function escapeRuleContent(content: string): string {
  return content
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
}

export function unescapeRuleContent(content: string): string {
  return content
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
}

export function permissionRuleValueFromString(
  ruleString: string,
  options?: PermissionRuleParserOptions,
): PermissionRuleValue {
  const openParenIndex = findFirstUnescapedChar(ruleString, '(')
  if (openParenIndex === -1) {
    return {
      toolName: normalizePermissionToolName(ruleString, options),
    }
  }

  const closeParenIndex = findLastUnescapedChar(ruleString, ')')
  if (closeParenIndex === -1 || closeParenIndex <= openParenIndex) {
    return {
      toolName: normalizePermissionToolName(ruleString, options),
    }
  }

  if (closeParenIndex !== ruleString.length - 1) {
    return {
      toolName: normalizePermissionToolName(ruleString, options),
    }
  }

  const toolName = ruleString.substring(0, openParenIndex)
  const rawContent = ruleString.substring(openParenIndex + 1, closeParenIndex)
  if (!toolName) {
    return {
      toolName: normalizePermissionToolName(ruleString, options),
    }
  }

  const normalizedToolName = normalizePermissionToolName(toolName, options)
  if (rawContent === '' || rawContent === '*') {
    return { toolName: normalizedToolName }
  }

  return {
    toolName: normalizedToolName,
    ruleContent: unescapeRuleContent(rawContent),
  }
}

export function permissionRuleValueToString(
  ruleValue: PermissionRuleValue,
): string {
  if (!ruleValue.ruleContent) return ruleValue.toolName
  return `${ruleValue.toolName}(${escapeRuleContent(ruleValue.ruleContent)})`
}

function findFirstUnescapedChar(str: string, char: string): number {
  for (let i = 0; i < str.length; i++) {
    if (str[i] === char && !isEscaped(str, i)) return i
  }
  return -1
}

function findLastUnescapedChar(str: string, char: string): number {
  for (let i = str.length - 1; i >= 0; i--) {
    if (str[i] === char && !isEscaped(str, i)) return i
  }
  return -1
}

function isEscaped(str: string, index: number): boolean {
  let backslashCount = 0
  let i = index - 1
  while (i >= 0 && str[i] === '\\') {
    backslashCount++
    i--
  }
  return backslashCount % 2 === 1
}

export const CLAUDE_FOLDER_PERMISSION_PATTERN = '/.vcoder/**'
export const GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN = '~/.vcoder/**'

const GLOB_METACHARACTERS = /[*?[\]]/

/**
 * Session rules may bypass the sensitive-file guard only when they are
 * explicitly confined to a project or user `.vcoder` directory.
 */
export function isScopedClaudeFolderSessionRule(ruleContent: string): boolean {
  if (ruleContent.includes('..')) return false

  const prefixes = [
    CLAUDE_FOLDER_PERMISSION_PATTERN.slice(0, -2),
    GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN.slice(0, -2),
  ]
  if (!prefixes.some(prefix => ruleContent.startsWith(prefix))) return false

  if (ruleContent.endsWith('/**')) {
    const directory = ruleContent.slice(0, -3)
    return directory.length > 0 && !GLOB_METACHARACTERS.test(directory)
  }

  return !GLOB_METACHARACTERS.test(ruleContent)
}

export type DenialTrackingState = {
  consecutiveDenials: number
  totalDenials: number
}

export const DENIAL_LIMITS = {
  maxConsecutive: 3,
  maxTotal: 20,
} as const

export function createDenialTrackingState(): DenialTrackingState {
  return {
    consecutiveDenials: 0,
    totalDenials: 0,
  }
}

export function recordDenial(state: DenialTrackingState): DenialTrackingState {
  return {
    ...state,
    consecutiveDenials: state.consecutiveDenials + 1,
    totalDenials: state.totalDenials + 1,
  }
}

export function recordSuccess(state: DenialTrackingState): DenialTrackingState {
  if (state.consecutiveDenials === 0) return state
  return {
    ...state,
    consecutiveDenials: 0,
  }
}

export function shouldFallbackToPrompting(state: DenialTrackingState): boolean {
  return (
    state.consecutiveDenials >= DENIAL_LIMITS.maxConsecutive ||
    state.totalDenials >= DENIAL_LIMITS.maxTotal
  )
}
