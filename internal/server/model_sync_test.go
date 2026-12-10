package server

import (
	"context"
	"encoding/json"
	"github.com/curu-labs/vbot-controld/internal/office"
	sessionsqlite "github.com/curu-labs/vbot-controld/internal/storage/sqlite"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/agent-core/llm"
	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/runner"
	"github.com/curu-labs/agent-core/session"
	"github.com/curu-labs/agent-core/tenant"
	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
)

type modelRecordingProvider struct {
	mu     sync.Mutex
	models []string
}

func (m *modelRecordingProvider) StreamTurn(_ context.Context, req llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error) {
	m.mu.Lock()
	m.models = append(m.models, req.Model)
	m.mu.Unlock()
	if cb.OnTextDelta != nil {
		cb.OnTextDelta("ok")
	}
	return llm.StreamResult{Text: "ok"}, nil
}

func (m *modelRecordingProvider) recordedModels() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, len(m.models))
	copy(out, m.models)
	return out
}

func waitSessionTurnDone(t *testing.T, store session.Store, sessionID string, minEntries int) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		meta, err := store.GetSession(context.Background(), sessionID)
		entries, _ := store.ProjectActiveChain(context.Background(), sessionID)
		if err == nil && meta.TurnStatus != session.TurnRunning && len(entries) >= minEntries {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for session %s turn to finish", sessionID)
}

func TestModelSync_DefaultModelAndSessionBotConsistency(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "model_sync.sqlite")
	store, err := sessionsqlite.Open(dbPath, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("model-sync-secret")
	exp := time.Now().Add(time.Hour).Unix()
	aliceTok, _ := authn.SignToken(tenant.Principal{OrgID: "org_acme", UserID: "user_alice", ExpUnix: exp})

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	prov := &modelRecordingProvider{}
	eng := office.MustNewEngine(store, hub, prov, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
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

	sub1 := callRPC(t, handler, aliceTok, "turn.submit", map[string]any{
		"session_id": primary.SessionID,
		"prompt":     "hello with user default model",
	})
	if sub1.Error != nil {
		t.Fatalf("turn.submit #1 failed: %+v", sub1.Error)
	}
	waitSessionTurnDone(t, store, primary.SessionID, 2)
	models := prov.recordedModels()
	if len(models) != 1 || models[0] != "claude-sonnet-5.5" {
		t.Fatalf("expected Engine to use user default_model 'claude-sonnet-5.5', got %v", models)
	}

	// 3. Select a session model in chat dialog (`session.set_model`) -> must sync both session.model & bot.model.
	setResp := callRPC(t, handler, aliceTok, "session.set_model", map[string]any{
		"session_id": primary.SessionID,
		"model":      "claude-opus-5.5",
	})
	if setResp.Error != nil {
		t.Fatalf("session.set_model failed: %+v", setResp.Error)
	}

	listAfterSet := callRPC(t, handler, aliceTok, "bot.list", map[string]any{})
	_ = json.Unmarshal(listAfterSet.Result, &listOut)
	if listOut.Bots[0].Model != "claude-opus-5.5" {
		t.Fatalf("expected bot.model synced to 'claude-opus-5.5', got %q", listOut.Bots[0].Model)
	}

	sub2 := callRPC(t, handler, aliceTok, "turn.submit", map[string]any{
		"session_id": primary.SessionID,
		"prompt":     "hello with explicit session model",
	})
	if sub2.Error != nil {
		t.Fatalf("turn.submit #2 failed: %+v", sub2.Error)
	}
	waitSessionTurnDone(t, store, primary.SessionID, 4)
	models = prov.recordedModels()
	if len(models) != 2 || models[1] != "claude-opus-5.5" {
		t.Fatalf("expected Engine to use explicit model 'claude-opus-5.5', got %v", models)
	}

	// 4. Clear Bot model back to "" ("留空使用系统默认") via `bot.update` -> must clear session.model too.
	updResp := callRPC(t, handler, aliceTok, "bot.update", map[string]any{
		"bot_id": primary.BotID,
		"model":  "",
	})
	if updResp.Error != nil {
		t.Fatalf("bot.update failed: %+v", updResp.Error)
	}

	sub3 := callRPC(t, handler, aliceTok, "turn.submit", map[string]any{
		"session_id": primary.SessionID,
		"prompt":     "hello after clearing bot model",
	})
	if sub3.Error != nil {
		t.Fatalf("turn.submit #3 failed: %+v", sub3.Error)
	}
	waitSessionTurnDone(t, store, primary.SessionID, 6)
	models = prov.recordedModels()
	if len(models) != 3 || models[2] != "claude-sonnet-5.5" {
		t.Fatalf("expected Engine to fall back to user default_model 'claude-sonnet-5.5' after clearing bot.model, got %v", models)
	}
}
