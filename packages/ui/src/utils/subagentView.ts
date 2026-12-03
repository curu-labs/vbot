/**
 * 后台子代理判定与全幅子视图（SubagentSubView）路由事件工具。
 */
import type { ChatMessage, SubagentRunUpdate } from '../types';
import { AGENT_TOOL_NAMES } from './matchAgentRuns';

export const OPEN_SUBAGENT_VIEW_EVENT = 'vcoder:open-subagent-view';

export interface OpenSubagentViewDetail {
  runId?: string;
}

/** 触发打开 100% 全幅子代理视图（可选定位到特定 runId）。 */
export function openSubagentView(runId?: string): void {
  window.dispatchEvent(
    new CustomEvent<OpenSubagentViewDetail>(OPEN_SUBAGENT_VIEW_EVENT, {
      detail: { runId },
    }),
  );
}

/** 提取消息流中所有标记了 run_in_background: true 的父级 Agent/Task tool_use id。 */
export function collectBackgroundToolUseIds(messages: ChatMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    for (const tc of msg.toolCalls ?? []) {
      if (!AGENT_TOOL_NAMES.has(tc.name)) continue;
      if ((tc.input as { run_in_background?: unknown } | undefined)?.run_in_background === true) {
        ids.add(tc.id);
      }
    }
  }
  return ids;
}

/**
 * 判定一个 subagentRun 是否属于「后台异步子代理」：
 * 1. run.input 自身携带 run_in_background: true；
 * 2. 或其绑定的父级 toolUseId 在消息流中携带 run_in_background: true；
 * 3. 或主会话已结束流式回合（!isLoading），但该子代理仍在后台运行。
 */
export function filterBackgroundSubagentRuns(
  subagentRuns: SubagentRunUpdate[],
  messages: ChatMessage[],
  isLoading: boolean,
): SubagentRunUpdate[] {
  if (subagentRuns.length === 0) return [];
  const bgToolIds = collectBackgroundToolUseIds(messages);
  return subagentRuns.filter((run) => {
    const runBg = (run.input as { run_in_background?: unknown } | undefined)?.run_in_background === true;
    if (runBg) return true;
    if (run.toolUseId && bgToolIds.has(run.toolUseId)) return true;
    if (!isLoading && run.status === 'running') return true;
    return false;
  });
}
