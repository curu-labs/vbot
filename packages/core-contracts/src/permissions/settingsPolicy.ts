/**
 * Permission-related policy carried by settings files.
 *
 * The CLI honors these three keys; the host runtime ignored all of them, so an
 * enterprise `managed-settings.json` that disabled bypass mode, restricted
 * rules to managed ones, or widened the directory scope had no effect in the
 * VSCode extension or the desktop shell.
 *
 * Pure parsing/decision helpers — no fs, no settings loading.
 */

import type { ExternalPermissionMode } from './types.js'

export interface PermissionSettingsPolicy {
  /**
   * `permissions.disableBypassPermissionsMode: "disable"` — bypassPermissions
   * may not be entered, and an already-configured value must be downgraded.
   */
  bypassPermissionsDisabled: boolean
  /**
   * `permissions.allowManagedPermissionRulesOnly: true` — only rules from
   * managed (policy) settings apply; user/project/local rule lists are ignored.
   */
  managedRulesOnly: boolean
  /**
   * `permissions.additionalDirectories` — directories added to the permission
   * scope on top of the workspace root.
   */
  additionalDirectories: string[]
}

export const EMPTY_PERMISSION_SETTINGS_POLICY: PermissionSettingsPolicy = {
  bypassPermissionsDisabled: false,
  managedRulesOnly: false,
  additionalDirectories: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
}

/**
 * Read the policy out of a merged settings object (the `raw` shape produced by
 * `resolveSettings`).
 *
 * `disableBypassPermissionsMode` is an enum of the single value `'disable'` in
 * the CLI schema; any other value is treated as "not disabled" so a typo cannot
 * accidentally relax *or* tighten behavior silently — it is reported by the
 * caller instead.
 */
export function readPermissionSettingsPolicy(raw: unknown): PermissionSettingsPolicy {
  if (!isRecord(raw)) {
    return EMPTY_PERMISSION_SETTINGS_POLICY
  }
  const permissions = isRecord(raw.permissions) ? raw.permissions : undefined
  return {
    bypassPermissionsDisabled: permissions?.disableBypassPermissionsMode === 'disable',
    managedRulesOnly: raw.allowManagedPermissionRulesOnly === true,
    additionalDirectories: stringArray(permissions?.additionalDirectories),
  }
}

/**
 * Clamp a permission mode against the policy.
 *
 * Mirrors the CLI, which refuses to enter `bypassPermissions` when the setting
 * (or its remote killswitch) disables it. Hosts must call this both for the
 * configured default and for runtime mode switches.
 */
export function applyBypassPermissionsPolicy(
  mode: ExternalPermissionMode,
  policy: Pick<PermissionSettingsPolicy, 'bypassPermissionsDisabled'>,
  fallback: ExternalPermissionMode = 'default',
): { mode: ExternalPermissionMode; downgraded: boolean } {
  if (mode === 'bypassPermissions' && policy.bypassPermissionsDisabled) {
    return { mode: fallback, downgraded: true }
  }
  return { mode, downgraded: false }
}

/** Whether `bypassPermissions` may be offered to the user at all. */
export function isBypassPermissionsAvailable(
  policy: Pick<PermissionSettingsPolicy, 'bypassPermissionsDisabled'>,
): boolean {
  return !policy.bypassPermissionsDisabled
}
