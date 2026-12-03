/**
 * usePopoverExit —— 泛化的弹层退出动画钩子（源自 Composer 的 closeModelPop）。
 *
 * 职责：弹出层关闭时先切到 closing 态（播放退出动画），默认 150ms 后再真正
 * 卸载（onClose）。重开时需调用 cancelClose() 取消延迟卸载并复位 closing，
 * 避免关闭动画进行中再打开时被旧定时器误卸载。
 *
 * 用法：
 *   const pop = usePopoverExit(showPop, () => setShowPop(false));
 *   <div className={`pop show${pop.closing ? ' closing' : ''}`} />  // 关时播退出动画
 *   // 关闭触发：pop.close()；重开前：pop.cancelClose() + setShowPop(true)
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_EXIT_MS = 150;

export interface PopoverExit {
  /** 退出动画播放中（保持挂载直到 slashOut 结束再卸载） */
  closing: boolean;
  /** 触发关闭：先播退出动画，exitMs 后再调用 onClose 卸载 */
  close: () => void;
  /** 关闭动画进行中再打开：取消延迟卸载，复位 closing（不改变 open 状态） */
  cancelClose: () => void;
}

export function usePopoverExit(open: boolean, onClose: () => void, exitMs = DEFAULT_EXIT_MS): PopoverExit {
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | null>(null);

  // 卸载时清掉延迟关闭定时器，避免组件已卸载后回调
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  const close = useCallback(() => {
    if (!open || timer.current !== null) return;
    setClosing(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setClosing(false);
      onClose();
    }, exitMs);
  }, [open, onClose, exitMs]);

  const cancelClose = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
      setClosing(false);
    }
  }, []);

  return { closing, close, cancelClose };
}

export default usePopoverExit;
