/**
 * Bash 两级信任（时长 → 范围），自 CLI 下沉的纯函数，供 CLI 与插件宿主共用：
 * - 命令族（family）提取：原 cli/src/utils/permissions/commandFamily.ts；
 * - 范围选项矩阵：原 cli/src/components/permissions/BashPermissionRequest/bashTrustScopeOptions.ts；
 * - deriveBashTrustInput：插件宿主没有 CLI 后端的 suggestions，按命令本身推导同样的输入。
 *
 * 保持无依赖（不引 fs/React/bun:bundle），可在 webview 与 vitest 中直接使用。
 */

import { isBashCommandReadOnly } from './bashReadOnly.js'
import { splitShellSegments } from './shellLex.js'
import { escapeRuleContent } from './rules.js'

// ---------------------------------------------------------------------------
// 命令族
// ---------------------------------------------------------------------------

/**
 * 永不作为命令族提供的命令名：shell 解释器、会执行参数的包装器、提权命令。
 * `bash:*`、`sudo:*` 这类规则等价于 `Bash(*)`。
 * 与 cli/src/tools/BashTool/bashPermissions.ts 的 BARE_SHELL_PREFIXES 保持一致，
 * tests/cli-bash-session-trust.test.ts 断言两者相同。
 */
export const FAMILY_BLOCKLIST: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'csh',
  'tcsh',
  'ksh',
  'dash',
  'cmd',
  'powershell',
  'pwsh',
  // 把参数当命令执行的包装器
  'env',
  'xargs',
  // checkSemantics 会剥离的包装器，信任它们约等于信任一切
  'nice',
  'stdbuf',
  'nohup',
  'timeout',
  'time',
  // 提权
  'sudo',
  'doas',
  'pkexec',
])

/** 前置环境变量赋值（VAR=value）。 */
const ENV_VAR_ASSIGN_RE = /^[A-Za-z_]\w*=/

/** 可作为命令族的命令名形状：`foo` / `foo-bar`，排除路径、参数与数字。 */
const FAMILY_NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

/**
 * 从命令或规则内容（如 `npm run:*`）提取命令族名；无法安全推导时返回 null。
 * 安全：出现前置环境变量赋值即拒绝，不判断哪些赋值无害。
 */
export function getCommandFamilyName(commandOrRule: string): string | null {
  const tokens = commandOrRule.trim().split(/\s+/).filter(Boolean)
  const first = tokens[0]
  if (!first || ENV_VAR_ASSIGN_RE.test(first)) {
    return null
  }
  // 去掉旧式 `:*` 前缀标记，使规则内容也能作为输入
  const name = first.endsWith(':*') ? first.slice(0, -2) : first
  if (!FAMILY_NAME_RE.test(name) || FAMILY_BLOCKLIST.has(name)) {
    return null
  }
  return name
}

/** 命令族名转为授予它的规则内容，如 `npm` → `npm:*`。 */
export function familyRuleContent(familyName: string): string {
  return `${familyName}:*`
}

/** 命令族的展示形式，如 `npm` → `npm *`。 */
export function familyLabel(familyName: string): string {
  return `${familyName} *`
}

/**
 * 推导一次请求可提供的命令族（去重、保持首次出现顺序）。
 * 安全：任一部分推导不出命令族时整体返回 []，不只信任能推导的那部分。
 */
export function getCommandFamilies(commands: readonly string[]): string[] {
  const families: string[] = []
  for (const command of commands) {
    const family = getCommandFamilyName(command)
    if (family === null) {
      return []
    }
    if (!families.includes(family)) {
      families.push(family)
    }
  }
  return families
}

/** 多个命令族的提示文案，如 `npm *, cargo *`。 */
export function formatFamilyList(familyNames: readonly string[]): string {
  return familyNames.map(familyLabel).join(', ')
}

// ---------------------------------------------------------------------------
// 范围选项矩阵
// ---------------------------------------------------------------------------

export type BashTrustDuration = 'session' | 'persist'

