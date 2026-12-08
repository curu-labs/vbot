package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/queue"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func TestStartupCrashRecoveryDanglingToolRepairAndQueueDrain(t *testing.T) {
	h := newM6Harness(t)
	alice := tenant.Principal{OrgID: "org_acme", UserID: "user_alice"}
	ctxAlice := tenant.WithPrincipal(context.Background(), alice)

	// Create a Bot session and simulate a mid-tool process crash:
	// - `sessions.turn_status == 'running'`
	// - `active_leaf_id` points to a `RoleAssistant` entry with an unanswered `tool_use` block
	// - a follow-up user prompt is stuck in `pending_messages`
	bResp := callRPC(t, h.handler, h.aliceTok, "bot.create", map[string]any{"name": "Crash Recovery Bot"})
	var crashBot bot.Bot
	_ = json.Unmarshal(bResp.Result, &crashBot)

	started, err := h.store.TryStartTurn(ctxAlice, crashBot.SessionID, "turn_crashed_1")
	if err != nil || !started {
		t.Fatalf("TryStartTurn failed: started=%v err=%v", started, err)
	}
	_, _ = h.store.AppendEntry(ctxAlice, session.Entry{
		SessionID: crashBot.SessionID,
		TurnID:    "turn_crashed_1",
		Role:      session.RoleUser,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "执行任务"}},
	})
	_, _ = h.store.AppendEntry(ctxAlice, session.Entry{
		SessionID: crashBot.SessionID,
		TurnID:    "turn_crashed_1",
		Role:      session.RoleAssistant,
		Blocks: []session.ContentBlock{{
			Type:       "tool_use",
			ToolCallID: "call_orphaned_1",
			ToolName:   "Bash",
			Input:      json.RawMessage(`{"command":"sleep 30"}`),
		}},
	})
	if _, queued, qerr := h.store.QueueIfBusy(ctxAlice, crashBot.SessionID, queue.QueuedItem{
		UUID:     "msg_queued_after_crash",
		Prompt:   "重启后继续汇报",
		Priority: protocol.PriorityNext,
	}); qerr != nil || !queued {
		t.Fatalf("expected message to queue behind crashed running turn, queued=%v err=%v", queued, qerr)
	}

	h.provider.push(llm.StreamResult{Text: "已从崩溃恢复并处理排队消息"})

	// Run startup recovery -> must reap `turn_crashed_1`, synthesize missing `tool_result` for `call_orphaned_1`,
	// and automatically drain `msg_queued_after_crash`!
	reaped := h.cp.RecoverOrphanedState(context.Background(), time.Now(), true)
	if reaped != 1 {
		t.Fatalf("expected 1 orphaned running turn reaped on startup, got %d", reaped)
	}

	_, entries := waitForSessionIdleOrGateAfter(t, h, crashBot.SessionID, 5)
	var sawSyntheticToolResult, sawDrainedReply bool
	for _, e := range entries {
		for _, b := range e.Blocks {
			if b.Type == "tool_result" && b.ToolCallID == "call_orphaned_1" && b.IsError {
				sawSyntheticToolResult = true
			}
			if b.Type == "text" && strings.Contains(b.Text, "已从崩溃恢复并处理排队消息") {
				sawDrainedReply = true
			}
		}
	}
	if !sawSyntheticToolResult || !sawDrainedReply {
		t.Fatalf("expected synthetic tool_result (%v) and drained queued turn reply (%v), entries=%+v", sawSyntheticToolResult, sawDrainedReply, entries)
	}

	// Also verify `llm.SanitizeEntriesForModel` repairs any legacy dangling `tool_use` slices
	sanitized := llm.SanitizeEntriesForModel([]session.Entry{
		{
			Role: session.RoleAssistant,
			Blocks: []session.ContentBlock{{
				Type:       "tool_use",
				ToolCallID: "legacy_call_1",
				ToolName:   "Read",
			}},
		},
		{
			Role:   session.RoleUser,
			Blocks: []session.ContentBlock{{Type: "text", Text: "next question"}},
		},
	})
	if len(sanitized) != 2 || len(sanitized[1].Blocks) != 2 || sanitized[1].Blocks[0].Type != "tool_result" || sanitized[1].Blocks[0].ToolCallID != "legacy_call_1" {
		t.Fatalf("expected SanitizeEntriesForModel to prepend synthetic tool_result, got %+v", sanitized)
	}
}

