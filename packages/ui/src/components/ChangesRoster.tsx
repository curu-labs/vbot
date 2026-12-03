/**
 * ChangesRoster —— Changes 编辑区台账 tab 的主体组件。
 *
 * 语义：展示当前会话 agent 触碰过的所有文件的汇总（pending/applied/reverted 三态），
 * 与审批模式无关。数据由宿主经 `changeLedger` 快照消息全量下发
 *（见 packages/shared/src/changeLedger.ts），本组件只负责渲染和发操作消息：
 * - 点击文件名 → openDiff
 * - pending → acceptChange / rejectChange
 * - applied 且 canRevert → revertChange（AlertDialog 二次确认）
 */
import { useState } from 'react';
import type { ChangeLedgerEntry, ChangeLedgerStatus } from '@vcoder/shared';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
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
import { Check, CircleStop, RotateCcw } from 'lucide-react';

const TYPE_LABEL: Record<ChangeLedgerEntry['changeType'], string> = { created: 'A', modified: 'M', deleted: 'D' };
const TYPE_KIND: Record<ChangeLedgerEntry['changeType'], string> = { created: 'add', modified: 'mod', deleted: 'del' };
const BADGE_COLOR: Record<ChangeLedgerEntry['changeType'], string> = {
  created: 'border-success/50 text-success',
  modified: 'border-warning/50 text-warning',
  deleted: 'border-destructive/50 text-destructive',
};

const STATUS_LABEL_KEY: Record<ChangeLedgerStatus, string> = {
  pending: 'ChangesEditor.Status.Pending',
  applied: 'ChangesEditor.Status.Applied',
  reverted: 'ChangesEditor.Status.Reverted',
};

const STATUS_COLOR: Record<ChangeLedgerStatus, string> = {
  pending: 'border-warning/50 text-warning',
  applied: 'border-success/50 text-success',
  reverted: 'border-border text-muted-foreground opacity-70',
};

const ROW_BTN_BASE =
  'flex cursor-pointer rounded-xl border-0 bg-transparent p-0.5 text-muted-foreground transition-colors hover:bg-accent [&_svg]:size-3.5';

export interface ChangesRosterProps {
  /** 当前会话；无会话时为 null（此时 entries 为空）。 */
  sessionId: string | null;
  entries: ChangeLedgerEntry[];
}

export function ChangesRoster({ sessionId, entries }: ChangesRosterProps) {
  const { t } = useI18n();
  const [revertTarget, setRevertTarget] = useState<ChangeLedgerEntry | null>(null);

  const totals = entries.reduce(
    (acc, entry) => ({ added: acc.added + entry.added, removed: acc.removed + entry.removed }),
    { added: 0, removed: 0 },
  );

  /** 条目自带 sessionId 优先，兜底快照级 sessionId（与 PendingChangesBar 同策略）。 */
  const ownerSessionId = (entry: ChangeLedgerEntry) => entry.sessionId || sessionId || undefined;

  const confirmRevert = () => {
    if (!revertTarget) return;
    postMessage({ type: 'revertChange', path: revertTarget.path, sessionId: ownerSessionId(revertTarget) });
    setRevertTarget(null);
  };

  return (
    <div data-slot="changes-roster" className="flex h-full flex-col overflow-hidden">
      <header
        data-slot="cr-header"
        className="flex shrink-0 items-baseline gap-2 border-b border-border px-3 py-2.5"
      >
        <span data-slot="cr-title" className="text-base font-semibold text-foreground">
          {t('ChangesEditor.Title')}
        </span>
        {entries.length > 0 && (
          <span data-slot="cr-summary" className="font-mono text-xs text-muted-foreground">
            {t('ChangesEditor.FilesSummary', { count: entries.length, added: totals.added, removed: totals.removed })}
          </span>
        )}
      </header>
      {entries.length === 0 ? (
        <div
          data-slot="cr-empty"
          className="flex flex-1 items-center justify-center text-sm text-muted-foreground"
        >
          {t('ChangesEditor.Empty')}
        </div>
      ) : (
        <div data-slot="cr-list" className="flex-1 overflow-y-auto">
          {entries.map((entry) => {
            const basename = entry.path.split(/[\\/]/).pop() || entry.path;
            const sid = ownerSessionId(entry);
            const isReverted = entry.status === 'reverted';
            return (
              <div
                key={`${entry.sessionId}:${entry.path}`}
                data-slot="cr-row"
                data-status={entry.status}
                className="flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-accent"
              >
                <span
                  data-slot="pc-badge"
                  data-kind={TYPE_KIND[entry.changeType]}
                  className={cn(
                    'shrink-0 rounded-sm border px-1 font-mono text-xs font-bold',
                    BADGE_COLOR[entry.changeType],
                  )}
                >
                  {TYPE_LABEL[entry.changeType]}
                </span>
                <span
                  data-slot="pc-name"
                  className={cn(
                    'min-w-0 flex-1 cursor-pointer truncate text-foreground hover:underline',
                    isReverted && 'opacity-55',
                  )}
                  title={entry.path}
                  onClick={() => postMessage({ type: 'openDiff', path: entry.path, sessionId: sid })}
                >
                  {basename}
                </span>
                {(entry.added > 0 || entry.removed > 0) && (
                  <span
                    data-slot="pc-stat"
                    className={cn('shrink-0 font-mono text-xs whitespace-nowrap', isReverted && 'opacity-55')}
                  >
                    <span data-slot="pc-stat-add" className="text-success">+{entry.added}</span>{' '}
                    <span data-slot="pc-stat-del" className="text-destructive">−{entry.removed}</span>
                  </span>
                )}
                <span
                  data-slot="cr-status"
                  data-status={entry.status}
                  className={cn(
                    'shrink-0 rounded-full border px-[7px] text-2xs',
                    STATUS_COLOR[entry.status],
                  )}
                >
                  {t(STATUS_LABEL_KEY[entry.status])}
                </span>
                <span data-slot="pc-row-actions" className="flex shrink-0 gap-1">
                  {entry.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        data-slot="pc-btn"
                        data-action="accept"
                        className={cn(ROW_BTN_BASE, 'hover:text-success')}
                        title={t('V2.Confirm.Accept')}
                        onClick={() => postMessage({ type: 'acceptChange', path: entry.path, sessionId: sid })}
                      >
                        <Check size={14} />
                      </button>
                      <button
                        type="button"
                        data-slot="pc-btn"
                        data-action="reject"
                        className={cn(ROW_BTN_BASE, 'hover:text-destructive')}
                        title={t('V2.Confirm.Reject')}
                        onClick={() => postMessage({ type: 'rejectChange', path: entry.path, sessionId: sid })}
                      >
                        <CircleStop size={14} fill='currentColor' />
                      </button>
                    </>
                  )}
                  {entry.status === 'applied' && entry.canRevert && (
                    <button
                      type="button"
                      data-slot="pc-btn"
                      data-action="revert"
                      className={cn(ROW_BTN_BASE, 'hover:text-warning')}
                      title={t('ChangesEditor.Revert')}
                      onClick={() => setRevertTarget(entry)}
                    >
                      <RotateCcw size={14} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {revertTarget && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setRevertTarget(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('ChangesEditor.RevertConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('ChangesEditor.RevertConfirmBody', { path: revertTarget.path })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={confirmRevert}
              >
                {t('ChangesEditor.Revert')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

export default ChangesRoster;
