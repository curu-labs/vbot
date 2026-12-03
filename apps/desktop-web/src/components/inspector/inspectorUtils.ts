/**
 * inspectorUtils —— 桌面端第三栏工作台（DesktopInspector）的文件树构建、扁平化虚拟滚动与终端 ANSI 清理工具。
 */
export type InspectorTab = 'changes' | 'files' | 'terminal';
export type ChangesScope = 'session' | 'pending' | 'git' | 'upstream' | 'lastTurn';

export const TREE_VIRTUALIZE_THRESHOLD = 150;
export const TREE_ROW_HEIGHT = 24;
export const TREE_OVERSCAN = 20;

export interface MultiBufferDiffEntry {
  path: string;
  status: string;
  diff: string;
  linesAdded: number;
  linesRemoved: number;
}

export interface DesktopPtyApi {
  create: (
    shell?: string,
    args?: string[],
    opts?: { cwd?: string; env?: Record<string, string> },
  ) => Promise<{ id?: string; error?: string; mode?: 'pty' | 'pipe'; cwd?: string }>;
  write: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => void;
  kill: (id: string) => void;
  onData: (cb: (id: string, data: string) => void) => () => void;
  onExit: (cb: (id: string, exitCode: number) => void) => () => void;
}

export function getDesktopPty(): DesktopPtyApi | undefined {
  const w = window as unknown as { vcoderDesktop?: { pty?: DesktopPtyApi } };
  return w.vcoderDesktop?.pty;
}

// 剥离常见 ANSI 控制序列（CSI / OSC），保留换行与制表符，便于在轻量终端视图中清晰阅读
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1b(?:\[[0-9;?]*[a-zA-Z]|\][^\x07]*(\x07|\x1b\\)|[()][AB012]|[>=<])/g;

export function stripAnsiCodes(input: string): string {
  return input
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

export interface TerminalInstance {
  id: string;
  title: string;
  cwd: string;
  output: string;
  exited: boolean;
  exitCode?: number;
  sessionId?: string | null;
  mode?: 'pty' | 'pipe';
  input?: string;
  rawOutput?: string;
  outputLength?: number;
  clearVersion?: number;
}

export interface TreeFolderNode {
  kind: 'folder';
  name: string;
  path: string;
  children: Array<TreeFolderNode | TreeFileNode>;
}

export interface TreeFileNode {
  kind: 'file';
  name: string;
  path: string;
}

export interface FlatTreeNode {
  kind: 'folder' | 'file';
  name: string;
  path: string;
  depth: number;
  isCollapsed?: boolean;
}

export function buildFileTree(
  files: string[],
  filter: string,
): Array<TreeFolderNode | TreeFileNode> {
  const q = filter.trim().toLowerCase();
  const matched = q ? files.filter((f) => f.toLowerCase().includes(q)) : files;
  const sorted = [...matched].sort((a, b) => a.localeCompare(b));

  const root: TreeFolderNode = { kind: 'folder', name: '', path: '', children: [] };
  const folderMap = new Map<string, TreeFolderNode>([['', root]]);

  const ensureFolder = (folderPath: string): TreeFolderNode => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;
    const slash = folderPath.lastIndexOf('/');
    const parentPath = slash >= 0 ? folderPath.slice(0, slash) : '';
    const name = slash >= 0 ? folderPath.slice(slash + 1) : folderPath;
    const parent = ensureFolder(parentPath);
    const node: TreeFolderNode = {
      kind: 'folder',
      name,
      path: folderPath,
      children: [],
    };
    parent.children.push(node);
    folderMap.set(folderPath, node);
    return node;
  };

  for (const filePath of sorted.slice(0, 10_000)) {
    const slash = filePath.lastIndexOf('/');
    const dir = slash >= 0 ? filePath.slice(0, slash) : '';
    const name = slash >= 0 ? filePath.slice(slash + 1) : filePath;
    const parent = ensureFolder(dir);
    parent.children.push({ kind: 'file', name, path: filePath });
  }

  const sortChildren = (node: TreeFolderNode) => {
    node.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of node.children) {
      if (child.kind === 'folder') sortChildren(child);
    }
  };
  sortChildren(root);
  return root.children;
}

export function flattenFileTree(
  nodes: Array<TreeFolderNode | TreeFileNode>,
  collapsedDirs: Set<string>,
  hasFilter: boolean,
  depth = 0,
  out: FlatTreeNode[] = [],
): FlatTreeNode[] {
  for (const node of nodes) {
    if (node.kind === 'folder') {
      const isCollapsed = collapsedDirs.has(node.path) && !hasFilter;
      out.push({
        kind: 'folder',
        name: node.name,
        path: node.path,
        depth,
        isCollapsed,
      });
      if (!isCollapsed) {
        flattenFileTree(node.children, collapsedDirs, hasFilter, depth + 1, out);
      }
    } else {
      out.push({
        kind: 'file',
        name: node.name,
        path: node.path,
        depth,
      });
    }
  }
  return out;
}
