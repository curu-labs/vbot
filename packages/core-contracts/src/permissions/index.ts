export {
  EXTERNAL_PERMISSION_MODES,
  PERMISSION_MODES,
  isExternalPermissionMode,
  isPermissionMode,
  isPermissionModeAvailable,
  coerceExternalPermissionMode,
  type PermissionModeCapabilities,
  type ExternalPermissionMode,
  type PermissionBehavior,
  type PermissionBroker,
  type PermissionDecision,
  type PermissionDecisionReason,
  type PermissionMode,
  type PermissionRequest,
  type PermissionRule,
  type PermissionRuleSource,
  type PermissionRuleValue,
} from './types.js'

export {
  CLAUDE_FOLDER_PERMISSION_PATTERN,
  DENIAL_LIMITS,
  GLOBAL_CLAUDE_FOLDER_PERMISSION_PATTERN,
  LEGACY_PERMISSION_TOOL_NAME_ALIASES,
  createDenialTrackingState,
  escapeRuleContent,
  getLegacyPermissionToolNames,
  isScopedClaudeFolderSessionRule,
  normalizePermissionToolName,
  permissionRuleValueFromString,
  permissionRuleValueToString,
  recordDenial,
  recordSuccess,
  shouldFallbackToPrompting,
  unescapeRuleContent,
  type DenialTrackingState,
  type PermissionRuleParserOptions,
} from './rules.js'

export {
  buildMcpToolName,
  extractMcpToolDisplayName,
  getMcpDisplayName,
  getMcpPrefix,
  getToolNameForPermissionCheck,
  isMcpToolName,
  mcpInfoFromString,
  mcpToolDetailsFromString,
  normalizeNameForMCP,
  type McpToolDetails,
  type McpToolInfo,
} from './mcp.js'

export {
  getCustomValidation,
  isBashPrefixTool,
  isFilePatternTool,
  TOOL_VALIDATION_CONFIG,
  validatePermissionRule,
  type PermissionRuleValidationResult,
  type ToolValidationConfig,
} from './validation.js'

export {
  PermissionEngineCore,
  assessBashRisk,
  buildPermissionRequest,
  detectPermissionRequest,
  getBashRiskReasons,
  inferPermissionType,
  type PermissionRequestContext,
  type PermissionRequestResult,
} from './engine.js'

export {
  PERMISSION_RULE_SOURCES,
  getAllowRules,
  getAskRuleForTool,
  getAskRules,
  getDenyRuleForAgent,
  getDenyRuleForTool,
  getDenyRules,
  getRuleByContentsForTool,
  getRuleByContentsForToolName,
  toolAlwaysAllowedRule,
  toolMatchesRule,
  type PermissionToolRef,
  type ToolPermissionContext,
  type ToolPermissionRulesBySource,
} from './context.js'

export {
  commandMatchesRuleContent,
  hasWildcards,
  matchWildcardPattern,
  parseShellPermissionRule,
  permissionRuleExtractPrefix,
  type ShellPermissionRule,
} from './shellRuleMatching.js'

export {
  ANT_ONLY_SAFE_ENV_VARS,
  BINARY_HIJACK_VARS,
  MAX_SUBCOMMANDS_FOR_SECURITY_CHECK,
  SAFE_ENV_VARS,
  filterBashRuleEntriesByCommand,
  hasUnsplittableConstruct,
  matchBashContentRule,
  stripAllLeadingEnvVars,
  stripSafeWrappers,
  stripWrappersFromArgv,
} from './bashRuleMatching.js'

export {
  type BashRiskLevel,
  type BashRiskCode,
  type BashRiskAssessment,
  BASH_RISK_I18N_KEYS,
  classifyBashCommand,
  getBashRiskI18nKeys,
} from './bashRisk.js'

export {
  extractQuotedContent,
  hasUnescapedChar,
  isEscapedAtPosition,
  splitShellSegments,
  stripCommentLines,
  tokenizeShellWords,
  ENV_VAR_ASSIGN_RE,
  type QuoteExtraction,
} from './shellLex.js'

