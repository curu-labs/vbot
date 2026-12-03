/**
 * workflowProjection —— 将底层协议块（`thought` / `tools` / `text`）投影为用户视角的工作流视图项。
 *
 * 核心原则（保持 store 事实层 `msg.contentBlocks` 不变，仅在 UI 渲染层做 O(N) 纯函数派生）：
 * 1. 跨思考归并：连续的 `thought` 与 `tools` 块归入同一个 `ProcessSegment`，不再被短思考打断；
 * 2. 仅对客边界切段：只有遇到非空对客正文（`text`）、需人工审批的阻塞工具（`awaiting_confirmation`）、
 *    后台子代理锚点或会话中断（`session_status`）时才切分段落；
 * 3. 自愈探测降噪：后续已有新步骤或结论继续推进的失败工具标记为 `isSupersededFailure`，不再渲染刺眼红字。
 */
import type { ContentBlock, ToolCall } from '../types';
import { isBackgroundAgentCall, type AgentRunInfo } from '../chat/tool/AgentCard';
import { AGENT_TOOL_NAMES } from './matchAgentRuns';

const HIDDEN_TOOL_NAMES = new Set(['TaskOutput', 'TodoWrite']);
const PLAN_TOOL_NAME = 'ExitPlanMode';

const EXPLORE_TOOL_NAMES = new Set(['read', 'glob', 'grep', 'search', 'find', 'ls', 'list', 'stat']);
const SHELL_TOOL_NAMES = new Set(['bash', 'shell', 'terminal', 'powershell']);
const EDIT_TOOL_NAMES = new Set(['edit', 'write', 'multiedit', 'patch', 'apply', 'notebookedit']);

const EMPTY_TOOLS: ToolCall[] = [];

/** 流式执行态下尾部活跃视窗默认露出的最近步骤数 */
export const LIVE_TAIL_COUNT = 2;

/** 无对客正文紧随时，触发过程段聚合折叠的最小步骤数 */
export const PROCESS_GROUP_MIN_STEPS = 3;

/** 展开态时间线超过此步数时，折叠中间探测步骤为 +N 按钮 */
export const PROCESS_OVERFLOW_THRESHOLD = 10;

export type ProcessEntry =
  | {
      kind: 'thought';
      key: string;
      content: string;
      isComplete?: boolean;
      seconds?: number;
      tokens?: string;
    }
  | {
      kind: 'tool';
      key: string;
      tool: ToolCall;
      /** 后续已有新步骤或最终正文继续推进，且整条消息未报错中止 */
      isSupersededFailure: boolean;
    }
  | {
      kind: 'agents';
      key: string;
      items: Array<{ run: AgentRunInfo; tools: ToolCall[] }>;
    };

export interface ProcessSegmentStats {
  thoughtSteps: number;
  toolSteps: number;
  totalSteps: number;
  completedSteps: number;
  totalSeconds: number;
  agentRuns: AgentRunInfo[];
  childToolsCount: number;
  nonAgentSteps: number;
  readCount: number;
  commandCount: number;
  editCount: number;
}

export interface ProcessSegmentItem {
  kind: 'process';
  key: string;
  entries: ProcessEntry[];
  /** 当前过程段是否仍处于流式活跃中（含工具运行中，或属于未完成消息的尾段） */
  isActive: boolean;
  /** 该过程段之后是否紧跟了对客正文（用于将短前置思考/工具也收拢到结论上方） */
  followedByText: boolean;
  /** 是否应包裹进可折叠过程容器（否则作为轻量单行直接内联展示） */
  shouldGroup: boolean;
  stats: ProcessSegmentStats;
}

export type WorkflowItem =
  | ProcessSegmentItem
  | { kind: 'text'; key: string; blockIndex: number; content: string; isComplete: boolean }
  | { kind: 'plan_archived'; key: string; tool: ToolCall }
  | { kind: 'background_agent'; key: string; tool: ToolCall; run?: AgentRunInfo; toolCount: number }
  | { kind: 'surfaced_tool'; key: string; tool: ToolCall }
  | { kind: 'session_status'; key: string; status: string };

export function isProcessEntryActive(entry: ProcessEntry): boolean {
  if (entry.kind === 'thought') return entry.isComplete === false;
  if (entry.kind === 'tool') {
    return (
      entry.tool.status === 'running' ||
      entry.tool.status === 'pending' ||
      entry.tool.status === 'awaiting_confirmation'
    );
  }
  return entry.items.some((item) => item.run.status === 'running');
}

