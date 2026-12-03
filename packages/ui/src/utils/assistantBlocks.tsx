/**
 * assistantBlocks —— `MessageStream/AssistantMessage` 的助手消息内容块与工具调用编排原语。
 */
import type { ReactNode } from 'react';
import type { ChatMessage, ContentBlock, ToolCall } from '../types';
import { ToolLine, ToolsGroup } from '../chat/tool';
import {
  AgentCard,
  AgentsBatchGroup,
  BackgroundAgentLine,
  isBackgroundAgentCall,
  type AgentRunInfo,
} from '../chat/tool/AgentCard';
import { AGENT_TOOL_NAMES } from './matchAgentRuns';

const HIDDEN_TOOL_NAMES = new Set(['Agent', 'Task', 'TaskOutput', 'TodoWrite']);
const PLAN_TOOL_NAME = 'ExitPlanMode';
const EMPTY_TOOLS: ToolCall[] = [];

/** 计划决议后的归档摘要行（plan-archived）：决议即运行/失败。 */
export function PlanArchivedLine({ tool }: { tool: ToolCall }) {
  const accepted = tool.status === 'running';
  const meta = (tool.confirmationData as { planMeta?: string } | undefined)?.planMeta ?? '';
  return (
    <div
      data-slot="plan-archived"
      data-status={accepted ? 'accepted' : 'rejected'}
      className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground"
    >
      <span
        data-slot="plan-archived-icon"
        className={accepted ? 'text-success' : 'text-destructive'}
      >
        {accepted ? '✓' : '✗'}
      </span>
      {accepted ? 'Plan accepted' : 'Plan rejected'}
      {meta ? ` · ${meta}` : ''}
    </div>
  );
}

/**
 * - ≥3 个连续普通工具调用进入稳定折叠组；
 * - ≥2 个连续前台子代理进入并发子代理聚合组（AgentsBatchGroup），单个则直接渲染单行 AgentCard；
 * - 后台子代理渲染单行锚点 BackgroundAgentLine。
 */
export function renderAssistantTools(
  tools: ToolCall[],
  agentRunByToolId: Map<string, AgentRunInfo>,
  childToolCalls: Map<string, ToolCall[]>,
): ReactNode {
  const planTools = tools.filter(
    (t) =>
      t.name === PLAN_TOOL_NAME &&
      !t.confirmationType &&
      (t.status === 'running' || t.status === 'failed'),
  );
  const parts: ReactNode[] = [
    ...planTools.map((t) => <PlanArchivedLine key={t.id} tool={t} />),
  ];
  let pendingTools: ToolCall[] = [];
  let pendingAgents: Array<{ run: AgentRunInfo; tools: ToolCall[] }> = [];

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    const grouped = pendingTools.length >= 3;
    parts.push(
      grouped ? (
        <ToolsGroup key={`g-${pendingTools[0].id}`} tools={pendingTools} />
      ) : (
        pendingTools.map((t) => (
          <ToolLine key={t.id} tool={t} defaultOpen={t.open} />
        ))
      ),
    );
    pendingTools = [];
  };

  const flushAgents = () => {
    if (pendingAgents.length === 0) return;
    if (pendingAgents.length >= 2) {
      parts.push(
        <AgentsBatchGroup
          key={`ab-${pendingAgents[0].run.id}`}
          items={pendingAgents}
        />,
      );
    } else {
      const only = pendingAgents[0];
      parts.push(<AgentCard key={only.run.id} run={only.run} tools={only.tools} />);
    }
    pendingAgents = [];
  };

  for (const t of tools) {
    if (AGENT_TOOL_NAMES.has(t.name)) {
      flushTools();
      const run = agentRunByToolId.get(t.id);
      if (isBackgroundAgentCall(t)) {
        flushAgents();
        const count = run ? (childToolCalls.get(run.id)?.length ?? 0) : 0;
        parts.push(<BackgroundAgentLine key={t.id} tool={t} run={run} toolCount={count} />);
      } else if (run) {
        pendingAgents.push({
          run,
          tools: childToolCalls.get(run.id) ?? EMPTY_TOOLS,
        });
      }
      continue;
    }
    if (HIDDEN_TOOL_NAMES.has(t.name) || t.name === PLAN_TOOL_NAME) continue;
    flushAgents();
    pendingTools.push(t);
  }
  flushTools();
  flushAgents();
  return parts.length > 0 ? <>{parts}</> : null;
}

/** 无 contentBlocks 的旧消息回退为 thought → content → tools 顺序。 */
export function legacyBlocks(msg: ChatMessage): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (msg.thought) {
    blocks.push({
      type: 'thought',
      content: msg.thought,
      isComplete: msg.thoughtIsComplete ?? true,
    });
  }
  if (msg.content) {
    blocks.push({ type: 'text', content: msg.content });
  }
  const ownToolIds = (msg.toolCalls ?? [])
    .filter((t) => !t.parentToolUseId)
    .map((t) => t.id);
  if (ownToolIds.length > 0) {
    blocks.push({ type: 'tools', toolCallIds: ownToolIds });
  }
  return blocks;
}
