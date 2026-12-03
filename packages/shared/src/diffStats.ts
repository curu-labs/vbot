/**
 * Diff utilities: unified diff line statistics and reverse application.
 * Shared across VSCode extension, desktop shell, and webview.
 */

export interface DiffLineStats {
    added: number;
    removed: number;
}

/**
 * Count +/- lines in a unified diff (excluding `+++`/`---`/`@@` headers).
 * When `diff` is empty and `fallbackContent` is provided (e.g. a newly created
 * file without a unified diff), counts `fallbackContent` lines as `added`.
 */
export function getDiffLineStats(
    diff: string | undefined | null,
    fallbackContent?: string | null,
): DiffLineStats {
    const stats: DiffLineStats = { added: 0, removed: 0 };
    if (typeof diff === 'string' && diff.trim()) {
        for (const rawLine of diff.split('\n')) {
            const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
            if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
            if (line.startsWith('+')) {
                stats.added++;
            } else if (line.startsWith('-')) {
                stats.removed++;
            }
        }
        return stats;
    }
    if (typeof fallbackContent === 'string') {
        return {
            added: fallbackContent ? fallbackContent.split('\n').length : 0,
            removed: 0,
        };
    }
    return stats;
}

interface HunkLine {
    kind: 'context' | 'added' | 'removed';
    text: string;
}

interface Hunk {
    /** 1-based start line on the new side; 0 when the new side is empty. */
    newStart: number;
    /** Line count on the new side (defaults to 1 when omitted in the header). */
    newCount: number;
    lines: HunkLine[];
}

function parseHunks(diff: string): Hunk[] {
    const hunks: Hunk[] = [];
    let current: Hunk | undefined;
    for (const raw of diff.split('\n')) {
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        const header = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (header) {
            current = {
                newStart: parseInt(header[3], 10),
                newCount: header[4] !== undefined ? parseInt(header[4], 10) : 1,
                lines: [],
            };
            hunks.push(current);
            continue;
        }
        if (!current) continue;
        if (
            line.startsWith('---') ||
            line.startsWith('+++') ||
            line.startsWith('diff ') ||
            line.startsWith('index ') ||
            line.startsWith('new file') ||
            line.startsWith('deleted file') ||
            line.startsWith('\\')
        ) {
            continue;
        }
        const tag = line[0];
        if (tag === '+') current.lines.push({ kind: 'added', text: line.slice(1) });
        else if (tag === '-') current.lines.push({ kind: 'removed', text: line.slice(1) });
        else if (tag === ' ') current.lines.push({ kind: 'context', text: line.slice(1) });
    }
    return hunks;
}

/**
 * Reverse-apply `diff` to `newContent`, reconstructing the original content.
 *
 * Each hunk is expected to match the context+added line sequence in
 * `newContent` at the hunk's new-side position; it is replaced by the
 * context+removed sequence. Hunks are applied in reverse order so earlier
 * positions stay valid. Any mismatch returns `null` — the caller falls back
 * to the on-disk content.
 */
export function reverseApplyUnifiedDiff(newContent: string, diff: string): string | null {
    const hunks = parseHunks(diff);
    if (hunks.length === 0) return newContent;

    const hadTrailingNewline = newContent.endsWith('\n');
    const lines =
        newContent === ''
            ? []
            : newContent.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
    if (hadTrailingNewline) lines.pop();

    for (let h = hunks.length - 1; h >= 0; h--) {
        const hunk = hunks[h];
        const expect: string[] = [];
        const replacement: string[] = [];
        for (const line of hunk.lines) {
            if (line.kind !== 'removed') expect.push(line.text);
            if (line.kind !== 'added') replacement.push(line.text);
        }
        if (expect.length !== hunk.newCount) return null;
        const at = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
        for (let i = 0; i < expect.length; i++) {
            if (lines[at + i] !== expect[i]) return null;
        }
        lines.splice(at, expect.length, ...replacement);
    }

    if (lines.length === 0) return '';
    return lines.join('\n') + (hadTrailingNewline ? '\n' : '');
}
