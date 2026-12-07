#!/usr/bin/env node
/**
 * One-way shared UI & browser-safe contract mirror from upstream `VCoder` repository.
 *
 * Usage:
 *   node scripts/sync-ui.mjs            # Sync from VCODER_UPSTREAM_DIR (default: ../VCoder)
 *   node scripts/sync-ui.mjs --check    # CI / pre-build read-only integrity check (no upstream repo required)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VBOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES_DIR = path.join(VBOT_ROOT, "packages");
const MANIFEST_PATH = path.join(PACKAGES_DIR, ".ui-sync-manifest.json");
const UPSTREAM_CANDIDATES = [
  path.resolve(VBOT_ROOT, "..", "vcoder"),
  path.resolve(VBOT_ROOT, "..", "VCoder"),
  path.resolve(VBOT_ROOT, "..", "..", "vcoder"),
  path.resolve(VBOT_ROOT, "..", "..", "VCoder"),
];
const DEFAULT_UPSTREAM =
  UPSTREAM_CANDIDATES.find((dir) => fs.existsSync(path.join(dir, "packages", "ui", "package.json"))) ??
  UPSTREAM_CANDIDATES[0];

const IGNORE_NAMES = new Set([".DS_Store", "node_modules", "dist", ".turbo", "tsconfig.tsbuildinfo"]);

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function collectFiles(dir, baseDir = dir, acc = {}) {
  if (!fs.existsSync(dir)) return acc;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_NAMES.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    const rel = path.relative(baseDir, full).split(path.sep).join("/");
    if (rel === "README.md" || rel === ".ui-sync-manifest.json") continue;
    if (ent.isDirectory()) collectFiles(full, baseDir, acc);
    else acc[rel] = sha256File(full);
  }
  return acc;
}

function copyFiltered(src, dst, predicate = () => true) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (IGNORE_NAMES.has(ent.name)) continue;
      const childSrc = path.join(src, ent.name);
      if (!predicate(childSrc, ent)) continue;
      copyFiltered(childSrc, path.join(dst, ent.name), predicate);
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

const BRAND_ICON_SOURCE = `import type { IconSvgProps } from "./type";

export const BrandIcon: React.FC<IconSvgProps> = ({
  size = 16,
  width,
  height,
  ...props
}) => {
  return (
    <svg
      fill="none"
      stroke="currentColor"
      strokeWidth="14"
      strokeLinecap="round"
      strokeLinejoin="round"
      viewBox="0 0 256 256"
      width={width || size}
      height={height || size}
      aria-hidden="true"
      {...props}
    >
      <rect x="36" y="48" width="184" height="160" rx="36" />
      <circle cx="96" cy="120" r="12" fill="currentColor" stroke="none" />
      <circle cx="160" cy="120" r="12" fill="currentColor" stroke="none" />
      <path d="M96 164c18 14 46 14 64 0" />
      <path d="M128 20v28" />
    </svg>
  );
};

export default BrandIcon;
`;

function replaceInFileIfPresent(filePath, replacements) {
  if (!fs.existsSync(filePath)) return;
  let content = fs.readFileSync(filePath, "utf8");
  const orig = content;
  for (const [from, to] of replacements) {
    content = content.replaceAll(from, to);
  }
  if (content !== orig) {
    fs.writeFileSync(filePath, content, "utf8");
  }
}

/**
 * Ensures `packages/` stays 100% vendor-neutral and open-source compliant.
 */
function sanitizeOpenSourceMirror(packagesDir) {
  const imgDir = path.join(packagesDir, "ui/src/assets/images");
  if (fs.existsSync(imgDir)) {
    for (const f of fs.readdirSync(imgDir)) {
      if (f.endsWith("Logo.svg") || f.endsWith("LogoLight.svg")) {
        fs.unlinkSync(path.join(imgDir, f));
      }
    }
  }
  const brandIcon = path.join(packagesDir, "ui/src/components/icons/brand.tsx");
  if (fs.existsSync(path.dirname(brandIcon))) {
    fs.writeFileSync(brandIcon, BRAND_ICON_SOURCE, "utf8");
  }
  replaceInFileIfPresent(path.join(packagesDir, "ui/src/components/SlashMenu.tsx"), [
    ["https://github.com/weank1984/vcoder/issues", "https://github.com/curu-labs/vbot/issues"],
    ["https://github.com/weank1984/VBot/issues", "https://github.com/curu-labs/vbot/issues"],
  ]);
  replaceInFileIfPresent(path.join(packagesDir, "ui/src/components/Composer.tsx"), [
    ["https://vagent.voyah.cn", "https://github.com/curu-labs/vbot"],
    ["https://github.com/weank1984/VBot", "https://github.com/curu-labs/vbot"],
  ]);
}

