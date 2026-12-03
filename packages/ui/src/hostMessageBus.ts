/**
 * Central Host → Webview message bus (pure leaf module: zero local UI imports).
 *
 * Attaches a single `window.addEventListener('message', ...)` listener lazily
 * while at least one subscriber is active, normalizes incoming envelopes/batches
 * once per `MessageEvent`, and fans out strongly-typed `HostToWebviewMessage`
 * items to all subscribers (RPC client, Zustand store hook, changes editor,
 * desktop workbench panes, etc.).
 */
import { normalizeHostMessages, type HostToWebviewMessage } from '@vcoder/shared';

export type HostMessageListener = (message: HostToWebviewMessage) => void;
export type HostDispatchMeasurer = (messageCount: number, fn: () => void) => void;

const subscribers = new Set<HostMessageListener>();
let attached = false;
let protocolMismatchWarned = false;
let dispatchMeasurer: HostDispatchMeasurer | null = null;

export function setHostDispatchMeasurer(measurer: HostDispatchMeasurer | null): void {
  dispatchMeasurer = measurer;
}

function onWindowMessage(event: MessageEvent<unknown>): void {
  if (subscribers.size === 0) return;

  const normalized = normalizeHostMessages(event.data);
  for (const diagnostic of normalized.diagnostics.slice(0, 3)) {
    console.warn(`[VCoder] Dropping invalid host message at ${diagnostic.path}: ${diagnostic.error}`);
  }
  if (!protocolMismatchWarned && normalized.protocolMismatches.length > 0) {
    protocolMismatchWarned = true;
    const mismatch = normalized.protocolMismatches[0];
    console.warn(
      `[VCoder] Bridge protocol version mismatch: host=${mismatch.actual}, webview=${mismatch.expected}`,
    );
  }
  if (normalized.messages.length === 0) return;

  const fanout = () => {
    const snapshot = Array.from(subscribers);
    for (const message of normalized.messages) {
      for (const listener of snapshot) {
        if (subscribers.has(listener)) {
          listener(message);
        }
      }
    }
  };

  if (dispatchMeasurer) {
    dispatchMeasurer(normalized.messages.length, fanout);
  } else {
    fanout();
  }
}

export function subscribeHostMessages(listener: HostMessageListener): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  subscribers.add(listener);
  if (!attached) {
    window.addEventListener('message', onWindowMessage);
    attached = true;
  }

  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0 && attached) {
      window.removeEventListener('message', onWindowMessage);
      attached = false;
      protocolMismatchWarned = false;
    }
  };
}
