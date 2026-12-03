/**
 * 审批与问答命令（纯契约与规则，零 Node 内置依赖，两端可安全共享）。
 *
 * 旧消息 `confirmTool` / `answerQuestion`（保留到 0.8.0，之后由审批 RPC 取代）
 * 在入口统一转成 {@link ApprovalCommand}，再由 {@link executeApprovalCommand}
 * 按同一套规则校验并执行：
 *
 *  1. 确定所属会话：消息带 sessionId 时用它；不带（旧 UI）时，只有恰好一个
 *     会话在等这个工具调用 id 才能确定，否则拒绝（no-session）。不再回落到
 *     "当前会话"。
 *  2. 守卫受理：必须有被跟踪的待审批提示（unknown）、未处理过（duplicate）、
 *     回显当前 nonce 且 generation 与提示一致（stale）。
 *  3. 实例校验：命令带 generation 且与该会话当前实例不同 → stale。旧 UI 不带
 *     generation 时走明确的兼容路径：使用提示自身记录的 generation，而不是
 *     当前实例的 generation，因此旧卡片同样不能应答替换后的新实例。
 *  4. 执行：runtime 按 (sessionId, toolCallId, generation) 解析；提示已不在
 *     等待（not-pending）时撤销受理标记。
 */

/** Bridge version in which the legacy approval messages are removed. */
export const LEGACY_APPROVAL_MESSAGES_REMOVED_IN = '0.8.0'

export interface ApprovalPendingPermission {
  toolName: string
  toolInput: Record<string, unknown>
  inputSignature: string
  confirmationId?: string
  generation?: number
  bashTrust?: { exactRuleContent: string; families: string[]; prefixRule?: string }
}

export interface ApprovalGuardKey {
  sessionId: string
  toolCallId: string
}

export interface ApprovalGuardAdmitOptions {
  generation?: number
  requirePending?: boolean
  requireNonce?: boolean
}

export type ApprovalGuardAdmission<TPending extends ApprovalPendingPermission = ApprovalPendingPermission> =
  | { ok: true; pending?: TPending }
  | { ok: false; reason: 'duplicate' | 'stale' | 'unknown' }

export interface ApprovalGuard<TPending extends ApprovalPendingPermission = ApprovalPendingPermission> {
  admit(
    approval: ApprovalGuardKey,
    confirmationId: string | undefined,
    options?: ApprovalGuardAdmitOptions,
  ): ApprovalGuardAdmission<TPending>
  revoke(approval: ApprovalGuardKey): void
  settle(approval: ApprovalGuardKey): void
  sessionsAwaiting(toolCallId: string): string[]
}

export interface ConfirmApprovalOptions {
  remember?: 'session' | 'global'
  trustAlways?: boolean
  permissionScope?: 'directory'
  editedContent?: string
  [key: string]: unknown
}

export type LegacyApprovalMessageInput =
  | {
      type: 'confirmTool'
      toolCallId: string
      confirmed: boolean
      sessionId?: string
      generation?: number
      confirmationId?: string
      options?: ConfirmApprovalOptions
    }
  | {
      type: 'answerQuestion'
      toolCallId: string
      answer: string
      sessionId?: string
      generation?: number
      confirmationId?: string
    }

interface ApprovalCommandBase {
  toolCallId: string
  /** Owning session; absent only on legacy webviews. */
  sessionId?: string
  /** Instance generation the prompt was shown for; absent only on legacy webviews. */
  generation?: number
  /** Echo of the prompt nonce (confirmation_request.request.confirmationId). */
  confirmationId?: string
}

export interface ConfirmApprovalCommand extends ApprovalCommandBase {
  kind: 'confirm'
  confirmed: boolean
  options?: ConfirmApprovalOptions
}

export interface AnswerApprovalCommand extends ApprovalCommandBase {
  kind: 'answer'
  answer: string
}

export type ApprovalCommand = ConfirmApprovalCommand | AnswerApprovalCommand

export type ApprovalRejection = 'no-session' | 'unknown' | 'duplicate' | 'stale' | 'not-pending'

