/**
 * Conservative shell lexical analysis shared by the permission rules.
 *
 * 移植自 CLI 的词法/字符串分析原语（不依赖 tree-sitter AST）：
 * - cli/src/utils/bash/shellQuote.ts 的 quote 语义（bash 语义：单引号内反斜杠
 *   是字面量；双引号内反斜杠只转义 \$ \` \" \\ 和换行）
 * - cli/src/tools/BashTool/bashSecurity.ts 的 extractQuotedContent /
 *   hasUnescapedChar / isEscapedAtPosition
 *
 * 与 CLI 的差异：CLI 用 shell-quote/npm 包做分词，再用一组守卫弥补其已知的
 * 解析差异（单引号内反斜杠 bug、未闭合引号静默丢弃等）。这里不引入该依赖，
 * 而是直接按 bash 语义写一个保守分词器：遇到任何无法安全判定的构造
 * （运算符、替换、未闭合引号、单引号内反斜杠、换行）返回 null —— 调用方
 * 一律 fail closed（不判只读 / 不做路径提取），与 CLI 守卫的失败方向一致。
 */

/**
 * 引号内容提取结果，字段含义对齐 CLI 的 extractQuotedContent：
 * - withDoubleQuotes：剥掉单引号内容，保留双引号内容
 * - fullyUnquoted：单/双引号内容都剥掉
 * - unquotedKeepQuoteChars：剥掉引号内容但保留引号字符本身
 */
export interface QuoteExtraction {
  withDoubleQuotes: string
  fullyUnquoted: string
  unquotedKeepQuoteChars: string
}

/**
 * 移植 cli/src/tools/BashTool/bashSecurity.ts extractQuotedContent（去掉 jq
 * 特例——jq 只影响危险 flag 正则的误报面，agent-core 走 fail-closed 方向，
 * 不需要把引号保留进分析内容）。
 */
export function extractQuotedContent(command: string, isJq = false): QuoteExtraction {
  let withDoubleQuotes = ''
  let fullyUnquoted = ''
  let unquotedKeepQuoteChars = ''
  let inSingleQuote = false
  let inDoubleQuote = false
  let escaped = false

  for (let i = 0; i < command.length; i++) {
    const char = command[i]

    if (escaped) {
      escaped = false
      if (!inSingleQuote) withDoubleQuotes += char
      if (!inSingleQuote && !inDoubleQuote) fullyUnquoted += char
      if (!inSingleQuote && !inDoubleQuote) unquotedKeepQuoteChars += char
      continue
    }

    if (char === '\\' && !inSingleQuote) {
      escaped = true
      if (!inSingleQuote) withDoubleQuotes += char
      if (!inSingleQuote && !inDoubleQuote) fullyUnquoted += char
      if (!inSingleQuote && !inDoubleQuote) unquotedKeepQuoteChars += char
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      unquotedKeepQuoteChars += char
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      unquotedKeepQuoteChars += char
      if (!isJq) continue
    }

    if (!inSingleQuote) withDoubleQuotes += char
    if (!inSingleQuote && !inDoubleQuote) fullyUnquoted += char
    if (!inSingleQuote && !inDoubleQuote) unquotedKeepQuoteChars += char
  }

  return { withDoubleQuotes, fullyUnquoted, unquotedKeepQuoteChars }
}

/**
 * 移植 cli bashSecurity.ts hasUnescapedChar：检查 content 中是否存在未转义
 * 的指定单字符（反斜杠转义其后一个字符）。
 */
export function hasUnescapedChar(content: string, char: string): boolean {
  if (char.length !== 1) {
    throw new Error('hasUnescapedChar only works with single characters')
  }
  let i = 0
  while (i < content.length) {
    if (content[i] === '\\' && i + 1 < content.length) {
      i += 2
      continue
    }
    if (content[i] === char) return true
    i++
  }
  return false
}

/**
 * 移植 cli bashSecurity.ts isEscapedAtPosition：pos 处的字符前面有奇数个
 * 连续反斜杠即视为被转义。
 */
export function isEscapedAtPosition(content: string, pos: number): boolean {
  let backslashCount = 0
  let i = pos - 1
  while (i >= 0 && content[i] === '\\') {
    backslashCount++
    i--
  }
  return backslashCount % 2 === 1
}

/**
 * 保守的 shell 分词：把一条简单命令切成 argv。
 *
 * 返回 null（调用方 fail closed）的情形：
 * - 未闭合的引号
 * - 单引号内出现反斜杠（bash 与 shell-quote 的已知解析差异点，宁可不判）
 * - 任何未引用的 shell 运算符/分隔符：; | & < > ( ) ` $ # 以及换行/回车
 * - 双引号内或未引用位置的 $ 或反引号（运行时会展开，词法层无法确定结果）
 *
 * glob 字符（* ? [ ]）和花括号保留在 token 中：只读判定有专门的
 * unquoted-expansion 检查拒绝它们，而路径提取需要看到 `*`（如 `rm -rf ./*`）。
 */
