export const EXTERNAL_PERMISSION_MODES = [
  'acceptEdits',
  'bypassPermissions',
  'default',
  'dontAsk',
  'plan',
] as const

export type ExternalPermissionMode = (typeof EXTERNAL_PERMISSION_MODES)[number]
export type PermissionMode = ExternalPermissionMode | 'auto' | 'bubble'

export const PERMISSION_MODES = [
  ...EXTERNAL_PERMISSION_MODES,
  'auto',
  'bubble',
] as const satisfies readonly PermissionMode[]

/**
 * Modes a user may set through settings, CLI flags or the WebView. `auto` and
 * `bubble` are internal and gated (see `isPermissionModeAvailable`), so they are
 * deliberately absent.
 */
export function isExternalPermissionMode(value: unknown): value is ExternalPermissionMode {
  return typeof value === 'string' && (EXTERNAL_PERMISSION_MODES as readonly string[]).includes(value)
}

export function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && (PERMISSION_MODES as readonly string[]).includes(value)
}

/**
 * Host capabilities that gate the non-external modes.
 *
 * `auto` needs the transcript classifier (CLI-only, feature gated) and `bubble`
 * needs a parent session to bubble a decision up to. A host without them must
 * report the mode as unavailable rather than silently behaving like `default`.
 */
export interface PermissionModeCapabilities {
  /** Host can run the transcript classifier that drives `auto`. */
  transcriptClassifier?: boolean
  /** Host can delegate a decision to a parent session (`bubble`). */
  nestedSessions?: boolean
}

export function isPermissionModeAvailable(
  mode: PermissionMode,
  capabilities: PermissionModeCapabilities = {},
): boolean {
  if (mode === 'auto') return capabilities.transcriptClassifier === true
  if (mode === 'bubble') return capabilities.nestedSessions === true
  return isExternalPermissionMode(mode)
}

/**
 * Normalize an untrusted settings/flag value to a usable mode.
 *
 * Returns the fallback for anything unknown (a typo such as `acceptEdit`) or
 * for a gated mode the host cannot honor, so an invalid value can never travel
 * into the permission engine as an unrecognized string.
 */
export function coerceExternalPermissionMode(
  value: unknown,
  fallback: ExternalPermissionMode = 'default',
): { mode: ExternalPermissionMode; invalid: boolean } {
  if (value === undefined || value === null || value === '') {
    return { mode: fallback, invalid: false }
  }
  if (isExternalPermissionMode(value)) {
    return { mode: value, invalid: false }
  }
  return { mode: fallback, invalid: true }
}

export type PermissionBehavior = 'allow' | 'deny' | 'ask'

export type PermissionRuleSource =
  | 'userSettings'
  | 'projectSettings'
  | 'localSettings'
  | 'flagSettings'
  | 'policySettings'
  | 'cliArg'
  | 'command'
  | 'session'

export type PermissionRuleValue = {
  toolName: string
  ruleContent?: string
}

export type PermissionRule = {
  source: PermissionRuleSource
  ruleBehavior: PermissionBehavior
  ruleValue: PermissionRuleValue
}

export type PermissionDecisionReason =
  | { type: 'rule'; rule: PermissionRule }
  | { type: 'mode'; mode: PermissionMode }
  | { type: 'host'; reason: string }
  | { type: 'safetyCheck'; reason: string; classifierApprovable?: boolean }

export type PermissionDecision<Input extends Record<string, unknown> = Record<string, unknown>> =
  | {
      behavior: 'allow'
      updatedInput?: Input
      decisionReason?: PermissionDecisionReason
    }
  | {
      behavior: 'ask'
      message: string
      updatedInput?: Input
      decisionReason?: PermissionDecisionReason
    }
  | {
      behavior: 'deny'
      message: string
      decisionReason: PermissionDecisionReason
    }

export type PermissionRequest<Input extends Record<string, unknown> = Record<string, unknown>> = {
  sessionId: string
  toolName: string
  toolInput: Input
  reason?: PermissionDecisionReason
}

export interface PermissionBroker {
  decide<Input extends Record<string, unknown>>(
    request: PermissionRequest<Input>,
  ): Promise<PermissionDecision<Input>>
}
