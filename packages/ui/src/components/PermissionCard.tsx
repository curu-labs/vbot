/**
 * 权限卡（[data-slot="permission-card"]）：头部带（图标 + 标题 + 路径/工具名）→ 内嵌壳
 * （命令/diff/出站请求 → 用途说明 → 问题句 → 编号选项 → 脚注）。
 * 键盘对齐 CLI：数字键直选，Enter = 第 1 项，Esc = No。
 * Bash 对齐 CLI 两级信任：第一层选时长（本会话 / 始终），第二层选范围
 * （完整命令 / 基础命令 / 整个工具 / 自定义），第二层 Esc 返回第一层。
 * 数据源 store.pendingApprovals[0]；应答走 confirmTool（与旧 UI 同一动作）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { computeBashTrustScopeChoices } from '@vcoder/shared';
import type { BashTrustDuration, BashTrustScope } from '@vcoder/shared';
import type { PendingApproval } from '../types';
import { useStore } from '../store/useStore';
import { useI18n } from '../i18n/I18nProvider';
import { useUIHost } from '../context/UIHostContext';
import { cn } from '../lib/utils';
import { parseDiffRowsWithLineNumbers } from '../utils/diffHunks';
import { PlanCard } from './PlanCard';
import { QuestionCard } from './QuestionCard';
import { isComposerAnsweredQuestionSet, normalizeQuestionSource } from '../utils/questionUtils';
import type { ChatMessage } from '../types';
import { FilePen, Globe, Plug, SquareTerminal, Trash2, TriangleAlert, Wrench } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface Option {
  act: 'yes' | 'session' | 'cwd' | 'trust-session' | 'trust-persist' | 'no';
  label: ReactNode;
}

/** 第二层范围选项 */
interface ScopeOption {
  scope: BashTrustScope;
  label: string;
  description: string;
}

type TFn = (key: string, ...args: unknown[]) => string;

const abbrevHome = (p: string, homeDir: string): string => {
  return homeDir && p.startsWith(homeDir) ? `~${p.slice(homeDir.length)}` : p;
};

/** 工作区内路径转为相对路径；工作区外原样返回。 */
function toWorkspaceRelative(p: string, root: string): string {
  const base = root.replace(/[\\/]+$/, '');
  if (!base) return p;
  if (p.startsWith(`${base}/`) || p.startsWith(`${base}\\`)) return p.slice(base.length + 1);
  return p;
}

/**
 * 描述行与卡内已展示的信息（命令前缀、路径、工具名、出站查询）重复时不再显示，
 * 其余情况（如 Agent 的任务描述）照常显示。
 */
function shouldShowSummary(a: PendingApproval): boolean {
  const s = a.summary?.trim();
  if (!s) return false;
  if (a.command && a.command.trim().startsWith(s)) return false;
  if (s === a.filePath || s === a.toolName) return false;
  if (a.outboundRequest && s === a.outboundRequest.query) return false;
  return true;
}

/**
 * 取模型为 shell 命令写的用途说明（工具入参 description）。
 * 审批卡的 toolCallId 即该工具调用 id；未找到或为空时返回空串。
 */
function findShellIntent(messages: ChatMessage[], toolCallId: string): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const tc = messages[i].toolCalls?.find((c) => c.id === toolCallId);
    if (!tc) continue;
    const desc = (tc.input as { description?: unknown } | undefined)?.description;
    return typeof desc === 'string' ? desc.trim() : '';
  }
  return '';
}

/**
 * 出站请求（联网）：WebSearch 由服务端下发 outboundRequest；WebFetch 无该字段，按工具名识别。
 * 标题与选项共用此判定，避免标题写“联网请求”而选项给出工作区编辑授权。
 */
function isOutboundApproval(a: PendingApproval): boolean {
  return !!a.outboundRequest || /^web(fetch|search)$/i.test(a.toolName);
}

