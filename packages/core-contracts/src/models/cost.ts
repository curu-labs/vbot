/**
 * Model pricing — single source of truth for per-model token costs.
 *
 * Pure and settings-free: hosts pass in the usage numbers and, where a rate
 * depends on runtime state (Opus 4.6 fast mode), the already-evaluated flag.
 * Analytics for unknown models stays in the hosts via `onUnknownModel`.
 *
 * @see https://platform.claude.com/docs/en/about-claude/pricing
 */

import {
  CLAUDE_3_5_HAIKU_CONFIG,
  CLAUDE_3_5_V2_SONNET_CONFIG,
  CLAUDE_3_7_SONNET_CONFIG,
  CLAUDE_HAIKU_4_5_CONFIG,
  CLAUDE_OPUS_4_1_CONFIG,
  CLAUDE_OPUS_4_5_CONFIG,
  CLAUDE_OPUS_4_6_CONFIG,
  CLAUDE_OPUS_4_CONFIG,
  CLAUDE_SONNET_4_5_CONFIG,
  CLAUDE_SONNET_4_6_CONFIG,
  CLAUDE_SONNET_4_CONFIG,
} from './catalog.js'
import { firstPartyNameToCanonical, type ModelShortName } from './shortName.js'

export type ModelCosts = {
  /** USD per million input tokens. */
  inputTokens: number
  /** USD per million output tokens. */
  outputTokens: number
  /** USD per million tokens written to the prompt cache. */
  promptCacheWriteTokens: number
  /** USD per million tokens read from the prompt cache. */
  promptCacheReadTokens: number
  /** USD per server-side web search request. */
  webSearchRequests: number
}

/** Structural subset of the Anthropic usage object needed to price a request. */
export interface ModelUsageTokens {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
  server_tool_use?: { web_search_requests?: number | null } | null
}

