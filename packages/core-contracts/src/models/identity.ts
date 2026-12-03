/** Display identity is derived from the selected ID, never from a release-era catalog. */
export interface ModelIdentityOptions {
  contextWindow?: number
}

export const MODEL_IDENTITY_GUIDANCE = 'When asked which model you are, use the current model ID and context tier above. Do not infer your identity from training knowledge, earlier messages, or Git history.'

export function formatModelDisplayName(model: string, options: ModelIdentityOptions = {}): string {
  const id = model.trim()
  const suffix = id.match(/\[(\d+)m\]$/i)?.[1]
  const base = id.replace(/\[\d+m\]$/i, '')
  // Accept dated Anthropic IDs and provider decorations without guessing custom deployment names.
  const providerId = base.match(/^(?:[\w-]+\.)?anthropic\.(claude-.+)$/i)?.[1] ?? base
  const modern = providerId.replace(/@\d{8}$/, '').replace(/-v\d+(?::\d+)?$/i, '').replace(/-\d{8}$/, '')
  const match = modern.match(/^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d{1,2}))?$/i)
  const legacy = modern.match(/^claude-(\d+)-(\d+)-(opus|sonnet|haiku)$/i)
  let name = base
  const title = (value: string) => value[0]!.toUpperCase() + value.slice(1).toLowerCase()
  if (match) {
    name = `Claude ${title(match[1]!)} ${match[2]}${match[3] ? `.${match[3]}` : ''}`
  } else if (legacy) {
    name = `Claude ${title(legacy[3]!)} ${legacy[1]}.${legacy[2]}`
  }
  const tier = suffix ?? (options.contextWindow && options.contextWindow >= 1_000_000 ? '1' : undefined)
  return tier ? `${name} [${tier}m]` : name
}

export function formatModelCommitAttribution(model: string, options: ModelIdentityOptions = {}): string {
  // A provider-controlled ID must not inject additional commit trailers.
  const name = formatModelDisplayName(model, options).replace(/[\r\n<>]/g, ' ')
  return `Co-Authored-By: ${name} <noreply@users.noreply.github.com>`
}
