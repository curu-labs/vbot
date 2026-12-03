/**
 * Pure permission decision kernel (host-agnostic).
 *
 * Combines configured rules, the permission mode (with policy clamps) and the
 * host's risk classification into a single allow/ask/deny decision with a
 * reason and the matched rule. Hosts keep ownership of prompting, WebView/TTY
 * and rule persistence; they consume this kernel's result through their
 * adapter. `auto`/`bubble` modes are resolved by the host before calling.
 */

import { applyBypassPermissionsPolicy, type PermissionSettingsPolicy } from './settingsPolicy.js'
import { matchToolPermission } from './matcher.js'
import { isPreapprovedUrl } from './webFetchPreapproved.js'
import type { ToolPermissionContext } from './context.js'
import type {
  ExternalPermissionMode,
  PermissionDecisionReason,
  PermissionMode,
  PermissionRule,
} from './types.js'

/**
 * Canonical path evidence captured at approval time, used for pre-execution
 * revalidation (P1 #13 PR 1E): if the target, parent or content changes before
 * execution, the grant is invalidated and re-approved.
 */
export interface CanonicalPathEvidence {
  canonicalTarget?: string
  parent?: string
  symlink?: boolean
  inode?: bigint | number
  dev?: bigint | number
  mtimeMs?: number
  size?: number
}

/** Risk facts about the tool invocation, computed by the host's risk policy. */
export interface PermissionRiskEvidence {
  approvalRisk: 'none' | 'general' | 'high'
  confirmationType: string
  pathEvidence?: CanonicalPathEvidence
}

export interface EvaluatePermissionInput {
  toolName: string
  toolInput: Record<string, unknown>
  mode?: PermissionMode
  /** Configured permission rules (user/project/local/session layers). */
  rules?: ToolPermissionContext
  /** Settings policy, notably `disableBypassPermissionsMode`. */
  policy?: PermissionSettingsPolicy
  risk: PermissionRiskEvidence
  /** True for the AskUserQuestion channel, which is a user-input prompt, not a gate. */
  isAskUserQuestion?: boolean
  /**
   * Outbound or similarly sensitive actions that must be approved per call.
   * Allow/ask rules and bypass mode cannot persist approval; deny still wins.
   */
  requiresFreshApproval?: boolean
  /** Host-resolved: the write targets the session plan file (plan-mode carve-out). */
  isSessionPlanFile?: boolean
}

export interface EvaluatePermissionOutput {
  action: 'allow' | 'ask' | 'deny'
  reason: string
  /** The rule that decided, when a configured rule matched. */
  matchedRule?: PermissionRule
  decisionReason?: PermissionDecisionReason
  /** Effective mode after policy clamps. */
  mode: PermissionMode | undefined
}

const MODE_DENY_REASON = 'Permission mode prevents prompting for this operation'
const FRESH_APPROVAL_DENY_REASON =
  'This operation requires fresh user approval; permission mode prevents prompting'

/**
 * CLI WebFetchTool.checkPermissions parity: code-docs hosts on the curated
 * list are allowed without a prompt. Unlike the CLI, configured rules are
 * evaluated first, so an explicit deny/ask rule still wins (fail-closed).
 */
function isPreapprovedWebFetch(toolName: string, toolInput: Record<string, unknown>): boolean {
  if (toolName.toLowerCase() !== 'webfetch') return false
  return typeof toolInput.url === 'string' && isPreapprovedUrl(toolInput.url)
}

function externalMode(mode: PermissionMode | undefined): ExternalPermissionMode | undefined {
  return mode === 'acceptEdits' || mode === 'bypassPermissions' || mode === 'default'
    || mode === 'dontAsk' || mode === 'plan'
    ? mode
    : undefined
}

/**
 * Decide allow/ask/deny for a tool invocation. Pure: no I/O, no prompting.
 * The host maps the result to its own interactive flow.
 */
