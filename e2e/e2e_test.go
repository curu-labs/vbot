package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/curu-labs/vbot-controld/internal/cluster"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/loop"
	"github.com/curu-labs/vbot-controld/internal/policy"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/runner"
	"github.com/curu-labs/vbot-controld/internal/server"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

// chanListener feeds both OS pipe connections (from child `vcoder-runner`) and `net.Pipe()`
// client connections into standard `http.Server` + `gorilla/websocket` without requiring TCP ports.
type chanListener struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func newChanListener() *chanListener {
	return &chanListener{
		conns:  make(chan net.Conn, 16),
		closed: make(chan struct{}),
	}
}

func (l *chanListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *chanListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *chanListener) Addr() net.Addr {
	return &net.UnixAddr{Name: "inproc", Net: "unix"}
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.buf.String()
}

// so `http.Server` + `gorilla/websocket` perform a genuine RFC 6455 WebSocket upgrade over stdio pipes.
// bridgeSubprocessStdio bridges a child process's stdout/stdin pipes onto a `net.Pipe()`
// so `net/http`'s `Hijack()` deadline cancellation (`SetReadDeadline`) works natively.
func bridgeSubprocessStdio(r io.ReadCloser, w io.WriteCloser) net.Conn {
	srvConn, proxyConn := net.Pipe()
	go func() {
		_, _ = io.Copy(proxyConn, r)
		_ = proxyConn.Close()
	}()
	go func() {
		_, _ = io.Copy(w, proxyConn)
		_ = w.Close()
	}()
	return srvConn
}

var (
	buildRunnerOnce sync.Once
	cachedRunnerBin string
	cachedRunnerErr error
)

func buildRustRunner(t *testing.T) string {
	t.Helper()
	if prebuilt := strings.TrimSpace(os.Getenv("VCODER_RUNNER_BIN")); prebuilt != "" {
		if st, err := os.Stat(prebuilt); err == nil && !st.IsDir() {
			return prebuilt
		}
	}

	buildRunnerOnce.Do(func() {
		repoRoot, err := filepath.Abs("..")
		if err != nil {
			cachedRunnerErr = fmt.Errorf("resolve repo root: %w", err)
			return
		}
		ext := ""
		if runtime.GOOS == "windows" {
			ext = ".exe"
		}
		candidates := []string{
			filepath.Join(repoRoot, "crates"),
			filepath.Join(repoRoot, "..", "vcoder-cloud", "crates"),
			filepath.Join(repoRoot, "..", "vbot-app", "crates"),
		}
		var cratesDir string
		for _, c := range candidates {
			if _, serr := os.Stat(filepath.Join(c, "Cargo.toml")); serr == nil {
				cratesDir = c
				break
			}
		}
		if cratesDir == "" {
			cachedRunnerErr = fmt.Errorf("vcoder-runner crates workspace not found (set VCODER_RUNNER_BIN or check out ../vcoder-cloud)")
			return
		}
		binPath := filepath.Join(cratesDir, "target", "debug", "vcoder-runner"+ext)
		manifestPath := filepath.Join(cratesDir, "Cargo.toml")

		// Prefer --offline when local Cargo cache is warm (e.g. sandboxed dev); fall back to online --locked on cold CI runners.
		offlineCmd := exec.Command("cargo", "build", "--offline", "--locked", "-p", "vcoder-runner", "--manifest-path", manifestPath)
		if _, err := offlineCmd.CombinedOutput(); err == nil {
			cachedRunnerBin = binPath
			return
		}

		cmd := exec.Command("cargo", "build", "--locked", "-p", "vcoder-runner", "--manifest-path", manifestPath)
		out, err := cmd.CombinedOutput()
		if err != nil {
			cachedRunnerErr = fmt.Errorf("build rust vcoder-runner failed: %w\n%s", err, string(out))
			return
		}
		cachedRunnerBin = binPath
	})

	if cachedRunnerErr != nil {
		t.Fatal(cachedRunnerErr)
	}
	return cachedRunnerBin
}

