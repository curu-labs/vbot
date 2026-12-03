/**
 * Model-picker metadata shared by every host.
 *
 * The CLI `/model` picker and the VS Code plugin's model popover show the same
 * per-model columns — context window, price, intelligence tier — so the tables
 * behind them live here rather than in either host.
 */

import { CNY_PER_USD, getGatewayModelPrice } from './cost.js'

export type IntelligenceTier = 'ultra' | 'highest' | 'high' | 'fast'

// @[MODEL LAUNCH]: Add the new model's tier here when it launches (source:
// Artificial Analysis Intelligence Index, artificialanalysis.ai/models, as a
// starting point — final tier assignment is a human call, not a pure score
// cutoff, since adjacent scores can land in different tiers by design).
// Snapshot scores for reference (AA 0-100 scale):
//   gpt-6-astra 52.81 · gpt-5.6-sol 47.06 ·
//   glm-5.2 44.86 · grok-4.6 44.41 · kimi-k3 43.78 · gpt-5.6-terra 42.25 ·
//   gemini-3.7-flash 41.19 · deepseek-v4-flash 39.55 · gpt-5.6-luna 37.50 ·
//   kimi-k2.7-code 30.79
// Models absent here (Anthropic's own Sonnet/Haiku, or a custom/3P model
// string) fall back to their known Anthropic product tier below.
export const MODEL_INTELLIGENCE_TIERS: Record<string, IntelligenceTier> = {
  // Additional gateway models
  'gpt-6-astra': 'ultra',
  'gemini-4-carbon': 'ultra',
  'claude-opus-5.5': 'highest',
  'kimi-k3': 'highest',
  // Catalog category "powerful".
  'gemini-4-argon': 'highest',
  'gemini-4-neon': 'highest',
  'gpt-5.6-sol': 'highest',
  'gpt-6-sol': 'highest',
  'gpt-6.1-sol': 'high',
  'glm-5.2': 'high',
  'glm-5.3': 'high',
  'grok-4.7': 'high',
  'gpt-5.6-terra': 'high',
  'deepseek-v4-flash': 'high',
  'deepseek-v4.1-flash': 'high',
  'gemini-3.7-flash': 'fast',
  'gemini-3.8-flash': 'fast',
  'gpt-5.6-luna': 'fast',
  'gpt-6-luna': 'fast',
  'kimi-k2.7-code': 'fast',
}

const CONTEXT_TIER_SUFFIX = /\[(1|2)m\]$/i

export function getIntelligenceTierForModel(model: string): IntelligenceTier {
  const m = model.toLowerCase().replace(CONTEXT_TIER_SUFFIX, '')
  const tier = MODEL_INTELLIGENCE_TIERS[m]
  if (tier !== undefined) return tier

  // Not in the fleet table (Anthropic's own Sonnet/Haiku, or a custom/3P
  // model string) — fall back to Anthropic's own product tiering, the
  // closest first-party signal we have without an assigned tier.
  if (m.includes('opus')) return 'highest'
  if (m.includes('haiku')) return 'fast'
  return 'high'
}

/** At most 3 decimals, trailing zeros trimmed: 5 -> "5", 0.28 -> "0.28". */
function formatPriceAmount(price: number): string {
  return String(Number(price.toFixed(3)))
}

/**
 * Compact `$3/$15` (input/output USD per Mtok) label; undefined when the
 * gateway does not price the model. The gateway publishes CNY.
 */
export function getModelPriceLabel(model: string): string | undefined {
  const price = getGatewayModelPrice(model)
  if (!price) return undefined
  const input = formatPriceAmount(price.input / CNY_PER_USD)
  const output = formatPriceAmount(price.output / CNY_PER_USD)
  return `$${input}/$${output}`
}

/** Short context-window label: 200K, 328K, 1M, 1.5M. */
export function formatContextWindowBadge(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1_000)}K`
}

// @[MODEL LAUNCH]: Update this pattern if the new model gets a long-context tier.
// Models whose upstream serves a larger tier under the same ID, selected
// client-side with the `[1m]` suffix (stripped before the request).
const LONG_CONTEXT_TIER_PATTERNS: readonly RegExp[] = [
  /claude-(opus|sonnet)-5/i,
  /gpt-6(\.1)?-(astra|luna|sol)/i,
  /gpt-5\.6-(luna|sol|terra)/i,
  /gemini-3(\.\d+)?-flash/i,
  /gemini-4-(argon|neon|carbon)/i,
]

/** Whether the model ID has a `[1m]` long-context tier (name-based, no env). */
export function modelHasLongContextTier(model: string): boolean {
  const base = model.replace(CONTEXT_TIER_SUFFIX, '')
  return LONG_CONTEXT_TIER_PATTERNS.some(pattern => pattern.test(base))
}

// @[MODEL LAUNCH]: Long-context tiers that the gateway caps below a full 1M.
// The [1m] suffix still selects the tier; this only sets its real size.
const LONG_CONTEXT_WINDOWS: Array<[RegExp, number]> = [
  [/gemini-4-(argon|neon|carbon)/i, 983_000],
]

/** Window granted by the `[1m]` long-context tier for this model. */
export function getLongContextWindowForModel(model: string): number {
  const base = model.replace(CONTEXT_TIER_SUFFIX, '')
  for (const [pattern, size] of LONG_CONTEXT_WINDOWS) {
    if (pattern.test(base)) return size
  }
  return 1_000_000
}
