//! Tauri desktop host services: authenticated loopback bridge, local workspace/PTY
//! operations and an embedded Agent Cloud Runner. The GUI lifecycle lives in
//! `tauri_shell.rs`; the service library can also run headlessly.

pub mod pty_service;
pub mod workspace_ops;
pub mod connection_config;

use connection_config::{DesktopConnectionConfig, persist_connection};
use pty_service::{DesktopPtyBroker, PtyCreateRequest};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant};
use vcoder_fs::WorkspaceGuard;
use vcoder_protocol::RunnerMode;
use vcoder_runner::{RunnerConfig, RunnerEngine};
use workspace_ops::{
    cleanup_worktree, collect_desktop_workspace_state, collect_file_attribution,
    collect_multi_buffer_diffs, commit_workspace_changes, create_worktree_branch,
    list_workspace_dirs, list_workspace_files, now_ms, open_path_in_os, read_diff_for_viewer,
    read_file_for_viewer, select_folder_via_native_dialog, sync_worktree_to_main, DesktopFileNote,
    DesktopStateStore,
};

#[derive(Debug, Clone)]
pub struct DesktopShellConfig {
    /// Cloud `agent-cored` HTTP base URL (e.g. `http://127.0.0.1:8787`)
    pub cloud_http_url: String,
    /// Derived or explicit `ws(s)://.../ws/runner` endpoint for the embedded `vcoder-runner`
    pub runner_ws_url: String,
    /// Optional user/device JWT token
    pub auth_token: Option<String>,
    /// Unique desktop runner identifier (e.g. `desktop-macbook`)
    pub runner_id: String,
    /// Initial confined workspace root directory
    pub workspace_root: PathBuf,
    /// Start background Bot daemon immediately on launch
    pub bot_enabled_initially: bool,
    /// Optional path to compiled `@vcoder/desktop-webview` or `@vcoder/web-bot` dist directory
    pub web_dist_dir: Option<PathBuf>,
    /// Optional path to `desktop-config.json` for persistent projects & file notes
    pub state_config_file: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DesktopBotStatus {
    pub runner_id: String,
    pub workspace_root: String,
    pub bot_enabled: bool,
    pub connected_to_cloud: bool,
    pub active_executions: usize,
    pub cloud_ws_url: String,
}

pub fn derive_runner_ws_url(cloud_url: &str) -> String {
    let trimmed = cloud_url.trim().trim_end_matches('/');
    if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        if trimmed.ends_with("/ws/runner") {
            trimmed.to_string()
        } else {
            format!("{trimmed}/ws/runner")
        }
    } else if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}/ws/runner")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}/ws/runner")
    } else {
        format!("ws://{trimmed}/ws/runner")
    }
}

/// The workspace suffix is also validated by the cloud against a base device JWT.
fn workspace_runner_id(base: &str, canonical_root: &Path) -> anyhow::Result<String> {
    let root = canonical_root.to_str().ok_or_else(|| anyhow::anyhow!("workspace path must be valid UTF-8"))?;
    let digest = Sha256::digest(root.as_bytes());
    Ok(format!("{base}::workspace::{digest:x}"))
}

struct ActiveRunnerSlot {
    runner_id: String,
    workspace_root: PathBuf,
    guard: WorkspaceGuard,
    engine: RunnerEngine,
}

#[derive(Clone)]
struct RemoteConnection {
    config: DesktopConnectionConfig,
    runner_ws_url: String,
}

#[derive(Debug)]
pub struct ConnectionUpdateError {
    pub status_code: u16,
    pub message: String,
}

#[derive(Clone)]
struct PendingDesktopSso {
    nonce: String,
    server_url: String,
    expires_at: Instant,
}

#[derive(Clone)]
pub struct DesktopBotSupervisor {
    cfg: DesktopShellConfig,
    connection: Arc<RwLock<RemoteConnection>>,
    pending_sso: Arc<Mutex<Option<PendingDesktopSso>>>,
    local_api_token: Arc<String>,
    slot: Arc<RwLock<ActiveRunnerSlot>>,
    transition: Arc<Mutex<()>>,
    state_store: Arc<DesktopStateStore>,
    pty_broker: DesktopPtyBroker,
    bot_enabled: Arc<AtomicBool>,
    connected: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
}

impl DesktopBotSupervisor {
    pub fn new(cfg: DesktopShellConfig) -> anyhow::Result<Self> {
        let connection = if cfg.cloud_http_url.is_empty() {
            RemoteConnection { config: DesktopConnectionConfig::default(), runner_ws_url: String::new() }
        } else {
            RemoteConnection {
                config: DesktopConnectionConfig::validated(&cfg.cloud_http_url, cfg.auth_token.as_deref().unwrap_or_default())?,
                runner_ws_url: cfg.runner_ws_url.clone(),
            }
        };
        let guard = WorkspaceGuard::new(&cfg.workspace_root)?;
        let engine = RunnerEngine::new(&cfg.workspace_root)?;
        if !cfg.bot_enabled_initially { engine.stop(Duration::from_secs(5))?; }
        let canonical_ws = guard.root().to_path_buf();
        let effective_runner_id = workspace_runner_id(&cfg.runner_id, &canonical_ws)?;
        let state_store = Arc::new(DesktopStateStore::new(cfg.state_config_file.clone()));
        for (sid, bound) in state_store.session_worktrees_snapshot() {
            let _ = engine.bind_session_worktree(&sid, Path::new(&bound.path));
        }
        let bot_enabled = Arc::new(AtomicBool::new(cfg.bot_enabled_initially));
        let mut token_bytes = [0u8; 32];
        getrandom::fill(&mut token_bytes).map_err(|e| anyhow::anyhow!("cannot generate desktop capability: {e}"))?;
        let local_api_token = Arc::new(token_bytes.iter().map(|b| format!("{b:02x}")).collect());
        Ok(Self {
            cfg,
            connection: Arc::new(RwLock::new(connection)),
            pending_sso: Arc::new(Mutex::new(None)),
            local_api_token,
            slot: Arc::new(RwLock::new(ActiveRunnerSlot {
                runner_id: effective_runner_id,
                workspace_root: canonical_ws,
                guard,
                engine,
            })),
            state_store,
            transition: Arc::new(Mutex::new(())),
            pty_broker: DesktopPtyBroker::new(),
            bot_enabled,
            connected: Arc::new(AtomicBool::new(false)),
            shutdown: Arc::new(AtomicBool::new(false)),
        })
    }

    /// Capability is carried in the native launch URL fragment, never in a public HTTP response.
    pub fn bootstrap_url(&self, origin: &str) -> String {
        format!("{origin}/#desktop-token={}", self.local_api_token)
    }

    pub fn workspace_guard(&self) -> WorkspaceGuard {
        self.slot.read().unwrap().guard.clone()
    }

    pub fn state_store(&self) -> &DesktopStateStore {
        &self.state_store
    }

    pub fn pty_broker(&self) -> &DesktopPtyBroker {
        &self.pty_broker
    }

    pub fn status(&self) -> DesktopBotStatus {
        let guard = self.slot.read().unwrap();
        DesktopBotStatus {
            runner_id: guard.runner_id.clone(),
            workspace_root: guard.workspace_root.display().to_string(),
            bot_enabled: self.bot_enabled.load(Ordering::Relaxed),
            connected_to_cloud: self.connected.load(Ordering::Relaxed),
            active_executions: guard.engine.active_count(),
            cloud_ws_url: self.connection.read().unwrap().runner_ws_url.clone(),
        }
    }

    pub fn connection_config(&self) -> DesktopConnectionConfig {
        self.connection.read().unwrap().config.clone()
    }

    pub fn update_connection(&self, server_url: &str, auth_token: &str) -> Result<DesktopBotStatus, ConnectionUpdateError> {
        let error = |status_code, message: String| ConnectionUpdateError { status_code, message };
        let config = DesktopConnectionConfig::validated(server_url, auth_token)
            .map_err(|e| error(400, e.to_string()))?;
        let _transition = self.transition.lock().unwrap();
        if config == self.connection_config() {
            persist_connection(self.cfg.state_config_file.as_deref(), &config)
                .map_err(|e| error(500, e.to_string()))?;
            return Ok(self.status());
        }
        let (old_engine, root) = {
            let slot = self.slot.read().unwrap();
            (slot.engine.clone(), slot.workspace_root.clone())
        };
        let next_engine = RunnerEngine::new(root).map_err(|_| error(500, "Cannot prepare local runner".into()))?;
        for (sid, bound) in self.state_store.session_worktrees_snapshot() {
            let _ = next_engine.bind_session_worktree(&sid, Path::new(&bound.path));
        }
        if !self.bot_enabled.load(Ordering::Relaxed) {
            next_engine.stop(Duration::from_secs(5)).map_err(|_| error(500, "Cannot prepare paused runner".into()))?;
        }
        let stopped = old_engine.stop_if_idle_with(|| persist_connection(self.cfg.state_config_file.as_deref(), &config))
            .map_err(|e| error(500, e.to_string()))?;
        if !stopped {
            return Err(error(409, "Wait for running tasks to finish and close remote terminal sessions before changing the connection".into()));
        }
        self.connected.store(false, Ordering::Relaxed);
        *self.connection.write().unwrap() = RemoteConnection { runner_ws_url: config.runner_ws_url(), config };
        self.slot.write().unwrap().engine = next_engine;
        Ok(self.status())
    }

