import type { SliceCreator } from './types';
import { rpc } from '../../bridge';

export interface SessionMetricsStats {
    inputTokens: number;
    outputTokens: number;
    turns: number;
    filesAccepted: number;
    filesRejected: number;
    linesAdded: number;
    linesRemoved: number;
    totalCost: number;
}

export interface MetricsSummary {
    totalSessions: number;
    totalTurns: number;
    totalDurationMs: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCost: number;
    currency: string;
    codeGenerated: { linesAdded: number; linesRemoved: number };
    fileDecisions: { accepted: number; rejected: number; acceptRate: number };
}

export interface MetricsSlice {
    currentSessionMetrics: SessionMetricsStats | null;
    dailySummary: MetricsSummary | null;
    metricsLoading: boolean;
    setCurrentSessionMetrics: (metrics: SessionMetricsStats) => void;
    fetchDailySummary: () => void;
    setMetricsLoading: (loading: boolean) => void;
}

export const createMetricsSlice: SliceCreator<MetricsSlice> = (set, _get) => ({
    currentSessionMetrics: null,
    dailySummary: null,
    metricsLoading: false,

    setCurrentSessionMetrics: (metrics) => set({ currentSessionMetrics: metrics }),

    fetchDailySummary: () => {
        set({ metricsLoading: true });
        const now = new Date();
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        rpc.request('queryMetrics', { timeRange: { from: startOfDay, to: now.getTime() } })
            .then((result) => set({ dailySummary: result.summary, metricsLoading: false }))
            .catch(() => set({ metricsLoading: false }));
    },


    setMetricsLoading: (loading) => set({ metricsLoading: loading }),
});