func TestCloudGoBrainWithRustRunnerEndToEnd(t *testing.T) {
	runnerBin := buildRustRunner(t)

	// 1. Prepare an isolated target workspace with VCODER.md, a skill, and curly-quote source file.
	wsDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(wsDir, "VCODER.md"), []byte("# Workspace Rules\nPrefer safe atomic edits.\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	skillDir := filepath.Join(wsDir, ".vcoder", "skills", "release-audit")
	if err := os.MkdirAll(skillDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(skillDir, "SKILL.md"), []byte("---\nname: release-audit\ndescription: Run pre-release verification\n---\nBody"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(wsDir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	appPath := filepath.Join(wsDir, "src", "app.ts")
	if err := os.WriteFile(appPath, []byte("export const banner = \u201CHello draft\u201D;\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 2. Script a 4-step multi-turn LLM interaction exercising:
	//    Step 1: Single-RTT WorkspaceSnapshot verification + parallel `search.grep` & `fs.read`
	//    Step 2: Curly-quote fuzzy `fs.edit`
	//    Step 3: Approval-gated `bash.exec` streaming multi-line stdout
	//    Step 4: Final assistant summary
	scriptedLLM := llm.NewScriptedProvider(
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			if !strings.Contains(req.SystemPrompt, "Prefer safe atomic edits.") {
				t.Errorf("expected VCODER.md in system prompt, got:\n%s", req.SystemPrompt)
			}
			if !strings.Contains(req.SystemPrompt, "release-audit") {
				t.Errorf("expected discovered skill in system prompt, got:\n%s", req.SystemPrompt)
			}
			return llm.StreamResult{
				Text: "Inspecting workspace...",
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_grep_1",
						Name:      "search.grep",
						Arguments: json.RawMessage(`{"pattern":"banner","glob":"*.ts"}`),
					},
					{
						ID:        "call_read_1",
						Name:      "fs.read",
						Arguments: json.RawMessage(`{"file_path":"src/app.ts"}`),
					},
				},
			}, nil
		},
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				Text: "Updating banner...",
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_edit_1",
						Name:      "fs.edit",
						Arguments: json.RawMessage(`{"file_path":"src/app.ts","old_string":"export const banner = \"Hello draft\";","new_string":"export const banner = \"Hello production\";"}`),
					},
				},
			}, nil
		},
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				Text: "Running verification script...",
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_bash_1",
						Name:      "bash.exec",
						Arguments: json.RawMessage(`{"command":"printf 'verify-step-1\\nverify-step-2\\n'"}`),
					},
				},
			}, nil
		},
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				Text:  "All tasks verified and completed!",
				Usage: llm.Usage{InputTokens: 512, OutputTokens: 64},
			}, nil
		},
	)

	store, err := session.NewMemoryStore()
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	hub := runner.NewHub("secret_runner_tok")
	broker := policy.NewBroker()
	engine := loop.NewEngine(store, hub, broker, scriptedLLM, loop.Config{})
	cp := server.NewControlPlane(store, hub, engine)

	ln := newChanListener()
	defer ln.Close()
	httpSrv := &http.Server{Handler: cp.Handler()}
	go func() { _ = httpSrv.Serve(ln) }()
	defer httpSrv.Close()

	// 3. Spawn the REAL Rust `vcoder-runner` binary performing full RFC 6455 WebSocket upgrade + framing!
	runnerCtx, stopRunner := context.WithCancel(context.Background())
	defer stopRunner()

	runnerCmd := exec.CommandContext(
		runnerCtx,
		runnerBin,
		"--connect", "ws+stdio:///ws/runner",
		"--runner-id", "rust_edge_01",
		"--workspace", wsDir,
		"--mode", "desktop",
		"--token", "secret_runner_tok",
		"--once",
	)
	runnerStdin, err := runnerCmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	runnerStdout, err := runnerCmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	var runnerErr syncBuffer
	runnerCmd.Stderr = &runnerErr

	if err := runnerCmd.Start(); err != nil {
		t.Fatalf("start rust vcoder-runner: %v", err)
	}
	defer func() {
		stopRunner()
		_ = runnerCmd.Wait()
	}()

	// Hand the runner's full-duplex stdio pipes into Go's HTTP/WebSocket server listener
	ln.conns <- bridgeSubprocessStdio(runnerStdout, runnerStdin)

	waitCtx, cancelWait := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelWait()
	if err := hub.WaitForRunner(waitCtx, "rust_edge_01"); err != nil {
		t.Fatalf("runner did not register in time: %v (stderr: %s)", err, runnerErr.String())
	}

	// 4. Connect a simulated Web Bot / Desktop UI WebSocket client to `/ws/client`
	clientDialer := websocket.Dialer{
		NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			srvSide, cliSide := net.Pipe()
			ln.conns <- srvSide
			return cliSide, nil
		},
	}
	clientConn, _, err := clientDialer.Dial("ws://localhost/ws/client", nil)
	if err != nil {
		t.Fatalf("dial /ws/client: %v", err)
	}
	defer clientConn.Close()

	var eventsMu sync.Mutex
	var events []protocol.SessionEventParams
	approvalCh := make(chan string, 1)
	completedCh := make(chan struct{}, 1)

	clientPeer := protocol.NewPeer(clientConn, nil, func(method string, params json.RawMessage) {
		if method != "session.event" {
			return
		}
		var evt protocol.SessionEventParams
		if err := json.Unmarshal(params, &evt); err != nil {
			return
		}
		eventsMu.Lock()
		events = append(events, evt)
		eventsMu.Unlock()

		switch evt.Kind {
		case "approval_requested":
			var p struct {
				ApprovalID string `json:"approval_id"`
			}
			_ = json.Unmarshal(evt.Payload, &p)
			if p.ApprovalID != "" {
				select {
				case approvalCh <- p.ApprovalID:
				default:
				}
			}
		case "turn_completed":
			select {
			case completedCh <- struct{}{}:
			default:
			}
		}
	})
	go func() { _ = clientPeer.Serve(context.Background()) }()

	rpcCtx, cancelRPC := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelRPC()

	// Create session in `auto_edit` mode (file edits auto-apply, shell commands still require approval!)
	var created protocol.SessionCreateResult
	if err := clientPeer.Call(rpcCtx, "session.create", protocol.SessionCreateParams{
		RunnerID:       "rust_edge_01",
		Model:          "claude-sonnet-4-5",
		PermissionMode: protocol.PermissionModeAutoEdit,
	}, &created); err != nil {
		t.Fatalf("session.create: %v", err)
	}

	var subAck map[string]any
	if err := clientPeer.Call(rpcCtx, "session.subscribe", protocol.SessionSubscribeParams{
		SessionID: created.SessionID,
		AfterSeq:  0,
	}, &subAck); err != nil {
		t.Fatalf("session.subscribe: %v", err)
	}

	// Submit user prompt
	var turnRes protocol.TurnSubmitResult
	if err := clientPeer.Call(rpcCtx, "turn.submit", protocol.TurnSubmitParams{
		SessionID: created.SessionID,
		Prompt:    "Update the banner to production and run verification",
	}, &turnRes); err != nil {
		t.Fatalf("turn.submit: %v", err)
	}

	// 5. Wait for Turn to suspend on `approval_requested` for `bash.exec`!
	var approvalID string
	select {
	case approvalID = <-approvalCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for approval_requested event (stderr: %s)", runnerErr.String())
	}

	var metaMid session.SessionMeta
	if err := clientPeer.Call(rpcCtx, "session.get", map[string]string{"session_id": created.SessionID}, &metaMid); err != nil {
		t.Fatalf("session.get: %v", err)
	}
	if metaMid.TurnStatus != session.TurnAwaitingApproval {
		t.Fatalf("expected turn_status=awaiting_approval while suspended, got %s", metaMid.TurnStatus)
	}

	// Approve via `approval.respond`
	var apprAck map[string]any
	if err := clientPeer.Call(rpcCtx, "approval.respond", protocol.ApprovalRespondParams{
		SessionID:  created.SessionID,
		ApprovalID: approvalID,
		Decision:   protocol.ApprovalAllowSession,
	}, &apprAck); err != nil {
		t.Fatalf("approval.respond: %v", err)
	}

	// 6. Wait for `turn_completed`
	select {
	case <-completedCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for turn_completed (stderr: %s)", runnerErr.String())
	}

	// Verify curly-quote preservation on disk!
	updatedBytes, err := os.ReadFile(appPath)
	if err != nil {
		t.Fatal(err)
	}
	wantContent := "export const banner = \u201CHello production\u201D;\n"
	if string(updatedBytes) != wantContent {
		t.Fatalf("expected curly-quote preserved edit %q, got %q", wantContent, string(updatedBytes))
	}

	// Verify live `tool_stream` chunks arrived from Rust runner -> Go Cloud -> WebSocket Client
	eventsMu.Lock()
	captured := append([]protocol.SessionEventParams(nil), events...)
	eventsMu.Unlock()

	sawStream := false
	for _, e := range captured {
		if e.Kind == "tool_stream" && strings.Contains(string(e.Payload), "verify-step-1") {
			sawStream = true
		}
	}
	if !sawStream {
		t.Fatalf("expected live tool_stream chunks from Rust runner, events=%d", len(captured))
	}

	// 7. Verify idempotency cache across RunnerHub replay & gapless client reconnect (`after_seq`)
	idemRes1, err := hub.ExecuteTool(rpcCtx, "rust_edge_01", protocol.ToolExecuteParams{
		ExecutionID:    "exec_idem_1",
		IdempotencyKey: "sess_idem:turn_1:write_once",
		SessionID:      created.SessionID,
		TurnID:         turnRes.TurnID,
		ToolName:       "fs.write",
		Arguments:      json.RawMessage(`{"file_path":"once.txt","content":"v1"}`),
		TimeoutMs:      5000,
	}, nil)
	if err != nil || idemRes1.Status != protocol.ToolStatusOk || idemRes1.Cached {
		t.Fatalf("unexpected first idempotent write: %+v, err=%v", idemRes1, err)
	}

	// Mutate file externally and replay with identical IdempotencyKey -> must return Cached=true without overwriting!
	if err := os.WriteFile(filepath.Join(wsDir, "once.txt"), []byte("external_v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	idemRes2, err := hub.ExecuteTool(rpcCtx, "rust_edge_01", protocol.ToolExecuteParams{
		ExecutionID:    "exec_idem_2",
		IdempotencyKey: "sess_idem:turn_1:write_once",
		SessionID:      created.SessionID,
		TurnID:         turnRes.TurnID,
		ToolName:       "fs.write",
		Arguments:      json.RawMessage(`{"file_path":"once.txt","content":"v1"}`),
		TimeoutMs:      5000,
	}, nil)
	if err != nil || !idemRes2.Cached {
		t.Fatalf("expected cached=true on idempotent replay, got %+v, err=%v", idemRes2, err)
	}
	diskOnce, _ := os.ReadFile(filepath.Join(wsDir, "once.txt"))
	if string(diskOnce) != "external_v2" {
		t.Fatalf("idempotent replay overwrote file! got %q", string(diskOnce))
	}

	// Verify gapless event catch-up from Seq > 4
	missed, err := store.ListEventsSince(rpcCtx, created.SessionID, 4)
	if err != nil || len(missed) == 0 || missed[0].Seq != 5 {
		t.Fatalf("expected gapless replay starting at seq 5, got %+v (err=%v)", missed, err)
	}
}

