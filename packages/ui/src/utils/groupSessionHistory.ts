import type { HistorySession, Session } from '@vcoder/shared';
import type { PendingApproval, SessionState } from '../types';

/** 历史会话列表每页条数（滚动加载）。 */
export const HISTORY_PAGE_SIZE = 30;

export type SessionHistoryGroupKey = 'RUNNING' | 'TODAY' | 'YESTERDAY' | 'OLDER';

export interface SessionHistoryItem {
  id: string;
  title: string;
  projectKey?: string;
  updatedAt: string;
  group: SessionHistoryGroupKey;
  approvalCount: number;
  pendingChangeCount: number;
  sourceOrder: number;
}

export interface SessionHistoryGroup {
  key: SessionHistoryGroupKey;
  sessions: SessionHistoryItem[];
}

/** 分组只读这三项：调用方可传窄切片，流式文本变化不必触发重排 */
export type SessionActivity = Pick<SessionState, 'sessionStatus' | 'lastActivityTime' | 'pendingFileChanges'>;

interface GroupSessionHistoryInput {
  historySessions: HistorySession[];
  sessions?: Session[];
  sessionStates: Map<string, SessionActivity>;
  pendingApprovals: PendingApproval[];
  currentSessionId: string | null;
  now?: number;
}

function validTime(value: string | number | undefined, fallback: number): number {
  const parsed = typeof value === 'number' ? value : value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function groupSessionHistory({
  historySessions,
  sessions = [],
  sessionStates,
  pendingApprovals,
  currentSessionId,
  now = Date.now(),
}: GroupSessionHistoryInput): SessionHistoryGroup[] {
  const merged = new Map<string, Omit<SessionHistoryItem, 'group' | 'approvalCount' | 'pendingChangeCount'>>();
  let sourceOrder = 0;

  for (const session of historySessions) {
    merged.set(session.id, {
      id: session.id,
      title: session.title || session.id,
      projectKey: session.projectKey,
      updatedAt: session.updatedAt,
      sourceOrder: sourceOrder++,
    });
  }
  for (const session of sessions) {
    const existing = merged.get(session.id);
    if (existing) {
      if (validTime(session.updatedAt, 0) > validTime(existing.updatedAt, 0)) {
        merged.set(session.id, { ...existing, title: session.title || existing.title, updatedAt: session.updatedAt });
      }
    } else {
      merged.set(session.id, {
        id: session.id,
        title: session.title || session.id,
        updatedAt: session.updatedAt,
        sourceOrder: sourceOrder++,
      });
    }
  }
  for (const [id, state] of sessionStates) {
    const existing = merged.get(id);
    const stateTime = validTime(state.lastActivityTime, now);
    if (existing) {
      // 只有真实运行中的会话可覆盖持久化时间；idle 历史预览不属于会话活动。
      if (state.sessionStatus === 'active' && stateTime > validTime(existing.updatedAt, 0)) {
        merged.set(id, { ...existing, updatedAt: new Date(stateTime).toISOString() });
      }
    } else {
      // Only history or live sessions should appear as rows. An orphaned
      // sessionState (no transcript, no live session) would render as its raw
      // id, so skip it to avoid UUID-titled ghost sessions after deletion.
      continue;
    }
  }

  const approvalCounts = new Map<string, number>();
  for (const approval of pendingApprovals) {
    const owner = approval.sessionId || currentSessionId;
    if (owner) approvalCounts.set(owner, (approvalCounts.get(owner) ?? 0) + 1);
  }

  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const keys: SessionHistoryGroupKey[] = ['RUNNING', 'TODAY', 'YESTERDAY', 'OLDER'];
  // 时间戳在入桶时解析一次：排序比较器里反复 new Date() 是 O(n log n) 次解析
  const buckets = new Map(keys.map((key) => [key, [] as Array<{ item: SessionHistoryItem; time: number }>]));

  for (const item of merged.values()) {
    const state = sessionStates.get(item.id);
    const timestamp = validTime(item.updatedAt, now);
    const group: SessionHistoryGroupKey = state?.sessionStatus === 'active'
      ? 'RUNNING'
      : timestamp >= todayStart.getTime()
        ? 'TODAY'
        : timestamp >= yesterdayStart.getTime()
          ? 'YESTERDAY'
          : 'OLDER';
    buckets.get(group)?.push({
      item: {
        ...item,
        group,
        approvalCount: approvalCounts.get(item.id) ?? 0,
        pendingChangeCount: state?.pendingFileChanges.length ?? 0,
      },
      time: validTime(item.updatedAt, 0),
    });
  }

  return keys.map((key) => ({
    key,
    sessions: (buckets.get(key) ?? [])
      .sort((a, b) => (b.time - a.time) || a.item.sourceOrder - b.item.sourceOrder)
      .map((entry) => entry.item),
  })).filter((group) => group.sessions.length > 0);
}
