/** 结果行（✓/✗/✦）与错误行 */

import type { ErrorUpdate } from '@vcoder/shared';
import { postMessage } from '../bridge';
import { cn } from '../lib/utils';

export function ResultLine({ text, tone }: { text: string; tone?: 'ok' | 'error' }) {
  return (
    <div
      data-slot="result-line"
      data-tone={tone}
      className={cn(
        'mb-3 font-mono text-xs whitespace-pre-wrap wrap-break-word text-muted-foreground',
        tone === 'error' && 'text-destructive',
      )}
    >
      {text}
    </div>
  );
}

/** store.error（ErrorUpdate）→ 流内错误行；带 action 时渲染恢复按钮（如"配置 Key"） */
export function ErrorLine({ error }: { error: ErrorUpdate }) {
  const { code, message, action } = error;
  return (
    <div
      data-slot="error-line"
      data-tone="error"
      className="mb-3 font-mono text-xs whitespace-pre-wrap wrap-break-word text-destructive"
    >
      ✗ {code && code !== 'UNKNOWN_ERROR' ? `[${code}] ` : ''}{message}
      {action && (
        <button
          type="button"
          data-slot="error-line-action"
          className="ml-2 cursor-pointer rounded-[3px] border border-current bg-transparent px-2 py-px font-sans text-xs text-primary hover:opacity-85"
          onClick={() => postMessage({ type: 'executeCommand', command: action.command })}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
