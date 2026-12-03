/**
 * DesktopCommandPalette —— 桌面端全局命令与跳转面板（⌘K / Ctrl+K，基于 @vcoder/ui CommandDialog 原语）。
 *
 * 统一聚合：
 * - 工作台动作（Review Changes / Project Files / Terminal / New Worktree / Sync Worktree / Submit Review）
 * - 工作区文件模糊跳转（Workspace Files）
 * - 历史会话快速切换（Threads）
 * - Git Worktree 与最近项目切换（Worktrees & Projects）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@vcoder/ui/store/useStore';
import { selectCurrentReviewDraftComments } from '@vcoder/ui/utils/reviewDraftScope';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { shallow } from '@vcoder/ui/store/createStore';
import { postMessage } from '@vcoder/ui/bridge';
import { fetchWorkspaceEntries } from '@vcoder/ui/hostQueries';
import { sanitizeSessionTitle } from '@vcoder/ui/utils/sanitizeTitle';
import { ArrowUp, ChevronLeft, Diff, File, Folder, GitBranch, MessageSquare, Plus, RefreshCw, Terminal, type LucideIcon } from 'lucide-react';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@vcoder/ui/components/command';

export interface DesktopCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onExecuteAction: (action: string) => void;
}

export interface CommandPaletteItem {
  id: string;
  category: 'Actions' | 'Worktrees & Projects' | 'Threads' | 'Files';
  label: string;
  subtitle?: string;
  shortcut?: string;
  icon: LucideIcon;
  onSelect: () => void;
}

export function DesktopCommandPalette({
  open,
  onClose,
  onExecuteAction,
}: DesktopCommandPaletteProps) {
  const { language } = useI18n();
  const zh = language.startsWith('zh');
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const {
    workspaceEntries,
    historySessions,
    desktopWorkspaceState,
    reviewDraftCount,
    historyHasMore,
  } = useStore(
    (s) => ({
      workspaceEntries: s.workspaceEntries,
      historySessions: s.historySessions,
      desktopWorkspaceState: s.desktopWorkspaceState,
      reviewDraftCount: selectCurrentReviewDraftComments(s).length,
      historyHasMore: s.historyHasMore,
    }),
    shallow,
  );

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    postMessage({ type: 'listHistory' });
    if (workspaceEntries.length === 0) {
      fetchWorkspaceEntries(() => useStore.getState());
    }
    setTimeout(() => inputRef.current?.focus(), 15);
  // Opening owns query/focus reset; asynchronous file results must not erase typing.
  }, [open]);

  const allItems = useMemo<CommandPaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const items: CommandPaletteItem[] = [];

    // 1. Workbench Actions
    const actions: CommandPaletteItem[] = [
      {
        id: 'action:resetLayout', category: 'Actions',
        label: zh ? '恢复默认布局' : 'Reset layout',
        subtitle: zh ? '恢复侧栏、审查区与终端的默认尺寸' : 'Restore sidebar, review and terminal sizes',
        icon: RefreshCw, onSelect: () => onExecuteAction('resetLayout'),
      },
      {
        id: 'action:openChanges',
        category: 'Actions',
        label: zh ? '查看变更' : 'Review changes',
        subtitle: zh ? '查看会话、待应用、Git 与上游差异' : 'Inspect session, pending, Git and upstream changes',
        shortcut: '⌥⇧D',
        icon: Diff,
        onSelect: () => onExecuteAction('openChanges'),
      },
      {
        id: 'action:openFiles',
        category: 'Actions',
        label: zh ? '浏览项目文件' : 'Browse project files',
        subtitle: zh ? '查看文件树与已打开文件' : 'View the file tree and open files',
        shortcut: '⌥⇧F',
        icon: Folder,
        onSelect: () => onExecuteAction('openFiles'),
      },
      {
        id: 'action:openTerminal',
        category: 'Actions',
        label: zh ? '打开终端' : 'Open terminal',
        subtitle: zh ? '打开当前工作区终端' : 'Open the workspace terminal',
        shortcut: '⌃`',
        icon: Terminal,
        onSelect: () => onExecuteAction('openTerminal'),
      },
      {
        id: 'action:newWorktree',
        category: 'Actions',
        label: zh ? '新建隔离会话' : 'New worktree conversation',
        subtitle: zh ? '创建独立 worktree 并开始对话' : 'Create an isolated worktree and start a conversation',
        shortcut: '⌥⇧W',
        icon: GitBranch,
        onSelect: () => onExecuteAction('newWorktree'),
      },
      {
        id: 'action:syncWorktree',
        category: 'Actions',
        label: zh ? '查看 worktree 同步选项' : 'Review worktree sync options',
        subtitle: zh ? '打开变更面板，确认范围后再同步' : 'Open Changes and confirm the scope before syncing',
        icon: GitBranch,
        onSelect: () => onExecuteAction('openChanges'),
      },
      {
        id: 'action:newSession',
        category: 'Actions',
        label: zh ? '新对话' : 'New conversation',
        subtitle: zh ? '开始新的对话' : 'Start a fresh conversation',
        shortcut: '⌘N',
        icon: Plus,
        onSelect: () => postMessage({ type: 'newSession' }),
      },
      {
        id: 'action:openProject',
        category: 'Actions',
        label: zh ? '打开文件夹 / 切换项目…' : 'Open folder / switch project…',
        subtitle: zh ? '选择本地项目目录' : 'Choose a local project directory',
        shortcut: '⌘O',
        icon: Folder,
        onSelect: () => onExecuteAction('openProject'),
      },
      {
        id: 'action:toggleSidebar',
        category: 'Actions',
        label: zh ? '展开 / 收起侧栏' : 'Toggle sidebar',
        shortcut: '⌘B',
        icon: ChevronLeft,
        onSelect: () => onExecuteAction('toggleSidebar'),
      },
    ];

    if (reviewDraftCount > 0) {
      actions.unshift({
        id: 'action:submitReviewQueue',
        category: 'Actions',
        label: zh ? `检查审查意见 (${reviewDraftCount})` : `Review queued comments (${reviewDraftCount})`,
        subtitle: zh ? '打开变更面板，检查意见后发送' : 'Open Changes and review comments before sending',
        icon: ArrowUp,
        onSelect: () => onExecuteAction('openChanges'),
      });
    }

    for (const act of actions) {
      if (
        !q ||
        act.label.toLowerCase().includes(q) ||
        act.id.toLowerCase().includes(q) ||
        (act.subtitle && act.subtitle.toLowerCase().includes(q))
      ) {
        items.push(act);
      }
    }

    // 2. Worktrees & Recent Projects
    for (const wt of desktopWorkspaceState?.worktrees ?? []) {
      const label = `${zh ? '切换 worktree' : 'Switch worktree'}: ${wt.branch}`;
      if (!q || label.toLowerCase().includes(q) || wt.path.toLowerCase().includes(q)) {
        items.push({
          id: `wt:${wt.path}`,
          category: 'Worktrees & Projects',
          label,
          subtitle: wt.path,
          shortcut: wt.isCurrent ? (zh ? '当前' : 'Current') : undefined,
          icon: GitBranch,
          onSelect: () => {
            if (!wt.isCurrent) postMessage({ type: 'switchWorkspace', path: wt.path });
          },
        });
      }
    }

    for (const proj of desktopWorkspaceState?.recentProjects ?? []) {
      const label = `${zh ? '切换项目' : 'Switch project'}: ${proj.name}`;
      if (!q || label.toLowerCase().includes(q) || proj.path.toLowerCase().includes(q)) {
        items.push({
          id: `proj:${proj.path}`,
          category: 'Worktrees & Projects',
          label,
          subtitle: proj.path,
          icon: Folder,
          onSelect: () => postMessage({ type: 'switchWorkspace', path: proj.path }),
        });
      }
    }

    // 3. Recent Sessions (Threads)
    for (const session of historySessions) {
      const title = sanitizeSessionTitle(session.title, session.id);
      if (!q || title.toLowerCase().includes(q)) {
        items.push({
          id: `session:${session.id}`,
          category: 'Threads',
          label: title,
          subtitle: zh ? '历史对话' : 'Conversation history',
          icon: MessageSquare,
          onSelect: () => postMessage({ type: 'loadHistory', sessionId: session.id }),
        });
      }
    }

    // 4. Workspace Files (top 25 matches)
    const fileEntries = workspaceEntries.filter((e) => e.type === 'file');
    const matchedFiles = q
      ? fileEntries.filter((e) => e.relativePath.toLowerCase().includes(q)).slice(0, 25)
      : fileEntries.slice(0, 12);
    for (const { name: fileName, relativePath: filePath } of matchedFiles) {
      items.push({
        id: `file:${filePath}`,
        category: 'Files',
        label: fileName,
        subtitle: filePath,
        icon: File,
        onSelect: () => {
          onExecuteAction('openFiles');
          postMessage({ type: 'openFile', path: filePath });
        },
      });
    }

    return items;
  }, [
    query,
    onExecuteAction,
    reviewDraftCount,
    zh,
    desktopWorkspaceState,
    historySessions,
    workspaceEntries,
  ]);

  const groupedItems = useMemo(() => {
    const groups: Array<{
      category: CommandPaletteItem['category'];
      entries: Array<{ item: CommandPaletteItem; globalIndex: number }>;
    }> = [];
    allItems.forEach((item, globalIndex) => {
      const last = groups[groups.length - 1];
      if (!last || last.category !== item.category) {
        groups.push({ category: item.category, entries: [{ item, globalIndex }] });
      } else {
        last.entries.push({ item, globalIndex });
      }
    });
    return groups;
  }, [allItems]);

  const handleSelect = useCallback(
    (item: CommandPaletteItem | undefined) => {
      if (!item) return;
      onClose();
      item.onSelect();
    },
    [onClose],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      label={zh ? '搜索与命令' : 'Search and commands'}
      backdropClassName="fixed inset-0 z-[1200] flex items-start justify-center bg-black/45 pt-[11vh] backdrop-blur-[2px]"
      backdropTestId="desktop-command-palette"
      className="flex max-h-[70vh] w-[min(620px,92vw)] flex-col overflow-hidden rounded-lg border border-border bg-card text-foreground shadow-[0_20px_50px_rgb(0_0_0/38%)]"
    >
      <Command
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault();
        }}
        value={query}
        onValueChange={setQuery}
        selectedIndex={selectedIndex}
        onSelectedIndexChange={setSelectedIndex}
        itemCount={allItems.length}
        onSelectIndex={(idx) => handleSelect(allItems[idx])}
      >
        <CommandInput
          ref={inputRef}
          wrapperClassName="flex items-center gap-2.5 border-b border-border bg-background px-3.5 py-3 [--ico-sz:15px] [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground [&_.vc-command-esc]:rounded-sm [&_.vc-command-esc]:border [&_.vc-command-esc]:border-border [&_.vc-command-esc]:bg-muted [&_.vc-command-esc]:px-1.5 [&_.vc-command-esc]:py-0.5 [&_.vc-command-esc]:font-mono [&_.vc-command-esc]:text-2xs [&_.vc-command-esc]:text-muted-foreground"
          className="min-w-0 flex-1 border-none bg-transparent font-sans text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground"
          data-testid="command-palette-input"
          placeholder={zh ? '搜索命令、文件名、对话标题或 worktree…' : 'Search commands, files, conversation titles or worktrees…'}
          onClose={onClose}
        />

        <div
          data-slot="command-palette-scope"
          className="border-b border-border px-3.5 py-2 text-xs leading-normal text-muted-foreground"
        >
          {zh ? `当前项目 · ${historySessions.length} 条已加载标题 · 不搜索消息正文` : `Current project · ${historySessions.length} loaded titles · message content is not searched`}
          {historyHasMore && (
            <button
              type="button"
              data-slot="command-palette-load-all"
              className="ml-2 min-h-7 border-none bg-transparent p-0 text-foreground underline"
              onKeyDown={event => event.stopPropagation()}
              onClick={() => postMessage({ type: 'listHistory' })}
            >
              {zh ? '加载全部标题' : 'Load all titles'}
            </button>
          )}
        </div>
        <CommandList className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {groupedItems.length === 0 ? (
            <CommandEmpty className="px-3 py-6 text-center text-[12.5px] text-muted-foreground">
              {zh ? '没有匹配的结果' : 'No matching results'}
            </CommandEmpty>
          ) : (
            groupedItems.map((group) => (
              <CommandGroup
                key={group.category}
                heading={zh ? ({ Actions: '操作', 'Worktrees & Projects': '项目与 worktree', Threads: '对话标题', Files: '文件' }[group.category]) : ({ Actions: 'Actions', 'Worktrees & Projects': 'Projects & worktrees', Threads: 'Conversation titles', Files: 'Files' }[group.category])}
                headingClassName="px-2.5 pt-1.5 pb-[3px] text-2xs font-bold tracking-[0.04em] text-muted-foreground uppercase"
              >
                {group.entries.map(({ item, globalIndex }) => (
                  <CommandItem
                    key={item.id}
                    selected={globalIndex === selectedIndex}
                    data-testid="command-palette-item"
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md border-none bg-transparent px-2.5 py-[7px] text-left font-sans text-[12.5px] text-foreground hover:bg-[color-mix(in_srgb,var(--vc-primary)_16%,var(--vc-muted))] data-[selected=true]:bg-[color-mix(in_srgb,var(--vc-primary)_16%,var(--vc-muted))] [--ico-sz:14px] [&>svg]:size-3.5 [&>svg]:shrink-0"
                    onMouseEnter={() => setSelectedIndex(globalIndex)}
                    onSelect={() => handleSelect(item)}
                  >
                    <item.icon />
                    <span data-slot="command-palette-item-label" className="shrink-0 font-medium">
                      {item.label}
                    </span>
                    {item.subtitle && (
                      <span
                        data-slot="command-palette-item-sub"
                        className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                      >
                        {item.subtitle}
                      </span>
                    )}
                    {item.shortcut && (
                      <CommandShortcut className="shrink-0 rounded-sm border border-border bg-muted px-1.5 py-px font-mono text-[10.5px] text-muted-foreground">
                        {item.shortcut}
                      </CommandShortcut>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
