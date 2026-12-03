/**
 * Bash 内容规则匹配，对齐 CLI（`cli/src/tools/BashTool/bashPermissions.ts`）。
 *
 * 前缀/通配规则按子命令检查，不能由第一段的匹配放行整串；整行 exact 授权
 * 保留独立处理。本模块仅对齐内容规则匹配，不代表完整 CLI 权限流程等价：
 *
 *  - allow：每个子命令都必须被某条 allow 规则放行（prefix 与 wildcard 规则
 *    不会看到未拆分的复合命令）；没命中规则的只读子命令可兜底放行，但至少
 *    要有一个子命令命中规则（见 isReadOnlyFallbackSegment）。
 *    拆分器看不穿的结构（$(...)、反引号、子 shell、
 *    单个 `&`）按失败即拒绝处理——不匹配，交给宿主的风险策略/审批决定。
 *  - deny / ask：任一子命令命中即生效。候选还会剥离安全包装（timeout/nice/
 *    nohup 等）与全部前置环境变量，迭代到不动点，因此 `FOO=1 rm x`、
 *    `timeout 5 rm x` 躲不过 `Bash(rm:*)`。引号字面量不作为内部命令；
 *    `$(...)`、反引号等实际执行位置仍检查内部候选。
 *  - allow 还要求：不含多个 cd、cd 与 git 不同现，且每个子命令通过
 *    checkBashCommandSafety（CLI 在规则放行后同样复查）。
 *  - 普通命令列表超过 50 段时不匹配（包括整行 exact）；管道各段分别限流。
 *  - `xargs <prefix>` 可匹配 `<prefix>` 规则（仅限不带参数的 xargs）。
 *  - allow 不放行危险删除（`rm -rf /`、`~`、`/usr`、`*`、`/*` 等），对齐 CLI
 *    checkDangerousRemovalPaths；deny/ask 不受影响。
 *
 * 普通重定向不匹配前缀/通配 allow；基于 cwd、额外目录及真实路径的文件授权
 * 不属于本模块。未命中规则时仍交由现有权限模式和风险策略决定。
 */

import type { PermissionRule } from './types.js'
import { dangerousRemovalTarget, isGitInternalPath } from './bashPaths.js'
import { isBashCommandReadOnly } from './bashReadOnly.js'
import { checkBashCommandSafety } from './bashSecurity.js'
import { extractQuotedContent, splitShellSegmentsWithOperators, stripCommentLines, tokenizeShellWords } from './shellLex.js'
import {
  matchWildcardPattern,
  parseShellPermissionRule,
} from './shellRuleMatching.js'

/**
 * 不能执行代码、也不能加载库的环境变量白名单，照搬 CLI 的 SAFE_ENV_VARS。
 * 安全：禁止加入 PATH、LD_*、DYLD_*、PYTHONPATH、NODE_PATH、NODE_OPTIONS、
 * GOFLAGS、RUSTFLAGS、HOME、TMPDIR、SHELL、BASH_ENV。
 */
export const SAFE_ENV_VARS = new Set([
  'GOEXPERIMENT', 'GOOS', 'GOARCH', 'CGO_ENABLED', 'GO111MODULE',
  'RUST_BACKTRACE', 'RUST_LOG',
  'NODE_ENV',
  'PYTHONUNBUFFERED', 'PYTHONDONTWRITEBYTECODE',
  'PYTEST_DISABLE_PLUGIN_AUTOLOAD', 'PYTEST_DEBUG',
  'ANTHROPIC_API_KEY',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_TIME', 'CHARSET',
  'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'TZ',
  'LS_COLORS', 'LSCOLORS', 'GREP_COLOR', 'GREP_COLORS', 'GCC_COLORS',
  'TIME_STYLE', 'BLOCK_SIZE', 'BLOCKSIZE',
])

/**
 * 仅在 USER_TYPE === 'ant' 时启用的内部环境变量白名单（照搬 CLI ANT_ONLY_SAFE_ENV_VARS）。
 */
