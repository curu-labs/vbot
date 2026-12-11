package server

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/control/bot"
	"github.com/curu-labs/vbot-controld/control/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/agent"
	"github.com/curu-labs/vbot-controld/internal/api"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/runner"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

// modelRecordingProvider records the model of every call. It answers a fresh
// inbox batch with a send to the user and ends the run after the tool result.
type modelRecordingProvider struct {
	mu     sync.Mutex
	models []string
}

func (m *modelRecordingProvider) StreamTurn(_ context.Context, req llm.StreamRequest, _ llm.StreamCallbacks) (llm.StreamResult, error) {
	m.mu.Lock()
	m.models = append(m.models, req.Model)
	m.mu.Unlock()
	if n := len(req.Messages); n > 0 {
		for _, b := range req.Messages[n-1].Blocks {
			if b.Type == "tool_result" {
				return llm.StreamResult{Text: "ok"}, nil
			}
		}
	}
	args, _ := json.Marshal(map[string]string{"to": "user", "text": "ok"})
	return llm.StreamResult{ToolCalls: []llm.ToolCall{{ID: "c_send_ok", Name: agent.ToolSend, Arguments: args}}}, nil
}

func (m *modelRecordingProvider) recordedModels() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, len(m.models))
	copy(out, m.models)
	return out
}

func TestModelSync_DefaultModelAndSessionBotConsistency(t *testing.T) {
	authn := tenant.NewAuthenticator("model-sync-secret")
	exp := time.Now().Add(time.Hour).Unix()
	aliceTok, _ := authn.SignToken(tenant.Principal{OrgID: "org_acme", UserID: "user_alice", ExpUnix: exp})

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	prov := &modelRecordingProvider{}
	cp := newTestCP(t, prov, hub, nil, authn)
	cp.SetVault(ecosystem.NewVault("model-sync-vault-key"))
	cp.HubDir = resolveTestHubDir(t)
	if _, err := cp.SyncHub(context.Background(), true); err != nil {
		t.Fatalf("SyncHub failed: %v", err)
	}
	handler := cp.Handler()

	// 1. Bootstrap primary Bot (model starts empty: use system/user default).
	listResp := callRPC(t, handler, aliceTok, "bot.list", map[string]any{"auto_bootstrap": true})
	if listResp.Error != nil {
		t.Fatalf("bot.list failed: %+v", listResp.Error)
	}
	var listOut struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(listResp.Result, &listOut)
	if len(listOut.Bots) == 0 {
		t.Fatalf("expected bootstrapped bot")
	}
	primary := listOut.Bots[0]
	if primary.Model != "" {
		t.Fatalf("expected empty initial bot.model, got %q", primary.Model)
	}
	waitSessionIdle(t, cp, primary.SessionID)

	// submit sends a message and returns the models of the calls it caused.
	submit := func(prompt string) []string {
		t.Helper()
		before := len(prov.recordedModels())
		sent := len(sentToUser(t, cp, primary.SessionID))
		resp := callRPC(t, handler, aliceTok, "turn.submit", map[string]any{"session_id": primary.SessionID, "prompt": prompt})
		if resp.Error != nil {
			t.Fatalf("turn.submit %q failed: %+v", prompt, resp.Error)
		}
		waitFor(t, "reply to "+prompt, func() bool { return len(sentToUser(t, cp, primary.SessionID)) > sent })
		waitSessionIdle(t, cp, primary.SessionID)
		models := prov.recordedModels()[before:]
		if len(models) == 0 {
			t.Fatalf("no model call for %q", prompt)
		}
		return models
	}
	assertModel := func(models []string, want string) {
		t.Helper()
		for _, m := range models {
			if m != want {
				t.Fatalf("expected every call to use %q, got %v", want, models)
			}
		}
	}

	// 2. Save user default_model WITHOUT enabling custom BYOK provider. On the
	// platform gateway it is stored under its catalogue ID.
	saveResp := callRPC(t, handler, aliceTok, "user.llm.save", map[string]any{
		"provider_kind": "openai",
		"default_model": "claude-sonnet-5-5",
		"enabled":       false,
	})
	if saveResp.Error != nil {
		t.Fatalf("user.llm.save failed: %+v", saveResp.Error)
	}
	assertModel(submit("hello with user default model"), "claude-sonnet-5.5")

	// 3. The chat cannot pick a model any more (session.set_model is removed);
	// choosing the employee's model with `bot.update` syncs session.model too.
	if resp := callRPC(t, handler, aliceTok, "session.set_model", map[string]any{"session_id": primary.SessionID, "model": "claude-opus-5.5"}); resp.Error == nil || resp.Error.Code != api.CodeMethodNotFound {
		t.Fatalf("expected session.set_model to be removed (-32601), got %+v", resp.Error)
	}
	setResp := callRPC(t, handler, aliceTok, "bot.update", map[string]any{
		"bot_id": primary.BotID,
		"model":  "claude-opus-5.5",
	})
	if setResp.Error != nil {
		t.Fatalf("bot.update model failed: %+v", setResp.Error)
	}
	listAfterSet := callRPC(t, handler, aliceTok, "bot.list", map[string]any{})
	_ = json.Unmarshal(listAfterSet.Result, &listOut)
	if listOut.Bots[0].Model != "claude-opus-5.5" {
		t.Fatalf("expected bot.model 'claude-opus-5.5', got %q", listOut.Bots[0].Model)
	}
	if s, _ := cp.Agent.Store().GetSession(context.Background(), primary.SessionID); s.Model != "claude-opus-5.5" {
		t.Fatalf("expected session.model synced to 'claude-opus-5.5', got %q", s.Model)
	}
	assertModel(submit("hello with explicit bot model"), "claude-opus-5.5")

	// 4. Clear Bot model back to "" ("留空使用系统默认") via `bot.update` -> must clear session.model too.
	updResp := callRPC(t, handler, aliceTok, "bot.update", map[string]any{
		"bot_id": primary.BotID,
		"model":  "",
	})
	if updResp.Error != nil {
		t.Fatalf("bot.update failed: %+v", updResp.Error)
	}
	if s, _ := cp.Agent.Store().GetSession(context.Background(), primary.SessionID); s.Model != "" {
		t.Fatalf("expected session.model cleared with bot.model, got %q", s.Model)
	}
	assertModel(submit("hello after clearing bot model"), "claude-sonnet-5.5")
}
