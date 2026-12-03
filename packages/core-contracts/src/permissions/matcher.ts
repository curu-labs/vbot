/**
 * Rule-based permission matcher (pure, host-agnostic).
 *
 * Given a {@link ToolPermissionContext} and a tool invocation, returns a
 * {@link PermissionDecision} when a configured rule applies, or `null` when no
 * rule matches (the host then falls back to its own risk policy / prompting).
 *
 * Decision precedence (mirrors the upstream CLI rule pipeline):
 *   1. whole-tool deny       → deny
 *   2. whole-tool ask        → ask
 *   3. content-level deny     → deny
 *   4. content-level ask      → ask
 *   5. content-level allow    → allow
 *   6. whole-tool allow      → allow
 *   7. (no rule)             → null
 *
 * Mode handling (dontAsk/auto/acceptEdits/bypass) and interactive prompting are
 * intentionally NOT done here — they belong to the host's permission broker.
 */

import type {
  PermissionDecision,
  PermissionDecisionReason,
  PermissionRule,
} from './types.js'
import {
  type PermissionToolRef,
  type ToolPermissionContext,
  getDenyRuleForTool,
  getAskRuleForTool,
  getRuleByContentsForTool,
  getRuleByContentsForToolName,
  toolAlwaysAllowedRule,
} from './context.js'
import { commandMatchesRuleContent, matchWildcardPattern } from './shellRuleMatching.js'
import { matchBashContentRule } from './bashRuleMatching.js'
import {
  hasSuspiciousWindowsPathPattern,
  isDangerousAutoEditPath,
} from './bashPaths.js'
import { isScopedClaudeFolderSessionRule } from './rules.js'
import { isMcpToolName } from './mcp.js'

const denyMessage = (toolName: string): string =>
  `Permission to use ${toolName} has been denied by a configured rule.`
const askMessage = (toolName: string): string =>
  `${toolName} requires permission before running.`

function ruleReason(rule: PermissionRule): PermissionDecisionReason {
  return { type: 'rule', rule }
}

function stringInput(
  input: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return undefined
}

/**
 * The value a content-bearing rule is matched against, by tool category.
 * Returns the value plus the matcher to use. `null` → this tool has no
 * meaningful content dimension, so content rules are matched exactly against
 * the stringified primary argument.
 */
function contentTargetFor(
  toolName: string,
  input: Record<string, unknown>,
): { value: string; kind: 'command' | 'whole-command' | 'path' | 'exact' } | null {
  const lower = toolName.toLowerCase()

  if (lower === 'bash' || lower.includes('bash')) {
    const command = stringInput(input, 'command', 'cmd')
    return command !== undefined ? { value: command, kind: 'command' } : null
  }

  // PowerShell 保持整串匹配：子命令拆分器按 bash 语法编写（反引号、`&`、括号
  // 在 PowerShell 中含义不同），而 CLI 的 PowerShell 规则依赖 PowerShell AST。
  // 对齐 PowerShell 另行立项。
  if (lower === 'powershell') {
    const command = stringInput(input, 'command', 'cmd')
    return command !== undefined ? { value: command, kind: 'whole-command' } : null
  }

  if (/write|edit|read|glob|grep|notebook/.test(lower)) {
    const filePath = stringInput(input, 'file_path', 'path', 'notebook_path', 'pattern')
    return filePath !== undefined ? { value: filePath, kind: 'path' } : null
  }

  if (lower === 'agent' || lower === 'task') {
    const agentType = stringInput(input, 'subagent_type', 'agentType', 'agent_type')
    return agentType !== undefined ? { value: agentType, kind: 'exact' } : null
  }

  if (lower === 'webfetch') {
    const url = stringInput(input, 'url', 'domain')
    if (url === undefined) return null
    return { value: hostFromUrl(url), kind: 'exact' }
  }

  const primary = stringInput(input, 'command', 'cmd', 'file_path', 'path', 'url', 'query')
  return primary !== undefined ? { value: primary, kind: 'exact' } : null
}

