#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

use clap::Parser;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
#[cfg(feature = "tauri-shell")]
mod tauri_shell;
use vcoder_desktop::{
    serve_local_desktop_http, DesktopBotSupervisor, DesktopShellConfig,
};
use vcoder_desktop::connection_config::resolve_desktop_connection;

#[derive(Debug, Parser)]
#[command(
    name = "vcoder-desktop",
    about = "VCoder Tauri Desktop and local Agent Cloud Runner"
)]
struct Cli {
    /// Remote Go control plane base URL (otherwise restore the saved connection)
    #[arg(long)]
    cloud_url: Option<String>,

    /// Optional tenant/device JWT or dev token (`org:user`)
    #[arg(long)]
    token: Option<String>,

    /// Unique local Desktop Bot runner ID
    #[arg(long)]
    runner_id: Option<String>,

    /// Confined local workspace directory exposed to the Desktop Workbench & Bot
    #[arg(long)]
    workspace: Option<PathBuf>,

    /// Explicit path to compiled Desktop WebView dist (`apps/desktop-web/dist`)
    #[arg(long)]
    web_dist: Option<PathBuf>,

    /// Optional desktop state file (use an isolated path for smoke tests)
    #[arg(long)]
    state_config: Option<PathBuf>,

    /// Local loopback address for the Desktop host server (`127.0.0.1:0` picks an ephemeral free port)
    #[arg(long, default_value = "127.0.0.1:0")]
    ui_addr: String,

    /// Open in an external browser instead of the Tauri window
    #[arg(long, default_value_t = false)]
    browser: bool,

    /// Run strictly as a headless background Bot daemon without opening any window
    #[arg(long, default_value_t = false)]
    headless: bool,
}

fn default_desktop_runner_id() -> String {
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "local".to_string());
    let slug: String = host
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    format!("desktop-{}", slug.trim_matches('-'))
}

fn resolve_default_web_dist(
    explicit: Option<PathBuf>,
    resource_dir: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(p) = explicit {
        return p.join("index.html").is_file().then_some(p);
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("webview");
        if bundled.join("index.html").is_file() {
            return Some(bundled);
        }
    }
    // Check macOS `.app` bundle `Contents/Resources/webview` first, then workspace dist folders
    if let Ok(exe) = std::env::current_exe() {
        if let Some(macos_dir) = exe.parent() {
            let bundled = macos_dir.join("../Resources/webview");
            if bundled.join("index.html").is_file() {
                return Some(bundled);
            }
        }
    }
    for candidate in ["apps/desktop-web/dist", "apps/desktop-shell/webview/dist"] {
        let p = PathBuf::from(candidate);
        if p.join("index.html").is_file() {
            return Some(p);
        }
    }
    None
}

fn default_state_config_file() -> Option<PathBuf> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()?;
    Some(PathBuf::from(home).join(".vcoder/desktop-config.json"))
}

fn launch_browser_fallback(url: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
    }
}

fn resolve_initial_workspace(explicit: Option<PathBuf>, cfg_file: Option<&PathBuf>) -> PathBuf {
    if let Some(p) = explicit {
        if p.is_dir() {
            return p;
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        if cwd != std::path::Path::new("/") && cwd.is_dir() {
            return cwd;
        }
    }
    // When launched via Finder / `open VCoder.app` (where CWD is `/`), restore most recent project or $HOME
    if let Some(cfg) = cfg_file {
        if let Ok(raw) = std::fs::read_to_string(cfg) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(recent) = val["recentProjects"]
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|item| item["path"].as_str())
                {
                    let rp = PathBuf::from(recent);
                    if rp.is_dir() {
                        return rp;
                    }
                }
            }
        }
    }
    std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn main() -> anyhow::Result<()> {
    let filtered_args: Vec<String> = std::env::args()
        .filter(|a| !a.starts_with("-psn_"))
        .collect();
    let cli = Cli::parse_from(filtered_args);
    if !cli.headless && !cli.browser {
        #[cfg(feature = "tauri-shell")]
        return tauri_shell::run(cli);
        #[cfg(not(feature = "tauri-shell"))]
        anyhow::bail!("GUI requires the tauri-shell feature; use pnpm start:app or --headless");
    }
    let browser = cli.browser;
    let (listener, supervisor, local_url) = start_desktop_host(cli, None)?;
    if browser {
        launch_browser_fallback(&local_url);
    }
    serve_local_desktop_http(listener, supervisor)
}

fn start_desktop_host(
    cli: Cli,
    resource_dir: Option<PathBuf>,
) -> anyhow::Result<(TcpListener, DesktopBotSupervisor, String)> {
    let runner_id = cli.runner_id.unwrap_or_else(default_desktop_runner_id);
    let web_dist_dir = resolve_default_web_dist(cli.web_dist, resource_dir);
    anyhow::ensure!(
        cli.headless || web_dist_dir.is_some(),
        "Desktop web assets missing; run pnpm build:app or supply --web-dist"
    );
    let state_cfg = cli.state_config.or_else(default_state_config_file);
    let connection = resolve_desktop_connection(cli.cloud_url.as_deref(), cli.token.as_deref(), state_cfg.as_deref())?;
    let runner_ws_url = connection.runner_ws_url();
    let workspace_root = resolve_initial_workspace(cli.workspace, state_cfg.as_ref());

    let supervisor = DesktopBotSupervisor::new(DesktopShellConfig {
        cloud_http_url: connection.server_url,
        runner_ws_url: runner_ws_url.clone(),
        auth_token: if connection.auth_token.is_empty() { None } else { Some(connection.auth_token) },
        runner_id: runner_id.clone(),
        workspace_root,
        bot_enabled_initially: true,
        web_dist_dir,
        state_config_file: state_cfg,
    })?;

    let runner_id = supervisor.status().runner_id;
    let listener = TcpListener::bind(&cli.ui_addr)
        .or_else(|_| TcpListener::bind("127.0.0.1:0"))?;
    anyhow::ensure!(listener.local_addr()?.ip().is_loopback(), "Desktop API must bind to a loopback address");
    let local_origin = format!("http://{}", listener.local_addr()?);
    let local_url = supervisor.bootstrap_url(&local_origin);
    eprintln!(
        "[vcoder-desktop] Tauri host services ready (runner_id={runner_id} -> {runner_ws_url}); Workbench at {local_origin}"
    );

    supervisor.spawn_background_daemon();
    Ok((listener, supervisor, local_url))
}
