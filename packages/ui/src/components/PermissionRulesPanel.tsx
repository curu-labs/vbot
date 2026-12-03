/**
 * Permission Rules Management Panel — Minimalist V2
 * Borderless hairline rows + single `···` context menu + pushed form view (zero box soup, zero accordion jump).
 */

import { useState, useMemo, useEffect, useRef } from 'react';
import {
  categorizePermissionRuleToolName,
  type PermissionRule,
} from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Ellipsis, Search, X } from 'lucide-react';

interface PermissionRulesPanelProps {
  visible: boolean;
  onClose: () => void;
  /**
   * 嵌入式渲染（MgmtPanel 的 permissions 二级页使用）：
   * 不绘制重复标题栏与第二层全屏遮罩，新建/编辑表单以全幅推入子页渲染，列表行高永不跳动。
   */
  embedded?: boolean;
  /** 由外层顶栏渲染 `+ 新建` 时隐藏内部工具栏的新建按钮。 */
  hideToolbarCreate?: boolean;
  /** 外层顶栏点击 `+ 新建` 递增此信号，推入新建表单页。 */
  createSignal?: number;
  /** 外层顶栏点击 `‹ 返回` 递增此信号，退出新建/编辑表单页。 */
  cancelSignal?: number;
  /** 通知外层当前是否处于推入表单页（用于切换顶栏返回文案与隐藏 `+ 新建`）。 */
  onEditingChange?: (editing: boolean, isCreating: boolean) => void;
}

const CATEGORIES = ['all', 'file', 'terminal', 'mcp', 'other'] as const;

const FORM_CONTROL_CLASS =
  'h-8 w-full rounded-lg border border-border bg-muted/50 px-2.5 font-sans text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-primary';

