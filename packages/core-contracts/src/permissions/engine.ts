/**
 * Permission Engine - Core decision logic
 */

import { isMcpToolName } from './mcp.js';
import { assessBashRisk, getBashRiskReasons } from './bashRisk.js';

export interface PermissionRequestContext {
  toolCallId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  workingDirectory: string;
}

export interface PermissionRequestResult {
  id: string;
  type: 'plan' | 'bash' | 'file_write' | 'file_delete' | 'mcp' | 'dangerous';
  toolCallId: string;
  summary: string;
  details: {
    filePath?: string;
    command?: string;
    riskLevel?: 'low' | 'medium' | 'high';
    riskReasons?: string[];
    tasks?: unknown[];
    planSummary?: string;
  };
}

export function buildPermissionRequest(ctx: PermissionRequestContext): PermissionRequestResult {
  const { toolCallId, toolName, toolInput } = ctx;
  const lower = toolName.toLowerCase();

  if (lower === 'exitplanmode' || lower === 'enterplanmode') {
    return {
      id: `confirm-${toolCallId}-${Date.now()}`,
      type: 'plan',
      toolCallId,
      summary: lower === 'enterplanmode' ? 'Enter plan mode' : 'Exit plan mode',
      details: {
        tasks: Array.isArray(toolInput.tasks) ? toolInput.tasks : undefined,
        planSummary: typeof toolInput.plan === 'string' ? toolInput.plan : undefined,
      },
    };
  }

  if (lower === 'bash' || lower.includes('bash')) {
    const command =
      (typeof toolInput.command === 'string' && toolInput.command) ||
      (typeof toolInput.cmd === 'string' && toolInput.cmd) ||
      '';
    return {
      id: `confirm-${toolCallId}-${Date.now()}`,
      type: 'bash',
      toolCallId,
      summary: `Execute: ${command.slice(0, 60)}${command.length > 60 ? '...' : ''}`,
      details: {
        command,
        riskLevel: assessBashRisk(command),
        riskReasons: getBashRiskReasons(command),
      },
    };
  }

  if (lower === 'write' || lower === 'edit' || lower.includes('write') || lower.includes('edit')) {
    const filePath =
      (typeof toolInput.file_path === 'string' && toolInput.file_path) ||
      (typeof toolInput.path === 'string' && toolInput.path) ||
      '';
    return {
      id: `confirm-${toolCallId}-${Date.now()}`,
      type: 'file_write',
      toolCallId,
      summary: filePath ? `Write: ${filePath}` : 'Write file',
      details: { filePath, riskLevel: 'medium' },
    };
  }

  if (lower.includes('delete') || lower.includes('remove')) {
    const filePath =
      (typeof toolInput.file_path === 'string' && toolInput.file_path) ||
      (typeof toolInput.path === 'string' && toolInput.path) ||
      '';
    return {
      id: `confirm-${toolCallId}-${Date.now()}`,
      type: 'file_delete',
      toolCallId,
      summary: filePath ? `Delete: ${filePath}` : 'Delete file',
      details: { filePath, riskLevel: 'high' },
    };
  }

  if (isMcpToolName(toolName)) {
    return {
      id: `confirm-${toolCallId}-${Date.now()}`,
      type: 'mcp',
      toolCallId,
      summary: `MCP: ${toolName}`,
      details: { riskLevel: 'medium' },
    };
  }

  return {
    id: `confirm-${toolCallId}-${Date.now()}`,
    type: 'dangerous',
    toolCallId,
    summary: `Tool: ${toolName}`,
    details: { riskLevel: 'medium' },
  };
}

export function detectPermissionRequest(
  result: unknown,
  toolName?: string,
): { type: string; summary: string; details: Record<string, unknown> } | null {
  let text: string;
  if (typeof result === 'string') {
    text = result;
  } else if (result && typeof result === 'object') {
    try {
      text = JSON.stringify(result);
    } catch {
      return null;
    }
  } else {
    return null;
  }

  const writeMatch = text.match(/requested permissions? to write to ([^\n,]+)/i);
  if (writeMatch) {
    return {
      type: 'file_write',
      summary: `Write: ${writeMatch[1].trim().replace(/['"]/g, '')}`,
      details: { filePath: writeMatch[1].trim().replace(/['"]/g, ''), riskLevel: 'medium' },
    };
  }

  const deleteMatch = text.match(/requested permissions? to delete ([^\n,]+)/i);
  if (deleteMatch) {
    return {
      type: 'file_delete',
      summary: `Delete: ${deleteMatch[1].trim().replace(/['"]/g, '')}`,
      details: { filePath: deleteMatch[1].trim().replace(/['"]/g, ''), riskLevel: 'high' },
    };
  }

  const bashMatch = text.match(/requested permissions? to run:?\s*([^\n]+)/i);
  if (bashMatch) {
    const cmd = bashMatch[1].trim();
    return {
      type: 'bash',
      summary: `Execute: ${cmd.slice(0, 50)}`,
      details: { command: cmd, riskLevel: assessBashRisk(cmd), riskReasons: getBashRiskReasons(cmd) },
    };
  }

  if (text.includes("haven't granted") || text.includes('permission denied')) {
    return {
      type: inferPermissionType(toolName),
      summary: 'Permission required',
      details: { riskLevel: 'medium' },
    };
  }

  return null;
}

export function inferPermissionType(toolName?: string): string {
  if (!toolName) return 'dangerous';
  const n = toolName.toLowerCase();
  if (n === 'bash' || n.includes('bash')) return 'bash';
  if (n === 'write' || n.includes('write') || n.includes('edit')) return 'file_write';
  if (n.includes('delete') || n.includes('remove')) return 'file_delete';
  if (isMcpToolName(toolName)) return 'mcp';
  return 'dangerous';
}

/**
 * Bash risk assessment delegates to the shared classifier in ./bashRisk so the
 * permission prompt, the server's risk policy and the WebView cannot disagree
 * about the same command. This module used to carry its own coarser copy.
 */
export { assessBashRisk, getBashRiskReasons };

export const PermissionEngineCore = {
  buildPermissionRequest,
  detectPermissionRequest,
  inferPermissionType,
  assessBashRisk,
  getBashRiskReasons,
};