// Standard pricing tier for Sonnet models: $3 input / $15 output per Mtok
export const COST_TIER_3_15 = {
  inputTokens: 3,
  outputTokens: 15,
  promptCacheWriteTokens: 3.75,
  promptCacheReadTokens: 0.3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4/4.1: $15 input / $75 output per Mtok
export const COST_TIER_15_75 = {
  inputTokens: 15,
  outputTokens: 75,
  promptCacheWriteTokens: 18.75,
  promptCacheReadTokens: 1.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4.5: $5 input / $25 output per Mtok
export const COST_TIER_5_25 = {
  inputTokens: 5,
  outputTokens: 25,
  promptCacheWriteTokens: 6.25,
  promptCacheReadTokens: 0.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Fast mode pricing for Opus 4.6: $30 input / $150 output per Mtok
export const COST_TIER_30_150 = {
  inputTokens: 30,
  outputTokens: 150,
  promptCacheWriteTokens: 37.5,
  promptCacheReadTokens: 3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 3.5: $0.80 input / $4 output per Mtok
export const COST_HAIKU_35 = {
  inputTokens: 0.8,
  outputTokens: 4,
  promptCacheWriteTokens: 1,
  promptCacheReadTokens: 0.08,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 4.5: $1 input / $5 output per Mtok
export const COST_HAIKU_45 = {
  inputTokens: 1,
  outputTokens: 5,
  promptCacheWriteTokens: 1.25,
  promptCacheReadTokens: 0.1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

export const DEFAULT_UNKNOWN_MODEL_COST = COST_TIER_5_25

/**
 * CNY per USD. The LLM gateway bills in CNY while cost accounting (state,
 * telemetry, --max-budget-usd) stays in USD; hosts convert back at display
 * time with the same rate so gateway-priced models round-trip exactly.
 */
export const CNY_PER_USD = 6.8

/** Gateway list price, CNY per million tokens. */
export type GatewayModelPrice = {
  input: number
  output: number
}

// Cache pricing relative to the input price. The gateway does not publish
// per-model cache rates; these match Anthropic's ratios (read 0.1x, 5m write
// 1.25x), which new-api also uses by default for Claude.
export const GATEWAY_CACHE_READ_RATIO = 0.1
export const GATEWAY_CACHE_WRITE_RATIO = 1.25

// @[MODEL LAUNCH]: Add the new gateway model's price here when it launches.
// CNY per million tokens, verbatim from the LLM gateway's price table. This
// is the gateway's own list price, which is not always the vendor's public
// one — and it is what the gateway actually charges, so it takes precedence
// over MODEL_COSTS for cost accounting.
// Keys are bare model IDs (lowercase, no `[1m]` suffix).
export const GATEWAY_MODEL_PRICES_CNY: Record<string, GatewayModelPrice> = {
  'kimi-k3': { input: 20.4, output: 102 },
  'kimi-k2.7-code': { input: 6.46, output: 27.2 },
  'claude-opus-5.5': { input: 27.2, output: 136 },
  'claude-sonnet-5.5': { input: 13.6, output: 68 },
  'claude-haiku-5.5': { input: 0.68, output: 3.4 },
  'gemini-3.7-flash': { input: 2.55, output: 12.75 },
  // Published in CNY per Mtok on the LLM gateway (argon/carbon $2/$10, neon $3/$15).
  'gemini-4-argon': { input: 13.6, output: 68 },
  'gemini-4-neon': { input: 20.4, output: 102 },
  'gemini-4-carbon': { input: 13.6, output: 68 },
  'grok-4.7': { input: 13.6, output: 40.8 },
  'gpt-6-astra': { input: 68, output: 340 },
  'gpt-6-luna': { input: 0.68, output: 3.4 },
  'gpt-6-sol': { input: 13.6, output: 68 },
  'gpt-6.1-sol': { input: 13.6, output: 68 },
  'gpt-5.6-terra': { input: 13.6, output: 81.6 },
  'deepseek-v4-flash': { input: 1.904, output: 3.808 },
  'deepseek-v4.1-flash': { input: 1.904, output: 3.808 },
  'glm-5.2': { input: 9.52, output: 29.92 },
}

// Hosts may hand us either the raw gateway ID (`claude-opus-5.5[1m]`) or its
// canonicalized form (`claude-opus-5-5`), so match on a dot/suffix-insensitive key.
function gatewayPriceKey(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[(1|2)m\]$/i, '')
    .replace(/(\d+)\.(\d+)/g, '$1-$2')
}

const GATEWAY_PRICES_BY_KEY = new Map(
  Object.entries(GATEWAY_MODEL_PRICES_CNY).map(([id, price]) => [gatewayPriceKey(id), price]),
)

/** Gateway list price (CNY per Mtok) for a model, if the gateway prices it. */
export function getGatewayModelPrice(model: string): GatewayModelPrice | undefined {
  return GATEWAY_PRICES_BY_KEY.get(gatewayPriceKey(model))
}

function gatewayPriceToModelCosts(price: GatewayModelPrice): ModelCosts {
  const input = price.input / CNY_PER_USD
  return {
    inputTokens: input,
    outputTokens: price.output / CNY_PER_USD,
    promptCacheWriteTokens: input * GATEWAY_CACHE_WRITE_RATIO,
    promptCacheReadTokens: input * GATEWAY_CACHE_READ_RATIO,
    webSearchRequests: 0.01,
  }
}

function lookupModelCosts(model: string): ModelCosts | undefined {
  const gatewayPrice = getGatewayModelPrice(model)
  if (gatewayPrice) return gatewayPriceToModelCosts(gatewayPrice)
  return MODEL_COSTS[firstPartyNameToCanonical(model)]
}

/** Cost tier for Opus 4.6. `fastMode` must already be entitlement-gated. */
export function opus46CostTier(fastMode: boolean): ModelCosts {
  return fastMode ? COST_TIER_30_150 : COST_TIER_5_25
}

const OPUS_4_6_SHORT_NAME = firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)

// @[MODEL LAUNCH]: Add a pricing entry for the new model below.
// Costs from https://platform.claude.com/docs/en/about-claude/pricing
// Web search cost: $10 per 1000 requests = $0.01 per request
export const MODEL_COSTS: Record<ModelShortName, ModelCosts> = {
  [firstPartyNameToCanonical(CLAUDE_3_5_HAIKU_CONFIG.firstParty)]: COST_HAIKU_35,
  [firstPartyNameToCanonical(CLAUDE_HAIKU_4_5_CONFIG.firstParty)]: COST_HAIKU_45,
  [firstPartyNameToCanonical(CLAUDE_3_5_V2_SONNET_CONFIG.firstParty)]: COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_3_7_SONNET_CONFIG.firstParty)]: COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_CONFIG.firstParty)]: COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_5_CONFIG.firstParty)]: COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_6_CONFIG.firstParty)]: COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_CONFIG.firstParty)]: COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_1_CONFIG.firstParty)]: COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_5_CONFIG.firstParty)]: COST_TIER_5_25,
  [OPUS_4_6_SHORT_NAME]: COST_TIER_5_25,
}

