/**
 * Bash 命令风险分级——唯一事实来源。
 *
 * 此前有三份互相不一致的实现：`packages/server/src/permissions/bashClassifier.ts`
 * 中实际生效的一份、`permissions/engine.ts` 里更粗糙的 `assessBashRisk`、
 * 以及 `packages/ui/src/utils/riskAssessment.ts`，导致不同层对"命令风险多高"
 * 给出不同答案。现把生效那份的规则合并到这里，其余两处改为委托本文件。
 *
 * 原因同时以机器可读的 code（供 WebView 做 i18n）和英文字符串（供日志与
 * 未本地化的宿主）返回。
 */

import { dangerousRemovalTarget } from './bashPaths.js'
import { isBashCommandReadOnly } from './bashReadOnly.js'
import { checkBashCommandSafety } from './bashSecurity.js'
import { extractQuotedContent, splitShellSegments } from './shellLex.js'

export type BashRiskLevel = 'low' | 'medium' | 'high'

/** 机器可读的原因 code，跨语言保持稳定。 */
export type BashRiskCode =
  | 'recursiveDelete'
  | 'dangerousRemoval'
  | 'sudo'
  | 'forcePush'
  | 'resetHard'
  | 'gitClean'
  | 'npmPublish'
  | 'pipeToShell'
  | 'rawDiskWrite'
  | 'mkfs'
  | 'chmod777'
  | 'deviceWrite'
  | 'packageInstall'
  | 'gitMutation'
  | 'delete'
  | 'move'
  | 'permissionChange'
  | 'ownerChange'
  | 'killProcess'
  | 'networkAccess'
  | 'pipe'
  | 'unknownCommand'

interface RiskRule {
  code: BashRiskCode
  pattern: RegExp
  reason: string
  /** 宿主可用来替代 `reason` 的 i18n key。 */
  i18nKey: string
}

const HIGH_RISK_RULES: readonly RiskRule[] = [
  {
    code: 'recursiveDelete',
    pattern: /\brm\s+(-[a-zA-Z]*r|-[a-zA-Z]*f|--recursive|--force)/,
    reason: 'Recursive or forced delete',
    i18nKey: 'RiskRecursiveDelete',
  },
  { code: 'sudo', pattern: /\bsudo\b/, reason: 'Runs as root via sudo', i18nKey: 'RiskSudoCommand' },
  {
    code: 'forcePush',
    pattern: /\bgit\s+push\s+.*--force/,
    reason: 'Force pushes a git branch',
    i18nKey: 'RiskForcePush',
  },
  {
    code: 'resetHard',
    pattern: /\bgit\s+reset\s+--hard/,
    reason: 'Discards local changes (git reset --hard)',
    i18nKey: 'RiskResetHard',
  },
  {
    code: 'gitClean',
    pattern: /\bgit\s+clean\s+-[a-zA-Z]*f/,
    reason: 'Deletes untracked files (git clean -f)',
    i18nKey: 'RiskGitClean',
  },
  {
    code: 'npmPublish',
    pattern: /\bnpm\s+publish\b/,
    reason: 'Publishes a package',
    i18nKey: 'RiskPublishPackage',
  },
  {
    code: 'pipeToShell',
    pattern: /\b(curl|wget)\b.*\|\s*(sh|bash)/,
    reason: 'Pipes downloaded content into a shell',
    i18nKey: 'RiskPipeToShell',
  },
  { code: 'rawDiskWrite', pattern: /\bdd\s+/, reason: 'Raw disk write (dd)', i18nKey: 'RiskRawDiskWrite' },
  { code: 'mkfs', pattern: /\bmkfs\b/, reason: 'Formats a filesystem', i18nKey: 'RiskMkfs' },
  {
    code: 'chmod777',
    pattern: /\bchmod\s+777/,
    reason: 'Grants world-writable permissions',
    i18nKey: 'RiskChmod777',
  },
  {
    code: 'deviceWrite',
    pattern: /\b>\/dev\/sd/,
    reason: 'Writes directly to a block device',
    i18nKey: 'RiskDeviceWrite',
  },
]

