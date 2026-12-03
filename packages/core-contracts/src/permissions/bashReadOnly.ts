/**
 * Bash 只读命令判定 —— 命令/参数组合清单。
 *
 * 移植自 CLI（纯字符串/词法路线，不依赖 tree-sitter AST）：
 * - cli/src/tools/BashTool/readOnlyValidation.ts：COMMAND_ALLOWLIST、
 *   READONLY_COMMANDS / READONLY_COMMAND_REGEXES、containsUnquotedExpansion、
 *   git 守卫（-c / --exec-path / --config-env / ls-remote URL）
 * - cli/src/utils/shell/readOnlyCommandValidation.ts：GIT_/RIPGREP_/PYRIGHT_/
 *   DOCKER_READ_ONLY_COMMANDS、validateFlags、FlagArgType
 *
 * 已知的刻意差异（均 fail closed，即 agent-core 更保守）：
 * - sed 不在清单中：CLI 的 sed 只读判定依赖 sedEditParser/sedValidation
 *   （一个 sed 脚本解析器，接近 AST 路线），未移植 → sed 永不判只读。
 * - gh/aki 等 ant-only 命令（USER_TYPE==='ant' 门控、有网络访问）未移植。
 * - 分词用本地保守分词器（shellLex.tokenizeShellWords），凡 shell-quote 能
 *   解析但语义有歧义的输入（单引号内反斜杠等）直接判非只读。
 */

import {
  containsVulnerableUncPath,
  type PathPlatform,
} from './bashPaths.js'
import { tokenizeShellWords } from './shellLex.js'

// ---------------------------------------------------------------------------
// Flag 校验（移植 cli/src/utils/shell/readOnlyCommandValidation.ts）
// ---------------------------------------------------------------------------

export type FlagArgType =
  | 'none'
  | 'number'
  | 'string'
  | 'char'
  | '{}'
  | 'EOF'

export type ReadOnlyCommandConfig = {
  safeFlags: Record<string, FlagArgType>
  regex?: RegExp
  /** 返回 true 表示危险。args 是命令名之后的 token 列表。 */
  additionalCommandIsDangerousCallback?: (
    rawCommand: string,
    args: string[],
  ) => boolean
  /** false 表示该工具不尊重 POSIX `--`。默认 true。 */
  respectsDoubleDash?: boolean
}

export function validateFlagArgument(
  value: string,
  argType: FlagArgType,
): boolean {
  switch (argType) {
    case 'none':
      return false
    case 'number':
      return /^\d+$/.test(value)
    case 'string':
      return true
    case 'char':
      return value.length === 1
    case '{}':
      return value === '{}'
    case 'EOF':
      return value === 'EOF'
    default:
      return false
  }
}

const FLAG_PATTERN = /^-[a-zA-Z0-9_-]/

/**
 * 移植 validateFlags（保留全部 parser-differential 修复）：
 * - `--flag=`（空 inline 值）不得转而消费下一个 token（GNU getopt 语义差异）
 * - 组合短 flag（-nr）中任一成员需要参数即整组拒绝（GNU 会把下一个 argv
 *   当作参数消费，本校验器无法建模）
 * - 'none' 类型 flag 带 `=` 值即拒绝
 * - git 的 -<number> 简写、grep/rg 的 -A20 附着数字、git --sort 的 - 前缀值
 * - xargs 目标命令：发现目标后即停止 flag 校验（目标须在安全清单中）
 */
export function validateFlags(
  tokens: string[],
  startIndex: number,
  config: ReadOnlyCommandConfig,
  options?: {
    commandName?: string
    rawCommand?: string
    xargsTargetCommands?: string[]
  },
): boolean {
  let i = startIndex

  while (i < tokens.length) {
    let token = tokens[i]
    if (!token) {
      i++
      continue
    }

    // xargs：找到目标命令后停止校验（目标本身必须无任何危险 flag）
    if (
      options?.xargsTargetCommands &&
      options.commandName === 'xargs' &&
      (!token.startsWith('-') || token === '--')
    ) {
      if (token === '--' && i + 1 < tokens.length) {
        i++
        token = tokens[i]
      }
      if (token && options.xargsTargetCommands.includes(token)) {
        break
      }
      return false
    }

    if (token === '--') {
      if (config.respectsDoubleDash !== false) {
        i++
        break
      }
      i++
      continue
    }

    if (token.startsWith('-') && token.length > 1 && FLAG_PATTERN.test(token)) {
      // --flag=value：是否含 = 与值是否非空要分开判断（-E= 的 GNU 差异）
      const hasEquals = token.includes('=')
      const [flag, ...valueParts] = token.split('=')
      const inlineValue = valueParts.join('=')

      if (!flag) {
        return false
      }

      const flagArgType = config.safeFlags[flag]

      if (!flagArgType) {
        // git 的 -<number> 简写（= -n <number>）
        if (options?.commandName === 'git' && flag.match(/^-\d+$/)) {
          i++
          continue
        }

        // grep/rg 的附着数字参数（-A20、-B10）
        if (
          (options?.commandName === 'grep' || options?.commandName === 'rg') &&
          flag.startsWith('-') &&
          !flag.startsWith('--') &&
          flag.length > 2
        ) {
          const potentialFlag = flag.substring(0, 2)
          const potentialValue = flag.substring(2)
          if (config.safeFlags[potentialFlag] && /^\d+$/.test(potentialValue)) {
            const attachedType = config.safeFlags[potentialFlag]
            if (attachedType === 'number' || attachedType === 'string') {
              if (validateFlagArgument(potentialValue, attachedType)) {
                i++
                continue
              }
              return false
            }
          }
        }

        // 组合单字母 flag（-nr）：任一成员需要参数即整组拒绝
        if (flag.startsWith('-') && !flag.startsWith('--') && flag.length > 2) {
          for (let j = 1; j < flag.length; j++) {
            const singleFlag = '-' + flag[j]
            const flagType = config.safeFlags[singleFlag]
            if (!flagType) {
              return false
            }
            if (flagType !== 'none') {
              return false
            }
          }
          i++
          continue
        }
        return false
      }

      if (flagArgType === 'none') {
        if (hasEquals) {
          return false
        }
        i++
      } else {
        let argValue: string
        if (hasEquals) {
          argValue = inlineValue
          i++
        } else {
          if (
            i + 1 >= tokens.length ||
            (tokens[i + 1] &&
              tokens[i + 1]!.startsWith('-') &&
              tokens[i + 1]!.length > 1 &&
              FLAG_PATTERN.test(tokens[i + 1]!))
          ) {
            return false // 缺少必需参数
          }
          argValue = tokens[i + 1] || ''
          i += 2
        }

        // string 参数不得以 - 开头（类型混淆注入）；git --sort 的反向排序例外
        if (flagArgType === 'string' && argValue.startsWith('-')) {
          if (
            flag === '--sort' &&
            options?.commandName === 'git' &&
            argValue.match(/^-[a-zA-Z]/)
          ) {
            // 形如 -refname 的反向排序键，放行
          } else {
            return false
          }
        }

        if (!validateFlagArgument(argValue, flagArgType)) {
          return false
        }
      }
    } else {
      // 非 flag 参数（revision、文件路径等）放行
      i++
    }
  }

  return true
}

// ---------------------------------------------------------------------------
// 共享 git flag 组（移植 cli readOnlyCommandValidation.ts）
// ---------------------------------------------------------------------------

const GIT_REF_SELECTION_FLAGS: Record<string, FlagArgType> = {
  '--all': 'none',
  '--branches': 'none',
  '--tags': 'none',
  '--remotes': 'none',
}

const GIT_DATE_FILTER_FLAGS: Record<string, FlagArgType> = {
  '--since': 'string',
  '--after': 'string',
  '--until': 'string',
  '--before': 'string',
}

const GIT_LOG_DISPLAY_FLAGS: Record<string, FlagArgType> = {
  '--oneline': 'none',
  '--graph': 'none',
  '--decorate': 'none',
  '--no-decorate': 'none',
  '--date': 'string',
  '--relative-date': 'none',
}

const GIT_COUNT_FLAGS: Record<string, FlagArgType> = {
  '--max-count': 'number',
  '-n': 'number',
}

const GIT_STAT_FLAGS: Record<string, FlagArgType> = {
  '--stat': 'none',
  '--numstat': 'none',
  '--shortstat': 'none',
  '--name-only': 'none',
  '--name-status': 'none',
}

const GIT_COLOR_FLAGS: Record<string, FlagArgType> = {
  '--color': 'none',
  '--no-color': 'none',
}

