/**
 * 按钮触发的模型选择器：列表 → 参数暂存 → Apply，基于 Popover 向上定位。
 */
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { detectSlashCommandHost, type EffortLevel } from '@vcoder/shared';
import { postMessage } from '../bridge';
import { useI18n } from '../i18n/I18nProvider';
import { useSpotlight } from '../hooks/useSpotlight';
import { cn } from '../lib/utils';
import { shallow } from '../store/createStore';
import { useStore } from '../store/useStore';
import type { CatalogModelCapabilities } from '../types';
import { type IconSvgProps, ClaudeIcon, DeepseekIcon, GeminiIcon, GrokIcon, KimiIcon, OpenAIIcon, QwenIcon, ZhipuIcon } from './icons';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search, Sparkles } from 'lucide-react';

const EFFORT_LABEL: Record<EffortLevel, string> = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-High', max: 'Max', auto: 'Auto',
};
const displayEffort = (effort: EffortLevel) => EFFORT_LABEL[effort] ?? effort;
const EFFORT_ORDER: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const GENERIC_EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'max'];

function effortCycleFor(caps: CatalogModelCapabilities | undefined): EffortLevel[] {
  const levels = caps?.effortLevels;
  if (levels && levels.length === 0) return [];
  const supported = levels
    ? EFFORT_ORDER.filter((level) => levels.includes(level))
    : [...GENERIC_EFFORT_LEVELS];
  return ['auto', ...supported];
}

/** 与 CLI 一致：精确命中，否则取不高于请求的最强档，否则最弱档。 */
function clampEffortToCycle(effort: EffortLevel, cycle: readonly EffortLevel[]): EffortLevel {
  if (cycle.length === 0 || cycle.includes(effort)) return effort;
  const rank = EFFORT_ORDER.indexOf(effort);
  const levels = cycle.filter((level) => level !== 'auto');
  const below = levels.filter((level) => EFFORT_ORDER.indexOf(level) <= rank);
  return below[below.length - 1] ?? levels[0] ?? 'auto';
}

type SpeedMode = 'balanced' | 'fast';
const SPEED_CYCLE: SpeedMode[] = ['balanced', 'fast'];
const SPEED_LABEL: Record<SpeedMode, string> = { balanced: 'Balanced', fast: 'Fast' };
const CONTEXT_TIER_SUFFIX = /\[(1|2)m\]$/i;
const baseModelId = (model: string) => model.replace(CONTEXT_TIER_SUFFIX, '');
const isLongContextModel = (model: string | undefined) => !!model && CONTEXT_TIER_SUFFIX.test(model);
const INTELLIGENCE_TIER_FILLED: Record<NonNullable<CatalogModelCapabilities['intelligenceTier']>, number> = {
  ultra: 4, highest: 3, high: 2, fast: 1,
};
// 用 CSS 画圆点而非 ●/○ 字符：Windows 上两个字符会回退到不同字体，实心与空心大小不一致。
function TierDots({ tier }: { tier: NonNullable<CatalogModelCapabilities['intelligenceTier']> }) {
  const filled = INTELLIGENCE_TIER_FILLED[tier];
  return (
    <>
      {[0, 1, 2, 3].map((i) => (
        <span
          key={i}
          aria-hidden="true"
          className={cn(
            'inline-block size-[7px] shrink-0 rounded-full border border-current box-border',
            i < filled ? 'bg-current' : 'bg-transparent',
          )}
        />
      ))}
    </>
  );
}
const INTELLIGENCE_TIER_COLOR: Record<NonNullable<CatalogModelCapabilities['intelligenceTier']>, string> = {
  fast: 'text-muted-foreground',
  high: 'text-link',
  highest: 'text-violet',
  ultra: 'text-warning',
};
const BRAND_ICON: Record<string, ComponentType<IconSvgProps>> = {
  claude: ClaudeIcon, 
  openai: OpenAIIcon, 
  kimi: KimiIcon, 
  zhipu: ZhipuIcon,
  deepseek: DeepseekIcon, 
  qwen: QwenIcon, 
  gemini: GeminiIcon, 
  grok: GrokIcon,
};
const PROVIDER_BRAND: Record<string, string> = {
  moonshot: 'kimi', 
  'kimi-code': 'kimi', 
  zhipu: 'zhipu', 
  deepseek: 'deepseek', 
  dashscope: 'qwen',
};
const MODEL_BRAND_RULES: ReadonlyArray<[RegExp, string]> = [
  [/claude/, 'claude'],
  [/\b(gpt|o[134])[-\s]/, 'openai'],
  [/kimi|moonshot/, 'kimi'],
  [/glm|zhipu/, 'zhipu'],
  [/deepseek/, 'deepseek'],
  [/qwen|bailian/, 'qwen'],
  [/gemini/, 'gemini'],
  [/grok/, 'grok'],
];
/** 优先按模型名识别品牌，其次按提供商；都未知时为 undefined（回退 Sparkles）。 */
const modelBrand = (providerId: string, model: string): string | undefined => {
  const normalized = model.toLowerCase();
  return MODEL_BRAND_RULES.find(([re]) => re.test(normalized))?.[1] ?? PROVIDER_BRAND[providerId];
};
function BrandIcon({ brand, size }: { brand: string | undefined; size: number }) {
  const Brand = brand ? BRAND_ICON[brand] : undefined;
  return Brand ? <Brand size={size} /> : <Sparkles size={size} />;
}

