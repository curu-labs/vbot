/**
 * Bash 命令安全拦截（注入/危险模式）—— 纯字符串/词法路线。
 *
 * 移植自 cli/src/tools/BashTool/bashSecurity.ts 的 bashCommandIsSafe
 * （DEPRECATED 同步版，本身就是纯正则/词法实现；tree-sitter 分支不涉及）。
 * 对应的 CLI 守卫（hasShellQuoteSingleQuoteBug）移植自
 * cli/src/utils/bash/shellQuote.ts。
 *
 * 与 CLI 的差异（均 fail closed）：
 * - 早期放行通道未移植：isSafeHeredoc / stripSafeHeredocSubstitutions /
 *   validateGitCommit 的 early-allow（这些是减少误报prompt的优化；不移植
 *   意味着这些命令会被要求确认而不是静默放行）。
 * - extractHeredocs（733 行 heredoc 解析器）未移植：带引用 heredoc 的命令
 *   按其原文检查，heredoc 体内的 $()/反引号可能触发误报（安全方向）。
 * - validateMalformedTokenInjection 依赖 shell-quote 的具体分词结果；这里
 *   移植其语义层（引号配平 + 分隔符下逐 token 括号配平）。CLI 注释中的
 *   `echo {"hi":"hi;evil"}` 样本在 bash 中实际不展开（无逗号/序列），
 *   两个实现对该样本的判定不同，方向是本侧不拦。
 */

import {
  extractQuotedContent,
  hasUnescapedChar,
  isEscapedAtPosition,
  splitShellSegments,
  tokenizeShellWords,
  type QuoteExtraction,
} from './shellLex.js'

/** 机器可读的拦截原因码（稳定，供宿主 i18n）。 */
export type BashSecurityCode =
  | 'controlCharacters'
  | 'singleQuoteBackslash'
  | 'incompleteCommand'
  | 'commandSubstitution'
  | 'processSubstitution'
  | 'zshEqualsExpansion'
  | 'zshDangerousCommand'
  | 'jqDangerousFunction'
  | 'obfuscatedFlags'
  | 'shellMetacharacters'
  | 'dangerousVariables'
  | 'inputRedirection'
  | 'outputRedirection'
  | 'newlines'
  | 'carriageReturn'
  | 'ifsInjection'
  | 'procEnvironAccess'
  | 'backslashEscapedWhitespace'
  | 'backslashEscapedOperators'
  | 'braceExpansion'
  | 'unicodeWhitespace'
  | 'midWordHash'
  | 'commentQuoteDesync'
  | 'quotedNewline'
  | 'malformedTokenInjection'

export interface BashSecurityViolation {
  code: BashSecurityCode
  reason: string
  /**
   * Whether this violation indicates a parser-differential / misparsing hazard
   * (true for everything except normal LF newlines and file redirections).
   */
  isMisparsing: boolean
}

export type BashSafetyResult =
  | { safe: true; reason?: string }
  | { safe: false; violation: BashSecurityViolation }

const NON_MISPARSING_CODES = new Set<BashSecurityCode>([
  'newlines',
  'inputRedirection',
  'outputRedirection',
])

const violation = (code: BashSecurityCode, reason: string): BashSafetyResult => ({
  safe: false,
  violation: {
    code,
    reason,
    isMisparsing: !NON_MISPARSING_CODES.has(code),
  },
})
const SAFE: BashSafetyResult = { safe: true }

export interface CheckBashSafetyOptions {
  allowCommandSeparatingNewlines?: boolean
  /** Pre-processed command (e.g. quoted heredoc bodies replaced with placeholders) used for quote extraction. */
  processedCommand?: string
  /** Pre-computed quote extraction (e.g. from tree-sitter AST) overriding regex quote extraction. */
  quoteContext?: QuoteExtraction
  /** Enable CLI early-allow fast paths for safe $(cat <<'EOF'...) and simple git commit -m "...". */
  enableEarlyAllowFastPaths?: boolean
  /** Optional custom malformed-token check (e.g. shell-quote based in CLI). */
  checkMalformedTokens?: (originalCommand: string) => BashSafetyResult
}

// 移植 BASH_SECURITY_CHECK_IDS 对应的模式清单 -----------------------------

// 非打印控制字符（0x00-08、0x0B-0C、0x0E-1F、0x7F）：bash 会静默丢弃它们，
// 攻击者可借此让元字符躲过检查但照常执行
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/