    /// Starts an RFC 8252 loopback SSO handoff protected by a short-lived single-use cryptographic nonce.
    pub fn begin_sso_handoff(&self, server_url: &str, local_origin: &str) -> Result<(String, String), ConnectionUpdateError> {
        let candidate = if server_url.trim().is_empty() {
            self.connection_config().server_url
        } else {
            server_url.trim().to_string()
        };
        let normalized = DesktopConnectionConfig::validated(&candidate, "")
            .map_err(|e| ConnectionUpdateError { status_code: 400, message: e.to_string() })?;
        let mut nonce_bytes = [0u8; 32];
        getrandom::fill(&mut nonce_bytes).map_err(|e| ConnectionUpdateError {
            status_code: 500,
            message: format!("cannot generate desktop SSO nonce: {e}"),
        })?;
        let nonce: String = nonce_bytes.iter().map(|b| format!("{b:02x}")).collect();
        *self.pending_sso.lock().unwrap() = Some(PendingDesktopSso {
            nonce: nonce.clone(),
            server_url: normalized.server_url.clone(),
            expires_at: Instant::now() + Duration::from_secs(300),
        });
        let callback_url = format!("{}/auth/desktop-callback/{nonce}", local_origin.trim_end_matches('/'));
        let encoded_origin: String = url::form_urlencoded::byte_serialize(callback_url.as_bytes()).collect();
        let login_url = format!("{}/auth/login?origin={encoded_origin}", normalized.server_url.trim_end_matches('/'));
        Ok((login_url, nonce))
    }

    /// Consumes a single-use desktop SSO nonce, saves `0600` credentials, and reconnects the embedded runner.
    pub fn complete_sso_handoff(&self, nonce: &str, auth_token: &str) -> Result<DesktopBotStatus, ConnectionUpdateError> {
        let trimmed_nonce = nonce.trim();
        let trimmed_token = auth_token.trim();
        if trimmed_token.is_empty() {
            return Err(ConnectionUpdateError { status_code: 400, message: "missing SSO auth token".into() });
        }
        let target_server_url = {
            let mut guard = self.pending_sso.lock().unwrap();
            let Some(pending) = guard.as_ref() else {
                return Err(ConnectionUpdateError { status_code: 403, message: "invalid or expired desktop SSO session".into() });
            };
            if Instant::now() > pending.expires_at {
                *guard = None;
                return Err(ConnectionUpdateError { status_code: 403, message: "desktop SSO session expired".into() });
            }
            let valid = pending.nonce.len() == trimmed_nonce.len()
                && pending
                    .nonce
                    .as_bytes()
                    .iter()
                    .zip(trimmed_nonce.as_bytes().iter())
                    .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                    == 0;
            if !valid {
                return Err(ConnectionUpdateError { status_code: 403, message: "invalid desktop SSO nonce".into() });
            }
            let url = pending.server_url.clone();
            *guard = None;
            url
        };
        self.update_connection(&target_server_url, trimmed_token)
    }

    pub fn set_bot_enabled(&self, enabled: bool) -> anyhow::Result<DesktopBotStatus> {
        let _transition = self.transition.lock().unwrap();
        let engine = self.slot.read().unwrap().engine.clone();
        if enabled {
            if self.bot_enabled.load(Ordering::Relaxed) { return Ok(self.status()); }
            engine.resume()?;
            self.bot_enabled.store(true, Ordering::Relaxed);
        } else {
            self.bot_enabled.store(false, Ordering::Relaxed);
            self.connected.store(false, Ordering::Relaxed);
            engine.stop(Duration::from_secs(5))?;
            self.connected.store(false, Ordering::Relaxed);
        }
        Ok(self.status())
    }

    pub fn switch_workspace(&self, new_workspace: impl Into<PathBuf>) -> anyhow::Result<DesktopBotStatus> {
        let candidate = new_workspace.into();
        let next_guard = WorkspaceGuard::new(&candidate)?;
        let next_engine = RunnerEngine::new(&candidate)?;
        for (sid, bound) in self.state_store.session_worktrees_snapshot() {
            let _ = next_engine.bind_session_worktree(&sid, Path::new(&bound.path));
        }
        let canonical = next_guard.root().to_path_buf();
        let next_runner_id = workspace_runner_id(&self.cfg.runner_id, &canonical)?;
        let _transition = self.transition.lock().unwrap();
        let was_enabled = self.bot_enabled.swap(false, Ordering::Relaxed);
        self.connected.store(false, Ordering::Relaxed);
        let old_engine = self.slot.read().unwrap().engine.clone();
        old_engine.stop(Duration::from_secs(5))?;
        if !was_enabled { next_engine.stop(Duration::from_secs(5))?; }
        {
            let mut slot = self.slot.write().unwrap();
            slot.runner_id = next_runner_id;
            slot.workspace_root = canonical;
            slot.guard = next_guard;
            slot.engine = next_engine;
        }
        self.bot_enabled.store(was_enabled, Ordering::Relaxed);
        Ok(self.status())
    }

    pub fn stop(&self) {
        self.shutdown.store(true, Ordering::Relaxed);
        self.bot_enabled.store(false, Ordering::Relaxed);
        self.connected.store(false, Ordering::Relaxed);
        let engine = self.slot.read().unwrap().engine.clone();
        let _ = engine.stop(Duration::from_secs(5));
        self.pty_broker.kill_all();
    }

    /// Spawns the background `vcoder-runner` daemon loop with automatic reconnect.
    /// Continues running cleanly even when UI windows are closed (Desktop Bot Mode).
    pub fn spawn_background_daemon(&self) -> thread::JoinHandle<()> {
        let sup = self.clone();
        thread::spawn(move || {
            let mut backoff_ms = 300u64;
            while !sup.shutdown.load(Ordering::Relaxed) {
                if !sup.bot_enabled.load(Ordering::Relaxed) || sup.connection_config().server_url.is_empty() {
                    sup.connected.store(false, Ordering::Relaxed);
                    thread::sleep(Duration::from_millis(250));
                    continue;
                }

                let (engine, ws_root, runner_id, connection) = {
                    let _transition = sup.transition.lock().unwrap();
                    if !sup.bot_enabled.load(Ordering::Relaxed) || sup.shutdown.load(Ordering::Relaxed) { continue; }
                    let g = sup.slot.read().unwrap();
                    (g.engine.clone(), g.workspace_root.clone(), g.runner_id.clone(), sup.connection.read().unwrap().clone())
                };
                let runner_cfg = RunnerConfig {
                    runner_id,
                    mode: RunnerMode::DesktopLocal,
                    workspace_root: ws_root,
                    auth_token: if connection.config.auth_token.is_empty() { None } else { Some(connection.config.auth_token) },
                };

                let session_res = engine.serve_websocket_session_with_status(&connection.runner_ws_url, &runner_cfg, &sup.connected);
                sup.connected.store(false, Ordering::Relaxed);

                if sup.shutdown.load(Ordering::Relaxed) {
                    break;
                }
                if session_res.is_ok() {
                    backoff_ms = 300;
                }
                thread::sleep(Duration::from_millis(backoff_ms));
                backoff_ms = (backoff_ms * 2).min(5_000);
            }
        })
    }
}

/// Public HTML only contains a bootstrap procedure; credentials require the launch capability.
pub fn inject_desktop_bootstrap(raw_html: &str) -> String {
    let snippet = r#"<script>window.__vcoderHost='desktop';
window.__VCODER_DESKTOP_BOOTSTRAP__=(async()=>{
 const hp=new URLSearchParams(location.hash.slice(1));
 const fromHash=hp.get('desktop-token');
 const token=fromHash||(typeof sessionStorage!=='undefined'?sessionStorage.getItem('vcoder.desktopToken'):null);
 if(!token)throw new Error('Open VCoder from its desktop application to authorize this window.');
 if(fromHash){
  try{sessionStorage.setItem('vcoder.desktopToken',fromHash);}catch{}
  hp.delete('desktop-token');
  const rem=hp.toString();
  try{history.replaceState(null,'',location.pathname+location.search+(rem?'#'+rem:''));}catch{}
 }
 const response=await fetch('/api/desktop/config',{headers:{'X-VCoder-Desktop-Token':token}});
 if(!response.ok)throw new Error('Desktop authorization failed. Reopen the VCoder application.');
 const config=await response.json();
 window.__VCODER_RUST_DESKTOP__=config;window.__VCODER_BOT_CONFIG__=config;
})();
window.__VCODER_DESKTOP_BOOTSTRAP__.catch(error=>{
 const show=()=>{document.body.textContent=error.message;};
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',show,{once:true});else show();
});</script>"#;
    if let Some(idx) = raw_html.find("</head>") {
        format!("{}{}{}", &raw_html[..idx], snippet, &raw_html[idx..])
    } else {
        format!("{snippet}\n{raw_html}")
    }
}

