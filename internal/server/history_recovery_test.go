package server

import (
	"context"
	"encoding/json"
	"github.com/curu-labs/vbot-controld/internal/office"
	sessionsqlite "github.com/curu-labs/vbot-controld/internal/storage/sqlite"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/agent-core/cluster"
	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/queue"
	"github.com/curu-labs/agent-core/runner"
	"github.com/curu-labs/agent-core/session"
	"github.com/curu-labs/agent-core/tenant"
	"github.com/gorilla/websocket"
)

type inprocPipeListener struct {
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func newInprocPipeListener() *inprocPipeListener {
	return &inprocPipeListener{
		conns:  make(chan net.Conn, 16),
		closed: make(chan struct{}),
	}
}

func (l *inprocPipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *inprocPipeListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *inprocPipeListener) Addr() net.Addr {
	return &net.UnixAddr{Name: "inproc-recovery", Net: "unix"}
}

func startInprocServer(t *testing.T, handler http.Handler) (*inprocPipeListener, func()) {
	t.Helper()
	ln := newInprocPipeListener()
	srv := &http.Server{Handler: handler}
	go func() { _ = srv.Serve(ln) }()
	cleanup := func() {
		_ = ln.Close()
		_ = srv.Close()
	}
	return ln, cleanup
}

func dialInprocWS(t *testing.T, ln *inprocPipeListener, path, token string) *websocket.Conn {
	t.Helper()
	dialer := websocket.Dialer{
		NetDialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
			clientSide, serverSide := net.Pipe()
			ln.conns <- serverSide
			return clientSide, nil
		},
	}
	hdr := http.Header{}
	if token != "" {
		hdr.Set("Authorization", "Bearer "+token)
	}
	conn, _, err := dialer.Dial("ws://inproc.local"+path, hdr)
	if err != nil {
		t.Fatalf("dial inproc ws %s: %v", path, err)
	}
	return conn
}

