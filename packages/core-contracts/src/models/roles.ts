/**
 * Model roles — which model a session uses for which stage of a turn.
 *
 * A session runs one model per role; the runtime selects the role at turn
 * boundaries based on the effective permission mode (`plan` vs `main`), and
 * other hosts may consume `smallFast` / `subagent` for cheaper or forked work.
 *
 * Role semantics are 配置激活 (activation-by-config): without an explicit
 * `planModel` / `modelRoles` setting every role resolves to `main`, so the
 * single-model behavior of today is preserved exactly.
 */

export const MODEL_ROLES = ['plan', 'main', 'smallFast', 'subagent'] as const

export type ModelRole = (typeof MODEL_ROLES)[number]

/**
 * One role's configuration in `settings.json`.
 *
 * `provider` defaults to the active (`main`) provider when omitted, so a
 * same-provider role needs only `model`. A different provider binds the role
 * to that provider's own endpoint and credentials (cross-provider combos are
 * explicit advanced config — the UI warns about the prompt-cache cost).
 */
export interface ModelRoleConfigInput {
  provider?: string
  model: string
}

/** The `modelRoles` top-level settings key. */
export type ModelRolesInput = Partial<Record<ModelRole, ModelRoleConfigInput>>

/**
 * Roles the runtime selects at turn boundaries. Other roles (smallFast,
 * subagent) are resolved for hosts that consume them directly.
 */
export const RUNTIME_ROLES: readonly ModelRole[] = ['plan', 'main']

export function isModelRole(role: string): role is ModelRole {
  return (MODEL_ROLES as readonly string[]).includes(role)
}
