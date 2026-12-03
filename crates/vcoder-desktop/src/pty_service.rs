//! Local interactive terminal session broker (`window.vcoderDesktop.pty`) backed by Rust
//! `portable-pty` with automatic pipe fallback when running inside restricted CI environments.

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use vcoder_sandbox::build_scrubbed_env;

const MAX_BUFFER_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PtyCreateRequest {
    #[serde(default)]
    pub shell: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PtyCreateResponse {
    pub id: String,
    pub mode: String, // "pty" | "pipe"
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PtyPollItem {
    pub id: String,
    pub data: String,
    pub next_offset: usize,
    pub exited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
}

enum SessionBackend {
    Pty {
        master: Box<dyn MasterPty + Send>,
        writer: Box<dyn Write + Send>,
        child: Box<dyn portable_pty::Child + Send + Sync>,
    },
    Pipe {
        stdin: Option<std::process::ChildStdin>,
        child: std::process::Child,
    },
}

struct TerminalRecord {
    backend: SessionBackend,
    buffer: Arc<Mutex<SessionBuffer>>,
}

struct SessionBuffer {
    bytes: Vec<u8>,
    base_offset: usize,
    exited: bool,
    exit_code: Option<i32>,
}

impl SessionBuffer {
    fn new() -> Self {
        Self {
            bytes: Vec::with_capacity(8192),
            base_offset: 0,
            exited: false,
            exit_code: None,
        }
    }

    fn append(&mut self, chunk: &[u8]) {
        self.bytes.extend_from_slice(chunk);
        if self.bytes.len() > MAX_BUFFER_BYTES {
            let drain = self.bytes.len() - MAX_BUFFER_BYTES;
            self.bytes.drain(0..drain);
            self.base_offset += drain;
        }
    }

    fn total_offset(&self) -> usize {
        self.base_offset + self.bytes.len()
    }

    fn slice_since(&self, cursor: usize) -> (String, usize) {
        let total = self.total_offset();
        if cursor >= total {
            return (String::new(), total);
        }
        let rel_start = cursor.saturating_sub(self.base_offset);
        let text = String::from_utf8_lossy(&self.bytes[rel_start..]).into_owned();
        (text, total)
    }
}

#[derive(Clone, Default)]
pub struct DesktopPtyBroker {
    seq: Arc<AtomicU64>,
    sessions: Arc<Mutex<HashMap<String, TerminalRecord>>>,
}

impl DesktopPtyBroker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create(
        &self,
        req: PtyCreateRequest,
        guard: &vcoder_fs::WorkspaceGuard,
    ) -> PtyCreateResponse {
        let id_num = self.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let id = format!("term_{id_num}");
        let shell = if !req.shell.trim().is_empty() {
            req.shell.trim().to_string()
        } else if cfg!(windows) {
            "powershell.exe".to_string()
        } else {
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
        };

        let cwd = match req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match guard.resolve_confined(raw, false) {
                Ok(resolved) if resolved.is_dir() => resolved,
                Ok(_) => {
                    return PtyCreateResponse {
                        id: String::new(),
                        mode: "pipe".into(),
                        cwd: String::new(),
                        error: Some("requested terminal cwd is not a directory".into()),
                    };
                }
                Err(err) => {
                    return PtyCreateResponse {
                        id: String::new(),
                        mode: "pipe".into(),
                        cwd: String::new(),
                        error: Some(format!("forbidden terminal cwd: {err}")),
                    };
                }
            },
            None => guard.root().to_path_buf(),
        };
        let cwd_str = cwd.display().to_string();

        let mut merged_env = build_scrubbed_env();
        for (k, v) in req.env {
            merged_env.insert(k, v);
        }
        merged_env.insert("TERM".into(), "xterm-256color".into());

        let buf = Arc::new(Mutex::new(SessionBuffer::new()));

        // Prefer true native PTY; gracefully fall back to piped child shell if restricted
        match spawn_native_pty(&shell, &req.args, &cwd, &merged_env, buf.clone()) {
            Ok(backend) => {
                self.sessions.lock().unwrap().insert(
                    id.clone(),
                    TerminalRecord {
                        backend,
                        buffer: buf,
                    },
                );
                PtyCreateResponse {
                    id,
                    mode: "pty".into(),
                    cwd: cwd_str,
                    error: None,
                }
            }
            Err(_) => match spawn_pipe_shell(&shell, &req.args, &cwd, &merged_env, buf.clone()) {
                Ok(backend) => {
                    self.sessions.lock().unwrap().insert(
                        id.clone(),
                        TerminalRecord {
                            backend,
                            buffer: buf,
                        },
                    );
                    PtyCreateResponse {
                        id,
                        mode: "pipe".into(),
                        cwd: cwd_str,
                        error: None,
                    }
                }
                Err(err) => PtyCreateResponse {
                    id: String::new(),
                    mode: "pipe".into(),
                    cwd: cwd_str,
                    error: Some(err.to_string()),
                },
            },
        }
    }

    pub fn write(&self, id: &str, data: &str) -> anyhow::Result<()> {
        let mut map = self.sessions.lock().unwrap();
        let Some(rec) = map.get_mut(id) else {
            anyhow::bail!("terminal not found: {id}");
        };
        match &mut rec.backend {
            SessionBackend::Pty { writer, .. } => {
                writer.write_all(data.as_bytes())?;
                writer.flush()?;
            }
            SessionBackend::Pipe { stdin, .. } => {
                if let Some(w) = stdin.as_mut() {
                    w.write_all(data.as_bytes())?;
                    w.flush()?;
                }
            }
        }
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> anyhow::Result<()> {
        let map = self.sessions.lock().unwrap();
        if let Some(rec) = map.get(id) {
            if let SessionBackend::Pty { master, .. } = &rec.backend {
                let _ = master.resize(PtySize {
                    rows: rows.max(2),
                    cols: cols.max(10),
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
        Ok(())
    }

    pub fn kill(&self, id: &str) {
        if let Some(mut rec) = self.sessions.lock().unwrap().remove(id) {
            match &mut rec.backend {
                SessionBackend::Pty { child, .. } => {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                SessionBackend::Pipe { child, .. } => {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }

    pub fn kill_all(&self) {
        let ids: Vec<String> = self.sessions.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.kill(&id);
        }
    }

    pub fn poll(&self, cursors: &HashMap<String, usize>) -> Vec<PtyPollItem> {
        let mut map = self.sessions.lock().unwrap();
        let mut out = Vec::with_capacity(cursors.len());

        for (id, &cursor) in cursors {
            let Some(rec) = map.get_mut(id) else {
                continue;
            };
            // Check non-blocking child exit status
            match &mut rec.backend {
                SessionBackend::Pty { child, .. } => {
                    if let Ok(Some(status)) = child.try_wait() {
                        let mut b = rec.buffer.lock().unwrap();
                        b.exited = true;
                        b.exit_code = Some(status.exit_code() as i32);
                    }
                }
                SessionBackend::Pipe { child, .. } => {
                    if let Ok(Some(status)) = child.try_wait() {
                        let mut b = rec.buffer.lock().unwrap();
                        b.exited = true;
                        b.exit_code = Some(status.code().unwrap_or(0));
                    }
                }
            }

            let b = rec.buffer.lock().unwrap();
            let (data, next_offset) = b.slice_since(cursor);
            if !data.is_empty() || b.exited {
                out.push(PtyPollItem {
                    id: id.clone(),
                    data,
                    next_offset,
                    exited: b.exited,
                    exit_code: b.exit_code,
                });
            }
        }
        out
    }
}

fn spawn_native_pty(
    shell: &str,
    args: &[String],
    cwd: &std::path::Path,
    env: &HashMap<String, String>,
    buf: Arc<Mutex<SessionBuffer>>,
) -> anyhow::Result<SessionBackend> {
    let pty_system = native_pty_system();
    let pair = pty_system.openpty(PtySize {
        rows: 24,
        cols: 80,
        pixel_width: 0,
        pixel_height: 0,
    })?;

    let mut cmd = CommandBuilder::new(shell);
    cmd.args(args);
    cmd.cwd(cwd);
    cmd.env_clear();
    for (k, v) in env {
        cmd.env(k, v);
    }

    let child = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);

    let mut reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;

    thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    buf.lock().unwrap().append(&chunk[..n]);
                }
            }
        }
    });

    Ok(SessionBackend::Pty {
        master: pair.master,
        writer,
        child,
    })
}

fn spawn_pipe_shell(
    shell: &str,
    args: &[String],
    cwd: &std::path::Path,
    env: &HashMap<String, String>,
    buf: Arc<Mutex<SessionBuffer>>,
) -> anyhow::Result<SessionBackend> {
    let mut child = Command::new(shell)
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    let stdin = child.stdin.take();
    if let Some(mut stdout) = child.stdout.take() {
        let b = buf.clone();
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = stdout.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                b.lock().unwrap().append(&chunk[..n]);
            }
        });
    }
    if let Some(mut stderr) = child.stderr.take() {
        let b = buf;
        thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                b.lock().unwrap().append(&chunk[..n]);
            }
        });
    }

    Ok(SessionBackend::Pipe { stdin, child })
}