const MEDIUM_RISK_RULES: readonly RiskRule[] = [
  {
    code: 'packageInstall',
    pattern: /\b(npm\s+install|pnpm\s+(install|add|remove)|yarn\s+(install|add|remove)|pip\s+install)\b/,
    reason: 'Installs or removes dependencies',
    i18nKey: 'RiskPackageInstall',
  },
  {
    code: 'gitMutation',
    pattern: /\bgit\s+(commit|checkout|merge|rebase|push)\b/,
    reason: 'Mutates git state',
    i18nKey: 'RiskGitMutation',
  },
  { code: 'delete', pattern: /\brm\b/, reason: 'Deletes files', i18nKey: 'RiskDeleteFiles' },
  { code: 'move', pattern: /\bmv\b/, reason: 'Moves or renames files', i18nKey: 'RiskMoveFiles' },
  {
    code: 'permissionChange',
    pattern: /\bchmod\b/,
    reason: 'Changes file permissions',
    i18nKey: 'RiskPermissionChange',
  },
  { code: 'ownerChange', pattern: /\bchown\b/, reason: 'Changes file ownership', i18nKey: 'RiskOwnerChange' },
  { code: 'killProcess', pattern: /\bkill\b/, reason: 'Terminates processes', i18nKey: 'RiskKillProcess' },
  {
    code: 'networkAccess',
    pattern: /\b(curl|wget)\b/,
    reason: 'Accesses the network',
    i18nKey: 'RiskNetworkAccess',
  },
  { code: 'pipe', pattern: /\|/, reason: 'Pipes between commands', i18nKey: 'RiskPipeCommand' },
]

/** 每个原因 code 对应的 i18n key，供需要本地化提示的宿主使用。 */
export const BASH_RISK_I18N_KEYS: Record<BashRiskCode, string> = {
  ...Object.fromEntries(
    [...HIGH_RISK_RULES, ...MEDIUM_RISK_RULES].map(rule => [rule.code, rule.i18nKey]),
  ),
  dangerousRemoval: 'RiskDangerousRemoval',
  unknownCommand: 'RiskUnknownCommand',
} as Record<BashRiskCode, string>

/**
 * 这些 shell 结构出现时，不能仅凭首个命令判 low（`git status && rm x`、
 * `cat f > out`、`echo $(curl ...)`、`find . -exec rm {}`），必须升级。
 * 按"在哪段文本上判定"拆成三组，使引号内的字面量不再误判升级，同时不放过
 * 引号内仍会生效的展开：
 *  - 展开类（`${` `$(` `$[` 反引号）：双引号内仍会展开，只有单引号内才是字面量，
 *    因此在"剥掉单引号内容"的文本上判定。
 *  - 运算符类（`&&` `||` `;` `|` `<` `>`）：只有引号外才是运算符，在"剥掉全部
 *    引号内容"的文本上判定。
 *  - 其余（find 写文件旗标、zsh `=cmd`、eval）：引号不改变其语义（find 的
 *    `'-exec'` 经 shell 去引号后仍是 -exec），在原文上判定。
 */
