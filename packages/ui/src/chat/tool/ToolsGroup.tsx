/**
 * 连续工具折叠组（对齐 design-preview .tools-group）：
 * ≥3 个连续工具调用折叠为一行多语言语义摘要，点击或键盘展开；
 * 展开态由「组内活跃态派生 + 用户手动覆盖」驱动，流式完成后自动收拢且左边缘与同级行严格对齐。
 */
import { memo, useState } from 'react';
import { shallow } from '../../store/createStore';
import type { ToolCall } from '../../types';
import { useI18n } from '../../i18n/I18nProvider';
import { ToolLine } from './ToolLine';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleTrigger,
  TraceCollapsibleContent,
  TraceLine,
  TraceTitle,
  TraceIcon,
} from '../../components/trace';
import { ToolIcon } from '../../components/icons';

const EXPLORE_TOOLS = new Set(['read', 'glob', 'grep', 'search', 'find', 'ls', 'list', 'stat']);
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit', 'patch', 'apply']);
const SHELL_TOOLS = new Set(['bash', 'shell', 'terminal', 'powershell']);

/** 语义摘要：按工具类别聚合动作词并走全量 i18n。 */
function semanticLabel(
  tools: ToolCall[],
  t: (key: string, ...args: unknown[]) => string,
): string {
  const names = new Set(tools.map((tool) => tool.name.toLowerCase()));
  const all = (set: ReadonlySet<string>) => names.size > 0 && [...names].every((n) => set.has(n));
  const count = tools.length;
  if (all(EXPLORE_TOOLS)) {
    return count === 1 ? t('Agent.ToolsGroupExploredOne') : t('Agent.ToolsGroupExplored', { count });
  }
  if (all(EDIT_TOOLS)) {
    return count === 1 ? t('Agent.ToolsGroupEditedOne') : t('Agent.ToolsGroupEdited', { count });
  }
  if (all(SHELL_TOOLS)) {
    return count === 1 ? t('Agent.ToolsGroupRanOne') : t('Agent.ToolsGroupRan', { count });
  }
  return count === 1 ? t('Agent.ToolsGroupUsedOne') : t('Agent.ToolsGroupUsed', { count });
}

function ToolsGroupImpl({ tools }: { tools: ToolCall[] }) {
  const { t } = useI18n();
  const hasActive = tools.some((tool) =>
    tool.status === 'running' || tool.status === 'pending' || tool.status === 'awaiting_confirmation');
  // 未手动干预时跟随组内活跃态（进行中展开，全部结束后自动收起）；用户点击后锁定用户意图。
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? hasActive;
  const running = tools.some((tool) => tool.status === 'running');
  return (
    <TraceCollapsible
      data-slot="tools-group"
      data-open={open ? 'true' : undefined}
      className="mb-1.5 [&_[data-slot=tool]]:mb-0"
      open={open}
      onOpenChange={setUserOpen}
    >
      <TraceCollapsibleTrigger className="-ml-1.5 w-fit max-w-full rounded-lg px-1.5 py-0.5 text-xs text-muted-foreground select-none transition-colors duration-150 hover:bg-accent/60 hover:text-secondary-foreground [&>[data-slot=trace-icon]:last-child]:ml-0.5 [&>[data-slot=trace-icon]:last-child]:opacity-65">
        <TraceIcon className="text-muted-foreground">
          <ToolIcon />
        </TraceIcon>
        <TraceLine status={running ? 'running' : undefined}>
          <TraceTitle>{semanticLabel(tools, t)}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="py-0 pr-0 pl-2">
        <Trace>
          {tools.map((tool, idx) => (
            <ToolLine
              key={tool.id}
              tool={tool}
              deescalateError={tool.status === 'failed' && idx < tools.length - 1}
            />
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** tools 是父组件按段切出的新数组：按元素引用浅比较，内容未变就跳过整组渲染 */
export const ToolsGroup = memo(ToolsGroupImpl, (prev, next) => shallow(prev.tools, next.tools));
