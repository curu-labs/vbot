/** plugin.json manifest format */
export interface PluginManifest {
  name: string;
  version: string;
  displayName: string;
  description: string;
  author: string;
  category: string;
  tags: string[];
  sha256?: string;
  skills?: string[];
  hooks?: Record<string, Array<{ command: string }>>;
  mcpServers?: Record<string, {
    type: 'stdio' | 'http' | 'sse';
    command?: string;
    args?: string[];
    url?: string;
    env?: Record<string, string>;
  }>;
  minVcoderCoreVersion?: string;
}

/** Registry plugin summary (for list view) */
export interface PluginRegistryItem {
  name: string;
  displayName: string;
  description: string;
  category: string;
  tags: string[];
  latestVersion: string;
  author: string;
  downloads: number;
  updatedAt: string;
}

/** Registry plugin detail (for detail panel) */
export interface PluginRegistryDetail extends PluginRegistryItem {
  readme: string;
  versions: PluginVersionInfo[];
}

/** Version info within plugin detail */
export interface PluginVersionInfo {
  version: string;
  publishedAt: string;
  changelog: string;
  sha256: string;
  contents: {
    skills: string[];
    mcpServers: string[];
    hooks: string[];
  };
}

/** List query parameters */
export interface PluginRegistryListParams {
  q?: string;
  category?: string;
  tag?: string;
  page?: number;
  limit?: number;
  sort?: 'downloads' | 'updatedAt' | 'name';
}

/** List query result */
export interface PluginRegistryListResult {
  total: number;
  page: number;
  limit: number;
  plugins: PluginRegistryItem[];
}

/** Locally installed plugin info */
export interface InstalledPlugin {
  name: string;
  displayName: string;
  version: string;
  category: string;
  path: string;
  source: 'registry' | 'local';
  contents: {
    skills: string[];
    mcpServers: string[];
    hooks: string[];
  };
}

/** Download progress notification */
export interface PluginDownloadProgress {
  name: string;
  progress: number;
  status: 'downloading' | 'verifying' | 'extracting' | 'done' | 'error';
  error?: string;
}

/** Registry configuration */
export interface PluginRegistryConfig {
  url: string;
}