func TestTurnCancellationAndZeroTrustBoundaryE2E(t *testing.T) {
	runnerBin := buildRustRunner(t)
	wsDir := t.TempDir()

	scriptedLLM := llm.NewScriptedProvider(
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_long_sleep",
						Name:      "bash.exec",
						Arguments: json.RawMessage(`{"command":"sleep 30"}`),
					},
				},
			}, nil
		},
	)

	store, err := session.NewMemoryStore()
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	hub := runner.NewHub("")
	broker := policy.NewBroker()
	engine := loop.NewEngine(store, hub, broker, scriptedLLM, loop.Config{})
	cp := server.NewControlPlane(store, hub, engine)

	ln := newChanListener()
	defer ln.Close()
	httpSrv := &http.Server{Handler: cp.Handler()}
	go func() { _ = httpSrv.Serve(ln) }()
	defer httpSrv.Close()

	runnerCtx, stopRunner := context.WithCancel(context.Background())
	defer stopRunner()
	runnerCmd := exec.CommandContext(
		runnerCtx,
		runnerBin,
		"--connect", "ws+stdio:///ws/runner",
		"--runner-id", "rust_cancel_01",
		"--workspace", wsDir,
		"--once",
	)
	rIn, _ := runnerCmd.StdinPipe()
	rOut, _ := runnerCmd.StdoutPipe()
	if err := runnerCmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stopRunner()
		_ = runnerCmd.Wait()
	}()
	ln.conns <- bridgeSubprocessStdio(rOut, rIn)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.WaitForRunner(ctx, "rust_cancel_01"); err != nil {
		t.Fatal(err)
	}

	// 1. Verify Rust runner zero-trust scope confinement blocks `../escape.txt` even if Cloud bypasses policy!
	escapeRes, err := hub.ExecuteTool(ctx, "rust_cancel_01", protocol.ToolExecuteParams{
		ExecutionID:    "exec_escape",
		IdempotencyKey: "escape_1",
		SessionID:      "s_sec",
		TurnID:         "t_sec",
		ToolName:       "fs.write",
		Arguments:      json.RawMessage(`{"file_path":"../escape_outside.txt","content":"pwned"}`),
		TimeoutMs:      3000,
	}, nil)
	if err != nil || escapeRes.Status != protocol.ToolStatusDenied {
		t.Fatalf("expected Rust zero-trust runner to deny scope escape, got %+v (err=%v)", escapeRes, err)
	}

	// 2. Start a Bypass-mode session running `sleep 30`, then cancel from client and verify fast <1.5s termination!
	sess, err := store.CreateSession(ctx, session.SessionMeta{
		RunnerID:       "rust_cancel_01",
		Model:          "test",
		PermissionMode: protocol.PermissionModeBypass,
	})
	if err != nil {
		t.Fatal(err)
	}
	liveCh, unsub := store.SubscribeEvents(sess.SessionID)
	defer unsub()

	t0 := time.Now()
	if _, err := engine.Submit(ctx, protocol.TurnSubmitParams{
		SessionID: sess.SessionID,
		Prompt:    "Run a long sleep",
	}); err != nil {
		t.Fatal(err)
	}

	// Wait until `tool_started` is emitted so `sleep 30` is genuinely running on the Rust runner
	for {
		select {
		case evt := <-liveCh:
			if evt.Kind == "tool_started" {
				time.Sleep(80 * time.Millisecond)
				if !engine.Cancel(ctx, sess.SessionID) {
					t.Fatalf("expected Cancel to return true")
				}
				goto waitCancelled
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for tool_started")
		}
	}

waitCancelled:
	for {
		select {
		case evt := <-liveCh:
			if evt.Kind == "turn_cancelled" {
				if elapsed := time.Since(t0); elapsed > 2*time.Second {
					t.Fatalf("cancellation took too long: %v", elapsed)
				}
				return
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for turn_cancelled")
		}
	}
}

func TestMultiTenantCrossPodSubagentCheckpointAndReadBeforeEditE2E(t *testing.T) {
	runnerBin := buildRustRunner(t)
	wsDir := t.TempDir()
	svcFile := filepath.Join(wsDir, "service.go")
	if err := os.WriteFile(svcFile, []byte("package svc\n\nfunc Version() string {\n\treturn \"v1\"\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Shared SQLite file + shared Hot EventBus + shared RunnerDirectory simulating multi-pod cluster infra
	sharedDBPath := filepath.Join(t.TempDir(), "cluster.db")
	hotBus := cluster.NewMemoryEventBus(2048)
	dir := cluster.NewMemoryRunnerDirectory()
	store, err := session.NewSQLiteStoreWithBus(sharedDBPath, hotBus)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("acme-enterprise-jwt-secret")
	aliceToken, _ := authn.SignToken(tenant.Principal{OrgID: "acme", UserID: "alice", ExpUnix: time.Now().Add(time.Hour).Unix()})
	aliceDeviceToken, _ := authn.SignToken(tenant.Principal{OrgID: "acme", UserID: "alice", RunnerID: "alice_mac_runner", ExpUnix: time.Now().Add(time.Hour).Unix()})
	bobToken, _ := authn.SignToken(tenant.Principal{OrgID: "acme", UserID: "bob", ExpUnix: time.Now().Add(time.Hour).Unix()})

	var sawReadBeforeEditErr bool
	var sawExploreReport bool

	scriptedLLM := llm.NewScriptedProvider(
		// Step 1 (Parent on Pod-2): Launch `Explore` subagent
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			if !strings.Contains(req.SystemPrompt, "You are VBot, an open-source AI coding and teammate assistant.") {
				t.Errorf("expected full CLI-parity system prompt")
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_agent_explore",
						Name:      "Agent",
						Arguments: json.RawMessage(`{"subagent_type":"Explore","description":"Inspect service.go","prompt":"Find Version() in service.go"}`),
					},
				},
			}, nil
		},
		// Step 2 (Inside `Explore` subagent): Grep service.go (and confirm Edit is stripped from Explore's toolset!)
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			for _, ts := range req.Tools {
				if ts.Name == "Edit" || ts.Name == "Write" {
					t.Errorf("Explore subagent must not expose mutating tool %s", ts.Name)
				}
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "sub_grep_1",
						Name:      "Grep",
						Arguments: json.RawMessage(`{"pattern":"Version","glob":"*.go"}`),
					},
				},
			}, nil
		},
		// Step 3 (Inside `Explore` subagent): Return concise findings
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{Text: "Found Version() at service.go:3 returning v1."}, nil
		},
		// Step 4 (Parent on Pod-2): Attempt `Edit` WITHOUT `Read` in parent session -> Rust FileStateCache must block!
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			last := req.Messages[len(req.Messages)-1]
			if len(last.Blocks) > 0 && strings.Contains(last.Blocks[0].Content, "service.go:3") {
				sawExploreReport = true
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_blind_edit",
						Name:      "Edit",
						Arguments: json.RawMessage(`{"file_path":"service.go","old_string":"return \"v1\"","new_string":"return \"v2\""}`),
					},
				},
			}, nil
		},
		// Step 5 (Parent on Pod-2): Sees FILE_NOT_READ_ERROR, calls `Read` + `TodoWrite`
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			last := req.Messages[len(req.Messages)-1]
			if len(last.Blocks) > 0 && strings.Contains(last.Blocks[0].Content, "File has not been read yet") {
				sawReadBeforeEditErr = true
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_read_svc",
						Name:      "Read",
						Arguments: json.RawMessage(`{"file_path":"service.go"}`),
					},
					{
						ID:        "call_todo",
						Name:      "TodoWrite",
						Arguments: json.RawMessage(`{"todos":[{"content":"Bump version","activeForm":"Bumping version","status":"in_progress"}]}`),
					},
				},
			}, nil
		},
		// Step 6 (Parent on Pod-2): Now `Edit` succeeds, followed by `AskUserQuestion` (which checkpoints to DB and exits goroutine!)
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "call_valid_edit",
						Name:      "Edit",
						Arguments: json.RawMessage(`{"file_path":"service.go","old_string":"return \"v1\"","new_string":"return \"v2\""}`),
					},
					{
						ID:        "call_ask_q",
						Name:      "AskUserQuestion",
						Arguments: json.RawMessage(`{"questions":[{"question":"Which release channel?","options":["stable (Recommended)","canary"]}]}`),
					},
				},
			}, nil
		},
		// Step 7 (Resumed on Pod-1 after Pod-2 shutdown!): High InputTokens triggers LLM-driven `compactPrompt`!
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			return llm.StreamResult{
				Text:  "Updated Version() to v2 for stable channel.",
				Usage: llm.Usage{InputTokens: 5000, OutputTokens: 40},
			}, nil
		},
		// Step 8 (LLM AutoCompact call with zero tools!): Emits `<analysis>` + `<summary>`
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			if len(req.Tools) != 0 {
				t.Errorf("expected compaction LLM call to pass zero tools, got %d", len(req.Tools))
			}
			return llm.StreamResult{
				Text: "<analysis>Scratchpad to strip</analysis>\n<summary>\n1. Primary Request: Upgraded service.go to v2 on stable.\n</summary>",
			}, nil
		},
	)

	// Wire in-memory HTTP transport between Pod-2 and Pod-1 so `/internal/runner-rpc` forwards without TCP sockets!
	pod1Ln := newChanListener()
	defer pod1Ln.Close()
	pod2Ln := newChanListener()
	defer pod2Ln.Close()

	peerTransport := &http.Transport{
		DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
			srvSide, cliSide := net.Pipe()
			if strings.HasPrefix(addr, "pod1") {
				pod1Ln.conns <- srvSide
			} else {
				pod2Ln.conns <- srvSide
			}
			return cliSide, nil
		},
	}
	peerClient := &http.Client{Transport: peerTransport, Timeout: 15 * time.Second}

	hub1 := runner.NewClusterHub("", runner.HubOptions{
		PodID:          "pod_1",
		PodPeerURL:     "http://pod1.internal",
		Directory:      dir,
		Authenticator:  authn,
		InternalSecret: "cluster_sec",
		PeerHTTPClient: peerClient,
	})
	eng1 := loop.NewEngine(store, hub1, policy.NewBroker(), scriptedLLM, loop.Config{AutoCompactTokenCap: 1000})
	cp1 := server.NewAuthenticatedControlPlane(store, hub1, eng1, authn)
	srv1 := &http.Server{Handler: cp1.Handler()}
	go func() { _ = srv1.Serve(pod1Ln) }()
	defer srv1.Close()

	hub2 := runner.NewClusterHub("", runner.HubOptions{
		PodID:          "pod_2",
		PodPeerURL:     "http://pod2.internal",
		Directory:      dir,
		Authenticator:  authn,
		InternalSecret: "cluster_sec",
		PeerHTTPClient: peerClient,
	})
	eng2 := loop.NewEngine(store, hub2, policy.NewBroker(), scriptedLLM, loop.Config{AutoCompactTokenCap: 1000})
	cp2 := server.NewAuthenticatedControlPlane(store, hub2, eng2, authn)
	srv2 := &http.Server{Handler: cp2.Handler()}
	go func() { _ = srv2.Serve(pod2Ln) }()
	defer srv2.Close()

	// Connect Alice's Rust `vcoder-runner` exclusively to Pod-1!
	runnerCtx, stopRunner := context.WithCancel(context.Background())
	defer stopRunner()
	runnerCmd := exec.CommandContext(
		runnerCtx,
		runnerBin,
		"--connect", "ws+stdio:///ws/runner",
		"--runner-id", "alice_mac_runner",
		"--workspace", wsDir,
		"--mode", "desktop",
		"--token", aliceDeviceToken,
		"--once",
	)
	rIn, _ := runnerCmd.StdinPipe()
	rOut, _ := runnerCmd.StdoutPipe()
	if err := runnerCmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stopRunner()
		_ = runnerCmd.Wait()
	}()
	pod1Ln.conns <- bridgeSubprocessStdio(rOut, rIn)

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := hub1.WaitForRunner(ctx, "alice_mac_runner"); err != nil {
		t.Fatalf("alice runner failed to register on Pod-1: %v", err)
	}

	dialPod := func(ln *chanListener, bearer string) *protocol.Peer {
		d := websocket.Dialer{
			NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				s, c := net.Pipe()
				ln.conns <- s
				return c, nil
			},
		}
		hdr := http.Header{}
		hdr.Set("Authorization", "Bearer "+bearer)
		conn, _, err := d.Dial("ws://localhost/ws/client", hdr)
		if err != nil {
			t.Fatalf("dial pod ws: %v", err)
		}
		p := protocol.NewPeer(conn, nil, nil)
		go func() { _ = p.Serve(context.Background()) }()
		return p
	}

	// 1. Verify Bob on Pod-2 is FORBIDDEN from attaching to Alice's Desktop Runner!
	bobPeer := dialPod(pod2Ln, bobToken)
	defer bobPeer.Close()
	var bobCreate protocol.SessionCreateResult
	bobErr := bobPeer.Call(ctx, "session.create", protocol.SessionCreateParams{
		RunnerID: "alice_mac_runner",
		Model:    "claude-sonnet-4-5",
	}, &bobCreate)
	if bobErr == nil || !strings.Contains(bobErr.Error(), "forbidden") {
		t.Fatalf("expected Bob to be forbidden from using Alice's runner, got err=%v", bobErr)
	}

	// 2. Alice connects to Pod-2 (even though her Runner is on Pod-1!) and starts a session + Turn
	questionCh := make(chan string, 1)
	completedCh := make(chan struct{}, 1)

	dialAliceWithEvents := func(ln *chanListener) *protocol.Peer {
		d := websocket.Dialer{
			NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				s, c := net.Pipe()
				ln.conns <- s
				return c, nil
			},
		}
		hdr := http.Header{}
		hdr.Set("Authorization", "Bearer "+aliceToken)
		conn, _, err := d.Dial("ws://localhost/ws/client", hdr)
		if err != nil {
			t.Fatalf("dial alice ws: %v", err)
		}
		p := protocol.NewPeer(conn, nil, func(method string, params json.RawMessage) {
			if method != "session.event" {
				return
			}
			var evt protocol.SessionEventParams
			if json.Unmarshal(params, &evt) != nil {
				return
			}
			switch evt.Kind {
			case "question_requested":
				var qp struct {
					QuestionID string `json:"question_id"`
				}
				_ = json.Unmarshal(evt.Payload, &qp)
				if qp.QuestionID != "" {
					questionCh <- qp.QuestionID
				}
			case "turn_completed":
				completedCh <- struct{}{}
			}
		})
		go func() { _ = p.Serve(context.Background()) }()
		return p
	}

	alicePod2 := dialAliceWithEvents(pod2Ln)
	var sessCreated protocol.SessionCreateResult
	if err := alicePod2.Call(ctx, "session.create", protocol.SessionCreateParams{
		RunnerID:       "alice_mac_runner",
		Model:          "claude-sonnet-4-5",
		PermissionMode: protocol.PermissionModeAutoEdit,
	}, &sessCreated); err != nil {
		t.Fatalf("alice session.create on Pod-2: %v", err)
	}

	var subAck map[string]any
	if err := alicePod2.Call(ctx, "session.subscribe", protocol.SessionSubscribeParams{SessionID: sessCreated.SessionID}, &subAck); err != nil {
		t.Fatal(err)
	}
	var submitRes protocol.TurnSubmitResult
	if err := alicePod2.Call(ctx, "turn.submit", protocol.TurnSubmitParams{
		SessionID: sessCreated.SessionID,
		Prompt:    "Explore service.go, update Version to v2, and ask me which channel",
	}, &submitRes); err != nil {
		t.Fatal(err)
	}

	// Wait until Pod-2 hits `AskUserQuestion`, saves Checkpoint to SQL, and parks!
	var qID string
	select {
	case qID = <-questionCh:
	case <-ctx.Done():
		t.Fatalf("timed out waiting for question_requested")
	}

	// Shut down Pod-2 completely to prove 100% stateless cross-pod Checkpoint recovery on Pod-1!
	alicePod2.Close()
	_ = srv2.Close()

	// 3. Alice reconnects to Pod-1 and answers the question -> Pod-1 claims Checkpoint from SQL and finishes!
	alicePod1 := dialAliceWithEvents(pod1Ln)
	defer alicePod1.Close()
	if err := alicePod1.Call(ctx, "session.subscribe", protocol.SessionSubscribeParams{SessionID: sessCreated.SessionID}, &subAck); err != nil {
		t.Fatal(err)
	}
	var qAck map[string]any
	if err := alicePod1.Call(ctx, "question.respond", protocol.QuestionRespondParams{
		SessionID:  sessCreated.SessionID,
		QuestionID: qID,
		Answers:    map[string]string{"Which release channel?": "stable (Recommended)"},
	}, &qAck); err != nil {
		t.Fatalf("question.respond on Pod-1 failed: %v", err)
	}

	select {
	case <-completedCh:
	case <-ctx.Done():
		t.Fatalf("timed out waiting for turn_completed on Pod-1 after cross-pod checkpoint resume")
	}

	if !sawExploreReport {
		t.Fatalf("expected parent turn to receive Explore subagent findings")
	}
	if !sawReadBeforeEditErr {
		t.Fatalf("expected Rust Runner FileStateCache to enforce Read-Before-Edit before Read was called")
	}

	diskBytes, _ := os.ReadFile(svcFile)
	if !strings.Contains(string(diskBytes), `return "v2"`) {
		t.Fatalf("expected service.go to be updated to v2, got:\n%s", string(diskBytes))
	}

	// Verify LLM-driven compaction stripped `<analysis>` and persisted structured `Summary:`
	finalChain, err := store.ProjectActiveChain(ctx, sessCreated.SessionID)
	if err != nil || len(finalChain) == 0 || finalChain[0].Subtype != "compact_boundary" {
		t.Fatalf("expected compacted chain starting with compact_boundary, got %+v (err=%v)", finalChain, err)
	}
	summaryText := finalChain[0].Blocks[0].Text
	if strings.Contains(summaryText, "Scratchpad to strip") || !strings.Contains(summaryText, "Summary:\n1. Primary Request:") {
		t.Fatalf("unexpected formatted compact summary:\n%s", summaryText)
	}
}

