export const SUPPORTED_ATTACHMENT_IMAGE_MIMES = [
    'image/png', 'image/jpeg', 'image/gif', 'image/webp'
];

export const SUPPORTED_ATTACHMENT_IMAGE_EXTS = [
    '.png', '.jpg', '.jpeg', '.gif', '.webp'
];

export const SUPPORTED_ATTACHMENT_FILE_MIMES = [
    'text/*',
    'application/pdf',
    'application/json',
    'application/xml',
    'application/typescript'
];

// 全部小写：调用方需传入小写扩展名（见 normalizeExt），保证匹配大小写无关
export const SUPPORTED_ATTACHMENT_FILE_EXTS = [
    // Documents
    '.pdf', '.txt', '.md', '.mdx', '.rst', '.tex', '.html', '.htm',
    // Code
    '.py', '.ipynb', '.js', '.jsx', '.mjs', '.cjs', '.css', '.scss', '.sass', '.less', '.java', '.cs', '.php',
    '.c', '.cpp', '.cxx', '.cc', '.h', '.hpp', '.hxx', '.rs', '.r', '.rmd', '.swift', '.go', '.rb', '.kt', '.kts',
    '.ts', '.tsx', '.mts', '.cts', '.m', '.mm', '.scala', '.dart', '.lua', '.pl', '.pm', '.t', '.vue', '.svelte',
    '.groovy', '.gradle', '.clj', '.ex', '.exs', '.erl', '.hs', '.fs', '.vb', '.jl', '.zig', '.nim', '.vim',
    '.proto', '.graphql', '.gql', '.tf', '.tfvars', '.cmake', '.mk',
    // Shell / scripts
    '.sh', '.bash', '.zsh', '.fish', '.bat', '.cmd', '.ps1',
    // Config
    '.ini', '.config', '.conf', '.cfg', '.properties', '.env', '.yaml', '.yml', '.toml', '.lock',
    '.xml', '.jsonc', '.json5',
    // Data
    '.csv', '.tsv', '.log', '.sql', '.json', '.diff', '.patch'
]


// 判断是否为支持的图片附件
export const isSupportedAttachmentImage = (mimeType: string, ext: string): boolean => {
    const mimePrefix = mimeType.split('/')[0] + '/*';
    return SUPPORTED_ATTACHMENT_IMAGE_MIMES.includes(mimeType) ||
        SUPPORTED_ATTACHMENT_IMAGE_MIMES.includes(mimePrefix) ||
        SUPPORTED_ATTACHMENT_IMAGE_EXTS.includes(ext);
};

// 无扩展名（或点开头）的常见文本文件，按完整文件名匹配（小写）
export const SUPPORTED_ATTACHMENT_FILE_NAMES = [
    'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'cmakelists.txt', 'rakefile', 'gemfile', 'podfile',
    'procfile', 'vagrantfile', 'jenkinsfile', 'brewfile', 'justfile', 'tiltfile', 'berksfile', 'guardfile',
    'license', 'licence', 'copying', 'notice', 'authors', 'contributors', 'changelog', 'readme', 'codeowners',
    '.env', '.gitignore', '.gitattributes', '.gitmodules', '.dockerignore', '.npmignore', '.npmrc', '.nvmrc',
    '.editorconfig', '.prettierrc', '.eslintrc', '.eslintignore', '.babelrc', '.browserslistrc', '.bashrc',
    '.zshrc', '.profile', '.tool-versions', '.python-version', '.ruby-version', '.node-version'
];

// 文件名前缀匹配：.env.local / .env.production / Dockerfile.dev 等
const SUPPORTED_ATTACHMENT_FILE_NAME_PREFIXES = ['.env.', 'dockerfile.', 'makefile.'];

// 从文件名/路径取小写扩展名；点开头且无其他点的文件（如 .env）视为无扩展名
export const normalizeExt = (fileName: string): string => {
    const base = getBaseName(fileName);
    const idx = base.lastIndexOf('.');
    return idx <= 0 ? '' : base.slice(idx).toLowerCase();
};

const getBaseName = (fileName: string): string =>
    (fileName.split(/[?#]/, 1)[0].split(/[\\/]/).pop() ?? '').toLowerCase();

// 判断是否为支持的文件附件（fileName 可选：传入后额外按文件名匹配 Dockerfile/.env 等）
export const isSupportedAttachmentFile = (mimeType: string, ext: string, fileName?: string): boolean => {
    const mimePrefix = mimeType.split('/')[0] + '/*';
    if (SUPPORTED_ATTACHMENT_FILE_MIMES.includes(mimeType) ||
        SUPPORTED_ATTACHMENT_FILE_MIMES.includes(mimePrefix) ||
        SUPPORTED_ATTACHMENT_FILE_EXTS.includes(ext)) {
        return true;
    }
    if (!fileName) return false;
    const base = getBaseName(fileName);
    return SUPPORTED_ATTACHMENT_FILE_NAMES.includes(base) ||
        SUPPORTED_ATTACHMENT_FILE_NAME_PREFIXES.some((prefix) => base.startsWith(prefix));
};


export const formatLineRange = (
    lineRange?: { start: number; end?: number }, 
    prefix = ''
): string => {
    const isNil = (value: unknown): value is null | undefined => value == null;

    const { start, end} = lineRange ?? {}
    const noStartLine = isNil(start);
    if (noStartLine) {
        return "";
    }

    const noEndLine = isNil(end);
    const lineInfo = noEndLine ? `${prefix}${start}` : `${prefix}${start}-${end}`

    return lineInfo;
}

// FNV-1a 32 位同步哈希，仅用于附件去重，不做安全用途
const hashString = (input: string): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
};

// 附件稳定 id：有 path 用 `${type}-${path}`（选区的 path 已含行号），否则按 name+content 哈希
export const getAttachmentId = (att: { type: string; path?: string; name?: string; content?: string }): string =>
    att.path
        ? `${att.type}-${att.path}`
        : `${att.type}-${hashString(`${att.name ?? ''}\0${att.content ?? ''}`)}`;
