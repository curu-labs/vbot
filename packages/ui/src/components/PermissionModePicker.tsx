/**
 * 权限模式选择器：基于 dropdown-menu，数据与 Composer 的模式按钮一致。
 * 快捷键：
 * - 触发器聚焦时 Shift+Tab 循环切换（同 Composer，对齐 CLI 轮换顺序）
 * - 菜单打开时 1..N 直接选择；方向键 / Enter / 首字母 / Esc 由菜单原语提供
 */
import { useState, type KeyboardEvent } from 'react';
import type { PermissionMode } from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { selectEffectivePermissionMode } from '../store/slices/helpers';
import { useI18n } from '../i18n/I18nProvider';
import { cn } from '../lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Kbd, KbdGroup } from './kbd';
import { CircleLetterPOff, MessageCircleQuestionMark, PencilSparkles, SquareChartGantt, TriangleExclamationPoint, type LucideIcon } from 'lucide-react';
import { Button } from './button';

/**
 * 轮换顺序，对齐 CLI getNextPermissionMode：
 * default → acceptEdits → plan → bypassPermissions → default。
 * 策略禁用 bypass 时跳过它；不在序列内的模式（dontAsk）回到 default。
 */
export function nextPermissionMode(mode: PermissionMode, bypassAvailable: boolean): PermissionMode {
  switch (mode) {
    case 'default': return 'acceptEdits';
    case 'acceptEdits': return 'plan';
    case 'plan': return bypassAvailable ? 'bypassPermissions' : 'default';
    default: return 'default';
  }
}

export const MODE_LABEL_KEY: Record<string, string> = {
  default: 'ModeSelector.AskBeforeEdits',
  plan: 'ModeSelector.PlanMode',
  acceptEdits: 'ModeSelector.EditAutomatically',
  dontAsk: 'Common.ModeDontAsk',
  bypassPermissions: 'Common.ModeBypass',
};

/** permissionMode → 模式说明文案 key（列表中显示在名称下方）。 */
export const MODE_DESC_KEY: Record<string, string> = {
  default: 'ModeSelector.AskBeforeEditsDesc',
  acceptEdits: 'ModeSelector.EditAutomaticallyDesc',
  plan: 'ModeSelector.PlanModeDesc',
  dontAsk: 'Common.ModeDontAskDesc',
  bypassPermissions: 'Common.ModeBypassDesc',
};

/** permissionMode → 菜单内图标语义着色。 */
const MODE_ICON_TONE: Record<string, string> = {
  default: 'text-secondary-foreground group-data-[checked]:text-foreground',
  acceptEdits: 'text-mode-accept',
  plan: 'text-mode-plan',
  dontAsk: 'text-mode-danger',
  bypassPermissions: 'text-mode-danger',
};
export const MODE_ICON: Record<string, LucideIcon> = {
  default: MessageCircleQuestionMark,
  plan: SquareChartGantt,
  acceptEdits: PencilSparkles,
  dontAsk: CircleLetterPOff,
  bypassPermissions: TriangleExclamationPoint,
};

/** 返回「切到下一个模式」的函数，供 Composer 输入框 Shift+Tab 使用。 */
export function usePermissionModeCycle(): () => void {
  const permissionMode = useStore(selectEffectivePermissionMode) as PermissionMode;
  const bypassAvailable = useStore((s) => s.bypassPermissionsAvailable);
  const setPermissionMode = useStore((s) => s.setPermissionMode);
  return () => setPermissionMode(nextPermissionMode(permissionMode, bypassAvailable));
}

