/**
 * composerHelpers —— Composer 组件的模型能力、推理强度（Effort）、速度档位、权限模式轮换与图片缩放纯函数集。
 */
import type { EffortLevel, PermissionMode } from '@vcoder/shared';
import type { AppStore } from '../../store/slices';
import { shouldAnswerQuestionInComposer } from '../../utils/questionUtils';
import type {
  CatalogModelCapabilities,
  ComposerAttachment,
  ToolCall,
} from '../../types';

export type Attachment = ComposerAttachment;

export const EMPTY_DRAFT = { text: '', attachments: [] } as const;

export interface RewindCheckpoint {
  id: string;
  content: string;
  text: string;
}

// 按 messages 数组引用缓存：selector 在每次 store set（含 Composer 按键）都会运行，
// 而 messages 只在消息变化时换引用，未变时直接复用，省掉逐条正则替换
const rewindCheckpointCache = new WeakMap<AppStore['messages'], RewindCheckpoint[]>();
// 流式 flush 会换 messages 数组但不换用户消息对象：单条结果再按消息对象缓存
const checkpointByMessage = new WeakMap<AppStore['messages'][number], RewindCheckpoint>();

export function selectRewindCheckpoints(s: AppStore): RewindCheckpoint[] {
  const cached = rewindCheckpointCache.get(s.messages);
  if (cached) return cached;
  const result: RewindCheckpoint[] = [];
  for (const m of s.messages) {
    if (m.role !== 'user' || m.structuredInput === true) continue;
    if (typeof m.content !== 'string' || m.content.trim().length === 0) continue;
    let checkpoint = checkpointByMessage.get(m);
    if (!checkpoint) {
      checkpoint = {
        id: m.id,
        content: m.content,
        text: m.content.replace(/\s+/g, ' ').trim(),
      };
      checkpointByMessage.set(m, checkpoint);
    }
    result.push(checkpoint);
  }
  rewindCheckpointCache.set(s.messages, result);
  return result;
}

export function checkpointsEqual(
  a: RewindCheckpoint[],
  b: RewindCheckpoint[],
): boolean {
  return (
    a.length === b.length &&
    a.every((cp, i) => cp.id === b[i].id && cp.content === b[i].content)
  );
}

/** 返回 toolCall 对象本身：引用随该工具调用的更新而变，Object.is 判等即可。 */
export function selectPendingFreeformQuestion(s: AppStore): ToolCall | null {
  if (!s.isLoading) return null;
  const { messages } = s;
  const scanStart = Math.max(0, messages.length - 20);
  for (let i = messages.length - 1; i >= scanStart; i--) {
    const toolCalls = messages[i].toolCalls;
    if (!toolCalls) continue;
    for (let j = toolCalls.length - 1; j >= 0; j--) {
      const toolCall = toolCalls[j];
      if (toolCall.status === 'awaiting_confirmation') {
        return shouldAnswerQuestionInComposer(toolCall) ? toolCall : null;
      }
    }
  }
  return null;
}

export interface DraftOwnerSnapshot {
  sessionId: string | null;
  boundSessionId?: string;
}

/**
 * Shift+Tab / 模式按钮的轮换顺序，对齐 CLI getNextPermissionMode：
 * default → acceptEdits → plan → bypassPermissions → default。
 */
export function nextPermissionMode(
  mode: PermissionMode,
  bypassAvailable: boolean,
): PermissionMode {
  switch (mode) {
    case 'default':
      return 'acceptEdits';
    case 'acceptEdits':
      return 'plan';
    case 'plan':
      return bypassAvailable ? 'bypassPermissions' : 'default';
    default:
      return 'default';
  }
}

export const MODE_LABEL_KEY: Record<string, string> = {
  default: 'ModeSelector.AskBeforeEdits',
  plan: 'ModeSelector.PlanMode',
  acceptEdits: 'ModeSelector.EditAutomatically',
  dontAsk: 'Common.ModeDontAsk',
  bypassPermissions: 'Common.ModeBypass',
};

export const MODE_ICON: Record<string, string> = {
  default: 'modeAsk',
  plan: 'modePlan',
  acceptEdits: 'modeAuto',
  dontAsk: 'modeAuto',
  bypassPermissions: 'modeBypass',
};

export {
  MAX_ATTACHMENT_SIZE,
  NON_IMAGE_ATTACHMENT_ACCEPT,
  IMAGE_ATTACHMENT_ACCEPT,
  isImageFileName,
  isImageFile,
  isImageAttachment,
  formatBytes,
  downscaleImageToFit,
  readAsDataURL,
  readAsBase64,
} from '../../utils/attachmentUtils';

export const isCompactCommand = (content: string) =>
  /^\/compact(?:\s|$)/i.test(content.trim());

export const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'X-High',
  max: 'Max',
  auto: 'Auto',
};
export const displayEffort = (effort: EffortLevel) =>
  EFFORT_LABEL[effort] ?? effort;
export const EFFORT_ORDER: readonly EffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
export const GENERIC_EFFORT_LEVELS: readonly EffortLevel[] = [
  'low',
  'medium',
  'high',
  'max',
];

export function effortCycleFor(
  caps: CatalogModelCapabilities | undefined,
): EffortLevel[] {
  const levels = caps?.effortLevels;
  if (levels && levels.length === 0) return [];
  const supported = levels
    ? EFFORT_ORDER.filter((level) => levels.includes(level))
    : [...GENERIC_EFFORT_LEVELS];
  return ['auto', ...supported];
}

export function clampEffortToCycle(
  effort: EffortLevel,
  cycle: readonly EffortLevel[],
): EffortLevel {
  if (cycle.length === 0 || cycle.includes(effort)) return effort;
  const rank = EFFORT_ORDER.indexOf(effort);
  const levels = cycle.filter((level) => level !== 'auto');
  const below = levels.filter((level) => EFFORT_ORDER.indexOf(level) <= rank);
  return below[below.length - 1] ?? levels[0] ?? 'auto';
}

export type SpeedMode = 'balanced' | 'fast';
export const SPEED_CYCLE: SpeedMode[] = ['balanced', 'fast'];
export const SPEED_LABEL: Record<SpeedMode, string> = {
  balanced: 'Balanced',
  fast: 'Fast',
};

export const CONTEXT_TIER_SUFFIX = /\[(1|2)m\]$/i;
export const baseModelId = (model: string) =>
  model.replace(CONTEXT_TIER_SUFFIX, '');
export const isLongContextModel = (model: string | undefined) =>
  !!model && CONTEXT_TIER_SUFFIX.test(model);

export const INTELLIGENCE_TIER_DOTS: Record<
  NonNullable<CatalogModelCapabilities['intelligenceTier']>,
  string
> = {
  ultra: '●●●●',
  highest: '●●●○',
  high: '●●○○',
  fast: '●○○○',
};
