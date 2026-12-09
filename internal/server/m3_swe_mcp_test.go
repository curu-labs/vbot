package server

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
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

type zeroSecretRunnerMock struct {
	mu       sync.Mutex
	calls    []string
	rawInput []string
}

func (m *zeroSecretRunnerMock) WorkspaceSnapshot(_ context.Context, _ string, _ protocol.WorkspaceSnapshotParams) (protocol.WorkspaceSnapshotResult, error) {
	return protocol.WorkspaceSnapshotResult{WorkspaceRoot: "/workspace"}, nil
}

func (m *zeroSecretRunnerMock) ExecuteTool(_ context.Context, _ string, p protocol.ToolExecuteParams, _ runner.StreamCallback) (protocol.ToolExecuteResult, error) {
	m.mu.Lock()
	m.calls = append(m.calls, p.ToolName)
	m.rawInput = append(m.rawInput, string(p.Arguments))
	m.mu.Unlock()

	var args map[string]any
	_ = json.Unmarshal(p.Arguments, &args)

	switch p.ToolName {
	case "Bash":
		cmd, _ := args["command"].(string)
		if strings.HasPrefix(cmd, "git status") {
			return protocol.ToolExecuteResult{
				ExecutionID: p.ExecutionID,
				Status:      protocol.ToolStatusOk,
				Output:      " M src/auth.go\n?? .github/workflows/ci.yml\n",
			}, nil
		}
		if strings.HasPrefix(cmd, "git diff") {
			return protocol.ToolExecuteResult{
				ExecutionID: p.ExecutionID,
				Status:      protocol.ToolStatusOk,
				Output:      "diff --git a/src/auth.go b/src/auth.go\n+func Verify() bool { return true }\n",
			}, nil
		}
	case "fs.read_raw":
		fp, _ := args["file_path"].(string)
		content := "package auth\nfunc Verify() bool { return true }\n"
		if strings.Contains(fp, "ci.yml") {
			content = "name: CI\non: [push]\n"
		}
		return protocol.ToolExecuteResult{
			ExecutionID: p.ExecutionID,
			Status:      protocol.ToolStatusOk,
			Output:      base64.StdEncoding.EncodeToString([]byte(content)),
		}, nil
	}
	return protocol.ToolExecuteResult{ExecutionID: p.ExecutionID, Status: protocol.ToolStatusOk}, nil
}

