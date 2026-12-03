import { assertConcreteModelId } from './defaults.js'

/**
 * Resolve an agent model selection. Omitted values and `inherit` reuse the
 * parent; every other value is already a concrete provider model ID.
 */
export function resolveSubagentModelSelection(
  requestedModel: string | undefined,
  parentModel: string,
): string {
  const model = requestedModel?.trim()
  if (!model || model.toLowerCase() === 'inherit') return parentModel
  assertConcreteModelId(model, 'agent model')
  return model
}
