import { useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { postMessage } from '../bridge';
import { cn } from '../lib/utils';
import { useI18n } from '../i18n/I18nProvider';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { Sparkles } from 'lucide-react';

interface TeamsPanelProps { visible: boolean; onClose: () => void; }

const PRIMARY_BTN =
  'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border-0 bg-primary px-3 py-[7px] font-sans text-sm font-semibold text-primary-foreground transition-all duration-150 hover:brightness-110';
const GHOST_BTN =
  'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-border bg-muted px-3 py-[7px] font-sans text-sm font-semibold text-foreground transition-all duration-150 hover:bg-accent';
const INPUT_CLASS =
  'rounded-xl border border-border bg-secondary px-2.5 py-[7px] font-sans text-sm text-foreground outline-none focus:border-primary';

export function TeamsPanel({ visible, onClose }: TeamsPanelProps) {
  const { t } = useI18n();
  const experimentalAgentTeams = useStore((s) => s.experimentalAgentTeams);
  const setExperimentalAgentTeams = useStore((s) => s.setExperimentalAgentTeams);
  const activeTeams = useStore((s) => s.activeTeams);
  const [teamName, setTeamName] = useState('');
  const [teamDesc, setTeamDesc] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const initialRef = useRef<HTMLButtonElement>(null);
  if (!visible) return null;

  const handleCreateTeam = () => {
    if (!teamName.trim()) return;
    postMessage({ type: 'send', content: `${teamName.trim()}${teamDesc.trim() ? ` (${teamDesc.trim()})` : ''}`, attachments: [] });
    setTeamName(''); setTeamDesc(''); setShowCreateForm(false); onClose();
  };
  const teams = [...activeTeams.values()];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        id="teams-panel"
        showCloseButton
        className="top-0 right-0 left-auto h-full w-[330px] max-w-[92%] translate-x-0 translate-y-0 grid-rows-[auto_auto_minmax(0,1fr)] content-start gap-0 rounded-none border-l border-border bg-background p-0 ring-0 sm:max-w-[92%]"
        initialFocus={initialRef}
      >
        <DialogHeader className="min-h-11 justify-center border-b border-border px-3 pr-12">
          <DialogTitle>{t('V2.Teams.Title')}</DialogTitle>
        </DialogHeader>
      <div data-slot="teams-badge-row" className="px-3 pt-2 pb-0">
        <span
          data-slot="teams-badge"
          className="rounded-full border border-border px-1.5 py-px text-xs font-bold tracking-[0.05em] text-primary"
        >
          {t('V2.Teams.ExperimentalBadge')}
        </span>
      </div>
      <div data-slot="teams-body" className="min-h-0 overflow-y-auto p-3">
        {!experimentalAgentTeams ? (
          <div data-slot="teams-enable" className="flex flex-col gap-2 p-3">
            <p className="m-0 font-mono text-xs leading-[1.7] text-muted-foreground">
              {t('V2.Teams.EnableDesc')}
            </p>
            <button
              ref={initialRef}
              type="button"
              data-slot="teams-enable-btn"
              className={PRIMARY_BTN}
              onClick={() => setExperimentalAgentTeams(true)}
            >
              {t('V2.Teams.Enable')}
            </button>
          </div>
        ) : (
          <>
            <div data-slot="teams-section" className="pb-2">
              <div data-slot="teams-section-head" className="flex items-center justify-between py-2">
                <span
                  data-slot="teams-section-title"
                  className="pt-2 pb-1 text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase"
                >
                  {t('V2.Teams.CreateTeam')}
                </span>
                <button
                  ref={initialRef}
                  type="button"
                  data-slot="teams-create-toggle"
                  className={GHOST_BTN}
                  onClick={() => setShowCreateForm((value) => !value)}
                  aria-expanded={showCreateForm}
                >
                  {showCreateForm ? '−' : '+'}
                </button>
              </div>
              {showCreateForm && (
                <div data-slot="teams-form" className="flex flex-col gap-1">
                  <input
                    data-slot="teams-input"
                    className={INPUT_CLASS}
                    placeholder={t('V2.Teams.NamePlaceholder')}
                    value={teamName}
                    onChange={(event) => setTeamName(event.target.value)}
                  />
                  <input
                    data-slot="teams-input"
                    className={INPUT_CLASS}
                    placeholder={t('V2.Teams.DescPlaceholder')}
                    value={teamDesc}
                    onChange={(event) => setTeamDesc(event.target.value)}
                  />
                  <button
                    type="button"
                    data-slot="teams-create-submit"
                    className={PRIMARY_BTN}
                    onClick={handleCreateTeam}
                  >
                    {t('V2.Teams.Create')}
                  </button>
                </div>
              )}
            </div>
            <div data-slot="teams-section" className="pb-2">
              <div
                data-slot="teams-section-title"
                className="pt-2 pb-1 text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase"
              >
                {t('V2.Teams.TeamsCount', teams.length)}
              </div>
              {teams.length === 0 && (
                <div data-slot="teams-empty" className="p-3 text-center font-mono text-xs text-muted-foreground">
                  {t('V2.Teams.NoTeams')}
                </div>
              )}
              {teams.map((team) => (
                <div
                  key={team.teamName}
                  data-slot="team-row"
                  className="mx-[-8px] mb-0.5 flex items-center gap-2 rounded-xl p-2 transition-colors duration-150 hover:bg-accent"
                >
                  <span className="flex text-primary [&_svg]:size-3.5">
                    <Sparkles size={14} />  
                  </span>
                  <div className="min-w-0 flex-1">
                    <div data-slot="team-name" className="text-sm text-foreground">{team.teamName}</div>
                    <div data-slot="team-desc" className="truncate text-xs text-muted-foreground">
                      {team.description || t('V2.Teams.MemberCount', team.members?.length ?? 0)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <button
              type="button"
              data-slot="teams-disable-btn"
              className={cn(GHOST_BTN, 'w-full')}
              onClick={() => setExperimentalAgentTeams(false)}
            >
              {t('V2.Teams.Disable')}
            </button>
          </>
        )}
      </div>
      </DialogContent>
    </Dialog>
  );
}

export default TeamsPanel;