export interface ModelSelection {
  providerId: string;
  model: string;
  slot: 'plan' | 'execute';
}

interface ModelPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hasImage: boolean;
  onImageUnsupported: (model: string) => void;
  onApply: (selection: ModelSelection) => void;
}

const SETTINGS_ROW_CLASS =
  'relative mt-1 first-of-type:mt-0 flex h-[38px] w-full cursor-pointer items-center justify-between overflow-hidden rounded-[10px] border-0 bg-muted px-3 text-left font-sans text-base text-secondary-foreground transition-colors duration-120 hover:bg-accent [&_strong]:font-medium [&_strong]:text-foreground after:pointer-events-none after:absolute after:inset-0 after:bg-[radial-gradient(circle,currentColor_1px,transparent_1.6px)] after:bg-size-[6px_6px] after:opacity-0 after:transition-opacity after:duration-200 hover:after:opacity-25 hover:after:duration-90 after:[mask-image:radial-gradient(ellipse_48px_26px_at_var(--sx,50%)_50%,#000_0%,transparent_75%)]';

export function ModelPicker({ open, onOpenChange, hasImage, onImageUnsupported, onApply }: ModelPickerProps) {
  const { t } = useI18n();
  const {
    model, planMode, providerCatalog, currentEffort, fastModeEnabled,
    setEffort, setFastMode, setMgmtOpen, setMgmtTab,
  } = useStore((s) => ({
    model: s.model,
    planMode: s.planMode,
    providerCatalog: s.providerCatalog,
    currentEffort: s.effort,
    fastModeEnabled: s.fastModeEnabled,
    setEffort: s.setEffort,
    setFastMode: s.setFastMode,
    setMgmtOpen: s.setMgmtOpen,
    setMgmtTab: s.setMgmtTab,
  }), shallow);
  const [modelView, setModelView] = useState<'list' | 'detail'>('list');
  const [modelQuery, setModelQuery] = useState('');
  const [pickedModel, setPickedModel] = useState<{ providerId: string; model: string } | null>(null);
  const [stagedSpeed, setStagedSpeed] = useState<SpeedMode>('balanced');
  const [stagedEffort, setStagedEffort] = useState<EffortLevel>('auto');
  const [stagedLongContext, setStagedLongContext] = useState(false);
  const [modelSlot, setModelSlot] = useState<'plan' | 'execute'>('execute');
  const [optimisticSelection, setOptimisticSelection] = useState<(
    ModelSelection & { effort: EffortLevel; speed: SpeedMode }
  ) | null>(null);
  const trackRowSpot = useSpotlight('--sx');
  const isVscodeHost = detectSlashCommandHost(globalThis) === 'vscode';

  // 同时覆盖按钮触发与 /model 等外部打开入口。
  useEffect(() => {
    if (!open) return;
    setModelView('list');
    setModelQuery('');
    setPickedModel(null);
    setModelSlot(planMode ? 'plan' : 'execute');
  }, [open, planMode]);

  useEffect(() => {
    if (!optimisticSelection || !providerCatalog) return;
    const confirmedProvider = optimisticSelection.slot === 'plan'
      ? providerCatalog.planProvider : providerCatalog.activeProvider;
    const confirmedModel = optimisticSelection.slot === 'plan'
      ? providerCatalog.planModel : providerCatalog.activeModel;
    if (confirmedProvider === optimisticSelection.providerId && confirmedModel === optimisticSelection.model) {
      setOptimisticSelection(null);
    }
  }, [optimisticSelection, providerCatalog]);

  const modelLabel = (planMode && providerCatalog?.planModel)
    || providerCatalog?.activeModel || model || 'Default';
  const activeDisplayProvider = (planMode ? providerCatalog?.planProvider : providerCatalog?.activeProvider) ?? '';
  const stagedPreview = open && pickedModel
    ? {
      providerId: pickedModel.providerId,
      model: stagedLongContext ? `${pickedModel.model}[1m]` : pickedModel.model,
      effort: stagedEffort,
      speed: stagedSpeed,
      slot: modelSlot,
    }
    : null;
  const displayedSelection = stagedPreview ?? optimisticSelection;
  const displayedModelLabel = displayedSelection?.model ?? modelLabel;
  const displayedProvider = displayedSelection?.providerId ?? activeDisplayProvider;
  const displayedEffort = displayedSelection?.effort ?? currentEffort;
  const currentSlotProvider = modelSlot === 'plan' ? providerCatalog?.planProvider : providerCatalog?.activeProvider;
  const currentSlotModel = modelSlot === 'plan' ? providerCatalog?.planModel : providerCatalog?.activeModel;

  const modelRows = useMemo(() => {
    if (!providerCatalog) return [];
    const q = modelQuery.trim().toLowerCase();
    const providers = [...providerCatalog.providers].sort((a, b) =>
      Number(b.id === providerCatalog.activeProvider) - Number(a.id === providerCatalog.activeProvider));
    return providers.flatMap((provider) =>
      provider.models
        .filter((m) => {
          if (!q) return true;
          const caps = provider.modelCapabilities?.[m];
          return m.toLowerCase().includes(q)
            || (caps?.displayName ?? '').toLowerCase().includes(q)
            || provider.name.toLowerCase().includes(q);
        })
        .map((model) => {
          const caps = provider.modelCapabilities?.[model];
          const supportsVision = caps?.supportsVision ?? provider.supportsVision;
          return {
            provider, model, caps,
            isDefault: model === provider.defaultModel,
            connected: provider.credentialSource !== null,
            supportsVision: supportsVision === true,
            visionBlocked: hasImage && supportsVision === false,
          };
        }),
    );
  }, [providerCatalog, modelQuery, hasImage]);
  const showProviderGroups = new Set(modelRows.map((row) => row.provider.id)).size > 1;
  const pickedCaps = pickedModel
    ? providerCatalog?.providers.find((provider) => provider.id === pickedModel.providerId)
      ?.modelCapabilities?.[pickedModel.model]
    : undefined;
  const pickedEffortCycle = effortCycleFor(pickedCaps);

  const openProviders = () => {
    onOpenChange(false);
    setMgmtOpen(true);
    setMgmtTab('providers');
  };

  const applyPickedModel = () => {
    if (!pickedModel) return;
    const pickedProvider = providerCatalog?.providers.find((provider) => provider.id === pickedModel.providerId);
    const supportsVision = pickedProvider?.modelCapabilities?.[pickedModel.model]?.supportsVision
      ?? pickedProvider?.supportsVision;
    if (hasImage && supportsVision === false) {
      onImageUnsupported(pickedModel.model);
      return;
    }
    const slotRole = modelSlot === 'plan' ? 'plan' : undefined;
    if (pickedModel.providerId !== currentSlotProvider) {
      postMessage({ type: 'setProvider', providerId: pickedModel.providerId, role: slotRole });
    }
    const committedModel = stagedLongContext && pickedCaps?.longContextBadge
      ? `${pickedModel.model}[1m]` : pickedModel.model;
    postMessage({ type: 'setModel', model: committedModel, role: slotRole });
    if (stagedEffort !== currentEffort) setEffort(stagedEffort);
    const nextFastMode = stagedSpeed === 'fast';
    if (nextFastMode !== fastModeEnabled) setFastMode(nextFastMode);
    const selection = { providerId: pickedModel.providerId, model: committedModel, slot: modelSlot };
    setOptimisticSelection({ ...selection, effort: stagedEffort, speed: stagedSpeed });
    onApply(selection);
    onOpenChange(false);
  };

  const chipBrand = modelBrand(displayedProvider, displayedModelLabel);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        data-trigger="model-chip"
        className="relative flex max-w-[160px] min-w-0 flex-initial cursor-pointer items-center gap-[5px] overflow-hidden rounded-[10px] border-0 bg-muted px-2 py-1.5 font-sans text-sm text-secondary-foreground transition-all duration-150 hover:bg-accent hover:text-foreground @max-[380px]:max-w-[68px] @max-[380px]:gap-1 @max-[380px]:px-1.5 @max-[320px]:max-w-[23px] @max-[320px]:gap-0 @max-[320px]:px-[5px]"
        aria-label={`${t('Common.SelectModel')}: ${displayedModelLabel}`}
        aria-controls="model-pop"
      >
        <span
          data-slot="model-chip-brand"
          className="flex shrink-0 items-center [&_svg]:size-[13px] text-secondary-foreground"
        >
          <BrandIcon brand={chipBrand} size={13} />
        </span>
        <span data-slot="model-chip-label" className="min-w-0 flex-auto truncate @max-[320px]:hidden">
          {displayedModelLabel}
        </span>{' '}
        <span data-slot="model-effort" className="-ml-0.5 shrink-0 text-muted-foreground @max-[380px]:hidden">
          {displayEffort(displayedEffort)}
        </span>{' '}
        <span data-slot="model-chip-chev" className="shrink-0 text-[13px] leading-[0.6] opacity-75 @max-[380px]:hidden">
          <ChevronDown size={13} />
        </span>
      </PopoverTrigger>
      <PopoverContent
        id="model-pop"
        className="@container z-36 flex max-h-[min(70vh,357px,var(--available-height,357px))] w-[min(380px,calc(100vw-32px))] origin-(--transform-origin) flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-pop backdrop-blur-[20px] backdrop-saturate-125"
        side="top"
        align="center"
        sideOffset={6}
      >
        {modelView === 'detail' && pickedModel ? (() => {
          const pickedBrand = modelBrand(pickedModel.providerId, pickedModel.model);
          return (
            <div
              data-slot="model-settings"
              data-view="detail"
              className="flex min-h-0 flex-1 flex-col overflow-y-auto p-[9px] animate-rise-in"
              key="detail"
            >
              <div
                data-slot="model-settings-head"
                className="flex h-[39px] items-center gap-2 px-[3px] pb-[3px] text-[14px] font-medium text-foreground"
              >
                <button
                  type="button"
                  data-slot="model-settings-back"
                  className="inline-flex h-7 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-secondary-foreground transition-colors duration-120 hover:bg-accent hover:text-foreground [&_svg]:size-[15px]"
                  title="Choose another model"
                  onClick={() => setModelView('list')}
                >
                  <ChevronLeft />
                </button>
                <span
                  data-slot="model-settings-brand"
                  className="flex w-[22px] items-center justify-center [&_svg]:size-[17px] text-secondary-foreground"
                >
                  <BrandIcon brand={pickedBrand} size={17} />
                </span>
                <span>{pickedCaps?.displayName ?? pickedModel.model}</span>
              </div>
              {pickedCaps?.longContextBadge && (
                <button
                  type="button"
                  data-slot="model-settings-row"
                  data-setting="context"
                  className={SETTINGS_ROW_CLASS}
                  onClick={() => setStagedLongContext((long) => !long)}
                  onMouseMove={trackRowSpot}
                >
                  <span>Context</span>
                  <strong data-slot="model-settings-context">
                    <span
                      data-active={!stagedLongContext ? 'true' : undefined}
                      className={stagedLongContext ? 'font-normal opacity-45' : 'text-primary'}
                    >
                      {pickedCaps.contextBadge}
                    </span>
                    {' '}
                    <span
                      data-active={stagedLongContext ? 'true' : undefined}
                      className={stagedLongContext ? 'text-primary' : 'font-normal opacity-45'}
                    >
                      {pickedCaps.longContextBadge}
                    </span>
                  </strong>
                </button>
              )}
              <button
                type="button"
                data-slot="model-settings-row"
                data-setting="speed"
                className={SETTINGS_ROW_CLASS}
                onClick={() => setStagedSpeed(SPEED_CYCLE[(SPEED_CYCLE.indexOf(stagedSpeed) + 1) % SPEED_CYCLE.length])}
                onMouseMove={trackRowSpot}
              >
                <span>Speed</span><strong>{SPEED_LABEL[stagedSpeed]}</strong>
              </button>
              {pickedEffortCycle.length > 0 && (
                <button
                  type="button"
                  data-slot="model-settings-row"
                  data-setting="effort"
                  className={SETTINGS_ROW_CLASS}
                  onClick={() => setStagedEffort(pickedEffortCycle[(pickedEffortCycle.indexOf(stagedEffort) + 1) % pickedEffortCycle.length])}
                  onMouseMove={trackRowSpot}
                >
                  <span>Effort</span><strong>{displayEffort(stagedEffort)}</strong>
                </button>
              )}
              <button
                type="button"
                data-slot="model-settings-apply"
                className="mt-1.5 h-[38px] w-full cursor-pointer rounded-[10px] border-0 bg-accent font-sans text-base font-medium text-foreground transition-[background-color,transform] duration-120 hover:bg-muted-foreground/20 active:scale-[0.98]"
                onClick={applyPickedModel}
              >
                Apply
              </button>
            </div>
          );
        })() : (
          <div data-slot="model-list-view" data-view="list" className="flex min-h-0 flex-1 flex-col" key="list">
            <div
              data-slot="model-search"
              className="flex h-[42px] shrink-0 items-center gap-[9px] px-4 pt-1 text-muted-foreground transition-colors duration-150 focus-within:text-secondary-foreground [&_svg]:size-[15px]"
            >
              <Search size={15} />
              <input
                data-slot="model-search-input"
                className="min-w-0 flex-1 border-0 bg-transparent font-sans text-[14px] text-foreground caret-primary outline-none placeholder:text-muted-foreground"
                autoFocus
                value={modelQuery}
                placeholder="Search models"
                onChange={(e) => setModelQuery(e.target.value)}
              />
            </div>
            <div
              data-slot="model-slots"
              className="mx-3 mt-0.5 mb-1 flex shrink-0 gap-0.5 rounded-[10px] bg-muted p-[3px]"
            >
              <button
                type="button"
                data-slot="model-slot"
                data-slot-role="plan"
                data-active={modelSlot === 'plan' ? 'true' : undefined}
                className={cn(
                  'flex-1 cursor-pointer rounded-lg border-0 py-1.5 text-sm transition-colors duration-150 select-none',
                  modelSlot === 'plan'
                    ? 'bg-background font-semibold text-foreground shadow-xs'
                    : 'bg-transparent text-muted-foreground hover:text-secondary-foreground',
                )}
                onClick={() => setModelSlot('plan')}
              >
                {t('V2.Composer.PlanSlot')}
              </button>
              <button
                type="button"
                data-slot="model-slot"
                data-slot-role="execute"
                data-active={modelSlot === 'execute' ? 'true' : undefined}
                className={cn(
                  'flex-1 cursor-pointer rounded-lg border-0 py-1.5 text-sm transition-colors duration-150 select-none',
                  modelSlot === 'execute'
                    ? 'bg-background font-semibold text-foreground shadow-xs'
                    : 'bg-transparent text-muted-foreground hover:text-secondary-foreground',
                )}
                onClick={() => setModelSlot('execute')}
              >
                {t('V2.Composer.ExecuteSlot')}
              </button>
            </div>
            {modelSlot === 'plan' && providerCatalog?.planProvider && providerCatalog.planProvider !== providerCatalog.activeProvider && (
              <div
                data-slot="model-hint"
                className="shrink-0 border-b border-border bg-accent px-3.5 py-1.5 text-xs text-muted-foreground"
              >
                {t('V2.Composer.PlanCacheCostHint')}
              </div>
            )}
            <div
              data-slot="model-list"
              className="overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {modelRows.length === 0 ? (
                <div data-slot="model-empty" className="p-4 text-center text-sm text-muted-foreground">
                  {t('V2.Composer.NoModels')}
                </div>
              ) : modelRows.map(({ provider, model, caps, isDefault, connected, supportsVision, visionBlocked }, index) => {
                const isCurrent = provider.id === currentSlotProvider && !!currentSlotModel && baseModelId(currentSlotModel) === model;
                const isCurrentLong = isCurrent && isLongContextModel(currentSlotModel);
                const groupHeader = showProviderGroups && modelRows[index - 1]?.provider.id !== provider.id;
                const brand = modelBrand(provider.id, model);
                const isDisabled = !connected || visionBlocked;
                return (
                  <div key={`${provider.id}:${model}`} data-slot="model-row-group">
                    {groupHeader && (
                      <div
                        data-slot="model-group"
                        className="px-3.5 pt-2 pb-0.5 text-[10.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase"
                      >
                        {provider.name}
                      </div>
                    )}
                    <div
                      data-slot="model-item"
                      data-current={isCurrent ? 'true' : undefined}
                      aria-current={isCurrent ? 'true' : undefined}
                      data-disabled={isDisabled ? 'true' : undefined}
                      className={cn(
                        'group/item flex h-[38px] cursor-pointer items-center gap-2.5 px-3.5 text-base text-foreground transition-colors duration-120 select-none hover:bg-accent',
                        isCurrent && 'bg-accent',
                        isDisabled && 'opacity-45',
                      )}
                      title={model}
                      onClick={() => {
                        if (visionBlocked) {
                          onImageUnsupported(model);
                          return;
                        }
                        if (!connected) {
                          openProviders();
                          return;
                        }
                        setPickedModel({ providerId: provider.id, model });
                        setStagedEffort(clampEffortToCycle(currentEffort, effortCycleFor(caps)));
                        setStagedSpeed(fastModeEnabled ? 'fast' : 'balanced');
                        setStagedLongContext(isCurrentLong);
                        setModelView('detail');
                      }}
                    >
                      <span
                        data-slot="model-brand"
                        className="flex size-5 shrink-0 items-center justify-center [&_svg]:size-[15px] text-secondary-foreground"
                      >
                        <BrandIcon brand={brand} size={15} />
                      </span>
                      <span data-slot="model-name" className="flex min-w-0 flex-1 items-center gap-1.5">
                        <span data-slot="model-name-label" className="truncate">{caps?.displayName ?? model}</span>
                        {isCurrent && (
                          <span data-slot="model-current" className="flex shrink-0 text-primary [&_svg]:size-3.5">
                            <Check size={14} aria-hidden="true" />
                          </span>
                        )}
                        {isDefault && (
                          <span
                            data-slot="model-default"
                            className="shrink-0 rounded-sm border border-current px-1 text-[9.5px] leading-[15px] font-semibold text-primary opacity-80"
                          >
                            {t('ModelSelector.Default')}
                          </span>
                        )}
                        {supportsVision && (
                          <span data-slot="model-capability" className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                            {t('ModelSelector.Multimodal')}
                          </span>
                        )}
                      </span>
                      {visionBlocked
                        ? <span data-slot="model-right" className="ml-auto text-xs whitespace-nowrap text-muted-foreground">{t('ModelSelector.NoImageSupport')}</span>
                        : !connected
                          ? <span data-slot="model-right" className="ml-auto text-xs whitespace-nowrap text-muted-foreground">{t('ModelSelector.NotConfigured')}</span>
                          : (
                            <span
                              data-slot="model-meta"
                              className="ml-auto flex shrink-0 items-center gap-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                            >
                              {!isVscodeHost && caps?.contextBadge && (
                                <span data-slot="model-ctx">
                                  {isCurrentLong && caps.longContextBadge ? caps.longContextBadge : caps.contextBadge}
                                  {caps.longContextBadge && !isCurrentLong && (
                                    <span data-slot="model-ctx-long" className="opacity-55">/{caps.longContextBadge}</span>
                                  )}
                                </span>
                              )}
                              {!isVscodeHost && caps?.priceLabel && (
                                <span data-slot="model-price" className="@max-[360px]:hidden">{caps.priceLabel}</span>
                              )}
                              {caps?.intelligenceTier && (
                                <span
                                  data-slot="model-tier"
                                  data-tier={caps.intelligenceTier}
                                  className={cn('inline-flex items-center gap-[3px]', INTELLIGENCE_TIER_COLOR[caps.intelligenceTier])}
                                >
                                  <TierDots tier={caps.intelligenceTier} />
                                </span>
                              )}
                              <span
                                data-slot="model-chev"
                                className="flex shrink-0 text-muted-foreground transition-[transform,color] duration-150 group-hover/item:translate-x-0.5 group-hover/item:text-secondary-foreground [&_svg]:size-3"
                              >
                                <ChevronRight />
                              </span>
                            </span>
                          )}
                    </div>
                  </div>
                );
              })}
              <div
                data-slot="model-item"
                data-disabled="true"
                data-model="__openrouter"
                className="flex h-[38px] cursor-pointer items-center gap-2.5 px-3.5 text-base text-foreground opacity-45 transition-colors duration-120 select-none hover:bg-accent"
                onClick={openProviders}
              >
                <span data-slot="model-brand" className="flex size-5 shrink-0 items-center justify-center text-secondary-foreground [&_svg]:size-[15px]">
                  <Sparkles size={15} />
                </span>
                配置后可使用 200+ 模型
                <span data-slot="model-right" className="ml-auto text-xs whitespace-nowrap text-muted-foreground">去配置 →</span>
              </div>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
