/**
 * DesktopChangesPane —— 桌面端工作台 Changes 页签：
 * 1. 四档对比基线切换（Session / Pending / Git (HEAD) / Upstream）
 * 2. Worktree Sync & Quick Commit 操作栏
 * 3. 单文件 Diff 查看器 vs Zed 风格 Multi-Buffer 连续 Diff 流 + 跨文件 Review 评论队列
 */
import { Check, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '@vcoder/ui/store/useStore';
import { shallow } from '@vcoder/ui/store/createStore';
import { useI18n } from '@vcoder/ui/i18n/I18nProvider';
import { postMessage } from '@vcoder/ui/bridge';
import { subscribeHostMessages } from '@vcoder/ui/hostMessageBus';
import { FileViewerContent } from '@vcoder/ui/components/FileViewerPanel';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@vcoder/ui/components/alert-dialog';
import { createReviewSourceSnapshot, getReviewDraftScope, selectCurrentReviewDraftComments } from '@vcoder/ui/utils/reviewDraftScope';
import { Tabs, TabsList, TabsTrigger } from '@vcoder/ui/components/tabs';
import { cn } from '@vcoder/ui/lib/utils';
import type { ChangesScope, MultiBufferDiffEntry } from './inspectorUtils';

export function DesktopChangesPane() {
  const { t, language } = useI18n();
  const zh = language === 'zh-CN';
  const label = (cn: string, en: string) => zh ? cn : en;
  const {
    viewer,
    pendingFileChanges,
    currentSessionId,
    currentWorktree,
    changeLedgerBySession,
    desktopWorkspaceState,
    reviewDraftComments: allReviewDraftComments,
    addReviewDraftComment,
    submitReviewDraftComments,
  } = useStore(
    (s) => ({
      viewer: s.viewer,
      pendingFileChanges: s.pendingFileChanges,
      currentSessionId: s.currentSessionId,
      currentWorktree: s.currentWorktree,
      changeLedgerBySession: s.changeLedgerBySession,
      desktopWorkspaceState: s.desktopWorkspaceState,
      reviewDraftComments: s.reviewDraftComments,
      addReviewDraftComment: s.addReviewDraftComment,
      submitReviewDraftComments: s.submitReviewDraftComments,
    }),
    shallow,
  );

  const reviewDraftComments = useMemo(() => selectCurrentReviewDraftComments({
    currentSessionId, currentWorktree, desktopWorkspaceState, reviewDraftComments: allReviewDraftComments,
  }), [currentSessionId, currentWorktree, desktopWorkspaceState, allReviewDraftComments]);
  const [commentContext, setCommentContext] = useState<{
    scope: ReturnType<typeof getReviewDraftScope>; source: ReturnType<typeof createReviewSourceSnapshot>;
  } | null>(null);
  const [changesScope, setChangesScope] = useState<ChangesScope>('session');
  const userSelectedScopeRef = useRef(false);
  const [confirmRevertPath, setConfirmRevertPath] = useState<string | null>(null);
  const [multiBufferMode, setMultiBufferMode] = useState(false);
  const [hostMultiBufferFiles, setHostMultiBufferFiles] = useState<
    MultiBufferDiffEntry[]
  >([]);
  const [commitMessage, setCommitMessage] = useState('');
  const [filesExpanded, setFilesExpanded] = useState(true);
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const [actionNotice, setActionNotice] = useState('');
  const [attachTargetPath, setAttachTargetPath] = useState('');
  const [discardRemoveWorktree, setDiscardRemoveWorktree] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    kind: 'commit' | 'sync' | 'discard'; context: string; cwd: string; branch: string;
    paths: string[]; message: string; sourcePath: string; sourceBranch: string;
    targetPath: string; targetBranch: string; isolatedWorktree: boolean;
  } | null>(null);

  const [commentingFilePath, setCommentingFilePath] = useState<string | null>(
    null,
  );
  const [hunkCommentDraft, setHunkCommentDraft] = useState('');

  const handleSelectScope = useCallback((nextScope: ChangesScope) => {
    userSelectedScopeRef.current = true;
    setChangesScope(nextScope);
    setHostMultiBufferFiles([]);
    useStore.getState().setViewer(null);
  }, []);

  const sessionLedger = useMemo(
    () => (currentSessionId ? changeLedgerBySession[currentSessionId] ?? [] : []),
    [changeLedgerBySession, currentSessionId],
  );
  const gitChanges = useMemo(
    () => desktopWorkspaceState?.gitChanges ?? [],
    [desktopWorkspaceState],
  );
  const upstreamChanges = useMemo(
    () => desktopWorkspaceState?.upstreamChanges ?? [],
    [desktopWorkspaceState],
  );
  const lastTurnChanges = useMemo(
    () => desktopWorkspaceState?.lastTurnChanges ?? [],
    [desktopWorkspaceState],
  );
  const upstreamBranch = desktopWorkspaceState?.upstreamBranch ?? null;

  useEffect(() => {
    userSelectedScopeRef.current = false;
    setHostMultiBufferFiles([]);
    if (currentSessionId) {
      postMessage({ type: 'getChangeLedger', sessionId: currentSessionId });
    }
    postMessage({ type: 'getDesktopWorkspaceState' });
  }, [currentSessionId]);

  useEffect(() => {
    if (userSelectedScopeRef.current) return;
    if (pendingFileChanges.length > 0 && sessionLedger.length === 0) {
      setChangesScope('pending');
    } else if (
      sessionLedger.length > 0 &&
      changesScope === 'git' &&
      gitChanges.length === 0
    ) {
      setChangesScope('session');
    } else if (
      sessionLedger.length === 0 &&
      pendingFileChanges.length === 0 &&
      gitChanges.length > 0 &&
      changesScope === 'session'
    ) {
      setChangesScope('git');
    }
  }, [
    pendingFileChanges.length,
    sessionLedger.length,
    gitChanges.length,
    changesScope,
  ]);

  useEffect(() => {
    return subscribeHostMessages((msg) => {
      if (msg.type !== 'multiBufferDiffs' || changesScope === 'pending') return;
      const expected =
        changesScope === 'upstream'
          ? 'upstream'
          : changesScope === 'git'
            ? 'head'
            : changesScope === 'lastTurn'
              ? 'lastTurn'
              : 'session';
      if (msg.data?.baseline !== expected) return;
      const rawFiles = Array.isArray(msg.data?.files)
        ? msg.data.files
        : Array.isArray(msg.files)
          ? msg.files
          : null;
      if (!rawFiles) return;
      const normalized: MultiBufferDiffEntry[] = rawFiles.map((raw) => {
        const item = raw as Partial<MultiBufferDiffEntry> & {
          diffSource?: string;
        };
        const diffText = item.diff ?? '';
        let added = item.linesAdded ?? 0;
        let removed = item.linesRemoved ?? 0;
        if (added === 0 && removed === 0 && diffText) {
          for (const l of diffText.split('\n')) {
            if (l.startsWith('+') && !l.startsWith('+++')) added++;
            else if (l.startsWith('-') && !l.startsWith('---')) removed++;
          }
        }
        return {
          path: item.path ?? '',
          status: item.status ?? item.diffSource ?? 'modified',
          diff: diffText,
          linesAdded: added,
          linesRemoved: removed,
        };
      });
      setHostMultiBufferFiles(normalized);
    });
  }, [changesScope]);

  useEffect(() => {
    if (!multiBufferMode || changesScope === 'pending') return;
    const baseline =
      changesScope === 'upstream'
        ? 'upstream'
        : changesScope === 'git'
          ? 'head'
          : changesScope === 'lastTurn'
            ? 'lastTurn'
            : 'session';
    postMessage({
      type: 'getMultiBufferDiffs',
      baseline,
      sessionId: currentSessionId ?? undefined,
    });
  }, [multiBufferMode, changesScope, currentSessionId]);

  const effectiveMultiBufferFiles = useMemo<MultiBufferDiffEntry[]>(() => {
    if (hostMultiBufferFiles.length > 0) return hostMultiBufferFiles;
    if (changesScope === 'pending' && pendingFileChanges.length > 0) {
      return pendingFileChanges.map((fc) => {
        const diffText = fc.diff || fc.content || '';
        let added = 0;
        let removed = 0;
        for (const l of diffText.split('\n')) {
          if (l.startsWith('+') && !l.startsWith('+++')) added++;
          else if (l.startsWith('-') && !l.startsWith('---')) removed++;
        }
        return {
          path: fc.path,
          status: 'pending',
          diff: diffText,
          linesAdded: added,
          linesRemoved: removed,
        };
      });
    }
    if (changesScope === 'session' && sessionLedger.length > 0) {
      return sessionLedger.map((entry) => ({
        path: entry.path,
        status: entry.status,
        diff: '',
        linesAdded: entry.linesAdded ?? entry.added ?? 0,
        linesRemoved: entry.linesRemoved ?? entry.removed ?? 0,
      }));
    }
    if (changesScope === 'pending' || changesScope === 'session') return [];
    const sourceList =
      changesScope === 'upstream'
        ? upstreamChanges
        : changesScope === 'lastTurn'
          ? lastTurnChanges
          : gitChanges;
    return sourceList.map((gc) => ({
      path: gc.path,
      status: gc.status,
      diff: '',
      linesAdded: 0,
      linesRemoved: 0,
    }));
  }, [
    hostMultiBufferFiles,
    changesScope,
    pendingFileChanges,
    sessionLedger,
    upstreamChanges,
    lastTurnChanges,
    gitChanges,
  ]);

  const handleQuoteDiffSummary = useCallback(() => {
    const lines: string[] = [];
    if (changesScope === 'pending' && pendingFileChanges.length > 0) {
      for (const fc of pendingFileChanges) lines.push(`- [pending] ${fc.path}`);
    } else if (changesScope === 'session' && sessionLedger.length > 0) {
      for (const e of sessionLedger) {
        const a = e.linesAdded ?? e.added ?? 0;
        const r = e.linesRemoved ?? e.removed ?? 0;
        lines.push(`- [${e.status}] ${e.path} (+${a}/-${r})`);
      }
    } else if (changesScope === 'lastTurn' && lastTurnChanges.length > 0) {
      for (const tc of lastTurnChanges) lines.push(`- [${tc.status}] ${tc.path}`);
    } else if (changesScope === 'upstream' && upstreamChanges.length > 0) {
      for (const uc of upstreamChanges)
        lines.push(`- [${uc.status}] ${uc.path}`);
    } else if (changesScope === 'git' && gitChanges.length > 0) {
      for (const gc of gitChanges) lines.push(`- [${gc.status}] ${gc.path}`);
    }
    const body = lines.length > 0 ? lines.join('\n') : '- (clean working tree)';
    const text = `@diff (${changesScope})\n${body}`;
    useStore.getState().appendToComposerDraft(text);
  }, [
    changesScope,
    pendingFileChanges,
    sessionLedger,
    lastTurnChanges,
    upstreamChanges,
    gitChanges,
  ]);

  const workspaceRoot = desktopWorkspaceState?.workspaceRoot ?? '';
  const workspaceBranch = desktopWorkspaceState?.gitBranch ?? '';
  const mainCheckout = desktopWorkspaceState?.worktrees.find(w => w.isMain);
  const sessionWorktree = currentWorktree?.sessionId === currentSessionId
    ? currentWorktree
    : currentSessionId && desktopWorkspaceState?.sessionWorktrees?.[currentSessionId]
      ? {
          ...desktopWorkspaceState.sessionWorktrees[currentSessionId],
          sessionId: currentSessionId,
        }
      : null;
  const sourcePath = sessionWorktree?.path ?? workspaceRoot;
  const sourceBranch = sessionWorktree?.branch ?? workspaceBranch;
  const targetPath = mainCheckout?.path ?? workspaceRoot;
  const targetBranch = mainCheckout?.branch ?? workspaceBranch;
  const isIsolatedWorktree = Boolean(sessionWorktree && sourcePath && targetPath && sourcePath !== targetPath);
  const attachableWorktrees = useMemo(
    () =>
      (desktopWorkspaceState?.worktrees ?? []).filter(
        (wt) => wt.path !== (sessionWorktree?.path ?? ''),
      ),
    [desktopWorkspaceState?.worktrees, sessionWorktree?.path],
  );
  const actionContext = JSON.stringify([workspaceRoot, workspaceBranch, sourcePath, sourceBranch,
    targetPath, targetBranch, gitChanges.map(file => file.path), sessionLedger.map(e => e.path)]);
  const prepareAction = (kind: 'commit' | 'sync' | 'discard') => {
    if (!workspaceRoot || (kind === 'commit' && !commitMessage.trim())) return;
    setActionNotice('');
    if (kind === 'discard') setDiscardRemoveWorktree(false);
    setConfirmation({
      kind,
      context: actionContext,
      cwd: workspaceRoot,
      branch: workspaceBranch,
      paths: kind === 'discard' && !isIsolatedWorktree
        ? sessionLedger.map(e => e.path)
        : gitChanges.map(file => file.path),
      message: commitMessage.trim(),
      sourcePath,
      sourceBranch,
      targetPath,
      targetBranch,
      isolatedWorktree: isIsolatedWorktree,
    });
  };
  const scopeCount = changesScope === 'session'
    ? sessionLedger.length
    : changesScope === 'pending'
      ? pendingFileChanges.length
      : changesScope === 'upstream'
        ? upstreamChanges.length
        : changesScope === 'lastTurn'
          ? lastTurnChanges.length
          : gitChanges.length;
  const scopeDescription = changesScope === 'session'
    ? label('本会话记录的改动；不包含所有工作区修改。', 'Changes recorded by this session; excludes unrelated workspace edits.')
    : changesScope === 'pending'
      ? label('待确认的文件修改建议；应用与拒绝按文件执行。', 'File changes awaiting confirmation; apply or reject operates per file.')
      : changesScope === 'lastTurn'
        ? label('最近一轮对话产生的改动（基于轮次前检查点对比）。', 'Changes from the latest turn in this thread (compared against the pre-turn checkpoint).')
        : changesScope === 'git'
          ? label(`工作区未提交修改 · ${workspaceBranch || '分支未知'} · ${workspaceRoot}`, `Uncommitted workspace changes · ${workspaceBranch || 'Unknown branch'} · ${workspaceRoot}`)
          : label(`与宿主解析的上游基线比较：${upstreamBranch || '尚未找到基线'}`, `Compared with host-resolved upstream baseline: ${upstreamBranch || 'Unavailable'}`);

  const scopeBtnCls = (active: boolean) =>
    cn(
      'inline-flex h-[23px] cursor-pointer items-center gap-[5px] rounded-sm border-none bg-transparent px-2 font-sans text-xs font-medium text-muted-foreground',
      active && 'bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/12%)]',
    );
  const miniBtnCls = (tone: 'default' | 'accept' | 'reject' | 'active' = 'default') =>
    cn(
      'inline-flex h-[22px] items-center justify-center rounded-sm border border-border bg-card px-[7px] font-sans text-xs text-secondary-foreground hover:enabled:bg-accent hover:enabled:text-foreground disabled:cursor-default disabled:opacity-45 [--ico-sz:11px] [&_svg]:size-[11px]',
      tone === 'accept' && 'hover:enabled:border-success hover:enabled:text-success',
      tone === 'reject' && 'hover:enabled:border-destructive hover:enabled:text-destructive',
      tone === 'active' &&
        'border-primary bg-[color-mix(in_srgb,var(--vc-primary)_18%,var(--vc-card))] text-foreground',
    );
  const iconBtnCls =
    'inline-flex size-6 shrink-0 items-center justify-center rounded-sm border-none bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [--ico-sz:13px] [&_svg]:size-[13px]';
  const statusDotCls = (status: string) =>
    cn(
      'size-[7px] shrink-0 rounded-full',
      status === 'pending'
        ? 'bg-warning'
        : status === 'applied'
          ? 'bg-success'
          : 'bg-muted-foreground',
    );
  const gitBadgeCls = (status: string) =>
    cn(
      'inline-flex size-[15px] shrink-0 items-center justify-center rounded-[3px] bg-muted font-mono text-2xs font-bold text-secondary-foreground',
      (status === 'added' || status === 'untracked') && 'text-success',
      status === 'deleted' && 'text-destructive',
      status === 'modified' && 'text-warning',
    );
  const changeItemCls = (active: boolean) =>
    cn(
      'flex items-center justify-between gap-1.5 rounded-sm px-1 py-0.5 hover:bg-muted',
      active && 'bg-[color-mix(in_srgb,var(--vc-primary)_14%,var(--vc-muted))]',
    );
  const changeMainCls =
    'flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-none bg-transparent p-1 text-left font-mono text-[11.5px] text-foreground';
  const emptyCls = 'px-3 py-4 text-center text-sm text-muted-foreground';

  return (
    <div
      data-slot="inspector-changes-pane"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div
        data-slot="inspector-subbar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-background px-2.5 py-1.5"
      >
        <Tabs
          value={changesScope}
          onValueChange={(val) => handleSelectScope(val as ChangesScope)}
        >
          <TabsList
            data-slot="changes-scope-switch"
            className="flex flex-wrap gap-0.5 rounded-md bg-muted p-0.5"
            aria-label="Change comparison scope"
          >
            <TabsTrigger
              value="session"
              data-slot="changes-scope-btn"
              data-scope="session"
              data-active={changesScope === 'session' ? 'true' : 'false'}
              className={scopeBtnCls(changesScope === 'session')}
            >
              <span>{label('本会话', 'This session')}</span>
              <span data-slot="changes-scope-count" className="font-mono text-2xs opacity-75">
                {sessionLedger.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="pending"
              data-slot="changes-scope-btn"
              data-scope="pending"
              data-active={changesScope === 'pending' ? 'true' : 'false'}
              className={scopeBtnCls(changesScope === 'pending')}
            >
              <span>{label('待确认', 'Pending')}</span>
              <span data-slot="changes-scope-count" className="font-mono text-2xs opacity-75">
                {pendingFileChanges.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="git"
              data-slot="changes-scope-btn"
              data-scope="git"
              data-active={changesScope === 'git' ? 'true' : 'false'}
              className={scopeBtnCls(changesScope === 'git')}
            >
              <span>{label('工作区未提交', 'Uncommitted')}</span>
              <span data-slot="changes-scope-count" className="font-mono text-2xs opacity-75">
                {gitChanges.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="upstream"
              data-slot="changes-scope-btn"
              data-scope="upstream"
              data-active={changesScope === 'upstream' ? 'true' : 'false'}
              data-testid="changes-scope-upstream"
              className={scopeBtnCls(changesScope === 'upstream')}
              title={
                upstreamBranch
                  ? `Compare against ${upstreamBranch}`
                  : 'Compare against upstream branch'
              }
            >
              <span>{label('与上游比较', 'Upstream comparison')}</span>
              <span data-slot="changes-scope-count" className="font-mono text-2xs opacity-75">
                {upstreamChanges.length}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="lastTurn"
              data-slot="changes-scope-btn"
              data-scope="lastTurn"
              data-active={changesScope === 'lastTurn' ? 'true' : 'false'}
              data-testid="changes-scope-last-turn"
              className={scopeBtnCls(changesScope === 'lastTurn')}
              title={label('对比上一轮对话前的检查点', 'Compare against pre-turn checkpoint')}
            >
              <span>{label('上一轮', 'Last Turn')}</span>
              <span data-slot="changes-scope-count" className="font-mono text-2xs opacity-75">
                {lastTurnChanges.length}
              </span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div data-slot="inspector-subbar-actions" className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-slot="changes-multibuffer-toggle"
            data-active={multiBufferMode ? 'true' : 'false'}
            data-testid="changes-multibuffer-toggle"
            className={miniBtnCls(multiBufferMode ? 'active' : 'default')}
            onClick={() => setMultiBufferMode((v) => !v)}
            title={label('逐文件查看或连续预览改动', 'Switch between individual files and continuous previews')}
          >
            {multiBufferMode ? label('逐文件审查', 'Review by file') : label('连续预览', 'Continuous preview')}
          </button>
          <button
            type="button"
            data-slot="changes-quote-diff-btn"
            data-testid="changes-quote-diff-btn"
            className={miniBtnCls()}
            onClick={handleQuoteDiffSummary}
            title="Quote changed files summary into Composer (@diff)"
          >
            @diff
          </button>
          <button
            type="button"
            data-slot="changes-refresh-btn"
            className={iconBtnCls}
            onClick={() => {
              if (currentSessionId) {
                postMessage({
                  type: 'getChangeLedger',
                  sessionId: currentSessionId,
                });
              }
              postMessage({ type: 'getDesktopWorkspaceState' });
              if (multiBufferMode && changesScope !== 'pending') {
                postMessage({
                  type: 'getMultiBufferDiffs',
                  baseline:
                    changesScope === 'upstream'
                      ? 'upstream'
                      : changesScope === 'git'
                        ? 'head'
                        : changesScope === 'lastTurn'
                          ? 'lastTurn'
                          : 'session',
                  sessionId: currentSessionId ?? undefined,
                });
              }
            }}
            title={t('Common.Refresh')}
          >
            <RefreshCw />
          </button>
        </div>
      </div>

      <p
        data-slot="review-scope-description"
        className="m-0 shrink-0 px-2.5 py-1.5 text-sm leading-normal wrap-anywhere text-muted-foreground"
        data-testid="review-scope-description"
      >
        {scopeDescription}
      </p>
      <div
        data-slot="review-controls"
        className="flex shrink-0 justify-between gap-2 border-b border-border px-2.5 py-1"
      >
        {!multiBufferMode && (
          <button
            type="button"
            data-slot="review-files-toggle"
            className={miniBtnCls()}
            data-testid="review-files-toggle"
            aria-expanded={filesExpanded}
            aria-controls="review-file-list"
            onClick={() => setFilesExpanded((v) => !v)}
          >
            {filesExpanded ? label('收起文件', 'Hide files') : label('展开文件', 'Show files')} ({scopeCount})
          </button>
        )}
        <button
          type="button"
          data-slot="review-actions-toggle"
          className={miniBtnCls()}
          data-testid="review-actions-toggle"
          aria-expanded={actionsExpanded}
          aria-controls="review-workspace-actions"
          onClick={() => setActionsExpanded((v) => !v)}
        >
          {label('工作区操作', 'Workspace actions')}
        </button>
      </div>
      {actionsExpanded && (
        <div
          id="review-workspace-actions"
          data-slot="worktree-sync-bar"
          className="flex max-h-[220px] shrink-0 flex-col gap-[5px] overflow-y-auto border-b border-border bg-card px-2.5 py-1.5"
          data-testid="desktop-worktree-sync-bar"
        >
          <p className="m-0 shrink-0 px-2.5 py-1.5 text-sm leading-normal wrap-anywhere text-muted-foreground">
            {label(
              '提交包含整个工作区的已跟踪和未跟踪修改，不受上方审查范围限制。',
              'Commit stages all tracked and untracked workspace changes, regardless of the review scope above.',
            )}
          </p>
          <div data-slot="worktree-sync-row" className="flex flex-wrap items-center gap-[5px]">
            <input
              type="text"
              data-slot="quick-commit-input"
              data-testid="quick-commit-input"
              className="h-[30px] min-w-[140px] flex-1 rounded-sm border border-border bg-background px-[7px] font-sans text-xs text-foreground outline-none focus:border-primary"
              aria-label={label('提交说明', 'Commit message')}
              placeholder={label('输入提交说明…', 'Enter a commit message…')}
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  prepareAction('commit');
                }
              }}
            />
            <button
              type="button"
              data-slot="quick-commit-btn"
              data-testid="quick-commit-btn"
              className={miniBtnCls('accept')}
              onClick={() => prepareAction('commit')}
              disabled={!commitMessage.trim() || !workspaceRoot || gitChanges.length === 0}
            >
              {label('提交工作区…', 'Commit workspace…')}
            </button>
          </div>
          <p
            data-slot="sync-direction"
            className="m-0 shrink-0 px-2.5 py-1.5 text-sm leading-normal wrap-anywhere text-muted-foreground"
            data-testid="sync-direction"
          >
            {label('同步来源', 'Sync from')}: {sourceBranch || label('未知', 'Unknown')} · {sourcePath}
            <br />
            {label('目标主检出', 'Target main checkout')}: {targetBranch || label('未知', 'Unknown')} · {targetPath}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-slot="sync-worktree-btn"
              data-testid="sync-worktree-btn"
              className={miniBtnCls()}
              onClick={() => prepareAction('sync')}
              disabled={!sourcePath || !sourceBranch || !targetPath || sourcePath === targetPath}
            >
              {label('同步到主检出…', 'Sync to main checkout…')}
            </button>
            <button
              type="button"
              data-slot="fork-worktree-btn"
              data-testid="fork-worktree-btn"
              className={miniBtnCls()}
              disabled={!currentSessionId}
              onClick={() => {
                if (!currentSessionId) return;
                postMessage({
                  type: 'forkThread',
                  sourceSessionId: currentSessionId,
                  createWorktree: true,
                });
              }}
            >
              {label('分叉到新 Worktree', 'Fork into worktree')}
            </button>
            <button
              type="button"
              data-slot="discard-thread-btn"
              data-testid="discard-thread-btn"
              className={miniBtnCls('reject')}
              disabled={
                !currentSessionId ||
                (pendingFileChanges.length === 0 && sessionLedger.length === 0 && !isIsolatedWorktree)
              }
              onClick={() => prepareAction('discard')}
            >
              {label('丢弃本线程改动…', 'Discard thread changes…')}
            </button>
          </div>
          <div
            data-slot="thread-worktree-lifecycle"
            data-testid="thread-worktree-lifecycle"
            className="mt-1 flex flex-wrap items-center gap-1.5 border-t border-border pt-1.5"
          >
            {attachableWorktrees.length > 0 && (
              <>
                <select
                  data-testid="attach-worktree-select"
                  aria-label={label('选择要挂载的 Worktree', 'Select worktree to attach')}
                  className="h-[22px] min-w-[120px] flex-1 rounded-sm border border-border bg-background px-1.5 font-mono text-2xs text-foreground"
                  value={attachTargetPath || attachableWorktrees[0]?.path || ''}
                  onChange={(e) => setAttachTargetPath(e.target.value)}
                >
                  {attachableWorktrees.map((wt) => (
                    <option key={wt.path} value={wt.path}>
                      {wt.branch} ({wt.path.split(/[\\/]/).pop()})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="attach-worktree-btn"
                  className={miniBtnCls()}
                  onClick={() => {
                    const chosen = attachTargetPath || attachableWorktrees[0]?.path;
                    if (!chosen) return;
                    const found = attachableWorktrees.find((w) => w.path === chosen);
                    postMessage({
                      type: 'attachWorktree',
                      worktreePath: chosen,
                      branch: found?.branch,
                      ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                    });
                  }}
                >
                  {label('挂载 Worktree', 'Attach worktree')}
                </button>
              </>
            )}
            {sessionWorktree && (
              <button
                type="button"
                data-testid="detach-worktree-btn"
                className={miniBtnCls()}
                onClick={() =>
                  postMessage({
                    type: 'detachWorktree',
                    ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                  })
                }
              >
                {label(`解除挂载 (${sessionWorktree.branch})`, `Detach (${sessionWorktree.branch})`)}
              </button>
            )}
          </div>
        </div>
      )}
      {desktopWorkspaceState?.lastActionResult && (
        <div
          data-slot="workspace-action-result"
          data-ok={desktopWorkspaceState.lastActionResult.ok ? 'true' : 'false'}
          data-testid="workspace-action-result"
          role="status"
          className={cn(
            'rounded-sm px-[7px] py-[3px] text-xs',
            desktopWorkspaceState.lastActionResult.ok
              ? 'bg-[color-mix(in_srgb,var(--vc-success)_14%,var(--vc-muted))] text-success'
              : 'bg-[color-mix(in_srgb,var(--vc-destructive)_14%,var(--vc-muted))] text-destructive',
          )}
        >
          {desktopWorkspaceState.lastActionResult.message}
        </div>
      )}
      {actionNotice && (
        <div
          data-slot="workspace-action-notice"
          role="status"
          className="rounded-sm px-[7px] py-[3px] text-xs text-muted-foreground"
        >
          {actionNotice}
        </div>
      )}
      <div
        id="review-file-list"
        data-slot="review-file-list"
        className={cn(
          'max-h-[min(180px,24vh)] shrink-0 overflow-y-auto [&[hidden]]:hidden',
          (!filesExpanded || multiBufferMode) && 'hidden',
        )}
        hidden={!filesExpanded || multiBufferMode}
      >
        {/* Scope: Session Ledger */}
        {!multiBufferMode && changesScope === 'session' && (
          <div data-slot="change-list" className="border-b border-border px-1.5 py-1">
            {sessionLedger.length === 0 ? (
              <div data-slot="inspector-empty" className={emptyCls}>
                {t('ChangesEditor.Empty')}
              </div>
            ) : (
              sessionLedger.map((entry) => {
                const active = viewer?.path === entry.path;
                const linesAdded = entry.linesAdded ?? entry.added ?? 0;
                const linesRemoved = entry.linesRemoved ?? entry.removed ?? 0;
                return (
                  <div
                    key={entry.path}
                    data-slot="change-item"
                    data-active={active ? 'true' : 'false'}
                    className={changeItemCls(active)}
                  >
                    <button
                      type="button"
                      data-slot="change-main"
                      className={changeMainCls}
                      onClick={() =>
                        postMessage({
                          type: 'openDiff',
                          path: entry.path,
                          sessionId: currentSessionId ?? undefined,
                        })
                      }
                      title={entry.path}
                    >
                      <span
                        data-slot="change-status-dot"
                        data-status={entry.status}
                        className={statusDotCls(entry.status)}
                      />
                      <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                        {entry.path}
                      </span>
                      <span data-slot="change-stats" className="inline-flex shrink-0 gap-1 text-[10.5px]">
                        {linesAdded > 0 && (
                          <span data-slot="change-stat-add" className="text-success">
                            +{linesAdded}
                          </span>
                        )}
                        {linesRemoved > 0 && (
                          <span data-slot="change-stat-del" className="text-destructive">
                            −{linesRemoved}
                          </span>
                        )}
                      </span>
                    </button>
                    <div data-slot="change-actions" className="flex shrink-0 items-center gap-1">
                      {entry.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            data-slot="inspector-mini-btn"
                            data-action="accept"
                            className={miniBtnCls('accept')}
                            onClick={() =>
                              postMessage({
                                type: 'acceptChange',
                                path: entry.path,
                                sessionId: currentSessionId ?? undefined,
                              })
                            }
                            title={t('V2.Confirm.Accept')}
                          >
                            <Check />
                          </button>
                          <button
                            type="button"
                            data-slot="inspector-mini-btn"
                            data-action="reject"
                            className={miniBtnCls('reject')}
                            onClick={() =>
                              postMessage({
                                type: 'rejectChange',
                                path: entry.path,
                                sessionId: currentSessionId ?? undefined,
                              })
                            }
                            title={t('V2.Confirm.Reject')}
                          >
                            <X />
                          </button>
                        </>
                      )}
                      {entry.status === 'applied' && entry.canRevert && (
                        <button
                          type="button"
                          data-slot="inspector-mini-btn"
                          data-action="revert"
                          className={miniBtnCls()}
                          onClick={() => setConfirmRevertPath(entry.path)}
                          title={t('ChangesEditor.Revert')}
                        >
                          {t('ChangesEditor.Revert')}
                        </button>
                      )}
                      {entry.status === 'reverted' && (
                        <span data-slot="change-status-tag" className="px-1 text-2xs text-muted-foreground">
                          {t('ChangesEditor.Status.Reverted')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Scope: Pending Changes */}
        {!multiBufferMode && changesScope === 'pending' && (
          <div data-slot="change-list" className="border-b border-border px-1.5 py-1">
            {pendingFileChanges.length > 0 && (
              <div
                data-slot="change-batch-bar"
                className="mb-1 flex items-center justify-between border-b border-border px-1.5 pt-1 pb-1.5 text-xs text-muted-foreground"
              >
                <span>
                  {t('PendingChanges.FilesCount', {
                    count: pendingFileChanges.length,
                  })}
                </span>
                <div data-slot="change-batch-btns" className="flex gap-1">
                  <button
                    type="button"
                    data-slot="inspector-mini-btn"
                    data-action="accept-all"
                    className={miniBtnCls('accept')}
                    onClick={() =>
                      postMessage({
                        type: 'acceptAllChanges',
                        sessionId: currentSessionId ?? undefined,
                      })
                    }
                  >
                    {t('PendingChanges.AcceptAll')}
                  </button>
                  <button
                    type="button"
                    data-slot="inspector-mini-btn"
                    data-action="reject-all"
                    className={miniBtnCls('reject')}
                    onClick={() =>
                      postMessage({
                        type: 'rejectAllChanges',
                        sessionId: currentSessionId ?? undefined,
                      })
                    }
                  >
                    {t('PendingChanges.RejectAll')}
                  </button>
                </div>
              </div>
            )}
            {pendingFileChanges.length === 0 ? (
              <div data-slot="inspector-empty" className={emptyCls}>
                {t('ChangesEditor.Empty')}
              </div>
            ) : (
              pendingFileChanges.map((fc) => {
                const active = viewer?.path === fc.path;
                return (
                  <div
                    key={fc.path}
                    data-slot="change-item"
                    data-active={active ? 'true' : 'false'}
                    className={changeItemCls(active)}
                  >
                    <button
                      type="button"
                      data-slot="change-main"
                      className={changeMainCls}
                      onClick={() =>
                        postMessage({
                          type: 'openDiff',
                          path: fc.path,
                          diff: fc.diff,
                          content: fc.content,
                          sessionId: fc.sessionId ?? currentSessionId ?? undefined,
                        })
                      }
                      title={fc.path}
                    >
                      <span
                        data-slot="change-status-dot"
                        data-status="pending"
                        className={statusDotCls('pending')}
                      />
                      <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                        {fc.path}
                      </span>
                    </button>
                    <div data-slot="change-actions" className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-slot="inspector-mini-btn"
                        data-action="accept"
                        className={miniBtnCls('accept')}
                        onClick={() =>
                          postMessage({
                            type: 'acceptChange',
                            path: fc.path,
                            sessionId:
                              fc.sessionId ?? currentSessionId ?? undefined,
                          })
                        }
                        title={t('V2.Confirm.Accept')}
                      >
                        <Check />
                      </button>
                      <button
                        type="button"
                        data-slot="inspector-mini-btn"
                        data-action="reject"
                        className={miniBtnCls('reject')}
                        onClick={() =>
                          postMessage({
                            type: 'rejectChange',
                            path: fc.path,
                            sessionId:
                              fc.sessionId ?? currentSessionId ?? undefined,
                          })
                        }
                        title={t('V2.Confirm.Reject')}
                      >
                        <X />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Scope: Git Working Tree */}
        {!multiBufferMode && changesScope === 'git' && (
          <div data-slot="change-list" className="border-b border-border px-1.5 py-1">
            {gitChanges.length === 0 ? (
              <div data-slot="inspector-empty" className={emptyCls}>
                {t('Viewer.NoChanges')}
              </div>
            ) : (
              gitChanges.map((gc) => {
                const active = viewer?.path === gc.path;
                return (
                  <div
                    key={gc.path}
                    data-slot="change-item"
                    data-active={active ? 'true' : 'false'}
                    className={changeItemCls(active)}
                  >
                    <button
                      type="button"
                      data-slot="change-main"
                      className={changeMainCls}
                      onClick={() =>
                        postMessage({
                          type: 'openDiff',
                          path: gc.path,
                          baseline: 'head',
                        })
                      }
                      title={gc.path}
                    >
                      <span
                        data-slot="change-git-badge"
                        data-status={gc.status}
                        className={gitBadgeCls(gc.status)}
                      >
                        {gc.status[0].toUpperCase()}
                      </span>
                      <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                        {gc.path}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Scope: Upstream Baseline */}
        {!multiBufferMode && changesScope === 'upstream' && (
          <div data-slot="change-list" className="border-b border-border px-1.5 py-1">
            {upstreamBranch && (
              <div
                data-slot="change-batch-bar"
                className="mb-1 flex items-center justify-between border-b border-border px-1.5 pt-1 pb-1.5 text-xs text-muted-foreground"
              >
                <span>Baseline: {upstreamBranch}</span>
              </div>
            )}
            {upstreamChanges.length === 0 ? (
              <div data-slot="inspector-empty" className={emptyCls}>
                {t('Viewer.NoChanges')}
              </div>
            ) : (
              upstreamChanges.map((uc) => {
                const active = viewer?.path === uc.path;
                return (
                  <div
                    key={uc.path}
                    data-slot="change-item"
                    data-active={active ? 'true' : 'false'}
                    className={changeItemCls(active)}
                  >
                    <button
                      type="button"
                      data-slot="change-main"
                      className={changeMainCls}
                      onClick={() =>
                        postMessage({
                          type: 'openDiff',
                          path: uc.path,
                          baseline: 'upstream',
                        })
                      }
                      title={uc.path}
                    >
                      <span
                        data-slot="change-git-badge"
                        data-status={uc.status}
                        className={gitBadgeCls(uc.status)}
                      >
                        {uc.status[0].toUpperCase()}
                      </span>
                      <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                        {uc.path}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
        {/* Scope: Last Turn Baseline */}
        {!multiBufferMode && changesScope === 'lastTurn' && (
          <div data-slot="change-list" className="border-b border-border px-1.5 py-1">
            {lastTurnChanges.length === 0 ? (
              <div data-slot="inspector-empty" className={emptyCls}>
                {t('Viewer.NoChanges')}
              </div>
            ) : (
              lastTurnChanges.map((tc) => {
                const active = viewer?.path === tc.path;
                return (
                  <div
                    key={tc.path}
                    data-slot="change-item"
                    data-active={active ? 'true' : 'false'}
                    className={changeItemCls(active)}
                  >
                    <button
                      type="button"
                      data-slot="change-main"
                      className={changeMainCls}
                      onClick={() =>
                        postMessage({
                          type: 'openDiff',
                          path: tc.path,
                          baseline: 'lastTurn',
                          sessionId: currentSessionId ?? undefined,
                        })
                      }
                      title={tc.path}
                    >
                      <span
                        data-slot="change-git-badge"
                        data-status={tc.status}
                        className={gitBadgeCls(tc.status)}
                      >
                        {tc.status[0].toUpperCase()}
                      </span>
                      <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                        {tc.path}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Multi-Buffer Continuous Diff Stream (M2) OR Single Embedded Viewer */}
      {multiBufferMode ? (
        <div
          data-slot="changes-multibuffer"
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-background p-2"
          data-testid="changes-multibuffer-view"
        >
          <div
            data-slot="multibuffer-bar"
            className="flex items-center justify-between px-1.5 py-1 text-xs font-semibold text-muted-foreground"
          >
            <span>
              {label('连续改动预览', 'Continuous change preview')} ({effectiveMultiBufferFiles.length})
            </span>
            {reviewDraftComments.length > 0 && (
              <button
                type="button"
                data-slot="multibuffer-submit-review-btn"
                data-testid="multibuffer-submit-review-btn"
                className={miniBtnCls('accept')}
                onClick={() => submitReviewDraftComments(true)}
              >
                {label('发送审查意见', 'Send review')} ({reviewDraftComments.length})
              </button>
            )}
          </div>
          {effectiveMultiBufferFiles.length === 0 ? (
            <div data-slot="inspector-empty" className={emptyCls}>
              {t('ChangesEditor.Empty')}
            </div>
          ) : (
            effectiveMultiBufferFiles.map((item) => {
              const isCommenting = commentingFilePath === item.path;
              const allDiffLines = item.diff ? item.diff.split('\n') : [];
              const diffLines = allDiffLines.slice(0, 120);
              const firstNewLine = Math.max(1, Number(item.diff?.match(/@@ -[^ ]+ \+(\d+)/)?.[1] ?? 1));
              return (
                <div
                  key={item.path}
                  data-slot="multibuffer-card"
                  className="flex shrink-0 flex-col overflow-hidden rounded-md border border-border bg-card"
                  data-testid="multibuffer-file-card"
                >
                  <div
                    data-slot="multibuffer-header"
                    className="flex items-center gap-1.5 border-b border-border bg-muted px-2 py-[5px] font-mono text-xs"
                  >
                    <span
                      data-slot="change-status-dot"
                      data-status={item.status}
                      className={statusDotCls(item.status)}
                    />
                    <span data-slot="change-path" className="min-w-0 flex-1 truncate">
                      {item.path}
                    </span>
                    <span data-slot="change-stats" className="inline-flex shrink-0 gap-1 text-[10.5px]">
                      {item.linesAdded > 0 && (
                        <span data-slot="change-stat-add" className="text-success">
                          +{item.linesAdded}
                        </span>
                      )}
                      {item.linesRemoved > 0 && (
                        <span data-slot="change-stat-del" className="text-destructive">
                          −{item.linesRemoved}
                        </span>
                      )}
                    </span>
                    <div data-slot="change-actions" className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-slot="multibuffer-comment-btn"
                        data-testid="multibuffer-comment-btn"
                        disabled={!item.diff}
                        className={miniBtnCls()}
                        onClick={() => {
                          setCommentingFilePath(
                            isCommenting ? null : item.path,
                          );
                          setHunkCommentDraft('');
                          const snapshot = createReviewSourceSnapshot({
                            mode: 'diff', path: item.path, diff: item.diff, diffSource: changesScope === 'pending' ? 'proposed' : 'git',
                          });
                          setCommentContext({scope: getReviewDraftScope(useStore.getState()), source: {
                            ...snapshot, baseline: changesScope, revision: `${snapshot.revision}:${changesScope}`,
                          }});
                        }}
                      >
                        {label('文件意见', 'File feedback')}
                      </button>
                      <button
                        type="button"
                        data-slot="multibuffer-open-full-btn"
                        className={miniBtnCls()}
                        onClick={() => {
                          setMultiBufferMode(false);
                          postMessage({
                            type: 'openDiff',
                            path: item.path,
                            ...(changesScope === 'pending' ? {diff: item.diff, proposed: true} : {}),
                            baseline:
                              changesScope === 'upstream'
                                ? 'upstream'
                                : changesScope === 'git'
                                  ? 'head'
                                  : changesScope === 'lastTurn'
                                    ? 'lastTurn'
                                    : 'session',
                            sessionId: currentSessionId ?? undefined,
                          });
                        }}
                      >
                        {label('打开完整视图', 'Open full view')}
                      </button>
                    </div>
                  </div>
                  {isCommenting && (
                    <div
                      data-slot="multibuffer-comment-box"
                      className="flex items-center gap-[5px] border-b border-border bg-background px-2 py-1.5"
                    >
                      <input
                        type="text"
                        data-slot="multibuffer-comment-input"
                        data-testid="multibuffer-comment-input"
                        className="h-[22px] min-w-0 flex-1 rounded-sm border border-border bg-card px-[7px] text-xs text-foreground outline-none focus:border-primary"
                        placeholder={`Review comment for ${item.path}…`}
                        value={hunkCommentDraft}
                        onChange={(e) => setHunkCommentDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                          if (e.key === 'Enter' && hunkCommentDraft.trim()) {
                            e.preventDefault();
                            addReviewDraftComment({
                              path: item.path,
                              lineRange: [firstNewLine, firstNewLine],
                              scope: commentContext?.scope,
                              source: commentContext?.source,
                              snippet: diffLines.slice(0, 8).join('\n'),
                              language: 'diff',
                              comment: `${label('文件级意见（定位首个改动块）', 'File-level feedback (anchored at the first hunk)')}: ${hunkCommentDraft.trim()}`,
                            });
                            setHunkCommentDraft('');
                            setCommentingFilePath(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        data-slot="multibuffer-queue-comment-submit"
                        data-testid="multibuffer-queue-comment-submit"
                        className={miniBtnCls('accept')}
                        disabled={!hunkCommentDraft.trim()}
                        onClick={() => {
                          if (!hunkCommentDraft.trim()) return;
                          addReviewDraftComment({
                            path: item.path,
                            lineRange: [firstNewLine, firstNewLine],
                              scope: commentContext?.scope,
                              source: commentContext?.source,
                            snippet: diffLines.slice(0, 8).join('\n'),
                            language: 'diff',
                            comment: `${label('文件级意见（定位首个改动块）', 'File-level feedback (anchored at the first hunk)')}: ${hunkCommentDraft.trim()}`,
                          });
                          setHunkCommentDraft('');
                          setCommentingFilePath(null);
                        }}
                      >
                        {label('加入审查意见', 'Add to review')}
                      </button>
                    </div>
                  )}
                  {allDiffLines.length > 120 && (
                    <p
                      data-slot="diff-truncation-notice"
                      className="m-0 border-b border-border p-2 text-sm text-muted-foreground"
                      data-testid="diff-truncation-notice"
                    >
                      {label(`仅预览前 120 / ${allDiffLines.length} 行；打开完整视图继续审查。`, `Previewing 120 of ${allDiffLines.length} lines. Open the full view to continue reviewing.`)}
                    </p>
                  )}
                  <pre
                    data-slot="multibuffer-diff"
                    className="m-0 max-h-60 overflow-auto bg-background py-1.5 font-mono text-xs leading-[1.45]"
                  >
                    {diffLines.length > 0
                      ? diffLines.map((line, idx) => {
                          const kind = line.startsWith('+')
                            ? 'add'
                            : line.startsWith('-')
                              ? 'del'
                              : line.startsWith('@@')
                                ? 'hunk'
                                : 'context';
                          return (
                            <div
                              key={idx}
                              data-slot="multibuffer-line"
                              data-kind={kind}
                              className={cn(
                                'px-2.5 whitespace-pre',
                                kind === 'add' &&
                                  'bg-[color-mix(in_srgb,var(--vc-success)_13%,transparent)] text-success',
                                kind === 'del' &&
                                  'bg-[color-mix(in_srgb,var(--vc-destructive)_13%,transparent)] text-destructive',
                                kind === 'hunk' && 'text-muted-foreground opacity-85',
                              )}
                            >
                              {line}
                            </div>
                          );
                        })
                      : 'Click Open to load full unified diff for this file.'}
                  </pre>
                </div>
              );
            })
          )}
        </div>
      ) : (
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
              {label('选择文件查看改动并添加行级审查意见。', 'Select a changed file to inspect its diff and add line comments.')}
            </div>
          )}
        </div>
      )}

      {confirmation && (
        <AlertDialog open key={confirmation.context + confirmation.kind} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{
            confirmation.kind === 'commit'
              ? label('确认提交整个工作区', 'Confirm workspace commit')
              : confirmation.kind === 'discard'
                ? label('确认丢弃本线程改动', 'Confirm discarding thread changes')
                : label('确认同步到主检出', 'Confirm sync to main checkout')
          }</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{
            <div
              data-slot="workspace-action-confirm"
              className="wrap-anywhere [&_ul]:max-h-[180px] [&_ul]:overflow-y-auto"
              data-testid="workspace-action-confirm"
            >
              {confirmation.kind === 'commit' ? (
                <>
                  <p>
                    {label(
                      '范围：整个工作区（git add -A），包括其他会话或用户的修改。不是仅提交当前所见文件。',
                      'Scope: the entire workspace (git add -A), including other sessions and user edits. This does not commit only the visible files.',
                    )}
                  </p>
                  <p>
                    {confirmation.cwd}
                    <br />
                    {label('分支', 'Branch')}: {confirmation.branch || label('未知', 'Unknown')}
                  </p>
                  <p>
                    {label('提交说明', 'Message')}: {confirmation.message}
                  </p>
                  <ul>
                    {confirmation.paths.map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                  <p>
                    {label(
                      '文件清单来自最近快照，最多 300 条；执行时新增的工作区修改也会被包含。',
                      'File list is a recent snapshot, limited to 300 entries; workspace changes added before execution will also be included.',
                    )}
                  </p>
                </>
              ) : confirmation.kind === 'discard' ? (
                <>
                  {confirmation.isolatedWorktree ? (
                    <>
                      <p>
                        {label(
                          '将重置当前线程绑定的独立 Worktree 中的全部未提交修改与未跟踪文件（不影响主检出）：',
                          'This resets all uncommitted tracked and untracked files inside the isolated worktree (leaving the main checkout untouched):',
                        )}
                      </p>
                      <p>
                        {confirmation.sourceBranch} · {confirmation.sourcePath}
                      </p>
                      <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-foreground">
                        <input
                          type="checkbox"
                          data-testid="discard-remove-worktree-checkbox"
                          checked={discardRemoveWorktree}
                          onChange={(e) => setDiscardRemoveWorktree(e.target.checked)}
                        />
                        <span>
                          {label(
                            '同时移除该独立 Worktree 检出目录',
                            'Also remove this isolated worktree checkout',
                          )}
                        </span>
                      </label>
                    </>
                  ) : (
                    <>
                      <p>
                        {label(
                          '当前位于主检出：仅安全回退本会话台账记录的改动与待确认建议，不会清空工作区中无关修改。',
                          'On main checkout: safely reverts only files recorded in this session ledger and pending proposals, without wiping unrelated workspace edits.',
                        )}
                      </p>
                      {confirmation.paths.length > 0 && (
                        <ul>
                          {confirmation.paths.map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </>
              ) : (
                <>
                  <p>
                    {label('来源', 'From')}: {confirmation.sourceBranch} · {confirmation.sourcePath}
                  </p>
                  <p>
                    {label('目标', 'To')}: {confirmation.targetBranch || label('未知', 'Unknown')} · {confirmation.targetPath}
                  </p>
                  <p>
                    {label(
                      '宿主会优先将来源相对 HEAD 的未提交补丁三方应用到目标；若无补丁则合并来源分支。未跟踪文件不包含在该补丁内。目标为主检出，不保证分支名是 main。',
                      'The host applies the source uncommitted HEAD patch using a three-way apply, or merges the source branch if no patch exists. Untracked files are not in that patch. The target is the main checkout, whose branch need not be main.',
                    )}
                  </p>
                </>
              )}
            </div>
          }</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant={(confirmation.kind === 'discard' ? 'danger' : 'default') === 'danger' ? 'destructive' : 'default'}
                onClick={() => {
            if (confirmation.context !== actionContext) {
              setConfirmation(null);
              setActionNotice(
                label(
                  '工作区或文件快照已变化，请重新检查并确认。',
                  'Workspace or file snapshot changed. Review and confirm again.',
                ),
              );
              return;
            }
            if (confirmation.kind === 'commit') {
              postMessage({
                type: 'commitWorkspaceChanges',
                message: confirmation.message,
                cwd: confirmation.cwd,
              });
            } else if (confirmation.kind === 'discard') {
              postMessage({
                type: 'discardThreadChanges',
                ...(currentSessionId ? { sessionId: currentSessionId } : {}),
                removeWorktree: confirmation.isolatedWorktree && discardRemoveWorktree,
              });
            } else {
              postMessage({
                type: 'syncWorktreeToMain',
                sourcePath: confirmation.sourcePath,
                branch: confirmation.sourceBranch,
              });
            }
            setConfirmation(null);
            setActionNotice(
              label(
                '请求已发送；请查看宿主返回结果。输入已保留以便失败后重试。',
                'Request sent. Check the host result below; your input is retained for retry.',
              ),
            );
          }}
              >
                {
            confirmation.kind === 'discard'
              ? label('确认丢弃', 'Discard changes')
              : label('确认执行', 'Confirm')
          }
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {confirmRevertPath && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setConfirmRevertPath(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('ChangesEditor.RevertConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('ChangesEditor.RevertConfirmBody', {
            path: confirmRevertPath,
          })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
            const target = confirmRevertPath;
            setConfirmRevertPath(null);
            postMessage({
              type: 'revertChange',
              path: target,
              sessionId: currentSessionId ?? undefined,
            });
          }}
              >
                {t('ChangesEditor.Revert')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
