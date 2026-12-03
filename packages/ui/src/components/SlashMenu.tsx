/**
 * SlashMenu —— Slash 指令菜单（#slash-pop）。
 *
 * 分组：Context / Model / Customize / Slash Commands / Settings / Support。
 * 交互：
 *  - toggle 项（Thinking / Fast mode）与 Effort seg 点击不关闭菜单（data-stay 语义）；
 *  - 顶部筛选框：#slash-filter，输入即过滤，Esc 关闭；
 *  - 键盘：↑/↓ 移动、Enter 执行、Esc 关闭（textarea 焦点时经 window keydown）。
 *  - 底部 #slash-foot：Report a problem + 版本号。
 * flagswitch（flagged 时切换模型）无后端，不渲染。
 */
import { useEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react';
import { type EffortLevel } from '@vcoder/shared';
import {
  BUILTIN_SLASH_COMMANDS,
  builtinSlashCommandsForHost,
} from '@vcoder/shared';
import { useStore } from '../store/useStore';
import { shallow } from '../store/createStore';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { useUIHost } from '../context/UIHostContext';
import { cn } from '../lib/utils';
import { Popover, PopoverContent } from './popover';

interface SlashMenuProps {
  open: boolean;
  /** details.event 供父组件区分触发来源（如点击 slash 按钮不应视为“外部点击”） */
  onOpenChange: (open: boolean, details?: { event?: Event }) => void;
  /** 定位锚点（通常为 composer 容器）；弹层宽度跟随锚点 */
  anchor?: RefObject<Element | null>;
  /** textarea 中 "/" 之后的内容（用于初始筛选与外部联动） */
  searchQuery: string;
  /** 是否显示并聚焦筛选框：按钮触发为 true；键入 "/" 触发时 textarea 即筛选输入，为 false */
  showFilter?: boolean;
  /** 执行会关闭菜单的命令（attach/mention/clear/rewind/switchModel/mgmt 打开等） */
  onSelect: (cmd: string) => void;
  /** 弹层根节点引用，供 Composer 精确判断菜单外点击。 */
  menuRef?: Ref<HTMLDivElement>;
  /** 是否有可选项——composer 据此决定 Enter 是否落到 submit */
  onHasItemsChange?: (has: boolean) => void;
  /** 用户经鼠标改选高亮项时回调——composer 据此把 Enter 交给菜单执行高亮项 */
  onUserSelect?: () => void;
}

type SlashEntry =
  | { kind: 'action'; id: string; cmd: string; label: string; hint?: string; right?: string }
  | { kind: 'toggle'; id: string; toggle: 'thinking' | 'fastmode'; label: string; hint?: string }
  | { kind: 'effort'; id: string; label: string }
  | { kind: 'command'; id: string; name: string; detail?: string };

const EFFORT_SEG: { level: EffortLevel; label: string }[] = [
  { level: 'auto', label: 'Auto' },
  { level: 'low', label: 'Low' },
  { level: 'medium', label: 'Med' },
  { level: 'high', label: 'High' },
  { level: 'max', label: 'Max' },
];

/** 主动选择的稳定身份：命令按名称（同名命令在 slash/skill 来源间去重切换时 id 会变），其余按 id */
function pickKey(item: SlashEntry): string {
  return item.kind === 'command' ? `command:${item.name}` : item.id;
}

/** effort 到 seg 档位下标的映射 */
function effortSegIndex(effort: EffortLevel): number {
  const idx = EFFORT_SEG.findIndex((s) => s.level === effort);
  return idx >= 0 ? idx : 0; // 未知值回退 Auto
}

/**
 * 外层常驻 Popover，由 Base UI 管理显隐与退出动画；
 * 列表（筛选框、选中态、键盘监听）在内层，随 Popup 打开挂载、关闭卸载，状态天然重置。
 */
export function SlashMenu({ open, onOpenChange, anchor, menuRef, searchQuery, showFilter = false, onSelect, onHasItemsChange, onUserSelect }: SlashMenuProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverContent
        ref={menuRef}
        id="slash-pop"
        data-slot="popover-surface"
        className="w-(--anchor-width) overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-pop backdrop-blur-[28px] backdrop-saturate-140"
        anchor={anchor}
        side="top"
        align="start"
        sideOffset={6}
        initialFocus={false}
        finalFocus={false}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <SlashList
          searchQuery={searchQuery}
          showFilter={showFilter}
          onSelect={onSelect}
          onClose={() => onOpenChange(false)}
          onHasItemsChange={onHasItemsChange}
          onUserSelect={onUserSelect}
        />
      </PopoverContent>
    </Popover>
  );
}