function optionsFor(a: PendingApproval, t: TFn, rootLabel: string): Option[] {
  if (a.outboundRequest) {
    return [
      { act: 'yes', label: t('V2.PermCard.Yes') },
      { act: 'no', label: t('V2.PermCard.No') },
    ];
  }
  if (a.type === 'bash') {
    // 对齐 CLI canOfferTrust：宿主未下发 bashTrust（ask 规则命中、命令未过安全检查等）时只给一次性应答。
    if (!a.bashTrust) {
      return [
        { act: 'yes', label: t('V2.PermCard.Yes') },
        { act: 'no', label: t('V2.PermCard.No') },
      ];
    }
    return [
      { act: 'yes', label: t('V2.PermCard.Yes') },
      { act: 'trust-session', label: t('V2.PermCard.TrustSession') },
      { act: 'trust-persist', label: t('V2.PermCard.TrustPersist') },
      { act: 'no', label: t('V2.PermCard.No') },
    ];
  }
  if (a.type === 'plan') {
    return [
      { act: 'yes', label: t('PermissionCard.PlanAccept') },
      { act: 'no', label: t('PermissionCard.PlanKeepPlanning') },
    ];
  }
  return [
    { act: 'yes', label: t('V2.PermCard.Yes') },
    { act: 'session', label: t('V2.PermCard.AllowSession') },
    // 工作区编辑授权不适用于联网请求（WebFetch 走到此兜底分支时不提供）
    ...(rootLabel && !isOutboundApproval(a)
      ? [{ act: 'cwd' as const, label: <>{t('V2.PermCard.CwdEditLabel', rootLabel)}</> }]
      : []),
    { act: 'no', label: t('V2.PermCard.No') },
  ];
}

/** 第二层：用与 CLI 相同的范围矩阵生成选项，文案按 UI 语言本地化。 */
function scopeOptionsFor(a: PendingApproval, duration: BashTrustDuration, t: TFn): ScopeOption[] {
  if (!a.bashTrust) return [];
  const labels: Record<BashTrustScope, string> = {
    'full-command': t('V2.PermCard.ScopeFullCommand'),
    'base-command': t('V2.PermCard.ScopeBaseCommand'),
    'entire-tool': t('V2.PermCard.ScopeEntireTool'),
    custom: t('V2.PermCard.ScopeCustom'),
  };
  return computeBashTrustScopeChoices({
    duration,
    exactRuleContent: a.bashTrust.exactRuleContent,
    families: a.bashTrust.families,
    prefixRule: a.bashTrust.prefixRule,
  }).map((c) => ({
    scope: c.scope,
    label: labels[c.scope],
    description: c.scope === 'entire-tool' ? t('V2.PermCard.ScopeEntireToolDesc') : c.scope === 'custom' ? '' : c.description,
  }));
}

const TITLE_KEY: Record<string, string> = {
  bash: 'V2.PermCard.TitleBash',
  file_write: 'V2.PermCard.TitleEditFile',
  file_delete: 'V2.PermCard.TitleDeleteFile',
  plan: 'PermissionCard.PlanTitle',
  mcp: 'V2.PermCard.TitleMcp',
  dangerous: 'V2.PermCard.TitleDangerous',
  user_question: 'V2.PermCard.TitleQuestion',
};

/** 头部图标：按审批类型区分，未知类型回退 Wrench。 */
const TITLE_ICON: Record<string, LucideIcon> = {
  bash: SquareTerminal,
  file_write: FilePen,
  file_delete: Trash2,
  mcp: Plug,
  dangerous: TriangleAlert,
};

const INTERACTIVE_TARGET_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a',
  'summary',
  '[contenteditable]',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="spinbutton"]',
].join(',');

/** 审批 diff 默认显示的行数；超大文件写入的 diff 全量渲染会卡住 webview。 */
export const PERM_DIFF_PREVIEW_ROWS = 500;

