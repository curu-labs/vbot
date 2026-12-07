/**
 * Composer（#composer）：
 * textarea 自适应 / Enter 发送 / Shift+Enter 换行 / 发送↔停止切换 / queue chips /
 * foot 完整行：+附件、/slash、模型切换、ctx 用量环、权限模式循环（点击或 Shift+Tab）。
 * @ mention 文件补全、provider 分组模型弹层、ctx 明细浮层属波二。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getAttachmentId,
  isSupportedAttachmentFile,
  isSupportedAttachmentImage,
  normalizeExt,
} from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { selectEffectivePermissionMode } from '../store/slices/helpers';
import { PermissionModePicker, usePermissionModeCycle } from './PermissionModePicker';
import { shallow } from '../store/createStore';
import { postMessage, rpc } from '../bridge';
import { RpcError } from '@vcoder/shared/rpc';
import { useI18n } from '../i18n/I18nProvider';
import { useUIHost } from '../context/UIHostContext';
import { cn } from '../lib/utils';
import { workspaceRoot, abbrevHome } from '../utils/pathUtils';
import { usePopoverExit } from '../hooks/usePopoverExit';
import { usePopoverDismiss } from '../hooks/usePopoverDismiss';
import { useSpotlight } from '../hooks/useSpotlight';
import { SlashMenu } from './SlashMenu';
import { TaskPop } from './TaskPop';
import { TodoWidget } from './TodoWidget';
import { WorkingIndicator } from './WorkingIndicator';
import { MentionMenu, type MentionPickItem } from './MentionMenu';
import { ModelPicker, type ModelSelection } from './ModelPicker';
import { CtxPop } from './CtxPop';
import {
  type Attachment,
  checkpointsEqual,
  downscaleImageToFit,
  type DraftOwnerSnapshot,
  EMPTY_DRAFT,
  formatBytes,
  IMAGE_ATTACHMENT_ACCEPT,
  isCompactCommand,
  isImageAttachment,
  isImageFileName,
  MAX_ATTACHMENT_SIZE,
  nextPermissionMode,
  NON_IMAGE_ATTACHMENT_ACCEPT,
  readAsDataURL,
  selectPendingFreeformQuestion,
  selectRewindCheckpoints,
} from './composer/composerHelpers';
import { RewindPopover } from './composer/RewindPopover';
import { ComposerQueueList } from './composer/ComposerQueueList';
import AttachmentList from '../chat/AttachmentList';
import { Activity, ArrowUp, FileIcon, Files, GitBranch, Plus, Square, SquareSlash, Upload } from 'lucide-react';
import type { WorkspaceEntry } from '@vcoder/shared';
import { searchWorkspaceEntries } from '../hostQueries';
import { Button } from './button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu';

export { nextPermissionMode };

/** @ 提及检索防抖间隔（ms）。 */
const MENTION_SEARCH_DEBOUNCE_MS = 120;
const EMPTY_MENTION_ENTRIES: WorkspaceEntry[] = [];

/** 工作区根路径与 ~/ 缩写统一走 pathUtils（宿主注入全局，延迟读取）。 */

