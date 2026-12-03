import type { AppState, FileViewerData, ReviewDraftComment, ReviewDraftScope, ReviewSourceSnapshot } from '../types';
import { getHostWorkspaceRoot } from './hostGlobals';

type ScopeState = Pick<AppState, 'currentSessionId' | 'currentWorktree' | 'desktopWorkspaceState'>;
const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '') || (path ? '/' : '');

export function getReviewDraftScope(state: ScopeState): ReviewDraftScope {
    return {
        sessionId: state.currentSessionId,
        workspaceRoot: normalizePath(state.desktopWorkspaceState?.workspaceRoot || getHostWorkspaceRoot()),
        worktreePath: normalizePath(state.currentWorktree?.sessionId === state.currentSessionId
            ? state.currentWorktree.path : ''),
    };
}

export function sameReviewDraftScope(a: ReviewDraftScope | undefined, b: ReviewDraftScope): boolean {
    return !!a && a.sessionId === b.sessionId
        && a.workspaceRoot === b.workspaceRoot && a.worktreePath === b.worktreePath;
}

const scopedCommentsCache = new WeakMap<ReviewDraftComment[], Map<string, ReviewDraftComment[]>>();

export function selectCurrentReviewDraftComments(state: ScopeState & Pick<AppState, 'reviewDraftComments'>): ReviewDraftComment[] {
    const scope = getReviewDraftScope(state);
    const key = JSON.stringify(scope);
    let entries = scopedCommentsCache.get(state.reviewDraftComments);
    if (!entries) { entries = new Map(); scopedCommentsCache.set(state.reviewDraftComments, entries); }
    let comments = entries.get(key);
    if (!comments) {
        comments = state.reviewDraftComments.filter(c => sameReviewDraftScope(c.scope, scope));
        entries.set(key, comments);
    }
    return comments;
}

/** Content fingerprint identifies the rendered snapshot, not a Git commit or live disk revision. */
function fingerprint(text: string): string {
    let a = 0x811c9dc5;
    let b = 0x9e3779b9;
    for (let i = 0; i < text.length; i++) {
        a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
        b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b);
    }
    return `${text.length.toString(36)}-${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

export function createReviewSourceSnapshot(viewer: Pick<FileViewerData, 'mode' | 'path' | 'content' | 'diff' | 'diffSource'>): ReviewSourceSnapshot {
    const kind = viewer.mode === 'diff' ? 'diff' : 'file';
    const content = kind === 'diff' ? viewer.diff ?? '' : viewer.content ?? '';
    const baseline = viewer.diffSource;
    return { kind, revision: fingerprint(JSON.stringify([viewer.path, kind, baseline, content])), baseline, capturedAt: Date.now() };
}

export function createReviewSelectionSnapshot(path: string, snippet: string): ReviewSourceSnapshot {
    return { kind: 'selection', revision: fingerprint(JSON.stringify([path, snippet])), capturedAt: Date.now() };
}

export function isReviewCommentOnSource(comment: ReviewDraftComment, source: ReviewSourceSnapshot): boolean {
    return !!comment.source && comment.source.kind === source.kind && comment.source.revision === source.revision;
}

export function formatReviewDraftComments(comments: ReviewDraftComment[]): string {
    const blocks = comments.map((c, idx) => {
        const ref = c.lineRange[0] === c.lineRange[1]
            ? `@${c.path}#L${c.lineRange[0]}` : `@${c.path}#L${c.lineRange[0]}-L${c.lineRange[1]}`;
        const source = `Source snapshot: ${c.source.kind} ${c.source.revision}${c.source.baseline ? ` (${c.source.baseline})` : ''}`;
        const location = `Workspace: ${c.scope.workspaceRoot || '(host workspace)'}${c.scope.worktreePath ? `; worktree: ${c.scope.worktreePath}` : ''}`;
        // Always identify captured lines. A different file view must never silently re-anchor these comments.
        return `#### ${idx + 1}. ${ref}\n${source}\n${location}\nLine numbers refer to the captured snapshot, not necessarily the current file. Compare the latest content before applying this feedback.\n${c.snippet ? `\`\`\`${c.language}\n${c.snippet}\n\`\`\`\n` : ''}${c.comment}`;
    });
    return `### Code Review (${comments.length})\n\n${blocks.join('\n\n')}`;
}

// A retained viewer/tab keeps its original owner even if the active session changes.
const viewerScopes = new WeakMap<FileViewerData, ReviewDraftScope>();
export function getReviewViewerScope(viewer: FileViewerData, state: ScopeState): ReviewDraftScope {
    let scope = viewerScopes.get(viewer);
    if (!scope) { scope = getReviewDraftScope(state); viewerScopes.set(viewer, scope); }
    return scope;
}