function computeSegmentStats(
  entries: ProcessEntry[],
  childToolCalls: Map<string, ToolCall[]>,
): ProcessSegmentStats {
  let thoughtSteps = 0;
  let toolSteps = 0;
  let completedSteps = 0;
  let totalSeconds = 0;
  let readCount = 0;
  let commandCount = 0;
  let editCount = 0;
  const agentRuns: AgentRunInfo[] = [];

  for (const entry of entries) {
    if (entry.kind === 'thought') {
      if (entry.content.trim() || entry.isComplete === false) {
        thoughtSteps += 1;
        if (entry.isComplete !== false) completedSteps += 1;
      }
      if (typeof entry.seconds === 'number' && entry.seconds > 0) {
        totalSeconds += entry.seconds;
      }
    } else if (entry.kind === 'tool') {
      toolSteps += 1;
      const st = entry.tool.status;
      if (st === 'completed' || st === 'failed') completedSteps += 1;
      const lower = entry.tool.name.toLowerCase();
      if (EXPLORE_TOOL_NAMES.has(lower)) readCount += 1;
      else if (SHELL_TOOL_NAMES.has(lower)) commandCount += 1;
      else if (EDIT_TOOL_NAMES.has(lower)) editCount += 1;
    } else if (entry.kind === 'agents') {
      toolSteps += entry.items.length;
      for (const item of entry.items) {
        agentRuns.push(item.run);
        if (item.run.status !== 'running') completedSteps += 1;
      }
    }
  }

  const childToolsCount = agentRuns.reduce(
    (sum, run) => sum + (childToolCalls.get(run.id)?.length ?? 0),
    0,
  );
  if (totalSeconds <= 0 && agentRuns.length > 0) {
    const starts = agentRuns.map((r) => r.startedAt).filter((v): v is number => typeof v === 'number');
    const ends = agentRuns.map((r) => r.completedAt).filter((v): v is number => typeof v === 'number');
    if (starts.length > 0 && ends.length > 0) {
      totalSeconds = Math.max(0, Math.round((Math.max(...ends) - Math.min(...starts)) / 1000));
    }
  }

  const totalSteps = thoughtSteps + toolSteps;
  const nonAgentSteps = thoughtSteps + Math.max(0, toolSteps - agentRuns.length);

  return {
    thoughtSteps,
    toolSteps,
    totalSteps,
    completedSteps,
    totalSeconds,
    agentRuns,
    childToolsCount,
    nonAgentSteps,
    readCount,
    commandCount,
    editCount,
  };
}

export interface ProjectWorkflowOptions {
  isComplete?: boolean;
  hasError?: boolean;
  showThinking?: boolean;
}

