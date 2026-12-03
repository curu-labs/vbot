/** Exact concrete-model allowlist matching shared by every host. */

import { isRemovedModelShorthand } from './defaults.js'

export interface ModelAllowlistOptions {
  /** Map a provider-specific override back to the configured concrete ID. */
  resolveOverride?: (model: string) => string
}

export function isModelAllowedBy(
  model: string,
  availableModels: readonly string[] | undefined,
  options: ModelAllowlistOptions = {},
): boolean {
  if (!availableModels) return true
  if (availableModels.length === 0) return false

  const candidate = options.resolveOverride
    ? options.resolveOverride(model)
    : model
  const normalized = candidate.trim().toLowerCase()
  if (isRemovedModelShorthand(normalized)) return false
  const baseModel = normalized.replace(/\[(1|2)m\]$/i, '')
  return availableModels.some(entry => {
    const allowed = entry.trim().toLowerCase()
    return (
      !isRemovedModelShorthand(allowed) &&
      (allowed === normalized || allowed === baseModel)
    )
  })
}

export function firstAllowedModel(
  availableModels: readonly string[] | undefined,
): string | undefined {
  return availableModels
    ?.map(entry => entry.trim())
    .find(entry => entry.length > 0 && !isRemovedModelShorthand(entry))
}