const GIT_PATCH_FLAGS: Record<string, FlagArgType> = {
  '--patch': 'none',
  '-p': 'none',
  '--no-patch': 'none',
  '--no-ext-diff': 'none',
  '-s': 'none',
}

const GIT_AUTHOR_FILTER_FLAGS: Record<string, FlagArgType> = {
  '--author': 'string',
  '--committer': 'string',
  '--grep': 'string',
}

/**
 * 移植 GIT_READ_ONLY_COMMANDS：git 只读子命令及安全 flag 清单。
 * 安全要点（CLI 注释的浓缩）：
 * - git diff 的 -S/-G/-O 是必需参数（'string'），否则 `git diff -S --
 *   --output=...` 会因参数消费差异绕过校验写出任意文件
 * - git tag/branch 的回调拒绝位置参数（`git tag foo` 会创建 ref = 写）
 * - git reflog 的回调拒绝 expire/delete/exists 子命令（写 .git/logs）
 * - git ls-remote 的 --server-option/-o 刻意排除（协议 v2 网络写原语）
 * - git cat-file 的 --batch（不带 --check）刻意排除（可从 stdin 读任意对象）
 */
export const GIT_READ_ONLY_COMMANDS: Record<string, ReadOnlyCommandConfig> = {
  'git diff': {
    safeFlags: {
      ...GIT_STAT_FLAGS,
      ...GIT_COLOR_FLAGS,
      '--dirstat': 'none',
      '--summary': 'none',
      '--patch-with-stat': 'none',
      '--word-diff': 'none',
      '--word-diff-regex': 'string',
      '--color-words': 'none',
      '--no-renames': 'none',
      '--no-ext-diff': 'none',
      '--check': 'none',
      '--ws-error-highlight': 'string',
      '--full-index': 'none',
      '--binary': 'none',
      '--abbrev': 'number',
      '--break-rewrites': 'none',
      '--find-renames': 'none',
      '--find-copies': 'none',
      '--find-copies-harder': 'none',
      '--irreversible-delete': 'none',
      '--diff-algorithm': 'string',
      '--histogram': 'none',
      '--patience': 'none',
      '--minimal': 'none',
      '--ignore-space-at-eol': 'none',
      '--ignore-space-change': 'none',
      '--ignore-all-space': 'none',
      '--ignore-blank-lines': 'none',
      '--inter-hunk-context': 'number',
      '--function-context': 'none',
      '--exit-code': 'none',
      '--quiet': 'none',
      '--cached': 'none',
      '--staged': 'none',
      '--pickaxe-regex': 'none',
      '--pickaxe-all': 'none',
      '--no-index': 'none',
      '--relative': 'string',
      '--diff-filter': 'string',
      '-p': 'none',
      '-u': 'none',
      '-s': 'none',
      '-M': 'none',
      '-C': 'none',
      '-B': 'none',
      '-D': 'none',
      '-l': 'none',
      '-S': 'string',
      '-G': 'string',
      '-O': 'string',
      '-R': 'none',
    },
  },
  'git log': {
    safeFlags: {
      ...GIT_LOG_DISPLAY_FLAGS,
      ...GIT_REF_SELECTION_FLAGS,
      ...GIT_DATE_FILTER_FLAGS,
      ...GIT_COUNT_FLAGS,
      ...GIT_STAT_FLAGS,
      ...GIT_COLOR_FLAGS,
      ...GIT_PATCH_FLAGS,
      ...GIT_AUTHOR_FILTER_FLAGS,
      '--abbrev-commit': 'none',
      '--full-history': 'none',
      '--dense': 'none',
      '--sparse': 'none',
      '--simplify-merges': 'none',
      '--ancestry-path': 'none',
      '--source': 'none',
      '--first-parent': 'none',
      '--merges': 'none',
      '--no-merges': 'none',
      '--reverse': 'none',
      '--walk-reflogs': 'none',
      '--skip': 'number',
      '--max-age': 'number',
      '--min-age': 'number',
      '--no-min-parents': 'none',
      '--no-max-parents': 'none',
      '--follow': 'none',
      '--no-walk': 'none',
      '--left-right': 'none',
      '--cherry-mark': 'none',
      '--cherry-pick': 'none',
      '--boundary': 'none',
      '--topo-order': 'none',
      '--date-order': 'none',
      '--author-date-order': 'none',
      '--pretty': 'string',
      '--format': 'string',
      '--diff-filter': 'string',
      '-S': 'string',
      '-G': 'string',
      '--pickaxe-regex': 'none',
      '--pickaxe-all': 'none',
    },
  },
  'git show': {
    safeFlags: {
      ...GIT_LOG_DISPLAY_FLAGS,
      ...GIT_STAT_FLAGS,
      ...GIT_COLOR_FLAGS,
      ...GIT_PATCH_FLAGS,
      '--abbrev-commit': 'none',
      '--word-diff': 'none',
      '--word-diff-regex': 'string',
      '--color-words': 'none',
      '--pretty': 'string',
      '--format': 'string',
      '--first-parent': 'none',
      '--raw': 'none',
      '--diff-filter': 'string',
      '-m': 'none',
      '--quiet': 'none',
    },
  },
  'git shortlog': {
    safeFlags: {
      ...GIT_REF_SELECTION_FLAGS,
      ...GIT_DATE_FILTER_FLAGS,
      '-s': 'none',
      '--summary': 'none',
      '-n': 'none',
      '--numbered': 'none',
      '-e': 'none',
      '--email': 'none',
      '-c': 'none',
      '--committer': 'none',
      '--group': 'string',
      '--format': 'string',
      '--no-merges': 'none',
      '--author': 'string',
    },
  },
  'git reflog': {
    safeFlags: {
      ...GIT_LOG_DISPLAY_FLAGS,
      ...GIT_REF_SELECTION_FLAGS,
      ...GIT_DATE_FILTER_FLAGS,
      ...GIT_COUNT_FLAGS,
      ...GIT_AUTHOR_FILTER_FLAGS,
    },
    // 拒绝 expire/delete/exists 子命令（写 .git/logs/**）
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      const DANGEROUS_SUBCOMMANDS = new Set(['expire', 'delete', 'exists'])
      for (const token of args) {
        if (!token || token.startsWith('-')) continue
        if (DANGEROUS_SUBCOMMANDS.has(token)) {
          return true
        }
        return false
      }
      return false
    },
  },
  'git stash list': {
    safeFlags: {
      ...GIT_LOG_DISPLAY_FLAGS,
      ...GIT_REF_SELECTION_FLAGS,
      ...GIT_COUNT_FLAGS,
    },
  },
  'git ls-remote': {
    safeFlags: {
      '--branches': 'none',
      '-b': 'none',
      '--tags': 'none',
      '-t': 'none',
      '--heads': 'none',
      '-h': 'none',
      '--refs': 'none',
      '--quiet': 'none',
      '-q': 'none',
      '--exit-code': 'none',
      '--get-url': 'none',
      '--symref': 'none',
      '--sort': 'string',
      // --server-option/-o 刻意排除：向远端发送任意字符串 = 网络写原语
    },
  },
  'git status': {
    safeFlags: {
      '--short': 'none',
      '-s': 'none',
      '--branch': 'none',
      '-b': 'none',
      '--porcelain': 'none',
      '--long': 'none',
      '--verbose': 'none',
      '-v': 'none',
      '--untracked-files': 'string',
      '-u': 'string',
      '--ignored': 'none',
      '--ignore-submodules': 'string',
      '--column': 'none',
      '--no-column': 'none',
      '--ahead-behind': 'none',
      '--no-ahead-behind': 'none',
      '--renames': 'none',
      '--no-renames': 'none',
      '--find-renames': 'string',
      '-M': 'string',
    },
  },
  'git blame': {
    safeFlags: {
      ...GIT_COLOR_FLAGS,
      '-L': 'string',
      '--porcelain': 'none',
      '-p': 'none',
      '--line-porcelain': 'none',
      '--incremental': 'none',
      '--root': 'none',
      '--show-stats': 'none',
      '--show-name': 'none',
      '--show-number': 'none',
      '-n': 'none',
      '--show-email': 'none',
      '-e': 'none',
      '-f': 'none',
      '--date': 'string',
      '-w': 'none',
      '--ignore-rev': 'string',
      '--ignore-revs-file': 'string',
      '-M': 'none',
      '-C': 'none',
      '--score-debug': 'none',
      '--abbrev': 'number',
      '-s': 'none',
      '-l': 'none',
      '-t': 'none',
    },
  },
  'git ls-files': {
    safeFlags: {
      '--cached': 'none',
      '-c': 'none',
      '--deleted': 'none',
      '-d': 'none',
      '--modified': 'none',
      '-m': 'none',
      '--others': 'none',
      '-o': 'none',
      '--ignored': 'none',
      '-i': 'none',
      '--stage': 'none',
      '-s': 'none',
      '--killed': 'none',
      '-k': 'none',
      '--unmerged': 'none',
      '-u': 'none',
      '--directory': 'none',
      '--no-empty-directory': 'none',
      '--eol': 'none',
      '--full-name': 'none',
      '--abbrev': 'number',
      '--debug': 'none',
      '-z': 'none',
      '-t': 'none',
      '-v': 'none',
      '-f': 'none',
      '--exclude': 'string',
      '-x': 'string',
      '--exclude-from': 'string',
      '-X': 'string',
      '--exclude-per-directory': 'string',
      '--exclude-standard': 'none',
      '--error-unmatch': 'none',
      '--recurse-submodules': 'none',
    },
  },
  'git config --get': {
    safeFlags: {
      '--local': 'none',
      '--global': 'none',
      '--system': 'none',
      '--worktree': 'none',
      '--default': 'string',
      '--type': 'string',
      '--bool': 'none',
      '--int': 'none',
      '--bool-or-int': 'none',
      '--path': 'none',
      '--expiry-date': 'none',
      '-z': 'none',
      '--null': 'none',
      '--name-only': 'none',
      '--show-origin': 'none',
      '--show-scope': 'none',
    },
  },
  // 注意：'git remote show' 必须在 'git remote' 之前（先匹配长前缀）
  'git remote show': {
    safeFlags: {
      '-n': 'none',
    },
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      const positional = args.filter(a => a !== '-n')
      if (positional.length !== 1) return true
      return !/^[a-zA-Z0-9_-]+$/.test(positional[0]!)
    },
  },
  'git remote': {
    safeFlags: {
      '-v': 'none',
      '--verbose': 'none',
    },
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      return args.some(a => a !== '-v' && a !== '--verbose')
    },
  },
  'git merge-base': {
    safeFlags: {
      '--is-ancestor': 'none',
      '--fork-point': 'none',
      '--octopus': 'none',
      '--independent': 'none',
      '--all': 'none',
    },
  },
  'git rev-parse': {
    safeFlags: {
      '--verify': 'none',
      '--short': 'string',
      '--abbrev-ref': 'none',
      '--symbolic': 'none',
      '--symbolic-full-name': 'none',
      '--show-toplevel': 'none',
      '--show-cdup': 'none',
      '--show-prefix': 'none',
      '--git-dir': 'none',
      '--git-common-dir': 'none',
      '--absolute-git-dir': 'none',
      '--show-superproject-working-tree': 'none',
      '--is-inside-work-tree': 'none',
      '--is-inside-git-dir': 'none',
      '--is-bare-repository': 'none',
      '--is-shallow-repository': 'none',
      '--is-shallow-update': 'none',
      '--path-prefix': 'none',
    },
  },
  'git rev-list': {
    safeFlags: {
      ...GIT_REF_SELECTION_FLAGS,
      ...GIT_DATE_FILTER_FLAGS,
      ...GIT_COUNT_FLAGS,
      ...GIT_AUTHOR_FILTER_FLAGS,
      '--count': 'none',
      '--reverse': 'none',
      '--first-parent': 'none',
      '--ancestry-path': 'none',
      '--merges': 'none',
      '--no-merges': 'none',
      '--min-parents': 'number',
      '--max-parents': 'number',
      '--no-min-parents': 'none',
      '--no-max-parents': 'none',
      '--skip': 'number',
      '--max-age': 'number',
      '--min-age': 'number',
      '--walk-reflogs': 'none',
      '--oneline': 'none',
      '--abbrev-commit': 'none',
      '--pretty': 'string',
      '--format': 'string',
      '--abbrev': 'number',
      '--full-history': 'none',
      '--dense': 'none',
      '--sparse': 'none',
      '--source': 'none',
      '--graph': 'none',
    },
  },
  'git describe': {
    safeFlags: {
      '--tags': 'none',
      '--match': 'string',
      '--exclude': 'string',
      '--long': 'none',
      '--abbrev': 'number',
      '--always': 'none',
      '--contains': 'none',
      '--first-match': 'none',
      '--exact-match': 'none',
      '--candidates': 'number',
      '--dirty': 'none',
      '--broken': 'none',
    },
  },
  'git cat-file': {
    safeFlags: {
      '-t': 'none',
      '-s': 'none',
      '-p': 'none',
      '-e': 'none',
      '--batch-check': 'none',
      '--allow-undetermined-type': 'none',
    },
  },
  'git for-each-ref': {
    safeFlags: {
      '--format': 'string',
      '--sort': 'string',
      '--count': 'number',
      '--contains': 'string',
      '--no-contains': 'string',
      '--merged': 'string',
      '--no-merged': 'string',
      '--points-at': 'string',
    },
  },
  'git grep': {
    safeFlags: {
      '-e': 'string',
      '-E': 'none',
      '--extended-regexp': 'none',
      '-G': 'none',
      '--basic-regexp': 'none',
      '-F': 'none',
      '--fixed-strings': 'none',
      '-P': 'none',
      '--perl-regexp': 'none',
      '-i': 'none',
      '--ignore-case': 'none',
      '-v': 'none',
      '--invert-match': 'none',
      '-w': 'none',
      '--word-regexp': 'none',
      '-n': 'none',
      '--line-number': 'none',
      '-c': 'none',
      '--count': 'none',
      '-l': 'none',
      '--files-with-matches': 'none',
      '-L': 'none',
      '--files-without-match': 'none',
      '-h': 'none',
      '-H': 'none',
      '--heading': 'none',
      '--break': 'none',
      '--full-name': 'none',
      '--color': 'none',
      '--no-color': 'none',
      '-o': 'none',
      '--only-matching': 'none',
      '-A': 'number',
      '--after-context': 'number',
      '-B': 'number',
      '--before-context': 'number',
      '-C': 'number',
      '--context': 'number',
      '--and': 'none',
      '--or': 'none',
      '--not': 'none',
      '--max-depth': 'number',
      '--untracked': 'none',
      '--no-index': 'none',
      '--recurse-submodules': 'none',
      '--cached': 'none',
      '--threads': 'number',
      '-q': 'none',
      '--quiet': 'none',
    },
  },
  'git stash show': {
    safeFlags: {
      ...GIT_STAT_FLAGS,
      ...GIT_COLOR_FLAGS,
      ...GIT_PATCH_FLAGS,
      '--word-diff': 'none',
      '--word-diff-regex': 'string',
      '--diff-filter': 'string',
      '--abbrev': 'number',
    },
  },
  'git worktree list': {
    safeFlags: {
      '--porcelain': 'none',
      '-v': 'none',
      '--verbose': 'none',
      '--expire': 'string',
    },
  },
  'git tag': {
    safeFlags: {
      '-l': 'none',
      '--list': 'none',
      '-n': 'number',
      '--contains': 'string',
      '--no-contains': 'string',
      '--merged': 'string',
      '--no-merged': 'string',
      '--sort': 'string',
      '--format': 'string',
      '--points-at': 'string',
      '--column': 'none',
      '--no-column': 'none',
      '-i': 'none',
      '--ignore-case': 'none',
    },
    // 拒绝位置参数：`git tag foo` 会创建 .git/refs/tags/foo（写）
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      const flagsWithArgs = new Set([
        '--contains',
        '--no-contains',
        '--merged',
        '--no-merged',
        '--points-at',
        '--sort',
        '--format',
        '-n',
      ])
      let i = 0
      let seenListFlag = false
      let seenDashDash = false
      while (i < args.length) {
        const token = args[i]
        if (!token) {
          i++
          continue
        }
        // `--` 之后全是位置参数；`git tag -- -l` 会创建名为 -l 的 tag
        if (token === '--' && !seenDashDash) {
          seenDashDash = true
          i++
          continue
        }
        if (!seenDashDash && token.startsWith('-')) {
          if (token === '--list' || token === '-l') {
            seenListFlag = true
          } else if (
            token[0] === '-' &&
            token[1] !== '-' &&
            token.length > 2 &&
            !token.includes('=') &&
            token.slice(1).includes('l')
          ) {
            seenListFlag = true
          }
          if (token.includes('=')) {
            i++
          } else if (flagsWithArgs.has(token)) {
            i += 2
          } else {
            i++
          }
        } else {
          if (!seenListFlag) {
            return true
          }
          i++
        }
      }
      return false
    },
  },
  'git branch': {
    safeFlags: {
      '-l': 'none',
      '--list': 'none',
      '-a': 'none',
      '--all': 'none',
      '-r': 'none',
      '--remotes': 'none',
      '-v': 'none',
      '-vv': 'none',
      '--verbose': 'none',
      '--color': 'none',
      '--no-color': 'none',
      '--column': 'none',
      '--no-column': 'none',
      // --abbrev 保持 'number'（接受附着式 --abbrev=N）；分离式 `--abbrev N`
      // 由回调拒绝（git 的 PARSE_OPT_OPTARG 不消费分离参数，N 会变成分支名）
      '--abbrev': 'number',
      '--no-abbrev': 'none',
      '--contains': 'string',
      '--no-contains': 'string',
      '--merged': 'none',
      '--no-merged': 'none',
      '--points-at': 'string',
      '--sort': 'string',
      '--show-current': 'none',
      '-i': 'none',
      '--ignore-case': 'none',
    },
    // 拒绝位置参数：`git branch foo` 会创建分支（写）
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      const flagsWithArgs = new Set([
        '--contains',
        '--no-contains',
        '--points-at',
        '--sort',
      ])
      const flagsWithOptionalArgs = new Set(['--merged', '--no-merged'])
      let i = 0
      let lastFlag = ''
      let seenListFlag = false
      let seenDashDash = false
      while (i < args.length) {
        const token = args[i]
        if (!token) {
          i++
          continue
        }
        if (token === '--' && !seenDashDash) {
          seenDashDash = true
          lastFlag = ''
          i++
          continue
        }
        if (!seenDashDash && token.startsWith('-')) {
          if (token === '--list' || token === '-l') {
            seenListFlag = true
          } else if (
            token[0] === '-' &&
            token[1] !== '-' &&
            token.length > 2 &&
            !token.includes('=') &&
            token.slice(1).includes('l')
          ) {
            seenListFlag = true
          }
          if (token.includes('=')) {
            lastFlag = token.split('=')[0] || ''
            i++
          } else if (flagsWithArgs.has(token)) {
            lastFlag = token
            i += 2
          } else {
            lastFlag = token
            i++
          }
        } else {
          const lastFlagHasOptionalArg = flagsWithOptionalArgs.has(lastFlag)
          if (!seenListFlag && !lastFlagHasOptionalArg) {
            return true
          }
          i++
        }
      }
      return false
    },
  },
}

