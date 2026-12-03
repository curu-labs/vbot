/**
 * usePopoverDismiss —— 弹层统一的 Escape 关闭 + 焦点归还。
 *
 * 打开时记住当前焦点元素（通常是触发按钮）；按 Escape 关闭弹层，并在关闭后
 * 把焦点还给它，键盘用户不会"掉"到 body 上。外部点击关闭仍由调用方处理。
 *
 * 用法：usePopoverDismiss(showPop, pop.close)
 */
import { useEffect, useRef } from 'react';

export function usePopoverDismiss(open: boolean, close: () => void): void {
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const closeRef = useRef(close);
  closeRef.current = close;

  // 在渲染阶段（提交前）捕获触发元素：弹层内 autoFocus 的输入框会在提交时抢走焦点，
  // 等到 effect 再取 activeElement 就已经是弹层内部元素了。
  if (open && !wasOpen.current && typeof document !== 'undefined') {
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  wasOpen.current = open;

  useEffect(() => {
    if (!open) return;
    // 捕获阶段处理并阻止继续传播：弹层开着时 Esc 只关弹层，不落到 App 的"Esc 中断生成"。
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      // 焦点仍在弹层内（即将卸载）或已丢失时归还；用户已主动把焦点移到别处则不抢。
      const target = returnFocus.current;
      returnFocus.current = null;
      if (!target?.isConnected) return;
      requestAnimationFrame(() => {
        const current = document.activeElement;
        if (
          !current ||
          current === document.body ||
          !current.isConnected ||
          current.closest(
            '[data-slot="popover-surface"], [data-slot="popover-content"], [data-slot="dropdown-menu-content"], #model-pop',
          )
        ) {
          target.focus();
        }
      });
    };
  }, [open]);
}

export default usePopoverDismiss;