export function PermissionModePicker({ className }: { className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const permissionMode = useStore(selectEffectivePermissionMode) as PermissionMode;
  const bypassAvailable = useStore((s) => s.bypassPermissionsAvailable);
  const setPermissionMode = useStore((s) => s.setPermissionMode);

  // 与 Composer 轮换序列一致；当前若处于序列外的模式（dontAsk）也保留显示
  const modes: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
  if (!modes.includes(permissionMode)) modes.push(permissionMode);

  const labelOf = (m: string) => t(MODE_LABEL_KEY[m] ?? MODE_LABEL_KEY.default);
  const iconOf = (m: string) => MODE_ICON[m] ?? MessageCircleQuestionMark;

  const ModeIcon = iconOf(permissionMode);

  const select = (m: PermissionMode) => {
    setPermissionMode(m);
    setOpen(false);
  };

  const onTriggerKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      setPermissionMode(nextPermissionMode(permissionMode, bypassAvailable));
    }
  };

  const onContentKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      setPermissionMode(nextPermissionMode(permissionMode, bypassAvailable));
      return;
    }
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= modes.length) {
      e.preventDefault();
      select(modes[n - 1]);
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        data-trigger="permission-mode"
        data-mode={permissionMode}
        className={cn(
          'shrink-0 data-[mode=plan]:text-mode-plan data-[mode=acceptEdits]:text-mode-accept data-[mode=bypassPermissions]:text-mode-danger data-[mode=dontAsk]:text-mode-danger [&_svg]:size-4 @max-[320px]:size-[30px] @max-[320px]:basis-[30px]',
          className,
        )}
        title={labelOf(permissionMode)}
        aria-label={`${t('Workbench.Mode')}: ${labelOf(permissionMode)}`}
        onKeyDown={onTriggerKeyDown}
        render={<Button size="icon-sm" variant="ghost" />}
      >
        <ModeIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="top"
        sideOffset={8}
        data-menu="permission-mode"
        className="w-[292px] max-w-[calc(100vw-24px)]"
        onKeyDown={onContentKeyDown}
      >
        <div
          data-slot="permission-mode-header"
          className="mb-1 flex items-center justify-between gap-3 border-b border-border/70 px-2.5 pt-1 pb-2 text-xs text-muted-foreground"
        >
          <span data-slot="permission-mode-title" className="font-medium text-secondary-foreground">
            {t('ModeSelector.PermissionModeTitle')}
          </span>
          <KbdGroup className="gap-1 text-2xs text-muted-foreground">
            <Kbd>Shift</Kbd>
            <span className="opacity-65">+</span>
            <Kbd>Tab</Kbd>
            <span className="ml-0.5">{t('ModeSelector.ShortcutToSwitch')}</span>
          </KbdGroup>
        </div>
        <DropdownMenuRadioGroup
          value={permissionMode}
          onValueChange={(v) => select(v as PermissionMode)}
          className="flex flex-col gap-0.5"
        >
          {modes.map((m) => {
            const disabled = m === 'bypassPermissions' && !bypassAvailable;
            const isDanger = m === 'bypassPermissions' || m === 'dontAsk';
            const ModeIcon = iconOf(m);
            return (
              <div key={m} className="contents">
                {m === 'bypassPermissions' && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem
                  value={m}
                  disabled={disabled}
                  className={cn(
                    'group items-start',
                    isDanger && 'data-[checked]:bg-mode-danger/10 data-[highlighted]:bg-mode-danger/12',
                  )}
                >
                  <span
                    className={cn(
                      'mt-[2px] flex size-4 shrink-0 items-center justify-center [&_svg]:size-[15px]',
                      MODE_ICON_TONE[m] ?? MODE_ICON_TONE.default,
                    )}
                  >
                    <ModeIcon />
                  </span>
                  <span data-slot="permission-mode-text" className="flex min-w-0 flex-col gap-0.5">
                    <span
                      data-slot="permission-mode-name"
                      className={cn(
                        'text-[12.5px] leading-[18px] font-medium text-foreground',
                        isDanger && 'group-data-[checked]:text-mode-danger',
                      )}
                    >
                      {labelOf(m)}
                    </span>
                    <span
                      data-slot="permission-mode-desc"
                      className="text-xs leading-[1.4] whitespace-normal text-muted-foreground"
                    >
                      {t(MODE_DESC_KEY[m] ?? MODE_DESC_KEY.default)}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              </div>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