func TestSessionHistoryConsistentRecoveryBoundaryAndDedupedSubscribe(t *testing.T) {
	// Tiny hotBus ring (capacity 3) proves `session.history` folds change ledger + checkpoints
	// from cold SQL `events` even after early turn events are evicted from the hot ring.
	dbPath := filepath.Join(t.TempDir(), "recovery.db")
	store, err := sessionsqlite.Open(dbPath, cluster.NewMemoryEventBus(3))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("recovery-boundary-secret")
	owner := tenant.Principal{
		OrgID:   "org_acme",
		UserID:  "user_alice",
		ExpUnix: time.Now().Add(time.Hour).Unix(),
	}
	token, err := authn.SignToken(owner)
	if err != nil {
		t.Fatal(err)
	}
	ctx := tenant.WithPrincipal(context.Background(), owner)

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	eng := office.MustNewEngine(store, hub, noopProvider{}, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
	handler := cp.Handler()
	ln, cleanup := startInprocServer(t, handler)
	defer cleanup()

	meta, err := store.CreateSession(ctx, session.SessionMeta{
		OrgID:          owner.OrgID,
		UserID:         owner.UserID,
		RunnerID:       "runner-alice",
		Model:          "claude-sonnet-4-6",
		PermissionMode: protocol.PermissionMode("default"),
	})
	if err != nil {
		t.Fatal(err)
	}
	sid := meta.SessionID

	// Turn 1: user entry + edit src/a.ts + assistant entry
	evStart1, _ := store.AppendEvent(ctx, sid, "turn-1", "turn_started", map[string]any{"entry_id": "u1", "prompt": "edit a"})
	u1, err := store.AppendEntry(ctx, session.Entry{
		ID:        "u1",
		SessionID: sid,
		TurnID:    "turn-1",
		EventSeq:  evStart1.Seq,
		Role:      session.RoleUser,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "edit a"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	diffA1 := "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-v0\n+v1\n"
	_, _ = store.AppendEvent(ctx, sid, "turn-1", "tool_finished", map[string]any{
		"tool_call_id": "call_w1",
		"tool_name":    "fs.edit",
		"status":       "ok",
		"file_path":    "src/a.ts",
		"unified_diff": diffA1,
	})
	evEnd1, _ := store.AppendEvent(ctx, sid, "turn-1", "turn_completed", map[string]any{})
	a1, err := store.AppendEntry(ctx, session.Entry{
		ID:        "a1",
		ParentID:  u1.ID,
		SessionID: sid,
		TurnID:    "turn-1",
		EventSeq:  evEnd1.Seq,
		Role:      session.RoleAssistant,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "updated to v1"}},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Turn 2: modify src/a.ts -> v2, create src/temp.ts, delete src/legacy.ts, then rewind src/a.ts & src/temp.ts
	diffA2 := "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-v1\n+v2\n"
	_, _ = store.AppendEvent(ctx, sid, "turn-2", "tool_finished", map[string]any{
		"tool_call_id": "call_w2",
		"tool_name":    "fs.edit",
		"status":       "ok",
		"unified_diff": diffA2,
	})
	_, _ = store.AppendEvent(ctx, sid, "turn-2", "tool_finished", map[string]any{
		"tool_call_id": "call_new",
		"tool_name":    "fs.write",
		"status":       "ok",
		"unified_diff": "--- /dev/null\n+++ b/src/temp.ts\n@@ -0,0 +1 @@\n+export const tmp = 1;\n",
	})
	diffDeleted := "--- a/src/legacy.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-legacy\n"
	_, _ = store.AppendEvent(ctx, sid, "turn-2", "tool_finished", map[string]any{
		"tool_call_id": "call_del",
		"tool_name":    "fs.write",
		"status":       "ok",
		"unified_diff": diffDeleted,
	})
	_, _ = store.AppendEvent(ctx, sid, "", "session_rewound", map[string]any{
		"from_turn_id":      "turn-2",
		"turn_ids":          []string{"turn-2"},
		"rewind_code":       true,
		"restored_files":    []string{"src/a.ts"},
		"deleted_new_files": []string{"src/temp.ts"},
	})

	// Evict hotBus ring (capacity 3) with filler events before Turn 3 parks on approval.
	for i := 0; i < 6; i++ {
		_, _ = store.AppendEvent(ctx, sid, "turn-filler", "thinking_delta", map[string]any{"delta": "."})
	}

	// Turn 3: start active turn, commit user entry u3, enqueue 2 follow-up messages, and park on approval gate.
	started, err := store.TryStartTurn(ctx, sid, "turn-3")
	if err != nil || !started {
		t.Fatalf("TryStartTurn failed: started=%v err=%v", started, err)
	}
	evStart3, _ := store.AppendEvent(ctx, sid, "turn-3", "turn_started", map[string]any{"entry_id": "u3", "prompt": "search docs"})
	_, err = store.AppendEntry(ctx, session.Entry{
		ID:        "u3",
		ParentID:  a1.ID,
		SessionID: sid,
		TurnID:    "turn-3",
		EventSeq:  evStart3.Seq,
		Role:      session.RoleUser,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "search docs"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.QueueIfBusy(ctx, sid, queue.QueuedItem{UUID: "q_next", Prompt: "queued next", Priority: protocol.PriorityNext}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.QueueIfBusy(ctx, sid, queue.QueuedItem{UUID: "q_now", Prompt: "queued urgent", Priority: protocol.PriorityNow}); err != nil {
		t.Fatal(err)
	}
	if err := store.SaveCheckpoint(ctx, session.TurnCheckpoint{
		GateID:          "appr_web_1",
		GateKind:        "approval",
		SessionID:       sid,
		OrgID:           owner.OrgID,
		UserID:          owner.UserID,
		TurnID:          "turn-3",
		Iteration:       1,
		Reason:          "Outbound web search requires approval",
		OutboundRequest: json.RawMessage(`{"destination":"web_search","query":"vcoder recovery"}`),
		CompletedResults: []session.ContentBlock{
			{Type: "tool_result", ToolCallID: "call_read_ok", Content: "1\tconst v = 1;"},
		},
		GatedCall: session.PendingToolCall{
			ID:        "call_ws_1",
			Name:      "WebSearch",
			Arguments: json.RawMessage(`{"query":"vcoder recovery"}`),
		},
		RemainingCalls: []session.PendingToolCall{
			{ID: "call_after_1", Name: "fs.read", Arguments: json.RawMessage(`{"file_path":"README.md"}`)},
		},
		CreatedAtMs: time.Now().UnixMilli(),
	}); err != nil {
		t.Fatal(err)
	}

	// Query `session.history` and verify atomic recovery snapshot.
	histFrame := callRPC(t, handler, token, "session.history", map[string]any{"session_id": sid})
	if histFrame.Error != nil {
		t.Fatalf("session.history failed: %+v", histFrame.Error)
	}
	var snap struct {
		Session        session.SessionMeta           `json:"session"`
		Entries        []session.Entry               `json:"entries"`
		LastSeq        uint64                        `json:"last_seq"`
		PendingGate    *PendingGateView              `json:"pending_gate"`
		Queue          []QueuedMessageView           `json:"queue"`
		Changes        SessionChangesSnapshot        `json:"changes"`
		InflightEvents []protocol.SessionEventParams `json:"inflight_events"`
	}
	if err := json.Unmarshal(histFrame.Result, &snap); err != nil {
		t.Fatalf("decode history snapshot: %v", err)
	}
	if snap.Session.TurnStatus != session.TurnAwaitingApproval {
		t.Fatalf("expected awaiting_approval, got %s", snap.Session.TurnStatus)
	}
	if snap.PendingGate == nil || snap.PendingGate.GateID != "appr_web_1" || snap.PendingGate.Reason == "" || len(snap.PendingGate.OutboundRequest) == 0 {
		t.Fatalf("unexpected pending_gate: %+v", snap.PendingGate)
	}
	if len(snap.Queue) != 2 || snap.Queue[0].ID != "q_now" || snap.Queue[1].ID != "q_next" {
		t.Fatalf("expected priority-ordered queue [q_now, q_next], got %+v", snap.Queue)
	}
	if len(snap.Changes.Ledger) != 2 {
		t.Fatalf("expected 2 surviving ledger items (src/a.ts + deleted src/legacy.ts), got %+v", snap.Changes.Ledger)
	}
	if snap.Changes.Ledger[0].Path != "src/a.ts" || snap.Changes.Ledger[0].Added != 1 || snap.Changes.Diffs["src/a.ts"] != diffA1 {
		t.Fatalf("expected src/a.ts rolled back to diffA1, got ledger=%+v diff=%q", snap.Changes.Ledger[0], snap.Changes.Diffs["src/a.ts"])
	}
	if snap.Changes.Ledger[1].Path != "src/legacy.ts" || snap.Changes.Ledger[1].ChangeType != "deleted" {
		t.Fatalf("expected deleted src/legacy.ts retained after partial rewind, got %+v", snap.Changes.Ledger[1])
	}

	// Publish a gap event between `session.history` and `session.subscribe(after_seq: snap.LastSeq)`.
	gapEvt, err := store.AppendEvent(ctx, sid, "turn-3", "approval_resolved", map[string]any{"tool_call_id": "call_ws_1"})
	if err != nil {
		t.Fatal(err)
	}

	wsConn := dialInprocWS(t, ln, "/ws/client", token)
	defer wsConn.Close()
	_ = wsConn.SetReadDeadline(time.Now().Add(3 * time.Second))

	if err := wsConn.WriteJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      "sub_1",
		"method":  "session.subscribe",
		"params":  map[string]any{"session_id": sid, "after_seq": snap.LastSeq},
	}); err != nil {
		t.Fatal(err)
	}

	var replayed []protocol.SessionEventParams
	for {
		var f protocol.RawFrame
		if err := wsConn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "session.event" {
			var ev protocol.SessionEventParams
			_ = json.Unmarshal(f.Params, &ev)
			replayed = append(replayed, ev)
			continue
		}
		break
	}
	if len(replayed) != 1 || replayed[0].Seq != gapEvt.Seq {
		t.Fatalf("expected exactly 1 gap event (seq %d), got %+v", gapEvt.Seq, replayed)
	}

	// Re-subscribing on the SAME WebSocket peer must cancel the prior forwarder so live events arrive ONCE.
	if err := wsConn.WriteJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      "sub_2",
		"method":  "session.subscribe",
		"params":  map[string]any{"session_id": sid, "after_seq": gapEvt.Seq},
	}); err != nil {
		t.Fatal(err)
	}
	for {
		var f protocol.RawFrame
		if err := wsConn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if string(f.ID) == `"sub_2"` {
			break
		}
	}

	live1, _ := store.AppendEvent(ctx, sid, "turn-3", "text_delta", map[string]any{"delta": "hello"})
	live2, _ := store.AppendEvent(ctx, sid, "turn-3", "text_delta", map[string]any{"delta": " world"})

	var gotSeqs []uint64
	for len(gotSeqs) < 2 {
		var f protocol.RawFrame
		if err := wsConn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "session.event" {
			var ev protocol.SessionEventParams
			_ = json.Unmarshal(f.Params, &ev)
			gotSeqs = append(gotSeqs, ev.Seq)
		}
	}
	if gotSeqs[0] != live1.Seq || gotSeqs[1] != live2.Seq {
		t.Fatalf("expected deduplicated live seqs [%d, %d], got %v (duplicate forwarder leak!)", live1.Seq, live2.Seq, gotSeqs)
	}
}

// waitRunnerPublished waits until the hub has published a registered runner.
// Hub writes the runner.register response before publishing to h.runners, so
// callers racing right after register can otherwise observe runner offline.
func waitRunnerPublished(t *testing.T, hub *runner.Hub, runnerID string) {
	t.Helper()
	waitCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := hub.WaitForRunner(waitCtx, runnerID); err != nil {
		t.Fatalf("wait for runner %q to be published: %v", runnerID, err)
	}
}

func TestSessionRewindBusyGuardAndSelectiveModes(t *testing.T) {
	store, err := session.NewMemoryStore(), error(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("rewind-modes-secret")
	owner := tenant.Principal{OrgID: "org_1", UserID: "user_1", ExpUnix: time.Now().Add(time.Hour).Unix()}
	token, _ := authn.SignToken(owner)
	runnerToken, _ := authn.SignToken(tenant.Principal{
		OrgID:    "org_1",
		UserID:   "user_1",
		RunnerID: "runner-rw",
		ExpUnix:  time.Now().Add(time.Hour).Unix(),
	})
	ctx := tenant.WithPrincipal(context.Background(), owner)

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	eng := office.MustNewEngine(store, hub, noopProvider{}, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
	handler := cp.Handler()
	ln, cleanup := startInprocServer(t, handler)
	defer cleanup()

	// Connect an in-process mock runner over `net.Pipe()` to verify `workspace.rewind` params & failed_files.
	runnerWS := dialInprocWS(t, ln, "/ws/runner", runnerToken)
	defer runnerWS.Close()

	var rewindCalls []protocol.WorkspaceRewindParams
	var rewindMu sync.Mutex
	runnerPeer := protocol.NewPeer(runnerWS, func(_ context.Context, method string, params json.RawMessage) (any, *protocol.RpcError) {
		if method == "workspace.rewind" {
			var p protocol.WorkspaceRewindParams
			_ = json.Unmarshal(params, &p)
			rewindMu.Lock()
			rewindCalls = append(rewindCalls, p)
			rewindMu.Unlock()
			return protocol.WorkspaceRewindResult{
				RestoredFiles:   []string{"src/kept.ts"},
				DeletedNewFiles: []string{"src/new.ts"},
				FailedFiles:     [][2]string{{"src/locked.ts", "permission denied"}},
			}, nil
		}
		return map[string]any{}, nil
	}, nil)
	runnerCtx, cancelRunner := context.WithCancel(context.Background())
	defer cancelRunner()
	go func() { _ = runnerPeer.Serve(runnerCtx) }()

	var regRes protocol.RunnerRegisterResult
	if err := runnerPeer.Call(ctx, "runner.register", protocol.RunnerRegisterParams{
		RunnerID:      "runner-rw",
		Hostname:      "mock-runner",
		Mode:          protocol.RunnerModeDesktopLocal,
		OS:            "darwin",
		Arch:          "arm64",
		WorkspaceRoot: "/tmp/ws",
	}, &regRes); err != nil {
		t.Fatalf("runner.register failed: %v", err)
	}
	waitRunnerPublished(t, hub, "runner-rw")

	meta, err := store.CreateSession(ctx, session.SessionMeta{
		OrgID:    owner.OrgID,
		UserID:   owner.UserID,
		RunnerID: "runner-rw",
	})
	if err != nil {
		t.Fatal(err)
	}
	sid := meta.SessionID

	u1, _ := store.AppendEntry(ctx, session.Entry{ID: "e_u1", SessionID: sid, TurnID: "turn-1", Role: session.RoleUser, Blocks: []session.ContentBlock{{Type: "text", Text: "1"}}})
	a1, _ := store.AppendEntry(ctx, session.Entry{ID: "e_a1", ParentID: u1.ID, SessionID: sid, TurnID: "turn-1", Role: session.RoleAssistant, Blocks: []session.ContentBlock{{Type: "text", Text: "r1"}}})
	u2, _ := store.AppendEntry(ctx, session.Entry{ID: "e_u2", ParentID: a1.ID, SessionID: sid, TurnID: "turn-2", Role: session.RoleUser, Blocks: []session.ContentBlock{{Type: "text", Text: "2"}}})
	_, _ = store.AppendEntry(ctx, session.Entry{ID: "e_a2", ParentID: u2.ID, SessionID: sid, TurnID: "turn-2", Role: session.RoleAssistant, Blocks: []session.ContentBlock{{Type: "text", Text: "r2"}}})

	// 1. Busy turn MUST reject `session.rewind`.
	_, _ = store.TryStartTurn(ctx, sid, "turn-busy")
	busyResp := callRPC(t, handler, token, "session.rewind", map[string]any{
		"session_id":  sid,
		"to_entry_id": "e_a1",
	})
	if busyResp.Error == nil {
		t.Fatalf("expected session.rewind to fail while turn is running")
	}
	_, _, _ = store.FinishTurn(ctx, sid, "turn-busy", session.TurnCompleted)

	// 2. Code-only rewind (`rewind_conversation: false`, `rewind_code: true`) calls runner with `turn_ids`
	// and keeps all 4 conversation entries intact!
	codeOnlyResp := callRPC(t, handler, token, "session.rewind", map[string]any{
		"session_id":          sid,
		"to_entry_id":         "e_a1",
		"from_turn_id":        "turn-2",
		"turn_ids":            []string{"turn-2", "turn-3"},
		"rewind_code":         true,
		"rewind_conversation": false,
	})
	if codeOnlyResp.Error != nil {
		t.Fatalf("code-only rewind failed: %+v", codeOnlyResp.Error)
	}
	var wsRes protocol.WorkspaceRewindResult
	_ = json.Unmarshal(codeOnlyResp.Result, &wsRes)
	if len(wsRes.FailedFiles) != 1 || wsRes.FailedFiles[0][0] != "src/locked.ts" {
		t.Fatalf("expected failed_files propagated, got %+v", wsRes)
	}
	chainAfterCodeOnly, _ := store.ProjectActiveChain(ctx, sid)
	if len(chainAfterCodeOnly) != 4 {
		t.Fatalf("expected 4 entries preserved on code-only rewind, got %d", len(chainAfterCodeOnly))
	}
	rewindMu.Lock()
	if len(rewindCalls) != 1 || len(rewindCalls[0].TurnIDs) != 2 || rewindCalls[0].TurnIDs[1] != "turn-3" {
		t.Fatalf("unexpected runner workspace.rewind calls: %+v", rewindCalls)
	}
	rewindMu.Unlock()

	// 3. Conversation-only rewind (`rewind_code: false`, `rewind_conversation: true`) rewinds DAG without calling runner.
	convOnlyResp := callRPC(t, handler, token, "session.rewind", map[string]any{
		"session_id":          sid,
		"to_entry_id":         "e_a1",
		"from_turn_id":        "turn-2",
		"turn_ids":            []string{"turn-2"},
		"rewind_code":         false,
		"rewind_conversation": true,
	})
	if convOnlyResp.Error != nil {
		t.Fatalf("conversation-only rewind failed: %+v", convOnlyResp.Error)
	}
	chainAfterConv, _ := store.ProjectActiveChain(ctx, sid)
	if len(chainAfterConv) != 2 || chainAfterConv[1].ID != "e_a1" {
		t.Fatalf("expected active chain rewound to e_a1, got %+v", chainAfterConv)
	}
	rewindMu.Lock()
	if len(rewindCalls) != 1 {
		t.Fatalf("expected runner NOT called on conversation-only rewind, got %d calls", len(rewindCalls))
	}
	rewindMu.Unlock()
}

type approvalAfterSnapshotStore struct {
	session.Store
	triggerOnce sync.Once
	owner       tenant.Principal
	gateID      string
	turnID      string
	approvalSeq uint64
}

func (s *approvalAfterSnapshotStore) ReadHistorySnapshot(ctx context.Context, p tenant.Principal, sessionID string) (session.ConsistentHistorySnapshot, error) {
	snap, err := s.Store.ReadHistorySnapshot(ctx, p, sessionID)
	if err != nil {
		return snap, err
	}
	// Simulate the exact race where a running turn parks on `awaiting_approval` and emits
	// `approval_requested` immediately after the SQL snapshot read completes, BEFORE the
	// HTTP/WS response returns and BEFORE `session.subscribe` runs!
	s.triggerOnce.Do(func() {
		_ = s.Store.SaveCheckpoint(ctx, session.TurnCheckpoint{
			GateID:    s.gateID,
			GateKind:  "approval",
			SessionID: sessionID,
			OrgID:     s.owner.OrgID,
			UserID:    s.owner.UserID,
			TurnID:    s.turnID,
			Iteration: 0,
			Reason:    "Approval arrived right after snapshot",
			GatedCall: session.PendingToolCall{
				ID:        "call_race_bash",
				Name:      "bash.exec",
				Arguments: json.RawMessage(`{"command":"rm -rf build"}`),
			},
			CreatedAtMs: time.Now().UnixMilli(),
		})
		ev, _ := s.Store.AppendEvent(ctx, sessionID, s.turnID, "approval_requested", map[string]any{
			"approval_id":  s.gateID,
			"tool_call_id": "call_race_bash",
			"tool_name":    "bash.exec",
			"reason":       "Approval arrived right after snapshot",
		})
		s.approvalSeq = ev.Seq
	})
	return snap, nil
}

func TestSessionHistorySnapshotBoundaryNeverSkipsConcurrentApprovalGate(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "race_gate.db")
	rawStore, err := sessionsqlite.Open(dbPath, cluster.NewMemoryEventBus(16))
	if err != nil {
		t.Fatal(err)
	}
	defer rawStore.Close()

	authn := tenant.NewAuthenticator("gate-race-secret")
	owner := tenant.Principal{OrgID: "org_1", UserID: "alice", ExpUnix: time.Now().Add(time.Hour).Unix()}
	token, _ := authn.SignToken(owner)
	ctx := tenant.WithPrincipal(context.Background(), owner)

	meta, err := rawStore.CreateSession(ctx, session.SessionMeta{
		OrgID:    owner.OrgID,
		UserID:   owner.UserID,
		RunnerID: "runner-1",
	})
	if err != nil {
		t.Fatal(err)
	}
	sid := meta.SessionID
	_, _ = rawStore.TryStartTurn(ctx, sid, "turn-race")
	evStart, _ := rawStore.AppendEvent(ctx, sid, "turn-race", "turn_started", map[string]any{"entry_id": "u_race", "prompt": "deploy"})
	_, _ = rawStore.AppendEntry(ctx, session.Entry{
		ID:        "u_race",
		SessionID: sid,
		TurnID:    "turn-race",
		EventSeq:  evStart.Seq,
		Role:      session.RoleUser,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "deploy"}},
	})
	_, _ = rawStore.AppendEvent(ctx, sid, "turn-race", "text_delta", map[string]any{"delta": "Preparing..."})

	wrappedStore := &approvalAfterSnapshotStore{
		Store:  rawStore,
		owner:  owner,
		gateID: "appr_race_99",
		turnID: "turn-race",
	}
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	eng := office.MustNewEngine(wrappedStore, hub, noopProvider{}, loop.Config{})
	cp := NewAuthenticatedControlPlane(wrappedStore, hub, eng, authn)
	handler := cp.Handler()
	ln, cleanup := startInprocServer(t, handler)
	defer cleanup()

	histResp := callRPC(t, handler, token, "session.history", map[string]any{"session_id": sid})
	if histResp.Error != nil {
		t.Fatalf("session.history failed: %+v", histResp.Error)
	}
	var snap struct {
		LastSeq     uint64           `json:"last_seq"`
		PendingGate *PendingGateView `json:"pending_gate"`
	}
	_ = json.Unmarshal(histResp.Result, &snap)

	if snap.PendingGate == nil && snap.LastSeq >= wrappedStore.approvalSeq {
		t.Fatalf("cursor skipped concurrent approval event! last_seq=%d >= approval_seq=%d while pending_gate=nil", snap.LastSeq, wrappedStore.approvalSeq)
	}

	// Subscribing from `snap.LastSeq` MUST replay `approval_requested` when `pending_gate == nil`.
	wsConn := dialInprocWS(t, ln, "/ws/client", token)
	defer wsConn.Close()
	_ = wsConn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err := wsConn.WriteJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      "sub_race",
		"method":  "session.subscribe",
		"params":  map[string]any{"session_id": sid, "after_seq": snap.LastSeq},
	}); err != nil {
		t.Fatal(err)
	}

	foundApproval := snap.PendingGate != nil && snap.PendingGate.GateID == "appr_race_99"
	for {
		var f protocol.RawFrame
		if err := wsConn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "session.event" {
			var ev protocol.SessionEventParams
			_ = json.Unmarshal(f.Params, &ev)
			if ev.Kind == "approval_requested" {
				foundApproval = true
			}
			continue
		}
		break
	}
	if !foundApproval {
		t.Fatalf("approval gate was neither in session.history nor replayed by session.subscribe(after_seq=%d)!", snap.LastSeq)
	}
}