export type BashTrustScope =
  | 'full-command'
  | 'base-command'
  | 'entire-tool'
  | 'custom'

export type BashTrustScopeChoice = {
  scope: BashTrustScope
  label: string
  /** 要授予的规则内容。空数组表示不带内容的规则，即整个工具；undefined 表示由调用方提供（custom）。 */
  ruleContents?: string[]
  /** 授权覆盖范围的预览，显示在选项旁。 */
  description: string
}

export type BashTrustScopeInput = {
  duration: BashTrustDuration
  /** 精确匹配本次调用的规则内容；复合命令时为按子命令拆出的规则，避免生成永不再命中的整串规则。 */
  exactRuleContent: string
  /** 本次请求推导出的命令族，如 ['curl', 'head']。 */
  families: string[]
  /** 可编辑的前缀规则（如 `npm run:*`）；复合命令无法用单条前缀表示时为 undefined。 */
  prefixRule: string | undefined
}

export function formatRulePreview(ruleContents: string[]): string {
  if (ruleContents.length === 0) {
    return 'Bash(*) — every shell command'
  }
  return ruleContents.map(content => `Bash(${content})`).join(', ')
}

export function computeBashTrustScopeChoices({
  duration,
  exactRuleContent,
  families,
  prefixRule,
}: BashTrustScopeInput): BashTrustScopeChoice[] {
  const choices: BashTrustScopeChoice[] = [
    {
      scope: 'full-command',
      label: 'Full command',
      ruleContents: [exactRuleContent],
      description: formatRulePreview([exactRuleContent]),
    },
  ]

  // 基础命令：优先命令族规则（`curl:*`），否则用前缀规则（`npm run:*`）；
  // 两者都没有时不提供，避免悄悄放宽到无法命名的范围。
  const baseRuleContents =
    families.length > 0
      ? families.map(familyRuleContent)
      : prefixRule
        ? [prefixRule]
        : []
  if (baseRuleContents.length > 0 && baseRuleContents[0] !== exactRuleContent) {
    choices.push({
      scope: 'base-command',
      label: 'Base command',
      ruleContents: baseRuleContents,
      description: formatRulePreview(baseRuleContents),
    })
  }

  // 整个工具只允许会话级：落盘后就是被视为等同 bypass 的 `Bash`/`Bash(*)` 规则。
  if (duration === 'session') {
    choices.push({
      scope: 'entire-tool',
      label: 'Entire tool',
      ruleContents: [],
      description: formatRulePreview([]),
    })
  }

  if (prefixRule !== undefined) {
    choices.push({
      scope: 'custom',
      label: 'Custom rule',
      description: 'edit the rule content',
    })
  }

  return choices
}

// ---------------------------------------------------------------------------
// 插件宿主侧推导
// ---------------------------------------------------------------------------

/** 审批卡片展示两级信任所需的输入，由宿主随 confirmation_request 下发。 */
export type BashTrustInput = {
  exactRuleContent: string
  families: string[]
  prefixRule?: string
}

/** 子命令形状：小写字母数字，可带连字符（commit、run、compose）。 */
const SUBCOMMAND_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/

/**
 * 把原命令转成「字面匹配」的规则内容：命令含 `*` 时转义 `\\` 与 `*`，
 * 避免匹配器把原命令里的 `*` 当通配符而放宽授权（如 `rm -f build/*.tmp`）。
 * 不含 `*` 时原样返回，保持既有精确规则不变。
 */
export function literalRuleContent(command: string): string {
  if (!command.includes('*')) return command
  return command.replace(/\\/g, '\\\\').replace(/\*/g, '\\*')
}

/**
 * 简单命令的前缀规则，对齐 CLI getSimpleCommandPrefix → getFirstWordPrefix → 原命令：
 * 能取「命令 + 子命令」就取两词前缀，否则取首词前缀，都不行时退回原命令（精确规则）。
 * 前置环境变量一律不剥离，直接退回原命令（比 CLI 的安全变量白名单更保守）。
 */
