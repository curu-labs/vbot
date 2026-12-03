/**
 * 路径相关的纯字符串规则（无 fs、无 os 依赖，可打进浏览器 WebView）。
 *
 * 移植自 CLI：
 * - cli/src/utils/permissions/pathValidation.ts：expandTilde、
 *   isDangerousRemovalPath、validatePath 中的纯词法守卫（tilde 变体、
 *   shell 展开语法、写操作 glob、UNC）
 * - cli/src/utils/permissions/filesystem.ts：DANGEROUS_FILES /
 *   DANGEROUS_DIRECTORIES / 配置路径判定
 * - cli/src/tools/BashTool/readOnlyValidation.ts：git 内部路径模式
 * - cli/src/utils/shell/readOnlyCommandValidation.ts：containsVulnerableUncPath
 *
 * 未移植（依赖宿主 fs / 工作区上下文，不属于纯字符串层）：
 * - pathInAllowedWorkingPath / 工作目录边界判断（需要 cwd + additionalDirectories
 *   + symlink 解析，宿主侧实现；server 的 toolRiskPolicy 已有对应逻辑）
 * - checkPathSafetyForAutoEdit 中依赖 getSettingsPaths()/原始 cwd 的部分
 * - SandboxManager 写白名单
 */

import { tokenizeShellWords } from './shellLex.js'

/** 平台只需知道是不是 Windows（UNC 检测只在 Windows 上有意义）。 */
export type PathPlatform = 'windows' | 'posix'

// ---------------------------------------------------------------------------
// tilde 展开与危险删除路径（cli/src/utils/permissions/pathValidation.ts）
// ---------------------------------------------------------------------------

/**
 * 移植 expandTilde：仅展开 `~` 和 `~/`（Windows 加 `~\`）。不支持 ~username
 * —— 安全原因（见 validateShellPathSyntax 对 tilde 变体的拒绝）。
 */
export function expandTilde(path: string, homeDir: string): string {
  if (path === '~' || path.startsWith('~/') || path.startsWith('~\\')) {
    return homeDir + path.slice(1)
  }
  return path
}

const WINDOWS_DRIVE_ROOT_REGEX = /^[A-Za-z]:\/?$/
const WINDOWS_DRIVE_CHILD_REGEX = /^[A-Za-z]:\/[^/]+$/

/**
 * 移植 isDangerousRemovalPath：rm/rmdir 的目标是否属于必须显式批准的
 * 危险路径 —— `*`、以 `/*` 结尾、根目录、home 目录、根的直接子目录
 * （/usr、/tmp、/etc …）、Windows 盘符根及其直接子目录。
 *
 * 与 CLI 的差异：home 目录通过参数传入而不是 os.homedir()（保持浏览器可
 * 打包）；不传 homeDir 时 `~` 本身的危险判定由 validateShellPathSyntax /
 * dangerousRemovalTargets 的词法规则覆盖。
 */
export function isDangerousRemovalPath(
  resolvedPath: string,
  homeDir?: string,
): boolean {
  // 调用方可能传入两种斜杠；合并连续分隔符，避免 C:\\Windows 绕过盘符检查
  const forwardSlashed = resolvedPath.replace(/[\\/]+/g, '/')

  if (forwardSlashed === '*' || forwardSlashed.endsWith('/*')) {
    return true
  }

  const normalizedPath =
    forwardSlashed === '/' ? forwardSlashed : forwardSlashed.replace(/\/$/, '')

  if (normalizedPath === '/') {
    return true
  }

  if (WINDOWS_DRIVE_ROOT_REGEX.test(normalizedPath)) {
    return true
  }

  if (homeDir) {
    const normalizedHome = homeDir.replace(/[\\/]+/g, '/')
    if (normalizedPath === normalizedHome) {
      return true
    }
  }

  // 根的直接子目录：/usr、/tmp、/etc（不含 /usr/local）
  const lastSlash = normalizedPath.lastIndexOf('/')
  const parentDir = lastSlash <= 0 ? '/' : normalizedPath.slice(0, lastSlash)
  if (parentDir === '/' || parentDir === '') {
    return normalizedPath.startsWith('/')
  }

  if (WINDOWS_DRIVE_CHILD_REGEX.test(normalizedPath)) {
    return true
  }

  return false
}

