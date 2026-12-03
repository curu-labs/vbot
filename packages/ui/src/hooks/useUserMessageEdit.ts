/**
 * useUserMessageEdit —— 用户消息内联编辑与检查点回退（Restore Checkpoint）状态机 Hook。
 *
 * 供 `UserMessage`（MessageStream）管理编辑草稿、检查点预览请求、一键 Restore Checkpoint 与确认对话框状态。
 */
import { useEffect, useRef, useState } from 'react';
import type { ChatMessage, RewindMode } from '../types';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { useI18n } from '../i18n/I18nProvider';
import { formatMessageTimestamp } from '../utils/timeFormat';

export function autosizeTextarea(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${Math.min(320, el.scrollHeight)}px`;
}

export function useUserMessageEdit(msg: ChatMessage, sessionId: string) {
  const { t, language } = useI18n();
  // 只挑本条消息关心的字段：编辑草稿/回退预览仅在编辑本条时订阅，
  // 流式 flush 与其他消息的编辑按键都不会让本行重渲染
  const {
    editingMessageId,
    editDraft,
    editSubmitting,
    isLoading,
    isStopping,
    hasPendingChanges,
    currentSessionId,
    lastEditedTurn,
    rewindPreview,
  } = useStore((s) => {
    const editingThis = s.editingMessageId === msg.id;
    return {
      editingMessageId: editingThis ? s.editingMessageId : null,
      editDraft: editingThis ? s.editDraft : null,
      editSubmitting: s.editSubmitting,
      isLoading: s.isLoading,
      isStopping: s.isStopping,
      hasPendingChanges: s.pendingFileChanges.length > 0,
      currentSessionId: s.currentSessionId,
      lastEditedTurn: s.lastEditedTurn,
      rewindPreview: editingThis ? s.rewindPreview : null,
    };
  }, shallow);

  const isCurrentSession = currentSessionId === sessionId;
  const busy = isCurrentSession && (isLoading || isStopping);
  const hasPendingDiff = isCurrentSession && hasPendingChanges;
  const canEdit =
    isCurrentSession &&
    !busy &&
    !hasPendingDiff &&
    msg.structuredInput !== true &&
    msg.content.trim().length > 0;

  const isEditing = editingMessageId === msg.id;
  const draft = editDraft ?? msg.content;
  const changed = draft.trim() !== msg.content.trim();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [checkpointDirect, setCheckpointDirect] = useState(false);
  const canSubmitDraft =
    draft.trim().length > 0 && (changed || checkpointDirect) && !editSubmitting;
  const [rewindMode, setRewindMode] = useState<RewindMode>('conversation');
  const [removedCount, setRemovedCount] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isEditing && !checkpointDirect && textareaRef.current) {
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
      autosizeTextarea(textareaRef.current);
    }
  }, [isEditing, checkpointDirect]);

  // 进入编辑即请求文件检查点预览（宿主 file-history diff 统计）；退出编辑时取消在途请求。
  useEffect(() => {
    if (!isEditing) return;
    const controller = new AbortController();
    void useStore
      .getState()
      .requestRewindPreview(sessionId, msg.id, controller.signal);
    return () => controller.abort();
  }, [isEditing, sessionId, msg.id]);

  const preview =
    rewindPreview &&
    rewindPreview.sessionId === sessionId &&
    rewindPreview.targetMessageId === msg.id
      ? rewindPreview
      : null;
  const canRestoreCode = preview?.canRestore === true;
  const codeMode = rewindMode === 'code' || rewindMode === 'both';

  useEffect(() => {
    if (
      checkpointDirect &&
      confirmOpen &&
      canRestoreCode &&
      rewindMode === 'conversation'
    ) {
      setRewindMode('both');
    }
  }, [checkpointDirect, confirmOpen, canRestoreCode, rewindMode]);

  const openConfirm = (mode: RewindMode = 'conversation') => {
    if (editSubmitting) return;
    if (mode !== 'code' && !canSubmitDraft) return;
    if (mode !== 'conversation' && !canRestoreCode) return;
    setCheckpointDirect(false);
    setRewindMode(mode);
    setRemovedCount(useStore.getState().getRemovedCountForEdit(sessionId, msg.id));
    setConfirmOpen(true);
  };

  const openCheckpointRestore = () => {
    if (!canEdit || editSubmitting) return;
    useStore.getState().beginEditMessage(sessionId, msg.id, msg.content);
    setCheckpointDirect(true);
    setRewindMode(canRestoreCode ? 'both' : 'conversation');
    setRemovedCount(useStore.getState().getRemovedCountForEdit(sessionId, msg.id));
    setConfirmOpen(true);
  };

  const beginInlineEdit = () => {
    setCheckpointDirect(false);
    useStore.getState().beginEditMessage(sessionId, msg.id, msg.content);
  };

  const closeConfirm = () => {
    setConfirmOpen(false);
    if (checkpointDirect) {
      setCheckpointDirect(false);
      useStore.getState().cancelEditMessage();
      return;
    }
    queueMicrotask(() => saveButtonRef.current?.focus());
  };

  const confirmSave = () => {
    const nextDraft = (useStore.getState().editDraft ?? msg.content).trim();
    if (!nextDraft || editSubmitting) return;
    if (codeMode && !canRestoreCode) return;
    if (!useStore.getState().submitEdit(sessionId, msg.id, nextDraft, rewindMode)) {
      return;
    }
    setCheckpointDirect(false);
    setConfirmOpen(false);
  };

  const cancelEdit = () => {
    setCheckpointDirect(false);
    setConfirmOpen(false);
    useStore.getState().cancelEditMessage();
    queueMicrotask(() => editButtonRef.current?.focus());
  };

  const modeOptions: Array<{ mode: RewindMode; label: string; disabled: boolean }> = [
    {
      mode: 'both',
      label: t('V2.Edit.ModeBoth'),
      disabled: !canRestoreCode || !canSubmitDraft,
    },
    {
      mode: 'conversation',
      label: t('V2.Edit.ModeConversation'),
      disabled: !canSubmitDraft,
    },
    {
      mode: 'code',
      label: t('V2.Edit.ModeCode'),
      disabled: !canRestoreCode,
    },
  ];

  const previewText = !preview
    ? t('V2.Edit.PreviewLoading')
    : !preview.canRestore
      ? t('V2.Edit.PreviewNone')
      : preview.filesChanged.length === 0
        ? t('V2.Edit.PreviewNoChanges')
        : null;

  const disabledReason = busy
    ? t('V2.Edit.DisabledBusy')
    : hasPendingDiff
      ? t('V2.Edit.DisabledPendingDiff')
      : msg.structuredInput
        ? t('V2.Edit.DisabledStructured')
        : undefined;

  const showRetry =
    isCurrentSession &&
    lastEditedTurn?.operation !== 'retry' &&
    lastEditedTurn?.sessionId === sessionId &&
    lastEditedTurn.replacementMessageId === msg.id &&
    lastEditedTurn.generationFailed === true &&
    !isLoading;

  const timestamp = formatMessageTimestamp(msg.timestamp, language);
  const showInlineEditor = isEditing && !checkpointDirect;

  return {
    t,
    language,
    busy,
    canEdit,
    isEditing,
    showInlineEditor,
    draft,
    editSubmitting,
    canSubmitDraft,
    confirmOpen,
    rewindMode,
    setRewindMode,
    removedCount,
    preview,
    canRestoreCode,
    codeMode,
    modeOptions,
    previewText,
    disabledReason,
    showRetry,
    timestamp,
    textareaRef,
    editButtonRef,
    saveButtonRef,
    beginInlineEdit,
    openConfirm,
    openCheckpointRestore,
    closeConfirm,
    confirmSave,
    cancelEdit,
  };
}
