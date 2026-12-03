import { useMemo, useState } from 'react';
import { useStore } from '../store/useStore';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { getDiffLineStats, type DiffLineStats } from '@vcoder/shared';
import { ArrowUp, File, Square } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog';

const TYPE_LABEL: Record<string, string> = { created: 'A', modified: 'M', deleted: 'D' };
const TYPE_KIND: Record<string, string> = { created: 'add', modified: 'mod', deleted: 'del' };
const BADGE_COLOR: Record<string, string> = {
  created: 'border-success/50 text-success',
  modified: 'border-warning/50 text-warning',
  deleted: 'border-destructive/50 text-destructive',
};

type PendingDecision = {
  decision: 'accept' | 'reject';
  scope: 'all' | 'file';
  path?: string;
  sessionId?: string;
};

const PC_BTN_BASE =
  'flex cursor-pointer rounded-xl border-0 bg-transparent p-0.5 text-muted-foreground transition-colors hover:bg-accent [&_svg]:size-3.5';

export function PendingChangesBar() {
  const { t } = useI18n();
  // 逐字段订阅：整 store 订阅会让每次流式 flush / 按键都重渲染本栏
  const pendingFileChanges = useStore((s) => s.pendingFileChanges);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const reviewStatsBySession = useStore((s) => s.reviewStatsBySession);
  const [expanded, setExpanded] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<PendingDecision | null>(null);
  const changes = useMemo(
    () => [...pendingFileChanges].sort((a, b) => (b.receivedAt ?? 0) - (a.receivedAt ?? 0)),
    [pendingFileChanges],
  );
  const sid = currentSessionId ?? undefined;
  const reviewStats = sid ? reviewStatsBySession[sid] : undefined;

  // 每行 +/- 统计要逐行扫 diff：按 change 对象缓存，只在变更列表变化时重算
  const lineStatsByChange = useMemo(() => {
    const map = new Map<(typeof changes)[number], DiffLineStats>();
    if (!expanded) return map;
    for (const change of changes) map.set(change, getDiffLineStats(change.diff));
    return map;
  }, [expanded, changes]);

  if (changes.length === 0) return null;

  const openDiff = (path: string, content?: string) => postMessage({
    type: 'openDiff', path, ...(content ? { content } : {}),
  });

  const confirmDecision = () => {
    if (!pendingDecision) return;
    if (pendingDecision.scope === 'all') {
      postMessage({ type: pendingDecision.decision === 'accept' ? 'acceptAllChanges' : 'rejectAllChanges', sessionId: pendingDecision.sessionId });
    } else if (pendingDecision.path) {
      postMessage({ type: pendingDecision.decision === 'accept' ? 'acceptChange' : 'rejectChange', path: pendingDecision.path, sessionId: pendingDecision.sessionId });
    }
    setPendingDecision(null);
  };

  const decisionLabel = pendingDecision?.decision === 'accept' ? t('V2.Confirm.Accept') : t('V2.Confirm.Reject');
  return (
    <>
      <div
        id="pending-changes-bar"
        data-slot="pending-changes-bar"
        data-expanded={expanded ? 'true' : undefined}
        className="relative mx-3 mb-1 shrink-0 overflow-hidden rounded-3xl border border-border bg-secondary shadow-card data-[flash]:animate-vc-flash"
      >
        <div
          data-slot="pc-bar-head"
          className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-xs text-foreground transition-colors duration-150 select-none hover:bg-accent"
          onClick={() => setExpanded((value) => !value)}
        >
          <span data-slot="pc-chev" className="text-2xs text-muted-foreground">{expanded ? '▾' : '▸'}</span>
          <span data-slot="pc-title" className="font-semibold">{t('PendingChanges.CurrentChanges')}</span>
          <span data-slot="pc-count" className="rounded-full bg-accent px-[7px] font-mono text-xs text-muted-foreground">
            {changes.length}
          </span>
          {reviewStats && (
            <span data-slot="pc-progress" className="shrink-0 font-mono text-xs text-muted-foreground">
              {t('PendingChanges.Reviewed', { done: reviewStats.accepted + reviewStats.rejected, total: reviewStats.total })}
            </span>
          )}
          <span data-slot="pc-actions" className="ml-auto flex gap-1" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              data-slot="pc-btn"
              data-action="accept"
              className={cn(PC_BTN_BASE, 'hover:text-success')}
              title={t('PendingChanges.AcceptAll')}
              onClick={() => setPendingDecision({ decision: 'accept', scope: 'all', sessionId: sid })}
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              data-slot="pc-btn"
              data-action="reject"
              className={cn(PC_BTN_BASE, 'hover:text-destructive')}
              title={t('PendingChanges.RejectAll')}
              onClick={() => setPendingDecision({ decision: 'reject', scope: 'all', sessionId: sid })}
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
          </span>
        </div>
        {expanded && (
          <div data-slot="pc-list" className="max-h-[180px] overflow-y-auto border-t border-border">
            {changes.map((change, index) => {
              const basename = change.path.split(/[\\/]/).pop() || change.path;
              const ownerSessionId = change.sessionId ?? sid;
              const lineStats = lineStatsByChange.get(change) ?? getDiffLineStats(change.diff);
              return (
                <div
                  key={`${ownerSessionId}:${change.path}`}
                  data-slot="pc-row"
                  className="flex items-center gap-2 px-2.5 py-[5px] text-sm hover:bg-accent animate-rise-in"
                  style={{ ['--row-i' as string]: Math.min(index, 12) }}
                >
                  <span
                    data-slot="pc-badge"
                    data-kind={TYPE_KIND[change.type] ?? 'unknown'}
                    className={cn(
                      'shrink-0 rounded-sm border px-1 font-mono text-xs font-bold',
                      BADGE_COLOR[change.type] ?? 'border-border text-muted-foreground',
                    )}
                  >
                    {TYPE_LABEL[change.type] ?? '?'}
                  </span>
                  {(lineStats.added > 0 || lineStats.removed > 0) && (
                    <span data-slot="pc-stat" className="shrink-0 font-mono text-xs whitespace-nowrap">
                      <span data-slot="pc-stat-add" className="text-success">+{lineStats.added}</span>{' '}
                      <span data-slot="pc-stat-del" className="text-destructive">−{lineStats.removed}</span>
                    </span>
                  )}
                  <span
                    data-slot="pc-name"
                    className="min-w-0 flex-1 cursor-pointer truncate text-foreground hover:underline"
                    title={change.path}
                    onClick={() => openDiff(change.path, change.content)}
                  >
                    {basename}
                  </span>
                  <span data-slot="pc-row-actions" className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      data-slot="pc-btn"
                      data-action="open"
                      className={cn(PC_BTN_BASE, 'hover:text-foreground')}
                      title={t('PendingChanges.OpenDiff')}
                      onClick={() => openDiff(change.path, change.content)}
                    >
                      <File size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      data-slot="pc-btn"
                      data-action="accept"
                      className={cn(PC_BTN_BASE, 'hover:text-success')}
                      title={t('Agent.Approve')}
                      onClick={() => setPendingDecision({ decision: 'accept', scope: 'file', path: change.path, sessionId: ownerSessionId })}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      data-slot="pc-btn"
                      data-action="reject"
                      className={cn(PC_BTN_BASE, 'hover:text-destructive')}
                      title={t('Agent.Reject')}
                      onClick={() => setPendingDecision({ decision: 'reject', scope: 'file', path: change.path, sessionId: ownerSessionId })}
                    >
                      <Square size={14} fill="currentColor" aria-hidden="true" />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {pendingDecision && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setPendingDecision(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{pendingDecision.scope === 'all' ? t('V2.Confirm.AllChangesTitle') : t('V2.Confirm.FileChangeTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{pendingDecision.scope === 'all'
            ? t('V2.Confirm.AllChangesBody', { action: decisionLabel, count: changes.length })
            : t('V2.Confirm.FileChangeBody', { action: decisionLabel, path: pendingDecision.path ?? '' })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant={(pendingDecision.decision === 'reject' ? 'danger' : 'default') === 'danger' ? 'destructive' : 'default'}
                onClick={confirmDecision}
              >
                {decisionLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