func TestM3_SSRFGuard_VaultEncryption_StreamableMCP_AndZeroSecretSWEPR(t *testing.T) {
	const secretPAT = "ghp_TopSecretNeverInSandbox9876"

	// 1. Mock GitHub REST API v3 server verifying Bearer PAT & recording created branch + PR
	var createdRef atomic.Value
	var createdPRTitle atomic.Value
	var receivedAuthHeader atomic.Value

	ghServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedAuthHeader.Store(r.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/user":
			_ = json.NewEncoder(w).Encode(map[string]any{"login": "alice", "id": 1})
		case r.Method == http.MethodGet && r.URL.Path == "/repos/acme/vbot/pulls/7":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":   7,
				"title":    "Fix token refresh race",
				"state":    "open",
				"html_url": "https://github.example/acme/vbot/pull/7",
				"body":     "Fixes concurrent token refresh",
				"user":     map[string]any{"login": "alice"},
				"base":     map[string]any{"ref": "main"},
				"head":     map[string]any{"ref": "feat/refresh"},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/repos/acme/vbot/pulls/7/files":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"filename": "auth.go", "status": "modified", "additions": 5, "deletions": 1, "patch": "@@ -1 +1,5 @@\n+mu.Lock()"},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/repos/acme/vbot/branches/main":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"commit": map[string]any{
					"sha": "base_commit_111",
					"commit": map[string]any{
						"tree": map[string]any{"sha": "base_tree_222"},
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/acme/vbot/git/blobs":
			_ = json.NewEncoder(w).Encode(map[string]any{"sha": "blob_sha_333"})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/acme/vbot/git/trees":
			_ = json.NewEncoder(w).Encode(map[string]any{"sha": "tree_sha_444"})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/acme/vbot/git/commits":
			_ = json.NewEncoder(w).Encode(map[string]any{"sha": "new_commit_555"})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/acme/vbot/git/refs":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			createdRef.Store(body["ref"])
			_ = json.NewEncoder(w).Encode(map[string]any{"ref": body["ref"]})
		case r.Method == http.MethodPost && r.URL.Path == "/repos/acme/vbot/pulls":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			createdPRTitle.Store(body["title"])
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":   42,
				"html_url": "https://github.example/acme/vbot/pull/42",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ghServer.Close()

	// 2. Mock Streamable HTTP MCP server (`text/event-stream` + `Mcp-Session-Id` + read/write hints)
	mcpServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     int64           `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Mcp-Session-Id", "mcp_sess_abc")

		switch req.Method {
		case "initialize":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  map[string]any{"protocolVersion": "2025-03-26"},
			})
		case "notifications/initialized":
			w.WriteHeader(http.StatusAccepted)
		case "tools/list":
			// Respond via Streamable HTTP SSE (`text/event-stream`)!
			w.Header().Set("Content-Type", "text/event-stream")
			resp, _ := json.Marshal(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"tools": []map[string]any{
						{
							"name":        "list_tickets",
							"description": "Read-only ticket query",
							"annotations": map[string]any{"readOnlyHint": true},
						},
						{
							"name":        "close_ticket",
							"description": "Mutating ticket close",
							"annotations": map[string]any{"readOnlyHint": false},
						},
					},
				},
			})
			_, _ = fmt.Fprintf(w, "event: message\ndata: %s\n\n", string(resp))
		case "tools/call":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"content": []map[string]any{{"type": "text", "text": "TICKET-101: Open"}},
				},
			})
		}
	}))
	defer mcpServer.Close()

	// 3. Verify SSRF Guard rejects cloud metadata & loopback when `allowPrivate=false`
	if _, err := ecosystem.ValidateExternalEndpoint("http://169.254.169.254/latest/meta-data", false); err == nil {
		t.Fatalf("expected SSRF protection to block 169.254.169.254")
	}
	if _, err := ecosystem.ValidateExternalEndpoint("http://127.0.0.1:8080/mcp", false); err == nil {
		t.Fatalf("expected SSRF protection to block loopback when allowPrivate=false")
	}

	// 4. Spin up ControlPlane with real SQLite + Vault + SWE Bot
	st, err := session.NewSQLiteStore(":memory:")
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer st.Close()

	runnerMock := &zeroSecretRunnerMock{}
	var step atomic.Int32
	prov := scriptedBotProvider{fn: func(_ llm.StreamRequest) llm.StreamResult {
		switch step.Add(1) {
		case 1:
			// Step 1: Call read-only MCP tool (`list_tickets`) + `pr_fetch` -> both allowed immediately!
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{ID: "c_mcp_ro", Name: "mcp__tracker__list_tickets", Arguments: json.RawMessage(`{}`)},
					{ID: "c_pr_ro", Name: "pr_fetch", Arguments: json.RawMessage(`{"repo":"acme/vbot","pr_number":7}`)},
				},
				StopReason: "tool_use",
			}
		case 2:
			// Step 2: Call `swe_propose_pr` -> suspends into Pending Inbox with Diff + Sensitive File warning!
			return llm.StreamResult{
				ToolCalls: []llm.ToolCall{
					{
						ID:        "c_swe_pr",
						Name:      "swe_propose_pr",
						Arguments: json.RawMessage(`{"repo":"acme/vbot","branch_name":"auth-fix","title":"Draft title","body":"Initial PR body"}`),
					},
				},
				StopReason: "tool_use",
			}
		default:
			return llm.StreamResult{Text: "PR #42 created cleanly!", StopReason: "end_turn"}
		}
	}}

	authn := tenant.NewAuthenticator("")
	hub := runner.NewClusterHub("", runner.HubOptions{Authenticator: authn})
	engine := loop.NewEngine(st, runnerMock, policy.NewBroker(), prov, loop.Config{})
	cp := NewAuthenticatedControlPlane(st, hub, engine, authn)
	cp.SetVault(ecosystem.NewVault("unit-test-master-secret-2026"))
	cp.AllowPrivateEndpoints = true // allow local httptest servers
	cp.RunnerExec = runnerMock
	cp.HubDir = resolveTestHubDir(t)

	httpSrv := httptest.NewServer(cp.Handler())
	defer httpSrv.Close()

	rpcCall := func(method string, params any) json.RawMessage {
		t.Helper()
		body, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      "1",
			"method":  method,
			"params":  params,
		})
		req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/rpc", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer acme:swe-tester")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("rpc %s http err: %v", method, err)
		}
		defer resp.Body.Close()
		var env struct {
			Result json.RawMessage    `json:"result"`
			Error  *protocol.RpcError `json:"error"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&env); err != nil {
			t.Fatalf("decode %s: %v", method, err)
		}
		if env.Error != nil {
			t.Fatalf("rpc %s failed: [%d] %s", method, env.Error.Code, env.Error.Message)
		}
		return env.Result
	}

	// 5. Save encrypted GitHub connection & Streamable HTTP MCP connection; verify secret is masked!
	pat := secretPAT
	rawGH := rpcCall("ecosystem.connections.save", ecosystem.SaveConnectionInput{
		Name:        "GitHub Enterprise",
		Slug:        "github",
		Kind:        ecosystem.ConnKindGitHub,
		EndpointURL: ghServer.URL,
		Secret:      &pat,
	})
	var ghConn ecosystem.AppConnection
	_ = json.Unmarshal(rawGH, &ghConn)
	if !ghConn.HasSecret || ghConn.SecretMask != "***9876" || strings.Contains(string(rawGH), secretPAT) {
		t.Fatalf("expected encrypted masked secret ***9876 without raw leak, got %s", string(rawGH))
	}

	rawMCP := rpcCall("ecosystem.connections.save", ecosystem.SaveConnectionInput{
		Name:        "Issue Tracker",
		Slug:        "tracker",
		Kind:        ecosystem.ConnKindMCPHTTP,
		EndpointURL: mcpServer.URL,
	})
	var mcpConn ecosystem.AppConnection
	_ = json.Unmarshal(rawMCP, &mcpConn)

	// Verify SSE `tools/list` discovery
	rawTools := rpcCall("ecosystem.connections.tools", map[string]any{"connection_id": mcpConn.ConnectionID})
	var toolsWrap struct {
		Tools []ecosystem.RemoteMcpTool `json:"tools"`
	}
	_ = json.Unmarshal(rawTools, &toolsWrap)
	if len(toolsWrap.Tools) != 2 || !toolsWrap.Tools[0].ReadOnlyHint || toolsWrap.Tools[1].Effective != "ask" {
		t.Fatalf("unexpected discovered MCP tools: %+v", toolsWrap.Tools)
	}

	// 6. Create SWE Bot bound to runner & grant both connections
	rawBot := rpcCall("bot.create", map[string]any{
		"template_id": "swe-engineer",
		"runner_id":   "vm-swe-1",
	})
	var sweBot bot.Bot
	_ = json.Unmarshal(rawBot, &sweBot)
	// Manually set runner_id on session since no sandbox pool is attached in this unit test
	db, _ := st.Database()
	_, _ = db.Exec(`UPDATE sessions SET runner_id = 'vm-swe-1' WHERE session_id = ?`, sweBot.SessionID)

	rpcCall("bot.grants.save", map[string]any{
		"bot_id":        sweBot.BotID,
		"connection_id": ghConn.ConnectionID,
		"enabled":       true,
	})
	rpcCall("bot.grants.save", map[string]any{
		"bot_id":        sweBot.BotID,
		"connection_id": mcpConn.ConnectionID,
		"enabled":       true,
	})

	// 7. Submit turn -> runs `mcp__tracker__list_tickets` + `pr_fetch`, then suspends on `swe_propose_pr`!
	rpcCall("turn.submit", map[string]any{
		"session_id": sweBot.SessionID,
		"prompt":     "Check PR #7 and open fix PR",
	})

	var inbox []PendingInboxItem
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		res := rpcCall("pending.list", map[string]any{})
		var wrap struct {
			Items []PendingInboxItem `json:"items"`
		}
		_ = json.Unmarshal(res, &wrap)
		if len(wrap.Items) > 0 {
			inbox = wrap.Items
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if len(inbox) != 1 || inbox[0].ToolName != "swe_propose_pr" {
		t.Fatalf("expected swe_propose_pr in Pending Inbox, got %+v", inbox)
	}
	if !strings.Contains(string(inbox[0].OutboundRequest), ".github/workflows/ci.yml") {
		t.Fatalf("expected sensitive workflow path warning in outbound_request, got %s", string(inbox[0].OutboundRequest))
	}

	// 8. Approve with patch (`allow_with_patch` modifying branch_name & PR title)
	rpcCall("approval.respond", map[string]any{
		"session_id":  sweBot.SessionID,
		"approval_id": inbox[0].GateID,
		"decision":    "allow_with_patch",
		"modified_arguments": map[string]any{
			"repo":        "acme/vbot",
			"branch_name": "verified-auth-fix",
			"title":       "fix(auth): resolve token refresh race",
			"body":        "Reviewed & approved in VBot Pending Inbox",
		},
	})

	deadline = time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if createdPRTitle.Load() != nil {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	if gotRef, _ := createdRef.Load().(string); gotRef != "refs/heads/swe/verified-auth-fix" {
		t.Fatalf("expected branch refs/heads/swe/verified-auth-fix, got %q", gotRef)
	}
	if gotTitle, _ := createdPRTitle.Load().(string); gotTitle != "fix(auth): resolve token refresh race" {
		t.Fatalf("expected patched PR title, got %q", gotTitle)
	}
	if gotAuth, _ := receivedAuthHeader.Load().(string); gotAuth != "Bearer "+secretPAT {
		t.Fatalf("expected GitHub server to receive decrypted PAT from ControlPlane, got %q", gotAuth)
	}

	// 9. CRITICAL SECURITY INVARIANT: Verify ZERO bytes of `secretPAT` ever entered Runner arguments!
	runnerMock.mu.Lock()
	allRunnerInputs := strings.Join(runnerMock.rawInput, "\n")
	runnerMock.mu.Unlock()
	if strings.Contains(allRunnerInputs, secretPAT) {
		t.Fatalf("SECURITY VIOLATION: GitHub PAT leaked into Runner tool arguments!")
	}
}