interface SlashListProps {
  searchQuery: string;
  showFilter: boolean;
  onSelect: (cmd: string) => void;
  onClose: () => void;
  onHasItemsChange?: (has: boolean) => void;
  onUserSelect?: () => void;
}

function SlashList({ searchQuery, showFilter, onSelect, onClose, onHasItemsChange, onUserSelect }: SlashListProps) {
  const { t } = useI18n();
  const { hostType, version } = useUIHost();
  const {
    thinkingEnabled,
    setThinkingEnabled,
    effort,
    setEffort,
    fastModeEnabled,
    setFastMode,
    slashCommands,
    skillItems,
    providerCatalog,
    model,
  } = useStore(
    (s) => ({
      thinkingEnabled: s.thinkingEnabled,
      setThinkingEnabled: s.setThinkingEnabled,
      effort: s.effort,
      setEffort: s.setEffort,
      fastModeEnabled: s.fastModeEnabled,
      setFastMode: s.setFastMode,
      slashCommands: s.slashCommands,
      skillItems: s.skillItems,
      providerCatalog: s.providerCatalog,
      model: s.model,
    }),
    shallow,
  );

  const [filter, setFilter] = useState(searchQuery);
  const [sel, setSel] = useState(0);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 最近一次选中变化是否来自键盘（true 才滚动）；鼠标 hover 会置回 false */
  const keyNavRef = useRef(false);
  /** 用户经键盘/鼠标主动选中的项 id；null 表示仍处于默认（最佳匹配）选择 */
  const pickedIdRef = useRef<string | null>(null);

  // 外部 slashQuery（textarea 输入）变化时同步筛选框；选中项与滚动由下方 [filter] effect 统一处理
  useEffect(() => {
    setFilter(searchQuery);
  }, [searchQuery]);

  const modelLabel = providerCatalog?.activeModel
    ?? model
    ?? 'Default';

  const entries = useMemo((): { group: string; items: SlashEntry[] }[] => {
    // 内置命令元数据来自 packages/shared 的单一注册表（菜单与宿主拦截共用），
    // 按 UIHostContext 的 hostType 过滤（desktop 不显示 vscode-only 命令）。
    const visibleBuiltins = hostType === 'desktop'
      ? builtinSlashCommandsForHost('desktop')
      : BUILTIN_SLASH_COMMANDS;
    const BUILTIN_COMMANDS: { name: string; detail: string }[] = visibleBuiltins.map((command) => ({
      name: command.name,
      detail: t(command.descriptionKey),
    }));
    const nameSet = new Set<string>();
    const commands: SlashEntry[] = BUILTIN_COMMANDS.filter((b) => !nameSet.has(b.name))
      .map((b) => {
        nameSet.add(b.name);
        return { kind: 'command' as const, id: `builtin-${b.name}`, name: b.name, detail: b.detail };
      });
    for (const c of slashCommands) {
      const name = typeof c === 'string' ? c : c.name;
      if (nameSet.has(name)) continue;
      nameSet.add(name);
      commands.push(
        typeof c === 'string'
          ? { kind: 'command' as const, id: `slash-${c}`, name: c }
          : { kind: 'command' as const, id: `slash-${c.name}`, name: c.name, detail: c.description },
      );
    }
    for (const s of skillItems) {
      if (nameSet.has(s.name)) continue;
      commands.push({ kind: 'command', id: `skill-${s.name}`, name: s.name, detail: s.description });
    }

    return [
      {
        group: t('V2Slash.GroupContext'),
        items: [
          { kind: 'action', id: 'attach', cmd: '__attach_file', label: t('V2Slash.AttachFile') },
          { kind: 'action', id: 'mention', cmd: '__mention_file', label: t('V2Slash.MentionFile') },
          { kind: 'action', id: 'clear', cmd: '__clear_conversation', label: t('V2Slash.ClearConversation') },
          { kind: 'action', id: 'rewind', cmd: '__rewind', label: t('V2Slash.Rewind') },
        ],
      },
      {
        group: t('V2Slash.GroupModel'),
        items: [
          { kind: 'action', id: 'model', cmd: '__switch_model', label: t('V2Slash.SwitchModel'), right: modelLabel },
          { kind: 'toggle', id: 'fastmode', toggle: 'fastmode', label: t('V2Slash.FastMode'), hint: t('V2Slash.FastModeHint') },
          { kind: 'effort', id: 'effort', label: `${t('V2Slash.Effort')} (${EFFORT_SEG[effortSegIndex(effort)].label})` },
          { kind: 'toggle', id: 'thinking', toggle: 'thinking', label: t('V2Slash.Thinking') },
        ],
      },
      {
        group: t('V2Slash.GroupCustomize'),
        items: [
          { kind: 'action', id: 'providers', cmd: '__providers', label: t('V2Slash.Providers') },
          { kind: 'action', id: 'mcpservers', cmd: '__mcpservers', label: t('V2Slash.McpServers') },
          { kind: 'action', id: 'plugins', cmd: '__plugins', label: t('V2Slash.ManagePlugins') },
          { kind: 'action', id: 'permissions', cmd: '__permissions', label: t('V2Slash.Permissions') },
          { kind: 'action', id: 'agents', cmd: '__agents', label: t('V2Slash.Agents') },
        ],
      },
      { group: t('V2Slash.GroupSlashCommands'), items: commands },
      {
        group: t('V2Slash.GroupSettings'),
        items: [
          { kind: 'action', id: 'account', cmd: '__account', label: t('V2Slash.SwitchAccount') },
          { kind: 'action', id: 'config', cmd: '__config', label: t('V2Slash.GeneralConfig') },
        ],
      },
      {
        group: t('V2Slash.GroupSupport'),
        items: [
          { kind: 'action', id: 'help', cmd: '__help', label: t('V2Slash.ViewHelpDocs') },
        ],
      },
    ];
  }, [t, hostType, slashCommands, skillItems, modelLabel, effort]);

  // 过滤：command 项匹配命令名 / 详情，action 项匹配 id / 本地化 label / hint。
  // action 必须带上 id（如 help），否则 zh-CN 下输入 /help 零匹配。
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const match = (item: SlashEntry) => {
      const hay = item.kind === 'command'
        ? `${item.name} ${item.detail ?? ''}`
        : `${item.id} ${item.label} ${'hint' in item && item.hint ? item.hint : ''}`;
      return !q || hay.toLowerCase().includes(q);
    };
    return entries
      .map((g) => ({ group: g.group, items: g.items.filter(match) }))
      .filter((g) => g.items.length > 0);
  }, [entries, filter]);

  const visibleFlat = useMemo(() => visible.flatMap((g) => g.items), [visible]);

  // 默认选中匹配度最高的第一项（分组与显示顺序不变），避免定义靠前、
  // 仅描述/标签命中的项抢占回车（如英文 context 误中 /compact、con 误中清空对话）。
  const bestIndex = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return 0;
    const rank = (item: SlashEntry) => {
      const primary = (item.kind === 'command' ? item.name : item.id).toLowerCase();
      if (primary === q) return 0;
      if (primary.startsWith(q)) return 1;
      const secondary = item.kind === 'command'
        ? item.detail ?? ''
        : `${item.label} ${'hint' in item && item.hint ? item.hint : ''}`;
      if (secondary.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 2;
      return 3;
    };
    let best = 0;
    let bestRank = Infinity;
    visibleFlat.forEach((item, i) => {
      const r = rank(item);
      if (r < bestRank) { bestRank = r; best = i; }
    });
    return best;
  }, [visibleFlat, filter]);

  // 筛选词变化（textarea 输入或筛选框输入）后：清除主动选择并让列表回到顶部；
  // 选中最佳匹配与滚动由下方列表 effect 统一处理（effect 按声明顺序执行，此处先于其运行）。
  useEffect(() => {
    pickedIdRef.current = null;
    keyNavRef.current = false;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [filter]);

  // 列表变化（筛选词变化或命令/技能异步到达等）：用户尚未主动选择时跟随最佳匹配；
  // 已主动选择时按身份保持选中同一项，该项消失才回落到最佳匹配并滚入可见区。
  useEffect(() => {
    const picked = pickedIdRef.current;
    let lost = false;
    if (picked !== null) {
      const idx = visibleFlat.findIndex((item) => pickKey(item) === picked);
      if (idx >= 0) { setSel(idx); return; }
      pickedIdRef.current = null;
      lost = true;
    }
    setSel(bestIndex);
    // 此时 DOM 已是新列表，但 setSel 尚未提交，不能按 data-selected 查找，直接按下标取元素
    if (bestIndex > 0 || lost) {
      listRef.current
        ?.querySelectorAll('[data-slot="slash-item"]')[bestIndex]
        ?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [visibleFlat, bestIndex]);

  useEffect(() => {
    onHasItemsChange?.(visibleFlat.length > 0);
  }, [visibleFlat.length > 0, onHasItemsChange]);

  const clampSel = (i: number) => {
    const max = Math.max(visibleFlat.length - 1, 0);
    const next = ((i % (max + 1)) + (max + 1)) % (max + 1);
    keyNavRef.current = true;
    pickedIdRef.current = visibleFlat[next] ? pickKey(visibleFlat[next]) : null;
    setSel(next);
  };

  // 选中项变化后（DOM 已带上 data-selected="true"）再滚动，保证键盘导航时选中项始终在可视区内。
  // 仅键盘触发：鼠标 hover 也会改 sel，此时滚动会让列表在边缘行抖动。
  useEffect(() => {
    if (!keyNavRef.current) return;
    listRef.current
      ?.querySelector('[data-slot="slash-item"][data-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
    keyNavRef.current = false;
  }, [sel]);

  const toggleOn = (item: Extract<SlashEntry, { kind: 'toggle' }>) => {
    if (item.toggle === 'thinking') setThinkingEnabled(!thinkingEnabled);
    else setFastMode(!fastModeEnabled);
  };

  const exec = (item: SlashEntry) => {
    if (item.kind === 'toggle') { toggleOn(item); return; } // 开关：保持菜单打开
    if (item.kind === 'effort') return; // seg 点击单独处理
    if (item.kind === 'command') { onSelect(item.name); return; }
    onSelect(item.cmd);
  };

  // textarea 焦点时经 window keydown 导航（对齐 V1 菜单做法）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 筛选框自身有 keydown 处理，避免双重触发
      if (document.activeElement === filterRef.current) return;
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); clampSel(sel + 1); break;
        case 'ArrowUp': e.preventDefault(); clampSel(sel - 1); break;
        case 'Enter':
          e.preventDefault();
          if (visibleFlat[sel]) exec(visibleFlat[sel]);
          break;
        case 'Escape':
          e.preventDefault();
          onClose();
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, visibleFlat, onClose, onSelect]);

  return (
    <>
      {showFilter && (
        <input
          id="slash-filter"
          data-slot="slash-filter"
          ref={filterRef}
          className="w-full border-0 border-b border-border bg-transparent px-3.5 py-2.5 font-sans text-base text-foreground outline-none placeholder:text-muted-foreground"
          placeholder={t('V2Slash.FilterActions')}
          value={filter}
          autoFocus
          onChange={(e) => {
            setFilter(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); clampSel(sel + 1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); clampSel(sel - 1); }
            else if (e.key === 'Enter') { e.preventDefault(); if (visibleFlat[sel]) exec(visibleFlat[sel]); }
            else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }}
        />
      )}
      <div
        id="slash-list"
        data-slot="slash-list"
        ref={listRef}
        className="max-h-[290px] overflow-y-auto py-1"
      >
        {visible.map((g) => (
          <div key={g.group}>
            <div
              data-slot="slash-group"
              className="px-3.5 pt-2 pb-[3px] text-xs text-muted-foreground select-none"
            >
              {g.group}
            </div>
            {g.items.map((item) => {
              const flatIndex = visibleFlat.indexOf(item);
              const isSel = flatIndex === sel;
              const isToggleOn = item.kind === 'toggle'
                ? (item.toggle === 'thinking' ? thinkingEnabled : fastModeEnabled)
                : false;
              return (
                <div
                  key={item.id}
                  data-slot="slash-item"
                  data-selected={isSel ? 'true' : undefined}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 px-3.5 py-[7px] text-base text-foreground transition-colors duration-120 select-none hover:bg-accent/70 animate-rise-in',
                    isSel && 'bg-accent text-foreground',
                  )}
                  style={{ ['--row-i' as string]: flatIndex }}
                  onClick={(e) => { e.stopPropagation(); exec(item); }}
                  onMouseMove={() => {
                    if (flatIndex < 0) return;
                    // 悬停在已高亮项上同样算用户选择（如 en-US 下默认高亮的首项 /compact）
                    keyNavRef.current = false;
                    pickedIdRef.current = pickKey(item);
                    if (flatIndex !== sel) setSel(flatIndex);
                    onUserSelect?.();
                  }}
                >
                  {item.kind === 'command' ? (
                    <span data-slot="slash-cmd" className="font-mono text-sm text-secondary-foreground">
                      /{item.name}
                    </span>
                  ) : (
                    <span>{item.label}</span>
                  )}
                  {item.kind === 'command' && item.detail && (
                    <span
                      data-slot="slash-right"
                      className="ml-auto flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
                    >
                      {item.detail}
                    </span>
                  )}
                  {item.kind === 'toggle' && (
                    <span
                      data-slot="slash-right"
                      className="ml-auto flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
                    >
                      {item.hint && <span>{item.hint}</span>}
                      <span
                        data-slot="slash-toggle"
                        data-on={isToggleOn ? 'true' : undefined}
                        className={cn(
                          'relative h-[15px] w-[26px] shrink-0 rounded-full transition-colors duration-180 after:absolute after:top-0.5 after:left-0.5 after:size-[11px] after:rounded-full after:transition-[transform,background-color] after:duration-180',
                          isToggleOn
                            ? 'bg-primary after:translate-x-[11px] after:bg-primary-foreground'
                            : 'bg-muted-foreground/30 after:bg-secondary-foreground',
                        )}
                      />
                    </span>
                  )}
                  {item.kind === 'effort' && (
                    <span
                      data-slot="slash-right"
                      className="ml-auto flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
                    >
                      <span
                        id="sp-effort-seg"
                        data-slot="slash-seg"
                        className="flex shrink-0 gap-px rounded-full bg-muted p-0.5"
                      >
                        {EFFORT_SEG.map((s) => {
                          const isEffortActive = effortSegIndex(effort) === EFFORT_SEG.indexOf(s);
                          return (
                            <span
                              key={s.level}
                              data-slot="slash-seg-item"
                              data-active={isEffortActive ? 'true' : undefined}
                              className={cn(
                                'rounded-full px-[7px] py-px text-xs transition-all duration-150',
                                isEffortActive
                                  ? 'bg-primary text-primary-foreground'
                                  : 'text-muted-foreground',
                              )}
                              onClick={(e) => { e.stopPropagation(); setEffort(s.level); }}
                            >
                              {s.label}
                            </span>
                          );
                        })}
                      </span>
                    </span>
                  )}
                  {item.kind === 'action' && item.right && (
                    <span
                      data-slot="slash-right"
                      className="ml-auto flex items-center gap-2 text-xs whitespace-nowrap text-muted-foreground"
                    >
                      {item.right}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {visibleFlat.length === 0 && (
          <div id="slash-empty" data-slot="slash-empty" className="p-3.5 text-center text-sm text-muted-foreground">
            {t('V2Slash.NoMatches')}
          </div>
        )}
      </div>
      <div
        id="slash-foot"
        data-slot="slash-foot"
        className="flex items-center border-t border-border px-3.5 py-1.5 text-xs text-muted-foreground"
      >
        <span
          data-slot="slash-foot-link"
          className="cursor-pointer underline hover:text-foreground"
          onClick={() => postMessage({ type: 'openExternal', url: 'https://github.com/weank1984/VBot/issues' })}
        >
          {t('V2Slash.ReportAProblem')}
        </span>
        {version && <span data-slot="slash-foot-version" className="ml-auto font-mono text-xs">v{version}</span>}
      </div>
    </>
  );
}