func TestBotUpdateRebindsSessionRunnerAndSecurityGuards(t *testing.T) {
	h := newM6Harness(t)
	alice := tenant.Principal{OrgID: "org_acme", UserID: "user_alice"}
	ctxAlice := tenant.WithPrincipal(context.Background(), alice)

	// Connect two real WebSocket mock runners (`runner-cloud` and `runner-desktop`)
	dialRunner := func(runnerID string, mode protocol.RunnerMode) func() {
		devTok, _ := h.authn.SignToken(tenant.Principal{
			OrgID:    "org_acme",
			UserID:   "user_alice",
			RunnerID: runnerID,
			ExpUnix:  time.Now().Add(time.Hour).Unix(),
		})
		wsURL := "ws" + strings.TrimPrefix(h.server.URL, "http") + "/ws/runner"
		c, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
		if err != nil {
			t.Fatalf("dial runner %s: %v", runnerID, err)
		}
		peer := protocol.NewPeer(c, func(_ context.Context, _ string, _ json.RawMessage) (any, *protocol.RpcError) {
			return protocol.ToolExecuteResult{Status: protocol.ToolStatusOk, Output: "ran-on-" + runnerID}, nil
		}, nil)
		go func() { _ = peer.Serve(context.Background()) }()
		var regOut protocol.RunnerRegisterResult
		if err := peer.Call(context.Background(), "runner.register", protocol.RunnerRegisterParams{
			RunnerID:      runnerID,
			Mode:          mode,
			Hostname:      runnerID,
			WorkspaceRoot: "/workspace/" + runnerID,
			AuthToken:     devTok,
		}, &regOut); err != nil {
			t.Fatalf("register %s: %v", runnerID, err)
		}
		return func() { _ = c.Close() }
	}
	stopCloud := dialRunner("runner-cloud", protocol.RunnerModeCloudVM)
	defer stopCloud()
	stopDesktop := dialRunner("runner-desktop", protocol.RunnerModeDesktopLocal)
	defer stopDesktop()

	bResp := callRPC(t, h.handler, h.aliceTok, "bot.create", map[string]any{
		"name":      "Switchable Bot",
		"runner_id": "runner-cloud",
	})
	var swBot bot.Bot
	_ = json.Unmarshal(bResp.Result, &swBot)

	// Switch Bot's `runner_id` to `runner-desktop` via `bot.update` -> `sessions.runner_id` MUST update too!
	updResp := callRPC(t, h.handler, h.aliceTok, "bot.update", map[string]any{
		"bot_id":    swBot.BotID,
		"runner_id": "runner-desktop",
	})
	if updResp.Error != nil {
		t.Fatalf("bot.update failed: %+v", updResp.Error)
	}
	meta, err := h.store.GetSession(ctxAlice, swBot.SessionID)
	if err != nil || meta.RunnerID != "runner-desktop" {
		t.Fatalf("expected sessions.runner_id to update to runner-desktop, got %q (err=%v)", meta.RunnerID, err)
	}

	// Verify forged Feishu card callback without a `feishu_approval_cards` row is rejected with 403!
	forgedBody, _ := json.Marshal(map[string]any{
		"action": map[string]any{
			"value": map[string]any{
				"approval_id": "appr_forged",
				"session_id":  swBot.SessionID,
				"decision":    "allow_once",
			},
		},
	})
	forgedReq := httptest.NewRequest(http.MethodPost, "/webhooks/feishu/card", bytes.NewReader(forgedBody))
	forgedRec := httptest.NewRecorder()
	h.handler.ServeHTTP(forgedRec, forgedReq)
	if forgedRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden on forged Feishu card callback, got %d", forgedRec.Code)
	}

	// Verify `admin_intern` or `admin@customer.com` does NOT gain platform super-admin!
	internTok, _ := h.authn.SignToken(tenant.Principal{
		OrgID:   "org_customer",
		UserID:  "admin_intern",
		Email:   "admin@customer.com",
		ExpUnix: time.Now().Add(time.Hour).Unix(),
	})
	internAdmin := callRPC(t, h.handler, internTok, "admin.overview", map[string]any{})
	if internAdmin.Error == nil || internAdmin.Error.Code != CodeForbidden {
		t.Fatalf("expected admin_intern / admin@customer.com to be forbidden from admin.overview, got %+v", internAdmin.Error)
	}
}
