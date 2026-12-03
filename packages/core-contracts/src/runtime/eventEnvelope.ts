/**
 * Versioned runtime-event envelope for host-boundary serialization.
 *
 * Runtime code uses the unwrapped `RuntimeEvent` union in-process. Only the
 * Host→WebView wire boundary adds this envelope. The decoder deliberately
 * normalizes both wire versions back to `RuntimeEvent`, so stores and runtime
 * consumers never branch on a transport version.
 */

import type { RuntimeEvent } from './events.js';

export const RUNTIME_EVENT_ENVELOPE_VERSION = 2 as const;
export const SUPPORTED_RUNTIME_EVENT_ENVELOPE_VERSIONS = [1, 2] as const;
export type RuntimeEventEnvelopeVersion = (typeof SUPPORTED_RUNTIME_EVENT_ENVELOPE_VERSIONS)[number];

export interface RuntimeEventEnvelopeV2 {
  version: typeof RUNTIME_EVENT_ENVELOPE_VERSION;
  event: RuntimeEvent;
}

export type RuntimeEventEnvelope = RuntimeEventEnvelopeV2 | RuntimeEvent;

export type DecodedRuntimeEventEnvelope =
  | { kind: 'ok'; version: RuntimeEventEnvelopeVersion; event: RuntimeEvent }
  | { kind: 'error'; reason: string };

type EventType = RuntimeEvent['type'];
type EventValidator = (event: Record<string, unknown>) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || isString(value);
}

function hasString(record: Record<string, unknown>, key: string): boolean {
  return isString(record[key]);
}

function hasNumber(record: Record<string, unknown>, key: string): boolean {
  return isNumber(record[key]);
}

function hasRecord(record: Record<string, unknown>, key: string): boolean {
  return isRecord(record[key]);
}

function hasArray(record: Record<string, unknown>, key: string): boolean {
  return Array.isArray(record[key]);
}

function oneOf(value: unknown, values: readonly string[]): boolean {
  return isString(value) && values.includes(value);
}

/**
 * Exhaustive required-field validation for the serialized boundary. Optional
 * fields remain forward-compatible, while every known variant validates the
 * fields its reducer dereferences. `satisfies` makes adding a RuntimeEvent
 * variant a compile-time change to this contract.
 */
