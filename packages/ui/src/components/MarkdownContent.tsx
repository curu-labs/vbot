/**
 * Markdown Content Component
 * 解析与流式交给 streamdown（按块 memo、修复未闭合 Markdown，吸收自 next）；
 * 代码块 / Mermaid / 文件路径用本仓库组件渲染，沿用 .vc-markdown / .vc-code-block 样式。
 */

import { Component, createContext, memo, useContext, useEffect, useMemo, useState, type ComponentPropsWithoutRef, type ErrorInfo, type ReactNode } from 'react';
import { Copy, File, Terminal, TextCursorInput } from 'lucide-react';
import { Streamdown, defaultComponents, defaultRemarkPlugins, useIsCodeFenceIncomplete, type Components, type ExtraProps } from 'streamdown';
import { useThemeMode } from '../hooks/useThemeMode';
import { useI18n } from '../i18n/I18nProvider';
import { useUIHost } from '../context/UIHostContext';
import { postMessage } from '../bridge';
import { highlightLargeCode, highlightSync, initHighlighter, isLargeCode } from '../lib/markdown';
import { decodeFileLinkHref, remarkFilePaths } from '../lib/filePath';
import { cn } from '../lib/utils';
import { isFilePath, parseFilePathWithLine } from './FilePath';
import { MermaidBlock } from './MermaidBlock';

interface MarkdownContentProps {
    content: string;
    isComplete?: boolean;
    className?: string;
    /** 本地图片 src → data URL（桌面端查看器预览 Markdown 时由宿主读取并内联）。 */
    imageAssets?: Record<string, string>;
    /** 普通链接点击拦截：返回 true 表示已处理（如查看器内打开相对路径文档）。 */
    onLinkClick?: (href: string) => boolean;
}

interface MarkdownHostOptions {
    imageAssets?: Record<string, string>;
    onLinkClick?: (href: string) => boolean;
}

const MarkdownHostContext = createContext<MarkdownHostOptions>({});

/** 按原始 src 与 URL 编解码后的 src 查找内联图片，未命中返回 undefined。 */
export function resolveImageAsset(src: string | undefined, assets: Record<string, string> | undefined): string | undefined {
    if (!src || !assets) return undefined;
    if (assets[src]) return assets[src];
    try {
        const decoded = decodeURI(src);
        if (assets[decoded]) return assets[decoded];
    } catch {
        /* 非法 URI 序列：只做原样匹配 */
    }
    for (const [key, url] of Object.entries(assets)) {
        try {
            if (encodeURI(key) === src) return url;
        } catch {
            /* ignore */
        }
    }
    return undefined;
}

/** HTML 字符串版本（静态渲染场景）：替换命中的 <img src>，未命中保持原样。 */
export function applyImageAssets(html: string, assets: Record<string, string> | undefined): string {
    if (!assets || !html.includes('<img')) return html;
    return html.replace(/(<img\b[^>]*?\ssrc=")([^"]*)(")/g, (m, pre: string, src: string, post: string) => {
        const hit = resolveImageAsset(src.replace(/&amp;/g, '&'), assets);
        return hit ? `${pre}${hit}${post}` : m;
    });
}

// 预初始化 highlighter；完成后通知已挂载的代码块重新高亮
let highlighterReady = false;
const readyListeners = new Set<() => void>();
initHighlighter()
    .then(() => {
        highlighterReady = true;
        readyListeners.forEach((fn) => fn());
        readyListeners.clear();
    })
    .catch(console.error);

function useHighlighterReady(): boolean {
    const [ready, setReady] = useState(highlighterReady);
    useEffect(() => {
        if (ready) return;
        const fn = () => setReady(true);
        readyListeners.add(fn);
        return () => { readyListeners.delete(fn); };
    }, [ready]);
    return ready;
}

function openFile(text: string) {
    const { path, lineRange } = parseFilePathWithLine(text);
    postMessage({ type: 'openFile', path, lineRange });
}

const COPY_ICON = <Copy />;
const INSERT_ICON = <TextCursorInput />;
const TERMINAL_ICON = <Terminal />;
const SHELL_LANG_RE = /^(sh|bash|zsh|shell|console|powershell|pwsh|cmd)$/i;

function useFlash(): [boolean, () => void] {
    const [on, setOn] = useState(false);
    useEffect(() => {
        if (!on) return;
        const timer = setTimeout(() => setOn(false), 2000);
        return () => clearTimeout(timer);
    }, [on]);
    return [on, () => setOn(true)];
}