/** 移植 RIPGREP_READ_ONLY_COMMANDS。 */
export const RIPGREP_READ_ONLY_COMMANDS: Record<string, ReadOnlyCommandConfig> = {
  rg: {
    safeFlags: {
      '-e': 'string',
      '--regexp': 'string',
      '-f': 'string',
      '-i': 'none',
      '--ignore-case': 'none',
      '-S': 'none',
      '--smart-case': 'none',
      '-F': 'none',
      '--fixed-strings': 'none',
      '-w': 'none',
      '--word-regexp': 'none',
      '-v': 'none',
      '--invert-match': 'none',
      '-c': 'none',
      '--count': 'none',
      '-l': 'none',
      '--files-with-matches': 'none',
      '--files-without-match': 'none',
      '-n': 'none',
      '--line-number': 'none',
      '-o': 'none',
      '--only-matching': 'none',
      '-A': 'number',
      '--after-context': 'number',
      '-B': 'number',
      '--before-context': 'number',
      '-C': 'number',
      '--context': 'number',
      '-H': 'none',
      '-h': 'none',
      '--heading': 'none',
      '--no-heading': 'none',
      '-q': 'none',
      '--quiet': 'none',
      '--column': 'none',
      '-g': 'string',
      '--glob': 'string',
      '-t': 'string',
      '--type': 'string',
      '-T': 'string',
      '--type-not': 'string',
      '--type-list': 'none',
      '--hidden': 'none',
      '--no-ignore': 'none',
      '-u': 'none',
      '-m': 'number',
      '--max-count': 'number',
      '-d': 'number',
      '--max-depth': 'number',
      '-a': 'none',
      '--text': 'none',
      '-z': 'none',
      '-L': 'none',
      '--follow': 'none',
      '--color': 'string',
      '--json': 'none',
      '--stats': 'none',
      '--help': 'none',
      '--version': 'none',
      '--debug': 'none',
      '--': 'none',
    },
  },
}

