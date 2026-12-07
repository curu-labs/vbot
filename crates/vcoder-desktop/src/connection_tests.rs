use super::*;
use super::tests::{accept_runner, regression_supervisor, test_bash};
use connection_config::{connection_file, resolve_desktop_connection};
use serde_json::Value;
use tempfile::TempDir;

fn persistent_supervisor(workspace: &Path, state: &Path, url: &str) -> DesktopBotSupervisor {
    let mut cfg = regression_supervisor(workspace, &derive_runner_ws_url(url)).cfg;
    cfg.cloud_http_url = url.into();
    cfg.state_config_file = Some(state.into());
    DesktopBotSupervisor::new(cfg).unwrap()
}

fn post_connection(supervisor: &DesktopBotSupervisor, url: &str, token: &str) -> HttpResponseData {
    handle_desktop_http_request("POST", "/api/desktop/connection", &serde_json::to_vec(&json!({"serverUrl":url,"authToken":token})).unwrap(), supervisor, "http://127.0.0.1:19527")
}

#[test]
fn switches_both_config_and_live_runner_to_new_control_plane_and_restores_after_restart() {
    let workspace = TempDir::new().unwrap();
    let state = workspace.path().join("desktop.json");
    let old = TcpListener::bind("127.0.0.1:0").unwrap();
    let next = TcpListener::bind("127.0.0.1:0").unwrap();
    let old_url = format!("http://{}", old.local_addr().unwrap());
    let next_url = format!("http://{}", next.local_addr().unwrap());
    let supervisor = persistent_supervisor(workspace.path(), &state, &old_url);
    let old_id = supervisor.status().runner_id;
    let daemon = supervisor.spawn_background_daemon();
    let (mut old_connection, _) = accept_runner(&old);
    let old_engine = supervisor.slot.read().unwrap().engine.clone();
    let response = post_connection(&supervisor, &next_url, "new-secret");
    assert_eq!(response.status_code, 200);
    let data: Value = serde_json::from_slice(&response.body).unwrap();
    assert_eq!(data["serverUrl"], next_url);
    assert_eq!(data["authToken"], "new-secret");
    assert_eq!(data["status"]["runner_id"], old_id);
    let (next_connection, registration) = accept_runner(&next);
    assert_eq!(registration["params"]["auth_token"], "new-secret");
    assert_eq!(registration["params"]["runner_id"], old_id);
    let mut byte = [0u8];
    let closed = old_connection.read(&mut byte);
    assert!(matches!(closed, Ok(0)) || matches!(closed, Ok(_) if byte[0] == 0x88));
    assert_ne!(old_engine.execute_tool(test_bash("touch stale", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
    assert!(!workspace.path().join("stale").exists());
    let restored = resolve_desktop_connection(None, None, Some(&state)).unwrap();
    let mut cfg = supervisor.cfg.clone();
    cfg.cloud_http_url = restored.server_url;
    cfg.auth_token = Some(restored.auth_token);
    cfg.runner_ws_url = next_url.replace("http", "ws") + "/ws/runner";
    let restarted = DesktopBotSupervisor::new(cfg).unwrap();
    let bootstrap = handle_desktop_http_request("GET", "/api/desktop/config", &[], &restarted, "http://127.0.0.1:19527");
    let bootstrap: Value = serde_json::from_slice(&bootstrap.body).unwrap();
    assert_eq!(bootstrap["serverUrl"], next_url);
    assert_eq!(bootstrap["authToken"], "new-secret");
    supervisor.stop();
    daemon.join().unwrap();
    drop(next_connection);
}

#[test]
fn failed_persistence_and_invalid_urls_leave_running_configuration_unchanged() {
    let workspace = TempDir::new().unwrap();
    let blocker = workspace.path().join("not-a-directory");
    std::fs::write(&blocker, "occupied").unwrap();
    let supervisor = persistent_supervisor(workspace.path(), &blocker.join("desktop.json"), "https://old.example");
    let old_engine = supervisor.slot.read().unwrap().engine.clone();
    let old_config = supervisor.connection_config();
    assert_eq!(post_connection(&supervisor, "https://new.example", "secret").status_code, 500);
    assert_eq!(supervisor.connection_config(), old_config);
    assert_eq!(old_engine.execute_tool(test_bash("printf ready", false), |_| {}).status, vcoder_protocol::ToolStatus::Ok);
    for url in ["", "file:///tmp", "https://user:password@new.example", "https://new.example?token=secret"] {
        assert_eq!(post_connection(&supervisor, url, "secret").status_code, 400);
        assert_eq!(supervisor.connection_config(), old_config);
    }
    supervisor.stop();
}

#[test]
fn refuses_changes_during_foreground_and_background_work_without_canceling_them() {
    for background in [false, true] {
        let workspace = TempDir::new().unwrap();
        let state = workspace.path().join("desktop.json");
        let supervisor = persistent_supervisor(workspace.path(), &state, "https://old.example");
        let engine = supervisor.slot.read().unwrap().engine.clone();
        let worker = thread::spawn(move || engine.execute_tool(test_bash("printf started > started; while [ ! -f finish ]; do sleep 0.05; done; printf finished > finished", background), |_| {}));
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !workspace.path().join("started").exists() && std::time::Instant::now() < deadline { thread::sleep(Duration::from_millis(10)); }
        assert!(workspace.path().join("started").exists());
        if background { thread::sleep(Duration::from_millis(50)); }
        assert_eq!(post_connection(&supervisor, "https://new.example", "secret").status_code, 409);
        assert_eq!(supervisor.connection_config().server_url, "https://old.example");
        assert!(!connection_file(&state).exists());
        std::fs::write(workspace.path().join("finish"), "").unwrap();
        worker.join().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !workspace.path().join("finished").exists() && std::time::Instant::now() < deadline { thread::sleep(Duration::from_millis(10)); }
        assert!(workspace.path().join("finished").exists(), "configuration change canceled existing work");
        supervisor.stop();
    }
}

#[test]
fn preserves_paused_bot_and_unconfigured_startup_does_not_connect() {
    let workspace = TempDir::new().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let supervisor = persistent_supervisor(workspace.path(), &workspace.path().join("desktop.json"), "");
    assert!(supervisor.connection_config().server_url.is_empty());
    assert!(supervisor.status().cloud_ws_url.is_empty());
    let daemon = supervisor.spawn_background_daemon();
    supervisor.set_bot_enabled(false).unwrap();
    assert_eq!(post_connection(&supervisor, &url, "secret").status_code, 200);
    assert!(!supervisor.status().bot_enabled);
    listener.set_nonblocking(true).unwrap();
    thread::sleep(Duration::from_millis(300));
    assert!(matches!(listener.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock));
    supervisor.set_bot_enabled(true).unwrap();
    let (connection, _) = accept_runner(&listener);
    supervisor.stop();
    daemon.join().unwrap();
    drop(connection);
}

#[test]
fn connection_endpoint_requires_native_capability_and_same_origin() {
    let workspace = TempDir::new().unwrap();
    let supervisor = persistent_supervisor(workspace.path(), &workspace.path().join("desktop.json"), "https://old.example");
    for (credential, foreign, expected) in [(None, false, 401), (Some("wrong"), false, 401), (Some(supervisor.local_api_token.as_str()), true, 403), (Some(supervisor.local_api_token.as_str()), false, 200)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = supervisor.clone();
        let worker = thread::spawn(move || handle_tcp_connection(listener.accept().unwrap().0, &server, &format!("http://{addr}")).unwrap());
        let body = br#"{"serverUrl":"https://new.example","authToken":"new-secret"}"#;
        let mut client = TcpStream::connect(addr).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        write!(client, "POST /api/desktop/connection HTTP/1.1\r\nHost: {addr}\r\nContent-Length: {}\r\n", body.len()).unwrap();
        if let Some(credential) = credential { write!(client, "X-VCoder-Desktop-Token: {credential}\r\n").unwrap(); }
        if foreign { write!(client, "Origin: https://foreign.example\r\n").unwrap(); }
        client.write_all(b"\r\n").unwrap();
        client.write_all(body).unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert!(response.starts_with(&format!("HTTP/1.1 {expected}")));
        worker.join().unwrap();
    }
}

#[test]
fn refuses_control_plane_switch_while_remote_pty_is_live() {
    let workspace = TempDir::new().unwrap();
    let supervisor = persistent_supervisor(workspace.path(), &workspace.path().join("desktop.json"), "https://old.example");
    let engine = supervisor.slot.read().unwrap().engine.clone();
    let opened = engine.handle_request(vcoder_protocol::RpcRequest::new("open", "pty.open", json!({"pty_id":"remote-shell","rows":24,"cols":80})).unwrap(), |_| {});
    assert!(opened.error.is_none());
    let rejected = post_connection(&supervisor, "https://new.example", "secret");
    let snapshot = engine.handle_request(vcoder_protocol::RpcRequest::new("snapshot", "pty.snapshot", json!({"pty_id":"remote-shell"})).unwrap(), |_| {});
    let closed = engine.handle_request(vcoder_protocol::RpcRequest::new("close", "pty.close", json!({"pty_id":"remote-shell"})).unwrap(), |_| {});
    assert!(closed.error.is_none());
    assert_eq!(rejected.status_code, 409);
    assert_eq!(snapshot.result.unwrap()["exited"], false);
    assert_eq!(post_connection(&supervisor, "https://new.example", "secret").status_code, 200);
    supervisor.stop();
}

#[test]
fn loopback_sso_handoff_saves_credentials_reconnects_runner_and_rejects_replay() {
    let workspace = TempDir::new().unwrap();
    let state = workspace.path().join("desktop.json");
    let cloud = TcpListener::bind("127.0.0.1:0").unwrap();
    let cloud_url = format!("http://{}", cloud.local_addr().unwrap());

    // Start unauthenticated (`auth_token` empty) just like `pnpm start:app -- --cloud-url ...`
    let supervisor = persistent_supervisor(workspace.path(), &state, &cloud_url);
    assert!(supervisor.connection_config().auth_token.is_empty());
    let daemon = supervisor.spawn_background_daemon();
    let (_unauth_conn, unauth_reg) = accept_runner(&cloud);
    assert!(unauth_reg["params"]["auth_token"].is_null());

    // 1. `/api/desktop/sso/start` requires `X-VCoder-Desktop-Token`; valid call returns single-use `nonce`
    let desktop_listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let desktop_addr = desktop_listener.local_addr().unwrap();
    let desktop_origin = format!("http://{desktop_addr}");
    let unauth_start = {
        let srv = supervisor.clone();
        let orig = desktop_origin.clone();
        let l1 = desktop_listener.try_clone().unwrap();
        let t = thread::spawn(move || handle_tcp_connection(l1.accept().unwrap().0, &srv, &orig).unwrap());
        let mut c = TcpStream::connect(desktop_addr).unwrap();
        write!(c, "POST /api/desktop/sso/start HTTP/1.1\r\nHost: {desktop_addr}\r\nContent-Length: 2\r\n\r\n{{}}").unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        t.join().unwrap();
        out
    };
    assert!(unauth_start.starts_with("HTTP/1.1 401"));

    let start_resp = handle_desktop_http_request(
        "POST",
        "/api/desktop/sso/start",
        &serde_json::to_vec(&json!({ "serverUrl": cloud_url })).unwrap(),
        &supervisor,
        &desktop_origin,
    );
    assert_eq!(start_resp.status_code, 200);
    let start_json: Value = serde_json::from_slice(&start_resp.body).unwrap();
    let nonce = start_json["nonce"].as_str().unwrap().to_string();
    let login_url = start_json["loginUrl"].as_str().unwrap();
    assert!(login_url.starts_with(&format!("{cloud_url}/auth/login?origin=")));

    // 2. Top-level cross-site `GET /auth/desktop-callback/<nonce>` redirect succeeds even with `Sec-Fetch-Site: cross-site`
    let cb_resp = {
        let srv = supervisor.clone();
        let orig = desktop_origin.clone();
        let cb_path = format!("/auth/desktop-callback/{nonce}");
        let t = thread::spawn(move || handle_tcp_connection(desktop_listener.accept().unwrap().0, &srv, &orig).unwrap());
        let mut c = TcpStream::connect(desktop_addr).unwrap();
        write!(
            c,
            "GET {cb_path} HTTP/1.1\r\nHost: {desktop_addr}\r\nSec-Fetch-Site: cross-site\r\n\r\n"
        )
        .unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        t.join().unwrap();
        out
    };
    assert!(cb_resp.starts_with("HTTP/1.1 200"));
    assert!(cb_resp.contains("/auth/desktop-complete"));

    // 3. Completing the handoff saves `0600` credentials, updates `/api/desktop/config`, reconnects the runner, and rejects nonce replay!
    let complete = handle_desktop_http_request(
        "POST",
        "/auth/desktop-complete",
        &serde_json::to_vec(&json!({ "nonce": nonce, "authToken": "sso-jwt-token-xyz" })).unwrap(),
        &supervisor,
        &desktop_origin,
    );
    assert_eq!(complete.status_code, 200);
    let replay = handle_desktop_http_request(
        "POST",
        "/auth/desktop-complete",
        &serde_json::to_vec(&json!({ "nonce": nonce, "authToken": "attacker-token" })).unwrap(),
        &supervisor,
        &desktop_origin,
    );
    assert_eq!(replay.status_code, 403);

    let (_authed_conn, authed_reg) = accept_runner(&cloud);
    assert_eq!(authed_reg["params"]["auth_token"], "sso-jwt-token-xyz");
    let saved = resolve_desktop_connection(None, None, Some(&state)).unwrap();
    assert_eq!(saved.auth_token, "sso-jwt-token-xyz");

    supervisor.stop();
    daemon.join().unwrap();
}
