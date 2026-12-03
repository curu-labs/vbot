/**
 * Canonical short-name normalization.
 *
 * Collapses every provider's ID format for a model version onto one undated
 * key, so cost/capability tables need a single entry per model version
 * regardless of whether the caller passed a first-party ID, a Bedrock ARN, a
 * Vertex ID, or a Copilot dotted name.
 *
 * Pure string matching — reads no settings, so it is safe to call at module
 * top-level (see MODEL_COSTS in ./cost.ts).
 */

/** Undated, provider-agnostic model identity, e.g. `claude-sonnet-4-6`. */
export type ModelShortName = string

/** A provider-specific or first-party model ID, e.g. `claude-sonnet-4-6`. */
export type ModelName = string

// @[MODEL LAUNCH]: Add a canonical name mapping for the new model below.
/**
 * Strip date/provider decoration from a model name.
 *
 * Accepts any provider format (`claude-3-7-sonnet-20250219`,
 * `us.anthropic.claude-opus-4-6-v1:0`, `claude-sonnet-4.6`) and returns the
 * canonical short name. Unknown strings are returned lowercased-normalized but
 * otherwise unchanged, which is what lets non-Claude vendor models (glm-5,
 * kimi-k2, …) flow through untouched.
 */
export function firstPartyNameToCanonical(name: ModelName): ModelShortName {
  // Normalize dot-separated versions (e.g. copilot's 'claude-sonnet-4.6') to
  // hyphen-separated format before matching so all provider formats resolve
  // to the same canonical ID.
  const original = name.toLowerCase()
  name = original.replace(/(\d+)\.(\d+)/g, '$1-$2')
  const versioned = name.match(/(?:^|\.)claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?=$|[-@[]))?(?=$|[-@[])/)
  if (versioned) {
    return `claude-${versioned[1]}-${versioned[2]}${versioned[3] ? `-${versioned[3]}` : ''}`
  }
  // Special cases for Claude 4+ models to differentiate versions
  // Order matters: check more specific versions first (4-5 before 4)
  if (name.includes('claude-opus-4-6')) {
    return 'claude-opus-4-6'
  }
  if (name.includes('claude-opus-4-5')) {
    return 'claude-opus-4-5'
  }
  if (name.includes('claude-opus-4-1')) {
    return 'claude-opus-4-1'
  }
  if (name.includes('claude-opus-4')) {
    return 'claude-opus-4'
  }
  if (name.includes('claude-sonnet-4-6')) {
    return 'claude-sonnet-4-6'
  }
  if (name.includes('claude-sonnet-4-5')) {
    return 'claude-sonnet-4-5'
  }
  if (name.includes('claude-sonnet-4')) {
    return 'claude-sonnet-4'
  }
  if (name.includes('claude-haiku-4-5')) {
    return 'claude-haiku-4-5'
  }
  // Claude 3.x models use a different naming scheme (claude-3-{family})
  if (name.includes('claude-3-7-sonnet')) {
    return 'claude-3-7-sonnet'
  }
  if (name.includes('claude-3-5-sonnet')) {
    return 'claude-3-5-sonnet'
  }
  if (name.includes('claude-3-5-haiku')) {
    return 'claude-3-5-haiku'
  }
  if (name.includes('claude-3-opus')) {
    return 'claude-3-opus'
  }
  if (name.includes('claude-3-sonnet')) {
    return 'claude-3-sonnet'
  }
  if (name.includes('claude-3-haiku')) {
    return 'claude-3-haiku'
  }
  // Fall back to the original name if no pattern matches
  return original
}