func TestSessionRewindHoldsExclusiveLeaseAgainstConcurrentSubmit(t *testing.T) {
	store, err := session.NewMemoryStore(), error(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("rewind-lease-secret")
	owner := tenant.Principal{OrgID: "org_1", UserID: "alice", ExpUnix: time.Now().Add(time.Hour).Unix()}
	token, _ := authn.SignToken(owner)
	runnerTok, _ := authn.SignToken(tenant.Principal{
		OrgID:    "org_1",
		UserID:   "alice",
		RunnerID: "runner-lease",
		ExpUnix:  time.Now().Add(time.Hour).Unix(),
	})
	ctx := tenant.WithPrincipal(context.Background(), owner)

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	eng := office.MustNewEngine(store, hub, noopProvider{}, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
	handler := cp.Handler()
	ln, cleanup := startInprocServer(t, handler)
	defer cleanup()

	rewindEntered := make(chan struct{})
	releaseRewind := make(chan struct{})
	var runnerCalls int
	var runnerMu sync.Mutex

	runnerWS := dialInprocWS(t, ln, "/ws/runner", runnerTok)
	defer runnerWS.Close()
	runnerPeer := protocol.NewPeer(runnerWS, func(_ context.Context, method string, _ json.RawMessage) (any, *protocol.RpcError) {
		if method == "workspace.rewind" {
			runnerMu.Lock()
			runnerCalls++
			runnerMu.Unlock()
			select {
			case rewindEntered <- struct{}{}:
			default:
			}
			<-releaseRewind
			return protocol.WorkspaceRewindResult{RestoredFiles: []string{"src/main.ts"}}, nil
		}
		return map[string]any{}, nil
	}, nil)
	runnerCtx, cancelRunner := context.WithCancel(context.Background())
	defer cancelRunner()
	go func() { _ = runnerPeer.Serve(runnerCtx) }()

	var regRes protocol.RunnerRegisterResult
	if err := runnerPeer.Call(ctx, "runner.register", protocol.RunnerRegisterParams{
		RunnerID:      "runner-lease",
		Hostname:      "lease-host",
		Mode:          protocol.RunnerModeDesktopLocal,
		OS:            "darwin",
		Arch:          "arm64",
		WorkspaceRoot: "/tmp/lease-ws",
	}, &regRes); err != nil {
		t.Fatal(err)
	}
	waitRunnerPublished(t, hub, "runner-lease")

	meta, _ := store.CreateSession(ctx, session.SessionMeta{OrgID: owner.OrgID, UserID: owner.UserID, RunnerID: "runner-lease"})
	sid := meta.SessionID
	u1, _ := store.AppendEntry(ctx, session.Entry{ID: "u1", SessionID: sid, TurnID: "t1", Role: session.RoleUser, Blocks: []session.ContentBlock{{Type: "text", Text: "1"}}})
	a1, _ := store.AppendEntry(ctx, session.Entry{ID: "a1", ParentID: u1.ID, SessionID: sid, TurnID: "t1", Role: session.RoleAssistant, Blocks: []session.ContentBlock{{Type: "text", Text: "r1"}}})
	_, _ = store.AppendEntry(ctx, session.Entry{ID: "u2", ParentID: a1.ID, SessionID: sid, TurnID: "t2", Role: session.RoleUser, Blocks: []session.ContentBlock{{Type: "text", Text: "2"}}})

	// 1. Invalid `to_entry_id` MUST fail in `BeginRewind` BEFORE touching Runner workspace files!
	badEntryResp := callRPC(t, handler, token, "session.rewind", map[string]any{
		"session_id":  sid,
		"to_entry_id": "missing_entry_id",
	})
	if badEntryResp.Error == nil {
		t.Fatalf("expected missing to_entry_id to fail")
	}
	runnerMu.Lock()
	if runnerCalls != 0 {
		t.Fatalf("expected 0 runner workspace.rewind calls when to_entry_id is invalid, got %d", runnerCalls)
	}
	runnerMu.Unlock()

	// 2. Start `session.rewind` and pause inside Runner `workspace.rewind` RPC.
	rewindDone := make(chan protocol.RawFrame, 1)
	go func() {
		rewindDone <- callRPC(t, handler, token, "session.rewind", map[string]any{
			"session_id":   sid,
			"to_entry_id":  "a1",
			"from_turn_id": "t2",
			"turn_ids":     []string{"t2"},
		})
	}()

	<-rewindEntered

	// Concurrent `turn.submit` during in-flight rewind MUST be rejected (cannot start a turn or get wiped).
	submitDuringRewind := callRPC(t, handler, token, "turn.submit", map[string]any{
		"session_id": sid,
		"prompt":     "concurrent prompt during rewind",
	})
	if submitDuringRewind.Error == nil {
		t.Fatalf("expected concurrent turn.submit during in-flight rewind to be rejected!")
	}

	close(releaseRewind)
	rwResp := <-rewindDone
	if rwResp.Error != nil {
		t.Fatalf("expected rewind to complete atomically once runner finishes, got %+v", rwResp.Error)
	}

	chain, _ := store.ProjectActiveChain(ctx, sid)
	if len(chain) != 2 || chain[1].ID != "a1" {
		t.Fatalf("expected conversation rewound to a1, got %+v", chain)
	}
}