/** 移植 PYRIGHT_READ_ONLY_COMMANDS。 */
export const PYRIGHT_READ_ONLY_COMMANDS: Record<string, ReadOnlyCommandConfig> = {
  pyright: {
    respectsDoubleDash: false, // pyright 把 -- 当文件路径
    safeFlags: {
      '--outputjson': 'none',
      '--project': 'string',
      '-p': 'string',
      '--pythonversion': 'string',
      '--pythonplatform': 'string',
      '--typeshedpath': 'string',
      '--venvpath': 'string',
      '--level': 'string',
      '--stats': 'none',
      '--verbose': 'none',
      '--version': 'none',
      '--dependencies': 'none',
      '--warnings': 'none',
    },
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      return args.some(t => t === '--watch' || t === '-w')
    },
  },
}

/** 移植 DOCKER_READ_ONLY_COMMANDS。 */
export const DOCKER_READ_ONLY_COMMANDS: Record<string, ReadOnlyCommandConfig> = {
  'docker logs': {
    safeFlags: {
      '--follow': 'none',
      '-f': 'none',
      '--tail': 'string',
      '-n': 'string',
      '--timestamps': 'none',
      '-t': 'none',
      '--since': 'string',
      '--until': 'string',
      '--details': 'none',
    },
  },
  'docker inspect': {
    safeFlags: {
      '--format': 'string',
      '-f': 'string',
      '--type': 'string',
      '--size': 'none',
      '-s': 'none',
    },
  },
}

// ---------------------------------------------------------------------------
// 其余命令清单（移植 cli/src/tools/BashTool/readOnlyValidation.ts）
// ---------------------------------------------------------------------------

// fd/fdfind 共享；-x/--exec、-X/--exec-batch、-l/--list-details 刻意排除
const FD_SAFE_FLAGS: Record<string, FlagArgType> = {
  '-h': 'none',
  '--help': 'none',
  '-V': 'none',
  '--version': 'none',
  '-H': 'none',
  '--hidden': 'none',
  '-I': 'none',
  '--no-ignore': 'none',
  '--no-ignore-vcs': 'none',
  '--no-ignore-parent': 'none',
  '-s': 'none',
  '--case-sensitive': 'none',
  '-i': 'none',
  '--ignore-case': 'none',
  '-g': 'none',
  '--glob': 'none',
  '--regex': 'none',
  '-F': 'none',
  '--fixed-strings': 'none',
  '-a': 'none',
  '--absolute-path': 'none',
  '-L': 'none',
  '--follow': 'none',
  '-p': 'none',
  '--full-path': 'none',
  '-0': 'none',
  '--print0': 'none',
  '-d': 'number',
  '--max-depth': 'number',
  '--min-depth': 'number',
  '--exact-depth': 'number',
  '-t': 'string',
  '--type': 'string',
  '-e': 'string',
  '--extension': 'string',
  '-S': 'string',
  '--size': 'string',
  '--changed-within': 'string',
  '--changed-before': 'string',
  '-o': 'string',
  '--owner': 'string',
  '-E': 'string',
  '--exclude': 'string',
  '--ignore-file': 'string',
  '-c': 'string',
  '--color': 'string',
  '-j': 'number',
  '--threads': 'number',
  '--max-buffer-time': 'string',
  '--max-results': 'number',
  '-1': 'none',
  '-q': 'none',
  '--quiet': 'none',
  '--show-errors': 'none',
  '--strip-cwd-prefix': 'none',
  '--one-file-system': 'none',
  '--prune': 'none',
  '--search-path': 'string',
  '--base-directory': 'string',
  '--path-separator': 'string',
  '--batch-size': 'number',
  '--no-require-git': 'none',
  '--hyperlink': 'string',
  '--and': 'string',
  '--format': 'string',
}

/**
 * 移植 COMMAND_ALLOWLIST（非 ant 部分）。安全要点见 CLI 注释；关键排除：
 * - xargs 的 -i/-e（GNU 可选附着参数语义会造成 parser differential → RCE）
 * - tree 的 -R（配合 -H/-L 会在每层目录写 00Tree.html）
 * - date 的 -s/--set/-f/--file（设置系统时间）及非 + 开头位置参数
 * - hostname 的任何位置参数（设置主机名）
 * - info 的 -o/--output/--dribble/--init-file
 * - lsof 的 -D/+m（写盘）
 * - ss 的 -K/-D/-F/-N（杀连接/写盘/setns）
 * - tput 的 -S 与 init/reset/clear 等危险 terminfo 能力
 * - ps 的 BSD 风格 e 修饰符（泄漏环境变量）
 * - sed 整体未移植（依赖 sed 脚本解析器，见文件头注释）
 */
