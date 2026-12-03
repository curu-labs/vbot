/**
 * Step Aggregator - Aggregates tool calls into logical steps
 * Used by Step Progress View for step-based display
 */

import type { ToolCall } from '../types';
import { getActionInfo, extractTargetInfo, isTaskBoundary, type StepEntryType, type TargetInfo } from './actionMapper';
import { isCriticalTool } from './toolClassifiers';

/** Step status */
export type StepStatus = 'running' | 'completed' | 'failed';

/** Entry status */
export type EntryStatus = 'pending' | 'running' | 'success' | 'error';

/** Step entry - single tool call within a step */
export interface StepEntry {
    id: string;
    type: StepEntryType;
    /** i18n key for action label */
    actionKey: string;
    target: TargetInfo;
    status: EntryStatus;
    toolCall: ToolCall;
}

/** Step - a logical group of tool calls */
export interface Step {
    id: string;
    index: number;
    title: string;
    status: StepStatus;
    entries: StepEntry[];
    startTime: number;
    endTime?: number;
    /** Whether this step has a single entry (used for UI optimization) */
    isSingleEntry: boolean;
    /** Whether this step contains critical (side-effect) tool calls */
    critical: boolean;
}

const STATUS_MAP: Record<string, EntryStatus> = {
    completed: 'success',
    failed: 'error',
    running: 'running',
    pending: 'pending',
};

function mapStatus(tcStatus: ToolCall['status']): EntryStatus {
    return STATUS_MAP[tcStatus] ?? 'pending';
}

function deriveStepStatus(entries: StepEntry[]): StepStatus {
    if (entries.some(e => e.status === 'error')) return 'failed';
    if (entries.some(e => e.status === 'pending' || e.status === 'running')) return 'running';
    return 'completed';
}

function generateStepTitle(
    taskBoundary: ToolCall | undefined,
    entries: StepEntry[],
    stepIndex: number
): string {
    if (taskBoundary?.input && typeof taskBoundary.input === 'object') {
        const input = taskBoundary.input as Record<string, unknown>;
        const taskName = input.TaskName as string | undefined;
        const taskStatus = input.TaskStatus as string | undefined;
        if (taskName && taskName !== '%SAME%') return taskName;
        if (taskStatus && taskStatus !== '%SAME%') return taskStatus;
    }

    if (entries.length > 0) {
        return entries[0].target.name;
    }

    return `Step ${stepIndex}`;
}

function finalizeStep(step: Step, taskBoundary: ToolCall | undefined): void {
    step.title = generateStepTitle(taskBoundary, step.entries, step.index);
    step.status = deriveStepStatus(step.entries);
    step.isSingleEntry = step.entries.length === 1;
}

function createEmptyStep(stepIndex: number): Step {
    return {
        id: `step-${stepIndex}`,
        index: stepIndex,
        title: '',
        status: 'running',
        entries: [],
        startTime: Date.now(),
        isSingleEntry: false,
        critical: true,
    };
}

/**
 * Aggregate tool calls into steps grouped by criticality.
 *
 * Rules:
 * 1. task_boundary is skipped (not added as an entry) but recorded for title generation
 * 2. Critical tools always get their own individual step (critical: true)
 * 3. Consecutive non-critical tools are grouped into a single summary step (critical: false)
 * 4. When a critical tool appears, any accumulated non-critical step is flushed first
 */
export function aggregateToSteps(toolCalls: ToolCall[]): Step[] {
    if (toolCalls.length === 0) return [];

    const steps: Step[] = [];
    let currentSummaryStep: Step | null = null;
    let currentTaskBoundary: ToolCall | undefined;
    let stepIndex = 1;

    function flushSummary(): void {
        if (currentSummaryStep && currentSummaryStep.entries.length > 0) {
            finalizeStep(currentSummaryStep, currentTaskBoundary);
            currentSummaryStep.critical = false;
            steps.push(currentSummaryStep);
            stepIndex++;
            currentSummaryStep = null;
        }
    }

    for (const tc of toolCalls) {
        if (isTaskBoundary(tc.name)) {
            flushSummary();
            currentTaskBoundary = tc;
            continue;
        }

        const actionInfo = getActionInfo(tc.name);
        const target = extractTargetInfo(tc);

        const entry: StepEntry = {
            id: tc.id,
            type: actionInfo.type,
            actionKey: actionInfo.actionKey,
            target,
            status: mapStatus(tc.status),
            toolCall: tc,
        };

        if (isCriticalTool(tc)) {
            // Flush any accumulated non-critical entries first
            flushSummary();

            // Create an individual critical step
            const criticalStep: Step = {
                id: `step-${stepIndex}`,
                index: stepIndex,
                title: target.name,
                status: deriveStepStatus([entry]),
                entries: [entry],
                startTime: Date.now(),
                isSingleEntry: true,
                critical: true,
            };
            steps.push(criticalStep);
            stepIndex++;
        } else {
            // Accumulate into the current non-critical summary step
            if (!currentSummaryStep) {
                currentSummaryStep = createEmptyStep(stepIndex);
            }
            currentSummaryStep.entries.push(entry);
        }
    }

    // Flush any remaining non-critical entries
    flushSummary();

    return steps;
}

/** Window result: visible steps and folded (older) steps */
export interface WindowResult {
    visible: Step[];
    folded: Step[];
}

/**
 * Window steps to show only the most recent N steps.
 * Older steps are returned as "folded".
 */
export function windowSteps(steps: Step[], windowSize: number): WindowResult {
    if (steps.length <= windowSize) {
        return { visible: steps, folded: [] };
    }
    const cutoff = steps.length - windowSize;
    return {
        visible: steps.slice(cutoff),
        folded: steps.slice(0, cutoff),
    };
}

/** Summary info for folded steps */
export interface WindowSummary {
    totalEntries: number;
    completedCount: number;
    failedCount: number;
    typeCounts: Record<string, number>;
}

/**
 * Generate summary statistics from folded steps.
 */
export function getWindowSummary(foldedSteps: Step[]): WindowSummary {
    let totalEntries = 0;
    let completedCount = 0;
    let failedCount = 0;
    const typeCounts: Record<string, number> = {};

    for (const step of foldedSteps) {
        for (const entry of step.entries) {
            totalEntries++;
            if (entry.status === 'success') completedCount++;
            if (entry.status === 'error') failedCount++;
            typeCounts[entry.type] = (typeCounts[entry.type] ?? 0) + 1;
        }
    }

    return { totalEntries, completedCount, failedCount, typeCounts };
}

/**
 * Get overall progress stats from steps
 */
export function getProgressStats(steps: Step[]): {
    total: number;
    completed: number;
    running: number;
    failed: number;
} {
    let total = 0;
    let completed = 0;
    let running = 0;
    let failed = 0;

    for (const step of steps) {
        for (const entry of step.entries) {
            total++;
            switch (entry.status) {
                case 'success': completed++; break;
                case 'error': failed++; break;
                case 'running':
                case 'pending': running++; break;
            }
        }
    }

    return { total, completed, running, failed };
}