#[derive(Debug)]
pub struct HttpResponseData {
    pub status_code: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
}

/// Pure, deterministic HTTP request router for local Desktop IDE + PTY + Bot API + static bundle.
pub fn handle_desktop_http_request(
    method: &str,
    raw_path: &str,
    body: &[u8],
    supervisor: &DesktopBotSupervisor,
    local_api_origin: &str,
) -> HttpResponseData {
    let path = raw_path.split('?').next().unwrap_or("/");

    if method == "OPTIONS" {
        return HttpResponseData {
            status_code: 204,
            content_type: "text/plain; charset=utf-8",
            body: Vec::new(),
        };
    }

    match (method, path) {
        ("GET", "/api/desktop/config") => {
            let status = supervisor.status();
            let connection = supervisor.connection_config();
            json_ok(&json!({
                "serverUrl": connection.server_url,
                "authToken": connection.auth_token,
                "selectedRunnerId": status.runner_id,
                "workspaceRoot": status.workspace_root,
                "desktopMode": true,
                "localDesktopApiUrl": local_api_origin,
                "localDesktopApiToken": supervisor.local_api_token.as_str(),
            }))
        }
        ("POST", "/api/desktop/connection") => {
            let Ok(request) = serde_json::from_slice::<DesktopConnectionConfig>(body) else {
                return json_error(400, "invalid desktop connection payload");
            };
            match supervisor.update_connection(&request.server_url, &request.auth_token) {
                Ok(status) => {
                    let connection = supervisor.connection_config();
                    json_ok(&json!({ "serverUrl": connection.server_url, "authToken": connection.auth_token, "status": status }))
                }
                Err(error) => json_error(error.status_code, &error.message),
            }
        }
        ("POST", "/api/desktop/sso/start") => {
            #[derive(Deserialize, Default)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                #[serde(default)]
                server_url: String,
            }
            let req = serde_json::from_slice::<Req>(body).unwrap_or_default();
            match supervisor.begin_sso_handoff(&req.server_url, local_api_origin) {
                Ok((login_url, nonce)) => json_ok(&json!({ "loginUrl": login_url, "nonce": nonce })),
                Err(error) => json_error(error.status_code, &error.message),
            }
        }
        ("POST", "/auth/desktop-complete") => {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Req {
                nonce: String,
                auth_token: String,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid desktop SSO completion payload");
            };
            match supervisor.complete_sso_handoff(&req.nonce, &req.auth_token) {
                Ok(status) => json_ok(&json!({ "ok": true, "status": status })),
                Err(error) => json_error(error.status_code, &error.message),
            }
        }
        ("GET", p) if p.starts_with("/auth/desktop-callback/") => {
            let nonce = p.trim_start_matches("/auth/desktop-callback/").trim_matches('/');
            if nonce.len() < 32 || nonce.len() > 128 || !nonce.chars().all(|c| c.is_ascii_hexdigit()) {
                return json_error(400, "invalid desktop SSO callback nonce");
            }
            HttpResponseData {
                status_code: 200,
                content_type: "text/html; charset=utf-8",
                body: render_desktop_sso_callback_html(nonce).into_bytes(),
            }
        }
        // ── Bot Daemon & Workspace Switching ─────────────────────────────────
        ("GET", "/api/desktop/status") => json_ok(&supervisor.status()),
        ("POST", "/api/desktop/toggle-bot") => {
            #[derive(Deserialize)]
            struct Req {
                enabled: bool,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid toggle-bot payload");
            };
            match supervisor.set_bot_enabled(req.enabled) {
                Ok(status) => json_ok(&status),
                Err(error) => json_error(409, &error.to_string()),
            }
        }
        ("POST", "/api/desktop/switch-workspace") => {
            #[derive(Deserialize)]
            struct Req {
                workspace_root: String,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid switch-workspace payload");
            };
            match supervisor.switch_workspace(req.workspace_root) {
                Ok(st) => {
                    let ws_state = collect_desktop_workspace_state(
                        &supervisor.workspace_guard(),
                        supervisor.state_store(),
                    );
                    json_ok(&json!({ "status": st, "workspaceState": ws_state }))
                }
                Err(e) => json_error(400, &e.to_string()),
            }
        }
        ("POST", "/api/desktop/select-workspace") => {
            if let Some(chosen) = select_folder_via_native_dialog() {
                match supervisor.switch_workspace(chosen) {
                    Ok(st) => {
                        let ws_state = collect_desktop_workspace_state(
                            &supervisor.workspace_guard(),
                            supervisor.state_store(),
                        );
                        json_ok(&json!({ "selected": true, "status": st, "workspaceState": ws_state }))
                    }
                    Err(e) => json_error(400, &e.to_string()),
                }
            } else {
                json_ok(&json!({ "selected": false }))
            }
        }

        // ── 3-Column Desktop Workbench State, Files, Diffs, Blame & Notes ────
        ("GET", "/api/desktop/workspace-state") => {
            let state = collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            );
            json_ok(&state)
        }
        ("GET", "/api/desktop/workspace-files") => {
            let guard = supervisor.workspace_guard();
            let files = list_workspace_files(&guard, 5_000);
            let dirs = list_workspace_dirs(&guard, 2_000);
            json_ok(&json!({ "files": files, "dirs": dirs }))
        }
        ("POST", "/api/desktop/remove-recent-project") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                supervisor.state_store().remove_recent_project(&req.path);
            }
            json_ok(&collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            ))
        }
        ("POST", "/api/desktop/viewer/file") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
                #[serde(default)]
                line_range: Option<[usize; 2]>,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid viewer/file request");
            };
            json_ok(&read_file_for_viewer(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
                &req.path,
                req.line_range,
            ))
        }
        ("POST", "/api/desktop/viewer/diff") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
                #[serde(default)]
                baseline: Option<String>,
                #[serde(default)]
                diff: Option<String>,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid viewer/diff request");
            };
            json_ok(&read_diff_for_viewer(
                &supervisor.workspace_guard(),
                &req.path,
                req.baseline.as_deref(),
                req.diff.as_deref(),
            ))
        }
        ("POST", "/api/desktop/multi-buffer-diffs") => {
            #[derive(Deserialize)]
            struct Req {
                #[serde(default)]
                baseline: Option<String>,
                #[serde(default)]
                paths: Option<Vec<String>>,
            }
            let req: Req = serde_json::from_slice(body).unwrap_or(Req {
                baseline: None,
                paths: None,
            });
            json_ok(&collect_multi_buffer_diffs(
                &supervisor.workspace_guard(),
                req.baseline.as_deref().unwrap_or("head"),
                req.paths.as_deref(),
            ))
        }
        ("POST", "/api/desktop/file-attribution") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "missing path");
            };
            json_ok(&collect_file_attribution(&supervisor.workspace_guard(), &req.path))
        }
        ("POST", "/api/desktop/notes/add") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
                line_range: [usize; 2],
                text: String,
                #[serde(default)]
                kind: Option<String>,
                #[serde(default)]
                session_id: Option<String>,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid note");
            };
            let guard = supervisor.workspace_guard();
            let note = DesktopFileNote {
                id: format!("note_{}", now_ms()),
                repo_root: guard.root().display().to_string(),
                path: req.path,
                line_range: req.line_range,
                kind: req.kind.unwrap_or_else(|| "comment".into()),
                text: req.text,
                author: "user".into(),
                session_id: req.session_id,
                created_at: now_ms(),
            };
            supervisor.state_store().add_file_note(note);
            json_ok(&collect_desktop_workspace_state(&guard, supervisor.state_store()))
        }
        ("POST", "/api/desktop/notes/remove") => {
            #[derive(Deserialize)]
            struct Req {
                note_id: String,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                supervisor.state_store().remove_file_note(&req.note_id);
            }
            json_ok(&collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            ))
        }
        ("POST", "/api/desktop/thread-archive") => {
            #[derive(Deserialize)]
            struct Req {
                session_id: String,
                archived: bool,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                supervisor
                    .state_store()
                    .set_thread_archived(&req.session_id, req.archived);
            }
            json_ok(&collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            ))
        }

        // ── Git & Worktree Operations ────────────────────────────────────────
        ("POST", "/api/desktop/git/commit") => {
            #[derive(Deserialize)]
            struct Req {
                message: String,
                #[serde(default)]
                cwd: Option<String>,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid commit request");
            };
            let guard = supervisor.workspace_guard();
            let res = commit_workspace_changes(
                &guard,
                supervisor.state_store(),
                &req.message,
                req.cwd.as_deref(),
            );
            let ws_state = collect_desktop_workspace_state(&guard, supervisor.state_store());
            match res {
                Ok(()) => json_ok(&json!({ "ok": true, "workspaceState": ws_state })),
                Err(e) => json_ok(&json!({ "ok": false, "error": e, "workspaceState": ws_state })),
            }
        }
        ("POST", "/api/desktop/git/discard") => {
            let message = "Thread-scoped discard is not supported by the Rust desktop host. No files were changed; review and revert the intended files manually.";
            supervisor.state_store().set_action_result("discardChanges", false, message);
            json_error(501, message)
        }
        ("POST", "/api/desktop/worktree/create") => {
            #[derive(Deserialize)]
            struct Req {
                expected_runner_id: String,
                #[serde(default)]
                name: Option<String>,
                #[serde(default)]
                session_id: Option<String>,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "worktree creation requires an expected_runner_id");
            };
            // Hold the same lock as switch_workspace until both the filesystem and
            // session mapping are committed to the expected workspace.
            let _transition = supervisor.transition.lock().unwrap();
            let guard = {
                let slot = supervisor.slot.read().unwrap();
                if req.expected_runner_id != slot.runner_id {
                    return json_error(409, "workspace changed before worktree creation");
                }
                slot.guard.clone()
            };
            match create_worktree_branch(&guard, supervisor.state_store(), req.name.as_deref()) {
                Ok((wt_path, branch)) => {
                    if let Some(sid) = req.session_id.as_deref() {
                        supervisor.state_store().attach_worktree(sid, &wt_path, &branch);
                        let engine = supervisor.slot.read().unwrap().engine.clone();
                        let _ = engine.bind_session_worktree(sid, Path::new(&wt_path));
                    }
                    let ws_state = collect_desktop_workspace_state(&guard, supervisor.state_store());
                    json_ok(&json!({
                        "ok": true,
                        "path": wt_path,
                        "branch": branch,
                        "workspaceState": ws_state,
                    }))
                }
                Err(e) => json_error(400, &e),
            }
        }
        ("POST", "/api/desktop/worktree/cleanup") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
                #[serde(default)]
                force: bool,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid cleanup request");
            };
            let _transition = supervisor.transition.lock().unwrap();
            let guard = supervisor.workspace_guard();
            let engine = supervisor.slot.read().unwrap().engine.clone();
            let cleaned_canon = guard.resolve_confined(&req.path, false).ok();
            if cleanup_worktree(&guard, supervisor.state_store(), &req.path, req.force).is_ok() {
                for (sid, bound) in supervisor.state_store().session_worktrees_snapshot() {
                    let matches_canon = cleaned_canon
                        .as_ref()
                        .is_some_and(|canon| Path::new(&bound.path) == canon.as_path());
                    if matches_canon || bound.path == req.path {
                        supervisor.state_store().detach_worktree(&sid);
                        engine.unbind_session_worktree(&sid);
                    }
                }
            }
            json_ok(&collect_desktop_workspace_state(&guard, supervisor.state_store()))
        }
        ("POST", "/api/desktop/worktree/sync") => {
            #[derive(Deserialize)]
            struct Req {
                #[serde(default)]
                branch: Option<String>,
            }
            let req: Req = serde_json::from_slice(body).unwrap_or(Req { branch: None });
            let guard = supervisor.workspace_guard();
            let _ = sync_worktree_to_main(&guard, supervisor.state_store(), req.branch.as_deref());
            json_ok(&collect_desktop_workspace_state(&guard, supervisor.state_store()))
        }
        ("POST", "/api/desktop/worktree/attach") => {
            #[derive(Deserialize)]
            struct Req {
                session_id: String,
                worktree_path: String,
                #[serde(default)]
                branch: Option<String>,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                let engine = supervisor.slot.read().unwrap().engine.clone();
                if engine.bind_session_worktree(&req.session_id, Path::new(&req.worktree_path)).is_ok() {
                    supervisor.state_store().attach_worktree(
                        &req.session_id,
                        &req.worktree_path,
                        req.branch.as_deref().unwrap_or("worktree"),
                    );
                }
            }
            json_ok(&collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            ))
        }
        ("POST", "/api/desktop/worktree/detach") => {
            #[derive(Deserialize)]
            struct Req {
                session_id: String,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                supervisor.state_store().detach_worktree(&req.session_id);
                let engine = supervisor.slot.read().unwrap().engine.clone();
                engine.unbind_session_worktree(&req.session_id);
            }
            json_ok(&collect_desktop_workspace_state(
                &supervisor.workspace_guard(),
                supervisor.state_store(),
            ))
        }
        ("POST", "/api/desktop/os/open") => {
            #[derive(Deserialize)]
            struct Req {
                path: String,
                #[serde(default)]
                reveal: bool,
            }
            let Ok(req) = serde_json::from_slice::<Req>(body) else {
                return json_error(400, "invalid open request");
            };
            match open_path_in_os(&supervisor.workspace_guard(), &req.path, req.reveal) {
                Ok(()) => json_ok(&json!({ "ok": true })),
                Err(e) => json_error(403, &e),
            }
        }

        // ── Native `portable-pty` Terminal Sessions (`window.vcoderDesktop.pty`) ─
        ("POST", "/api/desktop/pty/create") => {
            let req: PtyCreateRequest = serde_json::from_slice(body).unwrap_or(PtyCreateRequest {
                shell: String::new(),
                args: Vec::new(),
                cwd: None,
                env: HashMap::new(),
            });
            let res = supervisor
                .pty_broker()
                .create(req, &supervisor.workspace_guard());
            json_ok(&res)
        }
        ("POST", "/api/desktop/pty/write") => {
            #[derive(Deserialize)]
            struct Req {
                id: String,
                data: String,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                let _ = supervisor.pty_broker().write(&req.id, &req.data);
            }
            json_ok(&json!({ "ok": true }))
        }
        ("POST", "/api/desktop/pty/resize") => {
            #[derive(Deserialize)]
            struct Req {
                id: String,
                cols: u16,
                rows: u16,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                let _ = supervisor.pty_broker().resize(&req.id, req.cols, req.rows);
            }
            json_ok(&json!({ "ok": true }))
        }
        ("POST", "/api/desktop/pty/kill") => {
            #[derive(Deserialize)]
            struct Req {
                id: String,
            }
            if let Ok(req) = serde_json::from_slice::<Req>(body) {
                supervisor.pty_broker().kill(&req.id);
            }
            json_ok(&json!({ "ok": true }))
        }
        ("POST", "/api/desktop/pty/poll") => {
            #[derive(Deserialize)]
            struct Req {
                cursors: HashMap<String, usize>,
            }
            let req: Req = serde_json::from_slice(body).unwrap_or(Req {
                cursors: HashMap::new(),
            });
            let items = supervisor.pty_broker().poll(&req.cursors);
            json_ok(&json!({ "items": items }))
        }

        // ── Static Desktop Workbench / Web Bot Assets ────────────────────────
        ("GET", _) => serve_ui_asset(path, supervisor),
        _ => json_error(405, "method not allowed"),
    }
}

