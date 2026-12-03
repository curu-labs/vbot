/**
 * FileViewerPanel —— 桌面端内嵌只读查看器（右侧滑出层）。
 *
 * 宿主（desktop-shell）收到 openFile / openDiff 后读取内容，回传 fileViewerContent，
 * 写入 store.viewer 后由此组件渲染。VSCode 宿主不发该消息，面板在插件端永不出现。
 *
 * - file 模式：Shiki 高亮（主线程单例，超阈值降级纯文本）+ 行号；Markdown 可在预览/源码间切换
 * - diff 模式：unified diff 双行号渲染（含上下文行）
 * - image 模式：宿主内联的 data URL，点击在适应窗口 / 原始尺寸间切换
 * - Markdown 预览：本地图片由宿主内联（assets），相对链接在查看器内打开
 * - lineRange：滚动定位并高亮
 * - 代码 / diff 行列表虚拟化：只渲染视口附近的行（文件可达 1MB、数万行）
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { useThemeMode } from '../hooks/useThemeMode';
import { cn } from '../lib/utils';
import { initHighlighter, getHighlighterSync } from '../lib/markdown';
import { parseDiffViewRows, type DiffViewRow } from '../utils/diffHunks';
import { languageFromPath } from '../utils/languageFromPath';
import type { DesktopFileNote, DesktopLineAttribution, FileViewerData } from '../types';
import {
  createReviewSourceSnapshot,
  getReviewViewerScope,
  isReviewCommentOnSource,
  selectCurrentReviewDraftComments,
  sameReviewDraftScope,
  getReviewDraftScope,
} from '../utils/reviewDraftScope';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { MarkdownContent } from './MarkdownContent';
import { Tabs, TabsList, TabsTrigger } from './tabs';
import { useFixedVirtualWindow } from './virtual-list';

/** 超过该字符数不做全量语法高亮（超长文件走视口分片高亮）。 */
const HIGHLIGHT_MAX_CHARS = 200_000;
/** 单行超过该长度不分词（与 lib/markdown 的 TOKENIZE_MAX_LINE_LENGTH 一致）：压缩后的长行逐字符分词极慢。 */
const TOKENIZE_MAX_LINE_LENGTH = 1000;
/** 超过该行数自动开启按行视口虚拟化渲染（保持 DOM 节点恒定在视口窗口内）。 */
export const VIRTUALIZE_LINE_THRESHOLD = 300;
export const VIRTUAL_ROW_HEIGHT = 20;
const VIRTUAL_OVERSCAN = 20;
const DEFAULT_VIEWPORT_HEIGHT = 640;

const SMALL_GHOST_BTN =
  'inline-flex cursor-pointer items-center justify-center rounded-xl border border-border bg-muted px-2 py-[3px] font-sans text-2xs font-semibold text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45';
const SMALL_PRIMARY_BTN =
  'inline-flex cursor-pointer items-center justify-center rounded-xl border-0 bg-primary px-2 py-[3px] font-sans text-2xs font-semibold text-primary-foreground transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45';

/**
 * 用主线程 Shiki 单例高亮（与 MarkdownContent 共用，已预载常用语言）。
 */
async function highlightToHtml(code: string, lang: string, theme: 'light' | 'dark'): Promise<string> {
  await initHighlighter();
  const hl = getHighlighterSync();
  if (!hl) throw new Error('highlighter unavailable');
  return hl.codeToHtml(code, {
    lang,
    theme: theme === 'dark' ? 'github-dark-default' : 'one-light',
    tokenizeMaxLineLength: TOKENIZE_MAX_LINE_LENGTH,
  });
}

const ERROR_KEY: Record<NonNullable<FileViewerData['error']>, string> = {
  outsideWorkspace: 'Viewer.ErrorOutsideWorkspace',
  notFound: 'Viewer.ErrorNotFound',
  binary: 'Viewer.ErrorBinary',
  readFailed: 'Viewer.ErrorReadFailed',
  tooLarge: 'Viewer.ErrorTooLarge',
};

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Markdown 内相对链接 → 工作区路径（相对当前 md 文件所在目录）。
 * 外部链接 / 锚点 / 绝对 URL 返回 null，交回默认行为。
 */
export function resolveRelativeLink(fromPath: string, href: string): string | null {
  if (!href || href.startsWith('#') || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return null;
  let target = href.split('#')[0].split('?')[0];
  if (!target) return null;
  try {
    target = decodeURI(target);
  } catch {
    /* keep raw */
  }
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  const sep = fromPath.includes('\\') && !fromPath.includes('/') ? '\\' : '/';
  const base = fromPath.split(/[\\/]/).slice(0, -1);
  for (const part of target.split(/[\\/]/)) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (base.length === 0 || base[base.length - 1] === '..') base.push('..');
      else base.pop();
    } else {
      base.push(part);
    }
  }
  return base.join(sep);
}

function ImageView({ src, alt, size }: { src: string; alt: string; size?: number }) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [fit, setFit] = useState(true);
  useEffect(() => { setDims(null); setFit(true); }, [src]);
  return (
    <div data-slot="viewer-image" className="flex min-h-full flex-col font-sans">
      <div
        data-slot="viewer-image-stage"
        data-fit={fit ? 'true' : undefined}
        className={cn(
          'flex flex-1 overflow-auto bg-secondary bg-[linear-gradient(45deg,var(--vc-muted)_25%,transparent_25%),linear-gradient(-45deg,var(--vc-muted)_25%,transparent_25%),linear-gradient(45deg,transparent_75%,var(--vc-muted)_75%),linear-gradient(-45deg,transparent_75%,var(--vc-muted)_75%)] bg-size-[16px_16px] bg-[position:0_0,0_8px,8px_-8px,-8px_0] p-3',
          fit ? 'items-center justify-center' : 'items-start justify-start',
        )}
      >
        <img
          src={src}
          alt={alt}
          className={cn(
            'block',
            fit
              ? 'max-h-[calc(100vh-160px)] max-w-full cursor-zoom-in object-contain'
              : 'cursor-zoom-out',
          )}
          onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onClick={() => setFit((v) => !v)}
        />
      </div>
      <div
        data-slot="viewer-image-meta"
        className="flex justify-center gap-3 border-t border-border px-3 py-1 text-xs text-muted-foreground"
      >
        {dims ? <span>{dims.w} × {dims.h}</span> : null}
        {size !== undefined ? <span>{formatBytes(size)}</span> : null}
      </div>
    </div>
  );
}