export function PermissionRulesPanel({
  visible,
  onClose,
  embedded,
  hideToolbarCreate,
  createSignal,
  cancelSignal,
  onEditingChange,
}: PermissionRulesPanelProps) {
  const { t } = useI18n();
  const {
    permissionRules,
    loadPermissionRules,
    addPermissionRule,
    updatePermissionRule,
    deletePermissionRule,
    clearPermissionRules,
  } = useStore(
    (s) => ({
      permissionRules: s.permissionRules,
      loadPermissionRules: s.loadPermissionRules,
      addPermissionRule: s.addPermissionRule,
      updatePermissionRule: s.updatePermissionRule,
      deletePermissionRule: s.deletePermissionRule,
      clearPermissionRules: s.clearPermissionRules,
    }),
    shallow,
  );

  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingRule, setEditingRule] = useState<PermissionRule | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false);
  const clearSubmittedRef = useRef(false);
  useEffect(() => {
    if (isClearConfirmOpen) clearSubmittedRef.current = false;
  }, [isClearConfirmOpen]);

  const prevCreateSignal = useRef(createSignal ?? 0);
  const prevCancelSignal = useRef(cancelSignal ?? 0);

  useEffect(() => {
    if (visible) {
      loadPermissionRules();
    } else {
      setIsClearConfirmOpen(false);
      setEditingRule(null);
      setIsCreatingNew(false);
    }
  }, [visible, loadPermissionRules]);

  useEffect(() => {
    onEditingChange?.(Boolean(editingRule), isCreatingNew);
  }, [editingRule, isCreatingNew, onEditingChange]);

  const openCreateForm = () => {
    const now = new Date().toISOString();
    setEditingRule({
      id: '',
      toolName: '',
      pattern: '',
      action: 'allow',
      createdAt: now,
      updatedAt: now,
    });
    setIsCreatingNew(true);
  };

  useEffect(() => {
    const sig = createSignal ?? 0;
    if (sig !== prevCreateSignal.current) {
      prevCreateSignal.current = sig;
      if (visible) openCreateForm();
    }
  }, [createSignal, visible]);

  useEffect(() => {
    const sig = cancelSignal ?? 0;
    if (sig !== prevCancelSignal.current) {
      prevCancelSignal.current = sig;
      setEditingRule(null);
      setIsCreatingNew(false);
    }
  }, [cancelSignal]);

  const handleDeleteRule = (ruleId: string) => {
    deletePermissionRule(ruleId);
  };

  const handleEditRule = (rule: PermissionRule) => {
    setEditingRule({ ...rule });
    setIsCreatingNew(false);
  };

  const handleCreateNew = () => {
    if (editingRule && isCreatingNew) {
      setEditingRule(null);
      setIsCreatingNew(false);
      return;
    }
    openCreateForm();
  };

  const handleSaveRule = () => {
    if (!editingRule) return;
    const now = new Date().toISOString();
    if (isCreatingNew) {
      addPermissionRule({
        ...editingRule,
        id: `rule_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      updatePermissionRule(editingRule.id, {
        toolName: editingRule.toolName,
        pattern: editingRule.pattern,
        action: editingRule.action,
      });
    }
    setEditingRule(null);
    setIsCreatingNew(false);
  };

  const handleCancelEdit = () => {
    setEditingRule(null);
    setIsCreatingNew(false);
  };

  const getCategoryLabel = (category: string) => t(`PermissionRules.Category.${category}`);

  const filteredRules = useMemo(() => {
    return permissionRules.filter((rule) => {
      if (selectedCategory !== 'all') {
        const category = categorizePermissionRuleToolName(rule.toolName || '');
        if (category !== selectedCategory) {
          return false;
        }
      }
      if (searchQuery) {
        const query = searchQuery.toLowerCase();
        return (
          (rule.toolName?.toLowerCase().includes(query) || false) ||
          (rule.pattern?.toLowerCase().includes(query) || false)
        );
      }
      return true;
    });
  }, [permissionRules, selectedCategory, searchQuery]);

  if (!visible) {
    return null;
  }

  const ruleFormFields = editingRule && (
    <div className="flex flex-col gap-3">
      {!hideToolbarCreate && (
        <div className="flex items-center justify-between">
          <h3 className="m-0 text-xs font-semibold text-foreground">
            {isCreatingNew ? t('PermissionRules.NewRuleTitle') : t('PermissionRules.EditRuleTitle')}
          </h3>
        </div>
      )}

      <div>
        <label className="mb-1 block text-xs text-secondary-foreground">
          {t('PermissionRules.ToolName')}
        </label>
        <input
          type="text"
          data-slot="rule-modal-tool"
          className={cn(FORM_CONTROL_CLASS, 'font-mono')}
          value={editingRule.toolName || ''}
          autoFocus
          onChange={(e) => setEditingRule({ ...editingRule, toolName: e.target.value })}
          placeholder={t('PermissionRules.ToolPlaceholder')}
        />
      </div>

      <div>
        <label className="mb-1 block text-xs text-secondary-foreground">
          {t('PermissionRules.Pattern')}
        </label>
        <input
          type="text"
          data-slot="rule-modal-pattern"
          className={cn(FORM_CONTROL_CLASS, 'font-mono')}
          value={editingRule.pattern || ''}
          onChange={(e) => setEditingRule({ ...editingRule, pattern: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleSaveRule();
          }}
          placeholder={t('PermissionRules.PatternPlaceholder')}
        />
      </div>

      <div>
        <label className="mb-1 block text-xs text-secondary-foreground">
          {t('PermissionRules.Action')}
        </label>
        <select
          data-slot="rule-modal-action"
          className={FORM_CONTROL_CLASS}
          value={editingRule.action}
          onChange={(e) => setEditingRule({ ...editingRule, action: e.target.value as 'allow' | 'deny' })}
        >
          <option value="allow">{t('Agent.Approve')}</option>
          <option value="deny">{t('Agent.Deny')}</option>
        </select>
      </div>

      <div className="mt-1 flex gap-2">
        <button
          type="button"
          data-slot="rule-modal-cancel"
          className="h-8 flex-1 cursor-pointer rounded-lg border-0 bg-muted font-sans text-xs font-medium text-foreground transition-colors duration-100 hover:bg-accent"
          onClick={handleCancelEdit}
        >
          {t('Agent.Cancel')}
        </button>
        <button
          type="button"
          data-slot="rule-modal-save"
          className="h-8 flex-1 cursor-pointer rounded-lg border-0 bg-primary font-sans text-xs font-semibold text-primary-foreground transition-all duration-120 hover:brightness-108"
          onClick={handleSaveRule}
        >
          {isCreatingNew ? t('PermissionRules.Create') : t('PermissionRules.Save')}
        </button>
      </div>
    </div>
  );

  return (
    <div
      data-slot="permission-rules-panel"
      data-embedded={embedded ? 'true' : undefined}
      data-confirming={isClearConfirmOpen ? 'true' : undefined}
      className={cn(
        embedded
          ? 'static block'
          : cn(
            'fixed inset-0 flex items-center justify-center max-[560px]:items-stretch',
            isClearConfirmOpen ? 'z-61' : 'z-[2000]',
          ),
      )}
    >
      {!embedded && (
        <div
          data-slot="permission-rules-overlay"
          className="absolute inset-0 bg-black/55"
          onClick={onClose}
        />
      )}

      <div
        data-slot="permission-rules-content"
        className={cn(
          embedded
            ? 'static flex flex-col overflow-visible rounded-none border-0 bg-transparent shadow-none'
            : 'relative flex max-h-[80vh] w-[calc(100%-24px)] max-w-[520px] flex-col overflow-hidden rounded-xl border border-border bg-background p-3 max-[560px]:max-h-screen max-[560px]:w-full max-[560px]:max-w-full max-[560px]:rounded-none max-[560px]:border-x-0',
        )}
      >
        {!embedded && (
          <div
            data-slot="permission-rules-header"
            className="mb-2.5 flex items-center justify-between border-b border-border/70 pb-2.5"
          >
            <h2 data-slot="permission-rules-title" className="m-0 text-sm font-semibold text-foreground">
              {t('PermissionRules.Title')}
            </h2>
            <button
              type="button"
              data-slot="permission-rules-close"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 leading-none text-foreground transition-colors duration-75 hover:bg-muted [&_svg]:size-[15px]"
              onClick={onClose}
              aria-label={t('Common.Close')}
            >
              <X />
            </button>
          </div>
        )}

        {/* 嵌入式推入子页：新建或编辑表单独占当前视图，列表零抖动 */}
        {embedded && editingRule ? (
          <div
            data-slot="rule-edit-inline"
            className="px-2.5 py-2 animate-slide-in-right"
          >
            {ruleFormFields}
          </div>
        ) : (
          <>
            <div data-slot="permission-rules-toolbar" className="mb-1.5 flex flex-col gap-1.5 px-1">
              <div className="flex items-center gap-1.5">
                <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/65 px-2 text-muted-foreground focus-within:text-foreground [&_svg]:size-3">
                  <Search className="size-3" />
                  <input
                    type="text"
                    data-slot="rules-search-input"
                    className="min-w-0 flex-1 border-0 bg-transparent py-0.5 font-sans text-xs text-foreground outline-none placeholder:text-muted-foreground"
                    placeholder={t('PermissionRules.SearchPlaceholder')}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                {!hideToolbarCreate && (
                  <button
                    type="button"
                    data-slot="create-rule-btn"
                    className="h-7 shrink-0 cursor-pointer rounded-md border-0 bg-transparent px-2 font-sans text-xs font-semibold text-primary transition-colors duration-100 hover:bg-primary/10"
                    onClick={handleCreateNew}
                  >
                    {t('V2.Mgmt.AddRuleAction')}
                  </button>
                )}
              </div>

              <div
                data-slot="category-filter"
                className="flex items-center gap-3 border-b border-border/60 px-1.5"
              >
                {CATEGORIES.map((cat) => {
                  const isActive = selectedCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      data-slot="category-btn"
                      data-category={cat}
                      data-active={isActive ? 'true' : undefined}
                      className={cn(
                        'relative cursor-pointer border-0 bg-transparent py-1.5 font-sans text-xs transition-colors duration-100',
                        isActive
                          ? 'font-semibold text-foreground after:absolute after:right-0 after:bottom-[-1px] after:left-0 after:h-0.5 after:rounded-full after:bg-primary'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                      onClick={() => setSelectedCategory(cat)}
                    >
                      {getCategoryLabel(cat)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div data-slot="rules-list" className={cn('flex-1', !embedded && 'overflow-y-auto')}>
              {filteredRules.length === 0 ? (
                <div data-slot="rules-empty" className="px-3 py-8 text-center">
                  {permissionRules.length === 0 ? (
                    <>
                      <p className="m-0 mb-1 text-xs font-medium text-foreground">{t('PermissionRules.EmptyTitle')}</p>
                      <p className="m-0 text-xs text-muted-foreground">
                        {t('PermissionRules.EmptyHint')}
                      </p>
                    </>
                  ) : (
                    <p className="m-0 text-xs font-medium text-muted-foreground">{t('PermissionRules.NoMatches')}</p>
                  )}
                </div>
              ) : (
                filteredRules.map((rule) => {
                  const category = categorizePermissionRuleToolName(rule.toolName || '');
                  const toolText = rule.toolName || t('PermissionRules.Wildcard');
                  const signature = rule.pattern ? `${toolText}(${rule.pattern})` : toolText;
                  return (
                    <div
                      key={rule.id}
                      data-slot="rule-item"
                      className="group/rule flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors duration-100 hover:bg-muted/65"
                    >
                      <span
                        data-slot="rule-action"
                        data-action={rule.action}
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          rule.action === 'allow' ? 'bg-success' : 'bg-destructive',
                        )}
                      />
                      <div data-slot="rule-info" className="min-w-0 flex-1">
                        <div
                          data-slot="rule-tool-name"
                          className="truncate font-mono text-xs font-medium text-foreground"
                          title={signature}
                        >
                          {signature}
                        </div>
                        <div className="mt-0.5 truncate text-2xs text-muted-foreground">
                          {t(rule.action === 'allow' ? 'Agent.Approve' : 'Agent.Deny')}
                          {' · '}
                          {getCategoryLabel(category)}
                        </div>
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger
                          data-slot="rule-more-btn"
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground opacity-0 transition-opacity duration-100 outline-none group-hover/rule:opacity-100 group-focus-within/rule:opacity-100 data-[popup-open]:bg-muted data-[popup-open]:text-foreground data-[popup-open]:opacity-100 hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
                          aria-label={t('V2.SessionHistory.MoreActions')}
                        >
                          <Ellipsis size={14} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" sideOffset={4} className="w-40 rounded-xl p-1">
                          <DropdownMenuItem
                            data-slot="rule-edit"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => handleEditRule(rule)}
                          >
                            <span>{t('PermissionRules.EditRule')}</span>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            data-slot="rule-toggle-action"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() =>
                              updatePermissionRule(rule.id, {
                                action: rule.action === 'allow' ? 'deny' : 'allow',
                              })
                            }
                          >
                            <span>
                              {t(
                                rule.action === 'allow'
                                  ? 'PermissionRules.SwitchToDeny'
                                  : 'PermissionRules.SwitchToAllow',
                              )}
                            </span>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            data-slot="rule-delete"
                            variant="destructive"
                            className="rounded-lg px-2.5 py-1.5 text-xs"
                            onClick={() => handleDeleteRule(rule.id)}
                          >
                            <span>{t('PermissionRules.DeleteRule')}</span>
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  );
                })
              )}
            </div>

            <div
              data-slot="permission-rules-footer"
              className="mt-2 flex items-center justify-between border-t border-border/60 px-2.5 pt-2.5"
            >
              <div data-slot="permission-rules-stats" className="text-xs text-muted-foreground">
                {t('PermissionRules.Total', { count: String(permissionRules.length) })}
                {selectedCategory !== 'all' && ` · ${t('PermissionRules.Matching', { count: String(filteredRules.length) })}`}
              </div>
              {permissionRules.length > 0 && (
                <button
                  type="button"
                  data-slot="clear-all-btn"
                  className="cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0.5 text-xs font-semibold text-destructive transition-colors duration-100 hover:bg-destructive-subtle"
                  onClick={() => setIsClearConfirmOpen(true)}
                >
                  {t('PermissionRules.ClearAll')}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {isClearConfirmOpen && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setIsClearConfirmOpen(false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('PermissionRules.ClearAll')}</AlertDialogTitle>
              <AlertDialogDescription render={<div />}>{t('PermissionRules.ConfirmClear')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-slot="confirm-cancel">{t('V2.Confirm.Cancel')}</AlertDialogCancel>
              <AlertDialogAction
                data-slot="confirm-primary"
                variant="destructive"
                onClick={() => {
                  if (clearSubmittedRef.current) return;
                  clearSubmittedRef.current = true;
                  clearPermissionRules();
                  setIsClearConfirmOpen(false);
                }}
              >
                {t('PermissionRules.ClearAll')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {!embedded && editingRule && (
        <div data-slot="rule-edit-modal" className="absolute inset-0 z-100 flex items-center justify-center">
          <div
            data-slot="rule-edit-overlay"
            className="absolute inset-0 bg-black/55"
            onClick={handleCancelEdit}
          />
          <div
            data-slot="rule-edit-content"
            className="relative flex max-h-[90vh] w-[calc(100%-24px)] max-w-[420px] flex-col overflow-hidden rounded-xl border border-border bg-background p-3.5"
          >
            {ruleFormFields}
          </div>
        </div>
      )}
    </div>
  );
}
