"use client";

import { motion, useReducedMotion } from "motion/react";
import { useId } from "react";

import { cn } from "../../lib/utils";

/**
 * 背鳍破浪：一片灰色鲨鱼背鳍划过水面，身后拖两点青色尾迹，水面波纹缓慢流动。
 * 形象与配色取自空会话页的 ASCII 海洋（鲨鱼灰 + 尾迹青），但用矢量绘制。
 * 消息流的 ThinkingIndicator 与输入框的 WorkingIndicator 共用本图形，两处接力：
 * 同一时刻只有一处 `swimming`。
 *
 * 画布 32×16，水线 y=11。鳍的局部坐标以底边中点为原点，朝右游：
 * 右侧前缘外凸、后掠到鳍尖，左侧后缘内凹落回水线。
 * 颜色：鳍跟随 currentColor，水与尾迹用 `--fin-sea`。
 */
const VIEW_W = 32;
const VIEW_H = 16;
const WATERLINE = 11;

const fin = "M 4 0 C 2.6 -2.6 0.6 -5.6 -2.4 -7.6 C -2 -5 -2.2 -2.4 -4 0 Z";

/** 波长 8 的正弦近似，左右各多画一个波长，平移一个波长后无缝衔接。 */
const WAVE_PERIOD = 8;
const wave = (() => {
  const amp = 0.7;
  let d = `M ${-WAVE_PERIOD} ${WATERLINE} q ${WAVE_PERIOD / 4} ${-amp} ${WAVE_PERIOD / 2} 0`;
  for (let x = -WAVE_PERIOD / 2; x < VIEW_W + WAVE_PERIOD; x += WAVE_PERIOD / 2) {
    d += ` t ${WAVE_PERIOD / 2} 0`;
  }
  return d;
})();

/** 鳍从画布左外侧游到右外侧；两端由 CSS 遮罩淡入淡出。 */
const SWIM_CYCLE = 2.6;
const SWIM_FROM = -6;
const SWIM_TO = VIEW_W + 6;
const STILL_X = VIEW_W / 2 + 2;

interface FinGlyphProps {
  /** 游动（鳍横穿 + 水波流动）；false 时停在水面中间。系统减少动态时恒为静止。 */
  swimming?: boolean;
  className?: string;
}

export function FinGlyph({ swimming = true, className }: FinGlyphProps) {
  const uid = useId();
  const gradientId = `${uid}-fin`;
  const clipId = `${uid}-sea`;
  const reduceMotion = useReducedMotion() ?? false;
  const moving = swimming && !reduceMotion;

  const finBody = (
    <>
      {/* 尾迹：贴着水线的两点青色，越靠后越淡 */}
      <circle
        data-slot="fin-glyph-wake"
        className="fill-[var(--fin-sea)]"
        cx={-6.5}
        cy={-0.5}
        r={0.9}
        opacity={0.7}
      />
      <circle
        data-slot="fin-glyph-wake"
        className="fill-[var(--fin-sea)]"
        cx={-9.5}
        cy={-0.5}
        r={0.7}
        opacity={0.35}
      />
      <path d={fin} fill={`url(#${gradientId})`} />
    </>
  );

  return (
    /* 高度恰为一个行盒（1lh），宽为两倍；em 属性是不支持 lh 时的回退。 */
    <svg
      aria-hidden="true"
      data-slot="fin-glyph"
      className={cn(
        "h-[1lh] w-[2lh] shrink-0 overflow-hidden [--fin-sea:#0e95b0] dark:[--fin-sea:#6ee6ff]",
        "[mask-image:linear-gradient(90deg,transparent,#000_22%,#000_78%,transparent)] [-webkit-mask-image:linear-gradient(90deg,transparent,#000_22%,#000_78%,transparent)]",
        className,
      )}
      data-swimming={moving ? "" : undefined}
      fill="none"
      height="1.5em"
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      width="3em"
    >
      <defs>
        {/* 鳍尖实、根部虚，两端都是 currentColor，不写死色板 */}
        <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="1" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.5" />
        </linearGradient>
        {/* 只露出水线以上的部分，起伏时鳍根不会悬空 */}
        <clipPath id={clipId}>
          <rect height={WATERLINE + 0.2} width={VIEW_W} x={0} y={0} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {moving ? (
          <motion.g
            animate={{
              x: [SWIM_FROM, SWIM_TO],
              y: [WATERLINE, WATERLINE - 0.6, WATERLINE, WATERLINE - 0.6, WATERLINE],
            }}
            initial={{ x: SWIM_FROM, y: WATERLINE }}
            transition={{
              x: { duration: SWIM_CYCLE, ease: "linear", repeat: Number.POSITIVE_INFINITY },
              y: { duration: SWIM_CYCLE, ease: "easeInOut", repeat: Number.POSITIVE_INFINITY },
            }}
          >
            {finBody}
          </motion.g>
        ) : (
          <g transform={`translate(${STILL_X} ${WATERLINE})`}>{finBody}</g>
        )}
      </g>
      {moving ? (
        <motion.path
          animate={{ x: [0, -WAVE_PERIOD] }}
          data-slot="fin-glyph-wave"
          className="stroke-[var(--fin-sea)] stroke-[1.1] opacity-55 [stroke-linecap:round]"
          d={wave}
          transition={{ duration: 1.6, ease: "linear", repeat: Number.POSITIVE_INFINITY }}
        />
      ) : (
        <path
          data-slot="fin-glyph-wave"
          className="stroke-[var(--fin-sea)] stroke-[1.1] opacity-55 [stroke-linecap:round]"
          d={wave}
        />
      )}
    </svg>
  );
}

export default FinGlyph;