const EXPANSION_CONSTRUCTS: readonly RegExp[] = [
  /\$\{/, // parameter expansion
  /\$\(/, // command substitution
  /\$\[/, // legacy arithmetic expansion（移植自 CLI COMMAND_SUBSTITUTION_PATTERNS）
  /`/, // backtick substitution
]

const OPERATOR_CONSTRUCTS: readonly RegExp[] = [
  /&&/, // AND control operator
  /\|\|/, // OR control operator
  /;/, // command separator
  /\|/, // pipe
  /[<>]/, // redirection
]

const RAW_CONSTRUCTS: readonly RegExp[] = [
  /(^|\s)-exec(dir)?(\s|$|\+)/, // find -exec / -execdir / -exec +/;
  /(^|\s)-ok(dir)?(\s|$)/, // find -ok / -okdir（移植 CLI find 正则的排除面）
  /(^|\s)-delete(\s|$)/, // find -delete（移植 CLI find 正则的排除面）
  /(^|\s)-fprint0?(\s|$)/, // find -fprint/-fprint0 写文件
  /(^|\s)-(fls|fprintf)(\s|$)/, // find -fls/-fprintf 写文件
  /(?:^|[\s;&|])=[a-zA-Z_]/, // Zsh =cmd 展开（=curl → $(which curl)）
  /\beval\b/, // eval
]

function hasEscalatingShellConstruct(command: string): boolean {
  const { withDoubleQuotes, fullyUnquoted } = extractQuotedContent(command)
  return (
    EXPANSION_CONSTRUCTS.some(pattern => pattern.test(withDoubleQuotes)) ||
    OPERATOR_CONSTRUCTS.some(pattern => pattern.test(fullyUnquoted)) ||
    RAW_CONSTRUCTS.some(pattern => pattern.test(command))
  )
}

export interface BashRiskAssessment {
  risk: BashRiskLevel
  /** 稳定的原因 code，按规则顺序排列。 */
  codes: BashRiskCode[]
  /** 英文原因字符串，供日志与未本地化的宿主使用。 */
  reasons: string[]
}

/**
 * 对 bash 命令分级。
 *
 * 顺序有意义：命中任何高风险即为 high；已知只读命令为 low；否则套用中风险
 * 模式，无法识别的命令保持 medium（失败偏安全，绝不静默判 low）。
 */
export function classifyBashCommand(command: string): BashRiskAssessment {
  const trimmed = command.trim()

  const high = HIGH_RISK_RULES.filter(rule => rule.pattern.test(trimmed))

  // 移植自 CLI checkDangerousRemovalPaths（pathValidation.ts）的词法版：
  // rm/rmdir 命中根目录、根的直接子目录、home、`/*`、`*`、盘符根等目标时
  // 一律 high —— CLI 中这类命令即使用户配置了 allow 规则也必须显式批准。
  // 复合命令逐段检查；无法安全分词的段不判（fail closed，由其他规则兜底）。
  const dangerousRemoval = splitShellSegments(trimmed)
    .map(segment => dangerousRemovalTarget(segment.trim()))
    .find(target => target !== null && target !== undefined)

  if (high.length > 0 || dangerousRemoval) {
    const removalCodes: BashRiskCode[] = dangerousRemoval ? ['dangerousRemoval'] : []
    const removalReasons = dangerousRemoval
      ? [`Removes a critical path (${dangerousRemoval})`]
      : []
    return {
      risk: 'high',
      codes: [...high.map(rule => rule.code), ...removalCodes],
      reasons: [...high.map(rule => rule.reason), ...removalReasons],
    }
  }

  // low 的判定与 CLI 无规则、default 模式下的自动放行对齐，必须同时满足：
  //  1. 引号外没有可串联/重定向的运算符，引号内没有仍会生效的展开；
  //  2. 通过 checkBashCommandSafety（CLI 在读写判定前同样先跑 bashCommandIsSafe）；
  //  3. 整行通过 CLI isCommandReadOnly 的精确只读判定（命令名 + flag 清单/正则）。
  // 不再按命令名单独放行：`echo x'`、`pwd a.txt`、`whoami a.txt` 按名字是只读
  // 命令，但 CLI 的只读判定会拒绝它们。
  if (
    !hasEscalatingShellConstruct(trimmed) &&
    // 用未 trim 的原文：trim() 会吃掉尾部 Unicode 空白，让该检查漏判。
    checkBashCommandSafety(command).safe &&
    isBashCommandReadOnly(trimmed)
  ) {
    return { risk: 'low', codes: [], reasons: [] }
  }

  const medium = MEDIUM_RISK_RULES.filter(rule => rule.pattern.test(trimmed))
  if (medium.length > 0) {
    return {
      risk: 'medium',
      codes: medium.map(rule => rule.code),
      reasons: medium.map(rule => rule.reason),
    }
  }

  return { risk: 'medium', codes: ['unknownCommand'], reasons: ['Unknown command'] }
}

/** 仅返回风险等级，供不需要原因的调用方使用。 */
export function assessBashRisk(command: string): BashRiskLevel {
  return classifyBashCommand(command).risk
}

/** 返回命令的英文原因字符串。 */
export function getBashRiskReasons(command: string): string[] {
  return classifyBashCommand(command).reasons
}

/** 返回命令各原因对应的 i18n key。 */
export function getBashRiskI18nKeys(command: string): string[] {
  return classifyBashCommand(command).codes.map(code => BASH_RISK_I18N_KEYS[code])
}