export const ANT_ONLY_SAFE_ENV_VARS = new Set([
  'KUBECONFIG',
  'DOCKER_HOST',
  'AWS_PROFILE',
  'CLOUDSDK_CORE_PROJECT',
  'CLUSTER',
  'COO_CLUSTER',
  'COO_CLUSTER_NAME',
  'COO_NAMESPACE',
  'COO_LAUNCH_YAML_DRY_RUN',
  'SKIP_NODE_VERSION_CHECK',
  'EXPECTTEST_ACCEPT',
  'CI',
  'GIT_LFS_SKIP_SMUDGE',
  'CUDA_VISIBLE_DEVICES',
  'JAX_PLATFORMS',
  'COLUMNS',
  'TMUX',
  'POSTGRESQL_VERSION',
  'FIRESTORE_EMULATOR_HOST',
  'HARNESS_QUIET',
  'TEST_CROSSCHECK_LISTS_MATCH_UPDATE',
  'DBT_PER_DEVELOPER_ENVIRONMENTS',
  'STATSIG_FORD_DB_CHECKS',
  'ANT_ENVIRONMENT',
  'ANT_SERVICE',
  'MONOREPO_ROOT_DIR',
  'PYENV_VERSION',
  'PGPASSWORD',
  'GH_TOKEN',
  'GROWTHBOOK_API_KEY',
])

// 安全：用 [ \t] 而非 \s——\s 会匹配换行，而换行是命令分隔符。
const SAFE_WRAPPER_PATTERNS: readonly RegExp[] = [
  /^timeout[ \t]+(?:(?:--(?:foreground|preserve-status|verbose)|--(?:kill-after|signal)=[A-Za-z0-9_.+-]+|--(?:kill-after|signal)[ \t]+[A-Za-z0-9_.+-]+|-v|-[ks][ \t]+[A-Za-z0-9_.+-]+|-[ks][A-Za-z0-9_.+-]+)[ \t]+)*(?:--[ \t]+)?\d+(?:\.\d+)?[smhd]?[ \t]+/,
  /^time[ \t]+(?:--[ \t]+)?/,
  /^nice(?:[ \t]+-n[ \t]+-?\d+|[ \t]+-\d+)?[ \t]+(?:--[ \t]+)?/,
  /^stdbuf(?:[ \t]+-[ioe][LN0-9]+)+[ \t]+(?:--[ \t]+)?/,
  /^nohup[ \t]+(?:--[ \t]+)?/,
]

const SAFE_ENV_VAR_PATTERN = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z0-9_./:-]+)[ \t]+/

/** 对齐 CLI MAX_SUBCOMMANDS_FOR_SECURITY_CHECK：子命令超过此数不再逐个检查，allow 不放行。 */
export const MAX_SUBCOMMANDS_FOR_SECURITY_CHECK = 50

/** 先剥离白名单内的前置环境变量，再剥离安全包装（对应 CLI stripSafeWrappers）。 */
export function stripSafeWrappers(command: string): string {
  let stripped = command
  let previous = ''
  const isAntUser =
    typeof process !== 'undefined' && process.env?.USER_TYPE === 'ant'

  // 阶段 1：前置的安全环境变量与整行注释。
  while (stripped !== previous) {
    previous = stripped
    stripped = stripCommentLines(stripped)
    const m = stripped.match(SAFE_ENV_VAR_PATTERN)
    if (m) {
      const varName = m[1]!
      if (
        SAFE_ENV_VARS.has(varName) ||
        (isAntUser && ANT_ONLY_SAFE_ENV_VARS.has(varName))
      ) {
        stripped = stripped.replace(SAFE_ENV_VAR_PATTERN, '')
      }
    }
  }

  // 阶段 2：只剥包装。包装命令之后的 VAR=val 是被包装的命令本身（execvp），
  // 不能在此剥离（HackerOne #3543050）。
  previous = ''
  while (stripped !== previous) {
    previous = stripped
    stripped = stripCommentLines(stripped)
    for (const pattern of SAFE_WRAPPER_PATTERNS) {
      stripped = stripped.replace(pattern, '')
    }
  }
  return stripped.trim()
}

