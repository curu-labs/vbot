/**
 * MermaidBlock Component
 * Renders Mermaid diagrams with proper theming
 */

import { useEffect, useLayoutEffect, useRef, useState, useId } from 'react';
import mermaid from 'mermaid';
import DOMPurify from 'dompurify';
import { useThemeMode } from '../../hooks/useThemeMode';
import { useI18n } from '../../i18n/I18nProvider';
import { cn } from '../../lib/utils';
import { TriangleExclamationPoint } from 'lucide-react';

interface MermaidBlockProps {
    code: string;
}

// Initialize mermaid once
let mermaidInitialized = false;
let mermaidTheme: 'dark' | 'light' | null = null;

/**
 * 已渲染 SVG 缓存（key = 主题 + 源码）。
 *
 * 组件可能被重新挂载（切会话、消息重渲染、滚动虚拟化），若每次都重新跑
 * mermaid.render，就会先塌成 "正在渲染图表..." 再展开，视觉上是抖动。
 * 命中缓存时首帧即可直接画出同样高度的 SVG。
 */
const svgCache = new Map<string, string>();
const SVG_CACHE_MAX = 60;

function readSvgCache(key: string): string | undefined {
    const hit = svgCache.get(key);
    if (hit !== undefined) {
        // LRU：命中后移到末尾
        svgCache.delete(key);
        svgCache.set(key, hit);
    }
    return hit;
}

function writeSvgCache(key: string, svg: string) {
    if (svgCache.has(key)) svgCache.delete(key);
    else if (svgCache.size >= SVG_CACHE_MAX) {
        const oldest = svgCache.keys().next().value;
        if (oldest !== undefined) svgCache.delete(oldest);
    }
    svgCache.set(key, svg);
}

function initMermaid(theme: 'dark' | 'light') {
    mermaid.initialize({
        startOnLoad: false,
        theme: theme === 'dark' ? 'dark' : 'default',
        securityLevel: 'loose',
        // 解析失败时由调用方展示错误卡片，而不是让 mermaid 把炸弹图 SVG 画进
        // body 级临时节点（该节点在 render() 抛错前不会被 removeTempElements() 清理）。
        suppressErrorRendering: true,
        fontFamily: 'var(--vc-font-sans)',
        flowchart: {
            useMaxWidth: true,
            htmlLabels: true,
        },
    });
    mermaidInitialized = true;
    mermaidTheme = theme;
}