export const COMMAND_ALLOWLIST: Record<string, ReadOnlyCommandConfig> = {
  xargs: {
    safeFlags: {
      '-I': '{}',
      '-n': 'number',
      '-P': 'number',
      '-L': 'number',
      '-s': 'number',
      '-E': 'EOF',
      '-0': 'none',
      '-t': 'none',
      '-r': 'none',
      '-x': 'none',
      '-d': 'char',
    },
  },
  ...GIT_READ_ONLY_COMMANDS,
  file: {
    safeFlags: {
      '--brief': 'none',
      '-b': 'none',
      '--mime': 'none',
      '-i': 'none',
      '--mime-type': 'none',
      '--mime-encoding': 'none',
      '--apple': 'none',
      '--check-encoding': 'none',
      '-c': 'none',
      '--exclude': 'string',
      '--exclude-quiet': 'string',
      '--print0': 'none',
      '-0': 'none',
      '-f': 'string',
      '-F': 'string',
      '--separator': 'string',
      '--help': 'none',
      '--version': 'none',
      '-v': 'none',
      '--no-dereference': 'none',
      '-h': 'none',
      '--dereference': 'none',
      '-L': 'none',
      '--magic-file': 'string',
      '-m': 'string',
      '--keep-going': 'none',
      '-k': 'none',
      '--list': 'none',
      '-l': 'none',
      '--no-buffer': 'none',
      '-n': 'none',
      '--preserve-date': 'none',
      '-p': 'none',
      '--raw': 'none',
      '-r': 'none',
      '-s': 'none',
      '--special-files': 'none',
      '--uncompress': 'none',
      '-z': 'none',
    },
  },
  sort: {
    safeFlags: {
      '--ignore-leading-blanks': 'none',
      '-b': 'none',
      '--dictionary-order': 'none',
      '-d': 'none',
      '--ignore-case': 'none',
      '-f': 'none',
      '--general-numeric-sort': 'none',
      '-g': 'none',
      '--human-numeric-sort': 'none',
      '-h': 'none',
      '--ignore-nonprinting': 'none',
      '-i': 'none',
      '--month-sort': 'none',
      '-M': 'none',
      '--numeric-sort': 'none',
      '-n': 'none',
      '--random-sort': 'none',
      '-R': 'none',
      '--reverse': 'none',
      '-r': 'none',
      '--sort': 'string',
      '--stable': 'none',
      '-s': 'none',
      '--unique': 'none',
      '-u': 'none',
      '--version-sort': 'none',
      '-V': 'none',
      '--zero-terminated': 'none',
      '-z': 'none',
      '--key': 'string',
      '-k': 'string',
      '--field-separator': 'string',
      '-t': 'string',
      '--check': 'none',
      '-c': 'none',
      '--check-char-order': 'none',
      '-C': 'none',
      '--merge': 'none',
      '-m': 'none',
      '--buffer-size': 'string',
      '-S': 'string',
      '--parallel': 'number',
      '--batch-size': 'number',
      '--help': 'none',
      '--version': 'none',
    },
  },
  man: {
    safeFlags: {
      '-a': 'none',
      '--all': 'none',
      '-d': 'none',
      '-f': 'none',
      '--whatis': 'none',
      '-h': 'none',
      '-k': 'none',
      '--apropos': 'none',
      '-l': 'string',
      '-w': 'none',
      '-S': 'string',
      '-s': 'string',
    },
  },
  // help 只允许 bash 内建 flag，防止 oh-my-zsh 把 help 别名到 man（man -P 可执行任意命令）
  help: {
    safeFlags: {
      '-d': 'none',
      '-m': 'none',
      '-s': 'none',
    },
  },
  netstat: {
    safeFlags: {
      '-a': 'none',
      '-L': 'none',
      '-l': 'none',
      '-n': 'none',
      '-f': 'string',
      '-g': 'none',
      '-i': 'none',
      '-I': 'string',
      '-s': 'none',
      '-r': 'none',
      '-m': 'none',
      '-v': 'none',
    },
  },
  ps: {
    safeFlags: {
      '-e': 'none',
      '-A': 'none',
      '-a': 'none',
      '-d': 'none',
      '-N': 'none',
      '--deselect': 'none',
      '-f': 'none',
      '-F': 'none',
      '-l': 'none',
      '-j': 'none',
      '-y': 'none',
      '-w': 'none',
      '-ww': 'none',
      '--width': 'number',
      '-c': 'none',
      '-H': 'none',
      '--forest': 'none',
      '--headers': 'none',
      '--no-headers': 'none',
      '-n': 'string',
      '--sort': 'string',
      '-L': 'none',
      '-T': 'none',
      '-m': 'none',
      '-C': 'string',
      '-G': 'string',
      '-g': 'string',
      '-p': 'string',
      '--pid': 'string',
      '-q': 'string',
      '--quick-pid': 'string',
      '-s': 'string',
      '--sid': 'string',
      '-t': 'string',
      '--tty': 'string',
      '-U': 'string',
      '-u': 'string',
      '--user': 'string',
      '--help': 'none',
      '--info': 'none',
      '-V': 'none',
      '--version': 'none',
    },
    // 拒绝 BSD 风格 'e' 修饰符（纯字母 token 含 e），它会显示进程环境变量
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      return args.some(
        a => !a.startsWith('-') && /^[a-zA-Z]*e[a-zA-Z]*$/.test(a),
      )
    },
  },
  base64: {
    respectsDoubleDash: false, // macOS base64 不尊重 POSIX --
    safeFlags: {
      '-d': 'none',
      '-D': 'none',
      '--decode': 'none',
      '-b': 'number',
      '--break': 'number',
      '-w': 'number',
      '--wrap': 'number',
      '-i': 'string',
      '--input': 'string',
      '--ignore-garbage': 'none',
      '-h': 'none',
      '--help': 'none',
      '--version': 'none',
    },
  },
  grep: {
    safeFlags: {
      '-e': 'string',
      '--regexp': 'string',
      '-f': 'string',
      '--file': 'string',
      '-F': 'none',
      '--fixed-strings': 'none',
      '-G': 'none',
      '--basic-regexp': 'none',
      '-E': 'none',
      '--extended-regexp': 'none',
      '-P': 'none',
      '--perl-regexp': 'none',
      '-i': 'none',
      '--ignore-case': 'none',
      '--no-ignore-case': 'none',
      '-v': 'none',
      '--invert-match': 'none',
      '-w': 'none',
      '--word-regexp': 'none',
      '-x': 'none',
      '--line-regexp': 'none',
      '-c': 'none',
      '--count': 'none',
      '--color': 'string',
      '--colour': 'string',
      '-L': 'none',
      '--files-without-match': 'none',
      '-l': 'none',
      '--files-with-matches': 'none',
      '-m': 'number',
      '--max-count': 'number',
      '-o': 'none',
      '--only-matching': 'none',
      '-q': 'none',
      '--quiet': 'none',
      '--silent': 'none',
      '-s': 'none',
      '--no-messages': 'none',
      '-b': 'none',
      '--byte-offset': 'none',
      '-H': 'none',
      '--with-filename': 'none',
      '-h': 'none',
      '--no-filename': 'none',
      '--label': 'string',
      '-n': 'none',
      '--line-number': 'none',
      '-T': 'none',
      '--initial-tab': 'none',
      '-u': 'none',
      '--unix-byte-offsets': 'none',
      '-Z': 'none',
      '--null': 'none',
      '-z': 'none',
      '--null-data': 'none',
      '-A': 'number',
      '--after-context': 'number',
      '-B': 'number',
      '--before-context': 'number',
      '-C': 'number',
      '--context': 'number',
      '--group-separator': 'string',
      '--no-group-separator': 'none',
      '-a': 'none',
      '--text': 'none',
      '--binary-files': 'string',
      '-D': 'string',
      '--devices': 'string',
      '-d': 'string',
      '--directories': 'string',
      '--exclude': 'string',
      '--exclude-from': 'string',
      '--exclude-dir': 'string',
      '--include': 'string',
      '-r': 'none',
      '--recursive': 'none',
      '-R': 'none',
      '--dereference-recursive': 'none',
      '--line-buffered': 'none',
      '-U': 'none',
      '--binary': 'none',
      '--help': 'none',
      '-V': 'none',
      '--version': 'none',
    },
  },
  ...RIPGREP_READ_ONLY_COMMANDS,
  sha256sum: {
    safeFlags: {
      '-b': 'none',
      '--binary': 'none',
      '-t': 'none',
      '--text': 'none',
      '-c': 'none',
      '--check': 'none',
      '--ignore-missing': 'none',
      '--quiet': 'none',
      '--status': 'none',
      '--strict': 'none',
      '-w': 'none',
      '--warn': 'none',
      '--tag': 'none',
      '-z': 'none',
      '--zero': 'none',
      '--help': 'none',
      '--version': 'none',
    },
  },
  sha1sum: {
    safeFlags: {
      '-b': 'none',
      '--binary': 'none',
      '-t': 'none',
      '--text': 'none',
      '-c': 'none',
      '--check': 'none',
      '--ignore-missing': 'none',
      '--quiet': 'none',
      '--status': 'none',
      '--strict': 'none',
      '-w': 'none',
      '--warn': 'none',
      '--tag': 'none',
      '-z': 'none',
      '--zero': 'none',
      '--help': 'none',
      '--version': 'none',
    },
  },
  md5sum: {
    safeFlags: {
      '-b': 'none',
      '--binary': 'none',
      '-t': 'none',
      '--text': 'none',
      '-c': 'none',
      '--check': 'none',
      '--ignore-missing': 'none',
      '--quiet': 'none',
      '--status': 'none',
      '--strict': 'none',
      '-w': 'none',
      '--warn': 'none',
      '--tag': 'none',
      '-z': 'none',
      '--zero': 'none',
      '--help': 'none',
      '--version': 'none',
    },
  },
  // tree：-o/--output 与 -R 刻意排除（写文件）
  tree: {
    safeFlags: {
      '-a': 'none',
      '-d': 'none',
      '-l': 'none',
      '-f': 'none',
      '-x': 'none',
      '-L': 'number',
      '-P': 'string',
      '-I': 'string',
      '--gitignore': 'none',
      '--gitfile': 'string',
      '--ignore-case': 'none',
      '--matchdirs': 'none',
      '--metafirst': 'none',
      '--prune': 'none',
      '--info': 'none',
      '--infofile': 'string',
      '--noreport': 'none',
      '--charset': 'string',
      '--filelimit': 'number',
      '-q': 'none',
      '-N': 'none',
      '-Q': 'none',
      '-p': 'none',
      '-u': 'none',
      '-g': 'none',
      '-s': 'none',
      '-h': 'none',
      '--si': 'none',
      '--du': 'none',
      '-D': 'none',
      '--timefmt': 'string',
      '-F': 'none',
      '--inodes': 'none',
      '--device': 'none',
      '-v': 'none',
      '-t': 'none',
      '-c': 'none',
      '-U': 'none',
      '-r': 'none',
      '--dirsfirst': 'none',
      '--filesfirst': 'none',
      '--sort': 'string',
      '-i': 'none',
      '-A': 'none',
      '-S': 'none',
      '-n': 'none',
      '-C': 'none',
      '-X': 'none',
      '-J': 'none',
      '-H': 'string',
      '--nolinks': 'none',
      '--hintro': 'string',
      '--houtro': 'string',
      '-T': 'string',
      '--hyperlink': 'none',
      '--scheme': 'string',
      '--authority': 'string',
      '--fromfile': 'none',
      '--fromtabfile': 'none',
      '--fflinks': 'none',
      '--help': 'none',
      '--version': 'none',
    },
  },
  // date：-s/--set/-f/--file 被省略拒绝；位置参数必须是 + 格式串
  date: {
    safeFlags: {
      '-d': 'string',
      '--date': 'string',
      '-r': 'string',
      '--reference': 'string',
      '-u': 'none',
      '--utc': 'none',
      '--universal': 'none',
      '-I': 'none',
      '--iso-8601': 'string',
      '-R': 'none',
      '--rfc-email': 'none',
      '--rfc-3339': 'string',
      '--debug': 'none',
      '--help': 'none',
      '--version': 'none',
    },
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      const flagsWithArgs = new Set([
        '-d',
        '--date',
        '-r',
        '--reference',
        '--iso-8601',
        '--rfc-3339',
      ])
      let i = 0
      while (i < args.length) {
        const token = args[i]!
        if (token.startsWith('--') && token.includes('=')) {
          i++
        } else if (token.startsWith('-')) {
          if (flagsWithArgs.has(token)) {
            i += 2
          } else {
            i++
          }
        } else {
          // 位置参数必须是 + 格式串；MMDDhhmm 形式会设置系统时间
          if (!token.startsWith('+')) {
            return true
          }
          i++
        }
      }
      return false
    },
  },
  // hostname：任何位置参数都会设置主机名
  hostname: {
    safeFlags: {
      '-f': 'none',
      '--fqdn': 'none',
      '--long': 'none',
      '-s': 'none',
      '--short': 'none',
      '-i': 'none',
      '--ip-address': 'none',
      '-I': 'none',
      '--all-ip-addresses': 'none',
      '-a': 'none',
      '--alias': 'none',
      '-d': 'none',
      '--domain': 'none',
      '-A': 'none',
      '--all-fqdns': 'none',
      '-v': 'none',
      '--verbose': 'none',
      '-h': 'none',
      '--help': 'none',
      '-V': 'none',
      '--version': 'none',
    },
    regex: /^hostname(?:\s+(?:-[a-zA-Z]|--[a-zA-Z-]+))*\s*$/,
  },
  // info：-o/--dribble/--init-file 被省略拒绝（写文件/加载配置）
  info: {
    safeFlags: {
      '-f': 'string',
      '--file': 'string',
      '-d': 'string',
      '--directory': 'string',
      '-n': 'string',
      '--node': 'string',
      '-a': 'none',
      '--all': 'none',
      '-k': 'string',
      '--apropos': 'string',
      '-w': 'none',
      '--where': 'none',
      '--location': 'none',
      '--show-options': 'none',
      '--vi-keys': 'none',
      '--subnodes': 'none',
      '-h': 'none',
      '--help': 'none',
      '--usage': 'none',
      '--version': 'none',
    },
  },
  lsof: {
    safeFlags: {
      '-?': 'none',
      '-h': 'none',
      '-v': 'none',
      '-a': 'none',
      '-b': 'none',
      '-C': 'none',
      '-l': 'none',
      '-n': 'none',
      '-N': 'none',
      '-O': 'none',
      '-P': 'none',
      '-Q': 'none',
      '-R': 'none',
      '-t': 'none',
      '-U': 'none',
      '-V': 'none',
      '-X': 'none',
      '-H': 'none',
      '-E': 'none',
      '-F': 'none',
      '-g': 'none',
      '-i': 'none',
      '-K': 'none',
      '-L': 'none',
      '-o': 'none',
      '-r': 'none',
      '-s': 'none',
      '-S': 'none',
      '-T': 'none',
      '-x': 'none',
      '-A': 'string',
      '-c': 'string',
      '-d': 'string',
      '-e': 'string',
      '-k': 'string',
      '-p': 'string',
      '-u': 'string',
      // -D 省略（写设备缓存文件）
    },
    // 拒绝 +m（创建 mount supplement 文件，写盘）
    additionalCommandIsDangerousCallback: (_rawCommand, args) =>
      args.some(a => a === '+m' || a.startsWith('+m')),
  },
  pgrep: {
    safeFlags: {
      '-d': 'string',
      '--delimiter': 'string',
      '-l': 'none',
      '--list-name': 'none',
      '-a': 'none',
      '--list-full': 'none',
      '-v': 'none',
      '--inverse': 'none',
      '-w': 'none',
      '--lightweight': 'none',
      '-c': 'none',
      '--count': 'none',
      '-f': 'none',
      '--full': 'none',
      '-g': 'string',
      '--pgroup': 'string',
      '-G': 'string',
      '--group': 'string',
      '-i': 'none',
      '--ignore-case': 'none',
      '-n': 'none',
      '--newest': 'none',
      '-o': 'none',
      '--oldest': 'none',
      '-O': 'string',
      '--older': 'string',
      '-P': 'string',
      '--parent': 'string',
      '-s': 'string',
      '--session': 'string',
      '-t': 'string',
      '--terminal': 'string',
      '-u': 'string',
      '--euid': 'string',
      '-U': 'string',
      '--uid': 'string',
      '-x': 'none',
      '--exact': 'none',
      '-F': 'string',
      '--pidfile': 'string',
      '-L': 'none',
      '--logpidfile': 'none',
      '-r': 'string',
      '--runstates': 'string',
      '--ns': 'string',
      '--nslist': 'string',
      '--help': 'none',
      '-V': 'none',
      '--version': 'none',
    },
  },
  tput: {
    safeFlags: {
      '-T': 'string',
      '-V': 'none',
      '-x': 'none',
      // -S 刻意排除（从 stdin 读能力名）
    },
    additionalCommandIsDangerousCallback: (_rawCommand, args) => {
      // init/reset 会跑 iprog（terminfo 任意代码）；rs*/is* 是内部 reset
      // 序列；clear 清滚屏（销毁证据）；mc5/mc5p 激活打印设备；smcup/rmcup
      // 操纵屏幕缓冲区；pfkey/pfloc/pfx/pfxl 编程功能键
      const DANGEROUS_CAPABILITIES = new Set([
        'init',
        'reset',
        'rs1',
        'rs2',
        'rs3',
        'is1',
        'is2',
        'is3',
        'iprog',
        'if',
        'rf',
        'clear',
        'flash',
        'mc0',
        'mc4',
        'mc5',
        'mc5i',
        'mc5p',
        'pfkey',
        'pfloc',
        'pfx',
        'pfxl',
        'smcup',
        'rmcup',
      ])
      const flagsWithArgs = new Set(['-T'])
      let i = 0
      let afterDoubleDash = false
      while (i < args.length) {
        const token = args[i]!
        if (token === '--') {
          afterDoubleDash = true
          i++
        } else if (!afterDoubleDash && token.startsWith('-')) {
          if (token === '-S') return true
          // 组合短 flag 中含 S（如 -xS）也拒绝
          if (
            !token.startsWith('--') &&
            token.length > 2 &&
            token.includes('S')
          )
            return true
          if (flagsWithArgs.has(token)) {
            i += 2
          } else {
            i++
          }
        } else {
          if (DANGEROUS_CAPABILITIES.has(token)) return true
          i++
        }
      }
      return false
    },
  },
  // ss：-K（杀 socket）、-D（dump 到文件）、-F（读 filter 文件）、-N（setns）刻意排除
  ss: {
    safeFlags: {
      '-h': 'none',
      '--help': 'none',
      '-V': 'none',
      '--version': 'none',
      '-n': 'none',
      '--numeric': 'none',
      '-r': 'none',
      '--resolve': 'none',
      '-a': 'none',
      '--all': 'none',
      '-l': 'none',
      '--listening': 'none',
      '-o': 'none',
      '--options': 'none',
      '-e': 'none',
      '--extended': 'none',
      '-m': 'none',
      '--memory': 'none',
      '-p': 'none',
      '--processes': 'none',
      '-i': 'none',
      '--info': 'none',
      '-s': 'none',
      '--summary': 'none',
      '-4': 'none',
      '--ipv4': 'none',
      '-6': 'none',
      '--ipv6': 'none',
      '-0': 'none',
      '--packet': 'none',
      '-t': 'none',
      '--tcp': 'none',
      '-M': 'none',
      '--mptcp': 'none',
      '-S': 'none',
      '--sctp': 'none',
      '-u': 'none',
      '--udp': 'none',
      '-d': 'none',
      '--dccp': 'none',
      '-w': 'none',
      '--raw': 'none',
      '-x': 'none',
      '--unix': 'none',
      '--tipc': 'none',
      '--vsock': 'none',
      '-f': 'string',
      '--family': 'string',
      '-A': 'string',
      '--query': 'string',
      '--socket': 'string',
      '-Z': 'none',
      '--context': 'none',
      '-z': 'none',
      '--contexts': 'none',
      '-b': 'none',
      '--bpf': 'none',
      '-E': 'none',
      '--events': 'none',
      '-H': 'none',
      '--no-header': 'none',
      '-O': 'none',
      '--oneline': 'none',
      '--tipcinfo': 'none',
      '--tos': 'none',
      '--cgroup': 'none',
      '--inet-sockopt': 'none',
    },
  },
  // fd/fdfind：-x/--exec、-X/--exec-batch 刻意排除（执行任意命令）
  fd: { safeFlags: { ...FD_SAFE_FLAGS } },
  fdfind: { safeFlags: { ...FD_SAFE_FLAGS } },
  ...PYRIGHT_READ_ONLY_COMMANDS,
  ...DOCKER_READ_ONLY_COMMANDS,
}