// ---------------------------------------------------------------------------
// UNC 路径检测（cli/src/utils/shell/readOnlyCommandValidation.ts）
// ---------------------------------------------------------------------------

/**
 * 移植 containsVulnerableUncPath：检测可能触发网络请求（NTLM/Kerberos
 * 凭据泄漏、WebDAV 攻击）的 UNC 路径。仅在 Windows 平台上有意义；CLI 内部
 * 用 getPlatform() 判断，这里改为显式参数以保持纯函数。
 */
export function containsVulnerableUncPath(
  pathOrCommand: string,
  platform: PathPlatform = 'posix',
): boolean {
  if (platform !== 'windows') {
    return false
  }

  // 1. 反斜杠 UNC：\\server\share、\\server@port\share
  const backslashUncPattern = /\\\\[^\s\\/]+(?:@(?:\d+|ssl))?(?:[\\/]|$|\s)/i
  if (backslashUncPattern.test(pathOrCommand)) {
    return true
  }

  // 2. 正斜杠 UNC：//server/share（排除 URL：前面是 : 的不算）
  //    CLI 用负后顾 (?<!:)——此处手动等价实现，避免 lookbehind。
  const forwardSlashMatch = /\/\/[^\s\\/]+(?:@(?:\d+|ssl))?(?:[\\/]|$|\s)/i.exec(
    pathOrCommand,
  )
  if (forwardSlashMatch) {
    const idx = forwardSlashMatch.index
    if (idx === 0 || pathOrCommand[idx - 1] !== ':') {
      return true
    }
  }

  // 3. 混合分隔符：/\\server（bash 转义处理后在 Windows 上是 UNC）
  if (/\/\\{2,}[^\s\\/]/.test(pathOrCommand)) {
    return true
  }

  // 4. 反向混合：\\/server
  if (/\\{2,}\/[^\s\\/]/.test(pathOrCommand)) {
    return true
  }

  // 5. WebDAV SSL/端口模式
  if (/@SSL@\d+/i.test(pathOrCommand) || /@\d+@SSL/i.test(pathOrCommand)) {
    return true
  }

  // 6. DavWWWRoot 标记（Windows WebDAV redirector）
  if (/DavWWWRoot/i.test(pathOrCommand)) {
    return true
  }

  // 7. IPv4 UNC（防御性显式检查）
  if (
    /^\\\\(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})[\\/]/.test(pathOrCommand) ||
    /^\/\/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})[\\/]/.test(pathOrCommand)
  ) {
    return true
  }

  // 8. IPv6 UNC 路径
  if (
    /^\\\\(\[[\da-fA-F:]+\])[\\/]/.test(pathOrCommand) ||
    /^\/\/(\[[\da-fA-F:]+\])[\\/]/.test(pathOrCommand)
  ) {
    return true
  }

  return false
}

// ---------------------------------------------------------------------------
// 路径词法守卫（cli validatePath 中不依赖 fs 的部分）
// ---------------------------------------------------------------------------

const GLOB_PATTERN_REGEX = /[*?[\]{}]/

export type ShellPathIssue =
  | 'uncPath'
  | 'tildeVariant'
  | 'shellExpansion'
  | 'globInWrite'

/**
 * 移植 validatePath 的纯词法前置守卫（在实际 resolve / 工作区边界判断之前）：
 * - UNC 网络路径
 * - expandTilde 不处理的 tilde 变体（~user、~+、~-、~N）——shell 会展开成
 *   别的路径，造成 TOCTOU 差异
 * - 路径中的 shell 展开语法（$、%、开头的 = —— Zsh equals expansion）
 * - 写/建操作中的 glob 模式（写工具不展开 glob，会按字面路径写）
 *
 * 返回 null 表示通过这些词法守卫（不代表路径在允许范围内——边界判断是
 * 宿主的职责）。
 */
