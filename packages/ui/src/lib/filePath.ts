/**
 * Markdown 正文中的文件路径识别（remark 插件），移植自 next 的 utils/filePath。
 * 路径判定复用 components/FilePath 的 isFilePath，保证与工具卡片等处一致。
 */
import { isFilePath } from '../components/FilePath';

// 会被 GFM 自动链接当作域名的裸文件名扩展名；只有这些裸文件名在正文中可点击
const FILENAME_LIKE_TLDS = new Set([
    'md', 'rs', 'sh', 'py', 'pl', 'cc', 'cs', 'ms', 'lk',
    'io', 'ai', 'do', 'la', 'me', 'to', 'tv', 'in', 'is',
]);

const URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/** 正文裸文件名（如 README.md），扩展名须在 FILENAME_LIKE_TLDS 中 */
export function looksLikeFilename(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.includes(' ') || URL_RE.test(trimmed)) return false;
    const match = trimmed.match(/^[\w\-.]+\.([a-zA-Z0-9]+)$/);
    return Boolean(match && FILENAME_LIKE_TLDS.has(match[1].toLowerCase()));
}

/**
 * remark 插件产出的文件引用链接前缀。含每次加载随机生成的标记：
 * 模型输出的同形链接无法猜中，只会按普通链接渲染。
 * CHIP：行内代码 / 裸文件名，渲染为文件胶囊；LINK：模型写的 [文本](相对路径)，保留原链接文本。
 */
const FILE_LINK_NONCE = Math.random().toString(36).slice(2);
const FILE_CHIP_HREF_PREFIX = `#vcoder-file-${FILE_LINK_NONCE}=`;
const FILE_LABEL_HREF_PREFIX = `#vcoder-filelink-${FILE_LINK_NONCE}=`;

export interface FileLinkTarget {
    /** 路径，可带 :行号 / :起-止 */
    text: string;
    /** true：保留 markdown 链接原文本；false：渲染为文件胶囊 */
    keepLabel: boolean;
}

/** 从文件引用链接还原目标；非文件引用返回 undefined */
export function decodeFileLinkHref(href: unknown): FileLinkTarget | undefined {
    if (typeof href !== 'string') return undefined;
    const keepLabel = href.startsWith(FILE_LABEL_HREF_PREFIX);
    if (!keepLabel && !href.startsWith(FILE_CHIP_HREF_PREFIX)) return undefined;
    const prefix = keepLabel ? FILE_LABEL_HREF_PREFIX : FILE_CHIP_HREF_PREFIX;
    try { return { text: decodeURIComponent(href.slice(prefix.length)), keepLabel }; }
    catch { return undefined; }
}

// 带协议的 URL（http:、mailto:、vscode: …）；单字母视为 Windows 盘符
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
// GitHub 风格行锚点：#L12、#L12-L20、#L12-20、#12
const LINE_ANCHOR_RE = /#L?(\d+)(?:-L?(\d+))?$/i;

/**
 * markdown 链接目标若指向本地文件，返回 `路径[:起-止]`；否则（网址、页内锚点等）返回 undefined。
 * 模型常写 [types.ts](src/hooks/types.ts#L12)：这类相对链接在 webview 内既非可打开的网址，
 * 又会被 streamdown 判为不安全 URL 显示为 [blocked]，统一改走宿主 openFile。
 */