#[cfg(all(test, unix))]
mod shutdown_tests {
    use super::*;

    #[test]
    fn shutdown_reaps_every_terminal_child() {
        let workspace = tempfile::tempdir().unwrap();
        let guard = vcoder_fs::WorkspaceGuard::new(workspace.path()).unwrap();
        let broker = DesktopPtyBroker::new();
        for _ in 0..2 {
            let response = broker.create(PtyCreateRequest {
                shell: "/bin/sh".into(),
                args: vec!["-c".into(), "exec /bin/cat".into()],
                cwd: None,
                env: HashMap::new(),
            }, &guard);
            assert!(response.error.is_none(), "{:?}", response.error);
        }
        let pids: Vec<u32> = broker.sessions.lock().unwrap().values().map(|record| {
            match &record.backend {
                SessionBackend::Pty { child, .. } => child.process_id().unwrap(),
                SessionBackend::Pipe { child, .. } => child.id(),
            }
        }).collect();
        assert_eq!(pids.len(), 2);
        broker.kill_all();
        assert!(broker.sessions.lock().unwrap().is_empty());
        for pid in pids {
            let result = Command::new("/bin/kill").args(["-0", &pid.to_string()]).output().unwrap();
            assert!(!result.status.success(), "terminal child {pid} survived shutdown");
        }
        broker.kill_all(); // Shutdown remains safe when repeated by lifecycle cleanup.
    }
}
