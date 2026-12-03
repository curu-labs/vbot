/**
 * Core Permission Types — shared across CLI, Server, and Desktop.
 * Mirrors cli/src/types/permissions.ts without bun:bundle dependency.
 */

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs';

// ── Permission Modes ────────────────────────────────────────────────────────

export const EXTERNAL_PERMISSION_MODES = [
  'acceptEdits',
  'bypassPermissions',
  'default',
  'dontAsk',
  'plan',
] as const;

export type ExternalPermissionMode = (typeof EXTERNAL_PERMISSION_MODES)[number];
export type InternalPermissionMode = ExternalPermissionMode | 'auto' | 'bubble';
export type PermissionMode = InternalPermissionMode;

// ── Permission Behaviors ────────────────────────────────────────────────────

export type PermissionBehavior = 'allow' | 'deny' | 'ask';

// ── Permission Rules ────────────────────────────────────────────────────────

export type PermissionRuleSource =
  | 'userSettings'
  | 'projectSettings'
  | 'localSettings'
  | 'flagSettings'
  | 'policySettings'
  | 'cliArg'
  | 'command'
  | 'session';

export type PermissionRuleValue = {
  toolName: string;
  ruleContent?: string;
};

export type PermissionRule = {
  source: PermissionRuleSource;
  ruleBehavior: PermissionBehavior;
  ruleValue: PermissionRuleValue;
};

// ── Permission Updates ──────────────────────────────────────────────────────

export type PermissionUpdateDestination =
  | 'userSettings'
  | 'projectSettings'
  | 'localSettings'
  | 'session'
  | 'cliArg';

export type PermissionUpdate =
  | { type: 'addRules'; destination: PermissionUpdateDestination; rules: PermissionRuleValue[]; behavior: PermissionBehavior }
  | { type: 'replaceRules'; destination: PermissionUpdateDestination; rules: PermissionRuleValue[]; behavior: PermissionBehavior }
  | { type: 'removeRules'; destination: PermissionUpdateDestination; rules: PermissionRuleValue[]; behavior: PermissionBehavior }
  | { type: 'setMode'; destination: PermissionUpdateDestination; mode: ExternalPermissionMode }
  | { type: 'addDirectories'; destination: PermissionUpdateDestination; directories: string[] }
  | { type: 'removeDirectories'; destination: PermissionUpdateDestination; directories: string[] };

export type WorkingDirectorySource = PermissionRuleSource;

export type AdditionalWorkingDirectory = {
  path: string;
  source: WorkingDirectorySource;
};

// ── Permission Decisions ────────────────────────────────────────────────────

export type PendingClassifierCheck = {
  command: string;
  cwd: string;
  descriptions: string[];
};

export type PermissionAllowDecision<Input extends Record<string, unknown> = Record<string, unknown>> = {
  behavior: 'allow';
  updatedInput?: Input;
  userModified?: boolean;
  decisionReason?: PermissionDecisionReason;
  toolUseID?: string;
  acceptFeedback?: string;
  contentBlocks?: ContentBlockParam[];
};

export type PermissionAskDecision<Input extends Record<string, unknown> = Record<string, unknown>> = {
  behavior: 'ask';
  message: string;
  updatedInput?: Input;
  decisionReason?: PermissionDecisionReason;
  suggestions?: PermissionUpdate[];
  blockedPath?: string;
  pendingClassifierCheck?: PendingClassifierCheck;
  contentBlocks?: ContentBlockParam[];
};

export type PermissionDenyDecision = {
  behavior: 'deny';
  message: string;
  decisionReason: PermissionDecisionReason;
  toolUseID?: string;
};

export type PermissionDecision<Input extends Record<string, unknown> = Record<string, unknown>> =
  | PermissionAllowDecision<Input>
  | PermissionAskDecision<Input>
  | PermissionDenyDecision;

export type PermissionResult<Input extends Record<string, unknown> = Record<string, unknown>> =
  | PermissionDecision<Input>
  | {
      behavior: 'passthrough';
      message: string;
      decisionReason?: PermissionDecision<Input>['decisionReason'];
      suggestions?: PermissionUpdate[];
      blockedPath?: string;
      pendingClassifierCheck?: PendingClassifierCheck;
    };

export type PermissionDecisionReason =
  | { type: 'rule'; rule: PermissionRule }
  | { type: 'mode'; mode: PermissionMode }
  | { type: 'subcommandResults'; reasons: Map<string, PermissionResult> }
  | { type: 'permissionPromptTool'; permissionPromptToolName: string; toolResult: unknown }
  | { type: 'hook'; hookName: string; hookSource?: string; reason?: string }
  | { type: 'asyncAgent'; reason: string }
  | { type: 'sandboxOverride'; reason: 'excludedCommand' | 'dangerouslyDisableSandbox' }
  | { type: 'classifier'; classifier: string; reason: string }
  | { type: 'workingDir'; reason: string }
  | { type: 'safetyCheck'; reason: string; classifierApprovable: boolean }
  | { type: 'other'; reason: string };

// ── Tool Permission Context ─────────────────────────────────────────────────

export type ToolPermissionRulesBySource = {
  [T in PermissionRuleSource]?: string[];
};

export type ToolPermissionContext = {
  readonly mode: PermissionMode;
  readonly additionalWorkingDirectories: ReadonlyMap<string, AdditionalWorkingDirectory>;
  readonly alwaysAllowRules: ToolPermissionRulesBySource;
  readonly alwaysDenyRules: ToolPermissionRulesBySource;
  readonly alwaysAskRules: ToolPermissionRulesBySource;
  readonly isBypassPermissionsModeAvailable: boolean;
  readonly strippedDangerousRules?: ToolPermissionRulesBySource;
  readonly shouldAvoidPermissionPrompts?: boolean;
  readonly awaitAutomatedChecksBeforeDialog?: boolean;
  readonly prePlanMode?: PermissionMode;
};
