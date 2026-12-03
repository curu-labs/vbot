/**
 * 背鳍接力：消息流里的 ThinkingIndicator 挂载期间登记为"领游"，输入框的
 * WorkingIndicator 读取该状态，领游可见时让自己的背鳍停下，保证同一时刻只有一处在游。
 *
 * 用挂载计数而不是在输入框侧复刻"消息为空"的判断：无需耦合消息流与输入框的内部状态，
 * 计数能如实反映"消息流此刻有没有在游的背鳍"。
 */
import { useEffect, useSyncExternalStore } from 'react';

let leads = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => leads > 0;

/** 消息流侧：`enabled` 为 true 期间登记为领游。 */
export function useFinLead(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    leads++;
    emit();
    return () => {
      leads--;
      emit();
    };
  }, [enabled]);
}

/** 输入框侧：消息流此刻是否有领游背鳍。 */
export function useFinLeadVisible(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
