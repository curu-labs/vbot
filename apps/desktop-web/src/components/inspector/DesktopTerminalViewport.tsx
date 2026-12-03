/** A persistent emulator per PTY; hidden tabs keep their screen and scrollback. */
import { useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { cn } from '@vcoder/ui/lib/utils';
import { getDesktopPty, type TerminalInstance } from './inspectorUtils';

export function DesktopTerminalViewport({ terminal, visible }: { terminal: TerminalInstance; visible: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const emulatorRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const writtenRef = useRef(0);
  const clearRef = useRef(terminal.clearVersion ?? 0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]).then(([{ Terminal }, { FitAddon }]) => {
      if (disposed || !hostRef.current) return;
      const host = hostRef.current;
      const emulator = new Terminal({ cursorBlink: true, scrollback: 5000, fontSize: 12, screenReaderMode: true });
      const fit = new FitAddon();
      emulator.loadAddon(fit);
      emulator.open(host);
      emulatorRef.current = emulator;
      fitRef.current = fit;
      writtenRef.current = 0;
      const syncTheme = () => {
        const style = getComputedStyle(host);
        emulator.options.theme = {
          background: style.getPropertyValue('--vc-background').trim() || '#faf9f5',
          foreground: style.getPropertyValue('--vc-foreground').trim() || '#1f2937',
          cursor: style.getPropertyValue('--vc-primary').trim() || '#d97757',
        };
        emulator.options.fontFamily = style.getPropertyValue('--vc-font-mono').trim() || 'monospace';
      };
      syncTheme();
      const input = emulator.onData((data) => getDesktopPty()?.write(terminal.id, data));
      const resize = emulator.onResize(({ cols, rows }) => getDesktopPty()?.resize(terminal.id, cols, rows));
      const observer = new ResizeObserver(() => {
        if (host.clientWidth && host.clientHeight) fit.fit();
      });
      observer.observe(host);
      const themeObserver = new MutationObserver(syncTheme);
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      cleanup = () => {
        observer.disconnect(); themeObserver.disconnect(); input.dispose(); resize.dispose(); emulator.dispose();
        emulatorRef.current = null; fitRef.current = null;
      };
      setReady(true);
    }).catch((reason: unknown) => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; cleanup?.(); };
  }, [terminal.id]);

  useEffect(() => {
    const emulator = emulatorRef.current;
    if (!ready || !emulator) return;
    if (clearRef.current !== (terminal.clearVersion ?? 0)) {
      emulator.clear();
      writtenRef.current = 0;
      clearRef.current = terminal.clearVersion ?? 0;
    }
    const length = terminal.outputLength ?? 0;
    const delta = length - writtenRef.current;
    if (delta > 0) emulator.write((terminal.rawOutput ?? '').slice(-delta));
    writtenRef.current = length;
    emulator.options.disableStdin = terminal.exited;
  }, [ready, terminal.rawOutput, terminal.outputLength, terminal.clearVersion, terminal.exited]);

  useEffect(() => {
    if (ready && visible) fitRef.current?.fit();
  }, [ready, visible]);

  return (
    <div
      data-slot="terminal-viewport"
      hidden={!visible}
      className={cn(
        'min-h-0 flex-1 overflow-hidden bg-background [&[hidden]]:hidden',
        !visible && 'hidden',
      )}
    >
      <div
        ref={hostRef}
        data-slot="terminal-viewport-screen"
        className="vc-xterm-host h-full w-full"
        aria-label={terminal.title}
      />
      {error && (
        <p data-slot="terminal-viewport-error" role="alert" className="m-0 px-2.5 py-1.5 text-xs text-destructive">
          Terminal renderer: {error}
        </p>
      )}
    </div>
  );
}