export function projectWorkflowItems(
  blocks: ContentBlock[],
  toolById: Map<string, ToolCall>,
  agentRunByToolId: Map<string, AgentRunInfo>,
  childToolCalls: Map<string, ToolCall[]>,
  options: ProjectWorkflowOptions = {},
): WorkflowItem[] {
  const isMessageComplete = Boolean(options.isComplete);
  const hasMessageError = Boolean(options.hasError);
  const streamingBlockIndex = isMessageComplete ? -1 : blocks.length - 1;
  const isInterrupted = blocks.some(
    (b) => b.type === 'session_status' && b.status === 'interrupted',
  );

  const rawItems: Array<
    | { kind: 'raw_process'; entries: ProcessEntry[]; followedByText: boolean; followedByMore: boolean }
    | Exclude<WorkflowItem, ProcessSegmentItem>
  > = [];

  let pendingEntries: ProcessEntry[] = [];
  let pendingAgents: Array<{ run: AgentRunInfo; tools: ToolCall[] }> = [];

  const flushPendingAgents = () => {
    if (pendingAgents.length === 0) return;
    pendingEntries.push({
      kind: 'agents',
      key: `ag-${pendingAgents[0].run.id}`,
      items: pendingAgents,
    });
    pendingAgents = [];
  };

  const flushProcess = (followedByText: boolean, followedByMore: boolean) => {
    flushPendingAgents();
    if (pendingEntries.length === 0) return;
    rawItems.push({
      kind: 'raw_process',
      entries: pendingEntries,
      followedByText,
      followedByMore,
    });
    pendingEntries = [];
  };

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'thought') {
      const isStreamingThisThought = i === streamingBlockIndex && b.isComplete === false;
      if (!b.content.trim() && !isStreamingThisThought) continue;
      flushPendingAgents();
      pendingEntries.push({
        kind: 'thought',
        key: `th-${i}`,
        content: b.content,
        isComplete: b.isComplete ?? (i !== streamingBlockIndex),
        seconds: b.seconds,
        tokens: b.tokens,
      });
      continue;
    }

    if (b.type === 'tools') {
      for (const id of b.toolCallIds) {
        const tc = toolById.get(id);
        if (!tc || tc.parentToolUseId) continue;
        if (HIDDEN_TOOL_NAMES.has(tc.name)) continue;

        if (tc.name === PLAN_TOOL_NAME) {
          if (!tc.confirmationType && (tc.status === 'running' || tc.status === 'failed')) {
            flushProcess(false, true);
            rawItems.push({ kind: 'plan_archived', key: `plan-${tc.id}`, tool: tc });
          }
          continue;
        }

        // 需要用户决策的阻塞工具必须浮出到顶层，绝不吞没进折叠区
        if (tc.status === 'awaiting_confirmation') {
          flushProcess(false, true);
          rawItems.push({ kind: 'surfaced_tool', key: `confirm-${tc.id}`, tool: tc });
          continue;
        }

        if (AGENT_TOOL_NAMES.has(tc.name)) {
          const run = agentRunByToolId.get(tc.id);
          if (isBackgroundAgentCall(tc)) {
            flushProcess(false, true);
            const count = run ? (childToolCalls.get(run.id)?.length ?? 0) : 0;
            rawItems.push({
              kind: 'background_agent',
              key: `bg-${tc.id}`,
              tool: tc,
              run,
              toolCount: count,
            });
          } else if (run) {
            pendingAgents.push({
              run,
              tools: childToolCalls.get(run.id) ?? EMPTY_TOOLS,
            });
          }
          continue;
        }

        flushPendingAgents();
        pendingEntries.push({
          kind: 'tool',
          key: tc.id,
          tool: tc,
          isSupersededFailure: false,
        });
      }
      continue;
    }

    if (b.type === 'text') {
      if (!b.content) continue;
      const hasVisibleText = b.content.trim().length > 0;
      if (hasVisibleText) {
        flushProcess(true, true);
      }
      rawItems.push({
        kind: 'text',
        key: `txt-${i}`,
        blockIndex: i,
        content: b.content,
        isComplete: i !== streamingBlockIndex,
      });
      continue;
    }

    if (b.type === 'session_status') {
      flushProcess(false, false);
      rawItems.push({ kind: 'session_status', key: `st-${i}`, status: b.status });
    }
  }

  flushProcess(false, false);

  // 第二遍：计算每个过程段的活跃态、分组决策及中间探测失败降级标记
  const out: WorkflowItem[] = [];
  // 最近一段正文对应的原始块下标，用于判断两段正文之间是否只隔着思考
  let lastTextBlockIndex = -1;
  for (let idx = 0; idx < rawItems.length; idx++) {
    const item = rawItems[idx];
    if (item.kind === 'text') {
      // 隐藏思考时，仅被思考隔开的正文合并为一段解析，避免链接等 Markdown 结构被切断；不跨工具等其他块
      const prev = out.at(-1);
      if (
        options.showThinking === false &&
        prev?.kind === 'text' &&
        blocks
          .slice(lastTextBlockIndex + 1, item.blockIndex)
          .every((b) => b.type === 'thought' || (b.type === 'text' && !b.content))
      ) {
        out[out.length - 1] = { ...prev, content: prev.content + item.content, isComplete: item.isComplete };
      } else {
        out.push(item);
      }
      lastTextBlockIndex = item.blockIndex;
      continue;
    }
    if (item.kind !== 'raw_process') {
      out.push(item);
      continue;
    }

    const isTailItem = idx === rawItems.length - 1;
    const hasLaterWorkflowItem = idx < rawItems.length - 1;

    // 标记已被后续动作或结论覆盖的中间失败工具（仅保留未恢复的最后一步失败为强警示）
    const entries = item.entries.map((entry, entryIdx): ProcessEntry => {
      if (entry.kind !== 'tool' || entry.tool.status !== 'failed') return entry;
      const hasLaterEntryInSegment = entryIdx < item.entries.length - 1;
      const superseded =
        !hasMessageError &&
        !isInterrupted &&
        (hasLaterEntryInSegment || hasLaterWorkflowItem);
      return superseded ? { ...entry, isSupersededFailure: true } : entry;
    });

    const stats = computeSegmentStats(entries, childToolCalls);
    const hiddenThinking = options.showThinking === false && entries.some((entry) => entry.kind === 'thought');
    const visibleEntries = hiddenThinking ? entries.filter((entry) => entry.kind !== 'thought') : entries;
    if (visibleEntries.length === 0) continue;

    const hasRunningEntry = entries.some(isProcessEntryActive);
    const isActive =
      hasRunningEntry ||
      (isTailItem && !isMessageComplete && !hasMessageError && !isInterrupted);

    // 决定是否包裹为 ProcessSegmentGroup：
    // 1. 已结束且后面紧跟对客正文（且未中断）：即便只有 1~2 步前置思考/工具也收拢到正文上方；
    // 2. 达到 ≥3 步（且含普通思考/工具步骤，避免把纯并发子代理组二次套壳）：流式期间启动滚动视窗，完成后保持单行归档。
    const shouldGroup =
      !isInterrupted &&
      ((!isActive && item.followedByText && stats.totalSteps >= 1) ||
        (stats.totalSteps >= PROCESS_GROUP_MIN_STEPS && stats.nonAgentSteps >= 1));

    // Keep the original grouping and key across visibility changes; only the
    // displayed entries and their summary should change.
    out.push({
      kind: 'process',
      key: `proc-${entries[0].key}`,
      entries: visibleEntries,
      isActive,
      followedByText: item.followedByText,
      shouldGroup,
      stats: hiddenThinking ? computeSegmentStats(visibleEntries, childToolCalls) : stats,
    });
  }

  return out;
}