/** 大代码块在内容静止这么久后才高亮：流式输出时每个 token 都会重置计时。 */
export const DEFERRED_HIGHLIGHT_IDLE_MS = 400;

const CODE_ACTION_BTN_CLASS =
    'flex cursor-pointer items-center justify-center rounded-sm border-none bg-transparent p-1 text-muted-foreground transition-[background-color,opacity,color] duration-75 hover:bg-accent hover:text-foreground hover:opacity-90 data-[success=true]:text-success [&_svg]:size-3.5';

const INLINE_CODE_BASE_CLASS =
    'mx-[0.1em] inline rounded-sm border border-border bg-foreground/[0.07] px-[0.45em] py-[0.125em] font-mono text-sm text-foreground whitespace-break-spaces wrap-anywhere dark:border-white/[0.14] dark:bg-white/[0.10]';

const FILE_PATH_BLOCK_ICON = <File aria-hidden="true" className="size-3.5 shrink-0" />;

/** 代码块：Shiki 高亮（大块静止后在主线程延迟高亮），复制 / 插入到编辑器。 */
const CodeBlock = memo(function CodeBlock({ code, lang, incomplete }: { code: string; lang: string; incomplete: boolean }) {
    const { t } = useI18n();
    const host = useUIHost();
    const theme = useThemeMode();
    const ready = useHighlighterReady();
    const [copied, flashCopied] = useFlash();
    const [inserted, flashInserted] = useFlash();
    const [sentTerminal, flashTerminal] = useFlash();
    const [asyncHtml, setAsyncHtml] = useState<string | null>(null);
    const large = isLargeCode(code);
    const isDesktopShell = host.canRunShellInTerminal && SHELL_LANG_RE.test(lang.trim());
    // 流式未闭合时内容每个 token 都在变，不做高亮，避免反复跑 Shiki
    const html = incomplete ? null : large ? asyncHtml : (ready ? highlightSync(code, lang, theme) : null);

    useEffect(() => {
        if (incomplete || !large) return;
        let alive = true;
        const timer = setTimeout(() => {
            highlightLargeCode(code, lang, theme)
                .then((result) => { if (alive) setAsyncHtml(result); })
                .catch((err) => console.warn('[Markdown] Failed to highlight large code block:', err));
        }, DEFERRED_HIGHLIGHT_IDLE_MS);
        return () => { alive = false; clearTimeout(timer); };
    }, [code, lang, theme, incomplete, large]);

    return (
        <div
            data-slot="code-block"
            data-lang={lang}
            className="group/code relative my-2.5 overflow-hidden rounded-lg border border-border bg-secondary/50 dark:bg-black/25"
        >
            <div
                data-slot="code-block-header"
                className="flex items-center justify-between border-b border-border/60 bg-foreground/[0.02] px-2.5 py-1 text-sm text-muted-foreground select-none dark:bg-white/[0.02]"
            >
                <span
                    data-slot="code-language-badge"
                    className="font-mono text-xs font-medium tracking-normal text-muted-foreground"
                >
                    {lang ? lang.toLowerCase() : 'text'}
                </span>
                {!incomplete && (
                    <div
                        data-slot="code-block-actions"
                        className="flex gap-1 opacity-0 transition-opacity duration-75 group-hover/code:opacity-100 focus-within:opacity-100"
                    >
                        {isDesktopShell && (
                            <button
                                type="button"
                                data-slot="code-action-btn"
                                data-action="terminal"
                                data-success={sentTerminal ? 'true' : undefined}
                                className={CODE_ACTION_BTN_CLASS}
                                title={sentTerminal ? t('Viewer.SentToTerminal') : t('Viewer.RunInTerminal')}
                                aria-label={t('Viewer.RunInTerminal')}
                                onClick={() => {
                                    host.onRunInTerminal(code, false);
                                    flashTerminal();
                                }}
                            >{TERMINAL_ICON}</button>
                        )}
                        <button
                            type="button"
                            data-slot="code-action-btn"
                            data-action="insert"
                            data-success={inserted ? 'true' : undefined}
                            className={CODE_ACTION_BTN_CLASS}
                            title={inserted ? t('Agent.CodeInserted') : t('Agent.InsertToEditor')}
                            aria-label={t('Agent.InsertToEditor')}
                            onClick={() => { postMessage({ type: 'insertText', text: code }); flashInserted(); }}
                        >{INSERT_ICON}</button>
                        <button
                            type="button"
                            data-slot="code-action-btn"
                            data-action="copy"
                            data-success={copied ? 'true' : undefined}
                            className={CODE_ACTION_BTN_CLASS}
                            title={copied ? t('Agent.CodeCopied') : t('Agent.CopyCode')}
                            aria-label={t('Agent.CopyCode')}
                            onClick={() => { navigator.clipboard.writeText(code).then(flashCopied, (err) => console.error('Failed to copy:', err)); }}
                        >{COPY_ICON}</button>
                    </div>
                )}
            </div>
            <div data-slot="code-block-content" className="vc-shiki-host overflow-x-auto">
                {html
                    ? <div dangerouslySetInnerHTML={{ __html: html }} />
                    : (
                        <pre data-slot="code-block-pending" className="bg-transparent">
                            <code className="text-foreground">{code}</code>
                        </pre>
                    )}
            </div>
        </div>
    );
});