export function localFileLinkTarget(url: string): string | undefined {
    let target = url.trim();
    if (!target || target.startsWith('#') || target.startsWith('//')) return undefined;
    const scheme = target.match(SCHEME_RE)?.[1];
    if (scheme && scheme.length > 1) {
        if (scheme.toLowerCase() !== 'file') return undefined;
        target = target.replace(/^file:\/\//i, '');
        // file:///C:/x → C:/x
        if (/^\/[a-z]:\//i.test(target)) target = target.slice(1);
    }
    try { target = decodeURI(target); } catch { /* 保留原文 */ }
    target = target.replace(/\?[^#]*/, '');
    let line = '';
    const anchor = target.match(LINE_ANCHOR_RE);
    if (anchor) {
        line = anchor[2] && anchor[2] !== anchor[1] ? `:${anchor[1]}-${anchor[2]}` : `:${anchor[1]}`;
        target = target.slice(0, anchor.index);
    } else {
        target = target.replace(/#.*$/, '');
    }
    target = target.replace(/^\.\//, '');
    // 无协议的链接目标在 webview 里只可能是本地相对 / 绝对路径；目录不处理
    if (!target || /[/\\]$/.test(target) || /[<>"|*\0]/.test(target)) return undefined;
    return `${target}${line}`;
}

// 正文以逗号、分号等分隔路径；括号保留到候选校验，避免把 (auth)、[id] 等目录截断。
const CANDIDATE_RE = /[^\s`'"<>，。；：！？、（）《》“”,;]+/g;
const BRACKET_PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE_BRACKETS = new Set([')', ']', '}']);
// 末尾可剥离的字符：标点与闭括号（用逐字符循环代替 $ 锚定正则，后者在长串上是平方级）
const TRAILING_STRIP = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}']);
// 与 isFilePath 的 300 字符上限一致：更长的候选不可能是文件名，直接跳过
const MAX_CANDIDATE_LENGTH = 300;

/** opens 依次入栈后，closers 能否恰好逐个配对弹空（closers 已去掉标点） */
function closesMirror(opens: string, closers: string[]): boolean {
    if (opens.length !== closers.length) return false;
    for (let i = 0; i < opens.length; i++) {
        if (closers[i] !== BRACKET_PAIRS[opens[opens.length - 1 - i]]) return false;
    }
    return true;
}

/**
 * 外围括号能否被完整剥离（单遍计算，等价于原先逐字符剥离 + 配平检查的循环）：
 * 中段不含括号时，外层要么成对，要么多出一个前缀开括号 / 一个末尾闭括号。
 */
function outerBracketsStrippable(opens: string, closers: string[]): boolean {
    if (opens.length === closers.length) return closesMirror(opens, closers);
    if (opens.length === closers.length + 1) return closesMirror(opens.slice(1), closers);
    if (closers.length === opens.length + 1) return closesMirror(opens, closers.slice(0, -1));
    return false;
}

interface MdNode {
    type: string;
    value?: string;
    url?: string;
    children?: MdNode[];
}

const fileLinkNode = (text: string, inlineCode: boolean): MdNode => ({
    type: 'link',
    url: `${FILE_CHIP_HREF_PREFIX}${encodeURIComponent(text)}`,
    children: [inlineCode ? { type: 'inlineCode', value: text } : { type: 'text', value: text }],
});

function splitTextNode(value: string): MdNode[] | null {
    const parts: MdNode[] = [];
    let last = 0;
    for (const match of value.matchAll(CANDIDATE_RE)) {
        const raw = match[0];
        if (raw.length > MAX_CANDIDATE_LENGTH) continue;
        // 前缀：连续开括号；后缀：连续闭括号 / 标点；中段即候选文件名，须不含括号
        let start = 0;
        while (start < raw.length && raw[start] in BRACKET_PAIRS) start++;
        let end = raw.length;
        while (end > start && TRAILING_STRIP.has(raw[end - 1])) end--;
        const token = raw.slice(start, end);
        if (!token) continue;
        let hasBracket = false;
        for (const char of token) {
            if (char in BRACKET_PAIRS || CLOSE_BRACKETS.has(char)) { hasBracket = true; break; }
        }
        if (hasBracket) continue;
        const closers: string[] = [];
        for (let i = end; i < raw.length; i++) if (CLOSE_BRACKETS.has(raw[i])) closers.push(raw[i]);
        if (!outerBracketsStrippable(raw.slice(0, start), closers)) continue;
        const index = (match.index ?? 0) + start;
        // 与原版一致：正文裸文本只识别易被当成域名的文件名；带目录的路径需写在行内代码里
        if (!looksLikeFilename(token)) continue;
        if (index > last) parts.push({ type: 'text', value: value.slice(last, index) });
        parts.push(fileLinkNode(token, false));
        last = index + token.length;
    }
    if (!parts.length) return null;
    if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
    return parts;
}

/**
 * 行内代码中的路径、正文中的裸文件名 → 带专用前缀的链接节点；
 * 指向本地文件的 markdown 链接改写目标、保留原文本；其余已有链接内部不处理。
 */
export function remarkFilePaths() {
    const walk = (node: MdNode) => {
        if (node.type === 'link') {
            const target = node.url ? localFileLinkTarget(node.url) : undefined;
            if (target) node.url = `${FILE_LABEL_HREF_PREFIX}${encodeURIComponent(target)}`;
            return;
        }
        if (!node.children || node.type === 'linkReference') return;
        node.children = node.children.flatMap((child) => {
            if (child.type === 'text' && child.value) return splitTextNode(child.value) ?? [child];
            if (child.type === 'inlineCode' && child.value && isFilePath(child.value)) return [fileLinkNode(child.value.trim(), true)];
            walk(child);
            return [child];
        });
    };
    return (tree: MdNode) => walk(tree);
}