const TIMEOUT_FLAG_VALUE_RE = /^[A-Za-z0-9_.+-]+$/

function skipTimeoutFlags(a: readonly string[]): number {
  let i = 1
  while (i < a.length) {
    const arg = a[i]!
    const next = a[i + 1]
    if (
      arg === '--foreground' ||
      arg === '--preserve-status' ||
      arg === '--verbose'
    )
      i++
    else if (/^--(?:kill-after|signal)=[A-Za-z0-9_.+-]+$/.test(arg)) i++
    else if (
      (arg === '--kill-after' || arg === '--signal') &&
      next &&
      TIMEOUT_FLAG_VALUE_RE.test(next)
    )
      i += 2
    else if (arg === '--') {
      i++
      break
    }
    else if (arg.startsWith('--')) return -1
    else if (arg === '-v') i++
    else if (
      (arg === '-k' || arg === '-s') &&
      next &&
      TIMEOUT_FLAG_VALUE_RE.test(next)
    )
      i += 2
    else if (/^-[ks][A-Za-z0-9_.+-]+$/.test(arg)) i++
    else if (arg.startsWith('-')) return -1
    else break
  }
  return i
}

/**
 * Argv 版的 stripSafeWrappers（移植自 cli/src/tools/BashTool/bashPermissions.ts）。
 */
export function stripWrappersFromArgv(argv: string[]): string[] {
  let a = argv
  for (;;) {
    if (a[0] === 'time' || a[0] === 'nohup') {
      a = a.slice(a[1] === '--' ? 2 : 1)
    } else if (a[0] === 'timeout') {
      const i = skipTimeoutFlags(a)
      if (i < 0 || !a[i] || !/^\d+(?:\.\d+)?[smhd]?$/.test(a[i]!)) return a
      a = a.slice(i + 1)
    } else if (
      a[0] === 'nice' &&
      a[1] === '-n' &&
      a[2] &&
      /^-?\d+$/.test(a[2])
    ) {
      a = a.slice(a[3] === '--' ? 4 : 3)
    } else {
      return a
    }
  }
}

/** 会导致加载不同二进制或动态库的环境变量前缀。 */
export const BINARY_HIJACK_VARS = /^(LD_|DYLD_|PATH$)/