const COMMAND_SUBSTITUTION_PATTERNS = [
  { pattern: /<\(/, message: 'process substitution <()' },
  { pattern: />\(/, message: 'process substitution >()' },
  { pattern: /=\(/, message: 'Zsh process substitution =()' },
  // Zsh =cmd 展开：=curl → $(which curl)，绕过 Bash(curl:*) 拒绝规则
  { pattern: /(?:^|[\s;&|])=[a-zA-Z_]/, message: 'Zsh equals expansion (=cmd)' },
  { pattern: /\$\(/, message: '$() command substitution' },
  { pattern: /\$\{/, message: '${} parameter substitution' },
  { pattern: /\$\[/, message: '$[] legacy arithmetic expansion' },
  { pattern: /~\[/, message: 'Zsh-style parameter expansion' },
  { pattern: /\(e:/, message: 'Zsh-style glob qualifiers' },
  { pattern: /\(\+/, message: 'Zsh glob qualifier with command execution' },
  { pattern: /\}\s*always\s*\{/, message: 'Zsh always block (try/always construct)' },
  // 防御纵深：PowerShell 注释语法
  { pattern: /<#/, message: 'PowerShell comment syntax' },
]

// Zsh 专属危险命令（zmodload 是模块攻击入口；zsh/files 的 zf_* 内建可绕过
// 二进制检查直接 rm/mv/chmod）
const ZSH_DANGEROUS_COMMANDS = new Set([
  'zmodload',
  'emulate',
  'sysopen',
  'sysread',
  'syswrite',
  'sysseek',
  'zpty',
  'ztcp',
  'zsocket',
  'mapfile',
  'zf_rm',
  'zf_mv',
  'zf_ln',
  'zf_chmod',
  'zf_chown',
  'zf_mkdir',
  'zf_rmdir',
  'zf_chgrp',
])

const ZSH_PRECOMMAND_MODIFIERS = new Set([
  'command',
  'builtin',
  'noglob',
  'nocorrect',
])

// 移植 stripSafeRedirections：剥掉安全的重定向再做后续检查。
// 三个模式都必须有尾部边界 (?=\s|$)，否则 `> /dev/nullo` 会被前缀误剥。
function stripSafeRedirections(content: string): string {
  return content
    .replace(/\s+2\s*>&\s*1(?=\s|$)/g, '')
    .replace(/[012]?\s*>\s*\/dev\/null(?=\s|$)/g, '')
    .replace(/\s*<\s*\/dev\/null(?=\s|$)/g, '')
}

/**
 * 移植 hasShellQuoteSingleQuoteBug：检测利用「单引号内反斜杠」解析差异的
 * 模式。bash 中单引号内反斜杠是字面量；一些分词器（shell-quote）错误地把
 * 它当转义，导致引号不闭合、token 合并。
 */
export function hasSingleQuoteBackslashPattern(command: string): boolean {
  let inSingleQuote = false
  let inDoubleQuote = false

  for (let i = 0; i < command.length; i++) {
    const char = command[i]

    if (char === '\\' && !inSingleQuote) {
      i++
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote

      if (!inSingleQuote) {
        // 刚闭合单引号：检查引号内容是否以最末连续反斜杠结尾
        let backslashCount = 0
        let j = i - 1
        while (j >= 0 && command[j] === '\\') {
          backslashCount++
          j--
        }
        // 奇数个：解析器必然失同步
        if (backslashCount > 0 && backslashCount % 2 === 1) {
          return true
        }
        // 偶数个：仅当后面还有 ' 可被当作假闭合引号时才有差异
        if (
          backslashCount > 0 &&
          backslashCount % 2 === 0 &&
          command.indexOf("'", i + 1) !== -1
        ) {
          return true
        }
      }
      continue
    }
  }

  return false
}

// 移植 hasBackslashEscapedWhitespace：未引用位置的 `\ ` / `\<tab>` 会让
// 「一个词」被分词器看成两个词（echo\ test/../… 路径逃逸）
function hasBackslashEscapedWhitespace(command: string): boolean {
  let inSingleQuote = false
  let inDoubleQuote = false

  for (let i = 0; i < command.length; i++) {
    const char = command[i]

    if (char === '\\' && !inSingleQuote) {
      if (!inDoubleQuote) {
        const nextChar = command[i + 1]
        if (nextChar === ' ' || nextChar === '\t') {
          return true
        }
      }
      i++
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }
  }

  return false
}

// 移植 hasBackslashEscapedOperator：未引用（且不在双引号内）的 \; \| \& \< \>
// 会在「先切段再二次解析」的流程中被规范化成真正的运算符，造成双重解析差异
const SHELL_OPERATORS = new Set([';', '|', '&', '<', '>'])

function hasBackslashEscapedOperator(command: string): boolean {
  let inSingleQuote = false
  let inDoubleQuote = false

  for (let i = 0; i < command.length; i++) {
    const char = command[i]

    // 反斜杠先处理，且无条件跳过被转义字符（含双引号内的 \\），否则引号
    // 状态会失同步
    if (char === '\\' && !inSingleQuote) {
      if (!inDoubleQuote) {
        const nextChar = command[i + 1]
        if (nextChar && SHELL_OPERATORS.has(nextChar)) {
          return true
        }
      }
      i++
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }
    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }
  }

  return false
}

// 移植 validateBraceExpansion：未引用 {a,b} / {1..5} 花括号展开。bash 展开
// 而字符串校验器看到的是字面量 —— 经典绕过原语。含三个子检查：
// 1) 引号剥离后闭合花括号多于开括号（说明有引号包裹的 { 被剥掉，深度匹配
//    不可信）
// 2) 原文中未引用 { 与引号包裹的单花括号（'{'/"{"）共存
// 3) 深度匹配扫描：外层花括号对内存在顶层 , 或 ..
function checkBraceExpansion(
  fullyUnquotedPreStrip: string,
  originalCommand: string,
): BashSafetyResult {
  const content = fullyUnquotedPreStrip

  let unescapedOpenBraces = 0
  let unescapedCloseBraces = 0
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '{' && !isEscapedAtPosition(content, i)) {
      unescapedOpenBraces++
    } else if (content[i] === '}' && !isEscapedAtPosition(content, i)) {
      unescapedCloseBraces++
    }
  }
  if (unescapedOpenBraces > 0 && unescapedCloseBraces > unescapedOpenBraces) {
    return violation(
      'braceExpansion',
      'Command has excess closing braces after quote stripping, indicating possible brace expansion obfuscation',
    )
  }

  if (unescapedOpenBraces > 0 && /['"][{}]['"]/.test(originalCommand)) {
    return violation(
      'braceExpansion',
      'Command contains quoted brace character inside brace context (potential brace expansion obfuscation)',
    )
  }

  for (let i = 0; i < content.length; i++) {
    if (content[i] !== '{') continue
    if (isEscapedAtPosition(content, i)) continue

    let depth = 1
    let matchingClose = -1
    for (let j = i + 1; j < content.length; j++) {
      const ch = content[j]
      if (ch === '{' && !isEscapedAtPosition(content, j)) {
        depth++
      } else if (ch === '}' && !isEscapedAtPosition(content, j)) {
        depth--
        if (depth === 0) {
          matchingClose = j
          break
        }
      }
    }

    if (matchingClose === -1) continue

    let innerDepth = 0
    for (let k = i + 1; k < matchingClose; k++) {
      const ch = content[k]
      if (ch === '{' && !isEscapedAtPosition(content, k)) {
        innerDepth++
      } else if (ch === '}' && !isEscapedAtPosition(content, k)) {
        innerDepth--
      } else if (innerDepth === 0) {
        if (
          ch === ',' ||
          (ch === '.' && k + 1 < matchingClose && content[k + 1] === '.')
        ) {
          return violation(
            'braceExpansion',
            'Command contains brace expansion that could alter command parsing',
          )
        }
      }
    }
  }

  return SAFE
}

// Unicode 空白：部分分词器视为词分隔符而 bash 视为字面量
const UNICODE_WS_RE =
  /[\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

const HEREDOC_IN_SUBSTITUTION = /\$\(.*<</

/**
 * Detects well-formed $(cat <<'DELIM'...DELIM) heredoc substitution patterns.
 * Returns the command with matched heredocs stripped, or null if none found.
 */
export function stripSafeHeredocSubstitutions(command: string): string | null {
  if (!HEREDOC_IN_SUBSTITUTION.test(command)) return null

  const heredocPattern =
    /\$\(cat[ \t]*<<(-?)[ \t]*(?:'+([A-Za-z_]\w*)'+|\\([A-Za-z_]\w*))/g
  let result = command
  let found = false
  let match: RegExpExecArray | null
  const ranges: Array<{ start: number; end: number }> = []
  while ((match = heredocPattern.exec(command)) !== null) {
    if (match.index > 0 && command[match.index - 1] === '\\') continue
    const delimiter = match[2] || match[3]
    if (!delimiter) continue
    const isDash = match[1] === '-'
    const operatorEnd = match.index + match[0].length

    const afterOperator = command.slice(operatorEnd)
    const openLineEnd = afterOperator.indexOf('\n')
    if (openLineEnd === -1) continue
    if (!/^[ \t]*$/.test(afterOperator.slice(0, openLineEnd))) continue

    const bodyStart = operatorEnd + openLineEnd + 1
    const bodyLines = command.slice(bodyStart).split('\n')
    for (let i = 0; i < bodyLines.length; i++) {
      const rawLine = bodyLines[i]!
      const line = isDash ? rawLine.replace(/^\t*/, '') : rawLine
      if (line.startsWith(delimiter)) {
        const after = line.slice(delimiter.length)
        let closePos = -1
        if (/^[ \t]*\)/.test(after)) {
          const lineStart =
            bodyStart +
            bodyLines.slice(0, i).join('\n').length +
            (i > 0 ? 1 : 0)
          closePos = command.indexOf(')', lineStart)
        } else if (after === '') {
          const nextLine = bodyLines[i + 1]
          if (nextLine !== undefined && /^[ \t]*\)/.test(nextLine)) {
            const nextLineStart =
              bodyStart + bodyLines.slice(0, i + 1).join('\n').length + 1
            closePos = command.indexOf(')', nextLineStart)
          }
        }
        if (closePos !== -1) {
          ranges.push({ start: match.index, end: closePos + 1 })
          found = true
        }
        break
      }
    }
  }
  if (!found) return null
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i]!
    result = result.slice(0, r.start) + result.slice(r.end)
  }
  return result
}

/** Detection-only check: does the command contain a safe heredoc substitution? */
export function hasSafeHeredocSubstitution(command: string): boolean {
  return stripSafeHeredocSubstitutions(command) !== null
}

function isSafeHeredoc(
  command: string,
  options: CheckBashSafetyOptions,
): boolean {
  if (!HEREDOC_IN_SUBSTITUTION.test(command)) return false

  const heredocPattern =
    /\$\(cat[ \t]*<<(-?)[ \t]*(?:'+([A-Za-z_]\w*)'+|\\([A-Za-z_]\w*))/g
  let match: RegExpExecArray | null
  const safeHeredocs: Array<{
    start: number
    operatorEnd: number
    delimiter: string
    isDash: boolean
  }> = []

  while ((match = heredocPattern.exec(command)) !== null) {
    const delimiter = match[2] || match[3]
    if (delimiter) {
      safeHeredocs.push({
        start: match.index,
        operatorEnd: match.index + match[0].length,
        delimiter,
        isDash: match[1] === '-',
      })
    }
  }
  if (safeHeredocs.length === 0) return false

  const verified: Array<{ start: number; end: number }> = []
  for (const { start, operatorEnd, delimiter, isDash } of safeHeredocs) {
    const afterOperator = command.slice(operatorEnd)
    const openLineEnd = afterOperator.indexOf('\n')
    if (openLineEnd === -1) return false
    const openLineTail = afterOperator.slice(0, openLineEnd)
    if (!/^[ \t]*$/.test(openLineTail)) return false

    const bodyStart = operatorEnd + openLineEnd + 1
    const bodyLines = command.slice(bodyStart).split('\n')

    let closingLineIdx = -1
    let closeParenLineIdx = -1
    let closeParenColIdx = -1

    for (let i = 0; i < bodyLines.length; i++) {
      const rawLine = bodyLines[i]!
      const line = isDash ? rawLine.replace(/^\t*/, '') : rawLine

      if (line === delimiter) {
        closingLineIdx = i
        const nextLine = bodyLines[i + 1]
        if (nextLine === undefined) return false
        const parenMatch = nextLine.match(/^([ \t]*)\)/)
        if (!parenMatch) return false
        closeParenLineIdx = i + 1
        closeParenColIdx = parenMatch[1]!.length
        break
      }

      if (line.startsWith(delimiter)) {
        const afterDelim = line.slice(delimiter.length)
        const parenMatch = afterDelim.match(/^([ \t]*)\)/)
        if (parenMatch) {
          closingLineIdx = i
          closeParenLineIdx = i
          const tabPrefix = isDash ? (rawLine.match(/^\t*/)?.[0] ?? '') : ''
          closeParenColIdx =
            tabPrefix.length + delimiter.length + parenMatch[1]!.length
          break
        }
        if (/^[)}`|&;(<>]/.test(afterDelim)) {
          return false
        }
      }
    }

    if (closingLineIdx === -1) return false

    let endPos = bodyStart
    for (let i = 0; i < closeParenLineIdx; i++) {
      endPos += bodyLines[i]!.length + 1
    }
    endPos += closeParenColIdx + 1
    verified.push({ start, end: endPos })
  }

  for (const outer of verified) {
    for (const inner of verified) {
      if (inner === outer) continue
      if (inner.start > outer.start && inner.start < outer.end) {
        return false
      }
    }
  }

  const sortedVerified = [...verified].sort((a, b) => b.start - a.start)
  let remaining = command
  for (const { start, end } of sortedVerified) {
    remaining = remaining.slice(0, start) + remaining.slice(end)
  }

  if (remaining.trim().length > 0) {
    const firstHeredocStart = Math.min(...verified.map(v => v.start))
    if (command.slice(0, firstHeredocStart).trim().length === 0) {
      return false
    }
  }

  if (!/^[a-zA-Z0-9 \t"'.\-/_@=,:+~]*$/.test(remaining)) return false

  return checkBashCommandSafety(remaining, {
    enableEarlyAllowFastPaths: true,
    checkMalformedTokens: options.checkMalformedTokens,
  }).safe
}

function checkGitCommitEarly(
  originalCommand: string,
  baseCommand: string,
): 'passthrough' | BashSafetyResult {
  if (baseCommand !== 'git' || !/^git\s+commit\s+/.test(originalCommand)) {
    return 'passthrough'
  }
  if (originalCommand.includes('\\')) {
    return 'passthrough'
  }

  const messageMatch = originalCommand.match(
    /^git[ \t]+commit[ \t]+[^;&|`$<>()\n\r]*?-m[ \t]+(["'])([\s\S]*?)\1(.*)$/,
  )
  if (!messageMatch) return 'passthrough'

  const [, quote, messageContent, remainder] = messageMatch
  if (quote === '"' && messageContent && /\$\(|`|\$\{/.test(messageContent)) {
    return violation(
      'commandSubstitution',
      'Git commit message contains command substitution patterns',
    )
  }
  if (remainder && /[;|&()`]|\$\(|\$\{/.test(remainder)) {
    return 'passthrough'
  }
  if (remainder) {
    let unquoted = ''
    let inSQ = false
    let inDQ = false
    for (let i = 0; i < remainder.length; i++) {
      const c = remainder[i]
      if (c === "'" && !inDQ) {
        inSQ = !inSQ
        continue
      }
      if (c === '"' && !inSQ) {
        inDQ = !inDQ
        continue
      }
      if (!inSQ && !inDQ) unquoted += c
    }
    if (/[<>]/.test(unquoted)) {
      return 'passthrough'
    }
  }
  if (messageContent && messageContent.startsWith('-')) {
    return violation(
      'obfuscatedFlags',
      'Command contains quoted characters in flag names',
    )
  }
  return {
    safe: true,
    reason: 'Git commit with simple quoted message is allowed',
  }
}

/**
 * 检查一条 bash 命令是否含有需要人工确认的注入/危险模式。
 *
 * 非解析差异型命中（`newlines`、`inputRedirection`、`outputRedirection`）会推迟到
 * 全部解析差异型检查（如 `\;`、花括号混淆、畸形 token）之后返回，防止攻击者用
 * 普通 `>` 重定向短路掉后面的解析差异拦截。
 */
export function checkBashCommandSafety(
  command: string,
  options: CheckBashSafetyOptions = {},
): BashSafetyResult {
  // 空命令是安全的（移植 validateEmpty）
  if (!command.trim()) {
    return { safe: true, reason: 'Empty command is safe' }
  }

  // 1. 控制字符（最先检查，会干扰后续所有校验器）
  if (CONTROL_CHAR_RE.test(command)) {
    return violation(
      'controlCharacters',
      'Command contains non-printable control characters that could be used to bypass security checks',
    )
  }

  // 2. 单引号内反斜杠解析差异
  if (hasSingleQuoteBackslashPattern(command)) {
    return violation(
      'singleQuoteBackslash',
      'Command contains single-quoted backslash pattern that could bypass security checks',
    )
  }

  // 3. 不完整命令片段（移植 validateIncompleteCommands）
  if (/^\s*\t/.test(command)) {
    return violation(
      'incompleteCommand',
      'Command appears to be an incomplete fragment (starts with tab)',
    )
  }
  if (command.trim().startsWith('-')) {
    return violation(
      'incompleteCommand',
      'Command appears to be an incomplete fragment (starts with flags)',
    )
  }
  if (/^\s*(&&|\|\||;|>>?|<)/.test(command)) {
    return violation(
      'incompleteCommand',
      'Command appears to be a continuation line (starts with operator)',
    )
  }

  const baseCommand = command.split(' ')[0] || ''

  if (options.enableEarlyAllowFastPaths) {
    if (HEREDOC_IN_SUBSTITUTION.test(command) && isSafeHeredoc(command, options)) {
      return {
        safe: true,
        reason: 'Safe command substitution: cat with quoted/escaped heredoc delimiter',
      }
    }
    const gitCommitResult = checkGitCommitEarly(command, baseCommand)
    if (gitCommitResult !== 'passthrough') {
      return gitCommitResult
    }
  }

  const { withDoubleQuotes, fullyUnquoted, unquotedKeepQuoteChars } =
    options.quoteContext ??
    extractQuotedContent(options.processedCommand ?? command, baseCommand === 'jq')
  const unquotedContent = withDoubleQuotes
  const fullyUnquotedContent = stripSafeRedirections(fullyUnquoted)
  const fullyUnquotedPreStrip = fullyUnquoted

  // 4. jq 危险面（移植 validateJqCommand）：system() 与读文件/加载模块 flag
  if (baseCommand === 'jq') {
    if (/\bsystem\s*\(/.test(command)) {
      return violation(
        'jqDangerousFunction',
        'jq command contains system() function which executes arbitrary commands',
      )
    }
    const afterJq = command.substring(3).trim()
    if (
      /(?:^|\s)(?:-f\b|--from-file|--rawfile|--slurpfile|-L\b|--library-path)/.test(
        afterJq,
      )
    ) {
      return violation(
        'jqDangerousFunction',
        'jq command contains dangerous flags that could execute code or read arbitrary files',
      )
    }
  }

  // 5. 混淆 flag（移植 validateObfuscatedFlags 的正则组）
  const obfuscated = checkObfuscatedFlags(command, baseCommand, fullyUnquotedContent)
  if (!obfuscated.safe) return obfuscated

  // 6. 引号参数中的 shell 元字符（移植 validateShellMetacharacters）
  if (/(?:^|\s)["'][^"']*[;&][^"']*["'](?:\s|$)/.test(unquotedContent)) {
    return violation(
      'shellMetacharacters',
      'Command contains shell metacharacters (;, |, or &) in arguments',
    )
  }
  const globPatterns = [
    /-name\s+["'][^"']*[;|&][^"']*["']/,
    /-path\s+["'][^"']*[;|&][^"']*["']/,
    /-iname\s+["'][^"']*[;|&][^"']*["']/,
  ]
  if (globPatterns.some(p => p.test(unquotedContent))) {
    return violation(
      'shellMetacharacters',
      'Command contains shell metacharacters (;, |, or &) in arguments',
    )
  }
  if (/-regex\s+["'][^"']*[;&][^"']*["']/.test(unquotedContent)) {
    return violation(
      'shellMetacharacters',
      'Command contains shell metacharacters (;, |, or &) in arguments',
    )
  }

  // 7. 危险上下文中的变量（移植 validateDangerousVariables）
  if (
    /[<>|]\s*\$[A-Za-z_]/.test(fullyUnquotedContent) ||
    /\$[A-Za-z_][A-Za-z0-9_]*\s*[|<>]/.test(fullyUnquotedContent)
  ) {
    return violation(
      'dangerousVariables',
      'Command contains variables in dangerous contexts (redirections or pipes)',
    )
  }

  // 8. 注释中的引号导致后续行被误判为引号内（移植 validateCommentQuoteDesync）
  const commentDesync = checkCommentQuoteDesync(command)
  if (!commentDesync.safe) return commentDesync

  // 9. 引号内换行 + 下一行以 # 开头（移植 validateQuotedNewline）
  const quotedNewline = checkQuotedNewline(command)
  if (!quotedNewline.safe) return quotedNewline

  // 10. 回车（移植 validateCarriageReturn）：双引号外的 \r 是分词差异点
  //     （JS \s 含 \r，bash 的 IFS 不含）——TZ=UTC\recho 攻击
  const carriageReturn = checkCarriageReturn(command)
  if (!carriageReturn.safe) return carriageReturn

  let deferredNonMisparsing: BashSafetyResult | null = null

  // 11. 换行分隔多命令（非 misparsing 命中：推迟返回，避免遮蔽后续解析差异检查）
  if (!options.allowCommandSeparatingNewlines) {
    const newlines = checkNewlines(fullyUnquotedPreStrip)
    if (!newlines.safe) deferredNonMisparsing = newlines
  }

  // 12. IFS 注入（移植 validateIFSInjection）
  if (/\$IFS|\$\{[^}]*IFS/.test(command)) {
    return violation(
      'ifsInjection',
      'Command contains IFS variable usage which could bypass security validation',
    )
  }

  // 13. /proc/*/environ（移植 validateProcEnvironAccess，防御纵深）
  if (/\/proc\/.*\/environ/.test(command)) {
    return violation(
      'procEnvironAccess',
      'Command accesses /proc/*/environ which could expose sensitive environment variables',
    )
  }

  // 14. 命令替换等危险模式（移植 validateDangerousPatterns）
  if (hasUnescapedChar(unquotedContent, '`')) {
    return violation(
      'commandSubstitution',
      'Command contains backticks (`) for command substitution',
    )
  }
  for (const { pattern, message } of COMMAND_SUBSTITUTION_PATTERNS) {
    if (pattern.test(unquotedContent)) {
      const code: BashSecurityCode =
        message.includes('process substitution')
          ? 'processSubstitution'
          : message.includes('equals expansion')
            ? 'zshEqualsExpansion'
            : 'commandSubstitution'
      return violation(code, `Command contains ${message}`)
    }
  }

  // 15. 重定向（非 misparsing 命中：推迟返回，避免 `\; ... > ./out` 短路绕过）
  if (deferredNonMisparsing === null && /</.test(fullyUnquotedContent)) {
    deferredNonMisparsing = violation(
      'inputRedirection',
      'Command contains input redirection (<) which could read sensitive files',
    )
  } else if (deferredNonMisparsing === null && />/.test(fullyUnquotedContent)) {
    deferredNonMisparsing = violation(
      'outputRedirection',
      'Command contains output redirection (>) which could write to arbitrary files',
    )
  }

  // 16. 反斜杠转义空白
  if (hasBackslashEscapedWhitespace(command)) {
    return violation(
      'backslashEscapedWhitespace',
      'Command contains backslash-escaped whitespace that could alter command parsing',
    )
  }

  // 17. 反斜杠转义运算符（已知误报：find . -exec cmd {} \; —— 用户确认一次即可）
  if (hasBackslashEscapedOperator(command)) {
    return violation(
      'backslashEscapedOperators',
      'Command contains a backslash before a shell operator (;, |, &, <, >) which can hide command structure',
    )
  }

  // 18. Unicode 空白
  if (UNICODE_WS_RE.test(command)) {
    return violation(
      'unicodeWhitespace',
      'Command contains Unicode whitespace characters that could cause parsing inconsistencies',
    )
  }

  // 19. 词中 #（移植 validateMidWordHash）：分词器把它当注释开头而 bash
  //     当字面量。排除 ${#（字符串长度语法）。
  const midWordHash = checkMidWordHash(unquotedKeepQuoteChars)
  if (!midWordHash.safe) return midWordHash

  // 20. 花括号展开
  const brace = checkBraceExpansion(fullyUnquotedPreStrip, command)
  if (!brace.safe) return brace

  // 21. Zsh 危险命令与 fc -e（移植 validateZshDangerousCommands）
  const zsh = checkZshDangerousCommands(command)
  if (!zsh.safe) return zsh

  // 22. 畸形 token + 命令分隔符（移植 validateMalformedTokenInjection /
  //     hasMalformedTokens）
  const malformed = options.checkMalformedTokens
    ? options.checkMalformedTokens(command)
    : checkMalformedTokenInjection(command)
  if (!malformed.safe) return malformed

  if (deferredNonMisparsing !== null) {
    return deferredNonMisparsing
  }

  return SAFE
}

/**
 * 移植 cli bashSecurity.ts validateMalformedTokenInjection + shellQuote.ts
 * hasMalformedTokens：整个检查以"存在命令分隔符（;、&&、||）"为前提，没有
 * 分隔符时直接放过（CLI 在 :1107 同样先判分隔符）。有分隔符时：
 * 1. 原文按 bash 语义的引号配平 —— 未闭合引号在 bash 是语法错误，但部分
 *    分词器会静默丢弃未匹配的引号继续解析
 * 2. 逐段分词并检查 token 的 {}()[] 配平 —— 不均衡的 token 说明分词与
 *    bash 不一致。分词失败的段跳过——那些段由前面的替换/运算符检查覆盖。
 *
 * 与 CLI 的实现差异：CLI 的分隔符来自 shell-quote 对原文的分词（会丢弃未闭合
 * 的引号，于是 `echo 'a;b` 里的 `;` 仍被识别为运算符）。这里的 fullyUnquoted
 * 会把未闭合引号之后的内容整体当作引号内容剥掉，导致漏判；所以引号不配平时
 * 改为在原文上找分隔符（过度匹配，只会更保守）。
 */
function checkMalformedTokenInjection(originalCommand: string): BashSafetyResult {
  // 引号配平（bash 语义：反斜杠转义下一个字符，单引号内无转义）
  let inSingle = false
  let inDouble = false
  let doubleCount = 0
  let singleCount = 0
  for (let i = 0; i < originalCommand.length; i++) {
    const c = originalCommand[i]
    if (c === '\\' && !inSingle) {
      i++
      continue
    }
    if (c === '"' && !inSingle) {
      doubleCount++
      inDouble = !inDouble
    } else if (c === "'" && !inDouble) {
      singleCount++
      inSingle = !inSingle
    }
  }
  const unbalancedQuotes = doubleCount % 2 !== 0 || singleCount % 2 !== 0

  const { fullyUnquoted } = extractQuotedContent(originalCommand)
  const hasSeparator = /;|&&|\|\|/.test(unbalancedQuotes ? originalCommand : fullyUnquoted)
  if (!hasSeparator) {
    return SAFE
  }

  if (unbalancedQuotes) {
    return violation(
      'malformedTokenInjection',
      'Command contains unterminated quotes that could be misinterpreted',
    )
  }

  for (const segment of splitShellSegments(originalCommand)) {
    const tokens = tokenizeShellWords(segment)
    if (tokens === null) continue
    for (const token of tokens) {
      const balanced = (open: string, close: string): boolean =>
        token.split(open).length - 1 === token.split(close).length - 1
      if (!balanced('{', '}') || !balanced('(', ')') || !balanced('[', ']')) {
        return violation(
          'malformedTokenInjection',
          'Command contains ambiguous syntax with command separators that could be misinterpreted',
        )
      }
    }
  }
  return SAFE
}

// ---------------------------------------------------------------------------
// 各子检查（从主入口抽出以保持可读；语义均移植自 CLI 同名 validator）
// ---------------------------------------------------------------------------

/** 移植 validateObfuscatedFlags。 */
function checkObfuscatedFlags(
  originalCommand: string,
  baseCommand: string,
  fullyUnquotedContent: string,
): BashSafetyResult {
  // 简单 echo（无运算符）没有危险 flag
  const hasShellOperators = /[|&;]/.test(originalCommand)
  if (baseCommand === 'echo' && !hasShellOperators) {
    return SAFE
  }

  // ANSI-C 引用 $'...' 可用转义序列编码任意字符
  if (/\$'[^']*'/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains ANSI-C quoting which can hide characters',
    )
  }

  // locale 引用 $"..."
  if (/\$"[^"]*"/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains locale quoting which can hide characters',
    )
  }

  // 空 ANSI-C/locale 引用后接 dash：$''-exec、$""-exec
  if (/\$['"]{2}\s*-/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains empty special quotes before dash (potential bypass)',
    )
  }

  // 任意空引号对序列后接 dash：''-、""-、''""-…
  if (/(?:^|\s)(?:''|"")+\s*-/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains empty quotes before dash (potential bypass)',
    )
  }

  // 同质空引号对紧邻带引号的 dash："""-f" 在 bash 中拼成 -f
  if (/(?:""|'')+['"]-/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains empty quote pair adjacent to quoted dash (potential flag obfuscation)',
    )
  }

  // 词首 3+ 连续引号（更广的安全网）
  if (/(?:^|\s)['"]{3,}/.test(originalCommand)) {
    return violation(
      'obfuscatedFlags',
      'Command contains consecutive quote characters at word start (potential obfuscation)',
    )
  }

  // 主扫描：引号外「空白+引号+dash 开头的内容」与「空白+dash 且 flag 内
  // 含引号字符」两种混淆
  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < originalCommand.length - 1; i++) {
    const currentChar = originalCommand[i]
    const nextChar = originalCommand[i + 1]

    if (escaped) {
      escaped = false
      continue
    }

    // 单引号内反斜杠是字面量（bash 语义）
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

    if (inSingleQuote || inDoubleQuote) {
      continue
    }

    // 空白后接引号，引号内容疑似 flag
    if (currentChar && nextChar && /\s/.test(currentChar) && /['"`]/.test(nextChar)) {
      const quoteChar = nextChar
      let j = i + 2
      let insideQuote = ''
      while (j < originalCommand.length && originalCommand[j] !== quoteChar) {
        insideQuote += originalCommand[j]!
        j++
      }

      const charAfterQuote = originalCommand[j + 1]
      const hasFlagCharsInside = /^-+[a-zA-Z0-9$`]/.test(insideQuote)
      const FLAG_CONTINUATION_CHARS = /[a-zA-Z0-9\\${`-]/
      const hasFlagCharsContinuing =
        /^-+$/.test(insideQuote) &&
        charAfterQuote !== undefined &&
        FLAG_CONTINUATION_CHARS.test(charAfterQuote)
      // 相邻引号链："-""exec"、"""-… 拼成 -exec
      const hasFlagCharsInNextQuote =
        (insideQuote === '' || /^-+$/.test(insideQuote)) &&
        charAfterQuote !== undefined &&
        /['"`]/.test(charAfterQuote) &&
        (() => {
          let pos = j + 1
          let combinedContent = insideQuote
          while (
            pos < originalCommand.length &&
            /['"`]/.test(originalCommand[pos]!)
          ) {
            const segQuote = originalCommand[pos]!
            let end = pos + 1
            while (
              end < originalCommand.length &&
              originalCommand[end] !== segQuote
            ) {
              end++
            }
            const segment = originalCommand.slice(pos + 1, end)
            combinedContent += segment

            if (/^-+[a-zA-Z0-9$`]/.test(combinedContent)) return true

            const priorContent =
              segment.length > 0
                ? combinedContent.slice(0, -segment.length)
                : combinedContent
            if (/^-+$/.test(priorContent)) {
              if (/[a-zA-Z0-9$`]/.test(segment)) return true
            }

            if (end >= originalCommand.length) break
            pos = end + 1
          }
          if (
            pos < originalCommand.length &&
            FLAG_CONTINUATION_CHARS.test(originalCommand[pos]!)
          ) {
            if (/^-+$/.test(combinedContent) || combinedContent === '') {
              const following = originalCommand[pos]!
              if (following === '-') {
                return true
              }
              if (/[a-zA-Z0-9\\${`]/.test(following) && combinedContent !== '') {
                return true
              }
            }
            if (/^-/.test(combinedContent)) {
              return true
            }
          }
          return false
        })()
      if (
        j < originalCommand.length &&
        originalCommand[j] === quoteChar &&
        (hasFlagCharsInside || hasFlagCharsContinuing || hasFlagCharsInNextQuote)
      ) {
        return violation(
          'obfuscatedFlags',
          'Command contains quoted characters in flag names',
        )
      }
    }

    // 空白后接 dash：收集 flag 内容，内含引号字符即可疑
    if (currentChar && nextChar && /\s/.test(currentChar) && nextChar === '-') {
      let j = i + 1
      let flagContent = ''
      while (j < originalCommand.length) {
        const flagChar = originalCommand[j]
        if (!flagChar) break
        if (/[\s=]/.test(flagChar)) break
        if (/['"`]/.test(flagChar)) {
          // cut -d 的分隔符可以带引号（仅限 cut -d，防止 find -e"xec" 绕过）
          if (baseCommand === 'cut' && flagContent === '-d') {
            break
          }
          if (j + 1 < originalCommand.length) {
            const nextFlagChar = originalCommand[j + 1]
            if (nextFlagChar && !/[a-zA-Z0-9_'"-]/.test(nextFlagChar)) {
              break
            }
          }
        }
        flagContent += flagChar
        j++
      }
      if (flagContent.includes('"') || flagContent.includes("'")) {
        return violation(
          'obfuscatedFlags',
          'Command contains quoted characters in flag names',
        )
      }
    }
  }

  // 以引号开头的 flag："--"output、'-'-output
  if (/\s['"`]-/.test(fullyUnquotedContent)) {
    return violation(
      'obfuscatedFlags',
      'Command contains quoted characters in flag names',
    )
  }

  // ""--output 形式
  if (/['"`]{2}-/.test(fullyUnquotedContent)) {
    return violation(
      'obfuscatedFlags',
      'Command contains quoted characters in flag names',
    )
  }

  return SAFE
}

/** 移植 validateCommentQuoteDesync。 */
function checkCommentQuoteDesync(originalCommand: string): BashSafetyResult {
  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < originalCommand.length; i++) {
    const char = originalCommand[i]

    if (escaped) {
      escaped = false
      continue
    }

    if (inSingleQuote) {
      if (char === "'") inSingleQuote = false
      continue
    }

    if (char === '\\') {
      escaped = true
      continue
    }

    if (inDoubleQuote) {
      if (char === '"') inDoubleQuote = false
      continue
    }

    if (char === "'") {
      inSingleQuote = true
      continue
    }

    if (char === '"') {
      inDoubleQuote = true
      continue
    }

    // 未引用的 # 是注释起点；注释内的引号会让行级引号追踪器失同步
    if (char === '#') {
      const lineEnd = originalCommand.indexOf('\n', i)
      const commentText = originalCommand.slice(
        i + 1,
        lineEnd === -1 ? originalCommand.length : lineEnd,
      )
      if (/['"]/.test(commentText)) {
        return violation(
          'commentQuoteDesync',
          'Command contains quote characters inside a # comment which can desync quote tracking',
        )
      }
      if (lineEnd === -1) break
      i = lineEnd
    }
  }

  return SAFE
}

/** 移植 validateQuotedNewline。 */
function checkQuotedNewline(originalCommand: string): BashSafetyResult {
  if (!originalCommand.includes('\n') || !originalCommand.includes('#')) {
    return SAFE
  }

  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < originalCommand.length; i++) {
    const char = originalCommand[i]

    if (escaped) {
      escaped = false
      continue
    }

    if (char === '\\' && !inSingleQuote) {
      escaped = true
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }

    // 引号内换行：下一行若 trim 后以 # 开头，会被 stripCommentLines 整行
    // 剥掉，从而把参数/路径藏过行级检查
    if (char === '\n' && (inSingleQuote || inDoubleQuote)) {
      const lineStart = i + 1
      const nextNewline = originalCommand.indexOf('\n', lineStart)
      const lineEnd =
        nextNewline === -1 ? originalCommand.length : nextNewline
      const nextLine = originalCommand.slice(lineStart, lineEnd)
      if (nextLine.trim().startsWith('#')) {
        return violation(
          'quotedNewline',
          'Command contains a quoted newline followed by a #-prefixed line, which can hide arguments from line-based permission checks',
        )
      }
    }
  }

  return SAFE
}

/** 移植 validateCarriageReturn。 */
function checkCarriageReturn(originalCommand: string): BashSafetyResult {
  if (!originalCommand.includes('\r')) {
    return SAFE
  }

  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false
  for (let i = 0; i < originalCommand.length; i++) {
    const c = originalCommand[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (c === '\\' && !inSingleQuote) {
      escaped = true
      continue
    }
    if (c === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }
    if (c === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }
    if (c === '\r' && !inDoubleQuote) {
      return violation(
        'carriageReturn',
        'Command contains carriage return (\\r) which shell tokenizers and bash tokenize differently',
      )
    }
  }

  return SAFE
}

/** 移植 validateNewlines（无 lookbehind 的等价实现）。 */
function checkNewlines(fullyUnquotedPreStrip: string): BashSafetyResult {
  if (!/[\n\r]/.test(fullyUnquotedPreStrip)) {
    return SAFE
  }

  for (let i = 0; i < fullyUnquotedPreStrip.length; i++) {
    const c = fullyUnquotedPreStrip[i]
    if (c !== '\n' && c !== '\r') continue
    // 换行/回车后跟非空白 = 疑似另一条命令；但「空白 + 反斜杠 + 换行」是
    // 安全的行延续（bash 会把两者都删掉），不报
    let j = i + 1
    while (
      j < fullyUnquotedPreStrip.length &&
      /\s/.test(fullyUnquotedPreStrip[j]!)
    ) {
      j++
    }
    if (j >= fullyUnquotedPreStrip.length) continue
    // 检查是否行延续：紧挨换行前的两个字符是「空白 + 反斜杠」
    const isContinuation = i >= 2 &&
      fullyUnquotedPreStrip[i - 1] === '\\' &&
      /\s/.test(fullyUnquotedPreStrip[i - 2]!)
    if (!isContinuation) {
      return violation(
        'newlines',
        'Command contains newlines that could separate multiple commands',
      )
    }
  }

  return SAFE
}

/** 移植 validateMidWordHash。 */
function checkMidWordHash(unquotedKeepQuoteChars: string): BashSafetyResult {
  // 行续拼接后的版本也要查：拼接前 # 前面是 \n（词首），拼接后前面是
  // 非空白字符（词中），差异在拼接后的文本上才显现
  const joined = unquotedKeepQuoteChars.replace(/\\+\n/g, match => {
    const backslashCount = match.length - 1
    return backslashCount % 2 === 1 ? '\\'.repeat(backslashCount - 1) : match
  })

  const hasMidWordHash = (text: string): boolean => {
    for (let i = 1; i < text.length; i++) {
      if (text[i] !== '#') continue
      const prev = text[i - 1]!
      if (/\s/.test(prev)) continue
      // 排除 ${#（字符串长度语法）
      if (prev === '{' && text[i - 2] === '$') continue
      return true
    }
    return false
  }

  if (hasMidWordHash(unquotedKeepQuoteChars) || hasMidWordHash(joined)) {
    return violation(
      'midWordHash',
      'Command contains mid-word # which is parsed differently by shell tokenizers vs bash',
    )
  }
  return SAFE
}

/** 移植 validateZshDangerousCommands（含 fc -e）。 */
function checkZshDangerousCommands(originalCommand: string): BashSafetyResult {
  const trimmed = originalCommand.trim()
  const tokens = trimmed.split(/\s+/)
  let baseCmd = ''
  for (const token of tokens) {
    if (/^[A-Za-z_]\w*=/.test(token)) continue
    if (ZSH_PRECOMMAND_MODIFIERS.has(token)) continue
    baseCmd = token
    break
  }

  if (ZSH_DANGEROUS_COMMANDS.has(baseCmd)) {
    return violation(
      'zshDangerousCommand',
      `Command uses Zsh-specific '${baseCmd}' which can bypass security checks`,
    )
  }

  // fc -e 通过编辑器执行任意命令（无 -e 的 fc 只是列历史）
  if (baseCmd === 'fc' && /\s-\S*e/.test(trimmed)) {
    return violation(
      'zshDangerousCommand',
      "Command uses 'fc -e' which can execute arbitrary commands via editor",
    )
  }

  return SAFE
}
