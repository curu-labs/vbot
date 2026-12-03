/**
 * DesktopInspector —— 桌面端右侧常驻可折叠工作台抽屉（借鉴 Zed / Delta 三栏架构）。
 *
 * 顶层负责三页签导航（Changes / Files / Terminal）与跨页签持久状态（已打开文件标签页、PTY 终端会话），
 * 具体面板实现按职责拆分为：
 * 1. DesktopChangesPane (⌥⇧D)：多基线变更对比 + Multi-Buffer 连续流 + Worktree Sync / Commit
 * 2. DesktopFilesPane   (⌥⇧F)：虚拟滚动文件树 + 多标签页代码/Markdown/图片预览
 * 3. DesktopTerminalPane(⌃`) ：多实例 PTY 终端 + @terminal 引用 + 历史命令导航
 */
import { Diff, Folder, Terminal, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '@vcoder/ui/store/useStore';
import { shallow } from '@vcoder/ui/store/createStore';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { fetchWorkspaceEntries } from '@vcoder/ui/hostQueries';
import { Tabs, TabsList, TabsTrigger } from '@vcoder/ui/components/tabs';
import { cn } from '@vcoder/ui/lib/utils';
import type { FileViewerData } from '@vcoder/shared';
import {
  getDesktopPty,
  stripAnsiCodes,
  TREE_ROW_HEIGHT,
  TREE_VIRTUALIZE_THRESHOLD,
  type ChangesScope,
  type FlatTreeNode,
  type InspectorTab,
  type MultiBufferDiffEntry,
  type TerminalInstance,
} from './inspector/inspectorUtils';
import { DesktopChangesPane } from './inspector/DesktopChangesPane';
import { DesktopFilesPane } from './inspector/DesktopFilesPane';
import { DesktopTerminalPane } from './inspector/DesktopTerminalPane';

export {
  stripAnsiCodes,
  TREE_ROW_HEIGHT,
  TREE_VIRTUALIZE_THRESHOLD,
  type ChangesScope,
  type FlatTreeNode,
  type InspectorTab,
  type MultiBufferDiffEntry,
};

export interface DesktopInspectorProps {
  activeTab: InspectorTab | null;
  onSelectTab: (tab: InspectorTab) => void;
  onClose: () => void;
  terminalPortalTarget?: HTMLElement | null;
  terminalOpen?: boolean;
  onCloseTerminal?: () => void;
}

export function DesktopInspector({
  activeTab,
  onSelectTab,
  onClose,
  terminalPortalTarget,
  terminalOpen = false,
  onCloseTerminal,
}: DesktopInspectorProps) {
  const { t, language } = useI18n();
  const {
    viewer,
    setViewer,
    workspaceEntries,
    pendingFileChanges,
    currentSessionId,
    changeLedgerBySession,
    desktopWorkspaceState,
    currentWorktree,
  } = useStore(
    (s) => ({
      viewer: s.viewer,
      setViewer: s.setViewer,
      workspaceEntries: s.workspaceEntries,
      pendingFileChanges: s.pendingFileChanges,
      currentSessionId: s.currentSessionId,
      changeLedgerBySession: s.changeLedgerBySession,
      desktopWorkspaceState: s.desktopWorkspaceState,
      currentWorktree: s.currentWorktree,
    }),
    shallow,
  );

  const sessionLedger = useMemo(
    () => (currentSessionId ? changeLedgerBySession[currentSessionId] ?? [] : []),
    [changeLedgerBySession, currentSessionId],
  );
  const gitChanges = desktopWorkspaceState?.gitChanges ?? [];
  const upstreamChanges = desktopWorkspaceState?.upstreamChanges ?? [];
  const totalChangesBadge =
    pendingFileChanges.length ||
    sessionLedger.length ||
    gitChanges.length ||
    upstreamChanges.length;

  // ── Persistent Open File Tabs (across tab switches) ────────────────────────
  const [openTabs, setOpenTabs] = useState<FileViewerData[]>([]);

  useEffect(() => {
    if (activeTab === 'files' && workspaceEntries.length === 0) {
      fetchWorkspaceEntries(() => useStore.getState());
    }
  }, [activeTab, workspaceEntries.length]);

  useEffect(() => {
    if (!viewer) return;
    setOpenTabs((prev) => {
      const idx = prev.findIndex(
        (item) => item.path === viewer.path && item.mode === viewer.mode,
      );
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = viewer;
        return next;
      }
      return [...prev.slice(-11), viewer];
    });
  }, [viewer]);

  const handleSelectOpenTab = useCallback(
    (tab: FileViewerData) => {
      setViewer(tab);
    },
    [setViewer],
  );

  const handleCloseOpenTab = useCallback(
    (e: React.MouseEvent, tab: FileViewerData) => {
      e.stopPropagation();
      setOpenTabs((prev) => {
        const next = prev.filter(
          (item) => !(item.path === tab.path && item.mode === tab.mode),
        );
        if (viewer && viewer.path === tab.path && viewer.mode === tab.mode) {
          setViewer(next.length > 0 ? next[next.length - 1] : null);
        }
        return next;
      });
    },
    [viewer, setViewer],
  );

  // ── Persistent Terminal Sessions (across tab switches) ─────────────────────
  const [terminals, setTerminals] = useState<TerminalInstance[]>([]);
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const terminalCounterRef = useRef(0);
  const terminalCreationsRef = useRef(new Map<string, Promise<string | null>>());
  const earlyOutputRef = useRef(new Map<string, string>());
  const terminalOwnerMountedRef = useRef(true);
  const terminalWasOpenRef = useRef(false);
  const terminalIsOpen = terminalPortalTarget ? terminalOpen : activeTab === 'terminal';
  const terminalsRef = useRef<TerminalInstance[]>([]);
  terminalsRef.current = terminals;

  const effectiveCwd =
    (currentWorktree?.sessionId === currentSessionId ? currentWorktree?.path : '') || desktopWorkspaceState?.workspaceRoot || '';
  const terminalScope = JSON.stringify([effectiveCwd, currentSessionId]);
  const terminalScopeRef = useRef(terminalScope);
  terminalScopeRef.current = terminalScope;

  useEffect(() => {
    terminalOwnerMountedRef.current = true;
    return () => {
      terminalOwnerMountedRef.current = false;
      const pty = getDesktopPty();
      if (!pty) return;
      for (const term of terminalsRef.current) {
        if (!term.exited) pty.kill(term.id);
      }
    };
  }, []);

  useEffect(() => {
    const pty = getDesktopPty();
    if (!pty) return;
    const offData = pty.onData((id, rawData) => {
      const cleaned = stripAnsiCodes(rawData);
      if (terminalCreationsRef.current.size > 0 && !terminalsRef.current.some((term) => term.id === id)) {
        earlyOutputRef.current.set(id, ((earlyOutputRef.current.get(id) ?? '') + rawData).slice(-80_000));
      }
      setTerminals((prev) =>
        prev.map((term) => {
          if (term.id !== id) return term;
          const nextOutput = (term.output + cleaned).slice(-80_000);
          return { ...term, output: nextOutput, rawOutput: ((term.rawOutput ?? '') + rawData).slice(-80_000), outputLength: (term.outputLength ?? 0) + rawData.length };
        }),
      );
    });
    const offExit = pty.onExit((id, exitCode) => {
      setTerminals((prev) =>
        prev.map((term) =>
          term.id === id ? { ...term, exited: true, exitCode } : term,
        ),
      );
    });
    return () => {
      offData();
      offExit();
    };
  }, []);

  const spawnTerminal = useCallback(
    async (initialCommand?: string, execute = false) => {
      const pty = getDesktopPty();
      if (!pty) {
        setTerminalError(
          'Desktop PTY bridge is not available in this environment.',
        );
        return null;
      }
      // Opening the dock and a code-block run event can arrive in one render.
      // Share preparation, but deliver each caller's command only once afterwards.
      if (!terminalCreationsRef.current.has(terminalScope)) {
        setTerminalError(null);
        const creationCwd = effectiveCwd;
        const creation = (async () => {
          try {
            const res = await pty.create(undefined, [], {
              cwd: creationCwd || undefined,
            });
            if (!terminalOwnerMountedRef.current) {
              if (res.id) pty.kill(res.id);
              return null;
            }
            if (res.error || !res.id) {
              setTerminalError(res.error ?? 'Failed to start terminal session');
              return null;
            }
            const idx = ++terminalCounterRef.current;
            const newTerm: TerminalInstance = {
              id: res.id,
              title: `shell #${idx}`,
              cwd: res.cwd || creationCwd || '~',
              sessionId: currentSessionId,
              mode: res.mode ?? 'pipe',
              input: '',
              rawOutput: earlyOutputRef.current.get(res.id) ?? '',
              outputLength: (earlyOutputRef.current.get(res.id) ?? '').length,
              output: stripAnsiCodes(earlyOutputRef.current.get(res.id) ?? ''),
              exited: false,
            };
            earlyOutputRef.current.delete(res.id);
            terminalsRef.current = [...terminalsRef.current, newTerm];
            setTerminals((prev) => [...prev, newTerm]);
            if (terminalScopeRef.current === terminalScope) setActiveTerminalId(res.id);
            return res.id;
          } catch (error) {
            if (terminalOwnerMountedRef.current) {
              setTerminalError(error instanceof Error ? error.message : 'Failed to start terminal session');
            }
            return null;
          }
        })();
        terminalCreationsRef.current.set(terminalScope, creation);
        void creation.finally(() => {
          if (terminalCreationsRef.current.get(terminalScope) === creation) terminalCreationsRef.current.delete(terminalScope);
        });
      }
      const id = await terminalCreationsRef.current.get(terminalScope);
      if (id && initialCommand && terminalOwnerMountedRef.current) {
        if (execute) pty.write(id, `${initialCommand}\n`);
        else setTerminals((prev) => prev.map((term) => term.id === id ? { ...term, input: initialCommand } : term));
      }
      return id ?? null;
    },
    [effectiveCwd, currentSessionId, terminalScope],
  );

  useEffect(() => {
    const justOpened = terminalIsOpen && !terminalWasOpenRef.current;
    terminalWasOpenRef.current = terminalIsOpen;
    if (justOpened && terminals.length === 0) void spawnTerminal();
  }, [terminalIsOpen, terminals.length, spawnTerminal]);

  const activeTerminal = useMemo(
    () =>
      terminals.find((term) => term.id === activeTerminalId) ??
      terminals[0] ??
      null,
    [terminals, activeTerminalId],
  );

  useEffect(() => {
    const onRunInTerminal = (event: Event) => {
      const detail = (
        event as CustomEvent<{ code?: string; execute?: boolean }>
      ).detail;
      const code = detail?.code?.trim();
      if (!code) return;
      onSelectTab('terminal');
      // Code actions get a fresh shell in the source task's directory. Reusing a
      // shell whose user may have run cd cannot guarantee that execution location.
      void spawnTerminal(code, Boolean(detail?.execute));
    };
    window.addEventListener('vcoder:desktopTerminalRun', onRunInTerminal);
    return () =>
      window.removeEventListener('vcoder:desktopTerminalRun', onRunInTerminal);
  }, [onSelectTab, spawnTerminal]);

  const setTerminalInput = useCallback((input: string) => {
    if (!activeTerminal) return;
    setTerminals((prev) => prev.map((term) => term.id === activeTerminal.id ? { ...term, input } : term));
  }, [activeTerminal]);
  const terminalInput = activeTerminal?.input ?? '';

  const handleSendTerminalCommand = useCallback(
    (cmd: string) => {
      const pty = getDesktopPty();
      if (!pty) return;
      if (!activeTerminal || activeTerminal.exited) {
        void spawnTerminal(cmd, true);
        setTerminalInput('');
        return;
      }
      setTerminals((prev) =>
        prev.map((term) =>
          term.id === activeTerminal.id
            ? { ...term, output: term.mode === 'pty' ? term.output : `${term.output}$ ${cmd}\n` }
            : term,
        ),
      );
      pty.write(activeTerminal.id, `${cmd}\n`);
      setTerminalInput('');
    },
    [activeTerminal, spawnTerminal, setTerminalInput],
  );

  const handleInterruptTerminal = useCallback(() => {
    const pty = getDesktopPty();
    if (!pty || !activeTerminal || activeTerminal.exited) return;
    pty.write(activeTerminal.id, '\x03');
  }, [activeTerminal]);

  const handleClearTerminal = useCallback(() => {
    if (!activeTerminal) return;
    setTerminals((prev) =>
      prev.map((term) =>
        term.id === activeTerminal.id ? { ...term, output: '', rawOutput: '', outputLength: 0, clearVersion: (term.clearVersion ?? 0) + 1 } : term,
      ),
    );
  }, [activeTerminal]);

  const handleKillTerminal = useCallback(
    (id: string) => {
      const pty = getDesktopPty();
      pty?.kill(id);
      setTerminals((prev) => {
        const next = prev.filter((term) => term.id !== id);
        if (activeTerminalId === id) {
          setActiveTerminalId(next.length > 0 ? next[next.length - 1].id : null);
        }
        return next;
      });
    },
    [activeTerminalId],
  );

  const handleQuoteTerminalOutput = useCallback(() => {
    const raw = activeTerminal?.output ?? '';
    const lines = raw.trimEnd().split('\n');
    const tail =
      lines.slice(-60).join('\n').slice(-2500).trim() ||
      '(no terminal output yet)';
    const label = `${activeTerminal?.title ?? 'shell'} · ${language === 'zh-CN' ? '启动目录' : 'Launch directory'}: ${activeTerminal?.cwd ?? (language === 'zh-CN' ? '未知' : 'Unknown')}`;
    const text = `@terminal (${label} · ${activeTerminal?.id ?? ''} · ${language === 'zh-CN' ? '最近输出（最多60行/2500字符）' : 'Recent output (up to 60 lines/2500 characters)'})\n\`\`\`text\n${tail}\n\`\`\``;
    useStore.getState().appendToComposerDraft(text);
  }, [activeTerminal, language]);

  const terminalPane = (
    <DesktopTerminalPane
      terminals={terminals}
      activeTerminal={activeTerminal}
      onSelectTerminal={setActiveTerminalId}
      onSpawnTerminal={() => void spawnTerminal()}
      onQuoteTerminalOutput={handleQuoteTerminalOutput}
      onInterruptTerminal={handleInterruptTerminal}
      onClearTerminal={handleClearTerminal}
      onKillTerminal={handleKillTerminal}
      onSendCommand={handleSendTerminalCommand}
      terminalInput={terminalInput}
      onChangeTerminalInput={setTerminalInput}
      effectiveCwd={activeTerminal?.cwd ?? effectiveCwd}
      terminalError={terminalError}
      visible={terminalIsOpen}
      currentCwd={effectiveCwd}
      currentSessionId={currentSessionId}
    />
  );

  const tabTriggerCls = (active: boolean) =>
    cn(
      'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-transparent bg-transparent px-2.5 font-sans text-sm font-medium text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground [--ico-sz:13px] [&_svg]:size-[13px] [&_svg]:shrink-0',
      active && 'border-border bg-muted text-foreground',
    );
  const badgeCls =
    'min-w-4 rounded-full bg-accent px-[5px] text-center text-2xs leading-[15px] font-semibold text-foreground';
  const closeBtnCls =
    'flex size-[26px] items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [--ico-sz:13px] [&_svg]:size-[13px]';

  return (
    <>
      <aside
        data-slot="desktop-inspector"
        data-tab={activeTab ?? undefined}
        className={cn(
          'flex h-full w-full min-w-[300px] flex-col overflow-hidden border-l border-border bg-secondary text-foreground',
          !activeTab && 'hidden',
        )}
        aria-label="Workbench Inspector"
        hidden={!activeTab}
        style={{ display: activeTab ? undefined : 'none' }}
      >
        {/* Top Tab Bar */}
        <div
          data-slot="inspector-header"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-2.5 py-1.5"
        >
          <Tabs
            value={activeTab ?? ''}
            onValueChange={(val) => onSelectTab(val as InspectorTab)}
            className="min-w-0 flex-1"
          >
            <TabsList className="flex min-w-0 flex-1 items-center gap-1">
              <TabsTrigger
                value="changes"
                data-slot="inspector-tab"
                data-tab="changes"
                data-active={activeTab === 'changes' ? 'true' : 'false'}
                className={tabTriggerCls(activeTab === 'changes')}
                title="Review Changes (⌥⇧D)"
              >
                <Diff />
                <span>{t('ChangesEditor.Title')}</span>
                {totalChangesBadge > 0 && (
                  <span data-slot="inspector-badge" className={badgeCls}>
                    {totalChangesBadge}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger
                value="files"
                data-slot="inspector-tab"
                data-tab="files"
                data-active={activeTab === 'files' ? 'true' : 'false'}
                className={tabTriggerCls(activeTab === 'files')}
                title="Project Files (⌥⇧F)"
              >
                <Folder />
                <span>{t('Viewer.File')}</span>
                {openTabs.length > 0 && (
                  <span data-slot="inspector-badge" className={badgeCls}>
                    {openTabs.length}
                  </span>
                )}
              </TabsTrigger>
              {!terminalPortalTarget && (
                <TabsTrigger
                  value="terminal"
                  data-slot="inspector-tab"
                  data-tab="terminal"
                  data-active={activeTab === 'terminal' ? 'true' : 'false'}
                  className={tabTriggerCls(activeTab === 'terminal')}
                  title="Terminal (⌃`)"
                >
                  <Terminal />
                  <span>Terminal</span>
                  {terminals.length > 0 && (
                    <span data-slot="inspector-badge" className={badgeCls}>
                      {terminals.filter((term) => !term.exited).length ||
                        terminals.length}
                    </span>
                  )}
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          <button
            type="button"
            data-slot="inspector-close"
            className={closeBtnCls}
            onClick={onClose}
            title={`${t('Common.Close')} (Shift+Esc)`}
            aria-label={t('Common.Close')}
          >
            <X />
          </button>
        </div>

        {activeTab === 'changes' && <DesktopChangesPane />}
        {activeTab === 'files' && (
          <DesktopFilesPane
            openTabs={openTabs}
            onSelectOpenTab={handleSelectOpenTab}
            onCloseOpenTab={handleCloseOpenTab}
          />
        )}
        {!terminalPortalTarget && activeTab === 'terminal' && terminalPane}
      </aside>
      {terminalPortalTarget &&
        createPortal(
          <section
            data-slot="desktop-terminal-dock"
            data-testid="desktop-terminal-dock"
            aria-label="Terminal dock"
            hidden={!terminalIsOpen}
            className={cn(
              'flex h-full min-h-0 flex-col bg-secondary text-foreground [&[hidden]]:hidden',
              !terminalIsOpen && 'hidden',
            )}
            style={{ display: terminalIsOpen ? 'flex' : 'none' }}
          >
            <div
              data-slot="inspector-header"
              className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-2.5 py-1.5"
            >
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground [--ico-sz:13px] [&_svg]:size-[13px]">
                <Terminal /> Terminal
              </span>
              <button
                type="button"
                data-slot="inspector-close"
                className={closeBtnCls}
                onClick={onCloseTerminal ?? onClose}
                title={t('Common.Close')}
                aria-label="Close terminal dock"
              >
                <X />
              </button>
            </div>
            {terminalPane}
          </section>,
          terminalPortalTarget,
        )}
    </>
  );
}
