/**
 * Model layer vocabulary for hosts and UI.
 *
 * Thin re-export of `@vcoder/agent-core/models` — the single source of truth
 * for concrete defaults, capabilities and pricing. WebView code should import from here
 * (via `@vcoder/shared`) rather than declaring its own model lists; host
 * processes may import the agent-core subpath directly.
 *
 */

export {
    DEFAULT_MODEL,
    firstPartyNameToCanonical,
    type ModelShortName,
    type CapabilityProvider,
    capabilityProviderFor,
    modelSupportsThinking,
    modelSupportsAdaptiveThinking,
    type ModelCosts,
    type ModelUsageTokens,
    getModelCosts,
    calculateUSDCost,
    formatModelPricing,
    getModelPricingString,
} from '@vcoder/agent-core/models';