/**
 * 移植 SAFE_TARGET_COMMANDS_FOR_XARGS：可作为 xargs 目标自动批准的命令。
 * 只收录经 man page 核实没有任何写文件/执行代码/联网 flag 的命令。
 */
export const SAFE_TARGET_COMMANDS_FOR_XARGS = [
  'echo',
  'printf',
  'wc',
  'grep',
  'head',
  'tail',
]

export const SED_SAFE_FLAGS: Record<string, FlagArgType> = {
  '--expression': 'string',
  '-e': 'string',
  '--quiet': 'none',
  '--silent': 'none',
  '-n': 'none',
  '--regexp-extended': 'none',
  '-r': 'none',
  '--posix': 'none',
  '-E': 'none',
  '--line-length': 'number',
  '-l': 'number',
  '--zero-terminated': 'none',
  '-z': 'none',
  '--separate': 'none',
  '-s': 'none',
  '--unbuffered': 'none',
  '-u': 'none',
  '--debug': 'none',
  '--help': 'none',
  '--version': 'none',
}

function getCommandAllowlist(
  platform: PathPlatform,
  extraCommandAllowlist?: Record<string, ReadOnlyCommandConfig>,
): Record<string, ReadOnlyCommandConfig> {
  // Windows 上 xargs 可作为数据到代码的桥梁（UNC 路径经文件内容喂给目标
  // 命令触发 SMB 解析，命令字符串层面检测不到），与 CLI 一致地排除
  let allowlist: Record<string, ReadOnlyCommandConfig> = COMMAND_ALLOWLIST
  if (platform === 'windows') {
    const { xargs: _, ...rest } = allowlist
    allowlist = rest
  }
  if (extraCommandAllowlist) {
    return { ...allowlist, ...extraCommandAllowlist }
  }
  return allowlist
}