function FileChip({ text, block }: { text: string; block?: boolean }) {
    const { path, lineRange } = parseFilePathWithLine(text);
    const props = {
        role: 'link',
        tabIndex: 0,
        'data-filepath': path,
        'data-line-start': lineRange?.[0],
        'data-line-end': lineRange?.[1],
        onClick: (event: React.MouseEvent) => { event.preventDefault(); event.stopPropagation(); openFile(text); },
        onKeyDown: (event: React.KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openFile(text); }
        },
    };
    return block ? (
        <div
            data-slot="file-path-block"
            className="my-3 flex cursor-pointer items-center gap-2 rounded-md border border-border bg-foreground/[0.04] px-2.5 py-1.5 font-mono text-base text-link transition-colors duration-75 hover:border-link/50 hover:bg-accent"
            {...props}
        >
            {FILE_PATH_BLOCK_ICON}
            {text}
        </div>
    ) : (
        <code
            data-slot="inline-code"
            data-variant="filepath"
            className={cn(
                INLINE_CODE_BASE_CLASS,
                'cursor-pointer border-link/20 bg-link/[0.10] text-link transition-colors duration-75 hover:border-link/40 hover:bg-link/[0.16] hover:text-link-hover dark:border-link/25 dark:bg-link/[0.12]',
            )}
            {...props}
        >
            {text}
        </code>
    );
}

const COMMAND_RE = /^(npm|pnpm|yarn|git|docker|kubectl|cargo|pip|brew)\s/;

function Code(props: ComponentPropsWithoutRef<'code'> & ExtraProps) {
    const incomplete = useIsCodeFenceIncomplete();
    const source = typeof props.children === 'string' ? props.children : '';
    if (!('data-block' in props)) {
        if (!source) {
            return (
                <code data-slot="inline-code" className={INLINE_CODE_BASE_CLASS}>
                    {props.children}
                </code>
            );
        }
        const variant = /^[A-Z][A-Z0-9_]+$/.test(source)
            ? 'env'
            : COMMAND_RE.test(source)
                ? 'command'
                : undefined;
        return (
            <code
                data-slot="inline-code"
                data-variant={variant}
                className={cn(
                    INLINE_CODE_BASE_CLASS,
                    variant === 'env' && 'bg-warning-subtle text-warning',
                    variant === 'command' && 'text-foreground',
                )}
            >
                {source}
            </code>
        );
    }
    const lang = props.className?.match(/language-(\S+)/)?.[1] ?? '';
    const code = source.replace(/\n$/, '');
    if (!lang && !incomplete && !code.includes('\n') && isFilePath(code.trim())) {
        return <FileChip text={code.trim()} block />;
    }
    if (lang === 'mermaid' && !incomplete) {
        return (
            <div data-slot="mermaid-wrapper" className="my-2.5">
                <MermaidBlock code={code} />
            </div>
        );
    }
    return <CodeBlock code={code} lang={lang} incomplete={incomplete} />;
}

const DefaultLink = defaultComponents.a!;

// 交给宿主打开的外部链接协议；其余协议（javascript: 等）不响应
const EXTERNAL_LINK_RE = /^(https?:|mailto:)/i;

