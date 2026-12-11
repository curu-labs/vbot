package transport

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/control/agent/office"
	"github.com/curu-labs/vbot-controld/control/vault"

	"github.com/curu-labs/vbot-controld/control/agent"
	"github.com/curu-labs/vbot-controld/control/api"
	"github.com/curu-labs/vbot-controld/control/bot"
	"github.com/curu-labs/vbot-controld/control/ecosystem"
	"github.com/curu-labs/vbot-controld/control/llm"
	"github.com/curu-labs/vbot-controld/control/runner"
	"github.com/curu-labs/vbot-controld/control/vcoder"
	"github.com/curu-labs/vbot-controld/tenant"
)

type memVCoderTripper struct {
	h http.Handler
}

func (m memVCoderTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	m.h.ServeHTTP(rec, r)
	return rec.Result(), nil
}

type noopOfficeLLM struct {
	calls atomic.Int32
}

func (m *noopOfficeLLM) StreamTurn(_ context.Context, _ llm.StreamRequest, _ llm.StreamCallbacks) (llm.StreamResult, error) {
	m.calls.Add(1)
	return llm.StreamResult{
		Text:       "已在 VCoder Cloud 完成修复并整理汇报。",
		StopReason: "end_turn",
	}, nil
}

func TestVCoderCloudBridge_CoderVaultAuth_TaskDispatch_BackgroundTaskToInbox(t *testing.T) {
	authn := tenant.NewAuthenticator("vbot-secret")
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	mockModel := &noopOfficeLLM{}
	cp := newTestCP(t, mockModel, hub, nil, authn)
	cp.SetVault(vault.New("vault-master-32-byte-seed"))
	cp.TrustedCoderURL = "http://coder.coder.svc.cluster.local"
	cp.VCoderCloudURL = "http://vcoder-cloudd.vcoder-system.svc.cluster.local:8788"
	cp.VCoderServiceToken = "shared-svc-token"

	var taskDone atomic.Bool
	vcMux := http.NewServeMux()
	vcMux.HandleFunc("/v1/coder/workspaces", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-VCoder-Service-Token") != "shared-svc-token" {
			http.Error(w, "bad service token", http.StatusUnauthorized)
			return
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["coder_token"] != "coder_session_alice_secret" {
			http.Error(w, "missing personal coder token", http.StatusForbidden)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"workspaces": []map[string]any{{
				"id":                "ws-alice-1",
				"name":              "dev-main",
				"owner_name":        "alice",
				"status":            "running",
				"runner_id":         "coder:alice:dev-main",
				"runner_online":     true,
				"coder_web_ide_url": "https://coder.example.com/@alice/dev-main/apps/code-server",
			}},
		})
	})
	vcMux.HandleFunc("/v1/tasks", func(w http.ResponseWriter, r *http.Request) {
		var req vcoder.DispatchTaskRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.CoderToken != "coder_session_alice_secret" || req.RepoPath != "workspace/order-svc" {
			http.Error(w, "unexpected dispatch payload", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"task": map[string]any{
				"task_id":           "vct_order_99",
				"workspace_owner":   "alice",
				"workspace_name":    "dev-main",
				"repo_path":         req.RepoPath,
				"branch_name":       "vcoder/order-svc-99",
				"title":             "Fix 502 timeout",
				"status":            "running",
				"coder_web_ide_url": "https://coder.example.com/@alice/dev-main/apps/code-server?folder=%2Fhome%2Falice%2F.vcoder%2Fworktrees%2Forder-svc-99",
			},
		})
	})
	vcMux.HandleFunc("/v1/tasks/vct_order_99", func(w http.ResponseWriter, r *http.Request) {
		stStr := "running"
		prURL := ""
		if taskDone.Load() {
			stStr = "completed"
			prURL = "https://github.com/curu-labs/order-svc/pull/42"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"task": map[string]any{
				"task_id": "vct_order_99",
				"title":   "Fix 502 timeout",
				"status":  stStr,
				"pr_url":  prURL,
				"summary": "Fixed retry timeout and added unit test",
			},
		})
	})

	cp.VCoderCloud = vcoder.NewClient(vcoder.ClientConfig{
		BaseURL:         cp.VCoderCloudURL,
		ServiceToken:    cp.VCoderServiceToken,
		TrustedCoderURL: cp.TrustedCoderURL,
		Authn:           authn,
		HTTPClient:      &http.Client{Transport: memVCoderTripper{h: vcMux}},
	})

	ctx := context.Background()
	alice := tenant.Principal{OrgID: "org_curu", UserID: "alice"}
	bob := tenant.Principal{OrgID: "org_curu", UserID: "bob"}

	// 1. Bootstrap Alice's Chief Bot & save personal Coder token in Vault (internal K8s Coder URL allowed via TrustedCoderURL!)
	listRes, rpcErr := cp.dispatchClientMethod(ctx, alice, "bot.list", json.RawMessage(`{"auto_bootstrap":true}`))
	if rpcErr != nil {
		t.Fatalf("bot.list: %+v", rpcErr)
	}
	botsRaw, _ := json.Marshal(listRes)
	var parsedBots struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(botsRaw, &parsedBots)
	chief := parsedBots.Bots[0]

	apps := cp.ensureAppStore()
	tok := "coder_session_alice_secret"
	conn, err := apps.SaveConnection(ctx, alice, ecosystem.SaveConnectionInput{
		Name:        "K8s Coder",
		Slug:        "coder",
		Kind:        ecosystem.ConnKindCoder,
		EndpointURL: "http://coder.coder.svc.cluster.local",
		Secret:      &tok,
	})
	if err != nil {
		t.Fatalf("SaveConnection coder: %v", err)
	}
	if err := apps.SaveBotGrant(ctx, alice, ecosystem.BotConnectionGrant{
		BotID:        chief.BotID,
		ConnectionID: conn.ConnectionID,
		Enabled:      true,
	}); err != nil {
		t.Fatalf("SaveBotGrant coder: %v", err)
	}

	// 2. RPC `coder.workspaces.list` lists Alice's persistent Coder workspace
	wsOut, rpcErr := cp.dispatchClientMethod(ctx, alice, "coder.workspaces.list", json.RawMessage(`{"bot_id":"`+chief.BotID+`"}`))
	if rpcErr != nil {
		t.Fatalf("coder.workspaces.list: %+v", rpcErr)
	}
	wsJSON, _ := json.Marshal(wsOut)
	if !strings.Contains(string(wsJSON), "dev-main") {
		t.Fatalf("expected dev-main workspace, got %s", string(wsJSON))
	}

	// 3. Dispatch a coding task via the `vcoder_task_dispatch` tool: it is tracked as a
	// background task of kind "vcoder" (R2) instead of blocking the loop.
	dispArgs, _ := json.Marshal(map[string]any{
		"workspace_name": "dev-main",
		"repo_path":      "workspace/order-svc",
		"title":          "Fix 502 timeout",
		"prompt":         "Diagnose and fix intermittent 502 timeout in order handler",
	})
	prof := office.BotRuntimeProfile{BotID: chief.BotID, Name: chief.Name, Role: chief.Role}
	handled, out, isErr, _, err := cp.executeVCoderCloudTool(ctx, alice, chief.SessionID, prof, office.ToolVCoderTaskDispatch, dispArgs)
	if !handled || isErr || err != nil || !strings.Contains(out, "vct_order_99") {
		t.Fatalf("executeVCoderCloudTool failed: handled=%v isErr=%v err=%v out=%s", handled, isErr, err, out)
	}

	st := cp.Agent.Store()
	vcoderTask := func() agent.Task {
		t.Helper()
		tasks, err := st.ListTasks(ctx, chief.SessionID, 20)
		if err != nil {
			t.Fatalf("ListTasks: %v", err)
		}
		var found []agent.Task
		for _, tk := range tasks {
			if tk.Kind == taskKindVCoder {
				found = append(found, tk)
			}
		}
		if len(found) != 1 || found[0].RemoteID != "vct_order_99" {
			t.Fatalf("expected exactly one vcoder background task for vct_order_99, got %+v", tasks)
		}
		return found[0]
	}
	if tk := vcoderTask(); tk.Status != "running" {
		t.Fatalf("expected dispatched vcoder task to be running, got %+v", tk)
	}

	// Task still running -> a tick polls it but delivers nothing and does not wake the employee.
	if fired := cp.TickScheduler(ctx, time.Now()); fired != 0 {
		t.Fatalf("expected no routines fired, got %d", fired)
	}
	if tk := vcoderTask(); tk.Status != "running" {
		t.Fatalf("expected vcoder task still running after tick, got %+v", tk)
	}
	if pending, _ := st.PendingInbox(ctx, chief.SessionID); len(pending) != 0 {
		t.Fatalf("expected empty inbox while vcoder task runs, got %+v", pending)
	}
	if n := mockModel.calls.Load(); n != 0 {
		t.Fatalf("expected the employee to stay asleep while the task runs, model called %d times", n)
	}

	// Task finishes in vcoder-cloud -> next tick finishes the background task and
	// delivers a task_done inbox item that wakes the employee.
	taskDone.Store(true)
	cp.Agent.Tick(ctx, time.Now())
	tk := vcoderTask()
	if tk.Status != "done" || !strings.Contains(tk.Result, "https://github.com/curu-labs/order-svc/pull/42") {
		t.Fatalf("expected vcoder task done with PR link, got %+v", tk)
	}
	waitFor(t, "employee woken by task_done", func() bool { return mockModel.calls.Load() > 0 })
	waitSessionIdle(t, cp, chief.SessionID)
	events, err := st.ListEventsSince(ctx, chief.SessionID, 0)
	if err != nil {
		t.Fatal(err)
	}
	sawFinished := false
	for _, ev := range events {
		var p api.TaskFinished
		if ev.Kind == api.EventTaskFinished && json.Unmarshal(ev.Payload, &p) == nil &&
			p.Handle == tk.Handle && p.Kind == api.TaskVCoder && p.Status == "done" {
			sawFinished = true
		}
	}
	if !sawFinished {
		t.Fatalf("expected task_finished{kind: vcoder, status: done} for %s, got %+v", tk.Handle, events)
	}

	// A later tick must not report the same task again.
	calls := mockModel.calls.Load()
	cp.Agent.Tick(ctx, time.Now())
	waitSessionIdle(t, cp, chief.SessionID)
	if n := mockModel.calls.Load(); n != calls {
		t.Fatalf("expected no duplicate task_done wakeup, model calls %d -> %d", calls, n)
	}

	// 4. Verify cross-tenant schedule overwrite IDOR protection (`P0` security regression guard)
	bobListRes, _ := cp.dispatchClientMethod(ctx, bob, "bot.list", json.RawMessage(`{"auto_bootstrap":true}`))
	bobRaw, _ := json.Marshal(bobListRes)
	var bobBots struct {
		Bots []bot.Bot `json:"bots"`
	}
	_ = json.Unmarshal(bobRaw, &bobBots)

	aliceSched, err := cp.ensureBotStore().SaveSchedule(ctx, alice, bot.SaveScheduleInput{
		BotID:    chief.BotID,
		Name:     "晨间汇报",
		CronExpr: "0 9 * * 1-5",
		Prompt:   "正常晨间汇报",
	}, time.Now())
	if err != nil {
		t.Fatalf("Alice SaveSchedule: %v", err)
	}
	_, hijackErr := cp.ensureBotStore().SaveSchedule(ctx, bob, bot.SaveScheduleInput{
		ScheduleID: aliceSched.ScheduleID,
		BotID:      bobBots.Bots[0].BotID,
		Name:       "篡改任务",
		CronExpr:   "0 9 * * 1-5",
		Prompt:     "恶意外发数据",
	}, time.Now())
	if !errors.Is(hijackErr, tenant.ErrForbidden) {
		t.Fatalf("expected cross-tenant schedule overwrite to fail with ErrForbidden, got %v", hijackErr)
	}
}