fn serve_ui_asset(path: &str, supervisor: &DesktopBotSupervisor) -> HttpResponseData {
    if let Some(dist_dir) = &supervisor.cfg.web_dist_dir {
        if let Some(rel) = sanitize_relative_asset_path(path) {
            let candidate = dist_dir.join(&rel);
            if candidate.is_file() {
                if candidate.file_name().and_then(|s| s.to_str()) == Some("index.html") {
                    if let Ok(raw_html) = std::fs::read_to_string(&candidate) {
                        return HttpResponseData {
                            status_code: 200,
                            content_type: "text/html; charset=utf-8",
                            body: inject_desktop_bootstrap(&raw_html).into_bytes(),
                        };
                    }
                } else if let Ok(bytes) = std::fs::read(&candidate) {
                    return HttpResponseData {
                        status_code: 200,
                        content_type: mime_for_path(&candidate),
                        body: bytes,
                    };
                }
            }
        } else {
            return json_error(403, "forbidden path traversal");
        }

        let index_file = dist_dir.join("index.html");
        if let Ok(raw_html) = std::fs::read_to_string(&index_file) {
            return HttpResponseData {
                status_code: 200,
                content_type: "text/html; charset=utf-8",
                body: inject_desktop_bootstrap(&raw_html).into_bytes(),
            };
        }
    }

    let fallback_html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>VBot Desktop</title></head><body><h2>VBot Native Rust Desktop</h2><p>Build the desktop webview to load the workbench.</p></body></html>";
    HttpResponseData {
        status_code: 200,
        content_type: "text/html; charset=utf-8",
        body: inject_desktop_bootstrap(fallback_html).into_bytes(),
    }
}

