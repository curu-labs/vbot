/** 工具行（对齐 design-preview .tool）：可展开 detail / diff；failed 保持克制单行，展开显示原始错误 */
import { memo, useMemo, useState } from 'react';
import type { ToolCall } from '../../types';
import { useI18n } from '../../i18n/I18nProvider';
import { parseDiffRowsWithLineNumbers } from '../../utils/diffHunks';
import { abbrevHome, relativizePath, workspaceRoot } from '../../utils/pathUtils';
import { isMcpToolName, mcpInfoFromString } from '@vcoder/shared/permissions';
import {
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceCollapsibleContent,
  TraceLine,
  TraceIcon,
  TraceTitle,
  TraceDescription,
} from '../../components/trace';
import { cn } from '../../lib/utils';
import { McpIcon } from '../../components/icons';
import { 
  PencilLine as WriteIcon,
  BotIcon, 
  DotIcon, 
  GlobeIcon, 
  SearchIcon,
  BookOpenText as ReadIcon,
  TerminalIcon,
  ListTodoIcon
} from 'lucide-react';

function toolIcon(name: string): React.ReactNode {
  if (isMcpToolName(name)) return <McpIcon size={12} />;
  const n = name.toLowerCase();
  if (n === 'edit' || n === 'write' || n === 'multiedit' || n === 'notebookedit') return <WriteIcon size={12} />;
  if (n === 'bash' || n === 'terminal') return <TerminalIcon size={12} />;
  if (n === 'read') return <ReadIcon size={12} />;
  if (n === 'grep' || n === 'search' || n === 'glob') return <SearchIcon size={12} />;
  if (n === 'webfetch' || n === 'websearch') return <GlobeIcon size={12} />;
  if (n === 'task' || n === 'agent') return <BotIcon size={12} />;
  if (n === 'todowrite' || n === 'todolist') return <ListTodoIcon size={12} />;
  return <DotIcon size={12} />; 
}

/** MCP 工具名美化展示：mcp__plane__workitem -> plane / workitem；内置工具保持原名 */
export function formatToolDisplayName(name: string): string {
  if (!isMcpToolName(name)) return name;
  const info = mcpInfoFromString(name);
  if (!info) return name;
  return info.toolName ? `${info.serverName} / ${info.toolName}` : info.serverName;
}

const SHELL_TOOL_NAMES = new Set(['bash', 'powershell', 'terminal', 'shell']);

/** 剥离命令开头的 `cd <workspace> && ` 并将工作区绝对路径相对化，消除全屏重复路径噪音 */
export function compactCommandSummary(raw: string): string {
  let cmd = raw.replace(/\s*\n\s*/g, ' ').trim();
  const root = workspaceRoot().replace(/\/+$/, '');
  if (root) {
    const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // cd /abs/workspace && <rest>  -> <rest>
    cmd = cmd.replace(new RegExp(`^cd\\s+(['"]?)${escapedRoot}\\1\\s*(?:&&|;)\\s*`), '');
    // cd /abs/workspace/sub && <rest> -> cd sub && <rest>
    cmd = cmd.replace(
      new RegExp(`^cd\\s+(['"]?)${escapedRoot}/([^'"\\s;&]+)\\1\\s*(&&|;)\\s*`),
      'cd $2 $3 ',
    );
    cmd = cmd.split(`${root}/`).join('');
  }
  return abbrevHome(cmd);
}

interface ToolArgsSummary {
  text: string;
  title?: string;
  isSemantic?: boolean;
  rawCommand?: string;
}

/** input 摘要：Bash 类工具优先展示语义 description（无则去噪压缩 command）；文件路径按工作区相对化 */
function toolArgs(tc: ToolCall): ToolArgsSummary {
  const input = tc.input as Record<string, unknown> | undefined;
  if (!input) return { text: '' };
  if (SHELL_TOOL_NAMES.has(tc.name.toLowerCase())) {
    const desc = typeof input.description === 'string' ? input.description.trim() : '';
    const cmd = typeof input.command === 'string' ? input.command.trim() : '';
    if (desc) {
      return { text: desc, title: cmd || undefined, isSemantic: true, rawCommand: cmd || undefined };
    }
    if (cmd) {
      const compact = compactCommandSummary(cmd);
      return compact === cmd ? { text: cmd } : { text: compact, title: cmd };
    }
  }
  const key = ['file_path', 'command', 'pattern', 'path', 'args'].find((k) => input[k] != null)
    ?? Object.keys(input).find((k) => typeof input[k] === 'string');
  const v = key ? input[key] : undefined;
  if (typeof v !== 'string') return { text: '' };
  if ((key === 'file_path' || key === 'path') && /^[~/]/.test(v)) {
    const rel = relativizePath(v);
    // 相对化改变了展示文本时，悬浮 title 保留原始完整路径
    return rel === v ? { text: v } : { text: rel, title: v };
  }
  return { text: v };
}