export function Composer() {
  const { t } = useI18n();
  const host = useUIHost();
  const [attachHint, setAttachHint] = useState<string | null>(null);
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  // 按钮触发的菜单带筛选框并接管焦点；键入 "/" 触发时 textarea 即筛选输入
  const [slashTriggerType, setSlashTriggerType] = useState<'input' | 'button'>('input');
  const [slashMenuHasItems, setSlashMenuHasItems] = useState(true);
  const [showModelPop, setShowModelPop] = useState(false);
  const [modelReadyTarget, setModelReadyTarget] = useState<{
    providerId: string;
    model: string;
    slot: 'plan' | 'execute';
    startedAt: number;
  } | null>(null);
  const [showMention, setShowMention] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionResult, setMentionResult] = useState<{ root: string; query: string; entries: WorkspaceEntry[] } | null>(null);
  const [showRewind, setShowRewind] = useState(false);
  const [showTaskPop, setShowTaskPop] = useState(false);
  const [showContextPop, setShowContextPop] = useState(false);
  const [contextCommand, setContextCommand] = useState<{ returnFocus: HTMLElement | null } | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const slashNavigatedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashButtonRef = useRef<HTMLButtonElement>(null);
  const modelReadyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftOwnersRef = useRef(new Set<DraftOwnerSnapshot>());

  const rewindPop = usePopoverExit(showRewind, () => setShowRewind(false));
  // Esc 关闭 + 焦点还给触发按钮（slash / mention 菜单自带键盘处理，不在此列）
  usePopoverDismiss(showRewind && !rewindPop.closing, rewindPop.close);
  const imagePolicyRef = useRef<{ supportsVision?: boolean; model: string }>({ model: 'Default' });
  // 点阵流光聚光跟随（--sx，对齐 fx.js 聚光协议）
  const trackWorkspaceSpot = useSpotlight('--sx');

  // 精细订阅：Composer 每次按键都重渲染，绝不能再订阅整个 store——流式输出时
  // messages / sessionStates 每个 chunk 都换引用。这里只取低频字段（shallow 判等），
  // 草稿与由 messages 派生的值用各自的 selector 单独订阅。
  const {
    isLoading,
    isCompacting,
    editSubmitting,
    model,
    planMode,
    permissionMode,
    contextDetail,
    providerCatalog,
    setMgmtOpen,
    setMgmtTab,
    editorContext,
    activeFileIncluded,
    setActiveFileIncluded,
    answerQuestion,
    composerPrefill,
    setComposerPrefill,
    error,
    currentSessionId,
    viewMode,
    updateComposerDraft,
    desktopWorkspaceState,
    viewer,
  } = useStore((s) => ({
    isLoading: s.isLoading,
    isCompacting: s.isCompacting,
    editSubmitting: s.editSubmitting,
    model: s.model,
    planMode: s.planMode,
    permissionMode: selectEffectivePermissionMode(s),
    contextDetail: s.contextDetail,
    providerCatalog: s.providerCatalog,
    setMgmtOpen: s.setMgmtOpen,
    setMgmtTab: s.setMgmtTab,
    editorContext: s.editorContext,
    activeFileIncluded: s.activeFileIncluded,
    setActiveFileIncluded: s.setActiveFileIncluded,
    answerQuestion: s.answerQuestion,
    composerPrefill: s.composerPrefill,
    setComposerPrefill: s.setComposerPrefill,
    error: s.error,
    currentSessionId: s.currentSessionId,
    viewMode: s.viewMode,
    updateComposerDraft: s.updateComposerDraft,
    desktopWorkspaceState: s.desktopWorkspaceState,
    viewer: s.viewer,
  }), shallow);

  const draftOwnerId = currentSessionId;
  // composerDraft 对象只在草稿变化时换引用（流式更新 messages 时被原样展开保留）。
  const draft = useStore((s) => (s.currentSessionId
    ? (s.sessionStates.get(s.currentSessionId)?.composerDraft ?? EMPTY_DRAFT)
    : s.preSessionDraft));
  const text = draft.text;
  const attachments = draft.attachments;

  const captureDraftOwner = (): DraftOwnerSnapshot => {
    const owner = { sessionId: draftOwnerId };
    if (!owner.sessionId) pendingDraftOwnersRef.current.add(owner);
    return owner;
  };
  const resolveDraftOwner = (owner: DraftOwnerSnapshot): string | null => {
    return owner.sessionId ?? owner.boundSessionId ?? null;
  };
  const releaseDraftOwner = (owner: DraftOwnerSnapshot) => {
    pendingDraftOwnersRef.current.delete(owner);
  };
  const updateAttachments = (
    ownerId: string | null,
    next: Attachment[] | ((previous: Attachment[]) => Attachment[]),
  ) => {
    const state = useStore.getState();
    const currentDraft = ownerId
      ? state.sessionStates.get(ownerId)?.composerDraft
      : state.preSessionDraft;
    const previous = currentDraft?.attachments ?? [];
    const resolved = typeof next === 'function' ? next(previous) : next;
    // 补齐 id 并按 id 去重（保留先出现者）
    const seen = new Set<string>();
    const attachments = resolved
      .map((a) => (a.id ? a : { ...a, id: getAttachmentId(a) }))
      .filter((a) => !seen.has(a.id!) && !!seen.add(a.id!));
    state.updateComposerDraft(ownerId, { attachments });
  };

  const setText = (next: string) => {
    updateComposerDraft(draftOwnerId, { text: next });
  };
  const setAttachments = (next: Attachment[] | ((previous: Attachment[]) => Attachment[])) => {
    updateAttachments(draftOwnerId, next);
  };

  // Bind in-flight pre-session file reads to the first session selected by the host.
  // The binding is immutable, so later chat switches cannot redirect them.
  useEffect(() => {
    let previousSessionId = useStore.getState().currentSessionId;
    return useStore.subscribe(() => {
      const nextSessionId = useStore.getState().currentSessionId;
      if (!previousSessionId && nextSessionId) {
        for (const owner of pendingDraftOwnersRef.current) {
          if (!owner.sessionId && !owner.boundSessionId) owner.boundSessionId = nextSessionId;
        }
      }
      previousSessionId = nextSessionId;
    });
  }, []);

  // 断流重连计数（优先结构化字段 reconnectAttempt；正则解析仅兼容旧 fixture）
  const reconnectAttempt = error?.recoverable && error.code === 'CONNECTION_LOST'
    ? (error.reconnectAttempt ?? Number(error.message.match(/attempt (\d+)/)?.[1] ?? 1))
    : undefined;

  const autosize = () => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 130) + 'px';
  };

  // 点击外部关闭 rewind 弹层（走退出动画，150ms 后再卸载）
  useEffect(() => {
    if (!showRewind) return;
    const onDown = (e: MouseEvent) => {
      if (!composerRef.current?.contains(e.target as Node)) {
        rewindPop.close();
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showRewind]);

  // Slash 菜单以自身为边界：点击输入区、底栏或 Composer 外部均关闭。
  useEffect(() => {
    if (!showSlashMenu) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (slashMenuRef.current?.contains(target) || slashButtonRef.current?.contains(target)) return;
      setShowSlashMenu(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showSlashMenu]);

  useEffect(() => {
    if (isLoading) setShowSlashMenu(false);
  }, [isLoading]);

  // 切换会话或视图时关闭用量面板，避免旧面板残留或在新数据到达时自行弹出。
  // contextCommand 留给 onOpenChangeComplete 清理，保证非键盘关闭时不回收焦点。
  useEffect(() => {
    setShowContextPop(false);
  }, [currentSessionId, viewMode]);

  // 优先用 providerCatalog 的 activeModel/activeProvider 展示；plan 模式下显示
  // 生效的 plan 槽位模型；回退到当前具体模型 ID。
  const modelLabel = useMemo(() => {
    if (planMode && providerCatalog?.planModel) return providerCatalog.planModel;
    if (providerCatalog?.activeModel) return providerCatalog.activeModel;
    return model ?? 'Default';
  }, [providerCatalog, model, planMode]);

  const effectiveProviderId = planMode ? providerCatalog?.planProvider : providerCatalog?.activeProvider;
  const effectiveModel = planMode ? providerCatalog?.planModel : providerCatalog?.activeModel;
  const effectiveProvider = providerCatalog?.providers.find((provider) => provider.id === effectiveProviderId);
  const effectiveSupportsVision = effectiveModel
    ? effectiveProvider?.modelCapabilities?.[effectiveModel]?.supportsVision ?? effectiveProvider?.supportsVision
    : effectiveProvider?.supportsVision;
  imagePolicyRef.current = {
    supportsVision: effectiveSupportsVision,
    model: effectiveModel ?? modelLabel,
  };

  const handleModelApply = (selection: ModelSelection) => {
    setModelReadyTarget({
      ...selection,
      startedAt: Date.now(),
    });
    if (modelReadyTimerRef.current) clearTimeout(modelReadyTimerRef.current);
    modelReadyTimerRef.current = setTimeout(() => {
      setModelReadyTarget(null);
      modelReadyTimerRef.current = null;
    }, 2800);
  };

  // 收到目标 provider/model 的目录确认后，至少展示 1.8s 准备态再复位；无确认走 2.8s 兜底。
  useEffect(() => {
    if (!modelReadyTarget || !providerCatalog) return;
    const confirmedProvider = modelReadyTarget.slot === 'plan'
      ? providerCatalog.planProvider
      : providerCatalog.activeProvider;
    const confirmedModel = modelReadyTarget.slot === 'plan'
      ? providerCatalog.planModel
      : providerCatalog.activeModel;
    if (confirmedProvider !== modelReadyTarget.providerId || confirmedModel !== modelReadyTarget.model) return;
    if (modelReadyTimerRef.current) clearTimeout(modelReadyTimerRef.current);
    const remaining = Math.max(0, 1800 - (Date.now() - modelReadyTarget.startedAt));
    modelReadyTimerRef.current = setTimeout(() => {
      setModelReadyTarget(null);
      modelReadyTimerRef.current = null;
    }, remaining);
  }, [modelReadyTarget, providerCatalog]);

  useEffect(() => () => {
    if (modelReadyTimerRef.current) clearTimeout(modelReadyTimerRef.current);
  }, []);

  // 当前编辑文件（ctx-file-chip 标签）
  const activeFileLabel = useMemo(() => {
    const name = editorContext?.activeFile?.split('/').pop() ?? '';
    const sel = editorContext?.selection;
    if (!name || !sel) return name;
    return sel.startLine === sel.endLine ? `${name}:${sel.startLine}` : `${name}:${sel.startLine}-${sel.endLine}`;
  }, [editorContext?.activeFile, editorContext?.selection]);


  // workspace 带：宿主 root（优先动态 desktopWorkspaceState，其次 UIHostContext / 全局变量）+ 当前编辑/检视文件
  const effectiveRoot = desktopWorkspaceState?.workspaceRoot || host.workspaceRoot || workspaceRoot();
  const inspectedFileLabel = useMemo(() => {
    if (activeFileLabel) return activeFileLabel;
    return viewer?.path?.split('/').pop() ?? '';
  }, [activeFileLabel, viewer?.path]);
  const workspaceLabel = modelReadyTarget
    ? `Getting ${modelReadyTarget.model} ready`
    : effectiveRoot
      ? (inspectedFileLabel ? `${abbrevHome(effectiveRoot)} · ${inspectedFileLabel}` : abbrevHome(effectiveRoot))
      : inspectedFileLabel;

  // Rewind 检查点：流内 user 消息。
  // 保留消息 id/content，选中即进入该消息的内联编辑——提交时走 append-only
  // 分支（editHistoryMessage），即消息级 rewind。
  // 按 id+content 判等：流式 assistant chunk 不会触发 Composer 重渲染。
  const rewindCheckpoints = useStore(selectRewindCheckpoints, checkpointsEqual);

  // Answer mode：isLoading 时扫描最近消息中 awaiting_confirmation 的自由文本
  // user_question 工具调用（对齐 InputArea.tsx:238 派生逻辑）。命中时 composer
  // 进入 answer 态：submit 走 store.answerQuestion，另有 Skip 跳过。
  const pendingFreeformQuestionToolCall = useStore(selectPendingFreeformQuestion);

  const isAnswering = !!pendingFreeformQuestionToolCall;
  const questionText = pendingFreeformQuestionToolCall?.confirmationData?.question
    ?? pendingFreeformQuestionToolCall?.confirmationData?.questions?.[0]?.question
    ?? '';

  // 拖放只接收系统文件管理器拖入的文件（VSCode webview 中需按住 Shift），
  // 注意:VSCode 官方暂时已处理资源管理器的拖拽 webview 的支持，后续如果支持了再处理。
  const [dragActive, setDragActive] = useState(false);
  // 子元素间移动会成对触发 enter/leave，用计数判断是否真正离开拖放区。
  const dragDepth = useRef(0);
  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types ?? []).includes('Files');
  const handleDragEnter = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    dragDepth.current += 1;
    setDragActive(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    if ((e.dataTransfer.files?.length ?? 0) > 0) {
      addFiles(e.dataTransfer.files);
    }
  };

  const setTextAndCursor = (next: string, focus = true) => {
    setText(next);
    queueMicrotask(() => {
      if (focus) taRef.current?.focus();
      taRef.current?.setSelectionRange(next.length, next.length);
    });
    requestAnimationFrame(autosize);
  };

  // 附件超限提示：短暂展示后自动消失（粘进 attach-zone 上方）。
  const attachHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showAttachHint = (msg: string) => {
    setAttachHint(msg);
    if (attachHintTimer.current) clearTimeout(attachHintTimer.current);
    attachHintTimer.current = setTimeout(() => setAttachHint(null), 5000);
  };

  const rejectImageAttachment = () => {
    const policy = imagePolicyRef.current;
    if (policy.supportsVision !== false) return false;
    showAttachHint(t('Composer.ImageModelUnsupported', [policy.model]));
    return true;
  };

  const attachBlob = (name: string, blob: Blob, owner = captureDraftOwner()) => {
    const image = blob.type.startsWith('image/') || isImageFileName(name);
    if (image && rejectImageAttachment()) {
      releaseDraftOwner(owner);
      return;
    }
    void readAsDataURL(blob).then((content) => {
      if (image && rejectImageAttachment()) return;
      updateAttachments(resolveDraftOwner(owner), (prev) => [...prev, {
        type: image ? 'image' : 'file',
        name,
        content,
      }]);
    }).catch(() => undefined).finally(() => releaseDraftOwner(owner));
  };

  const addFiles = (files: FileList | File[]) => {
    Array.from(files).forEach((file) => {
      const ext = normalizeExt(file.name);
      const image = isSupportedAttachmentImage(file.type, ext);
      if (!image && !isSupportedAttachmentFile(file.type, ext, file.name)) {
        showAttachHint(t('Composer.AttachUnsupported', [file.name]));
        return;
      }
      const owner = captureDraftOwner();
      if (image && rejectImageAttachment()) {
        releaseDraftOwner(owner);
        return;
      }
      if (file.size <= MAX_ATTACHMENT_SIZE) {
        attachBlob(file.name, file, owner);
        return;
      }
      // 超限图片先尝试缩放（对齐 CLI 的 resize 语义），缩不进上限才提示跳过；
      // 非图片超限直接提示——此前的静默丢弃让用户完全无感。
      if (image) {
        void downscaleImageToFit(file, MAX_ATTACHMENT_SIZE).then((blob) => {
          if (blob) {
            attachBlob(file.name, blob, owner);
          } else {
            releaseDraftOwner(owner);
            showAttachHint(t('Composer.AttachTooLarge', [file.name, formatBytes(file.size), formatBytes(MAX_ATTACHMENT_SIZE)]));
          }
        });
      } else {
        releaseDraftOwner(owner);
        showAttachHint(t('Composer.AttachTooLarge', [file.name, formatBytes(file.size), formatBytes(MAX_ATTACHMENT_SIZE)]));
      }
    });
  };

  // VSCode 原生文件选择框：普通文件为路径引用，图片由宿主转 base64；图片策略与本地上传一致。
  const pickHostAttachments = () => {
    const owner = captureDraftOwner();
    // 原生选择框等待用户确认或取消，不受普通 RPC 的 30 秒超时限制。
    void rpc.request('pickAttachments', { allowImages: imagePolicyRef.current.supportsVision !== false }, { timeoutMs: null })
      .then(({ attachments: picked, rejected }) => {
        const accepted = picked.filter((a) => !(isImageAttachment(a) && rejectImageAttachment()));
        if (accepted.length > 0) {
          updateAttachments(resolveDraftOwner(owner), (prev) => [...prev, ...accepted]);
        }
        if (rejected.length > 0) showAttachHint(`${rejected[0].name}: ${rejected[0].reason}`);
      })
      .catch((err: unknown) => {
        if (err instanceof RpcError) showAttachHint(err.message);
      })
      .finally(() => releaseDraftOwner(owner));
  };

  const pickLocalFiles = () => {
    fileInputRef.current?.click();
  };

  // 剪贴板图片/文件 → 附件（与拖放、文件选择同一管线，含缩放与超限提示）。
  // 只含文本时交给 textarea 原生粘贴。
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length === 0) return;
    e.preventDefault();
    addFiles(files);
  };

  // 用户/工作区/插件自定义的同名 context skill 优先，交给宿主展开，不在本地打开面板；
  // 内置来源（builtin）不算覆盖。
  const hasUserContextCommand = useStore((s) => s.skillItems.some(
    (item) => item.name === 'context' && item.source !== 'builtin',
  ));
  const interceptsContext = host.hostType === 'vscode' && !hasUserContextCommand;
  const isVscodeContext = (value: string) => interceptsContext && value.trim() === '/context';
  const canShowLiveContext = viewMode === 'live' && Boolean(currentSessionId);

  const openContextFromCommand = (returnFocus: HTMLElement | null, clearCommand: boolean) => {
    setContextCommand({ returnFocus });
    setShowSlashMenu(false);
    if (clearCommand) {
      setText('');
      requestAnimationFrame(autosize);
    }
    setShowContextPop(true);
    if (canShowLiveContext) postMessage({ type: 'refreshContext' });
  };

  const submit = (
    overrideContent?: string,
    queuePriority?: 'now' | 'next',
    returnFocus: HTMLElement | null = taRef.current,
  ) => {
    // Answer mode：命中自由文本问题 → 走 store.answerQuestion（不回显为普通消息）
    if (isAnswering && pendingFreeformQuestionToolCall && overrideContent === undefined) {
      answerQuestion(pendingFreeformQuestionToolCall.id, text);
      setText('');
      requestAnimationFrame(autosize);
      return;
    }
    const content = (overrideContent ?? text).trim();
    if (isVscodeContext(content)) {
      openContextFromCommand(returnFocus, overrideContent === undefined);
      return;
    }
    if (!content && attachments.length === 0) return;
    if (attachments.some(isImageAttachment) && effectiveSupportsVision === false) {
      showAttachHint(t('Composer.ImageModelUnsupported', [effectiveModel ?? modelLabel]));
      return;
    }
    const compactCommand = isCompactCommand(content);
    const state = useStore.getState();
    // Compaction changes the active transcript root. Never start another one
    // while a compaction is in flight. A /compact typed while a turn is running
    // is queued (CLI parity) and runs once the turn is over.
    if (state.editSubmitting || state.isCompacting) return;
    const payload = attachments.map((a) => ({
      type: a.type,
      name: a.name,
      path: a.path,
      content: a.content,
      lineRange: a.lineRange,
    }));
    // 在历史预览态下发送 = 继续这段历史对话：告诉宿主先 resume 同一个 sessionId，
    // 再离开预览态（同 id 调用 setCurrentSession 只把 viewMode 切回 live，消息保留）。
    // 不这么做的话 prompt 会落到宿主的 currentSession（另一个会话），界面会永久转圈。
    const resumeSessionId = state.viewMode === 'history' && state.currentSessionId
      ? state.currentSessionId
      : undefined;
    if (resumeSessionId) state.setCurrentSession(resumeSessionId);
    // 客户端生成稳定消息 id：与本地消息卡同一 id，随 send 消息交给宿主持久化，
    // 之后内联编辑以此为定位依据。
    const messageId = crypto.randomUUID();
    if (state.isLoading && payload.length === 0) {
      // 忙碌：交给宿主队列（CLI 行为），由 queue_changed 快照回显，送达时再出用户消息卡。
      // /compact 同样入队，本轮结束后由宿主执行；⌘/Ctrl+Enter 可直接以 priority: 'now' 抢占插入。
      postMessage({
        type: 'queueEnqueue',
        id: messageId,
        content,
        includeEditorContext: activeFileIncluded,
        ...(queuePriority && !content.startsWith('/') ? { priority: queuePriority } : {}),
        sessionId: state.currentSessionId ?? undefined,
      });
    } else if (state.isLoading) {
      // 队列只存文本：带附件的输入忙碌时暂不支持，保留草稿。
      showAttachHint(t('Composer.QueueNoAttachments'));
      return;
    } else {
      if (compactCommand) state.setCompacting(true);
      state.setLoading(true);
      const structuredInput = attachments.length > 0 || /(^|\s)@[\w./-]+/.test(content);
      state.addMessage({
        id: messageId,
        role: 'user',
        content: content || `[${attachments.map((a) => a.name).join(', ')}]`,
        structuredInput,
        attachments: payload.length > 0 ? payload : undefined,
        isComplete: true,
      });
      state.addMessage({ id: crypto.randomUUID(), role: 'assistant', content: '', isComplete: false });
      postMessage({ type: 'send', content, attachments: payload, includeEditorContext: activeFileIncluded, resumeSessionId, messageId });
    }
    state.clearComposerDraft(draftOwnerId);
    requestAnimationFrame(autosize);
  };

  // 宿主预填（编辑器右键"解释/修复/添加到聊天"）：autoSend 直接发送，否则仅填入并聚焦。
  useEffect(() => {
    if (!composerPrefill) return;
    // A queued effect from the outgoing render must not claim another owner’s handoff.
    if (composerPrefill.reviewScope && currentSessionId !== useStore.getState().currentSessionId) return;
    const prefill = composerPrefill.reviewScope
      ? useStore.getState().consumeReviewDraftPrefill(composerPrefill.requestId)
      : composerPrefill;
    if (!prefill) return;
    if (!composerPrefill.reviewScope) setComposerPrefill(null);
    if (prefill.autoSend) {
      submit(prefill.text);
    } else {
      setTextAndCursor(prefill.text);
    }
  }, [composerPrefill, currentSessionId]);

  const stop = () => {
    const state = useStore.getState();
    if (state.isStopping) return;
    state.setStopping(true);
    postMessage({ type: 'cancel', sessionId: state.currentSessionId ?? undefined });
  };

  const cycleMode = usePermissionModeCycle();

  const openModelPop = () => {
    setShowModelPop(true);
  };

  const closeModelPop = () => {
    setShowModelPop(false);
  };

  /** 后台任务浮层开关（slash __agents 用）。 */
  const toggleTaskPop = () => setShowTaskPop((v) => !v);

  // 消息流里的「已转入后台」行点击后打开后台任务浮层；外部（如工作台 @diff/@terminal 引用）触发 vcoder:insertText 时写入草稿。
  useEffect(() => {
    const open = () => setShowTaskPop(true);
    const onOpenModelPicker = () => setShowModelPop(true);
    const onInsertText = (event: Event) => {
      const detail = (
        event as CustomEvent<{ text?: string; autoSend?: boolean; syncedToStore?: boolean }>
      ).detail;
      if (detail?.text && !detail.syncedToStore) {
        useStore.getState().appendToComposerDraft(detail.text, detail.autoSend);
      }
    };
    window.addEventListener('vcoder:open-task-pop', open);
    window.addEventListener('vcoder:openModelPicker', onOpenModelPicker);
    window.addEventListener('vcoder:insertText', onInsertText);
    return () => {
      window.removeEventListener('vcoder:open-task-pop', open);
      window.removeEventListener('vcoder:openModelPicker', onOpenModelPicker);
      window.removeEventListener('vcoder:insertText', onInsertText);
    };
  }, []);

  const handleSlashSelect = (command: string) => {
    setShowSlashMenu(false);
    // 答题态下 /context 与其他命令一样只填入文本，回车后作为答案提交。
    if (command === 'context' && interceptsContext && !isAnswering) {
      openContextFromCommand(
        slashTriggerType === 'button' ? slashButtonRef.current : taRef.current,
        slashTriggerType === 'input' && /^\/[\w-]*$/.test(text.trim()),
      );
      return;
    }
    if (command === '__attach_file') {
      fileInputRef.current?.click();
      return;
    }
    if (command === '__mention_file') {
      setMentionQuery('');
      setShowMention(true);
      return;
    }
    if (command === '__clear_conversation') {
      // 清空对话 = 发出普通 New Chat 意图；是否复用空白会话由宿主统一决定。
      setTextAndCursor('', false);
      postMessage({ type: 'newSession' });
      return;
    }
    if (command === '__switch_model') {
      openModelPop();
      return;
    }
    if (command === '__rewind') {
      const state = useStore.getState();
      if (state.isLoading || state.isStopping || state.editSubmitting || state.pendingFileChanges.length > 0) {
        return;
      }
      setTextAndCursor('', false);
      rewindPop.cancelClose();
      setShowRewind(true);
      return;
    }
    if (command === '__providers' || command === '__mcpservers' || command === '__plugins' || command === '__permissions') {
      const tab = command === '__providers' ? 'providers' : command === '__mcpservers' ? 'mcp' : command === '__plugins' ? 'plugins' : 'permissions';
      closeModelPop();
      setMgmtOpen(true);
      setMgmtTab(tab);
      return;
    }
    if (command === '__agents') {
      toggleTaskPop();
      return;
    }
    if (command === '__account') {
      // 账户/凭据管理在 MgmtPanel providers tab（/provider 重构后）
      closeModelPop();
      setMgmtOpen(true);
      setMgmtTab('providers');
      return;
    }
    if (command === '__config') {
      // 通用设置 → webview 内设置面板（general tab）
      closeModelPop();
      setMgmtOpen(true);
      setMgmtTab('general');
      return;
    }
    if (command === '__help') {
      postMessage({ type: 'openExternal', url: 'https://github.com/curu-labs/vbot' });
      return;
    }
    setTextAndCursor('/' + command);
  };

  const handleSlashOpenChange = (open: boolean, details?: { event?: Event }) => {
    if (open) { setShowSlashMenu(true); return; }
    // 点击 slash 按钮属于切换，由按钮自身的 onClick 处理，避免先关后开。
    const target = details?.event?.target as Node | null | undefined;
    if (target && slashButtonRef.current?.contains(target)) return;
    setShowSlashMenu(false);
    // 仅 Escape 关闭时交还焦点；外部点击/切往其他浮层不抢焦点
    const ev = details?.event;
    if (!ev || (ev instanceof KeyboardEvent && ev.key === 'Escape')) taRef.current?.focus();
  };

  // @ 提及动态检索：query 变化后防抖向宿主查询，过期响应丢弃；过滤与排序均由宿主完成。
  useEffect(() => {
    if (!showMention) return;
    let stale = false;
    const timer = setTimeout(() => {
      void searchWorkspaceEntries(mentionQuery).then((entries) => {
        if (!stale) setMentionResult({ root: effectiveRoot, query: mentionQuery, entries });
      });
    }, MENTION_SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [showMention, mentionQuery, effectiveRoot]);

  // 结果绑定产生它的工作区与查询词；当前组合尚无结果时不暴露旧候选，避免 Tab/Enter 选中过期项。
  const mentionEntries =
    mentionResult?.root === effectiveRoot && mentionResult.query === mentionQuery
      ? mentionResult.entries
      : EMPTY_MENTION_ENTRIES;

  const handleMentionPick = (item: MentionPickItem) => {
    setShowMention(false);
    // 用 @<path> 替换 textarea 中尾随的 @ 片段
    setTextAndCursor(text.replace(/@[\w./-]*$/, `@${item.path}`));
    // TODO: 同步加入草稿附件(待支持节点渲染)
    // setAttachments((prev) => [...prev, { type: item.type, path: item.path, name: item.name }]);
  };

  // 鼠标改选菜单高亮项与方向键等价：Enter 交给菜单执行高亮项。
  const markSlashNavigated = () => { slashNavigatedRef.current = true; };
  // 菜单关闭（Esc、外部点击、执行命令等）时清除选择标记，避免下次打开菜单沿用旧状态。
  useEffect(() => {
    if (!showSlashMenu) slashNavigatedRef.current = false;
  }, [showSlashMenu]);

  const onInputChange = (val: string) => {
    setText(val);
    slashNavigatedRef.current = false;
    if (val.startsWith('/') && !val.includes(' ')) {
      setShowSlashMenu(true);
      setSlashTriggerType('input');
      setSlashQuery(val.slice(1));
      setShowMention(false);
      return;
    }
    setShowSlashMenu(false);
    // @ mention：检测尾随 @ 片段（`/@([\w./-]*)$/`）
    const m = val.match(/@([\w./-]*)$/);
    if (m) {
      setMentionQuery(m[1]);
      setShowMention(true);
    } else {
      setShowMention(false);
    }
  };

  const isTinted = Boolean(permissionMode && permissionMode !== 'default');
  const hasContextCommand = isVscodeContext(text);
  const submitsContextCommand = hasContextCommand && !isAnswering;
  const canEnqueueWhileBusy =
    isLoading && !isCompacting && text.trim().length > 0 && attachments.length === 0;
  const sendState = isCompacting
    ? 'stop'
    : submitsContextCommand || canEnqueueWhileBusy
      ? 'ready'
      : isLoading
        ? 'stop'
        : text.trim() || attachments.length > 0
          ? 'ready'
          : 'idle';
  const sendLabel = isCompacting
    ? t('ContextUsage.Compacting')
    : submitsContextCommand
      ? t('V2Slash.BuiltinContext')
      : canEnqueueWhileBusy
        ? t('V2.Composer.Enqueue')
        : isLoading
          ? t('V2.Composer.Stop')
          : t('Common.Send');

  const attachControl = host.hostType === 'vscode' ? (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot="composer-attach-btn"
        disabled={isCompacting}
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            title={t('V2Slash.AttachFile')}
            aria-label={t('Common.AddFiles')}
          />
        }
      >
        <Plus size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        className="w-auto min-w-44"
      >
        <DropdownMenuItem onClick={pickLocalFiles}>
          <Upload />
          {t('Composer.AttachFromLocal')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={pickHostAttachments}>
          <Files />
          {t('Composer.AttachFromVSCode')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Button
      data-slot="composer-attach-btn"
      size="icon-sm"
      variant="ghost"
      title={t('V2Slash.AttachFile')}
      aria-label={t('Common.AddFiles')}
      disabled={isCompacting}
      onClick={pickLocalFiles}
    >
      <Plus size={14} />
    </Button>
  )

  return (
    <div
      id="composer-zone"
      data-slot="composer-zone"
      className="relative shrink-0 px-3 pb-3 @container"
      onDragOver={(e) => { e.preventDefault(); }}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dragActive && (
        <div
          data-slot="composer-drop-overlay"
          className="pointer-events-none absolute inset-x-3 top-0 bottom-3 z-20 flex flex-col items-center justify-center gap-1.5 rounded-3xl border-2 border-dashed border-primary bg-background/85 text-sm text-foreground backdrop-blur-sm"
        >
          <FileIcon size={24} />
          <span className="text-center">{t('Composer.DropToAttach')}</span>
        </div>
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={effectiveSupportsVision === false ? NON_IMAGE_ATTACHMENT_ACCEPT : `${IMAGE_ATTACHMENT_ACCEPT},${NON_IMAGE_ATTACHMENT_ACCEPT}`}
        className="hidden"
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <MentionMenu
        open={showMention}
        onOpenChange={setShowMention}
        entries={mentionEntries}
        query={mentionQuery}
        onPick={handleMentionPick}
        anchor={composerRef}
      />
      <SlashMenu
        open={showSlashMenu}
        onOpenChange={handleSlashOpenChange}
        anchor={composerRef}
        menuRef={slashMenuRef}
        searchQuery={slashQuery}
        showFilter={slashTriggerType === 'button'}
        onSelect={handleSlashSelect}
        onHasItemsChange={setSlashMenuHasItems}
        onUserSelect={markSlashNavigated}
      />
      <div
        id="composer"
        data-slot="composer"
        data-mode={permissionMode}
        data-tinted={isTinted ? 'true' : undefined}
        className={cn(
          'relative overflow-visible rounded-3xl border border-border bg-secondary shadow-card transition-[border-color,box-shadow,background-color] duration-200 focus-within:shadow-focus',
          'data-[mode=plan]:border-mode-plan/55 data-[mode=plan]:bg-[color-mix(in_srgb,var(--vc-mode-plan)_6%,var(--vc-secondary))] data-[mode=plan]:focus-within:border-mode-plan/85 data-[mode=plan]:focus-within:shadow-[var(--vc-shadow-card),0_0_0_3px_color-mix(in_srgb,var(--vc-mode-plan)_12%,transparent)]',
          'data-[mode=acceptEdits]:border-mode-accept/55 data-[mode=acceptEdits]:bg-[color-mix(in_srgb,var(--vc-mode-accept)_6%,var(--vc-secondary))] data-[mode=acceptEdits]:focus-within:border-mode-accept/85 data-[mode=acceptEdits]:focus-within:shadow-[var(--vc-shadow-card),0_0_0_3px_color-mix(in_srgb,var(--vc-mode-accept)_12%,transparent)]',
          'data-[mode=bypassPermissions]:border-mode-danger/55 data-[mode=bypassPermissions]:bg-[color-mix(in_srgb,var(--vc-mode-danger)_6%,var(--vc-secondary))] data-[mode=bypassPermissions]:focus-within:border-mode-danger/85 data-[mode=bypassPermissions]:focus-within:shadow-[var(--vc-shadow-card),0_0_0_3px_color-mix(in_srgb,var(--vc-mode-danger)_12%,transparent)]',
          'data-[mode=dontAsk]:border-mode-danger/55 data-[mode=dontAsk]:bg-[color-mix(in_srgb,var(--vc-mode-danger)_6%,var(--vc-secondary))] data-[mode=dontAsk]:focus-within:border-mode-danger/85 data-[mode=dontAsk]:focus-within:shadow-[var(--vc-shadow-card),0_0_0_3px_color-mix(in_srgb,var(--vc-mode-danger)_12%,transparent)]',
        )}
        ref={composerRef}
      >
        <div
          data-slot="composer-workspace"
          data-preparing={modelReadyTarget ? 'true' : undefined}
          className="relative flex h-8 items-center gap-2.5 overflow-hidden rounded-t-3xl px-4 text-sm font-medium text-foreground [&_svg]:size-[15px] [&_svg]:shrink-0 dot-grid [&>*]:relative [&>*]:z-1 after:pointer-events-none after:absolute after:inset-0 after:dot-grid after:[--dot-grid-alpha:100%] after:opacity-0 after:transition-opacity after:duration-200 hover:after:opacity-14 hover:after:duration-90 after:[mask-image:radial-gradient(ellipse_58px_28px_at_var(--sx,72%)_50%,#000_0%,transparent_72%)]"
          aria-label="Workspace context"
          aria-live="polite"
          onMouseMove={trackWorkspaceSpot}
        >
          {!isLoading && (
            <>
              <GitBranch size={15} />
              <span
                data-slot="workspace-label"
                className="min-w-0 flex-1 truncate animate-rise-in"
                key={modelReadyTarget?.model ?? 'workspace'}
              >
                {workspaceLabel}
              </span>
              <IdleTodoIndicator />
            </>
          )}
          {/* 工作状态行（composer 头部：融合实时待办步骤 + esc/秒/token） */}
          <WorkingIndicator active={isLoading} reconnectAttempt={reconnectAttempt} />
        </div>
        {showRewind && (
          <RewindPopover
            checkpoints={rewindCheckpoints}
            closing={rewindPop.closing}
            onClose={rewindPop.close}
          />
        )}
        <ComposerQueueList />
        {attachHint && (
          <div id="attach-hint" data-slot="attach-hint" className="px-2 py-1 text-sm text-warning">
            {attachHint}
          </div>
        )}
        {attachments.length > 0 && (
          <AttachmentList
            className="px-2 pb-1 [&_>[data-slot=attachment]]:pl-2"
            items={attachments.map((a) => ({ ...a, id: a.id ?? getAttachmentId(a) }))}
            onRemove={(item) => {
              setAttachments((prev) => prev.filter((a) => (a.id ?? getAttachmentId(a)) !== item.id));
            }}
          />
        )}
        {isAnswering && (
          <div
            id="answer-mode-strip"
            data-slot="answer-mode-strip"
            className="flex items-center gap-2 border-b border-border bg-primary/7 px-3.5 py-1.5 text-sm text-foreground"
          >
            <span data-slot="ams-status" className="flex min-w-0 shrink-0 items-center gap-1.5">
              <span data-slot="ams-label" className="shrink-0 text-xs font-bold tracking-[0.04em] text-primary uppercase">
                {t('Agent.QuestionTitle')}
              </span>
            </span>
            <span data-slot="ams-question" className="min-w-0 flex-1 truncate font-medium text-foreground" title={questionText}>
              {questionText}
            </span>
            <button
              type="button"
              data-slot="ams-skip"
              className="shrink-0 cursor-pointer rounded-xl border border-border bg-transparent px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:border-muted-foreground hover:text-foreground"
              onClick={() => {
                if (pendingFreeformQuestionToolCall) {
                  answerQuestion(pendingFreeformQuestionToolCall.id, '');
                  setText('');
                  requestAnimationFrame(autosize);
                }
              }}
            >
              {t('Agent.QuestionSkip')}
            </button>
          </div>
        )}
        <div
          data-slot="composer-input-shell"
          className="mx-1 mb-1 flex min-h-24 flex-col rounded-[20px] border border-border bg-muted @max-[320px]:mx-0.5"
        >
          <textarea
            id="input"
            data-slot="composer-input"
            ref={taRef}
            rows={1}
            value={text}
            disabled={isCompacting}
            aria-busy={isCompacting}
            className="max-h-[130px] min-h-[50px] w-full resize-none border-0 bg-transparent px-4 pt-3.5 pb-0 font-sans text-base leading-normal text-foreground outline-none placeholder:text-base placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
            placeholder={isCompacting ? t('ContextUsage.Compacting') : isAnswering ? t('Agent.QuestionPlaceholder') : isLoading ? t('Composer.QueuePlaceholder') : t('V2.Composer.Placeholder')}
            onChange={(e) => { onInputChange(e.target.value); autosize(); }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              const ne = e.nativeEvent as unknown as { isComposing?: boolean; keyCode?: number };
              const composing = ne.isComposing === true || ne.keyCode === 229;
              if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); cycleMode(); return; }
              if (e.key === 'Enter' && !e.shiftKey && !composing && text.trim().toLowerCase() === '/clear') {
                e.preventDefault();
                handleSlashSelect('__clear_conversation');
                return;
              }
              if (showSlashMenu && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) slashNavigatedRef.current = true;
              // 用户在菜单里用方向键或鼠标选过项时，Enter 交给菜单执行高亮项。
              if (e.key === 'Enter' && hasContextCommand && !(showSlashMenu && slashNavigatedRef.current)) {
                // 阻止斜杠菜单在 window 上的监听器重复处理这次 Enter。
                e.stopPropagation();
                if (e.shiftKey || composing) return;
                e.preventDefault();
                setShowSlashMenu(false);
                submit();
                return;
              }
              if (showSlashMenu) {
                if (['ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) return;
                if (e.key === 'Enter' && slashMenuHasItems) { e.preventDefault(); return; }
              }
              if (showMention) {
                if (['ArrowUp', 'ArrowDown', 'Escape', 'Enter', 'Tab'].includes(e.key)) { e.preventDefault(); return; }
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !composing) {
                e.preventDefault();
                submit(undefined, isLoading ? 'now' : undefined);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !composing) { e.preventDefault(); submit(); }
            }}
          />
          <div
            id="composer-foot"
            data-slot="composer-foot"
            className="mt-auto flex min-w-0 items-center gap-[5px] overflow-hidden px-2.5 pt-0.5 pb-2 @max-[380px]:gap-[3px] @max-[380px]:px-1.5 @max-[320px]:gap-0.5 @max-[320px]:px-1"
          >
            {attachControl}
            <Button
              ref={slashButtonRef}
              id="slash-btn"
              data-slot="composer-slash-btn"
              className='shrink-0'
              size='icon-sm'
              variant='ghost'
              title={t('V2Slash.GroupSlashCommands')}
              aria-label={t('V2Slash.GroupSlashCommands')}
              aria-controls="slash-pop"
              aria-expanded={showSlashMenu}
              disabled={isCompacting}
              onClick={() => {
                if (showSlashMenu) {
                  setShowSlashMenu(false);
                  taRef.current?.focus();
                  return;
                }
                setSlashQuery('');
                setSlashTriggerType('button');
                setShowSlashMenu(true);
              }}
            >
              <SquareSlash />
            </Button>
            {activeFileLabel && (
              <button
                type="button"
                id="ctx-file-chip"
                data-slot="ctx-file-chip"
                data-active={activeFileIncluded ? 'true' : 'false'}
                className={cn(
                  'ml-0.5 flex max-w-[min(38%,280px)] min-w-0 flex-initial cursor-pointer items-center gap-[5px] overflow-hidden rounded-xl border-0 bg-transparent px-[7px] py-[3px] font-sans text-xs whitespace-nowrap text-muted-foreground transition-opacity duration-150 select-none hover:bg-accent hover:text-foreground @max-[380px]:ml-0 @max-[380px]:max-w-[62px] @max-[380px]:gap-[3px] @max-[380px]:px-[5px] @max-[320px]:max-w-5 @max-[320px]:gap-0',
                  !activeFileIncluded && 'line-through opacity-45',
                )}
                title={t('V2.Composer.ToggleActiveFileChip')}
                aria-label={`${t('V2.Composer.ToggleActiveFileChip')}: ${activeFileLabel}`}
                aria-pressed={activeFileIncluded}
                onClick={() => setActiveFileIncluded(!activeFileIncluded)}
              >
                <span data-slot="ctx-chip-icon" className="flex shrink-0 [&_svg]:size-2.5">
                  <FileIcon size={12} />
                </span>
                <span data-slot="ctx-chip-label" className="min-w-0 truncate @max-[320px]:hidden">
                  {activeFileLabel}
                </span>
              </button>
            )}
            <span id="cf-spacer" data-slot="composer-spacer" className="min-w-0 flex-1" />
            <TaskPop open={showTaskPop} onOpenChange={setShowTaskPop} />
            <ModelPicker
              open={showModelPop}
              onOpenChange={setShowModelPop}
              hasImage={attachments.some(isImageAttachment)}
              onImageUnsupported={(model) => showAttachHint(t('Composer.ImageModelUnsupported', [model]))}
              onApply={handleModelApply}
            />
            {host.hostType === 'vscode' ? (contextDetail || contextCommand) && (
              <CtxPop
                detail={contextDetail}
                open={showContextPop}
                onOpenChange={(open) => {
                  if (open) setContextCommand(null);
                  setShowContextPop(open);
                }}
                onOpenChangeComplete={(open) => {
                  // 命令打开的面板保持挂载，直到关闭动画结束、焦点归还后再清除命令态。
                  if (!open) setContextCommand(null);
                }}
                fallbackAnchor={sendButtonRef}
                finalFocus={contextCommand
                  ? (closeType) => closeType === 'keyboard' ? contextCommand.returnFocus : false
                  : undefined}
              />
            ) : contextDetail && <CtxPop detail={contextDetail} />}
            <PermissionModePicker />
            <button
              ref={sendButtonRef}
              type="button"
              id="send-btn"
              data-slot="composer-send-btn"
              data-state={sendState}
              className={cn(
                'ml-0.5 flex size-7 min-w-7 shrink-0 items-center justify-center rounded-[10px] transition-all duration-160 disabled:cursor-not-allowed disabled:opacity-50 @max-[380px]:ml-0',
                sendState === 'ready'
                  ? 'cursor-pointer border border-transparent bg-primary text-primary-foreground shadow-xs hover:brightness-110 [&_svg]:size-[15px]'
                  : sendState === 'stop'
                    ? 'cursor-pointer border border-border bg-accent text-foreground hover:bg-muted [&_svg]:size-2.5'
                    : 'cursor-default border border-foreground/[0.06] bg-foreground/[0.05] text-muted-foreground/65 [&_svg]:size-[15px]',
              )}
              title={sendLabel}
              aria-label={sendLabel}
              aria-busy={isCompacting}
              disabled={isCompacting || editSubmitting}
              onClick={
                isCompacting
                  ? undefined
                  : sendState === 'stop'
                    ? stop
                    : () => submit(undefined, undefined, sendButtonRef.current)
              }
            >
              {isCompacting ? (
                <Activity aria-hidden="true" />
              ) : sendState === 'stop' ? (
                <Square fill='currentColor' aria-hidden="true" />
              ) : (
                <ArrowUp aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 空闲态下若有未完成的中途待办，在工作区顶栏右侧安静显示胶囊，避免 Composer 整树订阅 tasks。 */
function IdleTodoIndicator() {
  const tasks = useStore((s) => s.tasks);
  return <TodoWidget tasks={tasks} variant="idle" />;
}