export interface ModelCostLookupOptions {
  /** Opus 4.6 fast mode, already entitlement-gated by the host. */
  fastMode?: boolean
  /**
   * Model whose pricing to use when `model` is unknown — typically the host's
   * current main-loop model. Falls back to `DEFAULT_UNKNOWN_MODEL_COST`.
   */
  fallbackModel?: string
  /** Called when `model` has no pricing entry, for host-side analytics. */
  onUnknownModel?: (model: string, shortName: ModelShortName) => void
}

export function getModelCosts(model: string, options: ModelCostLookupOptions = {}): ModelCosts {
  const shortName = firstPartyNameToCanonical(model)

  if (shortName === OPUS_4_6_SHORT_NAME) {
    return opus46CostTier(options.fastMode === true)
  }

  const costs = lookupModelCosts(model)
  if (!costs) {
    options.onUnknownModel?.(model, shortName)
    const fallback = options.fallbackModel
      ? lookupModelCosts(options.fallbackModel)
      : undefined
    return fallback ?? DEFAULT_UNKNOWN_MODEL_COST
  }
  return costs
}

/** Price a usage object in USD. */
export function tokensToUSDCost(modelCosts: ModelCosts, usage: ModelUsageTokens): number {
  return (
    (usage.input_tokens / 1_000_000) * modelCosts.inputTokens +
    (usage.output_tokens / 1_000_000) * modelCosts.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) * modelCosts.promptCacheReadTokens +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) * modelCosts.promptCacheWriteTokens +
    (usage.server_tool_use?.web_search_requests ?? 0) * modelCosts.webSearchRequests
  )
}

/** Cost of one request in USD. Unknown models fall back per `options`. */
export function calculateUSDCost(
  model: string,
  usage: ModelUsageTokens,
  options: ModelCostLookupOptions = {},
): number {
  return tokensToUSDCost(getModelCosts(model, options), usage)
}

function formatPrice(price: number): string {
  // Format price: integers without decimals, others with 2 decimal places
  // e.g., 3 -> "$3", 0.8 -> "$0.80", 22.5 -> "$22.50"
  if (Number.isInteger(price)) {
    return `$${price}`
  }
  return `$${price.toFixed(2)}`
}

/** Format model costs for display, e.g. `$3/$15 per Mtok`. */
export function formatModelPricing(costs: ModelCosts): string {
  return `${formatPrice(costs.inputTokens)}/${formatPrice(costs.outputTokens)} per Mtok`
}

/** Pricing string for a model, or undefined when the model has no entry. */
export function getModelPricingString(model: string): string | undefined {
  const costs = MODEL_COSTS[firstPartyNameToCanonical(model)]
  return costs ? formatModelPricing(costs) : undefined
}
