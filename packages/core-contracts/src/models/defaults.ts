import { ALL_MODEL_CONFIGS } from './catalog.js'
import { firstPartyNameToCanonical, type ModelShortName } from './shortName.js'

/** Concrete model used when a provider does not declare its own default. */
export const DEFAULT_MODEL: ModelShortName = firstPartyNameToCanonical(
  ALL_MODEL_CONFIGS.sonnet46.firstParty,
)

/**
 * Public model shorthands accepted by older VCoder releases.
 *
 * They are deliberately kept only as an input-validation denylist. Runtime
 * model selection must never resolve these values: callers must supply a
 * concrete provider model ID (or omit the setting to use provider.defaultModel).
 */
const REMOVED_MODEL_SHORTHANDS = new Set([
  'sonnet',
  'opus',
  'haiku',
  'best',
  'default',
  'opusplan',
  'sonnet[1m]',
  'opus[1m]',
])

export function isRemovedModelShorthand(value: string): boolean {
  return REMOVED_MODEL_SHORTHANDS.has(value.trim().toLowerCase())
}

export function assertConcreteModelId(value: string, setting = 'model'): void {
  if (!isRemovedModelShorthand(value)) return
  throw new Error(
    `Model shorthand '${value}' is no longer supported for ${setting}. ` +
    'Choose a concrete model ID from the active provider model list.',
  )
}
