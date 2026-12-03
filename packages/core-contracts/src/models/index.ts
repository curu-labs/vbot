/**
 * Models module for VCoder Agent Core
 *
 * Single source of truth for the model layer — catalog, defaults, capabilities,
 * pricing and third-party fallback — shared by every host (CLI, VSCode
 * extension, desktop shell, server).
 *
 * Hosts must not redeclare any of this. Environment-dependent resolution
 * (Bedrock inference profiles, `/v1/models` capability probing, subscription
 * entitlements, analytics) stays in the host and layers on top of these pure
 * tables.
 */

export { formatModelDisplayName, formatModelCommitAttribution, MODEL_IDENTITY_GUIDANCE, type ModelIdentityOptions } from './identity.js'

export {
  CATALOG_PROVIDERS,
  type CatalogProvider,
  isCatalogProvider,
  catalogProviderFor,
  type ModelConfig,
  CLAUDE_3_5_HAIKU_CONFIG,
  CLAUDE_3_5_V2_SONNET_CONFIG,
  CLAUDE_3_7_SONNET_CONFIG,
  CLAUDE_HAIKU_4_5_CONFIG,
  CLAUDE_SONNET_4_CONFIG,
  CLAUDE_SONNET_4_5_CONFIG,
  CLAUDE_SONNET_4_6_CONFIG,
  CLAUDE_OPUS_4_CONFIG,
  CLAUDE_OPUS_4_1_CONFIG,
  CLAUDE_OPUS_4_5_CONFIG,
  CLAUDE_OPUS_4_6_CONFIG,
  ALL_MODEL_CONFIGS,
  type ModelKey,
  type CanonicalModelId,
  MODEL_KEYS,
  CANONICAL_MODEL_IDS,
  CANONICAL_ID_TO_KEY,
  type ModelStrings,
  builtinModelStrings,
} from './catalog.js'

export {
  type ModelShortName,
  type ModelName,
  firstPartyNameToCanonical,
} from './shortName.js'

export {
  resolveSubagentModelSelection,
} from './subagent.js'

export {
  DEFAULT_MODEL,
  isRemovedModelShorthand,
  assertConcreteModelId,
} from './defaults.js'

export {
  MODEL_CAPABILITY_KEYS,
  type ModelCapabilityKey,
  type CapabilityProvider,
  capabilityProviderFor,
  modelSupportsThinking,
  modelSupportsAdaptiveThinking,
} from './capabilities.js'

export {
  type ModelCosts,
  type ModelUsageTokens,
  COST_TIER_3_15,
  COST_TIER_15_75,
  COST_TIER_5_25,
  COST_TIER_30_150,
  COST_HAIKU_35,
  COST_HAIKU_45,
  DEFAULT_UNKNOWN_MODEL_COST,
  CNY_PER_USD,
  type GatewayModelPrice,
  GATEWAY_CACHE_READ_RATIO,
  GATEWAY_CACHE_WRITE_RATIO,
  GATEWAY_MODEL_PRICES_CNY,
  getGatewayModelPrice,
  opus46CostTier,
  MODEL_COSTS,
  type ModelCostLookupOptions,
  getModelCosts,
  tokensToUSDCost,
  calculateUSDCost,
  formatModelPricing,
  getModelPricingString,
} from './cost.js'

export {
  type ModelAllowlistOptions,
  isModelAllowedBy,
  firstAllowedModel,
} from './allowlist.js'

export { get3PFallbackModelKey } from './fallback.js'

export {
  type IntelligenceTier,
  MODEL_INTELLIGENCE_TIERS,
  getIntelligenceTierForModel,
  getModelPriceLabel,
  formatContextWindowBadge,
  modelHasLongContextTier,
  getLongContextWindowForModel,
} from './pickerMetadata.js'

export {
  MODEL_ROLES,
  type ModelRole,
  type ModelRoleConfigInput,
  type ModelRolesInput,
  RUNTIME_ROLES,
  isModelRole,
} from './roles.js'

export { getModelOutputTokenLimits, resolveOutputTokenBudget, nextOutputTokenBudget, type OutputTokenPolicy, MAX_OUTPUT_TOKENS_DEFAULT, MAX_OUTPUT_TOKENS_UPPER_LIMIT } from './outputTokens.js'