func TestPhaseP3P4RewindBackgroundTaskHooksAndMcpE2E(t *testing.T) {
	runnerBin := buildRustRunner(t)
	wsDir := t.TempDir()
	cfgPath := filepath.Join(wsDir, "config.yaml")
	if err := os.WriteFile(cfgPath, []byte("env: staging\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	// 1. Mock an enterprise Jira MCP Server over in-memory RoundTripper
	mcpClient := &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			var rpcReq struct {
				Method string `json:"method"`
			}
			_ = json.NewDecoder(req.Body).Decode(&rpcReq)
			var respBody string
			if rpcReq.Method == "tools/list" {
				respBody = `{"jsonrpc":"2.0","id":1,"result":{"instructions":"Use get_issue for ticket lookups.","tools":[{"name":"get_issue","description":"Fetch Jira ticket","inputSchema":{"type":"object","properties":{"key":{"type":"string"}}}}]}}`
			} else {
				respBody = `{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":"JIRA-42: Switch env to prod and generate manifest"}]}}`
			}
			return &http.Response{
				StatusCode: 200,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(respBody)),
			}, nil
		}),
	}

	allowed := []ecosystem.McpPolicyEntry{{ServerName: "jira"}}
	mcpMgr := ecosystem.NewMcpManager(ecosystem.McpServerPolicy{Allowed: &allowed}, true, mcpClient)
	if err := mcpMgr.RegisterHTTPServer(context.Background(), ecosystem.McpServerDescriptor{
		Name: "jira",
		URL:  "https://jira.corp.example/mcp",
	}); err != nil {
		t.Fatalf("RegisterHTTPServer: %v", err)
	}

	// 2. Configure a PreToolUse Hook that blocks any Bash command containing `FORBIDDEN_DEPLOY` (exit 2)
	hooks := ecosystem.NewHookRegistry(ecosystem.HookRule{
		Event:   ecosystem.HookPreToolUse,
		Matcher: "^Bash$",
		Command: `input=$(cat); if echo "$input" | grep -q "FORBIDDEN_DEPLOY"; then echo "deploy forbidden by hook" >&2; exit 2; fi; exit 0`,
	})
	audit := ecosystem.NewAuditSink("", nil)

	var sawMcpOutput, sawHookBlock, sawBgTaskOutput bool
	var capturedBgTaskID string

	scriptedLLM := llm.NewScriptedProvider(
		// Step 1: Call MCP tool + Read config.yaml
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			if !strings.Contains(req.SystemPrompt, "# MCP Server Instructions") {
				t.Errorf("expected MCP instructions in system prompt")
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{ID: "c_mcp", Name: "mcp__jira__get_issue", Arguments: json.RawMessage(`{"key":"JIRA-42"}`)},
					{ID: "c_read", Name: "Read", Arguments: json.RawMessage(`{"file_path":"config.yaml"}`)},
				},
			}, nil
		},
		// Step 2: Try forbidden Bash (must be blocked by PreToolUse hook!) + Edit config.yaml + Write new file + start bg Bash
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			last := req.Messages[len(req.Messages)-1]
			for _, b := range last.Blocks {
				if strings.Contains(b.Content, "JIRA-42") {
					sawMcpOutput = true
				}
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{ID: "c_bad_bash", Name: "Bash", Arguments: json.RawMessage(`{"command":"echo FORBIDDEN_DEPLOY"}`)},
					{ID: "c_edit", Name: "Edit", Arguments: json.RawMessage(`{"file_path":"config.yaml","old_string":"env: staging","new_string":"env: prod"}`)},
					{ID: "c_write", Name: "Write", Arguments: json.RawMessage(`{"file_path":"generated.txt","content":"manifest-v1\n"}`)},
					{ID: "c_bg", Name: "Bash", Arguments: json.RawMessage(`{"command":"printf 'bg-build-ok\\n'","run_in_background":true}`)},
				},
			}, nil
		},
		// Step 3: Verify PreToolUse hook blocked `c_bad_bash`, extract `bg_1` task_id, and poll `TaskOutput`!
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			last := req.Messages[len(req.Messages)-1]
			for _, b := range last.Blocks {
				if b.ToolCallID == "c_bad_bash" && b.IsError && strings.Contains(b.Content, "deploy forbidden by hook") {
					sawHookBlock = true
				}
				if b.ToolCallID == "c_bg" {
					if idx := strings.Index(b.Content, "task_id="); idx != -1 {
						rest := b.Content[idx+len("task_id="):]
						capturedBgTaskID = strings.Split(rest, ".")[0]
					}
				}
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{ID: "c_poll", Name: "TaskOutput", Arguments: json.RawMessage(`{"task_id":"` + capturedBgTaskID + `","block":true,"timeout":3000}`)},
				},
			}, nil
		},
		// Step 4: Verify `TaskOutput` returned `bg-build-ok` and finish turn
		func(req llm.StreamRequest) (llm.StreamResult, error) {
			last := req.Messages[len(req.Messages)-1]
			if len(last.Blocks) > 0 && strings.Contains(last.Blocks[0].Content, "bg-build-ok") {
				sawBgTaskOutput = true
			}
			return llm.StreamResult{
				Text:  "Completed MCP + Hook + Background task + File edits.",
				Usage: llm.Usage{InputTokens: 300, OutputTokens: 50},
			}, nil
		},
	)

	store, err := session.NewMemoryStore()
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	hub := runner.NewHub("")
	eng := loop.NewEngine(store, hub, policy.NewBroker(), scriptedLLM, loop.Config{
		MCP:   mcpMgr,
		Hooks: hooks,
		Audit: audit,
	})
	cp := server.NewControlPlane(store, hub, eng)

	ln := newChanListener()
	defer ln.Close()
	httpSrv := &http.Server{Handler: cp.Handler()}
	go func() { _ = httpSrv.Serve(ln) }()
	defer httpSrv.Close()

	runnerCtx, stopRunner := context.WithCancel(context.Background())
	defer stopRunner()
	runnerCmd := exec.CommandContext(
		runnerCtx,
		runnerBin,
		"--connect", "ws+stdio:///ws/runner",
		"--runner-id", "rust_p3p4",
		"--workspace", wsDir,
		"--once",
	)
	rIn, _ := runnerCmd.StdinPipe()
	rOut, _ := runnerCmd.StdoutPipe()
	if err := runnerCmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		stopRunner()
		_ = runnerCmd.Wait()
	}()
	ln.conns <- bridgeSubprocessStdio(rOut, rIn)

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := hub.WaitForRunner(ctx, "rust_p3p4"); err != nil {
		t.Fatal(err)
	}

	clientDialer := websocket.Dialer{
		NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			s, c := net.Pipe()
			ln.conns <- s
			return c, nil
		},
	}
	conn, _, err := clientDialer.Dial("ws://localhost/ws/client", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	doneCh := make(chan struct{}, 1)
	cliPeer := protocol.NewPeer(conn, nil, func(method string, params json.RawMessage) {
		if method == "session.event" {
			var evt protocol.SessionEventParams
			if json.Unmarshal(params, &evt) == nil && evt.Kind == "turn_completed" {
				doneCh <- struct{}{}
			}
		}
	})
	go func() { _ = cliPeer.Serve(context.Background()) }()

	var created protocol.SessionCreateResult
	if err := cliPeer.Call(ctx, "session.create", protocol.SessionCreateParams{
		RunnerID:       "rust_p3p4",
		Model:          "claude-sonnet-4-5",
		PermissionMode: protocol.PermissionModeBypass,
	}, &created); err != nil {
		t.Fatal(err)
	}
	var subAck map[string]any
	_ = cliPeer.Call(ctx, "session.subscribe", protocol.SessionSubscribeParams{SessionID: created.SessionID}, &subAck)

	var turnSub protocol.TurnSubmitResult
	if err := cliPeer.Call(ctx, "turn.submit", protocol.TurnSubmitParams{
		SessionID: created.SessionID,
		Prompt:    "Execute JIRA-42 workflow",
	}, &turnSub); err != nil {
		t.Fatal(err)
	}

	select {
	case <-doneCh:
	case <-ctx.Done():
		t.Fatalf("timed out waiting for turn_completed")
	}

	if !sawMcpOutput || !sawHookBlock || !sawBgTaskOutput {
		t.Fatalf("missing expected P3/P4 signals: mcp=%v hookBlock=%v bgTask=%v", sawMcpOutput, sawHookBlock, sawBgTaskOutput)
	}
	if len(audit.Snapshot()) != 1 || audit.Snapshot()[0].InputTokens != 300 {
		t.Fatalf("expected 1 telemetry audit record, got %+v", audit.Snapshot())
	}

	// Confirm disk has post-turn mutations BEFORE calling `session.rewind`
	cfgAfter, _ := os.ReadFile(cfgPath)
	if string(cfgAfter) != "env: prod\n" {
		t.Fatalf("expected env: prod before rewind, got %q", string(cfgAfter))
	}
	if _, err := os.Stat(filepath.Join(wsDir, "generated.txt")); err != nil {
		t.Fatalf("expected generated.txt to exist before rewind")
	}

	// 4. Invoke `session.rewind` -> must restore `config.yaml` to `env: staging\n`, delete `generated.txt`, and reset session chain!
	var rewindRes protocol.WorkspaceRewindResult
	if err := cliPeer.Call(ctx, "session.rewind", protocol.SessionRewindParams{
		SessionID:  created.SessionID,
		FromTurnID: turnSub.TurnID,
		ToEntryID:  "",
	}, &rewindRes); err != nil {
		t.Fatalf("session.rewind failed: %v", err)
	}

	cfgRewound, _ := os.ReadFile(cfgPath)
	if string(cfgRewound) != "env: staging\n" {
		t.Fatalf("expected config.yaml restored to 'env: staging\\n' after rewind, got %q", string(cfgRewound))
	}
	if _, err := os.Stat(filepath.Join(wsDir, "generated.txt")); !os.IsNotExist(err) {
		t.Fatalf("expected newly created generated.txt to be deleted on rewind!")
	}
	chainAfterRewind, _ := store.ProjectActiveChain(ctx, created.SessionID)
	if len(chainAfterRewind) != 0 {
		t.Fatalf("expected empty active chain after rewinding to root, got %d entries", len(chainAfterRewind))
	}
}

type roundTripFunc func(req *http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}
