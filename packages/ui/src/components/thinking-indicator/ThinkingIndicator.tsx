"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type CSSProperties,
  forwardRef,
  type HTMLAttributes,
  useEffect,
  useState,
} from "react";

import { cn } from "../../lib/utils";
import { FinGlyph } from "./FinGlyph";
import { useFinLead } from "./finRelay";

interface ThinkingIndicatorProps extends HTMLAttributes<HTMLDivElement> {
  /** Status words cycled through while the indicator is visible, e.g.
   *  `["Thinking", "Reasoning", "Planning"]`. Pass a single word to pin
   *  the label without cycling. */
  words: string[];
  /** Milliseconds each word stays on screen before cycling. */
  interval?: number;
  /** Show the shark-fin glyph before the label. Set to `false`
   *  for a text-only indicator (e.g. inline before a streamed reply). */
  showIcon?: boolean;
}

const ThinkingIndicator = forwardRef<HTMLDivElement, ThinkingIndicatorProps>(
  ({ className, words, interval = 2400, showIcon = true, ...props }, ref) => {
    const [index, setIndex] = useState(0);
    // Reduced motion drops the swim, the wave drift, the shimmer sweep, and
    // the word cycling — a static fin and label carry the same meaning
    // without the movement.
    const reduceMotion = useReducedMotion() ?? false;
    // 背鳍接力：本指示器在场时输入框的背鳍停下
    useFinLead(showIcon);

    const word = words.length > 0 ? words[index % words.length] : "";
    const longestWord = words.reduce(
      (a, b) => (a.length >= b.length ? a : b),
      "",
    );

    useEffect(() => {
      if (reduceMotion || words.length <= 1) {
        return;
      }
      const timer = setInterval(() => {
        setIndex((i) => (i + 1) % words.length);
      }, interval);
      return () => clearInterval(timer);
    }, [reduceMotion, words.length, interval]);

    return (
      // biome-ignore lint/a11y/useSemanticElements: output is form-associated; a div with role=status is the right fit for a chat loading row.
      <div
        data-slot="thinking-indicator"
        className={cn(
          // Typography is inherited and the glyph and gap are sized in
          // em/lh, so the whole indicator scales with whatever font-size the
          // consumer sets. Only the default colors are opinionated.
          "flex items-center gap-[0.6em] text-muted-foreground [--fin-sea:#0e95b0] dark:[--fin-sea:#6ee6ff]",
          className,
        )}
        ref={ref}
        role="status"
        {...props}
      >
        {/* Static announcement — the cycling word display below is aria-hidden
            so screen readers hear one announcement instead of one per cycle. */}
        {words.length > 0 && (
          <span data-slot="thinking-indicator-sr" className="sr-only">
            {words[0]}…
          </span>
        )}
        {showIcon && <FinGlyph />}
        {words.length > 0 && (
          <span
            aria-hidden="true"
            data-slot="thinking-indicator-words"
            className="inline-grid overflow-hidden"
          >
            {/* Invisible longest word reserves the column width so the layout
              never shifts as words of different lengths cycle through. */}
            <span
              data-slot="thinking-indicator-word-reserve"
              className="invisible col-start-1 row-start-1"
            >
              {longestWord}
            </span>
            {reduceMotion ? (
              <span
                data-slot="thinking-indicator-word"
                data-static=""
                className="col-start-1 row-start-1 font-semibold text-inherit [-webkit-text-fill-color:currentColor]"
              >
                {words[0]}
              </span>
            ) : (
              <AnimatePresence initial mode="popLayout">
                <motion.span
                  data-slot="thinking-indicator-word"
                  animate={{
                    y: 0,
                    opacity: 1,
                    filter: "blur(0px)",
                    backgroundPosition: ["100% center", "0% center"],
                  }}
                  className="col-start-1 row-start-1 bg-[length:250%_100%,auto] bg-clip-text bg-no-repeat font-semibold text-transparent [-webkit-text-fill-color:transparent] [--ti-base:var(--vc-secondary-foreground)] [--ti-sheen:var(--fin-sea)]"
                  exit={{
                    y: "-70%",
                    opacity: 0,
                    filter: "blur(3px)",
                    transition: { duration: 0.2, ease: [0.4, 0, 0.2, 1] },
                  }}
                  initial={{
                    y: "70%",
                    opacity: 0,
                    filter: "blur(3px)",
                  }}
                  key={word}
                  style={
                    {
                      "--ti-spread": `${word.length * 2}px`,
                      backgroundImage:
                        "linear-gradient(90deg,#0000 calc(50% - var(--ti-spread)),var(--ti-sheen),#0000 calc(50% + var(--ti-spread))), linear-gradient(var(--ti-base),var(--ti-base))",
                    } as CSSProperties
                  }
                  transition={{
                    y: { type: "spring", stiffness: 420, damping: 34 },
                    opacity: { duration: 0.28, ease: [0.4, 0, 0.2, 1] },
                    filter: { duration: 0.28, ease: [0.4, 0, 0.2, 1] },
                    backgroundPosition: {
                      duration: 2,
                      ease: "linear",
                      repeat: Number.POSITIVE_INFINITY,
                    },
                  }}
                >
                  {word}
                </motion.span>
              </AnimatePresence>
            )}
          </span>
        )}
      </div>
    );
  },
);

ThinkingIndicator.displayName = "ThinkingIndicator";

export { ThinkingIndicator };
export type { ThinkingIndicatorProps };
export default ThinkingIndicator;