export function tokenizeShellWords(command: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  // 引号可以产生空 token（grep "" file），与 CLI shell-quote 行为一致地保留
  let tokenStarted = false
  let inSingleQuote = false
  let inDoubleQuote = false

  const flush = () => {
    if (tokenStarted) tokens.push(current)
    current = ''
    tokenStarted = false
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]

    if (inSingleQuote) {
      if (c === "'") {
        inSingleQuote = false
        continue
      }
      // bash 单引号内反斜杠是字面量；但这正是 shell-quote 解析差异点
      // （'\' 在 shell-quote 中不闭合引号）。保守起见解歧失败。
      if (c === '\\') return null
      current += c
      tokenStarted = true
      continue
    }

    if (inDoubleQuote) {
      if (c === '"') {
        inDoubleQuote = false
        continue
      }
      if (c === '\\') {
        const next = command[i + 1]
        // 双引号内只有 \$ \` \" \\ \<newline> 是转义；其余反斜杠是字面量
        if (next === '$' || next === '`' || next === '"' || next === '\\') {
          current += next
          tokenStarted = true
          i++
          continue
        }
        if (next === '\n') {
          i++
          continue
        }
        current += c
        tokenStarted = true
        continue
      }
      // 双引号内 $ 和反引号会展开 —— 词法层无法确定展开结果
      if (c === '$' || c === '`') return null
      current += c
      tokenStarted = true
      continue
    }

    // 未引用位置
    if (c === '\\') {
      const next = command[i + 1]
      if (next === undefined || next === '\n' || next === '\r') return null
      current += next
      tokenStarted = true
      i++
      continue
    }
    if (c === "'") {
      inSingleQuote = true
      tokenStarted = true
      continue
    }
    if (c === '"') {
      inDoubleQuote = true
      tokenStarted = true
      continue
    }
    if (c === ' ' || c === '\t') {
      flush()
      continue
    }
    // 运算符 / 替换 / 注释 / 命令分隔符：无法安全分词
    if (';|&<>()`$\n\r#'.includes(c)) return null
    current += c
    tokenStarted = true
  }

  if (inSingleQuote || inDoubleQuote) return null
  flush()
  return tokens
}

/**
 * 按 shell 控制运算符把复合命令切成段（引号/转义内不生效）。与
 * tools/executors.ts 的 splitShellCommandSegments 同语义；permission 层
 * 自有一份以保持该目录自包含（executors 不在本次可改范围内）。
 */
export function splitShellSegments(command: string): string[] {
  return splitShellSegmentsWithOperators(command).segments
}

/** 保留段间运算符，区分管道与普通命令列表；不改变原文及现有拆分入口。 */
export function splitShellSegmentsWithOperators(
  command: string,
): { segments: string[]; operators: string[] } {
  const segments: string[] = []
  const operators: string[] = []
  let current = ''
  let quote: string | null = null
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote !== null) {
      // 单引号内反斜杠是字面量；双引号内的转义引号不能结束引用。
      if (quote === '"' && c === '\\' && /["\\$`\n]/.test(command[i + 1] ?? '')) {
        current += c + command[i + 1]
        i++
        continue
      }
      if (c === quote) quote = null
      current += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      current += c
      continue
    }
    if (c === '\\') {
      current += c + (command[i + 1] ?? '')
      i++
      continue
    }
    if (c === '|') {
      const operator = command[i + 1] === '|' ? '||' : '|'
      if (operator === '||') i++
      operators.push(operator)
      segments.push(current)
      current = ''
      continue
    }
    if (c === '&' && command[i + 1] === '&') {
      i++
      operators.push('&&')
      segments.push(current)
      current = ''
      continue
    }
    if (c === ';' || c === '\n') {
      operators.push(c)
      segments.push(current)
      current = ''
      continue
    }
    current += c
  }
  segments.push(current)
  return { segments, operators }
}

/**
 * 移植 cli bashPermissions.ts stripCommentLines：剥掉整行注释（trim 后以 #
 * 开头的行）。全部行都是注释/空行时返回原命令。
 */
export function stripCommentLines(command: string): string {
  const lines = command.split('\n')
  const nonCommentLines = lines.filter(line => {
    const trimmed = line.trim()
    return trimmed !== '' && !trimmed.startsWith('#')
  })
  if (nonCommentLines.length === 0) return command
  return nonCommentLines.join('\n')
}

/** 环境变量赋值前缀（VAR=value）。移植 cli bashPermissions.ts。 */
export const ENV_VAR_ASSIGN_RE = /^[A-Za-z_]\w*=/