const SOURCE_KEY: Record<NonNullable<FileViewerData['diffSource']>, string> = {
  provided: 'Viewer.SourceProvided',
  proposed: 'Viewer.SourceProposed',
  git: 'Viewer.SourceGit',
};

function splitLines(text: string): string[] {
  const lines = text.split('\n');
  // 文件以换行结尾时末尾会多一个空串，不显示为独立行
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** 从 Shiki 产出的 HTML 中按行提取 `.line` 的内层 HTML（行数与源文本一致时才采用）。 */
export function extractShikiLines(html: string, expected: number): string[] | null {
  if (typeof DOMParser === 'undefined') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lines = Array.from(doc.querySelectorAll('pre code .line')).map((el) => el.innerHTML);
  return lines.length === expected ? lines : null;
}

function inRange(ln: number | undefined, range: [number, number] | undefined | null): boolean {
  return !!range && ln !== undefined && ln >= range[0] && ln <= range[1];
}

function lineHighlightClasses(isHl: boolean, isSel: boolean, hasComment: boolean): string {
  if (isSel) return 'bg-primary/11 shadow-[inset_3px_0_0_var(--vc-primary)]';
  if (isHl) return 'bg-muted shadow-[inset_2px_0_0_var(--vc-primary)]';
  if (hasComment) return 'shadow-[inset_3px_0_0_var(--vc-color-violet)]';
  return '';
}

function CodeView({
  path,
  content,
  lineRange,
  selectedRange,
  commentedLines,
  notedLines,
  attributionByLine,
  showBlame,
  scrollTop = 0,
  viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  onSelectLine,
}: {
  path: string;
  content: string;
  lineRange?: [number, number];
  selectedRange?: [number, number] | null;
  commentedLines?: Set<number>;
  notedLines?: Set<number>;
  attributionByLine?: Map<number, DesktopLineAttribution>;
  showBlame?: boolean;
  scrollTop?: number;
  viewportHeight?: number;
  onSelectLine?: (ln: number, shiftKey: boolean) => void;
}) {
  const themeMode = useThemeMode();
  const lines = useMemo(() => splitLines(content), [content]);
  const {
    isVirtualized,
    startIndex: startIdx,
    topSpacerHeight: topPad,
    bottomSpacerHeight: bottomPad,
    slice,
  } = useFixedVirtualWindow<string>({
    totalCount: lines.length,
    rowHeight: VIRTUAL_ROW_HEIGHT,
    scrollTop,
    viewportHeight,
    overscan: VIRTUAL_OVERSCAN,
    threshold: VIRTUALIZE_LINE_THRESHOLD,
  });
  const visibleLines = useMemo(
    () => slice(lines),
    [slice, lines],
  );
  const [htmlLines, setHtmlLines] = useState<string[] | null>(null);

  useEffect(() => {
    setHtmlLines(null);
    const lang = languageFromPath(path);
    if (lang === 'text') return;
    if (!isVirtualized && content.length > HIGHLIGHT_MAX_CHARS) return;
    let cancelled = false;
    // 全量模式直接高亮全文；虚拟化模式仅对当前视口切片做 Shiki 高亮，兼顾大文件 60fps 与语法着色
    const sliceSource = isVirtualized
      ? visibleLines.join('\n')
      : (content.endsWith('\n') ? content.slice(0, -1) : content);
    const expectedCount = isVirtualized ? visibleLines.length : lines.length;
    if (!sliceSource || expectedCount === 0) return;
    highlightToHtml(sliceSource, lang, themeMode)
      .then((html) => {
        if (!cancelled) setHtmlLines(extractShikiLines(html, expectedCount));
      })
      .catch(() => { /* 高亮失败保持纯文本 */ });
    return () => { cancelled = true; };
  }, [path, content, themeMode, lines.length, isVirtualized, visibleLines]);

  return (
    <div
      data-slot="viewer-code"
      className="min-w-max py-1"
      role="table"
      data-virtualized={isVirtualized ? 'true' : 'false'}
    >
      {topPad > 0 && (
        <div
          data-slot="viewer-virtual-spacer"
          data-testid="viewer-virtual-spacer-top"
          className="pointer-events-none w-full"
          style={{ height: `${topPad}px` }}
          aria-hidden="true"
        />
      )}
      {visibleLines.map((line, idx) => {
        const i = startIdx + idx;
        const ln = i + 1;
        const isHl = inRange(ln, lineRange);
        const isSel = inRange(ln, selectedRange);
        const hasComment = commentedLines?.has(ln) ?? false;
        const hasNote = notedLines?.has(ln) ?? false;
        const attr = showBlame ? attributionByLine?.get(ln) : undefined;
        const isAttrHead = Boolean(attr && attr.startLine === ln);
        const htmlLine = htmlLines ? htmlLines[isVirtualized ? idx : i] : undefined;
        return (
          <div
            key={ln}
            data-slot="viewer-line"
            data-ln={ln}
            data-highlighted={isHl ? 'true' : undefined}
            data-selected={isSel ? 'true' : undefined}
            data-commented={hasComment ? 'true' : undefined}
            data-noted={hasNote ? 'true' : undefined}
            className={cn('flex whitespace-pre', lineHighlightClasses(isHl, isSel, hasComment || hasNote))}
            role="row"
          >
            <span
              data-slot="viewer-ln"
              className={cn(
                'sticky left-0 min-w-12 shrink-0 cursor-pointer pr-3 pl-2 text-right select-none hover:text-foreground hover:opacity-100',
                (isHl || isSel)
                  ? 'bg-muted text-foreground opacity-100'
                  : 'bg-background text-muted-foreground opacity-70',
              )}
              aria-hidden="true"
              onClick={onSelectLine ? (e) => onSelectLine(ln, e.shiftKey) : undefined}
            >
              {hasComment && (
                <span
                  data-slot="viewer-ln-badge"
                  className="mr-1 inline-block size-1.5 rounded-full bg-primary align-middle"
                  title="Queued review comment"
                />
              )}
              {!hasComment && hasNote && (
                <span
                  data-slot="viewer-note-badge"
                  className="mr-1 inline-block size-1.5 rounded-full bg-warning align-middle"
                  title="File note"
                />
              )}
              {ln}
            </span>
            {showBlame && (
              <span
                data-slot="viewer-blame-gutter"
                data-source={attr?.source}
                className={cn(
                  'w-32 shrink-0 truncate border-r border-border/60 px-2 text-2xs select-none',
                  attr?.source === 'agent'
                    ? 'font-medium text-primary'
                    : attr?.source === 'uncommitted'
                      ? 'text-warning'
                      : 'text-muted-foreground',
                )}
                title={attr?.detail ?? attr?.label ?? ''}
              >
                {isAttrHead ? attr!.label : ''}
              </span>
            )}
            {htmlLine !== undefined ? (
              <span
                data-slot="viewer-src"
                className="flex-1 pr-3 text-secondary-foreground [&_span]:!bg-transparent"
                dangerouslySetInnerHTML={{ __html: htmlLine || ' ' }}
              />
            ) : (
              <span data-slot="viewer-src" className="flex-1 pr-3 text-secondary-foreground">
                {line || ' '}
              </span>
            )}
          </div>
        );
      })}
      {bottomPad > 0 && (
        <div
          data-slot="viewer-virtual-spacer"
          data-testid="viewer-virtual-spacer-bottom"
          className="pointer-events-none w-full"
          style={{ height: `${bottomPad}px` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

function DiffView({
  diff,
  lineRange,
  selectedRange,
  commentedLines,
  scrollTop = 0,
  viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  onSelectLine,
}: {
  diff: string;
  lineRange?: [number, number];
  selectedRange?: [number, number] | null;
  commentedLines?: Set<number>;
  scrollTop?: number;
  viewportHeight?: number;
  onSelectLine?: (ln: number, shiftKey: boolean) => void;
}) {
  const rows = useMemo(() => parseDiffViewRows(diff), [diff]);
  const {
    isVirtualized,
    startIndex: startIdx,
    topSpacerHeight: topPad,
    bottomSpacerHeight: bottomPad,
    slice,
  } = useFixedVirtualWindow<DiffViewRow>({
    totalCount: rows.length,
    rowHeight: VIRTUAL_ROW_HEIGHT,
    scrollTop,
    viewportHeight,
    overscan: VIRTUAL_OVERSCAN,
    threshold: VIRTUALIZE_LINE_THRESHOLD,
  });
  if (rows.length === 0) {
    return (
      <pre data-slot="viewer-raw" className="m-0 p-3 whitespace-pre text-secondary-foreground">
        {diff}
      </pre>
    );
  }
  const visibleRows = slice(rows);

  return (
    <div
      data-slot="viewer-diff"
      className="min-w-max pb-1"
      role="table"
      data-virtualized={isVirtualized ? 'true' : 'false'}
    >
      {topPad > 0 && (
        <div
          data-slot="viewer-virtual-spacer"
          data-testid="viewer-virtual-spacer-top"
          className="pointer-events-none w-full"
          style={{ height: `${topPad}px` }}
          aria-hidden="true"
        />
      )}
      {visibleRows.map((row: DiffViewRow, idx) => {
        const i = startIdx + idx;
        if (row.kind === 'hunk') {
          return (
            <div
              key={i}
              data-slot="viewer-hunk"
              className="border-y border-border bg-secondary px-3 py-[3px] whitespace-pre text-muted-foreground"
              role="row"
            >
              {row.header}
            </div>
          );
        }
        if (row.kind === 'meta') {
          return (
            <div key={i} data-slot="viewer-drow" data-kind="meta" className="flex whitespace-pre" role="row">
              <span data-slot="viewer-ln-old" className="w-11 shrink-0 pr-2 text-right text-muted-foreground opacity-60 select-none" />
              <span data-slot="viewer-ln-new" className="w-11 shrink-0 pr-2 text-right text-muted-foreground opacity-60 select-none" />
              <span data-slot="viewer-sign" className="w-4 shrink-0 text-center select-none" />
              <span data-slot="viewer-src" className="flex-1 pr-3 text-muted-foreground italic">{row.code}</span>
            </div>
          );
        }
        const oldLn = row.kind === 'add' ? undefined : row.oldLn;
        const newLn = row.kind === 'del' ? undefined : row.newLn;
        const targetLn = newLn ?? oldLn;
        const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ';
        const hl = inRange(newLn, lineRange);
        const sel = inRange(targetLn, selectedRange);
        const hasComment = targetLn !== undefined && (commentedLines?.has(targetLn) ?? false);
        return (
          <div
            key={i}
            data-slot="viewer-drow"
            data-kind={row.kind}
            data-ln={newLn}
            data-highlighted={hl ? 'true' : undefined}
            data-selected={sel ? 'true' : undefined}
            data-commented={hasComment ? 'true' : undefined}
            className={cn(
              'flex whitespace-pre',
              row.kind === 'add' && 'bg-success-subtle',
              row.kind === 'del' && 'bg-destructive-subtle',
              lineHighlightClasses(hl, sel, hasComment),
            )}
            role="row"
          >
            <span
              data-slot="viewer-ln-old"
              className="w-11 shrink-0 cursor-pointer pr-2 text-right text-muted-foreground opacity-60 select-none hover:text-foreground hover:opacity-100"
              aria-hidden="true"
              onClick={onSelectLine && targetLn !== undefined ? (e) => onSelectLine(targetLn, e.shiftKey) : undefined}
            >
              {oldLn ?? ''}
            </span>
            <span
              data-slot="viewer-ln-new"
              className="w-11 shrink-0 cursor-pointer pr-2 text-right text-muted-foreground opacity-60 select-none hover:text-foreground hover:opacity-100"
              aria-hidden="true"
              onClick={onSelectLine && targetLn !== undefined ? (e) => onSelectLine(targetLn, e.shiftKey) : undefined}
            >
              {hasComment && (
                <span
                  data-slot="viewer-ln-badge"
                  className="mr-1 inline-block size-1.5 rounded-full bg-primary align-middle"
                  title="Queued review comment"
                />
              )}
              {newLn ?? ''}
            </span>
            <span
              data-slot="viewer-sign"
              className={cn(
                'w-4 shrink-0 text-center select-none',
                row.kind === 'add' && 'text-success',
                row.kind === 'del' && 'text-destructive',
              )}
              aria-hidden="true"
            >
              {sign}
            </span>
            <span
              data-slot="viewer-src"
              className={cn(
                'flex-1 pr-3',
                row.kind === 'add'
                  ? 'text-success'
                  : row.kind === 'del'
                    ? 'text-destructive'
                    : 'text-secondary-foreground',
              )}
            >
              {row.code || ' '}
            </span>
          </div>
        );
      })}
      {bottomPad > 0 && (
        <div
          data-slot="viewer-virtual-spacer"
          data-testid="viewer-virtual-spacer-bottom"
          className="pointer-events-none w-full"
          style={{ height: `${bottomPad}px` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

/**
 * 提取选中行区间的代码片段（file 或 diff 模式下用于内联评论引用）。
 */
export function extractSelectedSnippet(viewer: FileViewerData, range: [number, number]): string {
  const [start, end] = range;
  if (viewer.mode === 'file' && viewer.content) {
    const lines = splitLines(viewer.content);
    return lines.slice(Math.max(0, start - 1), end).join('\n');
  }
  if (viewer.mode === 'diff' && viewer.diff) {
    const rows = parseDiffViewRows(viewer.diff);
    const matched = rows.filter((r): r is Extract<DiffViewRow, { kind: 'ctx' | 'add' | 'del' }> => {
      if (r.kind !== 'ctx' && r.kind !== 'add' && r.kind !== 'del') return false;
      const ln = r.kind === 'del' ? r.oldLn : r.newLn;
      return ln >= start && ln <= end;
    });
    return matched
      .map((r) => `${r.kind === 'add' ? '+' : r.kind === 'del' ? '-' : ' '}${r.code}`)
      .join('\n');
  }
  return '';
}

export function formatLineReference(filePath: string, range: [number, number]): string {
  const [start, end] = range;
  return start === end ? `@${filePath}#L${start}` : `@${filePath}#L${start}-L${end}`;
}

export interface FileViewerContentProps {
  viewer: FileViewerData;
  /** 点击引用或提交行级评论后的可选回调（如聚焦输入框）。 */
  onActionSubmitted?: () => void;
}

export function FileViewerContent({ viewer, onActionSubmitted }: FileViewerContentProps) {
  const { t, language } = useI18n();
  const reviewScope = useMemo(() => getReviewViewerScope(viewer, useStore.getState()), [viewer]);
  const reviewSource = useMemo(() => createReviewSourceSnapshot(viewer), [viewer]);
  const {
    setComposerPrefill,
    updateComposerDraft,
    currentSessionId,
    desktopWorkspaceState,
    reviewDraftComments,
    addReviewDraftComment,
    removeReviewDraftComment,
    clearReviewDraftComments,
    submitReviewDraftComments,
  } = useStore(
    (s) => ({
      setComposerPrefill: s.setComposerPrefill,
      updateComposerDraft: s.updateComposerDraft,
      currentSessionId: s.currentSessionId,
      desktopWorkspaceState: s.desktopWorkspaceState,
      reviewDraftComments: selectCurrentReviewDraftComments(s),
      addReviewDraftComment: s.addReviewDraftComment,
      removeReviewDraftComment: s.removeReviewDraftComment,
      clearReviewDraftComments: s.clearReviewDraftComments,
      submitReviewDraftComments: s.submitReviewDraftComments,
    }),
    shallow,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const [mdSource, setMdSource] = useState(false);
  const [selectedRange, setSelectedRange] = useState<[number, number] | null>(null);
  const [anchorLn, setAnchorLn] = useState<number | null>(null);
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [blameOpen, setBlameOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteKind, setNoteKind] = useState<DesktopFileNote['kind']>('comment');
  const [noteText, setNoteText] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
  const zh = language.startsWith('zh');

  const normalizedViewerPath = useMemo(
    () => viewer.path.replace(/\\/g, '/').replace(/^(\.\/)+/, ''),
    [viewer.path],
  );
  const effectiveNotes = useMemo<DesktopFileNote[]>(() => {
    const wsNotes = desktopWorkspaceState?.fileNotes;
    if (Array.isArray(wsNotes)) {
      return wsNotes.filter(
        (n) => n.path.replace(/\\/g, '/').replace(/^(\.\/)+/, '') === normalizedViewerPath,
      );
    }
    return viewer.notes ?? [];
  }, [desktopWorkspaceState?.fileNotes, viewer.notes, normalizedViewerPath]);

  const notedLines = useMemo(() => {
    const set = new Set<number>();
    for (const n of effectiveNotes) {
      for (let ln = n.lineRange[0]; ln <= n.lineRange[1]; ln++) {
        set.add(ln);
      }
    }
    return set;
  }, [effectiveNotes]);

  const attributionByLine = useMemo(() => {
    const map = new Map<number, DesktopLineAttribution>();
    for (const item of viewer.attributions ?? []) {
      for (let ln = item.startLine; ln <= item.endLine; ln++) {
        map.set(ln, item);
      }
    }
    return map;
  }, [viewer.attributions]);

  const selectedAttribution = selectedRange ? attributionByLine.get(selectedRange[0]) : undefined;

  const isMarkdown = viewer.mode === 'file' && !viewer.error && languageFromPath(viewer.path) === 'markdown';

  const commentedLines = useMemo(() => {
    const set = new Set<number>();
    for (const item of reviewDraftComments) {
      if (item.path === viewer.path && isReviewCommentOnSource(item, reviewSource)) {
        for (let ln = item.lineRange[0]; ln <= item.lineRange[1]; ln++) {
          set.add(ln);
        }
      }
    }
    return set;
  }, [reviewDraftComments, viewer.path, reviewSource]);

  // 打开新内容时：Markdown 默认预览；带 lineRange 时进源码视图才能按行定位。
  useEffect(() => {
    setMdSource(!!viewer.lineRange);
    setSelectedRange(viewer.lineRange ?? null);
    setAnchorLn(viewer.lineRange?.[0] ?? null);
    setCommentOpen(false);
    setCommentText('');
    setNoteOpen(false);
    setNoteText('');
    setScrollTop(0);
  }, [viewer.path, viewer.mode, viewer.lineRange]);

  useEffect(() => {
    setBlameOpen(false);
  }, [viewer.path]);

  // 打开或切换源码时按 lineRange 定位到目标行，无目标行则滚回顶部。
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (body.clientHeight > 0) {
      setViewportHeight(body.clientHeight);
    }
    const start = viewer.lineRange?.[0];
    if (start !== undefined) {
      const target = body.querySelector<HTMLElement>(`[data-ln="${start}"]`);
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'center' });
      } else {
        let rowIdx = start - 1;
        if (viewer.mode === 'diff' && viewer.diff) {
          const diffRows = parseDiffViewRows(viewer.diff);
          const found = diffRows.findIndex(
            (r) => r.kind !== 'hunk' && r.kind !== 'meta' && r.kind !== 'del' && r.newLn === start,
          );
          if (found !== -1) rowIdx = found;
        }
        const nextTop = Math.max(0, (rowIdx - 4) * VIRTUAL_ROW_HEIGHT);
        body.scrollTop = nextTop;
        setScrollTop(nextTop);
      }
    } else {
      body.scrollTop = 0;
      setScrollTop(0);
    }
  }, [viewer, mdSource]);

  const handleSelectLine = (ln: number, shiftKey: boolean) => {
    if (shiftKey && anchorLn !== null) {
      const start = Math.min(anchorLn, ln);
      const end = Math.max(anchorLn, ln);
      setSelectedRange([start, end]);
    } else if (selectedRange && selectedRange[0] === ln && selectedRange[1] === ln && !commentOpen) {
      setSelectedRange(null);
      setAnchorLn(null);
    } else {
      setAnchorLn(ln);
      setSelectedRange([ln, ln]);
    }
  };

  const getExistingDraftText = (): string => {
    const s = useStore.getState();
    const draft = s.currentSessionId
      ? s.sessionStates.get(s.currentSessionId)?.composerDraft
      : s.preSessionDraft;
    return draft?.text ?? '';
  };

  const handleQuoteRange = () => {
    if (!selectedRange || !sameReviewDraftScope(reviewScope, getReviewDraftScope(useStore.getState()))) return;
    const refText = formatLineReference(viewer.path, selectedRange);
    const existing = getExistingDraftText().trimEnd();
    const next = existing ? `${existing} ${refText} ` : `${refText} `;
    updateComposerDraft(currentSessionId, { text: next });
    setComposerPrefill({ text: next, autoSend: false, requestId: Date.now() });
    onActionSubmitted?.();
  };

  const handleQueueComment = () => {
    if (!selectedRange) return;
    const note = commentText.trim();
    if (!note) return;
    const snippet = extractSelectedSnippet(viewer, selectedRange);
    const lang = viewer.mode === 'diff' ? 'diff' : languageFromPath(viewer.path);
    addReviewDraftComment({
      path: viewer.path,
      lineRange: selectedRange,
      snippet,
      language: lang,
      comment: note,
      scope: reviewScope,
      source: reviewSource,
    });
    setCommentOpen(false);
    setCommentText('');
  };

  const handleSubmitComment = (autoSend: boolean) => {
    if (!selectedRange) return;
    const note = commentText.trim();
    if (!note) return;
    const id = addReviewDraftComment({
      path: viewer.path,
      lineRange: selectedRange,
      snippet: extractSelectedSnippet(viewer, selectedRange),
      language: viewer.mode === 'diff' ? 'diff' : languageFromPath(viewer.path),
      comment: note,
      scope: reviewScope,
      source: reviewSource,
    });
    submitReviewDraftComments(autoSend, [id]);
    setCommentOpen(false);
    setCommentText('');
    onActionSubmitted?.();
  };

  const fileName = viewer.path.split(/[\\/]/).pop() || viewer.path;

  let body: ReactNode;
  if (viewer.error) {
    body = (
      <div data-slot="viewer-error" className="px-3 py-5 text-center font-sans text-destructive" role="alert">
        {t(ERROR_KEY[viewer.error])}
        {viewer.errorDetail ? (
          <div data-slot="viewer-error-detail" className="mt-1 wrap-anywhere font-mono text-2xs text-muted-foreground">
            {viewer.errorDetail}
          </div>
        ) : null}
      </div>
    );
  } else if (viewer.mode === 'diff') {
    body = (
      <DiffView
        diff={viewer.diff ?? ''}
        lineRange={viewer.lineRange}
        selectedRange={selectedRange}
        commentedLines={commentedLines}
        scrollTop={scrollTop}
        viewportHeight={viewportHeight}
        onSelectLine={handleSelectLine}
      />
    );
  } else if (viewer.mode === 'image') {
    body = viewer.imageSrc
      ? <ImageView src={viewer.imageSrc} alt={fileName} size={viewer.size} />
      : <div data-slot="viewer-empty" className="px-3 py-5 text-center font-sans text-muted-foreground">{t('Viewer.Empty')}</div>;
  } else if (!viewer.content) {
    body = <div data-slot="viewer-empty" className="px-3 py-5 text-center font-sans text-muted-foreground">{t('Viewer.Empty')}</div>;
  } else if (isMarkdown && !mdSource) {
    const fromPath = viewer.path;
    body = (
      <div data-slot="viewer-md" className="p-3 font-sans text-base leading-[1.6] [&_img]:h-auto [&_img]:max-w-full">
        <MarkdownContent
          content={viewer.content}
          imageAssets={viewer.assets}
          onLinkClick={(href) => {
            const target = resolveRelativeLink(fromPath, href);
            if (!target) return false;
            postMessage({ type: 'openFile', path: target });
            return true;
          }}
        />
      </div>
    );
  } else {
    body = (
      <CodeView
        path={viewer.path}
        content={viewer.content}
        lineRange={viewer.lineRange}
        selectedRange={selectedRange}
        commentedLines={commentedLines}
        notedLines={notedLines}
        attributionByLine={attributionByLine}
        showBlame={blameOpen}
        scrollTop={scrollTop}
        viewportHeight={viewportHeight}
        onSelectLine={handleSelectLine}
      />
    );
  }

  return (
    <div data-slot="viewer-content-root" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-slot="viewer-bar"
        className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-2 text-xs"
      >
        <span
          data-slot="viewer-mode"
          data-mode={viewer.mode}
          className={cn(
            'shrink-0 rounded-full border border-border px-[7px] py-px text-2xs font-semibold',
            viewer.mode === 'diff'
              ? 'text-primary'
              : viewer.mode === 'image'
                ? 'text-violet'
                : 'text-secondary-foreground',
          )}
        >
          {viewer.mode === 'diff' ? t('Viewer.Diff') : viewer.mode === 'image' ? t('Viewer.Image') : t('Viewer.File')}
        </span>
        <span
          data-slot="viewer-path"
          className="min-w-0 flex-1 truncate text-left font-mono text-muted-foreground [direction:rtl]"
          title={viewer.path}
        >
          {viewer.path}
        </span>
        {viewer.mode === 'diff' && viewer.diffSource ? (
          <span data-slot="viewer-source" className="shrink-0 text-muted-foreground">
            {t(SOURCE_KEY[viewer.diffSource])}
          </span>
        ) : null}
        {isMarkdown ? (
          <Tabs
            value={mdSource ? 'source' : 'preview'}
            onValueChange={(v) => setMdSource(v === 'source')}
          >
            <TabsList
              data-slot="viewer-seg"
              className="inline-flex shrink-0 gap-0.5 rounded-lg bg-muted p-0.5"
            >
              <TabsTrigger
                value="preview"
                data-slot="viewer-seg-btn"
                data-active={!mdSource ? 'true' : undefined}
                className={cn(
                  'cursor-pointer rounded-sm border-0 px-[9px] py-0.5 font-sans text-2xs',
                  !mdSource
                    ? 'bg-background font-semibold text-foreground shadow-xs'
                    : 'bg-transparent text-muted-foreground',
                )}
              >
                {t('Viewer.Preview')}
              </TabsTrigger>
              <TabsTrigger
                value="source"
                data-slot="viewer-seg-btn"
                data-active={mdSource ? 'true' : undefined}
                className={cn(
                  'cursor-pointer rounded-sm border-0 px-[9px] py-0.5 font-sans text-2xs',
                  mdSource
                    ? 'bg-background font-semibold text-foreground shadow-xs'
                    : 'bg-transparent text-muted-foreground',
                )}
              >
                {t('Viewer.Source')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
        {!viewer.error && viewer.mode !== 'image' ? (
          <button
            type="button"
            data-slot="viewer-blame-toggle"
            data-testid="viewer-blame-toggle"
            aria-pressed={blameOpen}
            className={cn(blameOpen ? SMALL_PRIMARY_BTN : SMALL_GHOST_BTN, 'shrink-0 px-[9px] py-1')}
            onClick={() => {
              const next = !blameOpen;
              setBlameOpen(next);
              if (next) {
                if (isMarkdown) setMdSource(true);
                postMessage({
                  type: 'getFileAttribution',
                  path: viewer.path,
                  ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                });
              }
            }}
            title={zh ? '查看行级代码归因（AI 工具写入 vs Git 提交）' : 'Inspect line attribution (AI tool writes vs Git blame)'}
          >
            {zh ? '归因' : 'Blame'}
          </button>
        ) : null}
        <button
          type="button"
          data-slot="viewer-external"
          className={cn(SMALL_GHOST_BTN, 'shrink-0 px-[9px] py-1')}
          onClick={() => postMessage({ type: 'openFileExternal', path: viewer.path })}
        >
          {t('Viewer.OpenExternal')}
        </button>
      </div>
      {effectiveNotes.length > 0 && (
        <div
          data-slot="viewer-file-notes"
          data-testid="viewer-file-notes"
          className="flex shrink-0 flex-col gap-1 border-b border-border bg-card px-3 py-1.5"
          role="region"
          aria-label={zh ? '文件批注' : 'File notes'}
        >
          <div className="flex items-center justify-between text-2xs font-semibold text-muted-foreground">
            <span>{zh ? `文件锚定批注 (${effectiveNotes.length})` : `Anchored notes (${effectiveNotes.length})`}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {effectiveNotes.map((note) => (
              <span
                key={note.id}
                data-slot="viewer-note-pill"
                data-testid="viewer-note-pill"
                className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-secondary px-2 py-0.5 text-2xs"
              >
                <span className="rounded-[3px] bg-muted px-1 font-mono uppercase text-muted-foreground">
                  {note.kind}
                </span>
                <button
                  type="button"
                  className="cursor-pointer border-0 bg-transparent p-0 font-mono text-primary hover:underline"
                  onClick={() => {
                    if (isMarkdown) setMdSource(true);
                    setSelectedRange(note.lineRange);
                    setAnchorLn(note.lineRange[0]);
                  }}
                >
                  {note.lineRange[0] === note.lineRange[1]
                    ? `L${note.lineRange[0]}`
                    : `L${note.lineRange[0]}-L${note.lineRange[1]}`}
                </button>
                <span className="truncate text-foreground" title={note.text}>
                  {note.text}
                </span>
                <button
                  type="button"
                  data-testid="viewer-note-to-review-btn"
                  className="cursor-pointer border-0 bg-transparent px-1 py-0 font-mono text-2xs text-secondary-foreground hover:text-primary"
                  title={zh ? '转为本会话审查意见' : 'Add note to review queue'}
                  onClick={() => {
                    addReviewDraftComment({
                      path: viewer.path,
                      lineRange: note.lineRange,
                      snippet: extractSelectedSnippet(viewer, note.lineRange),
                      language: viewer.mode === 'diff' ? 'diff' : languageFromPath(viewer.path),
                      comment: `[${note.kind}] ${note.text}`,
                      scope: reviewScope,
                      source: reviewSource,
                    });
                  }}
                >
                  @AI
                </button>
                <button
                  type="button"
                  data-testid="viewer-note-remove-btn"
                  className="cursor-pointer border-0 bg-transparent px-0.5 py-0 text-xs text-muted-foreground hover:text-destructive"
                  aria-label={zh ? '删除批注' : 'Remove note'}
                  onClick={() => postMessage({ type: 'removeFileNote', noteId: note.id })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {reviewDraftComments.length > 0 && (
        <div
          data-slot="viewer-review-queue-bar"
          data-testid="review-queue-bar"
          className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-secondary px-3 py-1.5"
          role="region"
          aria-label="Review queue"
        >
          <div className="flex items-center justify-between gap-2">
            <span data-slot="viewer-review-queue-title" className="text-xs font-semibold text-foreground">
              {t('Viewer.ReviewQueueTitle', { 0: String(reviewDraftComments.length) })}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-slot="viewer-queue-insert-btn"
                data-testid="insert-review-queue-btn"
                className={SMALL_GHOST_BTN}
                onClick={() => {
                  submitReviewDraftComments(false);
                  onActionSubmitted?.();
                }}
              >
                {t('Viewer.InsertReviewQueue')}
              </button>
              <button
                type="button"
                data-slot="viewer-queue-submit-btn"
                data-testid="submit-review-queue-btn"
                className={SMALL_PRIMARY_BTN}
                onClick={() => {
                  submitReviewDraftComments(true);
                  onActionSubmitted?.();
                }}
              >
                {t('Viewer.SubmitReviewQueue', { 0: String(reviewDraftComments.length) })}
              </button>
              <button
                type="button"
                data-slot="viewer-queue-clear-btn"
                className={SMALL_GHOST_BTN}
                onClick={() => clearReviewDraftComments()}
              >
                {t('Viewer.ClearReviewQueue')}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {reviewDraftComments.map((item) => (
              <span
                key={item.id}
                data-slot="viewer-review-queue-pill"
                data-testid="review-queue-pill"
                className="inline-flex max-w-[280px] items-center gap-1.5 rounded-sm border border-border bg-background px-[7px] py-0.5 text-2xs"
              >
                <code data-slot="pill-ref" className="shrink-0 font-mono text-primary">
                  {formatLineReference(item.path, item.lineRange)}
                </code>
                <span data-slot="pill-note" className="truncate text-secondary-foreground" title={item.comment}>
                  {item.comment}
                </span>
                <small title={`${item.source.kind} ${item.source.revision}`}>
                  {language === 'zh-CN' ? '来源快照' : 'Source snapshot'}
                  {item.path === viewer.path && !isReviewCommentOnSource(item, reviewSource)
                    ? (language === 'zh-CN' ? ' · 内容已变化' : ' · content changed') : ''}
                </small>
                <button
                  type="button"
                  data-slot="pill-remove"
                  className="cursor-pointer border-0 bg-transparent px-0.5 py-0 text-xs text-muted-foreground hover:text-foreground"
                  aria-label="Remove comment"
                  onClick={() => removeReviewDraftComment(item.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      {selectedRange && !viewer.error && viewer.mode !== 'image' && (
        <div
          data-slot="viewer-selection-bar"
          data-testid="viewer-selection-bar"
          className="flex shrink-0 flex-col gap-2 border-b border-border bg-secondary px-3 py-1.5"
          role="region"
          aria-label="Selected lines"
        >
          <div className="flex min-w-0 items-center justify-between gap-2">
            <code data-slot="viewer-selection-ref" className="truncate font-mono text-xs text-primary">
              {formatLineReference(viewer.path, selectedRange)}
            </code>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-slot="viewer-quote-btn"
                className={SMALL_GHOST_BTN}
                onClick={handleQuoteRange}
              >
                {t('Viewer.QuoteLines')}
              </button>
              <button
                type="button"
                data-slot="viewer-comment-toggle-btn"
                data-active={commentOpen ? 'true' : undefined}
                className={commentOpen ? SMALL_PRIMARY_BTN : SMALL_GHOST_BTN}
                onClick={() => {
                  setCommentOpen((v) => !v);
                  setNoteOpen(false);
                }}
              >
                {t('Viewer.CommentLines')}
              </button>
              <button
                type="button"
                data-slot="viewer-note-toggle-btn"
                data-testid="viewer-note-toggle-btn"
                data-active={noteOpen ? 'true' : undefined}
                className={noteOpen ? SMALL_PRIMARY_BTN : SMALL_GHOST_BTN}
                onClick={() => {
                  setNoteOpen((v) => !v);
                  setCommentOpen(false);
                }}
              >
                {zh ? '批注' : 'Note'}
              </button>
              <button
                type="button"
                data-slot="viewer-selection-clear"
                className={SMALL_GHOST_BTN}
                title={t('V2.Confirm.Cancel')}
                onClick={() => {
                  setSelectedRange(null);
                  setAnchorLn(null);
                  setCommentOpen(false);
                  setNoteOpen(false);
                }}
              >
                ×
              </button>
            </div>
          </div>
          {blameOpen && selectedAttribution && (
            <div
              data-slot="viewer-attribution-detail"
              data-testid="viewer-attribution-detail"
              className="flex items-center gap-2 rounded-sm border border-border bg-background px-2 py-1 text-2xs text-secondary-foreground"
            >
              <span
                className={cn(
                  'rounded-[3px] px-1 font-mono font-semibold',
                  selectedAttribution.source === 'agent'
                    ? 'bg-primary/15 text-primary'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                {selectedAttribution.label}
              </span>
              <span className="truncate">
                {selectedAttribution.detail ?? selectedAttribution.label}
              </span>
            </div>
          )}
          {noteOpen && (
            <div
              data-slot="viewer-note-box"
              data-testid="viewer-note-box"
              className="flex items-center gap-1.5 pt-0.5"
            >
              <select
                data-testid="viewer-note-kind"
                aria-label={zh ? '批注类型' : 'Note kind'}
                className="h-7 rounded-sm border border-border bg-background px-1.5 font-mono text-2xs text-foreground"
                value={noteKind}
                onChange={(e) => setNoteKind(e.target.value as DesktopFileNote['kind'])}
              >
                <option value="comment">comment</option>
                <option value="todo">todo</option>
                <option value="issue">issue</option>
                <option value="rationale">rationale</option>
              </select>
              <input
                type="text"
                data-testid="viewer-note-input"
                className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2 font-sans text-xs text-foreground outline-none focus:border-primary"
                placeholder={zh ? '保存文件持久化批注…' : 'Leave a persistent file note…'}
                value={noteText}
                autoFocus
                onChange={(e) => setNoteText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === 'Enter' && noteText.trim()) {
                    e.preventDefault();
                    postMessage({
                      type: 'addFileNote',
                      path: viewer.path,
                      lineRange: selectedRange,
                      kind: noteKind,
                      text: noteText.trim(),
                      ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                    });
                    setNoteText('');
                    setNoteOpen(false);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setNoteOpen(false);
                  }
                }}
              />
              <button
                type="button"
                data-testid="viewer-note-save-btn"
                className={cn(SMALL_PRIMARY_BTN, 'h-7 px-2.5')}
                disabled={!noteText.trim()}
                onClick={() => {
                  if (!noteText.trim()) return;
                  postMessage({
                    type: 'addFileNote',
                    path: viewer.path,
                    lineRange: selectedRange,
                    kind: noteKind,
                    text: noteText.trim(),
                    ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                  });
                  setNoteText('');
                  setNoteOpen(false);
                }}
              >
                {zh ? '保存批注' : 'Save note'}
              </button>
            </div>
          )}
          {commentOpen && (
            <div
              data-slot="viewer-comment-box"
              data-testid="viewer-comment-box"
              className="flex flex-col gap-1.5 pt-0.5"
            >
              <textarea
                data-slot="viewer-comment-input"
                className="min-h-[52px] w-full resize-y rounded-sm border border-border bg-background px-2 py-1.5 font-sans text-sm leading-[1.45] text-foreground outline-none focus:border-primary"
                rows={2}
                placeholder={t('Viewer.CommentPlaceholder')}
                value={commentText}
                autoFocus
                onChange={(e) => setCommentText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSubmitComment(e.shiftKey);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setCommentOpen(false);
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <span data-slot="viewer-comment-hint" className="text-2xs text-muted-foreground">
                  {t('Viewer.CommentHint')}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-slot="viewer-comment-queue"
                    data-testid="viewer-comment-queue-btn"
                    className={cn(SMALL_GHOST_BTN, 'px-[9px]')}
                    disabled={!commentText.trim()}
                    onClick={handleQueueComment}
                  >
                    {t('Viewer.QueueComment')}
                  </button>
                  <button
                    type="button"
                    data-slot="viewer-comment-insert"
                    className={cn(SMALL_GHOST_BTN, 'px-[9px]')}
                    disabled={!commentText.trim()}
                    onClick={() => handleSubmitComment(false)}
                  >
                    {t('Viewer.AddToComposer')}
                  </button>
                  <button
                    type="button"
                    data-slot="viewer-comment-send"
                    className={cn(SMALL_PRIMARY_BTN, 'px-[9px]')}
                    disabled={!commentText.trim()}
                    onClick={() => handleSubmitComment(true)}
                  >
                    {t('Viewer.SendReviewNow')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {viewer.notice === 'noChanges' ? (
        <div data-slot="viewer-notice" className="border-b border-border px-3 py-1.5 text-xs text-warning">
          {t('Viewer.NoChanges')}
        </div>
      ) : null}
      {viewer.truncated ? (
        <div data-slot="viewer-notice" className="border-b border-border px-3 py-1.5 text-xs text-warning">
          {t('Viewer.Truncated')}
        </div>
      ) : null}
      <div
        data-slot="viewer-body"
        className="min-h-0 flex-1 overflow-auto font-mono text-sm leading-[1.6]"
        ref={bodyRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
            setViewportHeight(el.clientHeight);
          }
        }}
      >
        {body}
      </div>
    </div>
  );
}

export function FileViewerPanel() {
  const viewer = useStore((s) => s.viewer);
  const setViewer = useStore((s) => s.setViewer);
  if (!viewer) return null;

  const fileName = viewer.path.split(/[\\/]/).pop() || viewer.path;
  const close = () => setViewer(null);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent
        id="viewer-panel"
        showCloseButton
        className="top-0 right-0 left-auto h-full w-[min(760px,92%)] translate-x-0 translate-y-0 grid-rows-[auto_1fr] content-start gap-0 rounded-none border-l border-border bg-background p-0 ring-0 sm:max-w-[92%]"
      >
        <DialogHeader className="min-h-11 justify-center border-b border-border px-3 pr-12">
          <DialogTitle>{fileName}</DialogTitle>
        </DialogHeader>
      <FileViewerContent viewer={viewer} />
      </DialogContent>
    </Dialog>
  );
}

export default FileViewerPanel;
