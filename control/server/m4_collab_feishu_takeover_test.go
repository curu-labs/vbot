package server

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/curu-labs/vbot-controld/control/office"
	sessionsqlite "github.com/curu-labs/vbot-controld/control/storage/sqlite"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/curu-labs/agent-core/llm"
	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/runner"
	"github.com/curu-labs/agent-core/session"
	"github.com/curu-labs/agent-core/tenant"
	"github.com/curu-labs/vbot-controld/control/bot"
	"github.com/curu-labs/vbot-controld/control/ecosystem"
)

func TestM4_CrossBotDelegation_FeishuDualSync_AndDesktopTakeoverResume(t *testing.T) {
	// 1. Mock Feishu OpenAPI Server (`tenant_access_token`, `POST /messages`, `PATCH /messages/{id}`)
	var feishuCardPushed atomic.Int32
	var feishuCardPatched atomic.Value
	var feishuTextsMu sync.Mutex
	var feishuTexts []string

	feishuAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/tenant_access_token/internal"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code":                0,
				"tenant_access_token": "t_feishu_mock_token",
				"expire":              7200,
			})
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/im/v1/messages"):
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["msg_type"] == "interactive" {
				n := feishuCardPushed.Add(1)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"code": 0,
					"data": map[string]any{"message_id": "om_card_" + string(rune('0'+n))},
				})
				return
			}
			feishuTextsMu.Lock()
			feishuTexts = append(feishuTexts, body["content"])
			feishuTextsMu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0,
				"data": map[string]any{"message_id": "om_txt_1"},
			})
		case r.Method == http.MethodPatch && strings.Contains(r.URL.Path, "/im/v1/messages/"):
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			feishuCardPatched.Store(body["content"])
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0})
		default:
			http.NotFound(w, r)
		}
	}))
	defer feishuAPI.Close()

	st, err := sessionsqlite.Open(":memory:", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	var sweCompleted atomic.Bool
	var chiefGotReviewerReply atomic.Bool

	// Scripted LLM routing by Bot persona in SystemPrompt
	prov := scriptedBotProvider{fn: func(req llm.StreamRequest) llm.StreamResult {
		lastUser := ""
		for i := len(req.Messages) - 1; i >= 0; i-- {
			if req.Messages[i].Role == session.RoleUser {
				for _, b := range req.Messages[i].Blocks {
					if b.Type == "text" {
						lastUser += b.Text
					} else if b.Type == "tool_result" {
						lastUser += b.Content
					}
				}
				break
			}
		}

		switch {
		case strings.Contains(req.SystemPrompt, "- 角色标识：pr_review"):
			return llm.StreamResult{
				Text:       "P0 结论：auth.go 第 42 行缺少互斥锁保护。",
				StopReason: "end_turn",
			}

		case strings.Contains(req.SystemPrompt, "- 角色标识：swe"):
			if strings.Contains(lastUser, "handed back control") {
				sweCompleted.Store(true)
				return llm.StreamResult{
					Text:       "感谢完成 SSO 登录！已完成修复并验证通过。",
					StopReason: "end_turn",
				}
			}
			// SWE Bot hits SSO login gate and requests human desktop takeover!
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{{
					ID:        "c_take_1",
					Name:      "request_takeover",
					Arguments: json.RawMessage(`{"reason":"需要登录内部制品库 SSO","url":"https://sso.example.com/login"}`),
				}},
				StopReason: "tool_use",
			}

		default: // Chief Assistant
			if strings.Contains(lastUser, "P0 结论：auth.go") {
				chiefGotReviewerReply.Store(true)
				// Now handoff the fix to SWE Bot!
				return llm.StreamResult{
					ToolCalls: []llm.ToolCall{{
						ID:        "c_handoff_1",
						Name:      "handoff",
						Arguments: json.RawMessage(`{"bot":"SWE 工程师","task":"根据评审结论修复 auth.go 第 42 行互斥锁"}`),
					}},
					StopReason: "tool_use",
				}
			}
			// First step: consult PR Reviewer via `send_message`!
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{{
					ID:        "c_ask_rev",
					Name:      "send_message",
					Arguments: json.RawMessage(`{"bot":"代码评审员","message":"请快速核查 auth.go 并发安全性"}`),
				}},
				StopReason: "tool_use",
			}
		}
	}}

	authn := tenant.NewAuthenticator("")
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	runnerMock := &zeroSecretRunnerMock{}
	engine := office.MustNewEngine(st, runnerMock, prov, loop.Config{})
	cp := NewAuthenticatedControlPlane(st, hub, engine, authn)
	cp.SetVault(ecosystem.NewVault("m4-test-vault-key"))
	cp.FeishuHTTPClient = feishuAPI.Client()
	cp.HubDir = resolveTestHubDir(t)

	srv := httptest.NewServer(cp.Handler())
	defer srv.Close()

	rpcCall := func(method string, params any) json.RawMessage {
		t.Helper()
		body, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      "1",
			"method":  method,
			"params":  params,
		})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/rpc", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer acme:m4-user")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("rpc %s err: %v", method, err)
		}
		defer resp.Body.Close()
		var env struct {
			Result json.RawMessage    `json:"result"`
			Error  *protocol.RpcError `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		if env.Error != nil {
			t.Fatalf("rpc %s failed: [%d] %s", method, env.Error.Code, env.Error.Message)
		}
		return env.Result
	}

	// 2. Seed Chief, PR Reviewer, and SWE Engineer
	rpcCall("bot.list", map[string]any{"auto_bootstrap": true})
	rawRev := rpcCall("bot.create", map[string]any{"template_id": "pr-reviewer"})
	var revBot bot.Bot
	_ = json.Unmarshal(rawRev, &revBot)

	rawSWE := rpcCall("bot.create", map[string]any{"template_id": "swe-engineer"})
	var sweBot bot.Bot
	_ = json.Unmarshal(rawSWE, &sweBot)

	// 3. Configure Feishu & bind user via one-time bind code webhook
	sec := "feishu_secret_xyz"
	rpcCall("channel.feishu.configure", map[string]any{
		"app_id":       "cli_vbot_test",
		"app_secret":   sec,
		"api_base_url": feishuAPI.URL,
	})
	rawBind := rpcCall("channel.feishu.bind_code", map[string]any{})
	var bindOut struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rawBind, &bindOut)

	postFeishuEvent := func(eventID, text string) {
		contentJSON, _ := json.Marshal(map[string]string{"text": text})
		evBody, _ := json.Marshal(map[string]any{
			"header": map[string]any{
				"event_id":   eventID,
				"event_type": "im.message.receive_v1",
				"app_id":     "cli_vbot_test",
			},
			"event": map[string]any{
				"sender": map[string]any{
					"sender_id": map[string]any{"open_id": "ou_alice_123"},
				},
				"message": map[string]any{
					"chat_type":    "p2p",
					"message_type": "text",
					"content":      string(contentJSON),
				},
			},
		})
		resp, err := http.Post(srv.URL+"/webhooks/feishu/events", "application/json", bytes.NewReader(evBody))
		if err != nil {
			t.Fatalf("feishu webhook post: %v", err)
		}
		_ = resp.Body.Close()
	}

	postFeishuEvent("ev_bind_1", "绑定 "+bindOut.Code)
	// Send real task FROM Feishu DM -> routes to Chief Assistant -> `send_message` to PR Reviewer -> `handoff` to SWE Bot -> suspends on `request_takeover`!
	postFeishuEvent("ev_task_1", "请检查并修复 auth.go 的并发问题")
	// Duplicate retry with same `event_id` MUST be ignored!
	postFeishuEvent("ev_task_1", "请检查并修复 auth.go 的并发问题")

	// 4. Wait until SWE Bot suspends on `request_takeover` in Global Pending Inbox (and Feishu card is pushed!)
	var takeoverGate PendingInboxItem
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rawInbox := rpcCall("pending.list", map[string]any{})
		var wrap struct {
			Items []PendingInboxItem `json:"items"`
		}
		_ = json.Unmarshal(rawInbox, &wrap)
		if len(wrap.Items) == 1 && wrap.Items[0].GateKind == "takeover" {
			takeoverGate = wrap.Items[0]
			if feishuCardPushed.Load() >= 1 {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
	}

	if !chiefGotReviewerReply.Load() {
		t.Fatalf("expected Chief Bot to receive synchronous reply from PR Reviewer via send_message")
	}
	if takeoverGate.GateID == "" || takeoverGate.BotID != sweBot.BotID {
		t.Fatalf("expected SWE Bot takeover gate after Chief handoff, got %+v", takeoverGate)
	}
	if feishuCardPushed.Load() < 1 {
		t.Fatalf("expected interactive card to be pushed to Feishu")
	}

	// 5. Acquire Desktop Takeover -> verify `browser_*` is blocked while user controls screen -> Release Takeover -> verify auto-resume & Feishu card sync!
	rpcCall("takeover.acquire", map[string]any{
		"bot_id":     sweBot.BotID,
		"conn_id":    "desk_win_1",
		"target_url": "https://sso.example.com/login",
	})
	if !cp.ensureTakeoverCoordinator().IsTakenOver(sweBot.BotID) {
		t.Fatalf("expected SWE Bot desktop to be marked taken over")
	}
	_, _, _, _, prepErr := cp.PrepareBotCloudTool(
		context.Background(),
		tenant.Principal{OrgID: "acme", UserID: "m4-user"},
		sweBot.SessionID,
		"",
		"",
		office.BotRuntimeProfile{BotID: sweBot.BotID, Name: sweBot.Name},
		office.ToolBrowserClick,
		json.RawMessage(`{"ref":"e1"}`),
	)
	if prepErr == nil || !strings.Contains(prepErr.Error(), "桌面接管中") {
		t.Fatalf("expected browser_click to yield while user holds desktop takeover, got %v", prepErr)
	}

	rawRel := rpcCall("takeover.release", map[string]any{
		"bot_id":  sweBot.BotID,
		"conn_id": "desk_win_1",
	})
	if !strings.Contains(string(rawRel), `"resumed_gate":true`) {
		t.Fatalf("expected takeover.release to auto-resume suspended takeover gate, got %s", string(rawRel))
	}

	deadline = time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if sweCompleted.Load() {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !sweCompleted.Load() {
		t.Fatalf("expected SWE Bot to resume and finish turn after desktop handback")
	}
	if feishuCardPatched.Load() == nil {
		t.Fatalf("expected Feishu card to be patched/synced when resolved on Desktop")
	}

	// 6. Verify late duplicate Feishu button callback on already-resolved gate is a safe no-op!
	dupCardBody, _ := json.Marshal(map[string]any{
		"action": map[string]any{
			"value": map[string]any{
				"approval_id": takeoverGate.GateID,
				"session_id":  sweBot.SessionID,
				"decision":    "allow_once",
			},
		},
	})
	dupResp, err := http.Post(srv.URL+"/webhooks/feishu/card", "application/json", bytes.NewReader(dupCardBody))
	if err != nil {
		t.Fatal(err)
	}
	var dupOut map[string]any
	_ = json.NewDecoder(dupResp.Body).Decode(&dupOut)
	_ = dupResp.Body.Close()
	toastBytes, _ := json.Marshal(dupOut)
	if !strings.Contains(string(toastBytes), "已") {
		t.Fatalf("expected idempotent already-resolved toast on duplicate Feishu callback, got %s", string(toastBytes))
	}
}
