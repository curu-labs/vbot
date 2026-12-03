import type { EffortLevel } from '@vcoder/shared';

/** Effort levels shown on the 4-dot slider, in ascending order. */
export const EFFORT_SLIDER_LEVELS = ['low', 'medium', 'high', 'max'] as const;

/** Active dot index for an effort value. 'auto' displays as 'high' (the API default). */
export function effortDotIndex(effort: EffortLevel): number {
    if (effort === 'auto') return EFFORT_SLIDER_LEVELS.indexOf('high');
    // xhigh sits between high and max; the 4-dot slider shows it as high.
    if (effort === 'xhigh') return EFFORT_SLIDER_LEVELS.indexOf('high');
    return EFFORT_SLIDER_LEVELS.indexOf(effort);
}

export function effortLabelKey(effort: EffortLevel): string {
    switch (effort) {
        case 'low': return 'ModeSelector.EffortLow';
        case 'medium': return 'ModeSelector.EffortMedium';
        case 'xhigh': return 'ModeSelector.EffortXHigh';
        case 'max': return 'ModeSelector.EffortMax';
        case 'auto': return 'ModeSelector.EffortAuto';
        default: return 'ModeSelector.EffortHigh';
    }
}
