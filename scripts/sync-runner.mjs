#!/usr/bin/env node
/**
 * One-way authoritative Rust execution crates mirror from upstream `vcoder-cloud` repository.
 *
 * Syncs the 6 execution crates (`vcoder-protocol`, `vcoder-fs`, `vcoder-search`,
 * `vcoder-pty`, `vcoder-sandbox`, `vcoder-runner`) into `vbot/crates/` while leaving
 * `vbot`-owned `vcoder-desktop` untouched, guarded by SHA-256 digests in
 * `crates/.runner-sync-manifest.json`.
 *
 * Usage:
 *   node scripts/sync-runner.mjs            # Sync from ../vcoder-cloud/crates
 *   node scripts/sync-runner.mjs --check    # CI / pre-build read-only integrity check
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VBOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CRATES_DIR = path.join(VBOT_ROOT, "crates");
const MANIFEST_PATH = path.join(CRATES_DIR, ".runner-sync-manifest.json");
const SHARED_CRATES = [
  "vcoder-protocol",
  "vcoder-fs",
  "vcoder-search",
  "vcoder-pty",
  "vcoder-sandbox",
  "vcoder-runner",
];

const UPSTREAM_CANDIDATES = [
  process.env.VCODER_CLOUD_UPSTREAM_DIR,
  path.resolve(VBOT_ROOT, "..", "vcoder-cloud"),
  path.resolve(VBOT_ROOT, "..", "..", "vcoder-cloud"),
].filter(Boolean);

const IGNORE_NAMES = new Set([".DS_Store", "target"]);

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function collectSharedCrateDigests(cratesRoot) {
  const acc = {};
  for (const crate of SHARED_CRATES) {
    const dir = path.join(cratesRoot, crate);
    if (!fs.existsSync(dir)) continue;
    const walk = (cur) => {
      for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
        if (IGNORE_NAMES.has(ent.name)) continue;
        const full = path.join(cur, ent.name);
        if (ent.isDirectory()) walk(full);
        else {
          const rel = path.relative(cratesRoot, full).split(path.sep).join("/");
          acc[rel] = sha256File(full);
        }
      }
    };
    walk(dir);
  }
  return Object.fromEntries(Object.entries(acc).sort(([a], [b]) => a.localeCompare(b)));
}

function copyDirClean(src, dst) {
  if (fs.existsSync(dst)) {
    fs.rmSync(dst, { recursive: true, force: true });
  }
  const walkCopy = (s, d) => {
    fs.mkdirSync(d, { recursive: true });
    for (const ent of fs.readdirSync(s, { withFileTypes: true })) {
      if (IGNORE_NAMES.has(ent.name)) continue;
      const cs = path.join(s, ent.name);
      const cd = path.join(d, ent.name);
      if (ent.isDirectory()) walkCopy(cs, cd);
      else fs.copyFileSync(cs, cd);
    }
  };
  walkCopy(src, dst);
}

const isCheck = process.argv.includes("--check");

if (isCheck) {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error("[check:runner-sync] Missing crates/.runner-sync-manifest.json. Run `pnpm sync:runner`.");
    process.exit(1);
  }
  const expected = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")).files ?? {};
  const actual = collectSharedCrateDigests(CRATES_DIR);
  const expKeys = Object.keys(expected);
  const actKeys = Object.keys(actual);
  const diffs = [];
  for (const k of expKeys) {
    if (!(k in actual)) diffs.push(`missing: ${k}`);
    else if (actual[k] !== expected[k]) diffs.push(`modified: ${k}`);
  }
  for (const k of actKeys) {
    if (!(k in expected)) diffs.push(`unexpected: ${k}`);
  }
  if (diffs.length > 0) {
    console.error("[check:runner-sync] Shared runner crates drifted from vcoder-cloud upstream:");
    for (const d of diffs) console.error("  - " + d);
    process.exit(1);
  }
  console.log(`[check:runner-sync] OK (${actKeys.length} files match vcoder-cloud upstream).`);
  process.exit(0);
}

const upstream = UPSTREAM_CANDIDATES.find((dir) =>
  fs.existsSync(path.join(dir, "crates", "vcoder-runner", "Cargo.toml")),
);
if (!upstream) {
  console.error("[sync:runner] Upstream vcoder-cloud repository not found.");
  process.exit(1);
}

const upstreamCrates = path.join(upstream, "crates");
for (const crate of SHARED_CRATES) {
  copyDirClean(path.join(upstreamCrates, crate), path.join(CRATES_DIR, crate));
}
const files = collectSharedCrateDigests(CRATES_DIR);
fs.writeFileSync(
  MANIFEST_PATH,
  JSON.stringify(
    {
      upstream: "curu-labs/vcoder-cloud",
      crates: SHARED_CRATES,
      files,
    },
    null,
    2,
  ) + "\n",
);
console.log(`[sync:runner] Synced ${Object.keys(files).length} files across 6 crates from ${upstream}.`);