export {
  checkBashCommandSafety,
  hasSafeHeredocSubstitution,
  hasSingleQuoteBackslashPattern,
  stripSafeHeredocSubstitutions,
  type BashSafetyResult,
  type BashSecurityCode,
  type BashSecurityViolation,
  type CheckBashSafetyOptions,
} from './bashSecurity.js'

export {
  COMMAND_ALLOWLIST,
  DOCKER_READ_ONLY_COMMANDS,
  GIT_READ_ONLY_COMMANDS,
  PYRIGHT_READ_ONLY_COMMANDS,
  RIPGREP_READ_ONLY_COMMANDS,
  SAFE_TARGET_COMMANDS_FOR_XARGS,
  SED_SAFE_FLAGS,
  isBashCommandReadOnly,
  isCommandSafeViaFlagParsing,
  validateFlagArgument,
  validateFlags,
  type FlagArgType,
  type ReadOnlyCheckOptions,
  type ReadOnlyCommandConfig,
} from './bashReadOnly.js'

export {
  ACTION_VERBS,
  COMMAND_OPERATION_TYPE,
  COMMAND_VALIDATOR,
  DANGEROUS_DIRECTORIES,
  DANGEROUS_FILES,
  PATH_EXTRACTORS,
  SUPPORTED_PATH_COMMANDS,
  containsVulnerableUncPath,
  createPathExtractors,
  dangerousRemovalTarget,
  expandTilde,
  filterOutFlags,
  hasSuspiciousWindowsPathPattern,
  isDangerousAutoEditPath,
  isDangerousRemovalPath,
  isGitInternalPath,
  validateShellPathSyntax,
  type FileOperationType,
  type PathCommand,
  type PathPlatform,
  type ShellPathIssue,
} from './bashPaths.js'

export { matchPathPattern, matchToolPermission } from './matcher.js'

export {
  FAMILY_BLOCKLIST,
  computeBashTrustScopeChoices,
  deriveBashTrustInput,
  familyLabel,
  familyRuleContent,
  formatFamilyList,
  formatRulePreview,
  getCommandFamilies,
  getCommandFamilyName,
  resolveBashTrustRules,
  type BashTrustDuration,
  type BashTrustInput,
  type BashTrustScope,
  type BashTrustScopeChoice,
  type BashTrustScopeInput,
} from './bashTrustScope.js'

export {
  evaluatePermission,
  type CanonicalPathEvidence,
  type EvaluatePermissionInput,
  type EvaluatePermissionOutput,
  type PermissionRiskEvidence,
} from './evaluate.js'

export { isPreapprovedHost, isPreapprovedUrl, PREAPPROVED_HOSTS } from './webFetchPreapproved.js'

export {
  type PermissionSettingsPolicy,
  EMPTY_PERMISSION_SETTINGS_POLICY,
  readPermissionSettingsPolicy,
  applyBypassPermissionsPolicy,
  isBypassPermissionsAvailable,
} from './settingsPolicy.js'

export {
  LEGACY_APPROVAL_MESSAGES_REMOVED_IN,
  approvalCommandFromMessage,
  executeApprovalCommand,
  type AnswerApprovalCommand,
  type ApprovalCommand,
  type ApprovalCommandResult,
  type ApprovalGuard,
  type ApprovalGuardAdmission,
  type ApprovalGuardAdmitOptions,
  type ApprovalGuardKey,
  type ApprovalPendingPermission,
  type ApprovalRejection,
  type ApprovalTarget,
  type ConfirmApprovalCommand,
  type ConfirmApprovalOptions,
  type LegacyApprovalMessageInput,
} from './approvalCommands.js'

// NOTE: `loadPermissionRulesFromDisk` (./diskRules) is deliberately NOT re-exported
// here. It pulls in Node-only `fs`/`path` via the settings loader, and this barrel
// is bundled into the browser WebView. Import it from the Node-only subpath
// `@vcoder/agent-core/permissions/disk` instead.
