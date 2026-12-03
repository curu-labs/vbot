/**
 * 代码块高亮（Shiki）。Markdown 解析由 streamdown 负责，见 components/MarkdownContent。
 */

import { createHighlighter, type Highlighter } from 'shiki';
import type { BundledLanguage } from 'shiki';

/**
 * 单行超过该长度时 Shiki 不再分词（该行按纯文本输出）：压缩后的单行 JS/JSON
 * 动辄 100KB，逐字符分词会阻塞主线程数百毫秒。
 */
export const TOKENIZE_MAX_LINE_LENGTH = 1000;

// ============ Shiki Highlighter ============

let highlighter: Highlighter | null = null;
let highlighterPromise: Promise<Highlighter> | null = null;

// 常用语言列表 - 按需加载
const COMMON_LANGUAGES: BundledLanguage[] = [
    'typescript', 'javascript', 'tsx', 'jsx',
    'python', 'java', 'go', 'rust', 'c', 'cpp',
    'html', 'css', 'scss', 'json', 'yaml',
    'bash', 'shell', 'powershell',
    'sql', 'graphql', 'markdown',
    'diff', 'dockerfile',
];

export const SHIKI_DARK_THEME = 'github-dark-default';
export const SHIKI_LIGHT_THEME = 'one-light';

/**
 * 获取或创建 Shiki highlighter 实例（单例）
 */
async function getHighlighter(): Promise<Highlighter> {
    if (highlighter) return highlighter;
    
    if (!highlighterPromise) {
        highlighterPromise = createHighlighter({
            themes: [SHIKI_DARK_THEME, SHIKI_LIGHT_THEME],
            langs: COMMON_LANGUAGES,
        });
    }
    
    highlighter = await highlighterPromise;
    return highlighter;
}

/**
 * 同步获取 highlighter（如果已初始化）
 */
export function getHighlighterSync(): Highlighter | null {
    return highlighter;
}

/**
 * 预初始化 highlighter（应用启动时调用）
 */
export async function initHighlighter(): Promise<void> {
    await getHighlighter();
}

/**
 * 标准化语言名称
 */
export function normalizeLanguage(lang: string): BundledLanguage {
    const langMap: Record<string, BundledLanguage> = {
        'js': 'javascript',
        'ts': 'typescript',
        'py': 'python',
        'rb': 'ruby',
        'sh': 'bash',
        'zsh': 'bash',
        'yml': 'yaml',
        'md': 'markdown',
    };
    
    const normalized = lang.toLowerCase();
    return (langMap[normalized] || normalized || 'text') as BundledLanguage;
}

// 下列阈值按字符数（code.length）比较：只为限流，不需要精确字节数，
// 也就不必每次渲染都用 TextEncoder 复制一份代码。
/** 同步渲染内直接高亮的代码块上限；更大的块延迟到内容稳定后高亮。 */
export const SYNC_HIGHLIGHT_MAX_BYTES = 1024;
/** 延迟高亮的上限：更大的块保持纯文本，避免主线程长时间阻塞（100K 字符 ≈ 130ms）。 */
export const DEFERRED_HIGHLIGHT_MAX_BYTES = 100 * 1024;
const LARGE_CODE_BYTES = SYNC_HIGHLIGHT_MAX_BYTES;

/**
 * 同步高亮：未初始化、语言未加载或代码过大时返回 null，由调用方降级为纯文本 / 走 worker。
 */
export function highlightSync(code: string, lang: string, theme: 'dark' | 'light'): string | null {
    const hl = getHighlighterSync();
    if (!hl || code.length > LARGE_CODE_BYTES) return null;
    try {
        return hl.codeToHtml(code, {
            lang: normalizeLanguage(lang),
            theme: theme === 'dark' ? SHIKI_DARK_THEME : SHIKI_LIGHT_THEME,
            tokenizeMaxLineLength: TOKENIZE_MAX_LINE_LENGTH,
        });
    } catch {
        /* expected: language may not be loaded in Shiki */
        return null;
    }
}

export function isLargeCode(code: string): boolean {
    return code.length > LARGE_CODE_BYTES;
}

const deferredCache = new Map<string, string>();
const DEFERRED_CACHE_MAX = 64;

function deferredCacheKey(code: string, lang: string, theme: string): string {
    let hash = 0;
    for (let i = 0; i < code.length; i++) hash = ((hash << 5) - hash + code.charCodeAt(i)) | 0;
    return `${theme}:${lang}:${code.length}:${hash}`;
}

/**
 * 大代码块（>{@link SYNC_HIGHLIGHT_MAX_BYTES}）在主线程高亮，结果按代码+语言+主题缓存。
 * 超过 {@link DEFERRED_HIGHLIGHT_MAX_BYTES} 或语言未加载时返回 null（保持纯文本）。
 *
 * 不走 Web Worker：worker 在 Electron file:// 与 webview 打包产物下都不可用
 * （产物被摇成空壳），大代码块会永远停在纯文本。
 */
export async function highlightLargeCode(code: string, lang: string, theme: 'dark' | 'light'): Promise<string | null> {
    if (code.length > DEFERRED_HIGHLIGHT_MAX_BYTES) return null;
    const themeName = theme === 'dark' ? SHIKI_DARK_THEME : SHIKI_LIGHT_THEME;
    const language = normalizeLanguage(lang);
    const key = deferredCacheKey(code, language, themeName);
    const cached = deferredCache.get(key);
    if (cached !== undefined) return cached;
    const hl = await getHighlighter();
    let html: string;
    try {
        html = hl.codeToHtml(code, { lang: language, theme: themeName, tokenizeMaxLineLength: TOKENIZE_MAX_LINE_LENGTH });
    } catch {
        /* 语言未加载：保持纯文本 */
        return null;
    }
    if (deferredCache.size >= DEFERRED_CACHE_MAX) {
        const oldest = deferredCache.keys().next().value;
        if (oldest !== undefined) deferredCache.delete(oldest);
    }
    deferredCache.set(key, html);
    return html;
}

export type { BundledLanguage };