/** 单行摘要文本（后台任务浮层等紧凑场景复用）。 */
export function toolLineSummary(tc: ToolCall): string {
  return toolArgs(tc).text;
}

/** 普通结果超过此长度先截断展示：整段塞进 DOM 会让长终端输出拖慢布局 */
export const TOOL_RESULT_DISPLAY_LIMIT = 20_000;

/** diff 文本 → preview 的 diff-row 结构（del 红 / add 绿，含行号列） */
function DiffRows({ diff }: { diff: string }) {
  // 只在 diff 文本变化时重新解析
  const rows = useMemo(() => parseDiffRowsWithLineNumbers(diff), [diff]);
  if (rows.length === 0) return <>{diff}</>;
  return (
    <>
      {rows.map((r, i) => {
        const isDel = r.sign === '-';
        return (
          <div
            key={i}
            data-slot="diff-row"
            data-type={isDel ? 'del' : 'add'}
            className={cn(
              'flex rounded-[3px] whitespace-pre',
              isDel ? 'bg-destructive-subtle' : 'bg-success-subtle',
            )}
          >
            <span
              data-slot="diff-line-number"
              className="w-7 shrink-0 pr-[9px] text-right opacity-55 select-none"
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
    </>
  );
}

/** 普通结果：超长时截断，按钮展开全文 */
function PlainResult({ text }: { text: string }) {
  const { t } = useI18n();
  const [full, setFull] = useState(false);
  if (full || text.length <= TOOL_RESULT_DISPLAY_LIMIT) {
    return (
      <span data-slot="tool-result-text" className="text-secondary-foreground">
        {text}
      </span>
    );
  }
  return (
    <>
      <span data-slot="tool-result-text" className="text-secondary-foreground">
        {text.slice(0, TOOL_RESULT_DISPLAY_LIMIT)}
      </span>
      <button
        type="button"
        data-slot="tool-show-full"
        className="mt-1 block cursor-pointer border-0 bg-transparent p-0 font-inherit text-primary"
        onClick={(event) => { event.stopPropagation(); setFull(true); }}
      >
        {t('V2.Stream.ShowFullResult', { count: text.length })}
      </button>
    </>
  );
}

/** 失败原因单行提示：优先 exit code，再取 error/stderr（无则输出）的最后一行非空文本。
 *  不做路径解析或归因：失败结果已作为 tool_result 交回模型分析 */
function shortFailureHintOf(tool: ToolCall): string {
  const result = tool.result && typeof tool.result === 'object' ? tool.result as Record<string, unknown> : undefined;
  const exitCode = result?.exitCode ?? result?.exit_code;
  const text = tool.error
    ?? (typeof result?.stderr === 'string' && result.stderr ? result.stderr : undefined)
    ?? (typeof result?.error === 'string' ? result.error : undefined)
    ?? (typeof tool.result === 'string' ? tool.result : undefined)
    ?? (typeof result?.stdout === 'string' ? result.stdout : '');
  const line = text
    // eslint-disable-next-line no-control-regex -- 去除 ANSI 颜色码
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? '';
  const parts = [typeof exitCode === 'number' ? `exit ${exitCode}` : '', line].filter(Boolean);
  const hint = parts.join(' · ');
  if (!hint) return 'failed';
  return hint.length > 60 ? `${hint.slice(0, 60)}…` : hint;
}

function compactProbeHint(hint: string): string {
  const exitMatch = hint.match(/^exit\s+code\s+(\d+)$/i);
  if (exitMatch) return `exit ${exitMatch[1]}`;
  return hint;
}

function ToolLineImpl({
  tool,
  defaultOpen,
  deescalateError,
}: {
  tool: ToolCall;
  defaultOpen?: boolean;
  /** 模型已继续推进后续步骤时，将探测类非零退出码降级为中性弱提示，避免满屏红字报错焦虑 */
  deescalateError?: boolean;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  const detail = (tool.error ?? (typeof tool.result === 'string' ? tool.result : '')) || '';
  const failed = tool.status === 'failed';
  const deescalated = failed && !!deescalateError;
  // 收起时不扫描结果文本：长输出上的多行正则在每次渲染都要付出
  const isDiff = useMemo(
    () => open && /^[-+@]/m.test(detail) && detail.includes('\n'),
    [open, detail],
  );
  const args = toolArgs(tool);
  const errorHint = useMemo(
    () => (failed ? shortFailureHintOf(tool) : ''),
    [failed, tool],
  );
  const status = failed && !deescalated
    ? 'error'
    : tool.status === 'running'
      ? 'running'
      : tool.status === 'pending' || tool.status === 'awaiting_confirmation'
        ? 'pending'
        : undefined;
  const displayName = formatToolDisplayName(tool.name);
  // 意图优先（Intent-first）：Shell 类工具已有明确语义描述时，保留终端图标 >_ 直接以意图作为主标题，省掉重复的 Bash 前缀词
  const intentFirstShell = SHELL_TOOL_NAMES.has(tool.name.toLowerCase()) && Boolean(args.isSemantic && args.text);

  return (
    <TraceCollapsible
      data-slot="tool"
      data-open={open ? 'true' : undefined}
      data-status={tool.status}
      data-deescalated={deescalated ? 'true' : undefined}
      className="mb-1"
      open={open}
      onOpenChange={setOpen}
    >
      <TraceCollapsibleTrigger className="-ml-1.5 w-fit max-w-full rounded-lg px-1.5 py-0.5 select-none transition-colors duration-150 hover:bg-accent/60 [&>[data-slot=trace-icon]:last-child]:ml-0.5 [&>[data-slot=trace-icon]:last-child]:opacity-0 hover:[&>[data-slot=trace-icon]:last-child]:opacity-80 aria-expanded:[&>[data-slot=trace-icon]:last-child]:opacity-80 focus-visible:[&>[data-slot=trace-icon]:last-child]:opacity-80">
        <TraceLine className="min-w-0 text-xs" status={status}>
          <TraceIcon className="text-muted-foreground transition-colors group-hover/trace-line:text-secondary-foreground">
            {toolIcon(tool.name)}
          </TraceIcon>
          {intentFirstShell ? (
            <TraceTitle
              className="min-w-0 shrink truncate font-sans font-normal text-secondary-foreground transition-colors group-hover/trace-line:text-foreground"
              title={args.title ? `${displayName}: ${args.title}` : displayName}
            >
              {args.text}
            </TraceTitle>
          ) : (
            <>
              <TraceTitle
                className="shrink-0 font-normal text-muted-foreground transition-colors group-hover/trace-line:text-foreground"
                title={displayName !== tool.name ? tool.name : undefined}
              >
                {displayName}
              </TraceTitle>
              {args.text && (
                <TraceDescription
                  className={cn(
                    'min-w-0 shrink truncate text-xs text-muted-foreground/85',
                    args.isSemantic ? 'font-sans' : 'font-mono',
                  )}
                  title={args.title}
                >
                  {args.text}
                </TraceDescription>
              )}
            </>
          )}
          {failed && errorHint && (
            deescalated ? (
              <span
                data-slot="tool-probe-hint"
                className="min-w-0 shrink truncate font-mono text-2xs text-muted-foreground/65"
                title={detail || errorHint}
              >
                · {compactProbeHint(errorHint)}
              </span>
            ) : (
              <span
                data-slot="tool-error-hint"
                className="min-w-0 shrink truncate font-sans text-xs text-destructive/75"
                title={detail || errorHint}
              >
                · {errorHint}
              </span>
            )
          )}
        </TraceLine>
      </TraceCollapsibleTrigger>
      {/* 内容只在展开时挂载，避免长输出拖慢布局 */}
      <TraceCollapsibleContent
        className={cn(failed && !deescalated && 'border-destructive/35')}
      >
        <div
          data-slot="tool-detail-inner"
          className="max-h-[360px] overflow-auto font-mono text-xs leading-[1.75] text-muted-foreground [scrollbar-width:thin]"
        >
          {args.rawCommand && (
            <div
              data-slot="tool-raw-command"
              className="mb-1 border-b border-border pb-1 whitespace-pre-wrap text-muted-foreground/80"
            >
              $ {args.rawCommand}
            </div>
          )}
          {isDiff && !failed
            ? <DiffRows diff={detail} />
            : <PlainResult text={detail} />}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** toolCall 按不可变方式替换：引用不变即内容不变，memo 可跳过无关的流式刷新 */
export const ToolLine = memo(ToolLineImpl);