export function validateShellPathSyntax(
  path: string,
  options: {
    operationType?: 'read' | 'write' | 'create'
    platform?: PathPlatform
    homeDir?: string
  } = {},
): ShellPathIssue | null {
  const { operationType = 'read', platform = 'posix', homeDir } = options

  // 去掉包裹引号后做 tilde 展开（与 CLI 一致）
  const cleanPath = expandTilde(path.replace(/^['"]|['"]$/g, ''), homeDir ?? '~')

  if (containsVulnerableUncPath(cleanPath, platform)) {
    return 'uncPath'
  }

  // expandTilde 之后仍以 ~ 开头 → 是 ~user / ~+ / ~- 等变体
  if (cleanPath.startsWith('~')) {
    return 'tildeVariant'
  }

  if (
    cleanPath.includes('$') ||
    cleanPath.includes('%') ||
    cleanPath.startsWith('=')
  ) {
    return 'shellExpansion'
  }

  if (
    GLOB_PATTERN_REGEX.test(cleanPath) &&
    (operationType === 'write' || operationType === 'create')
  ) {
    return 'globInWrite'
  }

  return null
}

// ---------------------------------------------------------------------------
// 危险文件/目录（cli/src/utils/permissions/filesystem.ts）
// ---------------------------------------------------------------------------

/**
 * 移植 DANGEROUS_FILES：可被用于代码执行或数据外泄的配置文件，
 * 不应被自动编辑。
 */
export const DANGEROUS_FILES = [
  '.gitconfig',
  '.gitmodules',
  '.bashrc',
  '.bash_profile',
  '.zshrc',
  '.zprofile',
  '.profile',
  '.ripgreprc',
  '.mcp.json',
  '.vcoder.json',
] as const

/**
 * 移植 DANGEROUS_DIRECTORIES：包含敏感配置或可执行文件的目录，
 * 不应被自动编辑。
 */
export const DANGEROUS_DIRECTORIES = ['.git', '.vscode', '.idea', '.vcoder'] as const

function pathSegments(path: string): string[] {
  return path
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(seg => seg.length > 0 && seg !== '.')
}

/**
 * 词法版的危险路径判定：路径（任意分隔符、任意大小写）是否命中
 * DANGEROUS_FILES（作为文件 basename）或 DANGEROUS_DIRECTORIES（作为任一
 * 目录段），或指向 vcoder 设置文件（.vcoder/settings.json /
 * settings.local.json，对应 CLI isClaudeSettingsPath 的纯词法部分）。
 *
 * 与 CLI 的差异：CLI 还会比对 getSettingsPaths() 里的具体设置文件绝对路径
 * （依赖 settings loader），这里没有该上下文；`.vcoder/settings*.json`
 * 词法判定已覆盖其要点。
 */
export function isDangerousAutoEditPath(filePath: string): boolean {
  const segments = pathSegments(filePath)
  if (segments.length === 0) return false
  const base = segments[segments.length - 1]!

  if ((DANGEROUS_FILES as readonly string[]).includes(base)) {
    return true
  }
  // 目录段命中（不含 basename 本身作为文件的情况——.git/config 的 .git 段）
  // 特例：.vcoder/worktrees/ 是 VCoder 存放 git worktree 的结构路径，与 CLI
  // isDangerousFilePathToAutoEdit 一致放行该段（内部更深层的 .vcoder 仍拦截）。
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!
    if ((DANGEROUS_DIRECTORIES as readonly string[]).includes(seg)) {
      if (seg === '.vcoder' && segments[i + 1] === 'worktrees') {
        continue
      }
      return true
    }
  }
  // .vcoder 设置文件（任意项目）
  if (
    segments.length >= 2 &&
    segments[segments.length - 2] === '.vcoder' &&
    (base === 'settings.json' || base === 'settings.local.json')
  ) {
    return true
  }
  return false
}

/**
 * 移植 hasSuspiciousWindowsPathPattern（cli/src/utils/permissions/filesystem.ts）：
 * 检测可绕过路径规范化与安全检查的可疑 Windows 路径模式：
 * - NTFS Alternate Data Streams（仅在 windows / wsl 上检查第 2 位之后的 `:`）
 * - 8.3 短文件名（`~1` 等 `~\d`）
 * - 长路径前缀（`\\?\`、`\\.\`、`//?/`、`//./`）
 * - 末尾点或空白（Windows 解析路径时会剥离，如 `.git.`、`.vcoder `）
 * - DOS 设备名后缀（`.CON`、`.PRN`、`.AUX`、`.NUL`、`.COM1-9`、`.LPT1-9`）
 * - 作为独立路径段的三个及以上连续点（`.../file.txt`、`path/.../file`）
 * - UNC 网络路径
 */
export function hasSuspiciousWindowsPathPattern(
  path: string,
  platform: PathPlatform | 'wsl' = 'posix',
): boolean {
  if (platform === 'windows' || platform === 'wsl') {
    const colonIndex = path.indexOf(':', 2)
    if (colonIndex !== -1) {
      return true
    }
  }

  if (/~\d/.test(path)) {
    return true
  }

  if (
    path.startsWith('\\\\?\\') ||
    path.startsWith('\\\\.\\') ||
    path.startsWith('//?/') ||
    path.startsWith('//./')
  ) {
    return true
  }

  if (/[.\s]+$/.test(path)) {
    return true
  }

  if (/\.(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(path)) {
    return true
  }

  if (/(^|\/|\\)\.{3,}(\/|\\|$)/.test(path)) {
    return true
  }

  if (
    containsVulnerableUncPath(
      path,
      platform === 'windows' ? 'windows' : 'posix',
    )
  ) {
    return true
  }

  return false
}

// ---------------------------------------------------------------------------
// git 内部路径（cli/src/tools/BashTool/readOnlyValidation.ts）
// ---------------------------------------------------------------------------

/**
 * 移植 GIT_INTERNAL_PATTERNS：写入这些路径后再运行 git 可造成 sandbox
 * escape（恶意 hooks）。相对路径判定（去掉开头的 ./ 或 /）。
 */
const GIT_INTERNAL_PATTERNS = [
  /^HEAD$/,
  /^objects(?:\/|$)/,
  /^refs(?:\/|$)/,
  /^hooks(?:\/|$)/,
]

/** 移植 isGitInternalPath。 */
export function isGitInternalPath(path: string): boolean {
  const normalized = path.replace(/^\.?\//, '')
  return GIT_INTERNAL_PATTERNS.some(pattern => pattern.test(normalized))
}

// ---------------------------------------------------------------------------
// rm/rmdir 危险目标提取（cli pathValidation.ts filterOutFlags +
// checkDangerousRemovalPaths 的词法版）
// ---------------------------------------------------------------------------

/**
 * 移植 filterOutFlags：提取位置参数，正确处理 POSIX `--` 终止符（`--` 之后
 * 的参数一律视为位置参数，即使以 - 开头；朴素 startsWith('-') 过滤会漏掉
 * `rm -- -/../.vcoder/settings.local.json` 这类载荷）。
 */
export function filterOutFlags(args: string[]): string[] {
  const result: string[] = []
  let afterDoubleDash = false
  for (const arg of args) {
    if (afterDoubleDash) {
      result.push(arg)
    } else if (arg === '--') {
      afterDoubleDash = true
    } else if (!arg?.startsWith('-')) {
      result.push(arg)
    }
  }
  return result
}

export type FileOperationType = 'read' | 'write' | 'create'

export type PathCommand =
  | 'cd'
  | 'ls'
  | 'find'
  | 'mkdir'
  | 'touch'
  | 'rm'
  | 'rmdir'
  | 'mv'
  | 'cp'
  | 'cat'
  | 'head'
  | 'tail'
  | 'sort'
  | 'uniq'
  | 'wc'
  | 'cut'
  | 'paste'
  | 'column'
  | 'tr'
  | 'file'
  | 'stat'
  | 'diff'
  | 'awk'
  | 'strings'
  | 'hexdump'
  | 'od'
  | 'base64'
  | 'nl'
  | 'grep'
  | 'rg'
  | 'sed'
  | 'git'
  | 'jq'
  | 'sha256sum'
  | 'sha1sum'
  | 'md5sum'

function parsePatternCommand(
  args: string[],
  flagsWithArgs: Set<string>,
  defaults: string[] = [],
): string[] {
  const paths: string[] = []
  let patternFound = false
  let afterDoubleDash = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === undefined || arg === null) continue

    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true
      continue
    }

    if (!afterDoubleDash && arg.startsWith('-')) {
      const flag = arg.split('=')[0]
      if (flag && ['-e', '--regexp', '-f', '--file'].includes(flag)) {
        patternFound = true
      }
      if (flag && flagsWithArgs.has(flag) && !arg.includes('=')) {
        i++
      }
      continue
    }

    if (!patternFound) {
      patternFound = true
      continue
    }
    paths.push(arg)
  }

  return paths.length > 0 ? paths : defaults
}

/**
 * 构建各命令的路径参数提取器（移植自 cli/src/tools/BashTool/pathValidation.ts）。
 * `defaultHomeDir` 供无参 `cd` 使用（宿主可传入 `os.homedir()`，纯词法层默认 `'~'`）。
 */
export function createPathExtractors(
  defaultHomeDir = '~',
): Record<PathCommand, (args: string[]) => string[]> {
  return {
    cd: args => (args.length === 0 ? [defaultHomeDir] : [args.join(' ')]),
    ls: args => {
      const paths = filterOutFlags(args)
      return paths.length > 0 ? paths : ['.']
    },
    find: args => {
      const paths: string[] = []
      const pathFlags = new Set([
        '-newer',
        '-anewer',
        '-cnewer',
        '-mnewer',
        '-samefile',
        '-path',
        '-wholename',
        '-ilname',
        '-lname',
        '-ipath',
        '-iwholename',
      ])
      const newerPattern = /^-newer[acmBt][acmtB]$/
      let foundNonGlobalFlag = false
      let afterDoubleDash = false

      for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (!arg) continue

        if (afterDoubleDash) {
          paths.push(arg)
          continue
        }

        if (arg === '--') {
          afterDoubleDash = true
          continue
        }

        if (arg.startsWith('-')) {
          if (['-H', '-L', '-P'].includes(arg)) continue
          foundNonGlobalFlag = true
          if (pathFlags.has(arg) || newerPattern.test(arg)) {
            const nextArg = args[i + 1]
            if (nextArg) {
              paths.push(nextArg)
              i++
            }
          }
          continue
        }

        if (!foundNonGlobalFlag) {
          paths.push(arg)
        }
      }
      return paths.length > 0 ? paths : ['.']
    },
    mkdir: filterOutFlags,
    touch: filterOutFlags,
    rm: filterOutFlags,
    rmdir: filterOutFlags,
    mv: filterOutFlags,
    cp: filterOutFlags,
    cat: filterOutFlags,
    head: filterOutFlags,
    tail: filterOutFlags,
    sort: filterOutFlags,
    uniq: filterOutFlags,
    wc: filterOutFlags,
    cut: filterOutFlags,
    paste: filterOutFlags,
    column: filterOutFlags,
    file: filterOutFlags,
    stat: filterOutFlags,
    diff: filterOutFlags,
    awk: filterOutFlags,
    strings: filterOutFlags,
    hexdump: filterOutFlags,
    od: filterOutFlags,
    base64: filterOutFlags,
    nl: filterOutFlags,
    sha256sum: filterOutFlags,
    sha1sum: filterOutFlags,
    md5sum: filterOutFlags,
    tr: args => {
      const hasDelete = args.some(
        a =>
          a === '-d' ||
          a === '--delete' ||
          (a.startsWith('-') && a.includes('d')),
      )
      const nonFlags = filterOutFlags(args)
      return nonFlags.slice(hasDelete ? 1 : 2)
    },
    grep: args => {
      const flags = new Set([
        '-e',
        '--regexp',
        '-f',
        '--file',
        '--exclude',
        '--include',
        '--exclude-dir',
        '--include-dir',
        '-m',
        '--max-count',
        '-A',
        '--after-context',
        '-B',
        '--before-context',
        '-C',
        '--context',
      ])
      const paths = parsePatternCommand(args, flags)
      if (
        paths.length === 0 &&
        args.some(a => ['-r', '-R', '--recursive'].includes(a))
      ) {
        return ['.']
      }
      return paths
    },
    rg: args => {
      const flags = new Set([
        '-e',
        '--regexp',
        '-f',
        '--file',
        '-t',
        '--type',
        '-T',
        '--type-not',
        '-g',
        '--glob',
        '-m',
        '--max-count',
        '--max-depth',
        '-r',
        '--replace',
        '-A',
        '--after-context',
        '-B',
        '--before-context',
        '-C',
        '--context',
      ])
      return parsePatternCommand(args, flags, ['.'])
    },
    sed: args => {
      const paths: string[] = []
      let skipNext = false
      let scriptFound = false
      let afterDoubleDash = false

      for (let i = 0; i < args.length; i++) {
        if (skipNext) {
          skipNext = false
          continue
        }

        const arg = args[i]
        if (!arg) continue

        if (!afterDoubleDash && arg === '--') {
          afterDoubleDash = true
          continue
        }

        if (!afterDoubleDash && arg.startsWith('-')) {
          if (['-f', '--file'].includes(arg)) {
            const scriptFile = args[i + 1]
            if (scriptFile) {
              paths.push(scriptFile)
              skipNext = true
            }
            scriptFound = true
          } else if (['-e', '--expression'].includes(arg)) {
            skipNext = true
            scriptFound = true
          } else if (arg.includes('e') || arg.includes('f')) {
            scriptFound = true
          }
          continue
        }

        if (!scriptFound) {
          scriptFound = true
          continue
        }

        paths.push(arg)
      }

      return paths
    },
    jq: args => {
      const paths: string[] = []
      const flagsWithArgs = new Set([
        '-e',
        '--expression',
        '-f',
        '--from-file',
        '--arg',
        '--argjson',
        '--slurpfile',
        '--rawfile',
        '--args',
        '--jsonargs',
        '-L',
        '--library-path',
        '--indent',
        '--tab',
      ])
      let filterFound = false
      let afterDoubleDash = false

      for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === undefined || arg === null) continue

        if (!afterDoubleDash && arg === '--') {
          afterDoubleDash = true
          continue
        }

        if (!afterDoubleDash && arg.startsWith('-')) {
          const flag = arg.split('=')[0]
          if (flag && ['-e', '--expression'].includes(flag)) {
            filterFound = true
          }
          if (flag && flagsWithArgs.has(flag) && !arg.includes('=')) {
            i++
          }
          continue
        }

        if (!filterFound) {
          filterFound = true
          continue
        }
        paths.push(arg)
      }

      return paths
    },
    git: args => {
      if (args.length >= 1 && args[0] === 'diff') {
        if (args.includes('--no-index')) {
          const filePaths = filterOutFlags(args.slice(1))
          return filePaths.slice(0, 2)
        }
      }
      return []
    },
  }
}

