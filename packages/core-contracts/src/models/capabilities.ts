/**
 * Model capabilities — pure, provider-aware feature detection.
 *
 * Replaces the per-host guesswork this used to be: the server adapter tested
 * `/sonnet-4|opus-4/i` against the model string and sent adaptive thinking to
 * anything that matched (including Sonnet 4.5, which does not support it),
 * while the CLI had its own canonical-name based rules. Both now share the
 * table below.
 *
 * Everything here is a pure function of (model string, provider). Dynamic
 * capability sources stay in the hosts and layer on top:
 * - `ANTHROPIC_DEFAULT_*_MODEL_SUPPORTED_CAPABILITIES` overrides for pinned
 *   third-party deployments (CLI `modelSupportOverrides.ts`)
 * - the `/v1/models` capability cache (CLI `modelCapabilities.ts`)
 */

import { catalogProviderFor, type CatalogProvider } from './catalog.js'
import { firstPartyNameToCanonical } from './shortName.js'

/**
 * Capability keys hosts may override per model. Mirrors the values accepted in
 * `ANTHROPIC_DEFAULT_*_MODEL_SUPPORTED_CAPABILITIES`.
 */
export const MODEL_CAPABILITY_KEYS = [
  'effort',
  'max_effort',
  'thinking',
  'adaptive_thinking',
  'interleaved_thinking',
] as const

export type ModelCapabilityKey = (typeof MODEL_CAPABILITY_KEYS)[number]

/**
 * How a provider's model IDs should be interpreted for capability purposes.
 * `'other'` covers every Anthropic-compatible vendor (zhipu, moonshot,
 * deepseek, kimi-code, github-copilot, custom endpoints) — we only assume a
 * capability there when the model string is recognizably Claude.
 */
export type CapabilityProvider = CatalogProvider | 'other'

/** Map any provider id/type onto its capability interpretation. */
export function capabilityProviderFor(providerId: string): CapabilityProvider {
  return catalogProviderFor(providerId)
}

/**
 * Providers that proxy the first-party API verbatim, so an unrecognized model
 * string is most likely a new Claude model rather than a vendor model.
 */
function isAnthropicPassthrough(provider: CapabilityProvider): boolean {
  return provider === 'firstParty' || provider === 'foundry'
}

/**
 * Whether extended thinking can be requested for this model.
 *
 * IMPORTANT: Do not change thinking support without notifying the model launch
 * DRI and research. This can greatly affect model quality and bashing.
 */
export function modelSupportsThinking(
  model: string,
  provider: CapabilityProvider = 'firstParty',
): boolean {
  const canonical = firstPartyNameToCanonical(model)
  // 1P and Foundry: all Claude 4+ models (including Haiku 4.5)
  if (isAnthropicPassthrough(provider)) {
    return !canonical.includes('claude-3-')
  }
  // 3P (Bedrock/Vertex/vendor endpoints): only Opus 4+ and Sonnet 4+
  return canonical.includes('sonnet-4') || canonical.includes('opus-4')
}

// @[MODEL LAUNCH]: Add the new model to the allowlist if it supports adaptive thinking.
/**
 * Whether `thinking: { type: 'adaptive' }` may be sent for this model.
 *
 * IMPORTANT: Do not change adaptive thinking support without notifying the
 * model launch DRI and research. This can greatly affect model quality and
 * bashing.
 */
export function modelSupportsAdaptiveThinking(
  model: string,
  provider: CapabilityProvider = 'firstParty',
): boolean {
  const canonical = firstPartyNameToCanonical(model)
  // Supported by a subset of Claude 4 models
  if (canonical.includes('opus-4-6') || canonical.includes('sonnet-4-6')) {
    return true
  }
  // Exclude any other known legacy models (allowlist above catches 4-6 variants first)
  if (
    canonical.includes('opus') ||
    canonical.includes('sonnet') ||
    canonical.includes('haiku')
  ) {
    return false
  }
  // Newer models (4.6+) are all trained on adaptive thinking and MUST have it
  // enabled for model testing. DO NOT default to false for first party,
  // otherwise we may silently degrade model quality.
  //
  // Default to true for unknown model strings on 1P and Foundry (because
  // Foundry is a proxy). Do not default to true for other providers as they
  // have different formats for their model strings.
  return isAnthropicPassthrough(provider)
}
