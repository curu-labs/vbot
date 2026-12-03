import { useRef } from 'react';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';

interface UsagePanelProps { visible: boolean; onClose: () => void; }
const formatTokens = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${(n / 1_000).toFixed(1)}K` : String(n);
const formatDuration = (ms: number) => { const min = Math.round(ms / 60_000); return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`; };
const formatBytes = (n: number) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;

export function UsagePanel({ visible, onClose }: UsagePanelProps) {
  const { t } = useI18n();
  const dailySummary = useStore((s) => s.dailySummary);
  const metricsLoading = useStore((s) => s.metricsLoading);
  const auditStats = useStore((s) => s.auditStats);
  const fetchDailySummary = useStore((s) => s.fetchDailySummary);
  const refreshRef = useRef<HTMLButtonElement>(null);
  if (!visible) return null;

  const rows: { label: string; value: string }[] = [];
  if (dailySummary) rows.push(
    { label: t('Usage.Sessions'), value: String(dailySummary.totalSessions) },
    { label: t('Usage.Turns'), value: String(dailySummary.totalTurns) },
    { label: t('Usage.Duration'), value: formatDuration(dailySummary.totalDurationMs) },
    { label: t('Usage.InputTokens'), value: formatTokens(dailySummary.totalInputTokens) },
    { label: t('Usage.OutputTokens'), value: formatTokens(dailySummary.totalOutputTokens) },
    { label: t('Usage.Cost'), value: `${dailySummary.currency === 'CNY' ? '¥' : '$'}${dailySummary.totalCost.toFixed(4)}` },
    { label: t('Usage.CodeGenerated'), value: `+${dailySummary.codeGenerated.linesAdded} / -${dailySummary.codeGenerated.linesRemoved}` },
    { label: t('Usage.AcceptRate'), value: `${Math.round(dailySummary.fileDecisions.acceptRate * 100)}% (${dailySummary.fileDecisions.accepted}/${dailySummary.fileDecisions.accepted + dailySummary.fileDecisions.rejected})` },
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        id="usage-panel"
        showCloseButton
        className="top-0 right-0 left-auto h-full w-[330px] max-w-[92%] translate-x-0 translate-y-0 grid-rows-[auto_1fr] content-start gap-0 rounded-none border-l border-border bg-background p-0 ring-0 sm:max-w-[92%]"
        initialFocus={refreshRef}
      >
        <DialogHeader className="min-h-11 justify-center border-b border-border px-3 pr-12">
          <DialogTitle>{t('Usage.Title')}</DialogTitle>
        </DialogHeader>
      <div data-slot="usage-body" className="flex-1 overflow-y-auto p-3">
        <div
          data-slot="usage-section-title"
          className="pt-2 pb-1 text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase"
        >
          {t('Usage.Today')}
        </div>
        {metricsLoading && (
          <div data-slot="usage-empty" className="py-2 text-sm text-muted-foreground">
            {t('Usage.Loading')}
          </div>
        )}
        {!metricsLoading && !dailySummary && (
          <div data-slot="usage-empty" className="py-2 text-sm text-muted-foreground">
            {t('Usage.Empty')}
          </div>
        )}
        {dailySummary && (
          <div data-slot="usage-grid" className="flex flex-col gap-0.5">
            {rows.map((row) => (
              <div
                key={row.label}
                data-slot="usage-row"
                className="flex items-center justify-between border-b border-border py-1.5 text-sm"
              >
                <span data-slot="usage-label" className="text-muted-foreground">{row.label}</span>
                <span data-slot="usage-value" className="text-foreground tabular-nums">{row.value}</span>
              </div>
            ))}
          </div>
        )}
        {auditStats && (
          <>
            <div
              data-slot="usage-section-title"
              className="pt-2 pb-1 text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase"
            >
              {t('Usage.AuditTitle')}
            </div>
            <div data-slot="usage-grid" className="flex flex-col gap-0.5">
              <div data-slot="usage-row" className="flex items-center justify-between border-b border-border py-1.5 text-sm">
                <span data-slot="usage-label" className="text-muted-foreground">{t('Usage.AuditEvents')}</span>
                <span data-slot="usage-value" className="text-foreground tabular-nums">{auditStats.totalEvents}</span>
              </div>
              <div data-slot="usage-row" className="flex items-center justify-between border-b border-border py-1.5 text-sm">
                <span data-slot="usage-label" className="text-muted-foreground">{t('Usage.AuditSessions')}</span>
                <span data-slot="usage-value" className="text-foreground tabular-nums">{auditStats.sessionCount}</span>
              </div>
              <div data-slot="usage-row" className="flex items-center justify-between border-b border-border py-1.5 text-sm">
                <span data-slot="usage-label" className="text-muted-foreground">{t('Usage.AuditErrors')}</span>
                <span data-slot="usage-value" className="text-foreground tabular-nums">{auditStats.errorCount}</span>
              </div>
              <div data-slot="usage-row" className="flex items-center justify-between border-b border-border py-1.5 text-sm">
                <span data-slot="usage-label" className="text-muted-foreground">{t('Usage.AuditFileSize')}</span>
                <span data-slot="usage-value" className="text-foreground tabular-nums">{formatBytes(auditStats.fileSize)}</span>
              </div>
            </div>
          </>
        )}
        <button
          ref={refreshRef}
          type="button"
          data-slot="usage-refresh"
          className="mt-3 cursor-pointer rounded-md border border-border bg-muted px-2.5 py-[7px] font-sans text-sm text-foreground hover:border-primary"
          onClick={() => fetchDailySummary()}
        >
          {t('Usage.Refresh')}
        </button>
      </div>
      </DialogContent>
    </Dialog>
  );
}