export function MermaidBlock({ code }: MermaidBlockProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const { t } = useI18n();
    const themeMode = useThemeMode();
    const cacheKey = `${themeMode}::${code.trim()}`;
    const initialSvg = readSvgCache(cacheKey);
    const [svg, setSvg] = useState<string>(initialSvg ?? '');
    const [error, setError] = useState<string>('');
    const [isLoading, setIsLoading] = useState(initialSvg === undefined);
    const uniqueId = useId().replace(/:/g, '_');
    const prevHeightRef = useRef<number | null>(null);

    useEffect(() => {
        let isMounted = true;
        const id = `mermaid-${uniqueId}`;

        async function renderDiagram() {
            if (!code.trim()) {
                setIsLoading(false);
                return;
            }

            // 命中缓存：同步落地，避免"塌陷→展开"的高度抖动
            const cached = readSvgCache(cacheKey);
            if (cached !== undefined) {
                setSvg(cached);
                setError('');
                setIsLoading(false);
                return;
            }

            try {
                // Re-initialize if theme changed
                if (!mermaidInitialized || mermaidTheme !== themeMode) {
                    initMermaid(themeMode);
                }

                const el = containerRef.current;
                if (el) {
                    prevHeightRef.current = el.getBoundingClientRect().height;
                }

                const { svg: renderedSvg } = await mermaid.render(id, code.trim());

                // securityLevel 'loose' lets diagram source (untrusted model
                // output) inject HTML/scripts into the SVG — sanitize before
                // it reaches dangerouslySetInnerHTML. foreignObject is kept
                // as an HTML integration point so its XHTML labels survive.
                const safeSvg = DOMPurify.sanitize(renderedSvg, {
                    USE_PROFILES: { svg: true, svgFilters: true, html: true },
                    ADD_TAGS: ['foreignObject'],
                    HTML_INTEGRATION_POINTS: { 'annotation-xml': true, foreignobject: true },
                    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
                });

                if (isMounted) {
                    writeSvgCache(cacheKey, safeSvg);
                    setSvg(safeSvg);
                    setError('');
                    setIsLoading(false);
                }
            } catch (err) {
                if (isMounted) {
                    setError(err instanceof Error ? err.message : 'Failed to render diagram');
                    setIsLoading(false);
                }
            }
        }

        renderDiagram();

        return () => {
            isMounted = false;
            // 防御：mermaid render() 未传容器时会在 body 下创建临时 div#d{id}，
            // 若 mermaid 未来内部改动导致清理时机变化，主动摘掉避免泄漏。
            document.getElementById(`d${id}`)?.remove();
        };
    }, [code, cacheKey, themeMode, uniqueId]);

    useLayoutEffect(() => {
        const el = containerRef.current;
        const prevHeight = prevHeightRef.current;
        if (!el || prevHeight == null) return;
        if (isLoading) return;

        const nextHeight = el.getBoundingClientRect().height;
        const delta = nextHeight - prevHeight;
        if (delta === 0) return;

        // 工作台滚动容器是 [data-slot="message-scroller-viewport"]
        const scroller = el.closest('[data-slot="message-scroller-viewport"]') as HTMLElement | null;
        if (!scroller) return;

        const scrollerRect = scroller.getBoundingClientRect();
        const rect = el.getBoundingClientRect();

        // If the user is pinned to the bottom, don't fight that behavior.
        const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        const isPinnedToBottom = distFromBottom < 4;
        if (isPinnedToBottom) return;

        // If any part of this block is above the visible viewport, compensate scrollTop
        // so the user's view doesn't "jump" when the diagram expands.
        if (rect.top < scrollerRect.top + 1) {
            scroller.scrollTop += delta;
        }

        prevHeightRef.current = null;
    }, [svg, isLoading]);

    const state = isLoading ? 'loading' : error ? 'error' : 'ready';

    return (
        <div
            ref={containerRef}
            data-slot="mermaid-block"
            data-state={state}
            className={cn(
                'my-2.5 flex items-center justify-center overflow-x-auto overflow-y-visible rounded-md border border-border border-l-2 border-l-foreground/30 bg-secondary/60 p-2.5 touch-[pan-y_pinch-zoom] transition-colors duration-75 [&_svg]:pointer-events-none [&_svg]:h-auto [&_svg]:max-w-full [&_svg_[cursor=pointer]]:pointer-events-auto [&_svg_a]:pointer-events-auto',
                isLoading && 'min-h-[100px]',
                error && 'border-destructive/50 border-l-destructive bg-destructive-subtle',
            )}
        >
            {isLoading ? (
                <div data-slot="mermaid-loading" className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span
                        data-slot="mermaid-loading-icon"
                        className="size-4 animate-spin rounded-full border-2 border-border border-t-foreground"
                    />
                    <span>{t('Mermaid.Rendering')}</span>
                </div>
            ) : error ? (
                <div data-slot="mermaid-error" className="w-full text-sm text-destructive">
                    <span
                        data-slot="mermaid-error-title"
                        className="mb-2 inline-flex items-center gap-1 font-semibold [&_svg]:size-3.5"
                    >
                        <TriangleExclamationPoint />
                        {t('Mermaid.DiagramError')}
                    </span>
                    <pre
                        data-slot="mermaid-error-message"
                        className="m-0 overflow-x-auto rounded-sm bg-foreground/[0.04] p-2 font-mono text-xs whitespace-pre-wrap break-all"
                    >
                        {error}
                    </pre>
                    <details
                        data-slot="mermaid-error-code"
                        className="mt-2 [&_pre]:mt-2 [&_pre]:mb-0 [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-foreground/[0.04] [&_pre]:p-2 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:whitespace-pre-wrap [&_summary]:cursor-pointer [&_summary]:text-xs [&_summary]:text-muted-foreground [&_summary:hover]:text-secondary-foreground"
                    >
                        <summary>{t('Mermaid.ShowCode')}</summary>
                        <pre>{code}</pre>
                    </details>
                </div>
            ) : (
                <div data-slot="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />
            )}
        </div>
    );
}

export default MermaidBlock;
