package server

import (
	"context"
	"encoding/json"
	"github.com/curu-labs/vbot-controld/internal/office"
	sessionsqlite "github.com/curu-labs/vbot-controld/internal/storage/sqlite"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/runner"
	"github.com/curu-labs/agent-core/tenant"
	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
)

// Clients list the platform's models with llm.models, and a model the platform
// gateway does not serve is refused where it is chosen instead of failing every
// turn later. A user on their own gateway picks any model.
func TestPlatformModelCatalogue(t *testing.T) {
	store, err := sessionsqlite.Open(filepath.Join(t.TempDir(), "catalogue.sqlite"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	authn := tenant.NewAuthenticator("catalogue-secret")
	tok, _ := authn.SignToken(tenant.Principal{OrgID: "org_acme", UserID: "user_alice", ExpUnix: time.Now().Add(time.Hour).Unix()})
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	eng := office.MustNewEngine(store, hub, &modelRecordingProvider{}, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
	cp.SetVault(ecosystem.NewVault("catalogue-vault-key"))
	cp.AllowPrivateEndpoints = true // the user's gateway below is an httptest server
	cp.HubDir = resolveTestHubDir(t)
	if _, err := cp.SyncHub(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	h := cp.Handler()
	call := func(method string, params map[string]any) protocol.RawFrame {
		t.Helper()
		return callRPC(t, h, tok, method, params)
	}
	refused := func(what string, resp protocol.RawFrame) {
		t.Helper()
		if resp.Error == nil || resp.Error.Code != protocol.CodeInvalidParams || !strings.Contains(resp.Error.Message, "claude-haiku-5.5") {
			t.Fatalf("%s: want an invalid-params error listing the catalogue, got %+v", what, resp.Error)
		}
	}

	var cat ModelCatalogResult
	resp := call("llm.models", nil)
	if resp.Error != nil || json.Unmarshal(resp.Result, &cat) != nil {
		t.Fatalf("llm.models = %+v", resp)
	}
	if cat.DefaultModel != DefaultPlatformModel || len(cat.Models) != len(DefaultPlatformModels()) || cat.Models[0].ContextWindow == 0 || cat.Models[0].Tier == "" {
		t.Fatalf("llm.models = %+v", cat)
	}

	var list struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(call("bot.list", map[string]any{"auto_bootstrap": true}).Result, &list)
	primary := list.Bots[0]

	refused("session.set_model", call("session.set_model", map[string]any{"session_id": primary.SessionID, "model": "claude-haiku-4-5"}))
	refused("bot.create", call("bot.create", map[string]any{"name": "B", "model": "default"}))
	refused("bot.update", call("bot.update", map[string]any{"bot_id": primary.BotID, "model": "gpt-4.1"}))
	refused("user.llm.save", call("user.llm.save", map[string]any{"provider_kind": "openai", "default_model": "gpt-4.1", "enabled": false}))
	refused("session.create", call("session.create", map[string]any{"runner_id": "r1", "model": "gpt-4.1"}))

	if resp := call("session.set_model", map[string]any{"session_id": primary.SessionID, "model": "Claude-Opus-5-5"}); resp.Error != nil {
		t.Fatalf("session.set_model with a catalogue alias: %+v", resp.Error)
	}
	if meta, _ := store.GetSession(context.Background(), primary.SessionID); meta.Model != "claude-opus-5.5" {
		t.Fatalf("session model = %q, want the catalogue ID", meta.Model)
	}

	// On the user's own gateway any model goes.
	byok := httptest.NewServer(http.NotFoundHandler())
	defer byok.Close()
	if resp := call("user.llm.save", map[string]any{"provider_kind": "openai", "base_url": byok.URL, "api_key": "sk-own", "default_model": "deepseek-v4.1-flash", "enabled": true}); resp.Error != nil {
		t.Fatalf("user.llm.save with an own gateway: %+v", resp.Error)
	}
	if resp := call("session.set_model", map[string]any{"session_id": primary.SessionID, "model": "deepseek-v4.1-flash"}); resp.Error != nil {
		t.Fatalf("session.set_model on an own gateway: %+v", resp.Error)
	}
	// Turning the own gateway off with a model only it serves is refused.
	refused("user.llm.save disabling", call("user.llm.save", map[string]any{"provider_kind": "openai", "base_url": byok.URL, "default_model": "deepseek-v4.1-flash", "enabled": false}))
}