/** 审批 diff：默认只渲染前 {@link PERM_DIFF_PREVIEW_ROWS} 行，按钮展开全部。 */
function PermDiff({ diff, t }: { diff: string; t: TFn }) {
  const rows = useMemo(() => parseDiffRowsWithLineNumbers(diff), [diff]);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? rows : rows.slice(0, PERM_DIFF_PREVIEW_ROWS);
  return (
    <div
      data-slot="perm-diff"
      className="mb-2 max-h-45 overflow-y-auto rounded-2xl border border-border bg-background px-3 py-2 font-mono text-xs leading-relaxed"
    >
      {visible.map((r, i) => {
        const isDel = r.sign === '-';
        return (
          <div
            key={i}
            data-slot="diff-row"
            data-kind={isDel ? 'del' : 'add'}
            className={cn('flex rounded-xs whitespace-pre', isDel ? 'bg-destructive-subtle' : 'bg-success-subtle')}
          >
            <span
              data-slot="diff-ln"
              className="w-7 shrink-0 pr-2 text-right opacity-55 select-none"
            >
              {r.ln}
            </span>
            <span
              data-slot="diff-code"
              className={isDel ? 'text-destructive' : 'text-success'}
            >
              {r.code}
            </span>
          </div>
        );
      })}
      {rows.length > visible.length && (
        <button
          type="button"
          data-slot="perm-diff-more"
          className="mt-1 block cursor-pointer border-0 bg-transparent p-0 font-sans text-xs text-primary hover:underline"
          onClick={() => setShowAll(true)}
        >
          {t('V2.PermCard.ShowAllDiffRows', { count: rows.length })}
        </button>
      )}
    </div>
  );
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(INTERACTIVE_TARGET_SELECTOR) !== null;
}

/** 审批完整身份（会话 + 实例 + 请求 + nonce）：用作卡片 key，任一变化都重置卡片内部状态。 */
export function approvalIdentityKey(a: PendingApproval): string {
  return JSON.stringify([a.sessionId, a.generation ?? null, a.id, a.confirmationId ?? null]);
}

/**
 * 选项行：沿用原有样式——悬停时 ❯ 与序号变主色、行底变 accent，无常驻高亮。
 * 仅补 Tab 聚焦内描边（鼠标操作不可见）。
 */
const PERM_OPT_CLASS =
  'group/opt flex cursor-pointer items-baseline gap-[7px] rounded-xl border-0 bg-transparent px-1.5 py-[3px] text-left font-sans text-sm leading-normal text-secondary-foreground outline-hidden transition-colors hover:bg-accent hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&_b]:font-semibold [&_b]:text-inherit animate-rise-in';

const PERM_OPT_PTR_CLASS = 'w-2.5 shrink-0 text-transparent group-hover/opt:text-primary group-focus-visible/opt:text-primary group-focus-within/opt:text-primary';

const PERM_OPT_IDX_CLASS = 'shrink-0 font-mono text-xs text-muted-foreground group-hover/opt:text-primary group-focus-visible/opt:text-primary group-focus-within/opt:text-primary';

