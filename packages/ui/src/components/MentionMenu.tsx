/**
 * MentionMenu —— @ 文件补全弹层（#mention-pop，基于 Popover 组件）。
 *
 * 数据源：Composer 按 query 向宿主动态检索得到的 WorkspaceEntry[]（含文件与文件夹，
 * 已由宿主过滤并排序），此处不再过滤，仅截取前 MAX_MENTION_RESULTS 条展示。
 *
 * 交互契约：
 * - query 仅用于 `@terminal` 伪条目判定
 * - ArrowUp/Down 移动、Enter/Tab 选中、Esc 关闭（点击外部关闭由 Popover 处理）
 * - 选中后由 Composer 用 regex 替换 textarea 中尾随 `@\w*` 为 `@<path>`
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import { Popover, PopoverContent } from './popover';
import { FolderOpen, Terminal } from 'lucide-react';
import type { Attachment, WorkspaceEntry } from '@vcoder/shared';
import { ExtFileIcon } from './icons';

const MAX_MENTION_RESULTS = 50;

/** 选中项：path 为相对路径（terminal 伪条目为 `terminal`） */
export interface MentionPickItem {
  name: string;
  path: string;
  type: Extract<Attachment['type'], 'file' | 'folder' | 'terminal'>;
}

const TERMINAL_ITEM: MentionPickItem = { name: 'terminal', path: 'terminal', type: 'terminal' };

interface MentionMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: WorkspaceEntry[];
  query: string;
  onPick: (item: MentionPickItem) => void;
  /** 定位锚点（通常为 composer 容器）；弹层宽度跟随锚点 */
  anchor?: RefObject<Element | null>;
}

function parentDir(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/');
  return slash > 0 ? relativePath.slice(0, slash) : '';
}

/**
 * 外层常驻 Popover，由 Base UI 管理显隐与退出动画；
 * 列表（含键盘监听、选中态）在内层，随 Popup 打开挂载、关闭卸载，状态天然重置。
 */