function simplePrefixRule(command: string): string {
  const tokens = command.trim().split(/\s+/).filter(Boolean)
  const first = tokens[0]
  if (!first || ENV_VAR_ASSIGN_RE.test(first)) return literalRuleContent(command.trim())
  const second = tokens[1]
  if (second && SUBCOMMAND_RE.test(second) && FAMILY_NAME_RE.test(first) && !FAMILY_BLOCKLIST.has(first)) {
    return `${first} ${second}:*`
  }
  if (FAMILY_NAME_RE.test(first) && !FAMILY_BLOCKLIST.has(first)) {
    return `${first}:*`
  }
  return literalRuleContent(command.trim())
}

/**
 * 按命令推导两级信任的输入；命令为空或无法用单条规则表示时返回 undefined（不提供信任选项）。
 *
 * 复合命令对齐 CLI 后端的处理：只读子命令已会被自动放行，不参与推导；
 * - 只剩一个需审批的子命令：精确规则为该子命令本身，可编辑前缀由它推导；
 * - 剩多个：返回 undefined，不提供信任选项；
 * - 全部只读：按整行处理（只剩一段时同上，否则同样返回 undefined）。
 */
export function deriveBashTrustInput(command: string): BashTrustInput | undefined {
  const whole = command.trim()
  if (!whole) return undefined
  const segments = splitShellSegments(whole).map(s => s.trim()).filter(Boolean)
  if (segments.length <= 1) {
    return {
      exactRuleContent: literalRuleContent(whole),
      families: getCommandFamilies([whole]),
      prefixRule: simplePrefixRule(whole),
    }
  }
  const needsApproval = segments.filter(s => !isBashCommandReadOnly(s))
  const relevant = needsApproval.length > 0 ? needsApproval : segments
  if (relevant.length === 1) {
    // 「完整命令」= 该子命令本身（复合命令按子命令匹配规则），不用前缀规则冒充
    const only = relevant[0]!
    return {
      exactRuleContent: literalRuleContent(only),
      families: getCommandFamilies([only]),
      prefixRule: simplePrefixRule(only),
    }
  }
  // 多个子命令需审批（含管道）：没有单条规则能表示本次请求，整行规则也不会再命中；
  // 对齐 CLI editablePrefix === undefined 时不提供两级信任。
  return undefined
}

/**
 * 宿主按用户所选范围解析出最终要写的规则字符串（`Bash(...)` 或裸 `Bash`）。
 * 选项不存在、persist 下选整个工具、自定义内容为空时返回 null（只批准本次，不记规则）。
 */
export function resolveBashTrustRules(
  toolName: string,
  input: BashTrustInput,
  duration: BashTrustDuration,
  scope: BashTrustScope,
  customRule?: string,
): string[] | null {
  const choices = computeBashTrustScopeChoices({
    duration,
    exactRuleContent: input.exactRuleContent,
    families: input.families,
    prefixRule: input.prefixRule,
  })
  const choice = choices.find(c => c.scope === scope)
  if (!choice) return null
  // 双重防护：整个工具只能是会话级
  if (choice.scope === 'entire-tool' && duration !== 'session') return null
  const contents =
    choice.scope === 'custom'
      ? [(customRule ?? '').trim()].filter(Boolean)
      : (choice.ruleContents ?? [])
  if (choice.scope === 'custom' && contents.length === 0) return null
  // 自定义规则持久化时不得只由通配符组成（`*`、`:*`、`**`、`* *` 等近似整个工具），否则绕过上面的会话级限制
  if (choice.scope === 'custom' && duration !== 'session' && /^[\s*:?]*$/.test(contents[0]!)) return null
  if (contents.length === 0) return [toolName]
  // 非自定义规则内容可能含转义反斜杠（如 `\\*`），需按规则字符串格式再转义一层，否则解析时会被还原丢失
  return contents.map(content => `${toolName}(${choice.scope === 'custom' ? content : escapeRuleContent(content)})`)
}