export function PermissionCard({ approval }: { approval: PendingApproval }) {
  const confirmTool = useStore((s) => s.confirmTool);
  const desktopWorkspaceState = useStore((s) => s.desktopWorkspaceState);
  // 只订阅派生出的用途说明字符串：值不变则不重渲染，避免流式输出时每个 chunk 都刷新卡片
  const intent = useStore((s) => (
    approval.type === 'bash' ? findShellIntent(s.messages, approval.toolCallId) : ''
  ));
  const { t } = useI18n();
  const host = useUIHost();
  const rawRoot = desktopWorkspaceState?.workspaceRoot || host.workspaceRoot;
  const rootLabel = rawRoot ? abbrevHome(rawRoot, host.homeDir) : '';
  const options = optionsFor(approval, t, rootLabel);
  const cardRef = useRef<HTMLDivElement>(null);
  // 第二层：null 表示仍在选时长
  const [trustDuration, setTrustDuration] = useState<BashTrustDuration | null>(null);
  const [customRule, setCustomRule] = useState(approval.bashTrust?.prefixRule ?? '');
  const scopeOptions = trustDuration ? scopeOptionsFor(approval, trustDuration, t) : [];

  const answer = (act: Option['act']) => {
    if (act === 'trust-session' || act === 'trust-persist') {
      // 第一层只定时长，不提交；进入范围选择
      setTrustDuration(act === 'trust-session' ? 'session' : 'persist');
      return;
    }
    // remember 决定保存位置，permissionScope 仅限定规则范围；目录授权仍写入用户全局。
    const options = act === 'cwd'
      ? { remember: 'global' as const, permissionScope: 'directory' as const }
      : act === 'session'
        ? { remember: 'session' as const }
        : undefined;
    confirmTool(approval.toolCallId, act !== 'no', options, approval.sessionId);
  };

  const answerScope = (scope: BashTrustScope) => {
    if (!trustDuration) return;
    confirmTool(approval.toolCallId, true, {
      trust: {
        duration: trustDuration,
        scope,
        ...(scope === 'custom' ? { customRule: customRule.trim() } : {}),
      },
    }, approval.sessionId);
  };

  useEffect(() => {
    // Plan / 问题卡有各自的键盘语义，通用处理器不能同时生效，否则数字键或
    // Enter 会在富卡上误触发 approve。
    if (approval.type === 'plan' || approval.type === 'user_question') return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented
        || e.isComposing
        || e.keyCode === 229
        || e.ctrlKey
        || e.metaKey
        || e.altKey
      ) return;
      // 聚焦在本卡选项按钮上时仍按脚注提示处理 Esc：第二层返回第一层，第一层拒绝；
      // 不处理则会冒泡为整轮 cancel。Enter/数字键仍按交互元素过滤，避免误提交。
      // 自定义输入框自行处理 Esc。
      if (
        e.key === 'Escape'
        && e.target instanceof Element
        && e.target.closest('button[data-slot="perm-opt"]') !== null
        && cardRef.current?.contains(e.target)
      ) {
        e.preventDefault(); e.stopPropagation();
        if (trustDuration) setTrustDuration(null);
        else answer('no');
        return;
      }
      if (isInteractiveTarget(e.target)) return;

      const n = parseInt(e.key, 10);
      if (trustDuration) {
        // 第二层：数字直选范围，Enter 选第一项，Esc 返回第一层
        if (n >= 1 && n <= scopeOptions.length) { e.preventDefault(); answerScope(scopeOptions[n - 1].scope); }
        else if (e.key === 'Enter') { e.preventDefault(); answerScope(scopeOptions[0].scope); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setTrustDuration(null); }
        return;
      }
      if (n >= 1 && n <= options.length) { e.preventDefault(); answer(options[n - 1].act); }
      else if (e.key === 'Enter') { e.preventDefault(); answer(options[0].act); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answer('no'); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  // Plan 审批：渲染富卡（markdown 全文 + Accept / Keep planning + 可选反馈）
  if (approval.type === 'plan') {
    return <PlanCard approval={approval} />;
  }

  // AskUserQuestion：渲染问题卡（选项 / 多选 / 自定义文本 → answerQuestion）。
  // 纯自由文本的问题集由 composer 的 answer-strip 承接，这里不重复渲染。
  if (approval.type === 'user_question') {
    const questions = normalizeQuestionSource(approval);
    if (questions.length === 0 || isComposerAnsweredQuestionSet(questions)) return null;
    return <QuestionCard approval={approval} />;
  }

  // 出站请求（WebFetch/WebSearch）服务端归类为 dangerous、风险 medium：按联网请求展示，不标危险
  const isOutbound = isOutboundApproval(approval);
  const Icon = isOutbound ? Globe : TITLE_ICON[approval.type] ?? Wrench;
  // 红色只跟随服务端风险等级：rm -rf 等类型为 bash、riskLevel=high
  const isDanger = approval.riskLevel === 'high';
  const filePath = approval.filePath;
  const relPath = filePath && rawRoot ? toWorkspaceRelative(filePath, rawRoot) : filePath;
  const pathCut = relPath ? Math.max(relPath.lastIndexOf('/'), relPath.lastIndexOf('\\')) + 1 : 0;
  const out = approval.outboundRequest;
  const outRows: Array<[string, string]> = out
    ? [
        [t('V2.PermCard.OutboundDestination'), out.destination],
        [t('V2.PermCard.OutboundQuery'), out.query],
        ...(out.allowedDomains?.length
          ? [[t('V2.PermCard.OutboundAllowedDomains'), out.allowedDomains.join(', ')] as [string, string]]
          : []),
        ...(out.blockedDomains?.length
          ? [[t('V2.PermCard.OutboundBlockedDomains'), out.blockedDomains.join(', ')] as [string, string]]
          : []),
        [t('V2.PermCard.OutboundMaxResults'), String(out.maxResults)],
      ]
    : [];

  return (
    <div
      ref={cardRef}
      data-slot="permission-card"
      className="mx-3 mb-3 overflow-hidden rounded-3xl border border-border bg-secondary shadow-card animate-rise-in data-[flash]:animate-vc-flash motion-reduce:animate-none"
    >
      {/* 头部带：与 composer-workspace 同高同点阵；右侧为弱化元信息 */}
      <div
        data-slot="perm-header"
        className="flex h-8 min-w-0 items-center gap-2.5 px-4 text-xs font-medium text-muted-foreground dot-grid"
      >
        <span
          data-slot="perm-icon"
          className={cn('flex shrink-0 [&_svg]:size-3.5', isDanger ? 'text-destructive' : 'text-primary')}
        >
          <Icon aria-hidden="true" />
        </span>
        <span data-slot="perm-title" className="shrink-0 whitespace-nowrap">
          {isOutbound ? t('V2.PermCard.TitleOutbound') : TITLE_KEY[approval.type] ? t(TITLE_KEY[approval.type]) : approval.toolName}
        </span>
        {relPath ? (
          <span
            data-slot="perm-path"
            className="ml-auto flex min-w-0 font-mono text-xs font-normal text-muted-foreground"
            title={filePath}
          >
            {/* 先压缩目录段，极窄时文件名也省略 */}
            <span className="min-w-0 shrink-[999] truncate">{relPath.slice(0, pathCut)}</span>
            <span className="min-w-0 truncate">{relPath.slice(pathCut)}</span>
          </span>
        ) : (isOutbound || TITLE_KEY[approval.type]) && (
          <span
            data-slot="perm-tool"
            className="ml-auto min-w-0 truncate font-mono text-xs font-normal text-muted-foreground"
            title={approval.toolName}
          >
            {approval.toolName}
          </span>
        )}
      </div>

      {/* 内容区：描述 → 命令/出站/diff 圆角框（16px，与外层 24px 同心内缩）→ 选项 */}
      <div
        data-slot="perm-shell"
        className="px-3 pt-1 pb-2"
      >
        {/* 用途说明置顶：用户先看“在干什么”，再看具体命令；无内容则不渲染 */}
        {intent ? (
          <div
            data-slot="perm-desc"
            data-kind="intent"
            className="truncate px-1 pb-2 text-base leading-snug font-semibold text-foreground"
            title={intent}
          >
            {intent}
          </div>
        ) : shouldShowSummary(approval) && (
          <div data-slot="perm-desc" className="px-1 pb-2 text-base leading-snug font-semibold break-words text-foreground">
            {approval.summary}
          </div>
        )}
        {out && (
          <dl
            data-slot="perm-cmd"
            data-kind="outbound"
            className="m-0 mb-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-2xl border border-border bg-background px-3 py-2.5 text-xs"
          >
            {outRows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="whitespace-nowrap text-muted-foreground">{k}</dt>
                <dd className="m-0 font-mono break-all text-secondary-foreground">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {approval.command && (
          <div
            data-slot="perm-cmd"
            className="mb-2 max-h-40 overflow-y-auto rounded-2xl border border-border bg-background px-3 py-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-secondary-foreground"
          >
            {approval.command}
          </div>
        )}
        {/* 宿主对超大文件只给 diff、不给完整 content：卡片只依赖 diff 渲染 */}
        {approval.diff && <PermDiff diff={approval.diff} t={t} />}

        <div data-slot="perm-body">
          {trustDuration ? (
            <>
              <div data-slot="perm-question" className="px-2 pb-1 text-sm font-medium text-foreground">
                {t(trustDuration === 'session' ? 'V2.PermCard.TrustSessionTitle' : 'V2.PermCard.TrustPersistTitle')}
              </div>
              <div data-slot="perm-opts" className="flex flex-col gap-px">
                {scopeOptions.map((o, i) => (
                  o.scope === 'custom' ? (
                    <div
                      key={o.scope}
                      data-slot="perm-opt"
                      data-scope={o.scope}
                      className={cn(PERM_OPT_CLASS, 'cursor-default')}
                      style={{ ['--row-i' as string]: Math.min(i, 12) }}
                    >
                      <span data-slot="perm-opt-ptr" className={PERM_OPT_PTR_CLASS}>❯</span>
                      <span data-slot="perm-opt-idx" className={PERM_OPT_IDX_CLASS}>{i + 1}.</span>
                      <span className="shrink-0">{o.label}</span>
                      <input
                        data-slot="perm-custom-input"
                        className="h-6 min-w-0 flex-1 rounded-lg border border-border bg-transparent px-2 font-mono text-sm text-foreground outline-hidden focus:border-ring"
                        value={customRule}
                        placeholder={t('V2.PermCard.ScopeCustomPlaceholder')}
                        onChange={(e) => setCustomRule(e.target.value)}
                        onKeyDown={(e) => {
                          // 与外层快捷键同一保护：已消费事件、输入法组字、系统组合键都不提交
                          if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
                            e.preventDefault(); answerScope('custom');
                          }
                          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setTrustDuration(null); }
                        }}
                      />
                    </div>
                  ) : (
                    <button
                      key={o.scope}
                      type="button"
                      data-slot="perm-opt"
                      data-scope={o.scope}
                      data-default={i === 0 ? 'true' : undefined}
                      className={PERM_OPT_CLASS}
                      style={{ ['--row-i' as string]: Math.min(i, 12) }}
                      onClick={() => answerScope(o.scope)}
                    >
                      <span data-slot="perm-opt-ptr" className={PERM_OPT_PTR_CLASS}>❯</span>
                      <span data-slot="perm-opt-idx" className={PERM_OPT_IDX_CLASS}>{i + 1}.</span>
                      <span className="shrink-0">{o.label}</span>
                      {o.description && (
                        <span data-slot="perm-opt-desc" className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={o.description}>
                          {o.description}
                        </span>
                      )}
                    </button>
                  )
                ))}
              </div>
              <div data-slot="perm-note" className="px-2 pt-1.5 text-2xs leading-snug text-pretty text-muted-foreground">
                {t('V2.PermCard.ScopeNote')}
              </div>
            </>
          ) : (
            <>
              <div data-slot="perm-question" className="px-2 pb-1 text-sm font-medium text-foreground">
                {t('V2.PermCard.ProceedQuestion')}
              </div>
              <div data-slot="perm-opts" className="flex flex-col gap-px">
                {options.map((o, i) => (
                  <button
                    key={o.act}
                    type="button"
                    data-slot="perm-opt"
                    data-act={o.act}
                    data-default={i === 0 ? 'true' : undefined}
                    className={PERM_OPT_CLASS}
                    style={{ ['--row-i' as string]: Math.min(i, 12) }}
                    onClick={() => answer(o.act)}
                  >
                    <span data-slot="perm-opt-ptr" className={PERM_OPT_PTR_CLASS}>❯</span>
                    <span data-slot="perm-opt-idx" className={PERM_OPT_IDX_CLASS}>{i + 1}.</span>
                    <span className="min-w-0">{o.label}</span>
                  </button>
                ))}
              </div>
              <div data-slot="perm-note" className="px-2 pt-1.5 text-2xs leading-snug text-pretty text-muted-foreground">
                {t('V2.PermCard.KeyHint')}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