// 比 SAFE_ENV_VAR_PATTERN 更宽的取值模式：只有真正的注入字符
// （$ ` ; | & ( ) < > \ 引号）才会结束取值。见 CLI stripAllLeadingEnvVars。
const ANY_ENV_VAR_PATTERN =
  /^([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)\+?=(?:'[^'\n\r]*'|"(?:\\.|[^"$`\\\n\r])*"|\\.|[^ \t\n\r$`;|&()<>\\\\'"])*[ \t]+/

/** 剥离全部前置环境变量赋值（仅用于 deny/ask 匹配及 excludedCommands 匹配）。 */
export function stripAllLeadingEnvVars(
  command: string,
  blocklist?: RegExp,
): string {
  let stripped = command
  let previous = ''
  while (stripped !== previous) {
    previous = stripped
    stripped = stripCommentLines(stripped)
    const m = stripped.match(ANY_ENV_VAR_PATTERN)
    if (!m) continue
    if (blocklist?.test(m[1]!)) break
    stripped = stripped.slice(m[0].length)
  }
  return stripped.trim()
}

/**
 * 移植 CLI `filterRulesByContentsMatchingInput` 的核心匹配逻辑：
 * 在给定候选命令（原文与剥离输出重定向后的命令）上剥离安全包装（以及可选的全部前置环境变量），
 * 按 `exact` 或 `prefix` 模式筛选匹配的规则。
 */
export function filterBashRuleEntriesByCommand<TRule>(
  command: string,
  commandWithoutRedirections: string,
  rules: ReadonlyMap<string, TRule>,
  matchMode: 'exact' | 'prefix',
  options: {
    stripAllEnvVars?: boolean
    skipCompoundCheck?: boolean
    isCompound?: (cmd: string) => boolean
  } = {},
): TRule[] {
  const {
    stripAllEnvVars = false,
    skipCompoundCheck = false,
    isCompound = cmd => splitShellSegmentsWithOperators(cmd).segments.length > 1,
  } = options

  const commandsForMatching =
    matchMode === 'exact'
      ? [command, commandWithoutRedirections]
      : [commandWithoutRedirections]

  const commandsToTry = commandsForMatching.flatMap(cmd => {
    const strippedCommand = stripSafeWrappers(cmd)
    return strippedCommand !== cmd ? [cmd, strippedCommand] : [cmd]
  })

  if (stripAllEnvVars) {
    const seen = new Set(commandsToTry)
    let startIdx = 0

    while (startIdx < commandsToTry.length) {
      const endIdx = commandsToTry.length
      for (let i = startIdx; i < endIdx; i++) {
        const cmd = commandsToTry[i]
        if (!cmd) continue
        const envStripped = stripAllLeadingEnvVars(cmd)
        if (!seen.has(envStripped)) {
          commandsToTry.push(envStripped)
          seen.add(envStripped)
        }
        const wrapperStripped = stripSafeWrappers(cmd)
        if (!seen.has(wrapperStripped)) {
          commandsToTry.push(wrapperStripped)
          seen.add(wrapperStripped)
        }
      }
      startIdx = endIdx
    }
  }

  const isCompoundCommand = new Map<string, boolean>()
  if (matchMode === 'prefix' && !skipCompoundCheck) {
    for (const cmd of commandsToTry) {
      if (!isCompoundCommand.has(cmd)) {
        isCompoundCommand.set(cmd, isCompound(cmd))
      }
    }
  }

  return Array.from(rules.entries())
    .filter(([ruleContent]) => {
      const bashRule = parseShellPermissionRule(ruleContent)

      return commandsToTry.some(cmdToMatch => {
        switch (bashRule.type) {
          case 'exact':
            return bashRule.command === cmdToMatch
          case 'prefix':
            switch (matchMode) {
              case 'exact':
                return bashRule.prefix === cmdToMatch
              case 'prefix': {
                if (isCompoundCommand.get(cmdToMatch)) {
                  return false
                }
                if (cmdToMatch === bashRule.prefix) {
                  return true
                }
                if (cmdToMatch.startsWith(bashRule.prefix + ' ')) {
                  return true
                }
                const xargsPrefix = 'xargs ' + bashRule.prefix
                if (cmdToMatch === xargsPrefix) {
                  return true
                }
                return cmdToMatch.startsWith(xargsPrefix + ' ')
              }
            }
            break
          case 'wildcard':
            if (matchMode === 'exact') {
              return false
            }
            if (isCompoundCommand.get(cmdToMatch)) {
              return false
            }
            return matchWildcardPattern(bashRule.pattern, cmdToMatch)
        }
      })
    })
    .map(([, rule]) => rule)
}

/**
 * 命令含有 `splitShellSegments` 看不穿的结构时返回 true：命令/进程替换、
 * 反引号、子 shell 括号，或单个 `&`（后台运算符）。allow 规则不得匹配这类命令。
 */
export function hasUnsplittableConstruct(command: string): boolean {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    const next = command[i + 1]
    if (quote === "'") {
      if (c === "'") quote = null
      continue
    }
    if (c === '\\') {
      i++
      continue
    }
    if (c === '`') return true
    if (c === '$' && next === '(') return true
    if (quote === '"') {
      if (c === '"') quote = null
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      continue
    }
    if (c === '(' || c === ')') return true
    if (c === '&') {
      if (next === '&') {
        i++
        continue
      }
      const prev = command[i - 1]
      // `>&`、`<&`、`|&`、`&>` 是重定向/管道写法，不是后台运行。
      if (prev === '>' || prev === '<' || prev === '|' || next === '>') continue
      return true
    }
  }
  return false
}

