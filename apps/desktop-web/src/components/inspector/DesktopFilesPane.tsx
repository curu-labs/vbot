/**
 * DesktopFilesPane —— 桌面端工作台 Files 页签：多标签页打开栏 + 虚拟滚动文件树 + 内嵌 FileViewerContent。
 */
import { ChevronDown, ChevronRight, ChevronUp, Diff, File, Folder, RefreshCw, Search } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useStore } from '@vcoder/ui/store/useStore';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { postMessage } from '@vcoder/ui/bridge';
import { fetchWorkspaceEntries } from '@vcoder/ui/hostQueries';
import { FileViewerContent } from '@vcoder/ui/components/FileViewerPanel';
import { Collapsible, CollapsibleContent } from '@vcoder/ui/components/collapsible';
import { useFixedVirtualWindow } from '@vcoder/ui/components/virtual-list';
import { cn } from '@vcoder/ui/lib/utils';
import type { FileViewerData } from '@vcoder/shared';
import {
  buildFileTree,
  flattenFileTree,
  TREE_OVERSCAN,
  TREE_ROW_HEIGHT,
  TREE_VIRTUALIZE_THRESHOLD,
} from './inspectorUtils';

export interface DesktopFilesPaneProps {
  openTabs: FileViewerData[];
  onSelectOpenTab: (tab: FileViewerData) => void;
  onCloseOpenTab: (e: React.MouseEvent, tab: FileViewerData) => void;
}

