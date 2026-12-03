import {
  AGENT_TOOL_NAME,
  LEGACY_AGENT_TOOL_NAME,
} from '../tools/names.js';

/**
 * SDK compatibility mapping for tool names emitted in public stream events.
 *
 * The canonical runtime name is Agent, but SDK init/result events still emit
 * the legacy Task name until SDK consumers have migrated.
 */
export function sdkCompatToolName(name: string): string {
  return name === AGENT_TOOL_NAME ? LEGACY_AGENT_TOOL_NAME : name;
}