function hostFromUrl(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function stripDotSlash(p: string): string {
  let out = p.replace(/\\/g, '/')
  while (out.startsWith('./')) {
    out = out.slice(2)
  }
  return out
}

/**
 * Match a file permission pattern against a path target, aligned with CLI
 * `matchingRuleForInput` / `patternWithRoot` semantics:
 * - `./` prefix is stripped (`./.env` matches `.env`)
 * - `//` prefix anchors to filesystem root (`//etc/**` → `/etc/**`)
 * - single `/` prefix anchors to project root (`/src/**` matches `src/a.ts` and `/workspace/src/a.ts`)
 * - `/**` suffix matches both the directory itself and everything inside it
 * - bare patterns without `/` match both full relative paths and basenames (`.env` matches `sub/.env`)
 */
export function matchPathPattern(rulePattern: string, targetPath: string): boolean {
  const rawPattern = rulePattern.trim().replace(/\\/g, '/')
  const normalizedTarget = stripDotSlash(targetPath.trim())
  if (!rawPattern || !normalizedTarget) return false

  let pattern = rawPattern
  const isRootAnchored = pattern.startsWith('//')
  const isProjectAnchored = !isRootAnchored && pattern.startsWith('/')

  if (isRootAnchored) {
    pattern = pattern.slice(1) // '//etc/**' -> '/etc/**'
  } else if (isProjectAnchored) {
    pattern = pattern.slice(1) // '/src/**' -> 'src/**'
  } else {
    pattern = stripDotSlash(pattern)
  }

  const candidateTargets = new Set<string>([normalizedTarget])
  if (!isRootAnchored && normalizedTarget.startsWith('/')) {
    candidateTargets.add(normalizedTarget.slice(1))
  }
  const hasSlashInPattern = pattern.includes('/')
  if (!isRootAnchored && !isProjectAnchored && !hasSlashInPattern) {
    const base = normalizedTarget.split('/').pop()
    if (base) candidateTargets.add(base)
  }

  const patternsToTest = new Set<string>([pattern])
  if (pattern.endsWith('/**')) {
    const dirPrefix = pattern.slice(0, -3)
    if (dirPrefix) patternsToTest.add(dirPrefix)
  }

  for (const pat of patternsToTest) {
    for (const candidate of candidateTargets) {
      if (matchWildcardPattern(pat, candidate)) {
        return true
      }
      // Directory prefix match (gitignore semantics: `dir` matches `dir/file.ts`)
      if (!pat.includes('*') && candidate.startsWith(`${pat}/`)) {
        return true
      }
      // Project-relative pattern against an absolute workspace path (`/workspace/src/a.ts` vs `src/**`)
      if (!isRootAnchored && candidate.startsWith('/')) {
        const segments = candidate.split('/').filter(Boolean)
        for (let i = 1; i < segments.length; i++) {
          const suffix = segments.slice(i).join('/')
          if (matchWildcardPattern(pat, suffix)) {
            return true
          }
          if (!pat.includes('*') && suffix.startsWith(`${pat}/`)) {
            return true
          }
          if (isProjectAnchored) break
        }
      }
    }
  }

  return false
}

function isFileEditToolName(toolName: string): boolean {
  const lower = toolName.toLowerCase()
  return (
    lower === 'edit' ||
    lower === 'write' ||
    lower === 'multiedit' ||
    lower === 'notebookedit'
  )
}

function isFileReadOrSearchToolName(toolName: string): boolean {
  const lower = toolName.toLowerCase()
  return lower === 'read' || lower === 'grep' || lower === 'glob'
}

function isUnsafeAutoEditTarget(filePath: string): boolean {
  if (filePath.startsWith('\\\\') || filePath.startsWith('//')) {
    return true
  }
  if (hasSuspiciousWindowsPathPattern(filePath)) {
    return true
  }
  return isDangerousAutoEditPath(filePath)
}

function canEditAllowRuleApplyToPath(
  rule: PermissionRule,
  filePath: string,
): boolean {
  if (!isUnsafeAutoEditTarget(filePath)) {
    return true
  }
  if (
    filePath.startsWith('\\\\') ||
    filePath.startsWith('//') ||
    hasSuspiciousWindowsPathPattern(filePath)
  ) {
    return false
  }
  // CLI checkWritePermissionForTool step 1.6: only session-scoped .vcoder rules
  // may bypass the dangerous-directory guard for .vcoder/ paths.
  const ruleContent = rule.ruleValue.ruleContent
  return (
    rule.source === 'session' &&
    typeof ruleContent === 'string' &&
    isScopedClaudeFolderSessionRule(ruleContent)
  )
}

function contentMatches(
  ruleContent: string,
  target: { value: string; kind: 'whole-command' | 'path' | 'exact' },
): boolean {
  // WebFetch domain rules are written as `domain:hostname`.
  let content = ruleContent
  if (content.startsWith('domain:')) {
    content = content.slice('domain:'.length)
  }
  switch (target.kind) {
    case 'whole-command':
      return commandMatchesRuleContent(target.value, content)
    case 'path':
      return matchPathPattern(content, target.value)
    case 'exact':
      return content === target.value
  }
}

/**
 * Find a content-level rule of the given behavior that matches the invocation.
 */
function matchContentRule(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
  input: Record<string, unknown>,
  behavior: 'allow' | 'deny' | 'ask',
): PermissionRule | null {
  const target = contentTargetFor(tool.name, input)
  if (!target) return null

  const byContent = new Map(getRuleByContentsForTool(context, tool, behavior))
  // CLI GrepTool and GlobTool delegate to checkReadPermissionForTool, so
  // Read(...) path rules also govern Grep and Glob path targets.
  if (
    isFileReadOrSearchToolName(tool.name) &&
    tool.name.toLowerCase() !== 'read'
  ) {
    for (const [content, rule] of getRuleByContentsForToolName(
      context,
      'Read',
      behavior,
    )) {
      if (!byContent.has(content)) {
        byContent.set(content, rule)
      }
    }
  }

  if (target.kind === 'command') {
    // 对齐 CLI：复合命令拆成子命令逐个检查
    // （allow 要求全部命中，deny/ask 任一命中即生效）。
    if (byContent.size === 0) return null
    return matchBashContentRule(target.value, byContent, behavior)
  }

  const isEditTool = isFileEditToolName(tool.name)
  if (behavior === 'allow' && isEditTool && target.kind === 'path' && isUnsafeAutoEditTarget(target.value)) {
    // CLI step 1.6: if a broader non-session Edit(.vcoder) rule exists alongside
    // a session-scoped rule, search session rules specifically so the session
    // rule isn't shadowed.
    for (const [content, rule] of byContent) {
      if (
        canEditAllowRuleApplyToPath(rule, target.value) &&
        contentMatches(content, { value: target.value, kind: target.kind })
      ) {
        return rule
      }
    }
    return null
  }

  for (const [content, rule] of byContent) {
    if (contentMatches(content, { value: target.value, kind: target.kind })) {
      return rule
    }
  }

  // CLI checkReadPermissionForTool step 5: "Edit access implies read access"
  // (evaluated only for 'allow' after read-specific deny/ask rules have been checked).
  if (
    behavior === 'allow' &&
    target.kind === 'path' &&
    isFileReadOrSearchToolName(tool.name)
  ) {
    const editDeny = getRuleByContentsForToolName(context, 'Edit', 'deny')
    for (const [content] of editDeny) {
      if (contentMatches(content, { value: target.value, kind: 'path' })) {
        return null
      }
    }
    const editAllow = getRuleByContentsForToolName(context, 'Edit', 'allow')
    for (const [content, rule] of editAllow) {
      if (
        canEditAllowRuleApplyToPath(rule, target.value) &&
        contentMatches(content, { value: target.value, kind: 'path' })
      ) {
        return rule
      }
    }
  }

  return null
}

/**
 * Match a tool invocation against configured permission rules.
 * Returns `null` when no rule applies.
 */
export function matchToolPermission(
  context: ToolPermissionContext,
  tool: PermissionToolRef,
  input: Record<string, unknown>,
): PermissionDecision | null {
  // 1. Whole-tool deny.
  const denyRule = getDenyRuleForTool(context, tool)
  if (denyRule) {
    return { behavior: 'deny', message: denyMessage(tool.name), decisionReason: ruleReason(denyRule) }
  }

  // 2. Whole-tool ask.
  const askRule = getAskRuleForTool(context, tool)
  if (askRule) {
    return { behavior: 'ask', message: askMessage(tool.name), decisionReason: ruleReason(askRule) }
  }

  // 3. Content-level deny.
  const contentDeny = matchContentRule(context, tool, input, 'deny')
  if (contentDeny) {
    return { behavior: 'deny', message: denyMessage(tool.name), decisionReason: ruleReason(contentDeny) }
  }

  // 4. Content-level ask.
  const contentAsk = matchContentRule(context, tool, input, 'ask')
  if (contentAsk) {
    return { behavior: 'ask', message: askMessage(tool.name), decisionReason: ruleReason(contentAsk) }
  }

  // 5. Content-level allow.
  const contentAllow = matchContentRule(context, tool, input, 'allow')
  if (contentAllow) {
    return { behavior: 'allow', decisionReason: ruleReason(contentAllow) }
  }

  // 6. Whole-tool allow.
  const allowRule = toolAlwaysAllowedRule(context, tool)
  if (allowRule) {
    if (isFileEditToolName(tool.name)) {
      const target = contentTargetFor(tool.name, input)
      if (target && isUnsafeAutoEditTarget(target.value)) {
        return null
      }
    }
    return { behavior: 'allow', decisionReason: ruleReason(allowRule) }
  }

  // 7. No rule applies. MCP tools without an explicit rule still fall through
  // to the host's risk policy, same as builtins.
  void isMcpToolName
  return null
}