const EVENT_VALIDATORS = {
  text_delta: (event) => hasString(event, 'text'),
  thinking_delta: (event) => hasString(event, 'text'),
  tool_use: (event) => {
    const toolCall = event.toolCall;
    return isRecord(toolCall)
      && hasString(toolCall, 'id')
      && hasString(toolCall, 'name')
      && hasRecord(toolCall, 'input');
  },
  tool_result: (event) => {
    const toolResult = event.toolResult;
    return isRecord(toolResult)
      && hasString(toolResult, 'id')
      && (isString(toolResult.content) || Array.isArray(toolResult.content));
  },
  token_usage: (event) => {
    const usage = event.usage;
    return isRecord(usage)
      && hasNumber(usage, 'inputTokens')
      && hasNumber(usage, 'outputTokens');
  },
  permission_request: (event) => {
    const request = event.request;
    return isRecord(request)
      && hasString(request, 'id')
      && hasString(request, 'toolName')
      && hasRecord(request, 'toolInput');
  },
  permission_resolved: (event) => isRecord(event.request) && hasString(event.request, 'id'),
  confirmation_request: (event) => {
    const request = event.request;
    return isRecord(request)
      && hasString(request, 'id')
      && hasString(request, 'confirmationType')
      && hasString(request, 'toolCallId')
      && hasString(request, 'summary');
  },
  state_change: (event) => oneOf(event.state, [
    'idle', 'thinking', 'tool_executing', 'waiting_permission', 'error',
  ]),
  error: (event) => isRecord(event.error) && hasString(event.error, 'message'),
  session_bound: () => true,
  session_complete: (event) => oneOf(event.reason, [
    'completed', 'cancelled', 'error', 'timeout', 'max_turns_reached', 'blocking',
  ]),
  file_change: (event) => {
    const change = event.change;
    return isRecord(change)
      && oneOf(change.changeType, ['created', 'modified', 'deleted'])
      && hasString(change, 'path')
      && isBoolean(change.proposed);
  },
  mcp_call: (event) => {
    const call = event.call;
    return isRecord(call)
      && hasString(call, 'id')
      && hasString(call, 'server')
      && hasString(call, 'tool')
      && hasRecord(call, 'input')
      && oneOf(call.status, ['pending', 'running', 'completed', 'failed']);
  },
  task_list: (event) => hasArray(event, 'tasks'),
  user_message: (event) => hasString(event, 'message'),
  subagent_run: (event) => {
    const run = event.run;
    return isRecord(run)
      && hasString(run, 'id')
      && hasString(run, 'title')
      && oneOf(run.status, ['running', 'completed', 'failed']);
  },
  background_shell_task: (event) => {
    const task = event.task;
    return isRecord(task)
      && hasString(task, 'id')
      && hasString(task, 'command')
      && oneOf(task.status, ['running', 'completed', 'failed', 'killed']);
  },
  queued_message_delivered: (event) => hasString(event, 'origin') && hasString(event, 'text')
    && (event.queueItemId === undefined || isString(event.queueItemId)),
  queue_changed: (event) => hasNumber(event, 'revision')
    && Array.isArray(event.items)
    && event.items.every((item) => isRecord(item)
      && hasString(item, 'id')
      && hasString(item, 'text')
      && oneOf(item.mode, ['prompt', 'bash', 'task-notification'])
      && oneOf(item.priority, ['now', 'next', 'later'])
      && isBoolean(item.editable)),
  queued_slash_due: (event) => hasString(event, 'queueItemId') && hasString(event, 'text'),
  stop_hook: (event) => {
    const stopHook = event.stopHook;
    return isRecord(stopHook)
      && hasString(stopHook, 'hookEvent')
      && hasNumber(stopHook, 'hookCount')
      && hasArray(stopHook, 'errors')
      && isBoolean(stopHook.preventedContinuation)
      && isBoolean(stopHook.hasOutput);
  },
  session_switch: (event) => isStringOrNull(event.previousSessionId) && hasString(event, 'newSessionId'),
  session_restart: () => true,
  execution_summary: (event) => {
    const summary = event.summary;
    return isRecord(summary)
      && hasArray(summary, 'filesModified')
      && hasArray(summary, 'filesCreated')
      && hasArray(summary, 'filesDeleted')
      && hasArray(summary, 'toolsUsed')
      && hasNumber(summary, 'errors');
  },
  team_update: (event) => {
    const team = event.team;
    return isRecord(team)
      && hasString(team, 'teamName')
      && hasString(team, 'leadSessionId')
      && hasArray(team, 'members')
      && hasString(team, 'status');
  },
  settings_changed: (event) => hasRecord(event, 'settings'),
  context_detail: (event) => {
    const detail = event.detail;
    return isRecord(detail)
      && hasString(detail, 'model')
      && hasNumber(detail, 'usedTokens')
      && hasNumber(detail, 'contextWindow')
      && hasNumber(detail, 'percentage')
      && hasArray(detail, 'categories');
  },
  cost_detail: (event) => {
    const detail = event.detail;
    return isRecord(detail)
      && hasNumber(detail, 'totalCost')
      && hasString(detail, 'currency')
      && hasNumber(detail, 'inputTokens')
      && hasNumber(detail, 'outputTokens')
      && hasNumber(detail, 'inputCost')
      && hasNumber(detail, 'outputCost')
      && hasString(detail, 'model');
  },
  slash_commands: (event) => hasArray(event, 'commands'),
  skill_items: (event) => hasArray(event, 'items'),
  idle_warning: (event) => hasNumber(event, 'remainingMs'),
  context_compacting: (event) => oneOf(event.reason, ['reactive', 'auto']),
  context_compacted: (event) => hasNumber(event, 'messagesRemoved')
    && oneOf(event.reason, ['reactive', 'auto', 'manual']),
  conversation_edited: (event) => {
    const edit = event.edit;
    return isRecord(edit)
      && hasString(edit, 'requestId')
      && hasString(edit, 'targetMessageId')
      && hasString(edit, 'replacementMessageId')
      && hasString(edit, 'content')
      && hasNumber(edit, 'removedCount')
      && isBoolean(edit.filesRewound);
  },
  conversation_edit_generation_failed: (event) => {
    const edit = event.edit;
    return isRecord(edit)
      && hasString(edit, 'requestId')
      && hasString(edit, 'replacementMessageId')
      && hasString(edit, 'error');
  },
} satisfies Record<EventType, EventValidator>;

export function isRuntimeEvent(payload: unknown): payload is RuntimeEvent {
  if (!isRecord(payload)
    || !isString(payload.type)
    || !hasString(payload, 'sessionId')
    || !hasNumber(payload, 'timestamp')) {
    return false;
  }
  // Optional v2 extension: when present it must be a usable instance id.
  if (payload.generation !== undefined && !isGeneration(payload.generation)) return false;
  const validator = EVENT_VALIDATORS[payload.type as EventType] as EventValidator | undefined;
  return validator !== undefined && validator(payload);
}

/** A session instance generation: a positive safe integer. */
export function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Encode a normalized event for the selected wire version. */
export function encodeRuntimeEventEnvelope(
  event: RuntimeEvent,
  version: RuntimeEventEnvelopeVersion = 1,
): RuntimeEventEnvelope {
  return version === 2 ? { version: 2, event } : event;
}

/** Decode either legacy v1 or envelope v2 into the same in-process event. */
export function decodeRuntimeEventEnvelope(payload: unknown): DecodedRuntimeEventEnvelope {
  if (!isRecord(payload)) {
    return { kind: 'error', reason: 'payload is not an object' };
  }

  if ('version' in payload) {
    if (payload.version !== RUNTIME_EVENT_ENVELOPE_VERSION) {
      return {
        kind: 'error',
        reason: `unknown runtime-event envelope version: ${String(payload.version)}`,
      };
    }
    if (!isRuntimeEvent(payload.event)) {
      return { kind: 'error', reason: 'v2 envelope does not carry a valid RuntimeEvent' };
    }
    return { kind: 'ok', version: 2, event: payload.event };
  }

  if (!isRuntimeEvent(payload)) {
    return { kind: 'error', reason: 'payload is not a RuntimeEvent' };
  }
  return { kind: 'ok', version: 1, event: payload };
}
