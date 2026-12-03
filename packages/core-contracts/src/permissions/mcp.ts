const CLAUDEAI_SERVER_PREFIX = 'claude.ai '

export type McpToolInfo = {
  serverName: string
  toolName: string | undefined
}

export type McpToolDetails = {
  serverName: string
  mcpToolName: string
}

export function normalizeNameForMCP(name: string): string {
  let normalized = name.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (name.startsWith(CLAUDEAI_SERVER_PREFIX)) {
    normalized = normalized.replace(/_+/g, '_').replace(/^_|_$/g, '')
  }
  return normalized
}

export function mcpInfoFromString(toolString: string): McpToolInfo | null {
  const parts = toolString.split('__')
  const [mcpPart, serverName, ...toolNameParts] = parts
  if (mcpPart !== 'mcp' || !serverName) return null
  return {
    serverName,
    toolName: toolNameParts.length > 0 ? toolNameParts.join('__') : undefined,
  }
}

export function isMcpToolName(toolName: string): boolean {
  const lower = toolName.toLowerCase()
  return lower.startsWith('mcp__') || lower.startsWith('mcp_')
}

export function mcpToolDetailsFromString(
  toolString: string,
): McpToolDetails | undefined {
  const info = mcpInfoFromString(toolString)
  if (!info?.toolName) return undefined
  return {
    serverName: info.serverName,
    mcpToolName: info.toolName,
  }
}

export function getMcpPrefix(serverName: string): string {
  return `mcp__${normalizeNameForMCP(serverName)}__`
}

export function buildMcpToolName(serverName: string, toolName: string): string {
  return `${getMcpPrefix(serverName)}${normalizeNameForMCP(toolName)}`
}

export function getToolNameForPermissionCheck(tool: {
  name: string
  mcpInfo?: { serverName: string; toolName: string }
}): string {
  return tool.mcpInfo
    ? buildMcpToolName(tool.mcpInfo.serverName, tool.mcpInfo.toolName)
    : tool.name
}

export function getMcpDisplayName(
  fullName: string,
  serverName: string,
): string {
  const prefix = `mcp__${normalizeNameForMCP(serverName)}__`
  return fullName.replace(prefix, '')
}

export function extractMcpToolDisplayName(userFacingName: string): string {
  const withoutSuffix = userFacingName.replace(/\s*\(MCP\)\s*$/, '').trim()
  const dashIndex = withoutSuffix.indexOf(' - ')
  if (dashIndex !== -1) {
    return withoutSuffix.substring(dashIndex + 3).trim()
  }
  return withoutSuffix
}