export function DesktopFilesPane({
  openTabs,
  onSelectOpenTab,
  onCloseOpenTab,
}: DesktopFilesPaneProps) {
  const { t } = useI18n();
  const viewer = useStore((s) => s.viewer);
  const workspaceEntries = useStore((s) => s.workspaceEntries);

  const [fileFilter, setFileFilter] = useState('');
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [treeScrollTop, setTreeScrollTop] = useState(0);
  const [treeViewportHeight, setTreeViewportHeight] = useState(280);
  const treeContainerRef = useRef<HTMLDivElement>(null);

  const fileTree = useMemo(
    () => buildFileTree(
      workspaceEntries.filter((e) => e.type === 'file').map((e) => e.relativePath),
      fileFilter,
    ),
    [workspaceEntries, fileFilter],
  );

  const toggleFolder = useCallback((folderPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  }, []);

  const flatTreeNodes = useMemo(
    () => flattenFileTree(fileTree, collapsedDirs, Boolean(fileFilter.trim())),
    [fileTree, collapsedDirs, fileFilter],
  );
  const {
    isVirtualized: isTreeVirtualized,
    visibleItems: visibleTreeNodes,
    topSpacerHeight: topTreeSpacer,
    bottomSpacerHeight: bottomTreeSpacer,
  } = useFixedVirtualWindow({
    items: flatTreeNodes,
    rowHeight: TREE_ROW_HEIGHT,
    scrollTop: treeScrollTop,
    viewportHeight: treeViewportHeight,
    overscan: TREE_OVERSCAN,
    threshold: TREE_VIRTUALIZE_THRESHOLD,
  });

  const iconBtnCls =
    'inline-flex size-6 shrink-0 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [--ico-sz:13px] [&_svg]:size-[13px]';

  return (
    <div
      data-slot="inspector-files-pane"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Open File Tabs */}
      {openTabs.length > 0 && (
        <div
          data-slot="files-open-tabs"
          className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-card px-1.5 pt-1"
          role="tablist"
        >
          {openTabs.map((tab) => {
            const isCurrent =
              viewer?.path === tab.path && viewer?.mode === tab.mode;
            const fileName = tab.path.split('/').pop() ?? tab.path;
            return (
              <div
                key={`${tab.mode}:${tab.path}`}
                role="tab"
                tabIndex={0}
                aria-selected={isCurrent}
                data-slot="files-open-tab"
                data-active={isCurrent ? 'true' : 'false'}
                className={cn(
                  'inline-flex h-[26px] max-w-40 shrink-0 cursor-pointer items-center gap-[5px] rounded-t-sm border border-b-0 border-transparent bg-transparent px-2 text-[11.5px] text-muted-foreground [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0',
                  isCurrent && 'border-border bg-background text-foreground',
                )}
                onClick={() => onSelectOpenTab(tab)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectOpenTab(tab);
                  }
                }}
                title={tab.path}
              >
                {tab.mode === 'diff' ? <Diff /> : <File />}
                <span data-slot="files-open-tab-name" className="truncate">
                  {fileName}
                </span>
                <button
                  type="button"
                  data-slot="files-open-tab-close"
                  className="border-none bg-transparent px-0.5 text-base leading-none text-inherit opacity-65 hover:opacity-100"
                  onClick={(e) => onCloseOpenTab(e, tab)}
                  aria-label={t('Common.Close')}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* File Tree Filter Bar */}
      <div
        data-slot="inspector-subbar"
        className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border bg-background px-2.5 py-1.5"
      >
        <div
          data-slot="files-search"
          className="flex h-[26px] flex-1 items-center gap-1.5 rounded-sm border border-border bg-muted px-2 [--ico-sz:12px] [&>svg]:size-3 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
        >
          <Search />
          <input
            type="text"
            data-slot="files-search-input"
            className="min-w-0 flex-1 border-none bg-transparent text-[11.5px] text-foreground outline-none"
            placeholder={t('FilePicker.ContextFiles')}
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
          />
        </div>
        <button
          type="button"
          data-slot="files-tree-toggle"
          className={iconBtnCls}
          onClick={() => setTreeCollapsed((v) => !v)}
          title={treeCollapsed ? 'Show file tree' : 'Hide file tree'}
        >
          {treeCollapsed ? <ChevronDown /> : <ChevronUp />}
        </button>
        <button
          type="button"
          data-slot="files-refresh-btn"
          className={iconBtnCls}
          onClick={() => fetchWorkspaceEntries(() => useStore.getState())}
          title={t('Common.Refresh')}
        >
          <RefreshCw />
        </button>
      </div>

      <Collapsible
        open={!treeCollapsed}
        onOpenChange={(open) => setTreeCollapsed(!open)}
      >
        <CollapsibleContent>
          <div
            ref={treeContainerRef}
            data-slot="files-tree"
            className="max-h-[35%] min-h-[100px] shrink-0 overflow-y-auto border-b border-border py-1"
            data-testid="inspector-file-tree"
            data-virtualized={isTreeVirtualized ? 'true' : 'false'}
            onScroll={(e) => {
              setTreeScrollTop(e.currentTarget.scrollTop);
              if (e.currentTarget.clientHeight > 0) {
                setTreeViewportHeight(e.currentTarget.clientHeight);
              }
            }}
          >
            {flatTreeNodes.length === 0 ? (
              <div
                data-slot="inspector-empty"
                className="px-3 py-4 text-center text-sm text-muted-foreground"
              >
                {t('FilePicker.NoMatch')}
              </div>
            ) : (
              <>
                {topTreeSpacer > 0 && (
                  <div
                    data-testid="tree-virtual-spacer-top"
                    style={{ height: `${topTreeSpacer}px` }}
                    aria-hidden="true"
                  />
                )}
                {visibleTreeNodes.map((node) => {
                  if (node.kind === 'folder') {
                    return (
                      <button
                        key={`dir:${node.path}`}
                        type="button"
                        data-slot="files-tree-folder"
                        data-collapsed={node.isCollapsed ? 'true' : 'false'}
                        className="flex h-6 w-full items-center gap-1.5 border-none bg-transparent pr-2 text-left font-sans text-[11.5px] text-secondary-foreground hover:bg-muted hover:text-foreground [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0"
                        style={{ paddingLeft: `${8 + node.depth * 12}px` }}
                        onClick={() => toggleFolder(node.path)}
                      >
                        <span
                          data-slot="files-tree-chevron"
                          className="inline-flex w-3 text-muted-foreground"
                        >
                          {node.isCollapsed ? <ChevronRight /> : <ChevronDown />}
                        </span>
                        <Folder />
                        <span data-slot="files-tree-name" className="min-w-0 flex-1 truncate">
                          {node.name}
                        </span>
                      </button>
                    );
                  }
                  const isSelected = viewer?.path === node.path;
                  return (
                    <button
                      key={`file:${node.path}`}
                      type="button"
                      data-slot="files-tree-file"
                      data-active={isSelected ? 'true' : 'false'}
                      className={cn(
                        'flex h-6 w-full items-center gap-1.5 border-none bg-transparent pr-2 text-left font-sans text-[11.5px] text-secondary-foreground hover:bg-muted hover:text-foreground [--ico-sz:12px] [&_svg]:size-3 [&_svg]:shrink-0',
                        isSelected &&
                          'bg-[color-mix(in_srgb,var(--vc-primary)_14%,var(--vc-muted))] font-medium text-foreground',
                      )}
                      style={{ paddingLeft: `${22 + node.depth * 12}px` }}
                      onClick={() =>
                        postMessage({ type: 'openFile', path: node.path })
                      }
                      title={node.path}
                    >
                      <File />
                      <span data-slot="files-tree-name" className="min-w-0 flex-1 truncate">
                        {node.name}
                      </span>
                    </button>
                  );
                })}
                {bottomTreeSpacer > 0 && (
                  <div
                    data-testid="tree-virtual-spacer-bottom"
                    style={{ height: `${bottomTreeSpacer}px` }}
                    aria-hidden="true"
                  />
                )}
              </>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>

      <div
        data-slot="inspector-viewer-pane"
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      >
        {viewer ? (
          <FileViewerContent viewer={viewer} />
        ) : (
          <div
            data-slot="inspector-viewer-placeholder"
            className="flex flex-1 items-center justify-center p-6 text-center text-sm leading-normal text-muted-foreground"
          >
            Select any project file from the tree above to preview code,
            Markdown, or images.
          </div>
        )}
      </div>
    </div>
  );
}
