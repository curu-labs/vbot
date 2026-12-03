/**
 * Strip IDE editor context prefixes injected by the VSCode extension.
 *
 * The extension prepends lines like:
 *   [Active file: src/foo.ts, cursor at line 11]
 *   [Diagnostics:\nL5: [Error] ...]
 *
 * followed by a blank line before the actual user message.
 * This function removes those bracket-enclosed context lines.
 */
export function stripEditorContext(text: string): string {
    let result = text;

    // Strip leading [Active file: ...] and multi-line [Diagnostics:\nL1: [Warning] ...] blocks.
    // Note: Diagnostics lines themselves contain nested [Error] / [Warning] / [Rule] brackets,
    // so match multi-line [Diagnostics: ...] up to a line-ending `]` before falling back.
    while (result.length > 0) {
        const activeMatch = result.match(/^\[Active file:[^\]]*\]\s*/);
        if (activeMatch) {
            result = result.slice(activeMatch[0].length);
            continue;
        }
        const diagMultiline = result.match(/^\[Diagnostics:\r?\n[\s\S]*?\]\r?\n\s*/);
        if (diagMultiline) {
            result = result.slice(diagMultiline[0].length);
            continue;
        }
        const diagInline = result.match(/^\[Diagnostics:[^\n]*\]\s+/);
        if (diagInline) {
            result = result.slice(diagInline[0].length);
            continue;
        }
        break;
    }

    return result.trim();
}

export interface EditorContextSummary {
    activeFile?: string;
}

export function extractEditorContextSummary(text: string): EditorContextSummary | null {
    const activeFileMatch = text.match(/^\[Active file:\s*([^,\]\n]+)(?:,[^\]]*)?\]\s*/);
    if (!activeFileMatch?.[1]) return null;

    return {
        activeFile: activeFileMatch[1].trim(),
    };
}

/**
 * Sanitize session titles by stripping XML/HTML tags and editor context
 * that may leak from transcript extraction or context injection.
 *
 * e.g. "<ide_opened_file>The user opened..." → "The user opened..."
 * e.g. "[Active file: foo.ts, cursor at line 11]\n\nhi" → "hi"
 */
export function sanitizeSessionTitle(title: string | undefined, fallback: string): string {
    if (!title) return fallback;
    // Strip all XML/HTML-like tags
    let cleaned = title.replace(/<[^>]+>/g, '');
    // Strip editor context prefixes
    cleaned = stripEditorContext(cleaned).trim();
    return cleaned || fallback;
}
