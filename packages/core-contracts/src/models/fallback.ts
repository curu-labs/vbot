/**
 * Model fallback chain for third-party providers.
 *
 * When a vendor has not yet provisioned the newest Claude model, VCoder
 * suggests the previous version instead. The chain lived twice in the CLI
 * (`services/api/errors.ts` and `utils/model/validateModel.ts`) with slightly
 * different string matching — the two are unified here and hosts map the
 * returned catalog key through their own provider model strings.
 */

import type { ModelKey } from './catalog.js'

// @[MODEL LAUNCH]: Add a fallback entry for the new model → previous version.
/**
 * Ordered match rules. Each entry maps a failing model to the catalog key of
 * the model to suggest instead. Order matters: more specific versions first.
 */
const FALLBACK_CHAIN: readonly { matches: readonly string[]; fallback: ModelKey }[] = [
  { matches: ['opus-4-6'], fallback: 'opus41' },
  { matches: ['sonnet-4-6'], fallback: 'sonnet45' },
  { matches: ['sonnet-4-5'], fallback: 'sonnet40' },
]

/**
 * Catalog key to suggest when `model` is unavailable on a third-party
 * provider, or undefined when there is no suggestion.
 *
 * Accepts any separator style the vendors use (`opus-4-6`, `opus_4_6`,
 * `opus-4.6`).
 */
export function get3PFallbackModelKey(model: string): ModelKey | undefined {
  const normalized = model.toLowerCase().replace(/[._]/g, '-')
  for (const { matches, fallback } of FALLBACK_CHAIN) {
    if (matches.some(needle => normalized.includes(needle))) {
      return fallback
    }
  }
  return undefined
}
