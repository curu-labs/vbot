/**
 * VBot Desktop App
 * Persistent AI Teammate workspace: Bot Roster + 1-on-1 Primary Session + Global Pending Inbox + Persistent Cloud Machine.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { useStore } from '@vcoder/ui/store/useStore';
import { postMessage } from '@vcoder/ui/bridge';
import { subscribeHostMessages } from '@vcoder/ui/hostMessageBus';
import { useHostMessages } from '@vcoder/ui/hooks/useHostMessages';
import { UIHostProvider } from '@vcoder/ui/context/UIHostContext';
import { cn } from '@vcoder/ui/lib/utils';
import { useBotWorkspace } from './botClient.ts';
import { BotCreatorModal } from './components/BotCreatorModal.tsx';
import { BotDetailDrawer, type BotDetailTab } from './components/BotDetailDrawer.tsx';
import { BotRosterSidebar } from './components/BotRosterSidebar.tsx';
import { DesktopChatStage } from './components/DesktopChatStage';
import { DesktopInspector, type InspectorTab } from './components/DesktopInspector';
import { DesktopCommandPalette } from './components/DesktopCommandPalette';
import { DesktopTakeoverModal } from './components/DesktopTakeoverModal.tsx';
import { PendingInboxModal } from './components/PendingInboxModal.tsx';
import { PlatformSettingsModal } from './components/PlatformSettingsModal.tsx';
import { useDesktopSidebar } from './useDesktopSidebar';

function App() {
  const { language } = useI18n();
  const zh = language === 'zh-CN';
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const {
    collapsed: sidebarCollapsed,
    toggle: toggleSidebar,
    expand: expandSidebar,
    reset: resetSidebar,
  } = useDesktopSidebar();
  const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(null);
  const [inspectorWidth, setInspectorWidth] = useState<number>(560);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(240);
  const [terminalPortalTarget, setTerminalPortalTarget] = useState<HTMLDivElement | null>(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [pendingInboxOpen, setPendingInboxOpen] = useState(false);
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [platformSettingsOpen, setPlatformSettingsOpen] = useState(false);
  const [botDetailOpen, setBotDetailOpen] = useState(false);
  const [botDetailTab, setBotDetailTab] = useState<BotDetailTab>('settings');
  const [takeoverState, setTakeoverState] = useState<{
    open: boolean;
    botId?: string;
    targetUrl?: string;
    autoAcquire?: boolean;
  }>({ open: false });
  const viewer = useStore((s) => s.viewer);

  const {
    controller,
    cloudSnap,
    bots,
    activeBot,
    templates,
    pendingItems,
    machineInfo,
    isBotUnread,
    refreshAll,
    selectBot,
    createBot,
    importBotSpec,
    importShareCode,
    updateBot,
    deleteBot,
    respondApproval,
    wakeMachine,
    handoffFork,
    saveConnection,
    loginWithSso,
  } = useBotWorkspace();
  const isDesktopHost = Boolean(cloudSnap.config.desktopMode);

  // Host messages → store: shared message bus for transcript, streaming, approvals, and diffs.
  useHostMessages();

  useEffect(() => {
    if (!viewer) return;
    setInspectorTab((prev) => {
      if (prev === 'changes' || prev === 'files') return prev;
      return viewer.mode === 'diff' ? 'changes' : 'files';
    });
  }, [viewer]);

  const toggleInspectorTab = useCallback((tab: InspectorTab) => {
    if (tab === 'terminal') {
      setTerminalOpen((prev) => !prev);
      return;
    }
    setInspectorTab((prev) => (prev === tab ? null : tab));
  }, []);

  const selectInspectorTab = useCallback((tab: InspectorTab) => {
    if (tab === 'terminal') setTerminalOpen(true);
    else setInspectorTab(tab);
  }, []);

  const executeDesktopAction = useCallback(
    (action: string) => {
      switch (action) {
        case 'toggleSidebar':
          toggleSidebar();
          break;
        case 'openChanges':
          setInspectorTab('changes');
          break;
        case 'openFiles':
          setInspectorTab('files');
          break;
        case 'openTerminal':
          setTerminalOpen(true);
          break;
        case 'openProject':
          postMessage({ type: 'executeCommand', command: 'desktop.selectWorkspace' });
          break;
        case 'newBot':
          setCreatorOpen(true);
          break;
        case 'openPendingInbox':
          setPendingInboxOpen(true);
          break;
        case 'newWorktree':
          expandSidebar();
          setTimeout(() => window.dispatchEvent(new CustomEvent('vcoder:openWorktreeCreator')), 20);
          break;
        case 'commandPalette':
          setCommandPaletteOpen((prev) => !prev);
          break;
        case 'resetLayout':
          resetSidebar();
          setBotDetailOpen(false);
          setInspectorWidth(560);
          setTerminalHeight(240);
          break;
      }
    },
    [expandSidebar, resetSidebar, toggleSidebar],
  );

  useEffect(() => {
    return subscribeHostMessages((message) => {
      if (message.type === 'desktopMenuAction' && typeof message.action === 'string') {
        executeDesktopAction(message.action);
      }
    });
  }, [executeDesktopAction]);

  useEffect(() => {
    const onQuickAction = (event: Event) => {
      const action = (event as CustomEvent<{ action?: string }>).detail?.action;
      if (action) executeDesktopAction(action);
    };
    const onTerminalRun = () => {
      setTerminalOpen(true);
    };
    window.addEventListener('vcoder:desktopQuickAction', onQuickAction);
    window.addEventListener('vcoder:desktopTerminalRun', onTerminalRun);
    return () => {
      window.removeEventListener('vcoder:desktopQuickAction', onQuickAction);
      window.removeEventListener('vcoder:desktopTerminalRun', onTerminalRun);
    };
  }, [executeDesktopAction]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if ((e.target as HTMLElement | null)?.closest('[role="dialog"], [role="alertdialog"]')) return;
      if (e.altKey && e.shiftKey && e.code === 'KeyD') {
        e.preventDefault();
        toggleInspectorTab('changes');
      } else if (e.altKey && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        toggleInspectorTab('files');
      } else if (e.altKey && e.shiftKey && e.code === 'KeyI') {
        e.preventDefault();
        setPendingInboxOpen((prev) => !prev);
      } else if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        toggleInspectorTab('terminal');
      } else if (
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.code === 'KeyK' || e.code === 'KeyP')
      ) {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === 'KeyB') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.shiftKey && e.key === 'Escape' && (inspectorTab !== null || terminalOpen || botDetailOpen)) {
        e.preventDefault();
        setInspectorTab(null);
        setTerminalOpen(false);
        setBotDetailOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [botDetailOpen, inspectorTab, terminalOpen, toggleInspectorTab, toggleSidebar]);

  useEffect(() => {
    postMessage({ type: 'listHistory' });
    postMessage({ type: 'getDesktopWorkspaceState' });
  }, []);

  const handleResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragCleanupRef.current?.();
      const startX = e.clientX;
      const startWidth = inspectorWidth;
      const onMove = (moveEvent: MouseEvent) => {
        const delta = startX - moveEvent.clientX;
        const maxWidth = Math.max(320, Math.floor(window.innerWidth * 0.6));
        const next = Math.min(maxWidth, Math.max(320, startWidth + delta));
        setInspectorWidth(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      dragCleanupRef.current = onUp;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [inspectorWidth],
  );

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const handleTerminalResize = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      dragCleanupRef.current?.();
      const startY = event.clientY;
      const startHeight = terminalHeight;
      const onMove = (move: MouseEvent) =>
        setTerminalHeight(
          Math.max(150, Math.min(window.innerHeight * 0.55, startHeight + startY - move.clientY)),
        );
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      dragCleanupRef.current = onUp;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [terminalHeight],
  );

  const handleRunInTerminal = useCallback((code: string, execute = false) => {
    setTerminalOpen(true);
    window.dispatchEvent(new CustomEvent('vcoder:desktopTerminalRun', { detail: { code, execute } }));
  }, []);

  const handleOpenBotDetail = useCallback(
    (botId?: string, tab: BotDetailTab = 'settings') => {
      if (botId) void selectBot(botId);
      setBotDetailTab(tab);
      setBotDetailOpen(true);
    },
    [selectBot],
  );

  return (
    <UIHostProvider
      hostType="desktop"
      canRunShellInTerminal={isDesktopHost}
      onQuickAction={executeDesktopAction}
      onRunInTerminal={handleRunInTerminal}
    >
      <div
        data-slot="desktop-app"
        className="flex h-full w-full flex-row overflow-hidden bg-background text-foreground [--vc-claude-content-max-width:900px] [--vc-content-gutter-x:clamp(12px,4cqw,28px)]"
      >
        <BotRosterSidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebar}
          bots={bots}
          activeBot={activeBot}
          pendingCount={pendingItems.length}
          machineInfo={machineInfo}
          connectionStatus={cloudSnap.connectionStatus}
          serverUrl={cloudSnap.config.serverUrl}
          authToken={cloudSnap.config.authToken}
          authState={cloudSnap.auth}
          desktopMode={isDesktopHost}
          lastError={cloudSnap.lastError}
          isBotUnread={isBotUnread}
          onSelectBot={(botId) => {
            void selectBot(botId);
          }}
          onOpenBotDetail={(botId) => handleOpenBotDetail(botId, 'settings')}
          onOpenNewBot={() => setCreatorOpen(true)}
          onOpenPendingInbox={() => setPendingInboxOpen(true)}
          onWakeMachine={wakeMachine}
          onSaveConnection={saveConnection}
          onLoginWithSso={loginWithSso}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenLocalFolder={() =>
            postMessage({ type: 'executeCommand', command: 'desktop.selectWorkspace' })
          }
          onShowEcosystem={() => {
            handleOpenBotDetail(activeBot?.bot_id, 'integrations');
          }}
          onOpenPlatformSettings={() => setPlatformSettingsOpen(true)}
        />

        <div
          data-slot="desktop-workspace"
          className="@container/workspace flex min-w-0 flex-1 flex-col"
        >
          <div
            data-slot="desktop-workbench"
            className="flex min-h-0 flex-1 overflow-hidden @max-[760px]/workspace:flex-col"
          >
            <div
              data-slot="desktop-main"
              className="flex h-full min-w-0 flex-1 flex-col overflow-hidden @max-[760px]/workspace:min-h-[180px]"
            >
              <DesktopChatStage
                sidebarCollapsed={sidebarCollapsed}
                onExpandSidebar={expandSidebar}
                activeInspectorTab={inspectorTab}
                terminalOpen={terminalOpen}
                onToggleInspectorTab={toggleInspectorTab}
                onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                activeBot={activeBot}
                bots={bots}
                botDetailOpen={botDetailOpen}
                onToggleBotDetail={() => setBotDetailOpen((v) => !v)}
                onOpenVaultIntegrations={() => {
                  setBotDetailTab('integrations');
                  setBotDetailOpen(true);
                }}
                onOpenTakeover={() =>
                  setTakeoverState({ open: true, botId: activeBot?.bot_id, autoAcquire: false })
                }
                onHandoffToBot={(toBotId) => {
                  if (activeBot) {
                    void handoffFork(activeBot.bot_id, toBotId);
                  }
                }}
                pendingCount={pendingItems.length}
                onOpenPendingInbox={() => setPendingInboxOpen(true)}
                desktopMode={isDesktopHost}
                onOpenPlatformSettings={() => setPlatformSettingsOpen(true)}
              />
            </div>

            {inspectorTab !== null && (
              <div
                role="separator"
                aria-orientation="vertical"
                tabIndex={0}
                aria-valuenow={inspectorWidth}
                aria-valuemin={320}
                aria-valuemax={Math.max(320, Math.floor(window.innerWidth * 0.6))}
                data-slot="desktop-inspector-resizer"
                className="z-10 w-1 shrink-0 cursor-col-resize bg-transparent transition-colors duration-100 hover:bg-primary focus-visible:bg-primary focus-visible:outline-none active:bg-primary @max-[760px]/workspace:hidden"
                aria-label={
                  zh
                    ? '调整审查区宽度，左右方向键调整，Home 恢复默认'
                    : 'Resize review pane; arrows adjust, Home resets'
                }
                onMouseDown={handleResizeStart}
                onDoubleClick={() => setInspectorWidth(560)}
                onKeyDown={(event) => {
                  if (event.key === 'Home') {
                    event.preventDefault();
                    setInspectorWidth(560);
                    return;
                  }
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                  event.preventDefault();
                  const step = event.key === 'ArrowLeft' ? 32 : -32;
                  setInspectorWidth((width) =>
                    Math.min(
                      Math.max(320, Math.floor(window.innerWidth * 0.6)),
                      Math.max(320, width + step),
                    ),
                  );
                }}
              />
            )}

            <div
              data-slot="desktop-inspector-shell"
              data-open={inspectorTab !== null ? 'true' : 'false'}
              hidden={inspectorTab === null}
              className={cn(
                'flex h-full max-w-[min(60vw,calc(100%-360px))] min-w-80 shrink-0 flex-col overflow-hidden @max-[760px]/workspace:h-[44%] @max-[760px]/workspace:w-full! @max-[760px]/workspace:max-w-full @max-[760px]/workspace:min-w-0 @max-[760px]/workspace:border-t @max-[760px]/workspace:border-border',
                inspectorTab === null && 'hidden',
              )}
              style={{ width: `${inspectorWidth}px` }}
            >
              <DesktopInspector
                activeTab={inspectorTab}
                onSelectTab={selectInspectorTab}
                onClose={() => setInspectorTab(null)}
                terminalPortalTarget={terminalPortalTarget}
                terminalOpen={terminalOpen}
                onCloseTerminal={() => setTerminalOpen(false)}
              />
            </div>

            <BotDetailDrawer
              open={botDetailOpen}
              bot={activeBot}
              initialTab={botDetailTab}
              controller={controller}
              machineInfo={machineInfo}
              canDelete={bots.length > 1}
              onClose={() => setBotDetailOpen(false)}
              onUpdateBot={updateBot}
              onDeleteBot={deleteBot}
            />
          </div>

          {terminalOpen && (
            <div
              role="separator"
              aria-orientation="horizontal"
              tabIndex={0}
              data-slot="desktop-terminal-resizer"
              className="h-1 shrink-0 cursor-row-resize bg-border hover:bg-primary focus-visible:bg-primary focus-visible:outline-none"
              aria-label={
                zh
                  ? '调整终端高度，上下方向键调整，Home 恢复默认'
                  : 'Resize terminal; arrows adjust, Home resets'
              }
              aria-valuenow={terminalHeight}
              aria-valuemin={150}
              aria-valuemax={Math.floor(window.innerHeight * 0.55)}
              onMouseDown={handleTerminalResize}
              onDoubleClick={() => setTerminalHeight(240)}
              onKeyDown={(event) => {
                if (event.key === 'Home') {
                  event.preventDefault();
                  setTerminalHeight(240);
                  return;
                }
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const step = event.key === 'ArrowUp' ? 24 : -24;
                setTerminalHeight((height) =>
                  Math.max(150, Math.min(window.innerHeight * 0.55, height + step)),
                );
              }}
            />
          )}

          <div
            ref={setTerminalPortalTarget}
            data-slot="desktop-terminal-dock-host"
            data-open={terminalOpen ? 'true' : 'false'}
            className={cn(
              'max-h-[55%] shrink-0 overflow-hidden border-t border-border [&_[data-slot=desktop-inspector]]:border-l-0 [&[hidden]]:hidden',
              !terminalOpen && 'hidden',
            )}
            hidden={!terminalOpen}
            style={{ height: terminalHeight }}
            data-testid="desktop-terminal-dock-host"
          />
        </div>

        <PendingInboxModal
          open={pendingInboxOpen}
          items={pendingItems}
          onClose={() => setPendingInboxOpen(false)}
          onJumpToBot={(botId, sessionId) => {
            setPendingInboxOpen(false);
            if (botId) {
              void selectBot(botId);
            } else if (sessionId) {
              void controller.openSession(sessionId);
            }
          }}
          onOpenTakeover={(botId, targetUrl) => {
            void selectBot(botId);
            setTakeoverState({ open: true, botId, targetUrl, autoAcquire: true });
          }}
          onRespondApproval={respondApproval}
        />

        <DesktopTakeoverModal
          open={takeoverState.open}
          bot={bots.find((b) => b.bot_id === takeoverState.botId) ?? activeBot}
          initialTargetUrl={takeoverState.targetUrl}
          autoAcquire={takeoverState.autoAcquire}
          controller={controller}
          onClose={() => setTakeoverState({ open: false })}
          onReleased={() => {
            void refreshAll(false);
          }}
        />

        <BotCreatorModal
          open={creatorOpen}
          templates={templates}
          machineInfo={machineInfo}
          controller={controller}
          onClose={() => setCreatorOpen(false)}
          onCreate={createBot}
          onImportSpec={importBotSpec}
          onImportShareCode={importShareCode}
        />

        <PlatformSettingsModal
          open={platformSettingsOpen}
          controller={controller}
          onClose={() => setPlatformSettingsOpen(false)}
        />

        <DesktopCommandPalette
          open={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
          onExecuteAction={executeDesktopAction}
        />
      </div>
    </UIHostProvider>
  );
}

export default App;
