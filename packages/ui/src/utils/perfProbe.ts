/**
 * webview 侧性能采样（PERF-09 阶段 0）。
 *
 * 默认关闭；宿主开启 `vcoder.perf.enabled` 后发 `perfConfig` 消息启动。
 * 启动后按窗口统计长任务和宿主消息分发耗时，每个窗口用 `perfReport`
 * 发回宿主，与宿主快照合并输出。关闭时 `measureHostDispatch` 只多一次布尔判断。
 */
import { postMessage } from '../bridge';
import { setHostDispatchMeasurer } from '../hostMessageBus';
import type { PerfReportMessage, WebviewPerfStat } from '@vcoder/shared';

type Stat = WebviewPerfStat;

const emptyStat = (): Stat => ({ count: 0, totalMs: 0, maxMs: 0 });
const round = (n: number) => Math.round(n * 10) / 10;

function add(stat: Stat, ms: number): void {
  stat.count += 1;
  stat.totalMs += ms;
  if (ms > stat.maxMs) stat.maxMs = ms;
}

function finish(stat: Stat): Stat {
  return { count: stat.count, totalMs: round(stat.totalMs), maxMs: round(stat.maxMs) };
}

let active = false;
let windowStart = 0;
let longTasks = emptyStat();
let dispatch = emptyStat();
let dispatchMessages = 0;
let observer: PerformanceObserver | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function resetWindow(): void {
  windowStart = performance.now();
  longTasks = emptyStat();
  dispatch = emptyStat();
  dispatchMessages = 0;
}

function report(): void {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  const message: PerfReportMessage = {
    type: 'perfReport',
    data: {
      windowMs: Math.round(performance.now() - windowStart),
      longTasks: finish(longTasks),
      hostDispatch: { ...finish(dispatch), messages: dispatchMessages },
      ...(memory ? { heapUsedMb: round(memory.usedJSHeapSize / 1024 / 1024) } : {}),
    },
  };
  resetWindow();
  postMessage(message);
}

export function configureWebviewPerf(config: { enabled: boolean; windowMs?: number }): void {
  stopWebviewPerf();
  if (!config.enabled) return;
  active = true;
  setHostDispatchMeasurer(measureHostDispatch);
  resetWindow();
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) add(longTasks, entry.duration);
    });
    observer.observe({ type: 'longtask', buffered: false });
  } catch {
    observer = undefined; // 非 Chromium 环境（测试 / 浏览器预览）不支持 longtask。
  }
  timer = setInterval(report, config.windowMs ?? 10_000);
}

export function stopWebviewPerf(): void {
  if (!active) return;
  active = false;
  setHostDispatchMeasurer(null);
  observer?.disconnect();
  observer = undefined;
  if (timer) clearInterval(timer);
  timer = undefined;
}

/** 包住一次宿主 postMessage 的同步分发；未启用时直接执行。 */
export function measureHostDispatch(messageCount: number, fn: () => void): void {
  if (!active) {
    fn();
    return;
  }
  const start = performance.now();
  try {
    fn();
  } finally {
    add(dispatch, performance.now() - start);
    dispatchMessages += messageCount;
  }
}