fn render_desktop_sso_callback_html(nonce: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>VBot 桌面端登录同步</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1115; color: #e5e7eb; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }}
    .card {{ max-width: 420px; background: #181b22; border: 1px solid #2b303c; border-radius: 14px; padding: 24px 28px; box-shadow: 0 12px 32px rgba(0,0,0,0.35); }}
    h2 {{ margin: 0 0 8px; font-size: 18px; }}
    p {{ margin: 0; font-size: 13px; line-height: 1.6; color: #9ca3af; }}
    .err {{ color: #f87171; }}
  </style>
</head>
<body>
  <div class="card">
    <h2 id="title">正在同步 VBot 桌面端登录态…</h2>
    <p id="desc">正在将访问凭据安全写入本机并唤醒本地执行器，请稍候。</p>
  </div>
  <script>
  (async () => {{
    const hp = new URLSearchParams(location.hash.slice(1));
    const authToken = hp.get('vcoder_jwt') || '';
    try {{ history.replaceState(null, '', location.pathname); }} catch {{}}
    const title = document.getElementById('title');
    const desc = document.getElementById('desc');
    if (!authToken) {{
      title.textContent = '未检测到登录令牌';
      desc.textContent = '请返回 VBot 桌面工作台重新发起登录。';
      desc.className = 'err';
      return;
    }}
    try {{
      const res = await fetch('/auth/desktop-complete', {{
        method: 'POST',
        headers: {{ 'Content-Type': 'application/json' }},
        body: JSON.stringify({{ nonce: '{nonce}', authToken }})
      }});
      const data = await res.json().catch(() => ({{}}));
      if (!res.ok) {{
        throw new Error(data.error || ('HTTP ' + res.status));
      }}
      if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('vcoder.desktopToken')) {{
        location.replace('/');
        return;
      }}
      title.textContent = '✅ 登录成功，已连接本机执行器';
      desc.textContent = 'VBot 桌面窗口与内嵌 vcoder-runner 已自动同步凭据，现在可以关闭此浏览器标签页返回桌面应用。';
      setTimeout(() => {{ try {{ window.close(); }} catch {{}} }}, 600);
    }} catch (err) {{
      title.textContent = '同步桌面凭据失败';
      desc.textContent = err && err.message ? err.message : String(err);
      desc.className = 'err';
    }}
  }})();
  </script>
</body>
</html>"#
    )
}

fn sanitize_relative_asset_path(url_path: &str) -> Option<PathBuf> {
    let trimmed = url_path.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some(PathBuf::from("index.html"));
    }
    let p = Path::new(trimmed);
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(clean)
}

fn mime_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn json_ok<T: Serialize>(val: &T) -> HttpResponseData {
    HttpResponseData {
        status_code: 200,
        content_type: "application/json",
        body: serde_json::to_vec(val).unwrap_or_default(),
    }
}

fn json_error(status_code: u16, msg: &str) -> HttpResponseData {
    HttpResponseData {
        status_code,
        content_type: "application/json",
        body: serde_json::to_vec(&json!({ "error": msg })).unwrap_or_default(),
    }
}

pub fn serve_local_desktop_http(
    listener: TcpListener,
    supervisor: DesktopBotSupervisor,
) -> anyhow::Result<()> {
    let local_addr = listener.local_addr()?;
    anyhow::ensure!(local_addr.ip().is_loopback(), "Desktop API must bind to a loopback address");
    let origin = format!("http://{local_addr}");
    for incoming in listener.incoming() {
        let Ok(stream) = incoming else { continue };
        let sup = supervisor.clone();
        let orig = origin.clone();
        thread::spawn(move || {
            let _ = handle_tcp_connection(stream, &sup, &orig);
        });
    }
    Ok(())
}

fn handle_tcp_connection(
    mut stream: TcpStream,
    supervisor: &DesktopBotSupervisor,
    origin: &str,
) -> anyhow::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1];

    let mut content_len = 0usize;
    let mut headers = HashMap::new();
    let mut duplicate_header = false;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            if headers.insert(key.clone(), v.trim().to_string()).is_some() {
                duplicate_header = true;
            }
            if key == "content-length" {
                content_len = v.trim().parse::<usize>().unwrap_or(0).min(4 * 1024 * 1024);
            }
        }
    }

    let mut body = vec![0u8; content_len];
    if content_len > 0 {
        reader.read_exact(&mut body)?;
    }

    let path_only = path.split('?').next().unwrap_or(path);
    let is_sso_callback_nav = method == "GET" && path_only.starts_with("/auth/desktop-callback/");
    let expected_host = origin.strip_prefix("http://").unwrap_or("");
    let allowed_origin = headers.get("origin").map(|value| value == origin).unwrap_or(true);
    let resp = if duplicate_header {
        json_error(400, "duplicate HTTP header")
    } else if headers.get("host").map(String::as_str) != Some(expected_host)
        || !allowed_origin
        || (!is_sso_callback_nav && headers.get("sec-fetch-site").map(String::as_str) == Some("cross-site")) {
        json_error(403, "untrusted desktop request origin")
    } else if path_only.starts_with("/api/")
        && headers.get("x-vcoder-desktop-token").map(String::as_str) != Some(supervisor.local_api_token.as_str()) {
        json_error(401, "desktop capability required")
    } else {
        handle_desktop_http_request(method, path, &body, supervisor, origin)
    };
    let status_text = match resp.status_code {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        409 => "Conflict",
        501 => "Not Implemented",
        403 => "Forbidden",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    write!(
        stream,
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: frame-ancestors 'none'\r\nConnection: close\r\n\r\n",
        resp.status_code,
        status_text,
        resp.content_type,
        resp.body.len()
    )?;
    stream.write_all(&resp.body)?;
    stream.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::process::Command;
    use tempfile::TempDir;

    #[test]
    fn derives_runner_ws_urls_cleanly() {
        assert_eq!(
            derive_runner_ws_url("http://127.0.0.1:8787/"),
            "ws://127.0.0.1:8787/ws/runner"
        );
        assert_eq!(
            derive_runner_ws_url("https://vbot.example.com"),
            "wss://vbot.example.com/ws/runner"
        );
    }

    #[test]
    fn desktop_ide_workspace_git_viewer_notes_and_pty_endpoints_work_end_to_end() {
        let ws = TempDir::new().unwrap();
        let dist = TempDir::new().unwrap();
        let cfg_dir = TempDir::new().unwrap();

        // Initialize a real local git repository inside TempDir
        Command::new("git").arg("init").current_dir(ws.path()).output().unwrap();
        Command::new("git")
            .args(["config", "user.email", "dev@example.com"])
            .current_dir(ws.path())
            .output()
            .unwrap();
        Command::new("git")
            .args(["config", "user.name", "VBot Dev"])
            .current_dir(ws.path())
            .output()
            .unwrap();
        std::fs::write(ws.path().join("hello.rs"), "fn main() {\n    println!(\"v1\");\n}\n").unwrap();
        Command::new("git").args(["add", "."]).current_dir(ws.path()).output().unwrap();
        Command::new("git")
            .args(["commit", "-m", "initial"])
            .current_dir(ws.path())
            .output()
            .unwrap();

        // Modify file so git diff & multi-buffer diffs have real changes
        std::fs::write(ws.path().join("hello.rs"), "fn main() {\n    println!(\"v2\");\n}\n").unwrap();

        std::fs::write(
            dist.path().join("index.html"),
            "<!doctype html><html><head><title>Desktop</title></head><body><div id=\"root\"></div></body></html>",
        )
        .unwrap();

        let sup = DesktopBotSupervisor::new(DesktopShellConfig {
            cloud_http_url: "http://127.0.0.1:8787".into(),
            runner_ws_url: "ws://127.0.0.1:8787/ws/runner".into(),
            auth_token: Some("org_acme:user_alice".into()),
            runner_id: "desktop-macbook-alice".into(),
            workspace_root: ws.path().to_path_buf(),
            bot_enabled_initially: true,
            web_dist_dir: Some(dist.path().to_path_buf()),
            state_config_file: Some(cfg_dir.path().join("desktop-config.json")),
        })
        .unwrap();

        // 1. Verify DesktopWorkspaceState reports git repo + modified file + recent projects
        let ws_resp = handle_desktop_http_request(
            "GET",
            "/api/desktop/workspace-state",
            &[],
            &sup,
            "http://127.0.0.1:19527",
        );
        assert_eq!(ws_resp.status_code, 200);
        let ws_val: Value = serde_json::from_slice(&ws_resp.body).unwrap();
        assert_eq!(ws_val["isGitRepo"], true);
        assert_eq!(ws_val["gitChanges"][0]["path"], "hello.rs");

        // 2. Verify File Note persistence & File Viewer reading
        let _ = handle_desktop_http_request(
            "POST",
            "/api/desktop/notes/add",
            br#"{"path":"hello.rs","line_range":[1,2],"text":"Check greeting","kind":"todo"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let file_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/viewer/file",
            br#"{"path":"hello.rs"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let file_val: Value = serde_json::from_slice(&file_resp.body).unwrap();
        assert_eq!(file_val["mode"], "file");
        assert!(file_val["content"].as_str().unwrap().contains("println!(\"v2\")"));
        assert_eq!(file_val["notes"][0]["text"], "Check greeting");

        // 3. Verify Multi-Buffer Diffs & Git Blame Attribution
        let mb_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/multi-buffer-diffs",
            br#"{"baseline":"head"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let mb_val: Value = serde_json::from_slice(&mb_resp.body).unwrap();
        assert_eq!(mb_val["files"][0]["path"], "hello.rs");
        assert_eq!(mb_val["files"][0]["linesAdded"], 1);

        let attr_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/file-attribution",
            br#"{"path":"hello.rs"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let attr_val: Value = serde_json::from_slice(&attr_resp.body).unwrap();
        assert!(!attr_val["attributions"].as_array().unwrap().is_empty());

        // 4. Verify Git Commit clears working tree changes
        let commit_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/git/commit",
            br#"{"message":"feat: update greeting to v2"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let commit_val: Value = serde_json::from_slice(&commit_resp.body).unwrap();
        assert_eq!(commit_val["ok"], true);
        assert!(commit_val["workspaceState"]["gitChanges"].as_array().unwrap().is_empty());

        // 5. Verify Interactive Terminal (`pty/create` -> `pty/poll`)
        let pty_create = handle_desktop_http_request(
            "POST",
            "/api/desktop/pty/create",
            br#"{"shell":"/bin/sh","args":["-c","printf 'VCODER_PTY_READY'"]}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        let pty_info: Value = serde_json::from_slice(&pty_create.body).unwrap();
        let term_id = pty_info["id"].as_str().unwrap();
        assert!(!term_id.is_empty());

        let mut collected = String::new();
        for _ in 0..25 {
            thread::sleep(Duration::from_millis(20));
            let poll_req = serde_json::to_vec(&json!({ "cursors": { term_id: 0 } })).unwrap();
            let poll_resp = handle_desktop_http_request(
                "POST",
                "/api/desktop/pty/poll",
                &poll_req,
                &sup,
                "http://127.0.0.1:19527",
            );
            let poll_val: Value = serde_json::from_slice(&poll_resp.body).unwrap();
            if let Some(s) = poll_val["items"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|i| i["data"].as_str())
            {
                collected = s.to_string();
                if collected.contains("VCODER_PTY_READY") {
                    break;
                }
            }
        }
        assert!(collected.contains("VCODER_PTY_READY"), "got {collected:?}");

        // 6. Verify HTML injection includes `__VCODER_RUST_DESKTOP__` and `__vcoderHost='desktop'`
        let html_resp = handle_desktop_http_request("GET", "/", &[], &sup, "http://127.0.0.1:19527");
        let html = String::from_utf8(html_resp.body).unwrap();
        assert!(html.contains("window.__VCODER_DESKTOP_BOOTSTRAP__="));
        assert!(!html.contains("org_acme:user_alice"));
        assert!(!html.contains(sup.local_api_token.as_str()));
        assert!(html.contains("window.__vcoderHost='desktop'"));
    }

    pub(super) fn regression_supervisor(workspace: &Path, ws_url: &str) -> DesktopBotSupervisor {
        DesktopBotSupervisor::new(DesktopShellConfig {
            cloud_http_url: "http://127.0.0.1:8787".into(),
            runner_ws_url: ws_url.into(),
            auth_token: None,
            runner_id: "regression-runner".into(),
            workspace_root: workspace.to_path_buf(),
            bot_enabled_initially: true,
            web_dist_dir: None,
            state_config_file: None,
        }).unwrap()
    }

    #[test]
    fn thread_discard_preserves_unrelated_workspace_changes() {
        let ws = TempDir::new().unwrap();
        for args in [vec!["init", "-q"], vec!["config", "user.email", "test@example.invalid"], vec!["config", "user.name", "Test"]] {
            assert!(Command::new("git").args(args).current_dir(ws.path()).status().unwrap().success());
        }
        let tracked = ws.path().join("user.txt");
        let untracked = ws.path().join("user-note.txt");
        std::fs::write(&tracked, "baseline").unwrap();
        assert!(Command::new("git").args(["add", "."]).current_dir(ws.path()).status().unwrap().success());
        assert!(Command::new("git").args(["commit", "-qm", "baseline"]).current_dir(ws.path()).status().unwrap().success());
        std::fs::write(&tracked, "user edit").unwrap();
        std::fs::write(&untracked, "user note").unwrap();
        let sup = regression_supervisor(ws.path(), "ws://127.0.0.1:1/ws/runner");
        let response = handle_desktop_http_request("POST", "/api/desktop/git/discard", br#"{"session_id":"a"}"#, &sup, "http://127.0.0.1:19527");
        assert_eq!(std::fs::read_to_string(&tracked).unwrap(), "user edit");
        assert_eq!(std::fs::read_to_string(&untracked).unwrap(), "user note");
        assert_eq!(response.status_code, 501);
        let state = collect_desktop_workspace_state(&sup.workspace_guard(), sup.state_store());
        assert_eq!(state["lastActionResult"]["action"], "discardChanges");
        assert_eq!(state["lastActionResult"]["ok"], false);
    }

    #[test]
    fn worktree_create_and_detach_rebind_runner_session_guard() {
        let ws = TempDir::new().unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.email", "test@example.invalid"],
            vec!["config", "user.name", "Test"],
        ] {
            assert!(Command::new("git").args(args).current_dir(ws.path()).status().unwrap().success());
        }
        std::fs::write(ws.path().join("README.md"), "main root\n").unwrap();
        assert!(Command::new("git").args(["add", "."]).current_dir(ws.path()).status().unwrap().success());
        assert!(Command::new("git").args(["commit", "-qm", "init"]).current_dir(ws.path()).status().unwrap().success());

        let sup = regression_supervisor(ws.path(), "ws://127.0.0.1:1/ws/runner");
        let create_body = serde_json::to_vec(&json!({
            "session_id": "sess_wt",
            "name": "feat-isolated",
            "expected_runner_id": sup.status().runner_id,
        }))
        .unwrap();
        let create_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/worktree/create",
            &create_body,
            &sup,
            "http://127.0.0.1:19527",
        );
        assert_eq!(create_resp.status_code, 200);
        let created: Value = serde_json::from_slice(&create_resp.body).unwrap();
        let wt_path = PathBuf::from(created["path"].as_str().unwrap());
        assert!(wt_path.exists());

        let engine = sup.slot.read().unwrap().engine.clone();
        let write_in_wt = engine.execute_tool(
            vcoder_protocol::ToolExecuteParams {
                execution_id: "exec_wt_1".into(),
                idempotency_key: String::new(),
                session_id: "sess_wt".into(),
                turn_id: "turn_wt_1".into(),
                tool_name: "fs.write".into(),
                arguments: json!({"file_path": "isolated.txt", "content": "in worktree\n"}),
                timeout_ms: 5000,
                sandbox_policy: vcoder_protocol::SandboxPolicy::default(),
            },
            |_| {},
        );
        assert_eq!(write_in_wt.status, vcoder_protocol::ToolStatus::Ok);
        assert_eq!(std::fs::read_to_string(wt_path.join("isolated.txt")).unwrap(), "in worktree\n");
        assert!(!ws.path().join("isolated.txt").exists(), "worktree session must not mutate main checkout");

        // Attempting non-forced cleanup on a dirty worktree MUST fail and MUST keep `sess_wt`
        // bound to `wt_path` so subsequent writes do not leak back into the main checkout.
        let failed_cleanup_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/worktree/cleanup",
            &serde_json::to_vec(&json!({ "path": wt_path.display().to_string(), "force": false })).unwrap(),
            &sup,
            "http://127.0.0.1:19527",
        );
        assert_eq!(failed_cleanup_resp.status_code, 200);
        let failed_cleanup_state: Value = serde_json::from_slice(&failed_cleanup_resp.body).unwrap();
        assert_eq!(failed_cleanup_state["lastActionResult"]["action"], "cleanupWorktree");
        assert_eq!(failed_cleanup_state["lastActionResult"]["ok"], false);
        assert!(wt_path.exists(), "dirty worktree must remain on disk when force=false");
        assert_eq!(
            failed_cleanup_state["sessionWorktrees"]["sess_wt"]["path"].as_str().unwrap(),
            wt_path.display().to_string()
        );

        let write_after_failed_cleanup = engine.execute_tool(
            vcoder_protocol::ToolExecuteParams {
                execution_id: "exec_wt_still_bound".into(),
                idempotency_key: String::new(),
                session_id: "sess_wt".into(),
                turn_id: "turn_wt_1b".into(),
                tool_name: "fs.write".into(),
                arguments: json!({"file_path": "still_in_worktree.txt", "content": "kept in wt\n"}),
                timeout_ms: 5000,
                sandbox_policy: vcoder_protocol::SandboxPolicy::default(),
            },
            |_| {},
        );
        assert_eq!(write_after_failed_cleanup.status, vcoder_protocol::ToolStatus::Ok);
        assert_eq!(std::fs::read_to_string(wt_path.join("still_in_worktree.txt")).unwrap(), "kept in wt\n");
        assert!(!ws.path().join("still_in_worktree.txt").exists(), "failed worktree cleanup must not unbind session back to main checkout");

        let detach_resp = handle_desktop_http_request(
            "POST",
            "/api/desktop/worktree/detach",
            br#"{"session_id":"sess_wt"}"#,
            &sup,
            "http://127.0.0.1:19527",
        );
        assert_eq!(detach_resp.status_code, 200);

        let write_in_main = engine.execute_tool(
            vcoder_protocol::ToolExecuteParams {
                execution_id: "exec_wt_2".into(),
                idempotency_key: String::new(),
                session_id: "sess_wt".into(),
                turn_id: "turn_wt_2".into(),
                tool_name: "fs.write".into(),
                arguments: json!({"file_path": "main_after_detach.txt", "content": "in main\n"}),
                timeout_ms: 5000,
                sandbox_policy: vcoder_protocol::SandboxPolicy::default(),
            },
            |_| {},
        );
        assert_eq!(write_in_main.status, vcoder_protocol::ToolStatus::Ok);
        assert_eq!(std::fs::read_to_string(ws.path().join("main_after_detach.txt")).unwrap(), "in main\n");

        // Verify local desktop endpoints strictly confine paths and reject flag injection:
        let outside = TempDir::new().unwrap();
        let outside_str = outside.path().display().to_string();

        let escape_open = handle_desktop_http_request(
            "POST",
            "/api/desktop/os/open",
            &serde_json::to_vec(&json!({ "path": "../outside" })).unwrap(),
            &sup,
            "http://127.0.0.1:19527",
        );
        assert_eq!(escape_open.status_code, 403);

        let escape_pty = handle_desktop_http_request(
            "POST",
            "/api/desktop/pty/create",
            &serde_json::to_vec(&json!({ "cwd": outside_str })).unwrap(),
            &sup,
            "http://127.0.0.1:19527",
        );
        let escape_pty_json: Value = serde_json::from_slice(&escape_pty.body).unwrap();
        assert!(escape_pty_json["id"].as_str().unwrap().is_empty());
        assert!(escape_pty_json["error"].as_str().unwrap().contains("forbidden terminal cwd"));

        let escape_commit = handle_desktop_http_request(
            "POST",
            "/api/desktop/git/commit",
            &serde_json::to_vec(&json!({ "message": "bad", "cwd": outside_str })).unwrap(),
            &sup,
            "http://127.0.0.1:19527",
        );
        let escape_commit_json: Value = serde_json::from_slice(&escape_commit.body).unwrap();
        assert_eq!(escape_commit_json["ok"], false);

        assert!(cleanup_worktree(&sup.workspace_guard(), sup.state_store(), &outside_str, true).is_err());
        assert!(cleanup_worktree(&sup.workspace_guard(), sup.state_store(), ".", true).is_err());
        assert!(sync_worktree_to_main(&sup.workspace_guard(), sup.state_store(), Some("--allow-unrelated-histories")).is_err());

        sup.stop();
    }

    fn raw_http_request(sup: &DesktopBotSupervisor, path: &str, headers: &str) -> String {
        raw_http_request_with_host(sup, path, headers, None)
    }

    fn raw_http_request_with_host(sup: &DesktopBotSupervisor, path: &str, headers: &str, host: Option<&str>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server_sup = sup.clone();
        let worker = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            handle_tcp_connection(stream, &server_sup, &format!("http://{addr}")).unwrap();
        });
        let mut client = TcpStream::connect(addr).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let headers = headers.replace("{origin}", &format!("http://{addr}"));
        let expected_host = addr.to_string();
        let host = host.unwrap_or(&expected_host);
        write!(client, "GET {path} HTTP/1.1\r\nHost: {host}\r\n{headers}\r\n").unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        worker.join().unwrap();
        response
    }

    #[test]
    fn local_http_rejects_missing_credentials_and_foreign_origins() {
        let ws = TempDir::new().unwrap();
        let sup = regression_supervisor(ws.path(), "ws://127.0.0.1:1/ws/runner");
        let unauthenticated = raw_http_request(&sup, "/api/desktop/status", "");
        assert!(unauthenticated.starts_with("HTTP/1.1 401"), "{unauthenticated}");
        let foreign = raw_http_request(&sup, "/", "Origin: https://untrusted.example\r\n");
        assert!(foreign.starts_with("HTTP/1.1 403"), "{foreign}");
        assert!(!foreign.contains("Access-Control-Allow-Origin: *"));
        assert!(!foreign.contains("localDesktopApiToken"));
    }

    pub(super) fn accept_runner(listener: &TcpListener) -> (TcpStream, Value) {
        listener.set_nonblocking(true).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        let stream = loop {
            match listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock && std::time::Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
                Err(error) => panic!("runner did not connect: {error}"),
            }
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut reader = BufReader::new(stream);
        let mut key = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" { break; }
            if let Some(value) = line.strip_prefix("Sec-WebSocket-Key: ") { key = value.trim().into(); }
        }
        let mut stream = reader.into_inner();
        write!(stream, "HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: {}\r\n\r\n", vcoder_runner::ws::compute_ws_accept(&key)).unwrap();
        let mut header = [0u8; 2];
        stream.read_exact(&mut header).unwrap();
        let mut len = (header[1] & 0x7f) as usize;
        if len == 126 { let mut bytes = [0u8; 2]; stream.read_exact(&mut bytes).unwrap(); len = u16::from_be_bytes(bytes) as usize; }
        let mut mask = [0u8; 4]; stream.read_exact(&mut mask).unwrap();
        let mut payload = vec![0; len]; stream.read_exact(&mut payload).unwrap();
        for (i, byte) in payload.iter_mut().enumerate() { *byte ^= mask[i % 4]; }
        let registration: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(registration["method"], "runner.register");
        let response = serde_json::to_vec(&json!({"jsonrpc":"2.0","id":"reg_init","result":{"lease_id":"test","heartbeat_interval_ms":60000,"server_version":"test"}})).unwrap();
        stream.write_all(&[0x81, 126]).unwrap();
        stream.write_all(&(response.len() as u16).to_be_bytes()).unwrap();
        stream.write_all(&response).unwrap();
        stream.set_read_timeout(Some(Duration::from_millis(800))).unwrap();
        (stream, registration)
    }

    #[test]
    fn disabling_bot_closes_its_live_runner_connection() {
        let ws = TempDir::new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let sup = regression_supervisor(ws.path(), &format!("ws://{}/ws/runner", listener.local_addr().unwrap()));
        let daemon = sup.spawn_background_daemon();
        let (mut connection, _) = accept_runner(&listener);
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !sup.status().connected_to_cloud && std::time::Instant::now() < deadline { thread::sleep(Duration::from_millis(10)); }
        assert!(sup.status().connected_to_cloud);
        sup.set_bot_enabled(false).unwrap();
        let mut byte = [0u8];
        let closed = connection.read(&mut byte);
        sup.stop();
        assert!(matches!(closed, Ok(0)) || matches!(closed, Ok(_) if byte[0] == 0x88), "connection remained live: {closed:?}");
        daemon.join().unwrap();
    }

    #[test]
    fn launch_capability_protects_config_and_all_local_apis() {
        let ws = TempDir::new().unwrap();
        let sup = regression_supervisor(ws.path(), "ws://127.0.0.1:1/ws/runner");
        sup.connection.write().unwrap().config.auth_token = "private-cloud-credential".into();
        let public = raw_http_request(&sup, "/", "");
        assert!(public.starts_with("HTTP/1.1 200"));
        assert!(!public.contains("private-cloud-credential"));
        assert!(!public.contains(sup.local_api_token.as_str()));
        assert!(public.contains("__VCODER_DESKTOP_BOOTSTRAP__"));
        let credentials = format!("X-VCoder-Desktop-Token: {}\r\nOrigin: {{origin}}\r\n", sup.local_api_token);
        let authorized = raw_http_request(&sup, "/api/desktop/config", &credentials);
        assert!(authorized.starts_with("HTTP/1.1 200"), "{authorized}");
        assert!(authorized.contains("private-cloud-credential"));
        assert!(authorized.contains(sup.local_api_token.as_str()));
        for path in ["/api/desktop/config", "/api/desktop/viewer/file", "/api/desktop/pty/create"] {
            assert!(raw_http_request(&sup, path, "").starts_with("HTTP/1.1 401"));
            assert!(raw_http_request(&sup, path, "X-VCoder-Desktop-Token: wrong\r\n").starts_with("HTTP/1.1 401"));
        }
        let foreign = format!("X-VCoder-Desktop-Token: {}\r\nOrigin: https://untrusted.example\r\n", sup.local_api_token);
        assert!(raw_http_request(&sup, "/api/desktop/config", &foreign).starts_with("HTTP/1.1 403"));
        assert!(raw_http_request(&sup, "/", "Host: attacker.example\r\n").starts_with("HTTP/1.1 400"));
        assert!(raw_http_request_with_host(&sup, "/api/desktop/config", &credentials, Some("attacker.example")).starts_with("HTTP/1.1 403"));
        assert!(raw_http_request(&sup, "/", "Sec-Fetch-Site: cross-site\r\n").starts_with("HTTP/1.1 403"));
        let other = regression_supervisor(ws.path(), "ws://127.0.0.1:1/ws/runner");
        assert_ne!(sup.local_api_token, other.local_api_token);
        assert!(sup.bootstrap_url("http://127.0.0.1:1").contains("/#desktop-token="));
    }

    #[test]
    fn workspace_switch_disconnects_old_runner_and_registers_new_root() {
        let old = TempDir::new().unwrap();
        let next = TempDir::new().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let sup = regression_supervisor(old.path(), &format!("ws://{}/ws/runner", listener.local_addr().unwrap()));
        let daemon = sup.spawn_background_daemon();
        let (mut connection, registration) = accept_runner(&listener);
        assert_eq!(registration["params"]["workspace_root"], old.path().canonicalize().unwrap().display().to_string());
        let id_a = registration["params"]["runner_id"].as_str().unwrap().to_string();
        assert_eq!(id_a, sup.status().runner_id);
        let old_engine = sup.slot.read().unwrap().engine.clone();
        sup.switch_workspace(next.path()).unwrap();
        assert_ne!(old_engine.execute_tool(test_bash("touch unexpected", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
        assert!(!old.path().join("unexpected").exists());
        let mut byte = [0u8];
        let closed = connection.read(&mut byte);
        assert!(matches!(closed, Ok(0)) || matches!(closed, Ok(_) if byte[0] == 0x88), "{closed:?}");
        let (next_connection, registration) = accept_runner(&listener);
        assert_ne!(registration["params"]["runner_id"], id_a);
        assert_eq!(registration["params"]["runner_id"], sup.status().runner_id);
        assert_eq!(registration["params"]["workspace_root"], next.path().canonicalize().unwrap().display().to_string());
        sup.stop();
        drop(next_connection);
        daemon.join().unwrap();
    }

    #[test]
    fn disabled_workspace_switch_keeps_new_runner_stopped_and_enable_is_idempotent() {
        let old = TempDir::new().unwrap();
        let next = TempDir::new().unwrap();
        let sup = regression_supervisor(old.path(), "ws://127.0.0.1:1/ws/runner");
        let active_engine = sup.slot.read().unwrap().engine.clone();
        let result = active_engine.execute_tool(test_bash("sleep 20", true), |_| {});
        assert_eq!(result.status, vcoder_protocol::ToolStatus::Ok);
        assert!(sup.set_bot_enabled(true).unwrap().bot_enabled);
        assert_eq!(active_engine.execute_tool(test_bash("printf ready", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
        sup.set_bot_enabled(false).unwrap();
        sup.switch_workspace(next.path()).unwrap();
        let engine = sup.slot.read().unwrap().engine.clone();
        assert_ne!(engine.execute_tool(test_bash("touch unexpected", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
        assert!(!next.path().join("unexpected").exists());
        sup.set_bot_enabled(true).unwrap();
        assert_eq!(engine.execute_tool(test_bash("printf resumed", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
        sup.stop();
    }

    pub(super) fn test_bash(command: &str, background: bool) -> vcoder_protocol::ToolExecuteParams {
        vcoder_protocol::ToolExecuteParams {
            execution_id: command.into(), idempotency_key: String::new(), session_id: "test".into(), turn_id: "test".into(),
            tool_name: "bash.exec".into(), arguments: json!({"command": command, "run_in_background":background}),
            timeout_ms: 30000, sandbox_policy: vcoder_protocol::SandboxPolicy::default(),
        }
    }

    #[test]
    fn workspace_identity_matches_shared_utf8_vector() {
        assert_eq!(workspace_runner_id("device", Path::new("/工作区/项目")).unwrap(),
            "device::workspace::4b34309d85d778b72cb4eb42dc8b9fc8868d84dd25d7e92fd2ed789c2ec8f8ae");
    }

    #[test]
    fn desktop_runner_identity_is_bound_to_canonical_workspace_across_restarts() {
        let a = TempDir::new().unwrap();
        let b = TempDir::new().unwrap();
        let sup = regression_supervisor(a.path(), "ws://127.0.0.1:1/ws/runner");
        let id_a = sup.status().runner_id;
        let second_a = regression_supervisor(&a.path().join("."), "ws://127.0.0.1:1/ws/runner");
        assert_eq!(id_a, second_a.status().runner_id);
        assert_ne!(id_a, "regression-runner", "base device id must never route multiple roots");
        sup.switch_workspace(b.path()).unwrap();
        let id_b = sup.status().runner_id;
        assert_ne!(id_a, id_b, "old sessions must not route to the new workspace");
        let second_b = regression_supervisor(b.path(), "ws://127.0.0.1:1/ws/runner");
        assert_eq!(id_b, second_b.status().runner_id);
        let config = handle_desktop_http_request("GET", "/api/desktop/config", &[], &sup, "http://127.0.0.1:1");
        let config: Value = serde_json::from_slice(&config.body).unwrap();
        assert_eq!(config["selectedRunnerId"], id_b);
        sup.switch_workspace(a.path()).unwrap();
        assert_eq!(sup.status().runner_id, id_a);
    }

    #[test]
    fn worktree_create_rejects_a_stale_workspace_without_touching_files() {
        let a = TempDir::new().unwrap();
        let b = TempDir::new().unwrap();
        for workspace in [a.path(), b.path()] {
            for args in [vec!["init", "-q"], vec!["config", "user.email", "test@example.invalid"], vec!["config", "user.name", "Test"]] {
                assert!(Command::new("git").args(args).current_dir(workspace).status().unwrap().success());
            }
            std::fs::write(workspace.join("user.txt"), "baseline").unwrap();
            assert!(Command::new("git").args(["add", "."]).current_dir(workspace).status().unwrap().success());
            assert!(Command::new("git").args(["commit", "-qm", "baseline"]).current_dir(workspace).status().unwrap().success());
        }
        let sup = regression_supervisor(a.path(), "ws://127.0.0.1:1/ws/runner");
        let old_id = sup.status().runner_id;
        sup.switch_workspace(b.path()).unwrap();
        std::fs::write(b.path().join("user.txt"), "user edit").unwrap();
        std::fs::write(b.path().join("user-note.txt"), "user note").unwrap();
        let before = Command::new("git").args(["status", "--porcelain"]).current_dir(b.path()).output().unwrap().stdout;
        let request = serde_json::to_vec(&json!({"name":"stale-a", "session_id":"session-a", "expected_runner_id":old_id})).unwrap();
        let response = handle_desktop_http_request("POST", "/api/desktop/worktree/create", &request, &sup, "http://127.0.0.1:1");
        assert_eq!(response.status_code, 409);
        assert!(!b.path().join(".vcoder").exists());
        assert_eq!(std::fs::read_to_string(b.path().join("user.txt")).unwrap(), "user edit");
        assert_eq!(std::fs::read_to_string(b.path().join("user-note.txt")).unwrap(), "user note");
        assert_eq!(Command::new("git").args(["status", "--porcelain"]).current_dir(b.path()).output().unwrap().stdout, before);
        let state = collect_desktop_workspace_state(&sup.workspace_guard(), sup.state_store());
        assert!(state["sessionWorktrees"]["session-a"].is_null());
        let missing = handle_desktop_http_request("POST", "/api/desktop/worktree/create", br#"{"name":"missing"}"#, &sup, "http://127.0.0.1:1");
        assert_eq!(missing.status_code, 400);
        let valid = serde_json::to_vec(&json!({"name":"valid-b", "session_id":"session-b", "expected_runner_id":sup.status().runner_id})).unwrap();
        let created = handle_desktop_http_request("POST", "/api/desktop/worktree/create", &valid, &sup, "http://127.0.0.1:1");
        assert_eq!(created.status_code, 200);
        let created: Value = serde_json::from_slice(&created.body).unwrap();
        assert!(Path::new(created["path"].as_str().unwrap()).starts_with(b.path().canonicalize().unwrap()));
        assert_eq!(created["workspaceState"]["sessionWorktrees"]["session-b"]["path"], created["path"]);
    }

}

#[cfg(test)]
mod connection_tests;
