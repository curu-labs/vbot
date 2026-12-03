/**
 * useChatStageController —— 聊天主舞台通用状态与副作用控制器 Hook。
 *
 * 供 VSCode 插件端（ChatView / App）与 Electron 桌面端（DesktopChatStage）共用，
 * 消除三处舞台组件重复编写的：
 * 1. 每 5 秒 `refreshContext` 上下文统计轮询；
 * 2. `Escape` 键中断运行中会话（可配置是否将 viewer 视为模态层拦截 Esc）；
 * 3. `vcoder:focus*` 焦点协调事件（待审变更条闪烁、输入区聚焦、悬浮审批卡闪烁）；
 * 4. 子代理工具调用按 `parentToolUseId` 聚合映射（`childToolCalls`）；
 * 5. 当前会话可见权限审批卡过滤（`visibleApproval`）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { postMessage } from '../bridge';
import { OPEN_SUBAGENT_VIEW_EVENT, type OpenSubagentViewDetail } from '../utils/subagentView';
import type { ToolCall } from '../types';

export interface UseChatStageControllerOptions {
  /**
   * 桌面端文件/Diff 查看器内嵌在右侧第三栏抽屉而非全屏遮罩，
   * 设为 true 时打开 viewer 不会阻止按 Esc 中断正在运行的会话。
   */
  ignoreViewerOnEscape?: boolean;
}

export function useChatStageController(options?: UseChatStageControllerOptions) {
  const ignoreViewerOnEscape = options?.ignoreViewerOnEscape ?? false;

  // 按字段挑选 + shallow：整 store 订阅会让每次流式冲刷都重渲染整个聊天区
  const selected = useStore(
    (s) => ({
      messages: s.messages,
      tasks: s.tasks,
      subagentRuns: s.subagentRuns,
      pendingApprovals: s.pendingApprovals,
      error: s.error,
      mgmtOpen: s.mgmtOpen,
      sessionHistoryOpen: s.sessionHistoryOpen,
      teamsOpen: s.teamsOpen,
      usageOpen: s.usageOpen,
      mgmtTab: s.mgmtTab,
      setMgmtOpen: s.setMgmtOpen,
      setSessionHistoryOpen: s.setSessionHistoryOpen,
      setTeamsOpen: s.setTeamsOpen,
      setUsageOpen: s.setUsageOpen,
      currentWorktree: s.currentWorktree,
      currentSessionId: s.currentSessionId,
    }),
    shallow,
  );
  const { messages, pendingApprovals, currentSessionId } = selected;

  // 用量自动刷新（每 5s 请求一次内存上下文统计）
  useEffect(() => {
    const timer = setInterval(() => postMessage({ type: 'refreshContext' }), 5000);
    return () => clearInterval(timer);
  }, []);

  // 工作台胶囊定位事件（vcoder:focus* CustomEvent）
  useEffect(() => {
    const flash = (el: HTMLElement | null) => {
      if (!el) return;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      el.dataset.flash = 'true';
      setTimeout(() => {
        delete el.dataset.flash;
      }, 1200);
    };
    const onFocusPending = () =>
      flash(document.querySelector<HTMLElement>('#pending-changes-bar'));
    const onFocusQueue = () =>
      document.querySelector<HTMLTextAreaElement>('#composer-zone #input, #input')?.focus();
    const onFocusApproval = () =>
      flash(
        document.querySelector<HTMLElement>(
          '[data-slot="permission-card"], [data-slot="plan-card"], [data-slot="question-card"]',
        ),
      );
    window.addEventListener('vcoder:focusPendingChanges', onFocusPending);
    window.addEventListener('vcoder:focusQueue', onFocusQueue);
    window.addEventListener('vcoder:focusFloatingApproval', onFocusApproval);
    return () => {
      window.removeEventListener('vcoder:focusPendingChanges', onFocusPending);
      window.removeEventListener('vcoder:focusQueue', onFocusQueue);
      window.removeEventListener('vcoder:focusFloatingApproval', onFocusApproval);
    };
  }, []);

  // 全幅子代理子视图状态（切入后保留主对话滚动与草稿，切换会话时自动复位回主对话）
  const [subagentViewOpen, setSubagentViewOpen] = useState(false);
  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);
  const subagentViewOpenRef = useRef(false);
  subagentViewOpenRef.current = subagentViewOpen;

  const closeSubagentView = useCallback(() => {
    setSubagentViewOpen(false);
  }, []);

  useEffect(() => {
    setSubagentViewOpen(false);
    setSelectedSubagentId(null);
  }, [currentSessionId]);

  useEffect(() => {
    const onOpenSubagent = (event: Event) => {
      const detail = (event as CustomEvent<OpenSubagentViewDetail>).detail;
      if (detail?.runId) setSelectedSubagentId(detail.runId);
      setSubagentViewOpen(true);
    };
    window.addEventListener(OPEN_SUBAGENT_VIEW_EVENT, onOpenSubagent);
    return () => window.removeEventListener(OPEN_SUBAGENT_VIEW_EVENT, onOpenSubagent);
  }, []);

  // Esc 优先退出全幅子代理子视图；在主对话且无模态弹层时中断正在运行的会话
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useStore.getState();
      const modalBlocking =
        s.mgmtOpen ||
        s.sessionHistoryOpen ||
        s.teamsOpen ||
        s.usageOpen ||
        (!ignoreViewerOnEscape && Boolean(s.viewer));
      if (modalBlocking) return;
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (subagentViewOpenRef.current) {
          e.preventDefault();
          setSubagentViewOpen(false);
          return;
        }
        if (s.isLoading) {
          postMessage({ type: 'cancel', sessionId: s.currentSessionId ?? undefined });
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ignoreViewerOnEscape]);

  // 子代理工具调用按 parentToolUseId 分组，传给 MessageStream -> AgentCard
  const childToolCalls = useMemo(() => {
    const map = new Map<string, ToolCall[]>();
    for (const msg of messages) {
      for (const tc of msg.toolCalls ?? []) {
        if (tc.parentToolUseId) {
          const list = map.get(tc.parentToolUseId) ?? [];
          list.push(tc);
          map.set(tc.parentToolUseId, list);
        }
      }
    }
    return map;
  }, [messages]);

  // 仅展示归属当前会话（或未标记 sessionId 的旧事件）的审批卡
  const visibleApproval = useMemo(
    () => pendingApprovals.find((a) => !a.sessionId || a.sessionId === currentSessionId),
    [pendingApprovals, currentSessionId],
  );

  return {
    ...selected,
    childToolCalls,
    visibleApproval,
    subagentViewOpen,
    selectedSubagentId,
    setSelectedSubagentId,
    closeSubagentView,
  };
}
