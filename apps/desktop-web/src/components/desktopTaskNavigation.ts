import type { AppStore } from '@vcoder/ui/store/slices';
import { sanitizeSessionTitle } from '@vcoder/ui/utils/sanitizeTitle';

export type DesktopTaskStatus = 'running' | 'attention' | 'failed' | 'completed' | 'stopped';
export interface DesktopTaskRow { id: string; title: string; status: DesktopTaskStatus; live: boolean; }

/** Runtime sessions belong to the currently connected workspace. Never infer activity from history dates. */
export function selectDesktopTasks(state: AppStore): DesktopTaskRow[] {
  const live = new Map(state.sessions.map(s => [s.id, s]));
  // Host workspace roots are normalized; persisted keys flatten path separators.
  const projectKey = state.desktopWorkspaceState?.workspaceRoot.replace(/[/\\]/g, '-');
  const candidates = new Map(state.historySessions.filter(s => projectKey && s.projectKey === projectKey).map(s => [s.id, s]));
  for (const session of state.sessions) candidates.set(session.id, { ...session, projectKey: '' });
  return [...candidates.values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .flatMap(session => {
      const snapshot = state.sessionStates.get(session.id);
      if (!snapshot) return [];
      const needsAttention = state.pendingApprovals.some(a => (a.sessionId || state.currentSessionId) === session.id)
        || snapshot.pendingFileChanges.length > 0;
      const status: DesktopTaskStatus | null = needsAttention ? 'attention'
        : snapshot.sessionStatus === 'active' ? 'running'
        : snapshot.sessionStatus === 'error' || snapshot.sessionStatus === 'timeout' ? 'failed'
        : snapshot.sessionStatus === 'completed' ? 'completed'
        : snapshot.sessionStatus === 'cancelled' ? 'stopped' : null;
      return status ? [{ id: session.id, title: sanitizeSessionTitle(session.title, session.id), status, live: live.has(session.id) }] : [];
    });
}

/** Ignore streaming message updates which do not change navigation. */
export function desktopTasksEqual(a: DesktopTaskRow[], b: DesktopTaskRow[]): boolean {
  return a.length === b.length && a.every((row, i) => row.id === b[i].id && row.title === b[i].title
    && row.status === b[i].status && row.live === b[i].live);
}