export const PATH_EXTRACTORS: Record<
  PathCommand,
  (args: string[]) => string[]
> = createPathExtractors('~')

export const SUPPORTED_PATH_COMMANDS = Object.keys(
  PATH_EXTRACTORS,
) as PathCommand[]

export const ACTION_VERBS: Record<PathCommand, string> = {
  cd: 'change directories to',
  ls: 'list files in',
  find: 'search files in',
  mkdir: 'create directories in',
  touch: 'create or modify files in',
  rm: 'remove files from',
  rmdir: 'remove directories from',
  mv: 'move files to/from',
  cp: 'copy files to/from',
  cat: 'concatenate files from',
  head: 'read the beginning of files from',
  tail: 'read the end of files from',
  sort: 'sort contents of files from',
  uniq: 'filter duplicate lines from files in',
  wc: 'count lines/words/bytes in files from',
  cut: 'extract columns from files in',
  paste: 'merge files from',
  column: 'format files from',
  tr: 'transform text from files in',
  file: 'examine file types in',
  stat: 'read file stats from',
  diff: 'compare files from',
  awk: 'process text from files in',
  strings: 'extract strings from files in',
  hexdump: 'display hex dump of files from',
  od: 'display octal dump of files from',
  base64: 'encode/decode files from',
  nl: 'number lines in files from',
  grep: 'search for patterns in files from',
  rg: 'search for patterns in files from',
  sed: 'edit files in',
  git: 'access files with git from',
  jq: 'process JSON from files in',
  sha256sum: 'compute SHA-256 checksums for files in',
  sha1sum: 'compute SHA-1 checksums for files in',
  md5sum: 'compute MD5 checksums for files in',
}

