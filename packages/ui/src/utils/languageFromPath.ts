/**
 * 由文件路径推断 Shiki 语言 id（查看器用）。
 * 只映射 Shiki 单例预载的语言（lib/markdown.ts COMMON_LANGUAGES），
 * 其余返回 'text'，避免高亮因未加载语言报错。
 */
const EXT_TO_LANG: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsx: 'jsx',
  py: 'python', pyi: 'python',
  java: 'java',
  go: 'go',
  rs: 'rust',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  html: 'html', htm: 'html',
  css: 'css',
  scss: 'scss',
  json: 'json', jsonc: 'json', json5: 'json',
  yaml: 'yaml', yml: 'yaml',
  sh: 'bash', bash: 'bash', zsh: 'bash',
  ps1: 'powershell', psm1: 'powershell',
  sql: 'sql',
  graphql: 'graphql', gql: 'graphql',
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  diff: 'diff', patch: 'diff',
};

const NAME_TO_LANG: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  '.bashrc': 'bash',
  '.zshrc': 'bash',
  '.profile': 'bash',
};

export function languageFromPath(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (NAME_TO_LANG[base]) return NAME_TO_LANG[base];
  if (base.startsWith('dockerfile.')) return 'dockerfile';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return 'text';
  return EXT_TO_LANG[base.slice(dot + 1)] ?? 'text';
}

export function isMarkdownPath(filePath: string): boolean {
  return languageFromPath(filePath) === 'markdown';
}
