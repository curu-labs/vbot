package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/loop"
	"github.com/curu-labs/vbot-controld/internal/policy"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/runner"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

type streamAwareProvider struct {
	fn func(ctx context.Context, req llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error)
}

func (p streamAwareProvider) StreamTurn(ctx context.Context, req llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error) {
	return p.fn(ctx, req, cb)
}

func TestM5_ZeroSlotDelegation_Deliverables_BudgetBreaker_BotSpec_AndUrgentStepCut(t *testing.T) {
	// Mock GitHub API for `repo_list` & `pr_list`
	ghAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/user":
			_ = json.NewEncoder(w).Encode(map[string]any{"login": "alice", "id": 1})
		case strings.HasPrefix(r.URL.Path, "/user/repos"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"full_name": "acme/vbot", "html_url": "https://github.example/acme/vbot", "default_branch": "main", "private": true},
			})
		case strings.HasPrefix(r.URL.Path, "/repos/acme/vbot/pulls"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"number": 18, "title": "feat: zero-slot delegation", "state": "open", "html_url": "https://github.example/acme/vbot/pull/18", "user": map[string]any{"login": "octocat"}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ghAPI.Close()

	st, err := session.NewSQLiteStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	var slowStreamStarted = make(chan struct{}, 1)
	var gotUrgentPrompt atomic.Bool
	var chiefFinished atomic.Bool

	prov := streamAwareProvider{fn: func(ctx context.Context, req llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error) {
		lastUser := ""
		for i := len(req.Messages) - 1; i >= 0; i-- {
			if req.Messages[i].Role == session.RoleUser {
				for _, b := range req.Messages[i].Blocks {
					lastUser += b.Text + b.Content
				}
				break
			}
		}

		if strings.Contains(req.SystemPrompt, "- 角色标识：pr_review") {
			if strings.Contains(lastUser, "acme/vbot") && strings.Contains(lastUser, "#18") {
				return llm.StreamResult{
					Text:       "已查明 acme/vbot 当前有待审 PR #18（feat: zero-slot delegation）。",
					StopReason: "end_turn",
					Usage:      llm.Usage{InputTokens: 120, OutputTokens: 60},
				}, nil
			}
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{ID: "c_rl", Name: "repo_list", Arguments: json.RawMessage(`{}`)},
					{ID: "c_pl", Name: "pr_list", Arguments: json.RawMessage(`{"repo":"acme/vbot"}`)},
				},
				StopReason: "tool_use",
				Usage:      llm.Usage{InputTokens: 100, OutputTokens: 40},
			}, nil
		}

		// Urgent `now` interjection test path
		if strings.Contains(lastUser, "紧急插话：立刻改看 B 方案") {
			gotUrgentPrompt.Store(true)
			return llm.StreamResult{
				Text:       "收到紧急插话，已立即切到 B 方案。",
				StopReason: "end_turn",
				Usage:      llm.Usage{InputTokens: 80, OutputTokens: 30},
			}, nil
		}
		if strings.Contains(lastUser, "请长篇输出 A 方案") {
			if cb.OnTextDelta != nil {
				cb.OnTextDelta("A 方案第一段半截内容...")
			}
			select {
			case slowStreamStarted <- struct{}{}:
			default:
			}
			<-ctx.Done()
			return llm.StreamResult{}, ctx.Err()
		}

		// Chief Assistant: zero-slot `send_message` -> `deliver_file` -> complete
		if strings.Contains(lastUser, "已登记交付物") {
			chiefFinished.Store(true)
			return llm.StreamResult{
				Text:       "已汇总 PR #18 结论并沉淀交付报告。",
				StopReason: "end_turn",
				Usage:      llm.Usage{InputTokens: 150, OutputTokens: 50},
			}, nil
		}
		if strings.Contains(lastUser, "PR #18") {
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{{
					ID:        "c_deliv",
					Name:      "deliver_file",
					Arguments: json.RawMessage(`{"path":"reports/pr-18-audit.md","note":"PR #18 审查汇总报告"}`),
				}},
				StopReason: "tool_use",
				Usage:      llm.Usage{InputTokens: 140, OutputTokens: 40},
			}, nil
		}
		return llm.StreamResult{
			ToolCalls: []llm.ToolCall{{
				ID:        "c_ask_rev",
				Name:      "send_message",
				Arguments: json.RawMessage(`{"bot":"代码评审员","message":"请列出已授权仓库和开放 PR"}`),
			}},
			StopReason: "tool_use",
			Usage:      llm.Usage{InputTokens: 110, OutputTokens: 35},
		}, nil
	}}

	// Strictly enforce MaxConcurrentTurnsPerUser = 1 to prove `send_message` holds ZERO turn slots while parked!
	strictLimiter := tenant.NewLimiter(tenant.QuotaConfig{
		MaxConcurrentTurnsPerUser: 1,
		MaxTokensPerMinutePerUser: 500_000,
	})
	authn := tenant.NewAuthenticator("")
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	engine := loop.NewEngine(st, &zeroSecretRunnerMock{}, policy.NewBroker(), prov, loop.Config{Limiter: strictLimiter})
	cp := NewAuthenticatedControlPlane(st, hub, engine, authn)
	cp.SetVault(ecosystem.NewVault("m5-test-vault-key"))
	cp.AllowPrivateEndpoints = true
	cp.HubDir = resolveTestHubDir(t)

	srv := httptest.NewServer(cp.Handler())
	defer srv.Close()

	rpcCall := func(method string, params any) (json.RawMessage, *protocol.RpcError) {
		body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": "1", "method": method, "params": params})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/rpc", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer acme:m5-user")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("rpc %s http err: %v", method, err)
		}
		defer resp.Body.Close()
		var env struct {
			Result json.RawMessage    `json:"result"`
			Error  *protocol.RpcError `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&env)
		return env.Result, env.Error
	}
	mustRPC := func(method string, params any) json.RawMessage {
		t.Helper()
		res, rerr := rpcCall(method, params)
		if rerr != nil {
			t.Fatalf("rpc %s failed: [%d] %s", method, rerr.Code, rerr.Message)
		}
		return res
	}

	// 1. Seed Chief & PR Reviewer + grant GitHub connection to PR Reviewer
	rawBots := mustRPC("bot.list", map[string]any{"auto_bootstrap": true})
	var listWrap struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(rawBots, &listWrap)
	chief := listWrap.Bots[0]

	rawRev := mustRPC("bot.create", map[string]any{"template_id": "pr-reviewer"})
	var revBot bot.Bot
	_ = json.Unmarshal(rawRev, &revBot)

	pat := "ghp_m5_token"
	rawConn := mustRPC("ecosystem.connections.save", map[string]any{
		"kind":         "github",
		"name":         "GitHub Enterprise",
		"endpoint_url": ghAPI.URL,
		"secret":       pat,
	})
	var savedConn struct {
		ConnectionID string `json:"connection_id"`
	}
	_ = json.Unmarshal(rawConn, &savedConn)
	mustRPC("bot.grants.save", map[string]any{
		"bot_id":        revBot.BotID,
		"connection_id": savedConn.ConnectionID,
		"enabled":       true,
	})

	// 2. Submit turn to Chief with `MaxConcurrentTurnsPerUser = 1` -> parks on `send_message` -> Reviewer runs `repo_list` + `pr_list` -> wakes Chief -> Chief calls `deliver_file`!
	mustRPC("turn.submit", map[string]any{
		"session_id": chief.SessionID,
		"prompt":     "请找代码评审员查一下仓库和开放 PR，并生成交付物报告",
	})
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && !chiefFinished.Load() {
		time.Sleep(25 * time.Millisecond)
	}
	if !chiefFinished.Load() {
		t.Fatalf("expected Chief Bot to finish after zero-slot send_message delegation + deliver_file")
	}

	// 3. Verify Deliverable (`G1`) & Per-Bot Token Accounting + Budget Breaker (`G3`)
	rawDeliv := mustRPC("bot.deliverables.list", map[string]any{"bot_id": chief.BotID})
	if !strings.Contains(string(rawDeliv), "/workspace/reports/pr-18-audit.md") {
		t.Fatalf("expected normalized deliverable path in bot.deliverables.list, got %s", string(rawDeliv))
	}

	rawUsage := mustRPC("bot.usage.get", map[string]any{"bot_id": chief.BotID})
	var usage bot.BotUsageSummary
	_ = json.Unmarshal(rawUsage, &usage)
	if usage.TodayTotalTokens <= 0 || usage.TodayTurns < 1 {
		t.Fatalf("expected positive token accounting on Chief Bot, got %+v", usage)
	}

	// Trip daily budget breaker (`limit = 10` < `TodayTotalTokens`)
	mustRPC("bot.usage.set_limit", map[string]any{
		"bot_id":            chief.BotID,
		"daily_token_limit": 10,
	})
	mustRPC("turn.submit", map[string]any{
		"session_id": chief.SessionID,
		"prompt":     "测试超预算熔断",
	})
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		m, _ := st.GetSession(context.Background(), chief.SessionID)
		if m.TurnStatus == session.TurnFailed {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	mAfterBudget, _ := st.GetSession(context.Background(), chief.SessionID)
	if mAfterBudget.TurnStatus != session.TurnFailed {
		t.Fatalf("expected turn to trip daily token budget circuit breaker, got status=%s", mAfterBudget.TurnStatus)
	}
	// Reset budget to unlimited (`0`)
	mustRPC("bot.usage.set_limit", map[string]any{"bot_id": chief.BotID, "daily_token_limit": 0})

	// 4. Verify `now` priority urgent interjection (`step_cut` preserving partial text + immediate switch, `G6`)
	mustRPC("turn.submit", map[string]any{
		"session_id": chief.SessionID,
		"prompt":     "请长篇输出 A 方案",
	})
	<-slowStreamStarted
	mustRPC("turn.submit", map[string]any{
		"session_id": chief.SessionID,
		"prompt":     "紧急插话：立刻改看 B 方案",
		"priority":   "now",
	})
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && !gotUrgentPrompt.Load() {
		time.Sleep(20 * time.Millisecond)
	}
	if !gotUrgentPrompt.Load() {
		t.Fatalf("expected `now` urgent steering to cut active stream (`step_cut`) and run B plan immediately")
	}
	chain, _ := st.ProjectActiveChain(context.Background(), chief.SessionID)
	foundPartial := false
	for _, e := range chain {
		for _, b := range e.Blocks {
			if strings.Contains(b.Text, "A 方案第一段半截内容") {
				foundPartial = true
			}
		}
	}
	if !foundPartial {
		t.Fatalf("expected `step_cut` to preserve partial streamed output in session transcript")
	}

	// 5. Verify `vcoderbot.grok/1` `BotSpec` Export & Import (`G4`) + Progressive Routine `run_now` (`G2`)
	mustRPC("bot.schedules.save", map[string]any{
		"bot_id":    revBot.BotID,
		"name":      "每日早间 PR 巡检",
		"cron_expr": "0 9 * * 1-5",
		"prompt":    "检查 acme/vbot 开放 PR",
	})
	rawExport := mustRPC("bot.spec.export", map[string]any{"bot_id": revBot.BotID, "include_memories": true})
	var expOut struct {
		RawJSON string `json:"raw_json"`
	}
	_ = json.Unmarshal(rawExport, &expOut)
	if !strings.Contains(expOut.RawJSON, `"format": "vcoderbot.grok/1"`) {
		t.Fatalf("expected vcoderbot.grok/1 format in exported BotSpec, got %s", expOut.RawJSON)
	}

	importedSpec := strings.Replace(expOut.RawJSON, `"代码评审员"`, `"导入评审专家"`, 1)
	rawImported := mustRPC("bot.spec.import", map[string]any{"raw_json": importedSpec})
	var impBot bot.Bot
	_ = json.Unmarshal(rawImported, &impBot)
	rawImpScheds := mustRPC("bot.schedules.list", map[string]any{"bot_id": impBot.BotID})
	var schedWrap struct {
		Schedules []bot.Schedule `json:"schedules"`
	}
	_ = json.Unmarshal(rawImpScheds, &schedWrap)
	if len(schedWrap.Schedules) != 1 || schedWrap.Schedules[0].Enabled {
		t.Fatalf("expected imported routine to start disabled until Dry Run, got %+v", schedWrap.Schedules)
	}

	// 6. Verify 24h stale checkpoint expiry (`G7`)
	staleSess, _ := st.CreateSession(context.Background(), session.SessionMeta{OrgID: "acme", UserID: "m5-user"})
	_, _ = st.TryStartTurn(context.Background(), staleSess.SessionID, "turn_stale_1")
	_ = st.SaveCheckpoint(context.Background(), session.TurnCheckpoint{
		GateID:      "appr_stale_25h",
		GateKind:    "approval",
		SessionID:   staleSess.SessionID,
		OrgID:       "acme",
		UserID:      "m5-user",
		TurnID:      "turn_stale_1",
		CreatedAtMs: time.Now().Add(-25 * time.Hour).UnixMilli(),
	})
	cp.TickScheduler(context.Background(), time.Now())
	staleAfter, _ := st.GetSession(context.Background(), staleSess.SessionID)
	if staleAfter.TurnStatus != session.TurnFailed {
		t.Fatalf("expected 25h-old checkpoint to be reaped by TickScheduler, got status=%s", staleAfter.TurnStatus)
	}
}
