import { firstPartyNameToCanonical } from './shortName.js'

export const MAX_OUTPUT_TOKENS_DEFAULT = 32_000
export const MAX_OUTPUT_TOKENS_UPPER_LIMIT = 64_000
export type OutputEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export interface OutputTokenPolicy {
  default: number
  /** Effective request ceiling, potentially lower than the model capability. */
  upperLimit: number
  modelMaxOutputTokens?: number
  effectiveEffort: OutputEffort
  limitSource: 'model' | 'transport' | 'conservative'
}

/**
 * Coding-agent starting budgets, not per-effort vendor guarantees (2026-11-10).
 * Sources: OpenAI model/reasoning docs; Claude effort docs; Kimi API FAQ;
 * DeepSeek thinking/pricing docs; Google Gemini 4 model documentation.
 * Grok's output ceiling is unverified: retain 64k until a host declares one.
 */
export function getModelOutputTokenLimits(model: string, requestedEffort?: string): OutputTokenPolicy {
  const m = firstPartyNameToCanonical(model.replace(/\[(1|2)m\]$/i, ''))
  const valid = ['low', 'medium', 'high', 'xhigh', 'max'].includes(requestedEffort ?? '')
  let effort = (valid ? requestedEffort : 'medium') as OutputEffort
  let budgets = [32_000, 32_000, 64_000, 128_000, 128_000]
  let upperLimit = 128_000
  let modelMaxOutputTokens: number | undefined = 128_000
  let limitSource: OutputTokenPolicy['limitSource'] = 'model'
  if (/^gpt-6(?:\.1)?-(astra|sol|luna)$/.test(m)) {
    // Use a conservative high budget for Astra when no level is specified.
    if (!valid && m === 'gpt-6-astra') effort = 'high'
  } else if (m === 'claude-opus-5-5') {
    budgets = [32_000, 64_000, 64_000, 128_000, 128_000]
  } else if (m === 'claude-sonnet-5-5') {
    if (!valid) effort = 'high'
    // Anthropic explicitly recommends 128k for Sonnet 5.5 agentic coding.
    budgets = [128_000, 128_000, 128_000, 128_000, 128_000]
  } else if (m === 'claude-haiku-5-5') {
    budgets = [32_000, 32_000, 64_000, 64_000, 128_000]
  } else if (m === 'kimi-k3' || m === 'k3' || m === 'k3-256k') {
    if (!valid) effort = 'high'
    if (effort === 'medium') effort = 'low'
    if (effort === 'xhigh') effort = 'high'
    budgets = [32_000, 32_000, 64_000, 64_000, 131_072]
    upperLimit = 131_072
    // Kimi's capacity is shared with input, not a fixed output capability.
    modelMaxOutputTokens = undefined
    limitSource = 'conservative'
  } else if (/^deepseek-(v4(?:\.1)?-(flash|pro)(?:-\d+)?|flash)$/.test(m)) {
    if (!valid || effort === 'medium' || effort === 'xhigh') effort = 'high'
    budgets = [32_000, 64_000, 64_000, 64_000, 128_000]
    // Keep the application ceiling at 128k, below the published 384K maximum.
    modelMaxOutputTokens = undefined
    limitSource = 'conservative'
  } else if (m === 'gemini-4-argon' || m === 'gemini-4-neon' || m === 'gemini-4-carbon') {
    if (m === 'gemini-4-neon') {
      if (!valid) effort = 'high'
      if (effort === 'max') effort = 'xhigh'
    } else if (effort === 'xhigh' || effort === 'max') {
      effort = 'high'
    }
    budgets = [32_000, 32_000, 65_536, 65_536, 65_536]
    upperLimit = 65_536 // foreground streaming segment; long decodes need continuation
    modelMaxOutputTokens = undefined
    limitSource = 'transport'
  } else if (m === 'grok-4.7') {
    if (!valid) effort = 'high'
    if (effort === 'max') effort = 'xhigh'
    budgets = [32_000, 64_000, 64_000, 128_000, 128_000]
    upperLimit = 64_000
    modelMaxOutputTokens = undefined
    limitSource = 'conservative'
  } else if (m === 'glm-5.2') {
    budgets = [32_000, 32_000, 64_000, 64_000, 65_536]
  } else if (m === 'claude-opus-4-6' || m === 'claude-sonnet-4-6') {
    budgets = Array(5).fill(m === 'claude-opus-4-6' ? 64_000 : 32_000)
  } else {
    budgets = Array(5).fill(MAX_OUTPUT_TOKENS_DEFAULT)
    upperLimit = MAX_OUTPUT_TOKENS_UPPER_LIMIT
    modelMaxOutputTokens = undefined
    limitSource = 'conservative'
  }
  const index = ['low', 'medium', 'high', 'xhigh', 'max'].indexOf(effort)
  return { default: Math.min(budgets[index]!, upperLimit), upperLimit, modelMaxOutputTokens, effectiveEffort: effort, limitSource }
}

/** Explicit host/provider bounds and remaining context always win. */
export function resolveOutputTokenBudget(policy: OutputTokenPolicy, options: {
  requested?: number
  providerLimit?: number
  remainingContext?: number
} = {}): number {
  const positive = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0
  const ceiling = Math.min(policy.upperLimit,
    positive(options.providerLimit) ? options.providerLimit : Infinity,
    options.remainingContext !== undefined && Number.isFinite(options.remainingContext) ? Math.max(1, options.remainingContext) : Infinity)
  return Math.max(1, Math.floor(Math.min(positive(options.requested) ? options.requested : policy.default, ceiling)))
}

/** Retry only when a larger budget is available; never exceed an explicit cap. */
export function nextOutputTokenBudget(current: number, upperLimit: number): number | undefined {
  if (!Number.isFinite(current) || current <= 0 || current >= upperLimit) return undefined
  return Math.min(upperLimit, Math.max(64_000, Math.ceil(current * 2)))
}

/** Minimum useful room before starting normal generation; not a summary reserve. */
export const MIN_GENERATION_OUTPUT_TOKENS = 16_384;
export const GENERATION_CONTEXT_MARGIN = 1_024;

export function minimumGenerationOutputTokens(desired: number): number {
  const configured = Number(process.env.VCODER_MIN_OUTPUT_TOKENS);
  const minimum = Number.isSafeInteger(configured) && configured > 0 ? configured : MIN_GENERATION_OUTPUT_TOKENS;
  return Math.min(desired, minimum);
}
