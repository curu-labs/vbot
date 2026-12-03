/**
 * RewindPopover —— Composer 内置的检查点回退弹层（#rewind-pop）。
 */
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { useStore } from '../../store/useStore';
import type { RewindCheckpoint } from './composerHelpers';

export interface RewindPopoverProps {
  checkpoints: RewindCheckpoint[];
  closing: boolean;
  onClose: () => void;
}

export function RewindPopover({
  checkpoints,
  closing,
  onClose,
}: RewindPopoverProps) {
  const { t } = useI18n();

  return (
    <div
      id="rewind-pop"
      data-slot="popover-surface"
      data-closing={closing ? 'true' : undefined}
      className={cn(
        'absolute right-0 bottom-[calc(100%+6px)] left-0 z-36 overflow-hidden rounded-[18px] border border-border bg-popover text-popover-foreground shadow-pop backdrop-blur-[28px] backdrop-saturate-140 transition-[opacity,transform] duration-150 animate-rise-in',
        closing && 'pointer-events-none translate-y-2.5 scale-96 opacity-0',
      )}
    >
      <div
        data-slot="rewind-title"
        className="px-3.5 pt-[9px] pb-[3px] text-sm font-semibold text-foreground"
      >
        {t('Rewind.Title')}
      </div>
      <div
        id="rw-mode-note"
        data-slot="rewind-note"
        className="border-b border-border px-3.5 pt-[3px] pb-[7px] text-xs leading-[1.4] text-muted-foreground"
      >
        {t('Rewind.Note')}
      </div>
      {checkpoints.length === 0 ? (
        <div
          id="rw-empty"
          data-slot="rewind-empty"
          className="px-3.5 py-3 text-center text-sm text-muted-foreground"
        >
          {t('Rewind.Empty')}
        </div>
      ) : (
        <div
          id="rewind-list"
          data-slot="rewind-list"
          className="max-h-[216px] overflow-y-auto py-1"
        >
          {checkpoints.map((cp, i) => (
            <div
              key={cp.id}
              data-slot="rewind-item"
              className="flex cursor-pointer items-baseline gap-2 px-3.5 py-[7px] text-sm text-foreground transition-colors duration-120 select-none hover:bg-accent animate-rise-in"
              style={{ ['--row-i' as string]: i }}
              onClick={() => {
                const state = useStore.getState();
                if (
                  state.isLoading ||
                  state.isStopping ||
                  state.editSubmitting ||
                  state.pendingFileChanges.length > 0
                ) {
                  onClose();
                  return;
                }
                const sessionId = state.currentSessionId;
                if (sessionId) {
                  state.beginEditMessage(sessionId, cp.id, cp.content);
                }
                onClose();
              }}
            >
              <span
                data-slot="rewind-idx"
                className="shrink-0 font-mono text-xs text-muted-foreground"
              >
                #{i + 1}
              </span>
              <span data-slot="rewind-text" className="min-w-0 flex-1 truncate">
                {cp.text}
              </span>
              <span
                data-slot="rewind-tag"
                className="shrink-0 rounded-full border border-primary/35 px-1.5 text-xs font-bold tracking-[0.05em] text-primary"
              >
                {t('Rewind.Checkpoint')}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