// 仅豁免安全输出重定向（需尾部边界，
// 否则 `> /dev/nullo` 会被前缀误放行）。`2>&1` 只认前导 fd 为 2 的写法。
const SAFE_REDIRECT_AT_OPERATOR: readonly RegExp[] = [
  /^>\s*\/dev\/null(?=\s|$)/,
]
const SAFE_STDERR_TO_STDOUT = /^>&\s*1(?=\s|$)/

/**
 * 引号外存在输入/输出重定向（`<`、`>`、`>>`、`<<`、`>&2`、`&>` 等）时返回 true，
 * 仅 `2>&1`、`>/dev/null` 视为安全；输入重定向已由 allow 前置检查统一拦截。
 *
 * 为什么 allow 必须拒绝：core 没有 CLI `checkPathConstraints` 那样的重定向
 * 目标校验，而规则 allow 在 evaluatePermission 里先于风险策略生效，
 * `Bash(python:*)` 若放行 `python a.py > /etc/passwd` 就会比 CLI 更宽松。
 * 这里按失败即拒绝处理：不匹配，交回宿主风险策略/审批。
 */
export function hasUnsafeRedirection(command: string): boolean {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (quote === "'") {
      if (c === "'") quote = null
      continue
    }
    if (c === '\\') {
      i++
      continue
    }
    if (quote === '"') {
      if (c === '"') quote = null
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      continue
    }
    if (c !== '<' && c !== '>') continue

    const tail = command.slice(i)
    if (c === '>' && command[i - 1] === '2' && SAFE_STDERR_TO_STDOUT.test(tail)) {
      i += tail.match(SAFE_STDERR_TO_STDOUT)![0].length - 1
      continue
    }
    const safe = SAFE_REDIRECT_AT_OPERATOR.map(re => tail.match(re)).find(Boolean)
    if (safe) {
      i += safe[0].length - 1
      continue
    }
    return true
  }
  return false
}

/** 迭代剥离安全包装与全部前置环境变量，直到不再变化。 */
function normalizeForIdentity(segment: string): string {
  let current = segment
  for (let i = 0; i < 10; i++) {
    const next = stripAllLeadingEnvVars(stripSafeWrappers(current))
    if (next === current) break
    current = next
  }
  return current
}

function firstWords(command: string): string[] {
  return tokenizeShellWords(command) ?? command.split(/\s+/).filter(Boolean)
}

/** 对应 CLI isNormalizedCdCommand：cd/pushd/popd，剥离包装与引号后判定。 */
export function isNormalizedCdSegment(segment: string): boolean {
  const first = firstWords(normalizeForIdentity(segment))[0]
  return first === 'cd' || first === 'pushd' || first === 'popd'
}

/**
 * 对应 CLI isNormalizedGitCommand：git 本身，或 `xargs ... git`（xargs 在当前
 * 目录跑 git，同样要参与 cd+git 检查）。比 CLI 多剥一层「任意前置环境变量」
 * （CLI 只剥安全白名单），`FOO=1 git status` 在这里也算 git，方向更严。
 */
export function isNormalizedGitSegment(segment: string): boolean {
  if (segment.startsWith('git ') || segment === 'git') return true
  const words = firstWords(normalizeForIdentity(segment))
  if (words[0] === 'git') return true
  return words[0] === 'xargs' && words.includes('git')
}

/**
 * 对应 CLI :2181-2225 与 bashCommandHelpers.ts:31-82：
 *  - 一条命令里出现多个 cd 要求审批；
 *  - cd 与 git 同现要求审批（防 `cd /evil && git status` 的裸仓库 fsmonitor
 *    攻击），管道两侧同样计入。
 * 返回 true 表示 allow 规则不得放行。
 */
function violatesCdRules(segments: readonly string[]): boolean {
  let cdCount = 0
  let hasGit = false
  for (const segment of segments) {
    if (isNormalizedCdSegment(segment)) cdCount++
    if (isNormalizedGitSegment(segment)) hasGit = true
  }
  return cdCount > 1 || (cdCount > 0 && hasGit)
}

