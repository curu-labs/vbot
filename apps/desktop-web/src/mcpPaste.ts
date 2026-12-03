// Parse pasted MCP configuration (`mcpServers` from Claude Desktop / Cursor, `servers` from VS Code,
// single server objects, or raw `http(s)://` URLs) to pre-fill remote Streamable HTTP MCP connections.
// Ported from `bot-lite/web/src/mcpPaste.ts`.

export interface ParsedMcpEntry {
  name: string;
  url: string;
  headers: Record<string, string>;
}

export interface McpPasteResult {
  items: ParsedMcpEntry[];
  skipped: string[];
  error?: string;
}

export function toMcpSlug(raw: string): string {
  let s = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 32);
  s = s.replace(/-+$/, '');
  return s;
}

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return Boolean(x) && typeof x === 'object' && !Array.isArray(x);
}

export function parseMcpPaste(text: string): McpPasteResult {
  const t = text.trim();
  if (!t) return { items: [], skipped: [] };

  if (/^https?:\/\//i.test(t) && !/\s/.test(t)) {
    let host = 'mcp';
    try {
      host =
        new URL(t).hostname
          .split('.')
          .filter((p) => p !== 'www' && p !== 'mcp')[0] || 'mcp';
    } catch {
      // backend validates URL
    }
    return {
      items: [{ name: toMcpSlug(host) || 'mcp', url: t, headers: {} }],
      skipped: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch {
    return {
      items: [],
      skipped: [],
      error: '不是有效的 JSON，也不是以 http(s):// 开头的地址',
    };
  }

  if (!isPlainObject(parsed)) {
    return { items: [], skipped: [], error: '需要是 JSON 对象' };
  }

  let map: Record<string, unknown>;
  if (isPlainObject(parsed.mcpServers)) {
    map = parsed.mcpServers;
  } else if (isPlainObject(parsed.servers)) {
    map = parsed.servers;
  } else if (typeof parsed.url === 'string' || typeof parsed.command === 'string') {
    map = { [typeof parsed.name === 'string' ? parsed.name : 'mcp']: parsed };
  } else {
    map = parsed;
  }

  const items: ParsedMcpEntry[] = [];
  const skipped: string[] = [];
  for (const [k, v] of Object.entries(map)) {
    if (!isPlainObject(v)) continue;
    const url =
      typeof v.url === 'string'
        ? v.url
        : typeof v.serverUrl === 'string'
          ? v.serverUrl
          : '';
    if (!url) {
      skipped.push(
        typeof v.command === 'string'
          ? `${k}：本地命令（stdio）暂不支持云端托管，请使用远程 HTTP MCP`
          : `${k}：没有 url`,
      );
      continue;
    }
    const headers: Record<string, string> = {};
    if (isPlainObject(v.headers)) {
      for (const [hk, hv] of Object.entries(v.headers)) {
        if (typeof hv === 'string') headers[hk] = hv;
      }
    }
    items.push({ name: toMcpSlug(k) || 'mcp', url, headers });
  }

  if (!items.length && !skipped.length) {
    return { items, skipped, error: '没有找到可用的远程 MCP 服务配置' };
  }
  return { items, skipped };
}