// ---------------------------------------------------------------------------
// 简单只读命令与正则清单（移植 READONLY_COMMANDS / READONLY_COMMAND_REGEXES）
// ---------------------------------------------------------------------------

/**
 * 移植 makeRegexForSafeCommand：锚定命令名并排除所有 shell 元字符
 * （重定向、替换、控制运算符、花括号、换行）。
 */
function makeRegexForSafeCommand(command: string): RegExp {
  return new RegExp(`^${command}(?:\\s|$)[^<>()$\`|{}&;\\n\\r]*$`)
}

/** 移植 READONLY_COMMANDS。 */
const READONLY_COMMANDS = [
  // 跨 shell 外部命令（cli EXTERNAL_READONLY_COMMANDS）
  'docker ps',
  'docker images',
  // 时间和日期
  'cal',
  'uptime',
  // 文件内容查看
  'cat',
  'head',
  'tail',
  'wc',
  'stat',
  'strings',
  'hexdump',
  'od',
  'nl',
  // 系统信息
  'id',
  'uname',
  'free',
  'df',
  'du',
  'locale',
  'groups',
  'nproc',
  // 路径信息
  'basename',
  'dirname',
  'realpath',
  // 文本处理
  'cut',
  'paste',
  'tr',
  'column',
  'tac',
  'rev',
  'fold',
  'expand',
  'unexpand',
  'fmt',
  'comm',
  'cmp',
  'numfmt',
  // 路径信息（补充）
  'readlink',
  // 文件比较
  'diff',
  // true/false
  'true',
  'false',
  // 杂项安全命令
  'sleep',
  'which',
  'type',
  'expr',
  'test',
  'getconf',
  'seq',
  'tsort',
  'pr',
]

