package server

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/loop"
	"github.com/curu-labs/vbot-controld/internal/policy"
	"github.com/curu-labs/vbot-controld/internal/runner"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

type onboardingRecordingProvider struct {
	mu       sync.Mutex
	requests []llm.StreamRequest
}

func (p *onboardingRecordingProvider) StreamTurn(_ context.Context, req llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error) {
	p.mu.Lock()
	p.requests = append(p.requests, req)
	p.mu.Unlock()

	msg := "你好！我是你的专属 AI 助理，请问想怎么称呼我？"
	if cb.OnTextDelta != nil {
		cb.OnTextDelta(msg)
	}
	return llm.StreamResult{Text: msg}, nil
}

func (p *onboardingRecordingProvider) snapshot() []llm.StreamRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]llm.StreamRequest, len(p.requests))
	copy(out, p.requests)
	return out
}

func TestOnboarding_DeferredUntilLLMReady_AndOneShotBootstrap(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "onboarding.sqlite")
	store, err := session.NewSQLiteStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	authn := tenant.NewAuthenticator("onboarding-secret")
	exp := time.Now().Add(time.Hour).Unix()
	alice := tenant.Principal{OrgID: "org_acme", UserID: "user_alice", ExpUnix: exp}
	aliceTok, _ := authn.SignToken(alice)

	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	prov := &onboardingRecordingProvider{}
	eng := loop.NewEngine(store, hub, policy.NewBroker(), prov, loop.Config{})
	cp := NewAuthenticatedControlPlane(store, hub, eng, authn)
	cp.SetVault(ecosystem.NewVault("onboarding-vault-key"))
	cp.HubDir = resolveTestHubDir(t)
	if _, err := cp.SyncHub(context.Background(), true); err != nil {
		t.Fatalf("SyncHub failed: %v", err)
	}
	handler := cp.Handler()

	// 1. Before LLM is ready, `bot.list(auto_bootstrap: true)` keeps `first_skill` intact without firing a failing turn.
	listResp := callRPC(t, handler, aliceTok, "bot.list", map[string]any{"auto_bootstrap": true})
	if listResp.Error != nil {
		t.Fatalf("bot.list failed: %+v", listResp.Error)
	}
	var listOut struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(listResp.Result, &listOut)
	if len(listOut.Bots) != 1 {
		t.Fatalf("expected 1 bootstrapped bot, got %d", len(listOut.Bots))
	}
	primary := listOut.Bots[0]
	if primary.FirstSkill != "assistant-getting-started" {
		t.Fatalf("expected deferred first_skill='assistant-getting-started', got %q", primary.FirstSkill)
	}
	if len(prov.snapshot()) != 0 {
		t.Fatalf("expected 0 LLM turns before LLM is ready, got %d", len(prov.snapshot()))
	}

	// 2. Enable LLM readiness and save LLM settings -> `resumePendingOnboarding` fires hidden bootstrap turn once!
	cp.EnableAutoOnboarding = true
	saveResp := callRPC(t, handler, aliceTok, "user.llm.save", map[string]any{
		"provider_kind": "anthropic",
		"default_model": "claude-sonnet-4-6",
		"enabled":       false,
	})
	if saveResp.Error != nil {
		t.Fatalf("user.llm.save failed: %+v", saveResp.Error)
	}
	waitSessionTurnDone(t, store, primary.SessionID, 2)

	reqs := prov.snapshot()
	if len(reqs) != 1 {
		t.Fatalf("expected 1 bootstrap LLM turn, got %d", len(reqs))
	}
	if len(reqs[0].Messages) == 0 || !strings.Contains(reqs[0].Messages[0].Blocks[0].Text, `skill_load("assistant-getting-started")`) {
		t.Fatalf("expected bootstrap prompt to request skill_load(\"assistant-getting-started\"), got %+v", reqs[0].Messages)
	}

	// Verify entry has `Subtype == "bootstrap"` so session summary title stays clean ("New Chat", not "[系统]...")
	entries, _ := store.ProjectActiveChain(context.Background(), primary.SessionID)
	if len(entries) != 2 || entries[0].Subtype != "bootstrap" {
		t.Fatalf("expected [bootstrap user entry, assistant entry], got %+v", entries)
	}
	summaries, _ := store.ListSessions(context.Background(), alice, 10)
	if len(summaries) > 0 && strings.Contains(summaries[0].Title, "[系统]") {
		t.Fatalf("bootstrap prompt leaked into session title: %q", summaries[0].Title)
	}

	// Verify `first_skill` was atomically claimed & cleared, and calling `user.llm.save` again does NOT re-trigger.
	listAfter := callRPC(t, handler, aliceTok, "bot.list", map[string]any{})
	var listAfterOut struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(listAfter.Result, &listAfterOut)
	if listAfterOut.Bots[0].FirstSkill != "" {
		t.Fatalf("expected first_skill cleared after claim, got %q", listAfterOut.Bots[0].FirstSkill)
	}
	_ = callRPC(t, handler, aliceTok, "user.llm.save", map[string]any{
		"provider_kind": "anthropic",
		"default_model": "claude-sonnet-4-6",
		"enabled":       false,
	})
	if len(prov.snapshot()) != 1 {
		t.Fatalf("expected one-shot onboarding not to re-run, got %d turns", len(prov.snapshot()))
	}

	// 3. Creating a specialist Bot when LLM is ready immediately runs its `getting_started` onboarding skill.
	createResp := callRPC(t, handler, aliceTok, "bot.create", map[string]any{
		"template_id": "plane-pm",
	})
	if createResp.Error != nil {
		t.Fatalf("bot.create(plane-pm) failed: %+v", createResp.Error)
	}
	var planeBot bot.Bot
	_ = json.Unmarshal(createResp.Result, &planeBot)
	waitSessionTurnDone(t, store, planeBot.SessionID, 2)

	reqs = prov.snapshot()
	if len(reqs) != 2 || !strings.Contains(reqs[1].Messages[0].Blocks[0].Text, `skill_load("plane-onboarding")`) {
		t.Fatalf("expected plane-pm onboarding turn with plane-onboarding, got %d turns", len(reqs))
	}
}
