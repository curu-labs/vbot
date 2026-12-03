import type { ChatMessage, ToolCall } from '../types';
import type { AgentRunInfo } from '../chat/tool/AgentCard';

/** Agent/Task 工具调用由 AgentCard 在其位置内联表达。 */
export const AGENT_TOOL_NAMES = new Set(['Agent', 'Task']);

/**
 * 把 Agent/Task 工具调用与 subagentRuns 配对（toolCallId → run）。按可靠程度依次：
 * 1) 显式绑定：run.toolUseId 等于父级 Agent tool_use id（服务端随 subagent_run 发出）；
 * 2) 结果认领：已完成 Agent 工具的结果文本含 `agentId: <run.id>`
 *    （agent-core/src/tools/cliParity.ts 生成），按 id 认领；
 * 3) 位置匹配：仅兜底不带 toolUseId 的旧事件。同一轮的 Agent 调用会并发执行、
 *    审批可乱序完成，run 事件顺序不再等于调用顺序，所以带 toolUseId 的 run 不参与。
 *
 * 已有结果的 Agent 工具调用不参与位置匹配：从历史恢复的会话里，旧调用有结果却
 * 没有对应 run（历史不重建 subagentRuns）。若让它们参与位置匹配，新启动的 run
 * 会被配到最早的旧调用上，卡片画在屏幕外，直到新调用结束、精确匹配生效才出现。
 *
 * 未被任何工具调用认领、但仍在运行的 run 由调用方尾部兜底块渲染。
 */
export function matchAgentRuns(messages: ChatMessage[], subagentRuns: AgentRunInfo[]): Map<string, AgentRunInfo> {
  const agentTools: ToolCall[] = [];
  for (const msg of messages) {
    if (msg.role !== 'assistant') continue;
    for (const tc of msg.toolCalls ?? []) {
      if (!tc.parentToolUseId && AGENT_TOOL_NAMES.has(tc.name)) agentTools.push(tc);
    }
  }
  const byToolId = new Map<string, AgentRunInfo>();
  const claimed = new Set<string>();
  const claim = (tc: ToolCall, run: AgentRunInfo) => {
    byToolId.set(tc.id, run);
    claimed.add(run.id);
  };

  const runByToolUse = new Map<string, AgentRunInfo>();
  for (const run of subagentRuns) if (run.toolUseId) runByToolUse.set(run.toolUseId, run);
  for (const tc of agentTools) {
    const run = runByToolUse.get(tc.id);
    if (run && !claimed.has(run.id)) claim(tc, run);
  }

  for (const tc of agentTools) {
    if (byToolId.has(tc.id) || typeof tc.result !== 'string') continue;
    const id = /agentId:\s*(\S+)/.exec(tc.result)?.[1];
    const run = id ? subagentRuns.find((r) => r.id === id && !claimed.has(r.id)) : undefined;
    if (run) claim(tc, run);
  }

  const remaining = subagentRuns.filter((r) => !claimed.has(r.id) && !r.toolUseId);
  let next = 0;
  for (const tc of agentTools) {
    if (byToolId.has(tc.id) || tc.result !== undefined) continue;
    const run = remaining[next++];
    if (!run) break;
    claim(tc, run);
  }
  return byToolId;
}
