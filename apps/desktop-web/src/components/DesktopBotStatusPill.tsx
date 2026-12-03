/**
 * DesktopBotStatusPill —— Rust 桌面端顶部标题栏内嵌的「本地 Bot 守护模式 & 云端执行节点」控制胶囊。
 *
 * 在 Electron 宿主下同步返回 `null` 且不触发懒加载 chunk，保持正式版 Electron 主包零体积增长与零副作用。
 */
import { Suspense, lazy } from 'react';

const LazyDesktopBotStatusPill = lazy(() => import('./DesktopBotStatusPillInner.tsx'));

export function DesktopBotStatusPill() {
  const isRustHost =
    typeof window !== 'undefined' &&
    Boolean((window as Window & { __VCODER_RUST_DESKTOP__?: unknown }).__VCODER_RUST_DESKTOP__);

  if (!isRustHost) return null;

  return (
    <Suspense fallback={null}>
      <LazyDesktopBotStatusPill />
    </Suspense>
  );
}