export type ApprovalCommandResult<TPending extends ApprovalPendingPermission = ApprovalPendingPermission> =
  | {
      ok: true
      sessionId: string
      toolCallId: string
      /** Generation the answer was resolved against (undefined on hosts without generations). */
      generation?: number
      pending?: TPending
    }
  | { ok: false; reason: ApprovalRejection; sessionId?: string; toolCallId: string }

/** What the executor needs from the agent (VCoderAgent implements it). */
export interface ApprovalTarget {
  getSessionGeneration(sessionId: string): number | undefined
  confirmTool(
    toolCallId: string,
    confirmed: boolean,
    options: Record<string, unknown> | undefined,
    sessionId: string,
    generation?: number,
  ): Promise<boolean | void>
  answerQuestion(
    toolCallId: string,
    answer: string,
    sessionId: string,
    generation?: number,
  ): Promise<boolean | void>
}

/** Turn a legacy webview message into an approval command. */
export function approvalCommandFromMessage(message: LegacyApprovalMessageInput): ApprovalCommand {
  const base: ApprovalCommandBase = {
    toolCallId: message.toolCallId,
    ...(message.sessionId ? { sessionId: message.sessionId } : {}),
    ...(message.generation !== undefined ? { generation: message.generation } : {}),
    ...(message.confirmationId ? { confirmationId: message.confirmationId } : {}),
  }
  return message.type === 'confirmTool'
    ? {
        kind: 'confirm',
        ...base,
        confirmed: message.confirmed,
        ...(message.options ? { options: message.options } : {}),
      }
    : { kind: 'answer', ...base, answer: message.answer }
}

/**
 * Validate and execute an approval command. `onResolved` runs after the
 * runtime accepted the answer and before the guard releases the prompt (the
 * plugin host derives "always allow" rules there).
 */
export async function executeApprovalCommand<
  TPending extends ApprovalPendingPermission = ApprovalPendingPermission,
>(
  command: ApprovalCommand,
  guard: ApprovalGuard<TPending>,
  target: ApprovalTarget,
  onResolved?: (
    result: Extract<ApprovalCommandResult<TPending>, { ok: true }>,
  ) => Promise<void> | void,
): Promise<ApprovalCommandResult<TPending>> {
  const { toolCallId } = command
  const sessionId = command.sessionId ?? soleOwner(guard, toolCallId)
  if (!sessionId) return { ok: false, reason: 'no-session', toolCallId }

  const live = target.getSessionGeneration(sessionId)
  if (command.generation !== undefined && live !== undefined && command.generation !== live) {
    return { ok: false, reason: 'stale', sessionId, toolCallId }
  }

  const approval = { sessionId, toolCallId }
  const admission = guard.admit(approval, command.confirmationId, {
    requirePending: true,
    ...(command.generation !== undefined ? { generation: command.generation } : {}),
    // Answers from legacy webviews never carried the nonce.
    requireNonce: command.kind === 'confirm' || command.confirmationId !== undefined,
  })
  if (!admission.ok) return { ok: false, reason: admission.reason, sessionId, toolCallId }

  // Legacy compatibility: without a generation in the command, bind the
  // answer to the instance that showed the prompt — never the live one.
  const generation = command.generation ?? admission.pending?.generation
  const resolved =
    command.kind === 'confirm'
      ? await target.confirmTool(toolCallId, command.confirmed, command.options, sessionId, generation)
      : await target.answerQuestion(toolCallId, command.answer, sessionId, generation)
  if (resolved === false) {
    guard.revoke(approval)
    return { ok: false, reason: 'not-pending', sessionId, toolCallId }
  }

  const result = {
    ok: true as const,
    sessionId,
    toolCallId,
    ...(generation !== undefined ? { generation } : {}),
    ...(admission.pending ? { pending: admission.pending } : {}),
  }
  try {
    await onResolved?.(result)
  } finally {
    guard.settle(approval)
  }
  return result
}

function soleOwner<TPending extends ApprovalPendingPermission>(
  guard: ApprovalGuard<TPending>,
  toolCallId: string,
): string | undefined {
  const owners = guard.sessionsAwaiting(toolCallId)
  return owners.length === 1 ? owners[0] : undefined
}