/** 移植 READONLY_COMMAND_REGEXES。 */
const READONLY_COMMAND_REGEXES = new Set([
  ...READONLY_COMMANDS.map(makeRegexForSafeCommand),

  // echo：不允许命令替换/变量展开；单引号内允许换行；末尾允许 2>&1
  /^echo(?:\s+(?:'[^']*'|"[^"$<>\n\r]*"|[^|;&`$(){}><#\\!"'\s]+))*(?:\s+2>&1)?\s*$/,

  // VCoder CLI 帮助
  /^vcoder -h$/,
  /^vcoder --help$/,
  // 旧二进制名（改名前的安装）
  /^claude -h$/,
  /^claude --help$/,

  /^uniq(?:\s+(?:-[a-zA-Z]+|--[a-zA-Z-]+(?:=\S+)?|-[fsw]\s+\d+))*(?:\s|$)\s*$/,

  // 系统信息
  /^pwd$/,
  /^whoami$/,
  // env/printenv 已移除——可能暴露敏感环境变量

  // 版本检查仅精确匹配，不允许后缀
  // （`node -v --run <task>` 会执行 package.json 脚本——Node 先处理 --run）
  /^node -v$/,
  /^node --version$/,
  /^python --version$/,
  /^python3 --version$/,

  /^history(?:\s+\d+)?\s*$/,
  /^alias$/,
  /^arch(?:\s+(?:--help|-h))?\s*$/,

  // 网络命令仅允许无参精确形式
  /^ip addr$/,
  /^ifconfig(?:\s+[a-zA-Z][a-zA-Z0-9_-]*)?\s*$/,

  // jq：允许内联 filter 和文件参数（文件由路径校验另行把关）；阻止
  // -f/--from-file/--rawfile/--slurpfile/--run-tests/-L/--library-path（把
  // 文件读入 jq 或加载模块）、env 内建与 $ENV（访问环境变量）、反引号
  /^jq(?!\s+.*(?:-f\b|--from-file|--rawfile|--slurpfile|--run-tests|-L\b|--library-path|\benv\b|\$ENV\b))(?:\s+(?:-[a-zA-Z]+|--[a-zA-Z-]+(?:=\S+)?))*(?:\s+'[^'`]*'|\s+"[^"`]*"|\s+[^-\s'"][^\s]*)+\s*$/,

  // cd：允许切换目录（目标由路径校验把关）
  /^cd(?:\s+(?:'[^']*'|"[^"]*"|[^\s;|&`$(){}><#\\]+))?$/,
  // ls：允许列目录
  /^ls(?:\s+[^<>()$`|{}&;\n\r]*)?$/,
  // find：阻止危险 flag（-delete/-exec/-execdir/-ok/-okdir/-fprint/-fls/
  // -fprintf）；允许转义括号 \( \) 分组
  /^find(?:\s+(?:\\[()]|(?!-delete\b|-exec\b|-execdir\b|-ok\b|-okdir\b|-fprint0?\b|-fls\b|-fprintf\b)[^<>()$`|{}&;\n\r\s]|\s)+)?$/,
])

/**
 * 移植 containsUnquotedExpansion：检查引号外的 glob 字符（? * [ ]）与可
 * 展开 $ 变量。它们运行时会展开成无法预知的内容，无法据此判定只读。
 * 不匹配 ${ 或 $( —— 那些由命令替换检查覆盖。
 */
function containsUnquotedExpansion(command: string): boolean {
  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < command.length; i++) {
    const currentChar = command[i]

    if (escaped) {
      escaped = false
      continue
    }

    // bash 单引号内 \ 是字面量；只有单引号外才视为转义
    if (currentChar === '\\' && !inSingleQuote) {
      escaped = true
      continue
    }

    if (currentChar === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }

    if (currentChar === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }

    if (inSingleQuote) {
      continue
    }

    // $ 在双引号内和未引用处都会展开
    if (currentChar === '$') {
      const next = command[i + 1]
      if (next && /[A-Za-z_@*#?!$0-9-]/.test(next)) {
        return true
      }
    }

    if (inDoubleQuote) {
      continue
    }

    // 引号外的 glob 字符
    if (currentChar && /[?*[\]]/.test(currentChar)) {
      return true
    }
  }

  return false
}

// ---------------------------------------------------------------------------
// 只读判定主入口
// ---------------------------------------------------------------------------

export interface ReadOnlyCheckOptions {
  /** UNC 与 xargs 排除只在 Windows 生效。默认 'posix'。 */
  platform?: PathPlatform
  /** 宿主可选追加的命令白名单（如 CLI 的 sed 脚本白名单或 ant 内部命令）。 */
  extraCommandAllowlist?: Record<string, ReadOnlyCommandConfig>
  /** 宿主可选自定义分词器（默认使用保守分词器 tokenizeShellWords）。 */
  tokenizeCommand?: (command: string) => string[] | null
}

/**
 * 移植 isCommandSafeViaFlagParsing：基于清单的 flag 校验。
 * 与 CLI 的结构差异：默认分词器是保守的 tokenizeShellWords（返回 null 即
 * 判非只读）；CLI 适配层可通过 options.tokenizeCommand 注入 shell-quote 分词。
 */
export function isCommandSafeViaFlagParsing(
  command: string,
  platformOrOptions: PathPlatform | ReadOnlyCheckOptions = 'posix',
): boolean {
  const resolvedOptions: ReadOnlyCheckOptions =
    typeof platformOrOptions === 'string'
      ? { platform: platformOrOptions }
      : platformOrOptions
  const platform = resolvedOptions.platform ?? 'posix'
  const tokenize = resolvedOptions.tokenizeCommand ?? tokenizeShellWords
  const tokens = tokenize(command)
  if (!tokens || tokens.length === 0) return false

  // 多词命令优先（git diff、git stash list …）
  let commandConfig: ReadOnlyCommandConfig | undefined
  let commandTokens = 0
  const allowlist = getCommandAllowlist(platform, resolvedOptions.extraCommandAllowlist)
  for (const cmdPattern of Object.keys(allowlist)) {
    const cmdTokens = cmdPattern.split(' ')
    if (tokens.length >= cmdTokens.length) {
      let matches = true
      for (let i = 0; i < cmdTokens.length; i++) {
        if (tokens[i] !== cmdTokens[i]) {
          matches = false
          break
        }
      }
      if (matches) {
        commandConfig = allowlist[cmdPattern]
        commandTokens = cmdTokens.length
        break
      }
    }
  }

  if (!commandConfig) {
    return false
  }

  // git ls-remote：拒绝 URL/remote 形式的参数（数据外泄）
  if (tokens[0] === 'git' && tokens[1] === 'ls-remote') {
    for (let i = 2; i < tokens.length; i++) {
      const token = tokens[i]
      if (token && !token.startsWith('-')) {
        if (token.includes('://')) return false
        if (token.includes('@') || token.includes(':')) return false
        if (token.includes('$')) return false
      }
    }
  }

  // 拒绝任何含 $ 的 token（变量展开会在运行时改变 token 内容，使 flag
  // 校验与回调全部失效）与含 { + ,/.. 的 token（花括号展开混淆）
  for (let i = commandTokens; i < tokens.length; i++) {
    const token = tokens[i]
    if (!token) continue
    if (token.includes('$')) {
      return false
    }
    if (token.includes('{') && (token.includes(',') || token.includes('..'))) {
      return false
    }
  }

  if (
    !validateFlags(tokens, commandTokens, commandConfig, {
      commandName: tokens[0],
      rawCommand: command,
      xargsTargetCommands:
        tokens[0] === 'xargs' ? SAFE_TARGET_COMMANDS_FOR_XARGS : undefined,
    })
  ) {
    return false
  }

  if (commandConfig.regex && !commandConfig.regex.test(command)) {
    return false
  }
  if (!commandConfig.regex && /`/.test(command)) {
    return false
  }
  // grep/rg 模式中的换行/回车可用于注入
  if (
    !commandConfig.regex &&
    (tokens[0] === 'rg' || tokens[0] === 'grep') &&
    /[\n\r]/.test(command)
  ) {
    return false
  }
  if (
    commandConfig.additionalCommandIsDangerousCallback &&
    commandConfig.additionalCommandIsDangerousCallback(
      command,
      tokens.slice(commandTokens),
    )
  ) {
    return false
  }

  return true
}

/**
 * 移植 isCommandReadOnly：单条简单命令的只读判定。
 *
 * 流程与 CLI 一致：剥尾部 2>&1 → UNC 检查 → 未引用展开检查 → flag 清单 →
 * 正则清单（含 git 的 -c/--exec-path/--config-env 行内配置守卫）。
 */
export function isBashCommandReadOnly(
  command: string,
  options: ReadOnlyCheckOptions = {},
): boolean {
  const platform = options.platform ?? 'posix'
  let testCommand = command.trim()
  if (testCommand.endsWith(' 2>&1')) {
    testCommand = testCommand.slice(0, -5).trim()
  }

  if (containsVulnerableUncPath(testCommand, platform)) {
    return false
  }

  if (containsUnquotedExpansion(testCommand)) {
    return false
  }

  if (isCommandSafeViaFlagParsing(testCommand, options)) {
    return true
  }

  for (const regex of READONLY_COMMAND_REGEXES) {
    if (regex.test(testCommand)) {
      // git -c 可注入任意配置（core.fsmonitor、diff.external …）执行代码
      if (testCommand.includes('git') && /\s-c[\s=]/.test(testCommand)) {
        return false
      }
      // git --exec-path 可替换 git 可执行文件查找路径
      if (
        testCommand.includes('git') &&
        /\s--exec-path[\s=]/.test(testCommand)
      ) {
        return false
      }
      // git --config-env 从环境变量注入配置，与 -c 等价危险
      if (
        testCommand.includes('git') &&
        /\s--config-env[\s=]/.test(testCommand)
      ) {
        return false
      }
      return true
    }
  }
  return false
}
