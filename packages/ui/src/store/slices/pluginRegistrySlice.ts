import type {
    PluginRegistryItem,
    PluginRegistryDetail,
    PluginRegistryListParams,
    PluginRegistryListResult,
    InstalledPlugin,
    PluginDownloadProgress,
} from '@vcoder/shared';
import { postMessage } from '../../bridge';
import type { SliceCreator } from './types';

export interface PluginRegistrySlice {
    // State
    registryPlugins: PluginRegistryItem[];
    registryTotal: number;
    registryLoading: boolean;
    registryError: string | null;
    installedPlugins: InstalledPlugin[];
    selectedPluginDetail: PluginRegistryDetail | null;
    availableUpdates: Record<string, string>;
    activeView: 'installed' | 'registry';
    searchQuery: string;
    selectedCategory: string | null;
    installingPlugins: Set<string>;
    downloadProgress: Record<string, PluginDownloadProgress>;

    // Actions
    fetchRegistryPlugins: (params: PluginRegistryListParams) => void;
    setRegistryPlugins: (result: PluginRegistryListResult) => void;
    fetchPluginDetail: (name: string) => void;
    setPluginDetail: (detail: PluginRegistryDetail | null) => void;
    installPlugin: (name: string, version: string) => void;
    uninstallPlugin: (name: string) => void;
    checkUpdates: () => void;
    setInstalledPlugins: (plugins: InstalledPlugin[]) => void;
    setAvailableUpdates: (updates: Record<string, string>) => void;
    setActiveView: (view: 'installed' | 'registry') => void;
    setSearchQuery: (query: string) => void;
    setSelectedCategory: (category: string | null) => void;
    setRegistryLoading: (loading: boolean) => void;
    setRegistryError: (error: string | null) => void;
    setDownloadProgress: (progress: PluginDownloadProgress) => void;
    onInstallComplete: (name: string) => void;
}

export const createPluginRegistrySlice: SliceCreator<PluginRegistrySlice> = (set) => ({
    // Default state
    registryPlugins: [],
    registryTotal: 0,
    registryLoading: false,
    registryError: null,
    installedPlugins: [],
    selectedPluginDetail: null,
    availableUpdates: {},
    activeView: 'installed',
    searchQuery: '',
    selectedCategory: null,
    installingPlugins: new Set(),
    downloadProgress: {},

    // Actions
    fetchRegistryPlugins: (params) => {
        set({ registryLoading: true, registryError: null });
        postMessage({ type: 'pluginRegistry:list', params });
    },

    setRegistryPlugins: (result) => {
        set({
            registryPlugins: result.plugins,
            registryTotal: result.total,
            registryLoading: false,
        });
    },

    fetchPluginDetail: (name) => {
        postMessage({ type: 'pluginRegistry:detail', name });
    },

    setPluginDetail: (detail) => {
        set({ selectedPluginDetail: detail });
    },

    installPlugin: (name, version) => {
        set((state) => ({
            installingPlugins: new Set([...state.installingPlugins, name]),
        }));
        postMessage({ type: 'pluginRegistry:install', name, version });
    },

    uninstallPlugin: (name) => {
        postMessage({ type: 'pluginRegistry:uninstall', name });
    },

    checkUpdates: () => {
        postMessage({ type: 'pluginRegistry:check-updates' });
    },

    setInstalledPlugins: (plugins) => {
        set({ installedPlugins: plugins });
    },

    setAvailableUpdates: (updates) => {
        set({ availableUpdates: updates });
    },

    setActiveView: (view) => {
        set({ activeView: view });
    },

    setSearchQuery: (query) => {
        set({ searchQuery: query });
    },

    setSelectedCategory: (category) => {
        set({ selectedCategory: category });
    },

    setRegistryLoading: (loading) => {
        set({ registryLoading: loading });
    },

    setRegistryError: (error) => {
        if (error !== null) {
            set({
                registryError: error,
                registryLoading: false,
                installingPlugins: new Set(),
                downloadProgress: {},
            });
        } else {
            set({ registryError: null, registryLoading: false });
        }
    },

    setDownloadProgress: (progress) => {
        set((state) => ({
            downloadProgress: {
                ...state.downloadProgress,
                [progress.name]: progress,
            },
        }));
    },

    onInstallComplete: (name) => {
        set((state) => {
            const installingPlugins = new Set(state.installingPlugins);
            installingPlugins.delete(name);
            const downloadProgress = { ...state.downloadProgress };
            delete downloadProgress[name];
            return { installingPlugins, downloadProgress };
        });
    },
});