export function evaluatePermission(input: EvaluatePermissionInput): EvaluatePermissionOutput {
  const policy = input.policy
  let mode = input.mode
  const extMode = externalMode(mode)
  if (extMode && policy) {
    mode = applyBypassPermissionsPolicy(extMode, policy).mode
  }

  // AskUserQuestion is the user-input channel, not an approval gate: always
  // prompt so the model receives the user's answer. dontAsk refuses rather
  // than hanging the loop on an unanswerable question.
  if (input.isAskUserQuestion) {
    if (mode === 'dontAsk') {
      return { action: 'deny', reason: MODE_DENY_REASON, mode }
    }
    return { action: 'ask', reason: 'Ask the user for input', mode }
  }

  if (input.requiresFreshApproval) {
    const ruleDecision = input.rules
      ? matchToolPermission(input.rules, { name: input.toolName }, input.toolInput)
      : undefined
    if (ruleDecision?.behavior === 'deny') {
      return {
        action: 'deny',
        reason: ruleDecision.message,
        matchedRule: ruleDecision.decisionReason?.type === 'rule'
          ? ruleDecision.decisionReason.rule
          : undefined,
        decisionReason: ruleDecision.decisionReason,
        mode,
      }
    }
    if (mode === 'dontAsk') {
      return { action: 'deny', reason: FRESH_APPROVAL_DENY_REASON, mode }
    }
    return { action: 'ask', reason: 'Fresh approval required for this operation', mode }
  }

  // 1. Configured rules take precedence over the heuristic risk policy.
  if (input.rules) {
    const ruleDecision = matchToolPermission(
      input.rules,
      { name: input.toolName },
      input.toolInput,
    )
    if (ruleDecision) {
      if (ruleDecision.behavior === 'deny') {
        return {
          action: 'deny',
          reason: ruleDecision.message,
          matchedRule: ruleDecision.decisionReason?.type === 'rule'
            ? ruleDecision.decisionReason.rule
            : undefined,
          decisionReason: ruleDecision.decisionReason,
          mode,
        }
      }
      if (ruleDecision.behavior === 'allow') {
        return {
          action: 'allow',
          reason: 'Allowed by a configured rule',
          matchedRule: ruleDecision.decisionReason?.type === 'rule'
            ? ruleDecision.decisionReason.rule
            : undefined,
          decisionReason: ruleDecision.decisionReason,
          mode,
        }
      }
      // ask — subject to non-interactive modes.
      if (mode === 'bypassPermissions') {
        return { action: 'allow', reason: 'Allowed by permission mode', mode }
      }
      if (mode === 'dontAsk') {
        return { action: 'deny', reason: MODE_DENY_REASON, mode }
      }
      return {
        action: 'ask',
        reason: ruleDecision.message,
        matchedRule: ruleDecision.decisionReason?.type === 'rule'
          ? ruleDecision.decisionReason.rule
          : undefined,
        decisionReason: ruleDecision.decisionReason,
        mode,
      }
    }
  }

  // 2. Preapproved WebFetch hosts skip the prompt in every mode.
  if (isPreapprovedWebFetch(input.toolName, input.toolInput)) {
    return { action: 'allow', reason: 'Preapproved host', mode }
  }

  // 3. No applicable rule — fall back to the risk classification + mode.
  const { approvalRisk, confirmationType } = input.risk
  if (approvalRisk === 'none') {
    return { action: 'allow', reason: 'No risk', mode }
  }
  if (mode === 'bypassPermissions') {
    return { action: 'allow', reason: 'Allowed by permission mode', mode }
  }
  if (mode === 'dontAsk') {
    return { action: 'deny', reason: MODE_DENY_REASON, mode }
  }
  if (mode === 'plan' && confirmationType !== 'plan' && confirmationType !== 'user_question') {
    if (confirmationType === 'file_write' && input.isSessionPlanFile) {
      return { action: 'allow', reason: 'Allowed: writing the session plan file', mode }
    }
    return { action: 'deny', reason: 'Plan mode only allows read-only and plan actions', mode }
  }
  if (mode === 'acceptEdits') {
    if (approvalRisk === 'high') {
      return { action: 'ask', reason: 'High-risk operation requires confirmation', mode }
    }
    if (confirmationType === 'file_write' || confirmationType === 'plan') {
      return { action: 'allow', reason: 'Allowed by acceptEdits mode', mode }
    }
  }
  return { action: 'ask', reason: 'Requires permission', mode }
}