export const COMMAND_OPERATION_TYPE: Record<PathCommand, FileOperationType> = {
  cd: 'read',
  ls: 'read',
  find: 'read',
  mkdir: 'create',
  touch: 'create',
  rm: 'write',
  rmdir: 'write',
  mv: 'write',
  cp: 'write',
  cat: 'read',
  head: 'read',
  tail: 'read',
  sort: 'read',
  uniq: 'read',
  wc: 'read',
  cut: 'read',
  paste: 'read',
  column: 'read',
  tr: 'read',
  file: 'read',
  stat: 'read',
  diff: 'read',
  awk: 'read',
  strings: 'read',
  hexdump: 'read',
  od: 'read',
  base64: 'read',
  nl: 'read',
  grep: 'read',
  rg: 'read',
  sed: 'write',
  git: 'read',
  jq: 'read',
  sha256sum: 'read',
  sha1sum: 'read',
  md5sum: 'read',
}

export const COMMAND_VALIDATOR: Partial<
  Record<PathCommand, (args: string[]) => boolean>
> = {
  mv: (args: string[]) => !args.some(arg => arg?.startsWith('-')),
  cp: (args: string[]) => !args.some(arg => arg?.startsWith('-')),
}

/**
 * 词法版的 checkDangerousRemovalPaths：从一条 rm/rmdir 简单命令中提取目标
 * 路径并判定是否命中危险删除路径。返回命中的第一个危险目标；命令无法
 * 安全分词或不含危险目标时返回 null。
 *
 * 只能处理简单命令（无管道/运算符/替换）——复合命令由调用方先切段。
 */
