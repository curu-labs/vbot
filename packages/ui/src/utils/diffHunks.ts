/**
 * 精简 unified diff hunk 解析。
 * 移植自 V1 StepProgress/diffUtils.ts（a3d3a89^），仅保留定位候选 hunk 所需字段。
 */

export interface DiffHunk {
  index: number;
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  addedLines: string[];
  removedLines: string[];
  contextLines: string[];
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiffHunks(diff: string): DiffHunk[] {
  if (!diff) return [];

  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;

  for (const rawLine of diff.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    // 文件头（--- / +++ / diff --git / index 等）不影响 hunk 归属，跳过
    if (line.startsWith('---') || line.startsWith('+++')) continue;

    const hunkMatch = line.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      const oldStart = parseInt(hunkMatch[1], 10);
      const oldCount = hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1;
      const newStart = parseInt(hunkMatch[3], 10);
      const newCount = hunkMatch[4] !== undefined ? parseInt(hunkMatch[4], 10) : 1;

      current = {
        index: hunks.length,
        oldStart,
        oldEnd: oldStart + oldCount - 1,
        newStart,
        newEnd: newStart + newCount - 1,
        addedLines: [],
        removedLines: [],
        contextLines: [],
      };
      hunks.push(current);
      continue;
    }

    if (!current) continue;

    if (line.startsWith('+')) {
      current.addedLines.push(line.slice(1));
    } else if (line.startsWith('-')) {
      current.removedLines.push(line.slice(1));
    } else {
      current.contextLines.push(line.startsWith(' ') ? line.slice(1) : line);
    }
  }

  return hunks;
}

/** 单行 diff 行：行号（+ 行取新行号，- 行取旧行号）与代码内容 */
export interface DiffRowLine {
  ln: number;
  sign: '+' | '-';
  code: string;
}

/**
 * 把 unified diff（含 `@@ -o,oc +n,nc @@` hunk 头）解析成带行号的变更行
 * （.diff-row .ln 列），逐行推进 old/new 行号；无 hunk 头时返回空数组。
 */
export function parseDiffRowsWithLineNumbers(diff: string): DiffRowLine[] {
  if (!diff) return [];
  const rows: DiffRowLine[] = [];
  let newLine = 0;
  let oldLine = 0;
  let hasHunk = false;

  for (const rawLine of diff.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    const hunk = line.match(HUNK_HEADER_RE);
    if (hunk) {
      oldLine = parseInt(hunk[1], 10);
      newLine = parseInt(hunk[3], 10);
      hasHunk = true;
      continue;
    }
    if (!hasHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      rows.push({ ln: newLine++, sign: '+', code: line });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      rows.push({ ln: oldLine++, sign: '-', code: line });
    } else if (line.startsWith(' ')) {
      oldLine++;
      newLine++;
    }
  }
  return rows;
}

/** 查看器 diff 行：hunk 头 / 上下文 / 新增 / 删除，带旧新双行号 */
export type DiffViewRow =
  | { kind: 'hunk'; header: string }
  | { kind: 'ctx'; oldLn: number; newLn: number; code: string }
  | { kind: 'add'; newLn: number; code: string }
  | { kind: 'del'; oldLn: number; code: string }
  | { kind: 'meta'; code: string };

/**
 * 把 unified diff 解析为查看器行（含上下文行，供内嵌 diff 查看器渲染）。
 * 文件头（diff --git / index / --- / +++ / new file mode 等）跳过；
 * `\ No newline at end of file` 作为 meta 行保留。
 */
export function parseDiffViewRows(diff: string): DiffViewRow[] {
  if (!diff) return [];
  const rows: DiffViewRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const rawLine of diff.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    const hunk = line.match(HUNK_HEADER_RE);
    if (hunk) {
      oldLine = parseInt(hunk[1], 10);
      newLine = parseInt(hunk[3], 10);
      inHunk = true;
      rows.push({ kind: 'hunk', header: line });
      continue;
    }
    if (line.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;

    if (line.startsWith('+')) {
      rows.push({ kind: 'add', newLn: newLine++, code: line.slice(1) });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldLn: oldLine++, code: line.slice(1) });
    } else if (line.startsWith(' ')) {
      rows.push({ kind: 'ctx', oldLn: oldLine++, newLn: newLine++, code: line.slice(1) });
    } else if (line.startsWith('\\')) {
      rows.push({ kind: 'meta', code: line });
    } else if (line === '') {
      // 末尾换行产生的空串：不计入；hunk 内真正的空上下文行会带前导空格
      continue;
    }
  }
  return rows;
}