export function MentionMenu({ open, onOpenChange, entries, query, onPick, anchor }: MentionMenuProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverContent
        id="mention-pop"
        data-slot="popover-surface"
        className="w-(--anchor-width) overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-pop backdrop-blur-[28px] backdrop-saturate-140"
        anchor={anchor}
        side="top"
        align="start"
        sideOffset={6}
        initialFocus={false}
        finalFocus={false}
      >
        <MentionList
          entries={entries}
          query={query}
          onPick={onPick}
          onClose={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

interface MentionListProps {
  entries: WorkspaceEntry[];
  query: string;
  onPick: (item: MentionPickItem) => void;
  onClose: () => void;
}

function MentionList({ entries, query, onPick, onClose }: MentionListProps) {
  const { t } = useI18n();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** 最近一次选中变化是否来自键盘（true 才需要滚动）；鼠标 hover 会置回 false */
  const keyNavRef = useRef(false);

  const hits = useMemo(
    () => entries.slice(0, MAX_MENTION_RESULTS).map((entry) => ({
      path: entry.relativePath, name: entry.name, dir: parentDir(entry.relativePath), type: entry.type,
    })),
    [entries],
  );

  // `@terminal` 伪条目：query 为空或命中 "terminal" 前缀时置顶显示。
  const showTerminal = useMemo(() => {
    const q = query.toLowerCase();
    return q === '' || 'terminal'.startsWith(q);
  }, [query]);

  const hitCount = hits.length + (showTerminal ? 1 : 0);
  // entries 异步刷新可能让列表变短而 query 不变，选中下标需夹紧到有效范围
  const activeIndex = Math.max(0, Math.min(selectedIndex, hitCount - 1));

  useEffect(() => {
    setSelectedIndex(0);
    // 过滤结果变化后高亮回到第 0 项，列表滚动位置同步回顶部
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [query]);

  // 选中项变化后（DOM 已带上 data-selected="true"）再滚动，保证键盘导航时选中项始终在可视区内。
  // 仅键盘触发：鼠标 hover 也会改 selectedIndex，此时滚动会让列表在边缘行抖动。
  useEffect(() => {
    if (!keyNavRef.current) return;
    listRef.current
      ?.querySelector('[data-slot="mention-item"][data-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
    keyNavRef.current = false;
  }, [selectedIndex]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          if (hitCount === 0) break;
          keyNavRef.current = true;
          // 循环：最后一项再按 ↓ 回到第一项
          setSelectedIndex((prev) => (Math.min(prev, hitCount - 1) + 1) % hitCount);
          break;
        case 'ArrowUp':
          e.preventDefault();
          if (hitCount === 0) break;
          keyNavRef.current = true;
          // 循环：第一项再按 ↑ 跳到最后一项
          setSelectedIndex((prev) => (Math.min(prev, hitCount - 1) - 1 + hitCount) % hitCount);
          break;
        case 'Enter':
        case 'Tab':
          if (hitCount > 0) {
            e.preventDefault();
            if (showTerminal && activeIndex === 0) {
              // 伪条目选中：以 `terminal`（无前导 @）交给 Composer 拼成 @terminal。
              onPick(TERMINAL_ITEM);
            } else {
              const fileIndex = showTerminal ? activeIndex - 1 : activeIndex;
              const fileHit = hits[fileIndex];
              if (fileHit) onPick({ name: fileHit.name, path: fileHit.path, type: fileHit.type });
            }
          }
          break;
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hits, activeIndex, showTerminal, hitCount, onPick, onClose]);

  const hoverSelect = (index: number) => {
    keyNavRef.current = false;
    setSelectedIndex(index);
  };

  if (hitCount === 0) {
    return (
      <div id="mention-empty" data-slot="mention-empty" className="px-3.5 py-3 text-center text-sm text-muted-foreground">
        {t('V2.Mention.NoMatches')}
      </div>
    );
  }

  return (
    <div id="mention-list" data-slot="mention-list" ref={listRef} className="max-h-64 overflow-y-auto py-1">
      {showTerminal && (
        <div
          data-slot="mention-item"
          data-kind="terminal"
          data-selected={activeIndex === 0 ? 'true' : undefined}
          className={cn(
            'flex cursor-pointer items-center gap-2 px-3.5 py-1.5 rounded-md text-sm text-foreground transition-colors duration-120 select-none hover:bg-accent animate-rise-in',
            activeIndex === 0 && 'bg-accent',
          )}
          style={{ ['--row-i' as string]: 0 }}
          onClick={() => onPick(TERMINAL_ITEM)}
          onMouseEnter={() => hoverSelect(0)}
        >
          <Terminal className='shrink-0 text-muted-foreground' size={12} />
          <span data-slot="mention-name" className="font-mono text-xs">@terminal</span>
          <span data-slot="mention-path" className="ml-auto font-mono text-xs text-muted-foreground">
            {t('V2.Mention.TerminalOutput')}
          </span>
        </div>
      )}
      {hits.map((f, i) => {
        const index = showTerminal ? i + 1 : i;
        const isSelected = activeIndex === index;
        return (
          <div
            key={f.path}
            data-slot="mention-item"
            data-kind={f.type}
            data-selected={isSelected ? 'true' : undefined}
            className={cn(
              'flex cursor-pointer items-center gap-2 px-3.5 py-1.5 rounded-md text-sm text-foreground transition-colors duration-120 select-none hover:bg-accent animate-rise-in',
              isSelected && 'bg-accent',
            )}
            style={{ ['--row-i' as string]: index }}
            onClick={() => onPick({ name: f.name, path: f.path, type: f.type })}
            onMouseEnter={() => hoverSelect(index)}
          >
            {f.type === 'folder'
              ? <FolderOpen className='shrink-0 text-muted-foreground' size={12} />
              : <ExtFileIcon className='shrink-0 text-muted-foreground' size={12} ext={f.name.split('.').pop()} />}
            {f.type === 'folder' ? (
              // 文件夹：名称位显示完整相对路径，过长时左侧省略
              <span data-slot="mention-name" dir="rtl" className="min-w-0 truncate text-left font-mono text-xs">
                <bdi dir="ltr">{f.path}/</bdi>
              </span>
            ) : (
              <>
                <span data-slot="mention-name" className="shrink-0 font-mono text-xs">{f.name}</span>
                {f.dir && (
                  // 所在目录右对齐，过长时左侧省略（保留更具体的末段）
                  <span data-slot="mention-path" dir="rtl" className="ml-auto min-w-0 truncate pl-4 text-left font-mono text-xs text-muted-foreground">
                    <bdi dir="ltr">{f.dir}/</bdi>
                  </span>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
