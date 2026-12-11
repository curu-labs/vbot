package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/internal/agent"
	"github.com/curu-labs/vbot-controld/internal/cluster"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/runner"
	"github.com/curu-labs/vbot-controld/internal/tenant"
	"github.com/gorilla/websocket"
)

// histReadUntilResult reads notifications until the response to id arrives and
// returns the replayed session events.
func histReadUntilResult(t *testing.T, conn *websocket.Conn, id string) []protocol.SessionEventParams {
	t.Helper()
	var events []protocol.SessionEventParams
	for {
		var f protocol.RawFrame
		if err := conn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "session.event" {
			var ev protocol.SessionEventParams
			_ = json.Unmarshal(f.Params, &ev)
			events = append(events, ev)
			continue
		}
		if f.Error != nil {
			t.Fatalf("%s failed: %+v", id, f.Error)
		}
		if string(f.ID) == `"`+id+`"` {
			return events
		}
	}
}

func TestSessionHistoryRecoveryBoundaryAndDedupedSubscribe(t *testing.T) {
	// A tiny hot ring (capacity 3) proves the history cursor and the subscribe
	// replay come from persisted events, not only the bus.
	db, err := sql.Open("sqlite", fmt.Sprintf("file:histtest%d?mode=memory&cache=shared", testDBSeq.Add(1)))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	store, err := agent.NewStore(db, false, cluster.NewMemoryEventBus(3))
	if err != nil {
		t.Fatal(err)
	}

	authn := tenant.NewAuthenticator("recovery-boundary-secret")
	owner := tenant.Principal{OrgID: "org_acme", UserID: "user_alice", ExpUnix: time.Now().Add(time.Hour).Unix()}
	token, err := authn.SignToken(owner)
	if err != nil {
		t.Fatal(err)
	}
	ctx := tenant.WithPrincipal(context.Background(), owner)

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	cp := NewAuthenticatedControlPlane(agent.New(store, nil, hub, agent.Config{}), hub, noopProvider{}, authn)
	handler := cp.Handler()
	ln, cleanup := startInprocServer(t, handler)
	defer cleanup()

	meta, err := store.CreateSession(ctx, agent.Session{OrgID: owner.OrgID, UserID: owner.UserID, RunnerID: "runner-alice", Model: "claude-sonnet-5.5"})
	if err != nil {
		t.Fatal(err)
	}
	sid := meta.SessionID

	// Chat exchange, followed by enough events to evict the hot ring.
	for _, m := range []agent.ChatMessage{
		{SessionID: sid, Direction: "in", Peer: agent.SenderUser, Text: "search docs"},
		{SessionID: sid, Direction: "out", Peer: agent.SenderUser, Text: "我先搜一下，需要你批准外部检索"},
	} {
		if _, err := store.AppendMessage(ctx, m); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 6; i++ {
		if _, err := store.AppendEvent(ctx, sid, "run-1", "text_delta", map[string]any{"delta": "."}); err != nil {
			t.Fatal(err)
		}
	}

	// The employee parked a gated call as a pending action and has a queued user message.
	act, err := store.CreateAction(ctx, agent.Action{
		SessionID:  sid,
		Kind:       agent.ActionApproval,
		ToolCallID: "call_ws_1",
		ToolName:   "WebSearch",
		Arguments:  json.RawMessage(`{"query":"vcoder recovery"}`),
		Reason:     "Outbound web search requires approval",
		Preview:    json.RawMessage(`{"destination":"web_search","query":"vcoder recovery"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetStatus(ctx, sid, agent.SessionWaiting, ""); err != nil {
		t.Fatal(err)
	}
	queued, _, err := store.Enqueue(ctx, agent.InboxItem{SessionID: sid, Kind: agent.KindMessage, Sender: agent.SenderUser, Text: "queued next", DeliverAtMs: time.Now().Add(time.Hour).UnixMilli()})
	if err != nil {
		t.Fatal(err)
	}
	approvalEvt, err := store.AppendEvent(ctx, sid, "run-1", "approval_requested", map[string]any{"approval_id": act.ActionID})
	if err != nil {
		t.Fatal(err)
	}

	histFrame := callRPC(t, handler, token, "session.history", map[string]any{"session_id": sid})
	if histFrame.Error != nil {
		t.Fatalf("session.history failed: %+v", histFrame.Error)
	}
	var snap struct {
		Session        sessionView                   `json:"session"`
		Entries        []chatEntryView               `json:"entries"`
		LastSeq        uint64                        `json:"last_seq"`
		PendingGate    *pendingGateView              `json:"pending_gate"`
		PendingActions []pendingGateView             `json:"pending_actions"`
		Queue          []queuedView                  `json:"queue"`
		InflightEvents []protocol.SessionEventParams `json:"inflight_events"`
	}
	if err := json.Unmarshal(histFrame.Result, &snap); err != nil {
		t.Fatalf("decode history snapshot: %v", err)
	}
	if snap.Session.TurnStatus != agent.SessionWaiting {
		t.Fatalf("expected %s, got %s", agent.SessionWaiting, snap.Session.TurnStatus)
	}
	if len(snap.Entries) != 2 || snap.Entries[0].Role != "user" || snap.Entries[1].Role != "assistant" {
		t.Fatalf("unexpected entries: %+v", snap.Entries)
	}
	if snap.LastSeq != approvalEvt.Seq {
		t.Fatalf("expected last_seq=%d, got %d", approvalEvt.Seq, snap.LastSeq)
	}
	if len(snap.PendingActions) != 1 || snap.PendingActions[0].GateID != act.ActionID ||
		snap.PendingActions[0].ToolName != "WebSearch" || len(snap.PendingActions[0].OutboundRequest) == 0 {
		t.Fatalf("unexpected pending_actions: %+v", snap.PendingActions)
	}
	if snap.PendingGate == nil || snap.PendingGate.GateID != act.ActionID || snap.PendingGate.Reason == "" {
		t.Fatalf("unexpected pending_gate: %+v", snap.PendingGate)
	}
	if len(snap.Queue) != 1 || snap.Queue[0].ID != queued.ID {
		t.Fatalf("expected queued user message, got %+v", snap.Queue)
	}

	// An event published between session.history and session.subscribe is replayed exactly once.
	gapEvt, err := store.AppendEvent(ctx, sid, "run-1", "approval_resolved", map[string]any{"approval_id": act.ActionID})
	if err != nil {
		t.Fatal(err)
	}

	wsConn := dialInprocWS(t, ln, "/ws/client", token)
	defer wsConn.Close()
	_ = wsConn.SetReadDeadline(time.Now().Add(3 * time.Second))

	if err := wsConn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": "sub_1", "method": "session.subscribe",
		"params": map[string]any{"session_id": sid, "after_seq": snap.LastSeq}}); err != nil {
		t.Fatal(err)
	}
	if replayed := histReadUntilResult(t, wsConn, "sub_1"); len(replayed) != 1 || replayed[0].Seq != gapEvt.Seq {
		t.Fatalf("expected exactly the gap event (seq %d), got %+v", gapEvt.Seq, replayed)
	}

	// Re-subscribing on the same peer replaces the prior forwarder: live events arrive once.
	if err := wsConn.WriteJSON(map[string]any{"jsonrpc": "2.0", "id": "sub_2", "method": "session.subscribe",
		"params": map[string]any{"session_id": sid, "after_seq": gapEvt.Seq}}); err != nil {
		t.Fatal(err)
	}
	if replayed := histReadUntilResult(t, wsConn, "sub_2"); len(replayed) != 0 {
		t.Fatalf("expected nothing to replay after the gap, got %+v", replayed)
	}

	var want []uint64
	for _, d := range []string{"hello", " world", "!"} {
		ev, err := store.AppendEvent(ctx, sid, "run-1", "text_delta", map[string]any{"delta": d})
		if err != nil {
			t.Fatal(err)
		}
		want = append(want, ev.Seq)
	}
	var got []uint64
	for len(got) < len(want) {
		var f protocol.RawFrame
		if err := wsConn.ReadJSON(&f); err != nil {
			t.Fatal(err)
		}
		if f.Method == "session.event" {
			var ev protocol.SessionEventParams
			_ = json.Unmarshal(f.Params, &ev)
			got = append(got, ev.Seq)
		}
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("expected deduplicated live seqs %v, got %v", want, got)
		}
	}
}
