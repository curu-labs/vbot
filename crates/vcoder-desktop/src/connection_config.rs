//! Native-owned remote connection settings, separate from project/UI state.
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConnectionConfig {
    pub server_url: String,
    #[serde(default)]
    pub auth_token: String,
}

impl std::fmt::Debug for DesktopConnectionConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DesktopConnectionConfig")
            .field("server_url", &self.server_url)
            .field("auth_token", &"[redacted]")
            .finish()
    }
}

impl DesktopConnectionConfig {
    pub fn validated(server_url: &str, auth_token: &str) -> anyhow::Result<Self> {
        let raw = server_url.trim();
        anyhow::ensure!(!raw.is_empty(), "Enter the remote control plane URL");
        anyhow::ensure!(!raw.chars().any(char::is_whitespace) && !raw.contains('\\'), "Invalid control plane URL");
        let mut url = url::Url::parse(raw).map_err(|_| anyhow::anyhow!("Invalid control plane URL"))?;
        anyhow::ensure!(matches!(url.scheme(), "http" | "https" | "ws" | "wss") && url.host_str().is_some(), "Use an HTTP(S) or WS(S) control plane URL");
        anyhow::ensure!(url.username().is_empty() && url.password().is_none() && url.query().is_none() && url.fragment().is_none(), "Control plane URL must not contain credentials, query parameters, or a fragment");
        let path = url.path().trim_end_matches('/');
        anyhow::ensure!(!path.ends_with("/ws/client") && !path.ends_with("/ws/runner"), "Use the control plane base URL, without /ws/client or /ws/runner");
        if url.scheme() == "ws" { let _ = url.set_scheme("http"); }
        if url.scheme() == "wss" { let _ = url.set_scheme("https"); }
        let token = auth_token.trim();
        anyhow::ensure!(!token.chars().any(char::is_control), "Access token must not contain control characters");
        Ok(Self { server_url: url.as_str().trim_end_matches('/').to_string(), auth_token: token.to_string() })
    }

    pub fn runner_ws_url(&self) -> String {
        if self.server_url.is_empty() { String::new() } else { super::derive_runner_ws_url(&self.server_url) }
    }
}

pub fn connection_file(state_file: &Path) -> PathBuf {
    state_file.with_extension("connection.json")
}

fn load_connection(state_file: Option<&Path>) -> anyhow::Result<Option<DesktopConnectionConfig>> {
    let Some(path) = state_file.map(connection_file) else { return Ok(None); };
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => anyhow::bail!("Cannot read saved desktop connection settings"),
    };
    let cfg: DesktopConnectionConfig = serde_json::from_slice(&raw)
        .map_err(|_| anyhow::anyhow!("Invalid saved desktop connection settings"))?;
    DesktopConnectionConfig::validated(&cfg.server_url, &cfg.auth_token).map(Some)
}

/// Explicit CLI endpoints never inherit another server's saved credential.
pub fn resolve_desktop_connection(
    server_url: Option<&str>,
    auth_token: Option<&str>,
    state_file: Option<&Path>,
) -> anyhow::Result<DesktopConnectionConfig> {
    let saved = load_connection(state_file)?;
    let mut resolved = if let Some(server_url) = server_url {
        let mut explicit = DesktopConnectionConfig::validated(server_url, "")?;
        if let Some(saved) = saved.filter(|saved| saved.server_url == explicit.server_url) {
            explicit.auth_token = saved.auth_token;
        }
        explicit
    } else {
        saved.unwrap_or_default()
    };
    if let Some(auth_token) = auth_token {
        resolved = DesktopConnectionConfig::validated(&resolved.server_url, auth_token)?;
    }
    Ok(resolved)
}

/// Write a fresh private file, sync it, then atomically replace the previous settings.
/// A failed write/rename leaves both the old file and running connection intact.
pub fn persist_connection(state_file: Option<&Path>, config: &DesktopConnectionConfig) -> anyhow::Result<()> {
    let state_file = state_file.ok_or_else(|| anyhow::anyhow!("Desktop connection persistence is not configured"))?;
    let target = connection_file(state_file);
    let parent = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent).map_err(|_| anyhow::anyhow!("Cannot create desktop connection settings directory"))?;
    let mut suffix = [0u8; 12];
    getrandom::fill(&mut suffix).map_err(|_| anyhow::anyhow!("Cannot create desktop connection settings file"))?;
    let name = suffix.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let temporary = parent.join(format!(".vcoder-connection-{name}.tmp"));
    let result = (|| -> anyhow::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(&serde_json::to_vec_pretty(config)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, &target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
        anyhow::bail!("Cannot save desktop connection settings; current connection was preserved");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_and_normalizes_control_plane_urls_without_leaking_credentials() {
        assert_eq!(DesktopConnectionConfig::validated("wss://EXAMPLE.com/base/", " token ").unwrap().server_url, "https://example.com/base");
        for invalid in ["", "file:///tmp", "https://user:password@example.com", "https://example.com?token=secret", "https://example.com#secret", "http://", "https://example.com/ws/runner", "https://example.com/a b"] {
            assert!(DesktopConnectionConfig::validated(invalid, "").is_err());
        }
        assert!(DesktopConnectionConfig::validated("https://example.com", "a\r\nInjected: yes").is_err());
    }

    #[test]
    fn restart_restores_private_connection_and_cli_never_reuses_another_servers_token() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("desktop.json");
        let config = DesktopConnectionConfig::validated("https://example.com", "saved-secret").unwrap();
        persist_connection(Some(&state), &config).unwrap();
        assert_eq!(resolve_desktop_connection(None, None, Some(&state)).unwrap(), config);
        assert_eq!(resolve_desktop_connection(Some("wss://example.com/"), None, Some(&state)).unwrap(), config);
        assert_eq!(resolve_desktop_connection(Some("https://other.example.com"), None, Some(&state)).unwrap().auth_token, "");
        assert_eq!(resolve_desktop_connection(None, Some("override"), Some(&state)).unwrap().auth_token, "override");
        assert_eq!(resolve_desktop_connection(None, None, None).unwrap(), DesktopConnectionConfig::default());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(connection_file(&state)).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }
}