export function dangerousRemovalTarget(
  command: string,
  homeDir?: string,
): string | null {
  const tokens = tokenizeShellWords(command)
  if (!tokens || tokens.length === 0) return null
  const [baseCmd, ...args] = tokens
  if (baseCmd !== 'rm' && baseCmd !== 'rmdir') return null

  for (const rawPath of filterOutFlags(args)) {
    const cleanPath = rawPath.replace(/^['"]|['"]$/g, '')
    // 注意：与 CLI 一样按非 symlink 解析的词法路径判定；~ 目标无条件视为
    // 危险（词法层无法展开 ~ 时保守处理）。
    if (cleanPath === '~' || cleanPath === '~/' || cleanPath.startsWith('~/')) {
      return cleanPath
    }
    // CLI 先 resolve 再判定，`/usr/..` 会被解析成 `/`。绝对路径在词法层归一
    // `.`/`..` 后判定（相对路径需要 cwd，这里无法解析，仍按原文判定）。
    const lexicalPath = cleanPath.startsWith('/')
      ? normalizeAbsolutePath(cleanPath)
      : cleanPath
    if (isDangerousRemovalPath(lexicalPath, homeDir)) {
      return cleanPath
    }
  }
  return null
}

/** 词法归一绝对路径：折叠重复斜杠、`.` 与 `..`（不碰文件系统，不解析符号链接）。 */
function normalizeAbsolutePath(path: string): string {
  const stack: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return `/${stack.join('/')}`
}