function Link(props: ComponentPropsWithoutRef<'a'> & ExtraProps) {
    const { onLinkClick } = useContext(MarkdownHostContext);
    const file = decodeFileLinkHref(props.href);
    if (file && onLinkClick) {
        // 宿主拦截（查看器内按当前文档目录解析相对链接）；未处理再走 openFile
        return (
            <a
                href="#"
                title={file.text}
                data-filepath={parseFilePathWithLine(file.text).path}
                onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!onLinkClick(file.text)) openFile(file.text);
                }}
            >{props.children}</a>
        );
    }
    if (file && !file.keepLabel) return <FileChip text={file.text} />;
    if (file) {
        // 模型写的 [文本](相对路径#L12)：保留文本，点击走宿主 openFile
        return (
            <a
                href="#"
                title={file.text}
                data-filepath={parseFilePathWithLine(file.text).path}
                onClick={(event) => { event.preventDefault(); event.stopPropagation(); openFile(file.text); }}
            >{props.children}</a>
        );
    }
    const href = props.href;
    if (href && onLinkClick && !EXTERNAL_LINK_RE.test(href)) {
        const onClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
            if (onLinkClick(href)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };
        return <DefaultLink {...props} onClick={onClick} />;
    }
    if (href && EXTERNAL_LINK_RE.test(href)) {
        // webview 内 target=_blank 不一定被宿主接管，显式交给宿主 openExternal
        const onClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
            event.preventDefault();
            event.stopPropagation();
            postMessage({ type: 'openExternal', url: href });
        };
        return <DefaultLink {...props} title={props.title ?? href} onClick={onClick} />;
    }
    return <DefaultLink {...props} />;
}

type MdastNode = { type: string; url?: string; children?: MdastNode[] };

/**
 * remark 阶段把命中的本地图片 src 换成占位 https 地址：streamdown 的 rehype-sanitize
 * 只放行 http(s) 图片、rehype-harden 拦截相对路径，data URL 与相对路径都过不去。
 * Img 组件渲染时再把占位地址映射回宿主内联的 data URL。
 */
const ASSET_URL_PREFIX = 'https://vcoder-asset.invalid/';

function remarkImageAssets(assets: Record<string, string>) {
    return () => (tree: MdastNode) => {
        const visit = (node: MdastNode) => {
            if (node.type === 'image' && node.url && resolveImageAsset(node.url, assets)) {
                node.url = ASSET_URL_PREFIX + encodeURIComponent(node.url);
            }
            node.children?.forEach(visit);
        };
        visit(tree);
    };
}

const DefaultImg = defaultComponents.img;

function Img(props: ComponentPropsWithoutRef<'img'> & ExtraProps) {
    const { imageAssets } = useContext(MarkdownHostContext);
    const src = typeof props.src === 'string' ? props.src : undefined;
    const original = src?.startsWith(ASSET_URL_PREFIX) ? decodeURIComponent(src.slice(ASSET_URL_PREFIX.length)) : src;
    const resolved = resolveImageAsset(original, imageAssets);
    const next = resolved ? { ...props, src: resolved } : props;
    return DefaultImg ? <DefaultImg {...next} /> : <img {...next} alt={next.alt ?? ''} />;
}

const components: Components = { code: Code, a: Link, img: Img };
// 路径识别须在 GFM 之后运行，避免与自动链接冲突
const remarkPlugins = [...Object.values(defaultRemarkPlugins), remarkFilePaths];
const linkSafety = { enabled: false };

class MarkdownErrorBoundary extends Component<{ content: string; children: ReactNode }, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error('[VCoder] Markdown rendering failed:', error, info);
    }

    render() {
        if (this.state.failed) {
            return (
                <pre
                    data-slot="markdown-fallback"
                    className="m-0 whitespace-pre-wrap wrap-anywhere"
                >
                    {this.props.content}
                </pre>
            );
        }
        return this.props.children;
    }
}

export const MarkdownContent = memo(function MarkdownContent({
    content,
    isComplete = true,
    className,
    imageAssets,
    onLinkClick,
}: MarkdownContentProps) {
    const host = useMemo(() => ({ imageAssets, onLinkClick }), [imageAssets, onLinkClick]);
    const plugins = useMemo(
        () => (imageAssets ? [...remarkPlugins, remarkImageAssets(imageAssets)] : remarkPlugins),
        [imageAssets],
    );
    if (!content) return null;
    return (
        <MarkdownHostContext.Provider value={host}>
            <div data-slot="markdown" className="w-full min-w-0 max-w-full">
                <MarkdownErrorBoundary content={content}>
                    <Streamdown
                        className={cn('vc-markdown', className)}
                        mode="streaming"
                        isAnimating={!isComplete}
                        parseIncompleteMarkdown={!isComplete}
                        components={components}
                        remarkPlugins={plugins}
                        controls={false}
                        linkSafety={linkSafety}
                        skipHtml
                        lineNumbers={false}
                    >
                        {content}
                    </Streamdown>
                </MarkdownErrorBoundary>
            </div>
        </MarkdownHostContext.Provider>
    );
});

export default MarkdownContent;
