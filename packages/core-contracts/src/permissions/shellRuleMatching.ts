/**
 * Shared permission rule matching utilities for shell-style tools.
 *
 * Pure functions for:
 * - Parsing permission rule content (exact / prefix / wildcard)
 * - Matching a command string against a parsed rule
 *
 * Ported from the upstream CLI (`cli/src/utils/permissions/shellRuleMatching.ts`),
 * with the CLI-specific `PermissionUpdate` suggestion helpers dropped — those
 * belong to the host's interactive layer, not the agent-core matching core.
 */

// Null-byte sentinel placeholders for wildcard pattern escaping — module-level
// so the RegExp objects are compiled once instead of per permission check.
const ESCAPED_STAR_PLACEHOLDER = '\x00ESCAPED_STAR\x00'
const ESCAPED_BACKSLASH_PLACEHOLDER = '\x00ESCAPED_BACKSLASH\x00'
const ESCAPED_STAR_PLACEHOLDER_RE = new RegExp(ESCAPED_STAR_PLACEHOLDER, 'g')
const ESCAPED_BACKSLASH_PLACEHOLDER_RE = new RegExp(
  ESCAPED_BACKSLASH_PLACEHOLDER,
  'g',
)

/**
 * Parsed permission rule discriminated union.
 */
export type ShellPermissionRule =
  | { type: 'exact'; command: string }
  | { type: 'prefix'; prefix: string }
  | { type: 'wildcard'; pattern: string }

/**
 * Extract prefix from legacy `:*` syntax (e.g. `"npm:*"` -> `"npm"`).
 * Maintained for backwards compatibility.
 */
export function permissionRuleExtractPrefix(
  permissionRule: string,
): string | null {
  const match = permissionRule.match(/^(.+):\*$/)
  return match?.[1] ?? null
}

/**
 * Check if a pattern contains unescaped wildcards (not legacy `:*` syntax).
 * Returns true if the pattern contains `*` that are not escaped with `\` and
 * are not part of a trailing `:*`.
 */
export function hasWildcards(pattern: string): boolean {
  // A trailing `:*` is legacy prefix syntax, not a wildcard.
  if (pattern.endsWith(':*')) {
    return false
  }
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      // Count backslashes before this asterisk.
      let backslashCount = 0
      let j = i - 1
      while (j >= 0 && pattern[j] === '\\') {
        backslashCount++
        j--
      }
      // Even number of backslashes (including 0) → the asterisk is unescaped.
      if (backslashCount % 2 === 0) {
        return true
      }
    }
  }
  return false
}

/**
 * Match a command against a wildcard pattern.
 * Wildcards (`*`) match any sequence of characters.
 * Use `\*` to match a literal asterisk and `\\` to match a literal backslash.
 */
export function matchWildcardPattern(
  pattern: string,
  command: string,
  caseInsensitive = false,
): boolean {
  const trimmedPattern = pattern.trim()

  // Process the pattern to handle escape sequences: \* and \\
  let processed = ''
  let i = 0
  while (i < trimmedPattern.length) {
    const char = trimmedPattern[i]
    if (char === '\\' && i + 1 < trimmedPattern.length) {
      const nextChar = trimmedPattern[i + 1]
      if (nextChar === '*') {
        processed += ESCAPED_STAR_PLACEHOLDER
        i += 2
        continue
      } else if (nextChar === '\\') {
        processed += ESCAPED_BACKSLASH_PLACEHOLDER
        i += 2
        continue
      }
    }
    processed += char
    i++
  }

  // Escape regex special characters except `*`.
  const escaped = processed.replace(/[.+?^${}()|[\]\\'"]/g, '\\$&')

  // Convert unescaped `*` to `.*` for wildcard matching.
  const withWildcards = escaped.replace(/\*/g, '.*')

  // Convert placeholders back to escaped regex literals.
  let regexPattern = withWildcards
    .replace(ESCAPED_STAR_PLACEHOLDER_RE, '\\*')
    .replace(ESCAPED_BACKSLASH_PLACEHOLDER_RE, '\\\\')

  // When a pattern ends with ' *' (space + the only unescaped wildcard), make
  // the trailing space-and-args optional so 'git *' matches both 'git add' and
  // bare 'git' — aligning wildcard semantics with prefix rules (git:*).
  const unescapedStarCount = (processed.match(/\*/g) || []).length
  if (regexPattern.endsWith(' .*') && unescapedStarCount === 1) {
    regexPattern = regexPattern.slice(0, -3) + '( .*)?'
  }

  // The 's' (dotAll) flag lets wildcards span embedded newlines (heredocs).
  const flags = 's' + (caseInsensitive ? 'i' : '')
  const regex = new RegExp(`^${regexPattern}$`, flags)
  return regex.test(command)
}

/**
 * Parse a permission rule content string into a structured rule object.
 */
export function parseShellPermissionRule(
  permissionRule: string,
): ShellPermissionRule {
  // Legacy `:*` prefix syntax first (backwards compatibility).
  const prefix = permissionRuleExtractPrefix(permissionRule)
  if (prefix !== null) {
    return { type: 'prefix', prefix }
  }
  // New wildcard syntax (contains `*` but not trailing `:*`).
  // 含转义星号 `\*` 的规则也走通配匹配：matchWildcardPattern 会把 `\*`/`\\` 还原为字面量，
  // 从而得到「含字面星号的精确匹配」；若落入 exact 分支会连反斜杠一起比较，永远不命中。
  if (hasWildcards(permissionRule) || permissionRule.includes('\\*')) {
    return { type: 'wildcard', pattern: permissionRule }
  }
  // Otherwise an exact match.
  return { type: 'exact', command: permissionRule }
}

/**
 * Match a command string against a single rule-content string.
 * Handles exact, legacy `prefix:*`, and `*` wildcard forms.
 */
export function commandMatchesRuleContent(
  command: string,
  ruleContent: string,
  caseInsensitive = false,
): boolean {
  const rule = parseShellPermissionRule(ruleContent)
  const cmd = command.trim()
  switch (rule.type) {
    case 'exact':
      return caseInsensitive
        ? cmd.toLowerCase() === rule.command.trim().toLowerCase()
        : cmd === rule.command.trim()
    case 'prefix': {
      const prefix = rule.prefix.trim()
      if (caseInsensitive) {
        const lc = cmd.toLowerCase()
        const lp = prefix.toLowerCase()
        return lc === lp || lc.startsWith(`${lp} `)
      }
      return cmd === prefix || cmd.startsWith(`${prefix} `)
    }
    case 'wildcard':
      return matchWildcardPattern(rule.pattern, cmd, caseInsensitive)
  }
}
