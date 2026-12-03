/**
 * useSpotlight —— 点阵流光聚光跟随（泛化 Composer 的 --wx / --sx 写入）。
 *
 * 返回一个 onMouseMove 处理器：把鼠标在元素内的水平百分比写入 CSS 变量
 * （默认 --sx），配合 .shimmer-band 等 ::after 的 mask radial-gradient
 * 实现聚光跟随；鼠标静止时定格在当前位置。
 *
 * 用法：
 *   const trackSpot = useSpotlight('--sx');
 *   <button className="shimmer-band" onMouseMove={trackSpot} />
 */
import { useCallback } from 'react';

export function useSpotlight(variable = '--sx') {
  return useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const el = e.currentTarget;
      const r = el.getBoundingClientRect();
      el.style.setProperty(variable, `${((e.clientX - r.left) / r.width) * 100}%`);
    },
    [variable],
  );
}

export default useSpotlight;