/** 仅切执行位置的分隔符；命令替换内重新跟踪引号，保留原有内部 deny/ask 防护。 */
function splitForDenyAsk(command: string): string[] {
  const pieces: string[] = []
  const nesting: { close: ')' | '`'; quote: '"' | "'" | null; wordStart: boolean }[] = []
  let quote: '"' | "'" | null = null
  let wordStart = true
  let start = 0
  const cut = (at: number, length = 1) => {
    const piece = command.slice(start, at).trim()
    if (piece) pieces.push(piece)
    start = at + length
    wordStart = true
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    const next = command[i + 1]
    if (quote === "'") {
      if (c === "'") quote = null
      continue
    }
    if (c === '\\' && (quote === null || /["\\$`\n]/.test(next ?? ''))) {
      // 行延续删除反斜杠和 LF，不产生新词；转义空格也不是词边界。
      if (next !== '\n') wordStart = false
      i++
      continue
    }
    if (quote === null && wordStart && c === '#') {
      // 注释中的引号/替换不执行，也不能改变下一行的引用状态。
      const newline = command.indexOf('\n', i)
      if (newline < 0) break
      i = newline - 1
      continue
    }
    if (c === '`' && nesting.at(-1)?.close === '`' && quote === null) {
      cut(i)
      const previous = nesting.pop()!
      quote = previous.quote
      wordStart = previous.wordStart
      continue
    }
    if (c === '`' || (c === '$' && next === '(')) {
      const length = c === '$' ? 2 : 1
      cut(i, length)
      nesting.push({ close: c === '$' ? ')' : '`', quote, wordStart: false })
      quote = null
      i += length - 1
      continue
    }
    if (quote === '"') {
      if (c === '"') quote = null
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      wordStart = false
      continue
    }
    if (c === '(') {
      cut(i)
      nesting.push({ close: ')', quote, wordStart: true })
    } else if (c === ')') {
      cut(i)
      if (nesting.at(-1)?.close === ')') {
        const previous = nesting.pop()!
        quote = previous.quote
        wordStart = previous.wordStart
      }
    } else if (/[;|&\n\r]/.test(c)) {
      const length = (c === '|' || c === '&') && next === c ? 2 : 1
      cut(i, length)
      i += length - 1
    } else {
      wordStart = /[ \t]/.test(c)
    }
  }
  const tail = command.slice(start).trim()
  if (tail) pieces.push(tail)
  return pieces
}

function candidateMatchesRule(candidate: string, ruleContent: string): boolean {
  const rule = parseShellPermissionRule(ruleContent)
  switch (rule.type) {
    case 'exact':
      return candidate === rule.command.trim()
    case 'prefix': {
      const prefix = rule.prefix.trim()
      if (candidate === prefix || candidate.startsWith(`${prefix} `)) return true
      // `xargs <prefix>`——仅限不带参数的 xargs（带参数的 xargs 不匹配）。
      const xargs = `xargs ${prefix}`
      return candidate === xargs || candidate.startsWith(`${xargs} `)
    }
    case 'wildcard':
      return matchWildcardPattern(rule.pattern, candidate)
  }
}

/** 单个子命令的 allow 候选：原文 + 剥离安全包装后的结果。 */
function allowCandidates(segment: string): string[] {
  const stripped = stripSafeWrappers(segment)
  return stripped !== segment ? [segment, stripped] : [segment]
}

/** 单个子命令的 deny/ask 候选：两种剥离迭代到不动点。 */
function denyAskCandidates(segment: string): string[] {
  const candidates = [segment]
  const seen = new Set(candidates)
  for (let i = 0; i < candidates.length; i++) {
    const cmd = candidates[i]!
    for (const next of [stripAllLeadingEnvVars(cmd), stripSafeWrappers(cmd)]) {
      if (next.length > 0 && !seen.has(next)) {
        seen.add(next)
        candidates.push(next)
      }
    }
  }
  return candidates
}

function firstMatchingRule(
  candidates: readonly string[],
  rules: ReadonlyMap<string, PermissionRule>,
): PermissionRule | null {
  for (const [content, rule] of rules) {
    if (candidates.some(c => candidateMatchesRule(c, content))) return rule
  }
  return null
}

/** 去掉末尾的 ` 2>&1`，与 isBashCommandReadOnly 的处理一致。 */
function stripTrailingStderrMerge(segment: string): string {
  const trimmed = segment.trim()
  return trimmed.endsWith(' 2>&1') ? trimmed.slice(0, -5).trim() : trimmed
}

function segmentWords(segment: string): string[] {
  return tokenizeShellWords(stripTrailingStderrMerge(segment)) ?? segment.split(/\s+/).filter(Boolean)
}

/**
 * 参数可能指向工作区外时返回 true：绝对路径、`~`、盘符、反斜杠、`..` 路径段，
 * 以及带 `/`、`\`、`~` 的 flag（`--file=/etc/x`、`-f/etc/x`）。
 * core 在这里拿不到 cwd，不能像 CLI 那样判断路径是否在工作区内，所以只要
 * 可能越界就不兜底。代价是工作区内的绝对路径也要审批，不会更宽松。
 */
function hasPathOutsideWorkspace(words: readonly string[]): boolean {
  return words.slice(1).some(word => {
    if (word.startsWith('-')) return /[/\\~]/.test(word)
    return (
      word.startsWith('/') ||
      word.startsWith('~') ||
      /^[A-Za-z]:/.test(word) ||
      word.includes('\\') ||
      word.split('/').includes('..')
    )
  })
}

/**
 * 对齐 CLI bashToolCheckPermission 第 7 步：子命令没有命中 allow 规则时，
 * 只读命令仍会自动放行（`npm test 2>&1 | tail -20` 在只有
 * `Bash(npm test:*)` 时 CLI 直接放行，已用 CLI 真实入口核实）。
 *
 * CLI 第 3 步还会校验路径是否在工作区内，core 做不到，因此这里更保守：
 *  - 子命令必须通过 isBashCommandReadOnly，且能被安全分词；
 *  - 参数不能指向工作区外（见 hasPathOutsideWorkspace）；
 *  - 整条命令含 cd/pushd/popd 时不兜底：cd 之后的相对路径无法判断位置；
 *  - git 子命令兜底时，整条命令不能涉及 git 内部路径（HEAD、hooks/ 等），
 *    防止「先写 hooks 再跑 git」。
 * deny/ask 规则在 matcher 中先于 allow 判定，兜底不会越过它们。
 */
function isReadOnlyFallbackSegment(segment: string, allSegments: readonly string[]): boolean {
  if (!isBashCommandReadOnly(segment)) return false
  if (tokenizeShellWords(stripTrailingStderrMerge(segment)) === null) return false
  if (hasPathOutsideWorkspace(segmentWords(segment))) return false
  if (allSegments.some(isNormalizedCdSegment)) return false
  if (
    isNormalizedGitSegment(segment) &&
    allSegments.some(s => segmentWords(s).slice(1).some(isGitInternalPath))
  ) {
    return false
  }
  return true
}

/**
 * 用某一类行为（allow/deny/ask）的内容规则匹配 Bash 命令。
 * 返回起决定作用的规则；该行为不适用时返回 null。
 */
export function matchBashContentRule(
  command: string,
  rules: ReadonlyMap<string, PermissionRule>,
  behavior: 'allow' | 'deny' | 'ask',
): PermissionRule | null {
  const whole = command.trim()
  if (whole.length === 0) return null

  if (behavior === 'allow') {
    const split = splitShellSegmentsWithOperators(whole)
    const segments = split.segments
      .map(s => s.trim())
      .filter(s => s.length > 0 && !s.startsWith('#'))
    const hasPipe = split.operators.includes('|')

    // CLI 先处理管道，再对各管道段中的普通命令列表限流；exact 不能绕过上限。
    let count = 0
    for (let i = 0; i < split.segments.length; i++) {
      const segment = split.segments[i]!.trim()
      if (segment && !segment.startsWith('#')) count++
      if (count > MAX_SUBCOMMANDS_FOR_SECURITY_CHECK) return null
      if (split.operators[i] === '|') count = 0
    }

    // cd 相关检查在 exact 规则之前：CLI 中它们先于「exact 放行」返回 ask
    // （bashPermissions.ts:2181-2225），即便整行有 exact allow 规则也一样。
    if (violatesCdRules(segments)) return null

    // 输入重定向：CLI 的 validateRedirections 对任何引号外的 `<` 都要求审批
    // （bashSecurity.ts:875），包括 `</dev/null`、`<<EOF`、`<(...)`，且先于规则放行，
    // exact 规则与 Read 规则都不能豁免（已用 CLI 真实函数核实）。
    // 直接检查原始命令，不能仅依赖拆分后的候选。
    if (extractQuotedContent(command).fullyUnquoted.includes('<')) return null

    // 危险删除（`rm -rf /`、`~`、`/usr`、`*`、`/*` 等）任何 allow 规则都不能放行，
    // 对齐 CLI checkDangerousRemovalPaths（pathValidation.ts:70、:733）：该检查
    // 在路径约束阶段、规则放行与 exact 放行之前，且不给"保存规则"的建议。
    // 逐段并带上剥离安全包装后的形态（`timeout 5 rm -rf /`、`nice rm -rf /`）。
    // 与 CLI 一致，`sudo`/`env`/`xargs`/`/bin/rm` 等 CLI 不识别的包装不在此列。
    if (segments.some(segment => allowCandidates(segment).some(c => dangerousRemovalTarget(c) !== null))) {
      return null
    }

    // 普通命令列表保留整行 exact；真实管道必须逐段获准，不能继承整行授权。
    if (!hasPipe) {
      for (const [content, rule] of rules) {
        const parsed = parseShellPermissionRule(content)
        if (parsed.type === 'exact' && parsed.command.trim() === whole) return rule
      }
    }
    if (hasUnsplittableConstruct(command)) return null
    if (hasUnsafeRedirection(command)) return null
    if (segments.length === 0) return null

    // 对齐 CLI checkCommandAndSuggestRules（:1217-1239）：每个子命令在规则
    // 放行之后还要过注入/危险模式检查（`\ `、`${IFS}`、`{a,b}`、Unicode 空白等）。
    // CLI 发布版未启用 tree-sitter（构建只传 BUILTIN_EXPLORE_PLAN_AGENTS 等
    // feature），该检查在发布版中必跑。
    // 整行与逐段都要检查：trim/拆分会吞掉首尾的 Unicode 空白等字符，只查
    // 子命令会漏（差分测试发现 `echo \u00a0` 逐段安全、整行不安全）。
    // 当前拆分器不解析注释；带注释的多行原文仍走原安全检查，不扩大 LF 豁免。
    const hasComment = extractQuotedContent(command).fullyUnquoted.includes('#')
    if (!checkBashCommandSafety(command, { allowCommandSeparatingNewlines: !hasPipe && !hasComment }).safe) return null
    if (segments.some(s => !checkBashCommandSafety(s).safe)) return null

    // 没有 allow 规则命中的子命令，可以按只读命令兜底放行（见
    // isReadOnlyFallbackSegment）。至少要有一个子命令命中规则；全部是只读
    // 命令时返回 null，交给风险策略处理。
    let firstRule: PermissionRule | null = null
    for (const segment of segments) {
      const rule = firstMatchingRule(allowCandidates(segment), rules)
      if (rule) {
        firstRule ??= rule
        continue
      }
      if (isReadOnlyFallbackSegment(segment, segments)) continue
      return null // 子命令既没有命中规则，也不是只读命令：整条 allow 作废
    }
    return firstRule
  }

  // deny / ask：任一子命令（或整行）命中即可。
  const pieces = [whole, ...splitForDenyAsk(whole)]
  for (const piece of pieces) {
    const rule = firstMatchingRule(denyAskCandidates(piece), rules)
    if (rule) return rule
  }
  return null
}
