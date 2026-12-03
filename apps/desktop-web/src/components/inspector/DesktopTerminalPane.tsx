/**
 * DesktopTerminalPane —— 桌面端工作台 Terminal 页签：多实例 PTY 终端、@terminal 输出引用、Ctrl+C 中断与历史命令导航。
 */
import { Folder, Plus, Terminal, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { cn } from '@vcoder/ui/lib/utils';
import { DesktopTerminalViewport } from './DesktopTerminalViewport';
import type { TerminalInstance } from './inspectorUtils';

export interface DesktopTerminalPaneProps {
  terminals: TerminalInstance[];
  activeTerminal: TerminalInstance | null;
  onSelectTerminal: (id: string) => void;
  onSpawnTerminal: () => void;
  onQuoteTerminalOutput: () => void;
  onInterruptTerminal: () => void;
  onClearTerminal: () => void;
  onKillTerminal: (id: string) => void;
  onSendCommand: (cmd: string) => void;
  terminalInput: string;
  onChangeTerminalInput: (val: string) => void;
  effectiveCwd: string;
  terminalError: string | null;
  visible?: boolean;
  currentCwd?: string;
  currentSessionId?: string | null;
}

export function DesktopTerminalPane({
  terminals,
  activeTerminal,
  onSelectTerminal,
  onSpawnTerminal,
  onQuoteTerminalOutput,
  onInterruptTerminal,
  onClearTerminal,
  onKillTerminal,
  onSendCommand,
  terminalInput,
  onChangeTerminalInput,
  effectiveCwd,
  terminalError,
  visible = true,
  currentCwd,
  currentSessionId,
}: DesktopTerminalPaneProps) {
  const { language } = useI18n();
  const zh = language === 'zh-CN';
  const ownerMismatch = activeTerminal && (activeTerminal.cwd !== currentCwd || activeTerminal.sessionId !== currentSessionId);
  const label = (cn: string, en: string) => zh ? cn : en;
  const launchDirectoryLabel = language === 'zh-CN' ? '启动目录' : 'Launch directory';
  const directoryNote = language === 'zh-CN' ? '不追踪 shell 内 cd' : 'Does not track shell cd commands';
  const [histories, setHistories] = useState<Record<string, string[]>>({});
  const commandHistory = histories[activeTerminal?.id ?? ''] ?? [];
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const terminalOutputRef = useRef<HTMLPreElement>(null);
  const terminalInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => terminalInputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, [visible]);

  useEffect(() => {
    if (visible && terminalOutputRef.current) {
      terminalOutputRef.current.scrollTop =
        terminalOutputRef.current.scrollHeight;
    }
  }, [activeTerminal?.output, visible]);

  const submitCommand = () => {
    const cmd = terminalInput;
    if (!cmd.trim()) return;
    if (cmd.trim()) {
      setHistories((prev) => ({ ...prev, [activeTerminal?.id ?? '']: [...commandHistory.slice(-49), cmd] }));
    }
    setHistoryIndex(-1);
    onSendCommand(cmd);
  };

  const miniBtnCls =
    'inline-flex h-[22px] items-center justify-center rounded-sm border border-border bg-card px-[7px] font-sans text-xs text-secondary-foreground hover:enabled:bg-accent hover:enabled:text-foreground disabled:cursor-default disabled:opacity-45 [--ico-sz:11px] [&_svg]:size-[11px]';
  const iconBtnCls =
    'inline-flex size-6 shrink-0 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [--ico-sz:13px] [&_svg]:size-[13px]';

  return (
    <div
      data-slot="inspector-terminal-pane"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div
        data-slot="inspector-subbar"
        className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border bg-background px-2.5 py-1.5"
      >
        <div
          data-slot="terminal-tabs"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {terminals.map((term) => {
            const active = activeTerminal?.id === term.id;
            return (
              <button
                key={term.id}
                type="button"
                data-slot="terminal-tab"
                data-terminal-id={term.id}
                data-active={active ? 'true' : 'false'}
                className={cn(
                  'inline-flex h-6 shrink-0 items-center gap-[5px] rounded-sm border border-transparent bg-transparent px-2 font-mono text-xs text-muted-foreground [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0',
                  active && 'border-border bg-muted text-foreground',
                )}
                onClick={() => {
                  setHistoryIndex(-1);
                  onSelectTerminal(term.id);
                }}
                title={`${term.cwd} · ${term.sessionId ?? label('未绑定会话', 'No conversation')}`}
                aria-pressed={active}
              >
                <Terminal />
                <span>{term.title}</span>
                {term.exited && (
                  <span
                    data-slot="terminal-exit-badge"
                    className="rounded-[3px] bg-muted px-1 text-[9.5px] text-warning"
                  >
                    exit {term.exitCode ?? 0}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            data-slot="terminal-new-btn"
            className={iconBtnCls}
            onClick={onSpawnTerminal}
            title={label('在当前任务目录新建终端', 'New terminal in current task directory')}
            aria-label={label('在当前任务目录新建终端', 'New terminal in current task directory')}
          >
            <Plus />
          </button>
        </div>
        <div data-slot="terminal-actions" className="flex items-center gap-1">
          <button
            type="button"
            data-slot="terminal-quote-btn"
            data-testid="terminal-quote-output-btn"
            className={miniBtnCls}
            onClick={onQuoteTerminalOutput}
            title="Quote recent terminal output into Composer (@terminal)"
          >
            @terminal
          </button>
          <button
            type="button"
            data-slot="terminal-interrupt-btn"
            className={miniBtnCls}
            onClick={onInterruptTerminal}
            disabled={!activeTerminal || activeTerminal.exited}
            title="Send Ctrl+C Interrupt"
          >
            ^C
          </button>
          <button
            type="button"
            data-slot="terminal-clear-btn"
            className={miniBtnCls}
            onClick={onClearTerminal}
            disabled={!activeTerminal}
            title="Clear Output"
          >
            Clear
          </button>
          {activeTerminal && (
            <button
              type="button"
              data-slot="terminal-kill-btn"
              className={iconBtnCls}
              onClick={() => onKillTerminal(activeTerminal.id)}
              title="Kill Terminal"
              aria-label="Kill Terminal"
            >
              <Trash2 />
            </button>
          )}
        </div>
      </div>

      {effectiveCwd && (
        <div
          data-slot="terminal-cwd"
          className="flex shrink-0 items-center gap-1.5 truncate border-b border-border bg-card px-2.5 py-1 font-mono text-[10.5px] text-muted-foreground [--ico-sz:11px] [&_svg]:size-[11px] [&_svg]:shrink-0"
          title={`${launchDirectoryLabel}: ${effectiveCwd} (${directoryNote})`}
        >
          <Folder />
          <span className="truncate">
            {launchDirectoryLabel}: {effectiveCwd}
          </span>
        </div>
      )}

      {ownerMismatch && (
        <div
          data-slot="terminal-owner-note"
          className="bg-background px-2.5 py-[5px] text-xs wrap-anywhere text-muted-foreground"
          role="status"
        >
          {label(
            '这是其他任务的终端；输入会发送到此终端。当前任务目录：',
            'This terminal belongs to another task; input goes to this shell. Current task directory: ',
          )}
          {currentCwd}
        </div>
      )}
      {activeTerminal?.mode !== 'pty' && (
        <div
          data-slot="terminal-owner-note"
          className="bg-background px-2.5 py-[5px] text-xs wrap-anywhere text-muted-foreground"
        >
          {label(
            '命令模式：原生 PTY 不可用，不支持全屏交互程序。',
            'Command mode: native PTY unavailable; full-screen programs are not supported.',
          )}
        </div>
      )}

      {terminalError && (
        <div
          data-slot="terminal-error"
          className="shrink-0 bg-destructive-subtle px-2.5 py-1.5 text-[11.5px] text-destructive"
          role="alert"
        >
          {terminalError}
        </div>
      )}

      {terminals
        .filter((term) => term.mode === 'pty')
        .map((term) => (
          <DesktopTerminalViewport
            key={term.id}
            terminal={term}
            visible={visible && activeTerminal?.id === term.id}
          />
        ))}
      {activeTerminal?.mode !== 'pty' && (
        <pre
          ref={terminalOutputRef}
          data-slot="terminal-output"
          className="m-0 min-h-0 flex-1 overflow-auto bg-background px-3 py-2.5 font-mono text-[11.5px] leading-normal break-all whitespace-pre-wrap text-foreground"
          data-testid="desktop-terminal-output"
          onClick={() => terminalInputRef.current?.focus()}
        >
          {activeTerminal?.output ||
            'Ready. Type a shell command below and press Enter.\n'}
        </pre>
      )}

      <div
        data-slot="terminal-input-row"
        className="flex shrink-0 items-center gap-1.5 border-t border-border bg-card px-2.5 py-1.5"
      >
        <span
          data-slot="terminal-prompt"
          className="font-mono text-sm font-bold text-primary"
        >
          $
        </span>
        <input
          ref={terminalInputRef}
          type="text"
          data-slot="terminal-input"
          className="h-[26px] min-w-0 flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-[11.5px] text-foreground outline-none focus:border-primary"
          aria-label={label('发送命令到选中终端', 'Send command to selected terminal')}
          placeholder={label('发送命令到选中终端…', 'Send command to selected terminal…')}
          value={terminalInput}
          onChange={(e) => onChangeTerminalInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              submitCommand();
            } else if (e.key === 'c' && e.ctrlKey) {
              e.preventDefault();
              onInterruptTerminal();
            } else if (e.key === 'ArrowUp') {
              if (commandHistory.length === 0) return;
              e.preventDefault();
              const nextIdx =
                historyIndex < 0
                  ? commandHistory.length - 1
                  : Math.max(0, historyIndex - 1);
              setHistoryIndex(nextIdx);
              onChangeTerminalInput(commandHistory[nextIdx] ?? '');
            } else if (e.key === 'ArrowDown') {
              if (historyIndex < 0) return;
              e.preventDefault();
              const nextIdx = historyIndex + 1;
              if (nextIdx >= commandHistory.length) {
                setHistoryIndex(-1);
                onChangeTerminalInput('');
              } else {
                setHistoryIndex(nextIdx);
                onChangeTerminalInput(commandHistory[nextIdx] ?? '');
              }
            }
          }}
        />
        <button
          type="button"
          data-slot="terminal-run-btn"
          className={cn(miniBtnCls, 'hover:enabled:border-success hover:enabled:text-success')}
          onClick={submitCommand}
        >
          {label('运行', 'Run')}
        </button>
      </div>
    </div>
  );
}