function writeManifest(sourceLabel = "VCoder") {
  const files = collectFiles(PACKAGES_DIR);
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  fs.writeFileSync(
    MANIFEST_PATH,
    JSON.stringify(
      {
        syncedFrom: sourceLabel,
        fileCount: Object.keys(sorted).length,
        files: sorted,
      },
      null,
      2,
    ) + "\n",
  );
  return Object.keys(sorted).length;
}
function rmDirSafe(target) {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

function checkIntegrity() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error("Missing packages/.ui-sync-manifest.json. Run `pnpm sync:ui` first.");
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const expected = manifest.files ?? {};
  const actual = collectFiles(PACKAGES_DIR);

  const diffs = [];
  for (const [rel, hash] of Object.entries(expected)) {
    if (!(rel in actual)) diffs.push(`missing: packages/${rel}`);
    else if (actual[rel] !== hash) diffs.push(`modified: packages/${rel}`);
  }
  for (const rel of Object.keys(actual)) {
    if (!(rel in expected)) diffs.push(`unexpected extra file: packages/${rel}`);
  }

  if (diffs.length > 0) {
    console.error("Read-only shared UI mirror violation detected in `packages/`:");
    for (const d of diffs) console.error("  -", d);
    console.error("Edit shared UI in upstream `VCoder` and run `pnpm sync:ui`, or put VBot-specific code in `apps/desktop-web`.");
    process.exit(1);
  }
  console.log(`UI mirror check passed (${Object.keys(expected).length} files match upstream snapshot).`);
}

function syncFromUpstream() {
  const upstream = process.env.VCODER_UPSTREAM_DIR
    ? path.resolve(process.env.VCODER_UPSTREAM_DIR)
    : DEFAULT_UPSTREAM;

  if (!fs.existsSync(path.join(upstream, "packages", "ui", "package.json"))) {
    console.error(`Upstream VCoder repository not found at: ${upstream}`);
    process.exit(1);
  }

  // 1. Sync browser-pure subset of `@vcoder/agent-core` -> `packages/core-contracts`
  const coreDst = path.join(PACKAGES_DIR, "core-contracts");
  rmDirSafe(coreDst);
  const coreSrc = path.join(upstream, "packages", "agent-core", "src");
  for (const dirName of ["models", "sdk", "types"]) {
    copyFiltered(path.join(coreSrc, dirName), path.join(coreDst, "src", dirName));
  }
  copyFiltered(
    path.join(coreSrc, "permissions"),
    path.join(coreDst, "src", "permissions"),
    (_full, ent) => ent.name !== "disk.ts",
  );
  for (const rtFile of ["events.ts", "eventEnvelope.ts"]) {
    copyFiltered(path.join(coreSrc, "runtime", rtFile), path.join(coreDst, "src", "runtime", rtFile));
  }
  fs.writeFileSync(
    path.join(coreDst, "src", "runtime", "index.ts"),
    "export * from './events.js';\nexport * from './eventEnvelope.js';\n",
  );
  for (const toolFile of [
    "catalog.ts",
    "names.ts",
    "agentTypes.ts",
    "agentToolSets.ts",
    "categories.ts",
    "searchNames.ts",
    "mcpRisk.ts",
  ]) {
    copyFiltered(path.join(coreSrc, "tools", toolFile), path.join(coreDst, "src", "tools", toolFile));
  }
  fs.writeFileSync(
    path.join(coreDst, "package.json"),
    JSON.stringify(
      {
        name: "@vcoder/agent-core",
        version: "0.0.0-mirror",
        private: true,
        type: "module",
        exports: {
          "./models": "./src/models/index.ts",
          "./permissions": "./src/permissions/index.ts",
          "./runtime": "./src/runtime/index.ts",
          "./sdk": "./src/sdk/index.ts",
          "./tools/catalog": "./src/tools/catalog.ts",
          "./types": "./src/types/index.ts",
        },
      },
      null,
      2,
    ) + "\n",
  );

  // 2. Sync browser-safe `@vcoder/shared` -> `packages/shared`
  const sharedDst = path.join(PACKAGES_DIR, "shared");
  rmDirSafe(sharedDst);
  const sharedExcluded = new Set(["webviewMessageParser.ts", "server.ts"]);
  copyFiltered(
    path.join(upstream, "packages", "shared", "src"),
    path.join(sharedDst, "src"),
    (_full, ent) => !sharedExcluded.has(ent.name),
  );
  fs.writeFileSync(
    path.join(sharedDst, "package.json"),
    JSON.stringify(
      {
        name: "@vcoder/shared",
        version: "0.0.0-mirror",
        private: true,
        type: "module",
        exports: {
          ".": "./src/index.ts",
          "./permissions": "./src/permissions.ts",
          "./rpc": "./src/rpc/index.ts",
        },
        dependencies: {
          "@vcoder/agent-core": "workspace:*",
          "zod": "4.3.6",
        },
      },
      null,
      2,
    ) + "\n",
  );

  // 3. Sync `@vcoder/ui` (excluding `cloudBotBridge.ts`, which belongs to `apps/desktop-web`)
  const uiDst = path.join(PACKAGES_DIR, "ui");
  rmDirSafe(uiDst);
  copyFiltered(
    path.join(upstream, "packages", "ui"),
    uiDst,
    (_full, ent) => ent.name !== "cloudBotBridge.ts",
  );

  // 4. Sanitize open-source mirror & write deterministic SHA-256 manifest
  sanitizeOpenSourceMirror(PACKAGES_DIR);
  const count = writeManifest(path.basename(upstream));
  console.log(`Synced ${count} shared UI & contract files into packages/.`);
}

if (process.argv.includes("--check")) {
  checkIntegrity();
} else if (process.argv.includes("--sanitize")) {
  sanitizeOpenSourceMirror(PACKAGES_DIR);
  const count = writeManifest("VCoder");
  console.log(`Sanitized ${count} shared UI & contract files and refreshed manifest.`);
} else {
  syncFromUpstream();
}
