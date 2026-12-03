import { isMcpToolName, mcpInfoFromString } from '../permissions/mcp.js';

export type SearchableToolName = {
  parts: string[];
  full: string;
  isMcp: boolean;
};

function splitSearchParts(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .toLowerCase()
    .split('__')
    .flatMap(part => part.split('_'))
    .filter(Boolean);
}

/**
 * Parse a model-facing tool name into search terms. This preserves the CLI
 * ToolSearch semantics for MCP names and regular CamelCase tool names.
 */
export function parseSearchableToolName(name: string): SearchableToolName {
  if (isMcpToolName(name)) {
    const info = mcpInfoFromString(name);
    const withoutPrefix = name.replace(/^mcp__?/, '').toLowerCase();
    const parts = info
      ? [...splitSearchParts(info.serverName), ...splitSearchParts(info.toolName)]
      : splitSearchParts(withoutPrefix);
    return {
      parts,
      full: withoutPrefix.replace(/__/g, ' ').replace(/_/g, ' '),
      isMcp: true,
    };
  }

  const parts = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return {
    parts,
    full: parts.join(' '),
    isMcp: false,
  };
}
