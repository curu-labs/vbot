import { useState } from 'react';
import type { ChatMessage } from '../types';
import { useStore } from '../store/useStore';
import { canRegenerateMessage } from '../store/slices/helpers';
import { useI18n } from '../i18n/I18nProvider';
import { MessageFooter } from './message';
import { Button } from './button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from './dialog';
import { RotateCcw } from 'lucide-react';

export function RegenerateMessageButton({ userMessage }: { userMessage: ChatMessage }) {
  const sessionId = useStore((state) => state.currentSessionId);
  const canRegenerate = useStore((state) => canRegenerateMessage(state, userMessage));
  // 不可用时直接隐藏，避免长期展示一个禁用的图标。
  if (!sessionId || !canRegenerate) return null;

  return (
    <RegenerateMessageAction
      key={`${sessionId}:${userMessage.id}`}
      sessionId={sessionId}
      messageId={userMessage.id}
    />
  );
}

function RegenerateMessageAction({ sessionId, messageId }: { sessionId: string; messageId: string }) {
  const { t } = useI18n();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const confirmRegenerate = () => {
    setConfirmOpen(false);
    void useStore.getState().regenerateMessage(sessionId, messageId);
  };

  return (
    <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
      <MessageFooter data-slot="assistant-message-actions" className="mt-1 [&_svg]:size-3.5">
        <DialogTrigger
          data-slot="regenerate-trigger"
          className="flex cursor-pointer items-center gap-1 rounded-xl border-none bg-transparent px-1 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40"
          aria-label={t('V2.Edit.Regenerate')}
        >
          <RotateCcw size={14} />
          {t('V2.Edit.Regenerate')}
        </DialogTrigger>
      </MessageFooter>
      <DialogContent
        data-slot="regenerate-confirm-dialog"
        className="w-[90%] max-w-[420px] rounded-3xl border border-border bg-secondary px-[18px] py-4 shadow-pop"
        showCloseButton={false}
      >
        <DialogTitle data-slot="regenerate-confirm-title" className="mb-2.5 text-base font-semibold">
          {t('V2.Edit.Regenerate')}
        </DialogTitle>
        <DialogDescription
          data-slot="regenerate-confirm-list"
          className="m-0 grid list-disc gap-1.5 pl-[18px] text-sm text-secondary-foreground"
          render={<ul />}
        >
          <li><strong>{t('V2.Edit.RegenerateContext')}</strong></li>
          <li>{t('V2.Edit.RegenerateHint')}</li>
        </DialogDescription>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmOpen(false)}>
            {t('V2.Edit.Cancel')}
          </Button>
          <Button onClick={confirmRegenerate}>{t('V2.Edit.Regenerate')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
