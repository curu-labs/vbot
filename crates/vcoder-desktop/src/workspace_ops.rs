//! Native Rust implementation of VCoder Desktop Git, Worktree, Multi-Buffer Diff,
//! File Viewer (text + inline base64 images), Line Attribution (`git blame`),
//! and persistent `desktop-config.json` project/note state.

use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use vcoder_fs::WorkspaceGuard;
use vcoder_protocol::WorkspaceSnapshotParams;
use vcoder_search::collect_workspace_snapshot;

const MAX_VIEWER_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DesktopProjectEntry {
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    pub is_git_repo: bool,
    pub last_opened_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWorktreeEntry {
    pub path: String,
    pub branch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    pub is_main: bool,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopGitChangeEntry {
    pub path: String,
    pub status: String, // "modified" | "added" | "deleted" | "untracked" | "renamed"
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFileNote {
    pub id: String,
    pub repo_root: String,
    pub path: String,
    pub line_range: [usize; 2],
    pub kind: String,
    pub text: String,
    pub author: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundWorktree {
    pub path: String,
    pub branch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActionResult {
    pub action: String,
    pub ok: bool,
    pub message: String,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedDesktopData {
    #[serde(default)]
    recent_projects: Vec<DesktopProjectEntry>,
    #[serde(default)]
    session_worktrees: HashMap<String, BoundWorktree>,
    #[serde(default)]
    archived_thread_ids: Vec<String>,
    #[serde(default)]
    file_notes: Vec<DesktopFileNote>,
}

pub struct DesktopStateStore {
    config_file: Option<PathBuf>,
    inner: Mutex<(PersistedDesktopData, Option<WorkspaceActionResult>)>,
}

impl DesktopStateStore {
    pub fn new(config_file: Option<PathBuf>) -> Self {
        let loaded = config_file
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str::<PersistedDesktopData>(&s).ok())
            .unwrap_or_default();
        Self {
            config_file,
            inner: Mutex::new((loaded, None)),
        }
    }

    fn persist_locked(&self, data: &PersistedDesktopData) {
        let Some(cfg_path) = &self.config_file else {
            return;
        };
        if let Some(parent) = cfg_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(raw) = serde_json::to_string_pretty(data) {
            let _ = std::fs::write(cfg_path, raw);
        }
    }

    pub fn record_opened_workspace(&self, ws_root: &Path, git_branch: Option<String>, is_git: bool) {
        let path_str = ws_root.display().to_string();
        let name = ws_root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&path_str)
            .to_string();
        let now = now_ms();

        let mut g = self.inner.lock().unwrap();
        g.0.recent_projects.retain(|p| p.path != path_str);
        g.0.recent_projects.insert(
            0,
            DesktopProjectEntry {
                path: path_str,
                name,
                git_branch,
                is_git_repo: is_git,
                last_opened_at: now,
            },
        );
        if g.0.recent_projects.len() > 20 {
            g.0.recent_projects.truncate(20);
        }
        self.persist_locked(&g.0);
    }

    pub fn remove_recent_project(&self, target_path: &str) {
        let mut g = self.inner.lock().unwrap();
        g.0.recent_projects.retain(|p| p.path != target_path);
        self.persist_locked(&g.0);
    }

    pub fn attach_worktree(&self, session_id: &str, path: &str, branch: &str) {
        if session_id.is_empty() {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        g.0.session_worktrees.insert(
            session_id.to_string(),
            BoundWorktree {
                path: path.to_string(),
                branch: branch.to_string(),
            },
        );
        g.1 = Some(action_res("attachWorktree", true, format!("Attached {branch}")));
        self.persist_locked(&g.0);
    }

    pub fn detach_worktree(&self, session_id: &str) {
        let mut g = self.inner.lock().unwrap();
        g.0.session_worktrees.remove(session_id);
        g.1 = Some(action_res("detachWorktree", true, "Detached worktree"));
        self.persist_locked(&g.0);
    }

    pub fn session_worktrees_snapshot(&self) -> HashMap<String, BoundWorktree> {
        self.inner.lock().unwrap().0.session_worktrees.clone()
    }

    pub fn set_thread_archived(&self, session_id: &str, archived: bool) {
        let mut g = self.inner.lock().unwrap();
        g.0.archived_thread_ids.retain(|id| id != session_id);
        if archived {
            g.0.archived_thread_ids.push(session_id.to_string());
        }
        self.persist_locked(&g.0);
    }

    pub fn add_file_note(&self, note: DesktopFileNote) {
        let mut g = self.inner.lock().unwrap();
        g.0.file_notes.push(note);
        self.persist_locked(&g.0);
    }

    pub fn remove_file_note(&self, note_id: &str) {
        let mut g = self.inner.lock().unwrap();
        g.0.file_notes.retain(|n| n.id != note_id);
        self.persist_locked(&g.0);
    }

    pub fn notes_for_file(&self, repo_root: &str, rel_path: &str) -> Vec<DesktopFileNote> {
        let g = self.inner.lock().unwrap();
        g.0.file_notes
            .iter()
            .filter(|n| n.repo_root == repo_root && n.path == rel_path)
            .cloned()
            .collect()
    }

    pub fn set_action_result(&self, action: &str, ok: bool, message: impl Into<String>) {
        let mut g = self.inner.lock().unwrap();
        g.1 = Some(action_res(action, ok, message));
    }
}

fn action_res(action: &str, ok: bool, message: impl Into<String>) -> WorkspaceActionResult {
    WorkspaceActionResult {
        action: action.to_string(),
        ok,
        message: message.into(),
        timestamp: now_ms(),
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn run_git(cwd: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).current_dir(cwd).output().ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        None
    }
}

fn run_git_result(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Err(if !stderr.is_empty() { stderr } else { stdout })
    }
}

pub fn collect_desktop_workspace_state(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
) -> Value {
    let root = guard.root();
    let root_str = root.display().to_string();
    let ws_name = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&root_str)
        .to_string();

    let git_branch = run_git(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let is_git_repo = git_branch.is_some();

    let upstream_branch = if is_git_repo {
        run_git(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };

    store.record_opened_workspace(root, git_branch.clone(), is_git_repo);

    let worktrees = if is_git_repo {
        parse_git_worktrees(root)
    } else {
        Vec::new()
    };
    let git_changes = if is_git_repo {
        parse_git_status_changes(root)
    } else {
        Vec::new()
    };
    let upstream_changes = if let Some(ref up) = upstream_branch {
        parse_git_diff_name_status(root, up)
    } else {
        Vec::new()
    };

    let g = store.inner.lock().unwrap();
    let repo_notes: Vec<DesktopFileNote> = g
        .0
        .file_notes
        .iter()
        .filter(|n| n.repo_root == root_str)
        .cloned()
        .collect();

    json!({
        "workspaceRoot": root_str,
        "workspaceName": ws_name,
        "gitBranch": git_branch,
        "upstreamBranch": upstream_branch,
        "isGitRepo": is_git_repo,
        "recentProjects": g.0.recent_projects,
        "worktrees": worktrees,
        "gitChanges": git_changes,
        "upstreamChanges": upstream_changes,
        "archivedThreadIds": g.0.archived_thread_ids,
        "sessionWorktrees": g.0.session_worktrees,
        "fileNotes": repo_notes,
        "lastActionResult": g.1,
    })
}

fn parse_git_worktrees(root: &Path) -> Vec<DesktopWorktreeEntry> {
    let Some(raw) = run_git(root, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    let current_canon = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut out = Vec::new();
    let mut cur_path = String::new();
    let mut cur_head: Option<String> = None;
    let mut cur_branch = String::from("detached");

    let flush = |out: &mut Vec<DesktopWorktreeEntry>,
                 p: &mut String,
                 h: &mut Option<String>,
                 b: &mut String| {
        if !p.is_empty() {
            let is_main = out.is_empty();
            let p_canon = std::fs::canonicalize(&*p).unwrap_or_else(|_| PathBuf::from(&*p));
            out.push(DesktopWorktreeEntry {
                path: std::mem::take(p),
                branch: std::mem::replace(b, "detached".into()),
                head: h.take(),
                is_main,
                is_current: p_canon == current_canon,
            });
        }
    };

    for line in raw.lines() {
        if line.trim().is_empty() {
            flush(&mut out, &mut cur_path, &mut cur_head, &mut cur_branch);
        } else if let Some(rest) = line.strip_prefix("worktree ") {
            cur_path = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("HEAD ") {
            cur_head = Some(rest.trim().chars().take(8).collect());
        } else if let Some(rest) = line.strip_prefix("branch ") {
            cur_branch = rest
                .trim()
                .strip_prefix("refs/heads/")
                .unwrap_or(rest.trim())
                .to_string();
        }
    }
    flush(&mut out, &mut cur_path, &mut cur_head, &mut cur_branch);
    out
}

fn parse_git_status_changes(root: &Path) -> Vec<DesktopGitChangeEntry> {
    let Some(raw) = run_git(root, &["status", "--porcelain=v1", "-uall"]) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        if line.len() < 4 {
            continue;
        }
        let xy = &line[..2];
        let mut file_part = line[3..].trim();
        if let Some((_, dst)) = file_part.split_once(" -> ") {
            file_part = dst.trim();
        }
        let path = file_part.trim_matches('"').to_string();
        let staged = !matches!(xy.as_bytes()[0], b' ' | b'?');
        let status = match xy {
            "??" => "untracked",
            s if s.contains('D') => "deleted",
            s if s.contains('A') => "added",
            s if s.contains('R') => "renamed",
            _ => "modified",
        };
        out.push(DesktopGitChangeEntry {
            path,
            status: status.into(),
            staged,
        });
    }
    out
}

fn parse_git_diff_name_status(root: &Path, base_ref: &str) -> Vec<DesktopGitChangeEntry> {
    let spec = format!("{base_ref}...HEAD");
    let Some(raw) = run_git(root, &["diff", "--name-status", &spec]) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut parts = line.split('\t');
        let Some(code) = parts.next() else { continue };
        let Some(p1) = parts.next() else { continue };
        let path = parts.next().unwrap_or(p1).trim().to_string();
        let status = match code.chars().next().unwrap_or('M') {
            'A' => "added",
            'D' => "deleted",
            'R' => "renamed",
            _ => "modified",
        };
        out.push(DesktopGitChangeEntry {
            path,
            status: status.into(),
            staged: false,
        });
    }
    out
}

pub fn list_workspace_files(guard: &WorkspaceGuard, max_files: usize) -> Vec<String> {
    collect_workspace_snapshot(
        guard,
        &WorkspaceSnapshotParams {
            max_files: max_files.clamp(50, 8_000),
            include_git: false,
            include_skills: false,
            include_vcoder_md: false,
        },
    )
    .map(|snap| snap.top_files)
    .unwrap_or_default()
}

pub fn list_workspace_dirs(guard: &WorkspaceGuard, max_dirs: usize) -> Vec<String> {
    const IGNORED_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "dist-dev",
        "dist-desktop",
        "out",
        "build",
        ".venv",
        ".turbo",
        ".next",
        "coverage",
        ".cache",
        ".pnpm-store",
    ];
    let limit = max_dirs.clamp(50, 4_000);
    let root = guard.root();
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        let mut children = Vec::new();
        for ent in entries.flatten() {
            let Ok(ft) = ent.file_type() else { continue };
            if !ft.is_dir() {
                continue;
            }
            let name = ent.file_name();
            let Some(name_str) = name.to_str() else {
                continue;
            };
            if IGNORED_DIRS.contains(&name_str) {
                continue;
            }
            children.push(ent.path());
        }
        children.sort();
        for child in children.into_iter().rev() {
            if let Ok(rel) = child.strip_prefix(root) {
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if !rel_str.is_empty() {
                    out.push(rel_str);
                    if out.len() >= limit {
                        out.sort();
                        return out;
                    }
                }
            }
            stack.push(child);
        }
    }
    out.sort();
    out
}

pub fn read_file_for_viewer(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
    req_path: &str,
    line_range: Option<[usize; 2]>,
) -> Value {
    let resolved = match guard.resolve_confined(req_path, false) {
        Ok(p) => p,
        Err(_) => {
            return json!({
                "mode": "file",
                "path": req_path,
                "error": "outsideWorkspace",
            });
        }
    };
    let Ok(meta) = std::fs::metadata(&resolved) else {
        return json!({
            "mode": "file",
            "path": req_path,
            "error": "notFound",
        });
    };
    if meta.len() > MAX_VIEWER_FILE_BYTES {
        return json!({
            "mode": "file",
            "path": req_path,
            "error": "tooLarge",
        });
    }

    let rel_path = guard.relative_display(&resolved);
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if let Some(img_mime) = image_mime(&ext) {
        match std::fs::read(&resolved) {
            Ok(bytes) => {
                let data_url = format!("data:{img_mime};base64,{}", BASE64_STD.encode(&bytes));
                return json!({
                    "mode": "image",
                    "path": rel_path,
                    "imageSrc": data_url,
                    "size": bytes.len(),
                });
            }
            Err(e) => {
                return json!({
                    "mode": "file",
                    "path": rel_path,
                    "error": "readFailed",
                    "errorDetail": e.to_string(),
                });
            }
        }
    }

    let Ok(bytes) = std::fs::read(&resolved) else {
        return json!({
            "mode": "file",
            "path": rel_path,
            "error": "readFailed",
        });
    };
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return json!({
            "mode": "file",
            "path": rel_path,
            "error": "binary",
        });
    }

    let content = String::from_utf8_lossy(&bytes).into_owned();
    let notes = store.notes_for_file(&guard.root().display().to_string(), &rel_path);
    let mut payload = json!({
        "mode": "file",
        "path": rel_path,
        "content": content,
        "notes": notes,
    });
    if let Some(lr) = line_range {
        payload["lineRange"] = json!(lr);
    }
    payload
}

pub fn read_diff_for_viewer(
    guard: &WorkspaceGuard,
    req_path: &str,
    baseline: Option<&str>,
    provided_diff: Option<&str>,
) -> Value {
    if let Some(d) = provided_diff.filter(|s| !s.is_empty()) {
        return json!({
            "mode": "diff",
            "path": req_path,
            "diff": d,
            "diffSource": "provided",
        });
    }
    let resolved = match guard.resolve_confined(req_path, true) {
        Ok(p) => p,
        Err(_) => {
            return json!({
                "mode": "diff",
                "path": req_path,
                "error": "outsideWorkspace",
            });
        }
    };
    let rel_path = guard.relative_display(&resolved);
    let diff = compute_git_file_diff(guard.root(), &rel_path, baseline.unwrap_or("head"));
    if diff.trim().is_empty() {
        if let Ok(content) = std::fs::read_to_string(&resolved) {
            return json!({
                "mode": "file",
                "path": rel_path,
                "content": content,
                "notice": "noChanges",
            });
        }
    }
    json!({
        "mode": "diff",
        "path": rel_path,
        "diff": diff,
        "diffSource": "git",
    })
}

pub fn collect_multi_buffer_diffs(
    guard: &WorkspaceGuard,
    baseline: &str,
    filter_paths: Option<&[String]>,
) -> Value {
    let root = guard.root();
    let entries = if baseline == "upstream" {
        run_git(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
            .map(|u| parse_git_diff_name_status(root, u.trim()))
            .unwrap_or_default()
    } else {
        parse_git_status_changes(root)
    };

    let mut files = Vec::new();
    for entry in entries {
        if let Some(allowed) = filter_paths {
            if !allowed.is_empty() && !allowed.iter().any(|p| p == &entry.path) {
                continue;
            }
        }
        let diff = compute_git_file_diff(root, &entry.path, baseline);
        if diff.trim().is_empty() {
            continue;
        }
        let (added, removed) = count_diff_lines(&diff);
        files.push(json!({
            "path": entry.path,
            "diff": diff,
            "diffSource": "git",
            "status": entry.status,
            "linesAdded": added,
            "linesRemoved": removed,
        }));
    }

    json!({
        "baseline": baseline,
        "files": files,
    })
}

fn compute_git_file_diff(root: &Path, rel_path: &str, baseline: &str) -> String {
    if baseline == "upstream" {
        if let Some(up) = run_git(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]) {
            let spec = format!("{}...HEAD", up.trim());
            if let Some(d) = run_git(root, &["diff", "--unified=3", &spec, "--", rel_path]) {
                if !d.trim().is_empty() {
                    return d;
                }
            }
        }
    }
    if let Some(d) = run_git(root, &["diff", "--unified=3", "HEAD", "--", rel_path]) {
        if !d.trim().is_empty() {
            return d;
        }
    }
    // Untracked new file: synthesize unified diff from content
    let full = root.join(rel_path);
    if let Ok(content) = std::fs::read_to_string(&full) {
        let lines: Vec<&str> = content.lines().collect();
        let mut out = format!("--- /dev/null\n+++ b/{rel_path}\n@@ -0,0 +1,{} @@\n", lines.len());
        for l in lines {
            out.push('+');
            out.push_str(l);
            out.push('\n');
        }
        return out;
    }
    String::new()
}

fn count_diff_lines(diff: &str) -> (usize, usize) {
    let mut added = 0usize;
    let mut removed = 0usize;
    for l in diff.lines() {
        if l.starts_with("+++") || l.starts_with("---") {
            continue;
        }
        if l.starts_with('+') {
            added += 1;
        } else if l.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

pub fn collect_file_attribution(guard: &WorkspaceGuard, req_path: &str) -> Value {
    let Ok(resolved) = guard.resolve_confined(req_path, false) else {
        return json!({ "path": req_path, "attributions": [] });
    };
    let rel_path = guard.relative_display(&resolved);
    let Some(raw) = run_git(guard.root(), &["blame", "--line-porcelain", "--", &rel_path]) else {
        return json!({ "path": rel_path, "attributions": [] });
    };

    let mut attrs = Vec::new();
    let mut cur_hash = String::new();
    let mut cur_author = String::new();
    let mut cur_line = 0usize;

    for line in raw.lines() {
        if cur_hash.is_empty() {
            let mut parts = line.split_whitespace();
            if let (Some(h), Some(_orig), Some(final_ln)) = (parts.next(), parts.next(), parts.next()) {
                if h.len() >= 8 {
                    cur_hash = h.chars().take(8).collect();
                    cur_line = final_ln.parse::<usize>().unwrap_or(1);
                }
            }
        } else if let Some(a) = line.strip_prefix("author ") {
            cur_author = a.trim().to_string();
        } else if line.starts_with('\t') {
            let uncommitted = cur_hash.chars().all(|c| c == '0');
            attrs.push(json!({
                "startLine": cur_line,
                "endLine": cur_line,
                "source": if uncommitted { "uncommitted" } else { "git" },
                "label": if uncommitted { "Uncommitted".to_string() } else { format!("{cur_author} · {cur_hash}") },
                "commitHash": cur_hash,
                "author": cur_author,
            }));
            cur_hash.clear();
            cur_author.clear();
        }
    }

    json!({
        "path": rel_path,
        "attributions": attrs,
    })
}

pub fn commit_workspace_changes(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
    message: &str,
    custom_cwd: Option<&str>,
) -> Result<(), String> {
    let msg = message.trim();
    if msg.is_empty() {
        return Err("commit message cannot be empty".into());
    }
    let dir = match custom_cwd.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let resolved = guard
                .resolve_confined(raw, false)
                .map_err(|e| format!("invalid commit cwd: {e}"))?;
            if !resolved.is_dir() {
                return Err("commit cwd is not an existing directory".into());
            }
            resolved
        }
        None => guard.root().to_path_buf(),
    };

    if let Err(e) = run_git_result(&dir, &["add", "-A"]) {
        store.set_action_result("commit", false, &e);
        return Err(e);
    }
    match run_git_result(&dir, &["commit", "-m", msg]) {
        Ok(out) => {
            store.set_action_result("commit", true, out);
            Ok(())
        }
        Err(e) => {
            store.set_action_result("commit", false, &e);
            Err(e)
        }
    }
}

pub fn create_worktree_branch(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
    raw_name: Option<&str>,
) -> Result<(String, String), String> {
    let base = raw_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("session");
    let slug: String = base
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let wt_dir = guard.root().join(".vcoder/worktrees").join(&slug);
    if let Some(parent) = wt_dir.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let branch = format!("vcoder/{slug}");
    if !wt_dir.exists() {
        let wt_str = wt_dir.display().to_string();
        run_git_result(guard.root(), &["worktree", "add", "-b", &branch, &wt_str, "HEAD"])?;
    }
    let final_path = std::fs::canonicalize(&wt_dir)
        .unwrap_or(wt_dir)
        .display()
        .to_string();
    store.set_action_result("attachWorktree", true, format!("Created worktree {branch}"));
    Ok((final_path, branch))
}

pub fn cleanup_worktree(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
    wt_path: &str,
    force: bool,
) -> Result<(), String> {
    let resolved = guard
        .resolve_confined(wt_path, false)
        .map_err(|e| {
            let msg = format!("worktree path escapes workspace: {e}");
            store.set_action_result("cleanupWorktree", false, &msg);
            msg
        })?;
    let worktrees_root = guard.root().join(".vcoder/worktrees");
    if !resolved.starts_with(&worktrees_root) || resolved == worktrees_root {
        let msg = "worktree cleanup target must reside under .vcoder/worktrees".to_string();
        store.set_action_result("cleanupWorktree", false, &msg);
        return Err(msg);
    }
    let resolved_str = resolved.display().to_string();
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push("--");
    args.push(&resolved_str);
    match run_git_result(guard.root(), &args) {
        Ok(_) => {
            store.set_action_result("cleanupWorktree", true, format!("Removed worktree {resolved_str}"));
            Ok(())
        }
        Err(e) => {
            store.set_action_result("cleanupWorktree", false, &e);
            Err(e)
        }
    }
}

pub fn sync_worktree_to_main(
    guard: &WorkspaceGuard,
    store: &DesktopStateStore,
    branch: Option<&str>,
) -> Result<(), String> {
    let Some(b) = branch.map(str::trim).filter(|s| !s.is_empty()) else {
        return Err("missing worktree branch".into());
    };
    if b.starts_with('-') || b.contains("..") || b.chars().any(char::is_whitespace) {
        let msg = format!("invalid worktree branch {b:?}");
        store.set_action_result("syncWorktree", false, &msg);
        return Err(msg);
    }
    match run_git_result(guard.root(), &["merge", "--no-edit", "--", b]) {
        Ok(msg) => {
            store.set_action_result("syncWorktree", true, msg);
            Ok(())
        }
        Err(e) => {
            store.set_action_result("syncWorktree", false, &e);
            Err(e)
        }
    }
}

pub fn open_path_in_os(
    guard: &WorkspaceGuard,
    req_path: &str,
    reveal_only: bool,
) -> Result<(), String> {
    let target = guard
        .resolve_confined(req_path, false)
        .map_err(|e| format!("forbidden path outside workspace: {e}"))?;
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("open");
        if reveal_only {
            cmd.arg("-R");
        }
        let _ = cmd.arg("--").arg(&target).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let dir = if reveal_only {
            target.parent().unwrap_or(&target)
        } else {
            &target
        };
        let _ = Command::new("xdg-open").arg(dir).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        if reveal_only {
            let _ = Command::new("explorer")
                .arg(format!("/select,{}", target.display()))
                .spawn();
        } else {
            let _ = Command::new("cmd")
                .args(["/C", "start", "", &target.display().to_string()])
                .spawn();
        }
    }
    Ok(())
}

pub fn select_folder_via_native_dialog() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("osascript")
            .args([
                "-e",
                "POSIX path of (choose folder with prompt \"选择 VCoder 工作区文件夹\")",
            ])
            .output()
            .ok()?;
        if out.status.success() {
            let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !p.is_empty() {
                return Some(PathBuf::from(p));
            }
        }
        None
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

fn image_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}
