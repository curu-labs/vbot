package server

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/curu-labs/vbot-controld/internal/office"
	sessionsqlite "github.com/curu-labs/vbot-controld/internal/storage/sqlite"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/agent-core/llm"
	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/runner"
	"github.com/curu-labs/agent-core/session"
	"github.com/curu-labs/agent-core/tenant"
	"github.com/curu-labs/vbot-controld/internal/bot"
)

type scriptedTidyLLM struct {
	mu      sync.Mutex
	replies []string
	calls   int
}

func (m *scriptedTidyLLM) StreamTurn(_ context.Context, _ llm.StreamRequest, cb llm.StreamCallbacks) (llm.StreamResult, error) {
	m.mu.Lock()
	idx := m.calls
	m.calls++
	reply := `{"actions":[]}`
	if idx < len(m.replies) {
		reply = m.replies[idx]
	}
	m.mu.Unlock()

	if cb.OnTextDelta != nil {
		cb.OnTextDelta(reply)
	}
	return llm.StreamResult{
		Text:       reply,
		StopReason: "end_turn",
		Usage:      llm.Usage{InputTokens: 120, OutputTokens: 45},
	}, nil
}

func TestScopedMemoryArchival_UndoJournal_AndTeamMemory_VBOT1_2_4(t *testing.T) {
	ctx := context.Background()
	st, err := sessionsqlite.Open(":memory:", nil)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer st.Close()

	cp := NewControlPlane(st, runner.NewHub(""), nil)
	bots := cp.ensureBotStore()
	// Lower personal active cap to 3 items so we can test archival deterministically and quickly.
	bots.SetBotMemoryQuota(3, 4000)

	alice := tenant.Principal{OrgID: "acme", UserID: "alice"}

	callRPC := func(method string, params any) (json.RawMessage, *protocol.RpcError) {
		rawParams, _ := json.Marshal(params)
		res, rpcErr := cp.dispatchClientMethod(tenant.WithPrincipal(ctx, alice), alice, method, rawParams)
		if rpcErr != nil {
			return nil, rpcErr
		}
		rawRes, _ := json.Marshal(res)
		return rawRes, nil
	}

	// Create primary/chief Bot and a non-primary specialist Bot.
	chief, err := cp.createBotWithPrimarySession(ctx, alice, bot.CreateBotInput{
		Name:         "首席助理",
		Role:         "chief",
		Instructions: "负责全局协调",
		IsPrimary:    true,
	})
	if err != nil {
		t.Fatalf("create chief: %v", err)
	}
	swe, err := cp.createBotWithPrimarySession(ctx, alice, bot.CreateBotInput{
		Name:         "SWE 工程师",
		Role:         "swe",
		Instructions: "负责编码实现",
		IsPrimary:    false,
	})
	if err != nil {
		t.Fatalf("create swe: %v", err)
	}

	chiefProf := office.BotRuntimeProfile{BotID: chief.BotID, Name: chief.Name, Role: chief.Role}
	sweProf := office.BotRuntimeProfile{BotID: swe.BotID, Name: swe.Name, Role: swe.Role}

	execTool := func(prof office.BotRuntimeProfile, sessionID, toolName string, args map[string]any) (string, error) {
		raw, _ := json.Marshal(args)
		return cp.ExecuteScopedMemoryTool(ctx, alice, sessionID, "turn_1", prof, toolName, raw)
	}

	// 1. Secret interception before saving (`VBOT-3` / `VBOT-30`): API keys and passwords must be blocked!
	if _, serr := execTool(chiefProf, chief.SessionID, office.ToolMemorySave, map[string]any{
		"content": "生产环境 OpenAI Key 是 sk-abcdefghijklmnopqrstuvwxyz123456",
	}); serr == nil || !strings.Contains(serr.Error(), "密钥") {
		t.Fatalf("expected secret memory to be blocked, got err=%v", serr)
	}

	// 2. Save 4 personal memories on `swe` (active quota = 3) -> 4th save archives oldest 1 without losing data (`VBOT-1`)!
	var memIDs []string
	for i := 1; i <= 4; i++ {
		out, terr := execTool(sweProf, swe.SessionID, office.ToolMemorySave, map[string]any{
			"content": fmt.Sprintf("第 %d 条记忆：关键架构规范关键字 alpha%d", i, i),
		})
		if terr != nil {
			t.Fatalf("save memory #%d failed: %v", i, terr)
		}
		if i == 4 && !strings.Contains(out, "已归档") {
			t.Fatalf("expected archival prompt on 4th save, got: %s", out)
		}
	}

	listRaw, rpcErr := callRPC("bot.memories.list", map[string]any{
		"bot_id":           swe.BotID,
		"include_archived": true,
	})
	if rpcErr != nil {
		t.Fatalf("bot.memories.list failed: %+v", rpcErr)
	}
	var listRes struct {
		Memories      []bot.BotMemory `json:"memories"`
		ArchivedCount int             `json:"archived_count"`
		Archived      []bot.BotMemory `json:"archived"`
	}
	_ = json.Unmarshal(listRaw, &listRes)
	if len(listRes.Memories) != 3 || listRes.ArchivedCount != 1 || len(listRes.Archived) != 1 {
		t.Fatalf("expected 3 hot + 1 archived, got hot=%d archivedCount=%d archived=%+v", len(listRes.Memories), listRes.ArchivedCount, listRes.Archived)
	}
	if !strings.Contains(listRes.Archived[0].Content, "alpha1") {
		t.Fatalf("expected oldest item alpha1 to be archived, got %+v", listRes.Archived[0])
	}
	for _, m := range listRes.Memories {
		memIDs = append(memIDs, m.MemoryID)
	}

	// `memory_recall` finds archived entry `alpha1`!
	recallOut, err := execTool(sweProf, swe.SessionID, office.ToolMemoryRecall, map[string]any{
		"query": "alpha1",
	})
	if err != nil || !strings.Contains(recallOut, "alpha1") || !strings.Contains(recallOut, "归档") {
		t.Fatalf("expected memory_recall to find archived alpha1, got out=%q err=%v", recallOut, err)
	}

	// `memory_list` lists personal memories cleanly.
	mlistOut, err := execTool(sweProf, swe.SessionID, office.ToolMemoryList, map[string]any{})
	if err != nil || !strings.Contains(mlistOut, "alpha4") || !strings.Contains(mlistOut, "alpha1") {
		t.Fatalf("unexpected memory_list output: %q err=%v", mlistOut, err)
	}

	// 3. Team shared memory (`VBOT-4`):
	// - Non-chief `swe` writing `scope="team"` is rejected with clear message.
	if _, terr := execTool(sweProf, swe.SessionID, office.ToolMemorySave, map[string]any{
		"scope":   "team",
		"content": "非首席尝试写入团队约定",
	}); terr == nil || !strings.Contains(terr.Error(), "只有首席 Bot") {
		t.Fatalf("expected non-chief team memory write to be rejected clearly, got %v", terr)
	}
	// - Chief writes `scope="team"` -> readable by `swe` in both system prompt AND `memory_recall`!
	if _, terr := execTool(chiefProf, chief.SessionID, office.ToolMemorySave, map[string]any{
		"scope":   "team",
		"content": "全团队汇报口径统一采用结论先行 + Plane 链接（代号 TEAM_CONVENTION_99）",
	}); terr != nil {
		t.Fatalf("chief team memory save failed: %v", terr)
	}
	swePrompt := bots.BuildSystemPromptSection(ctx, swe)
	if !strings.Contains(swePrompt, "团队共享记忆") || !strings.Contains(swePrompt, "TEAM_CONVENTION_99") {
		t.Fatalf("expected specialist Bot system prompt to include team shared memory, got:\n%s", swePrompt)
	}
	teamRecall, err := execTool(sweProf, swe.SessionID, office.ToolMemoryRecall, map[string]any{
		"query": "TEAM_CONVENTION_99",
	})
	if err != nil || !strings.Contains(teamRecall, "TEAM_CONVENTION_99") {
		t.Fatalf("expected specialist Bot memory_recall to find team memory, got %q err=%v", teamRecall, err)
	}

	// 4. In-place `replace_id`, `memory_forget`, Journal query, and Undo (`VBOT-2`):
	targetID := memIDs[0] // alpha4
	if _, rerr := execTool(sweProf, swe.SessionID, office.ToolMemorySave, map[string]any{
		"replace_id": targetID,
		"content":    "改写后的第 4 条记忆：升级到 beta4",
	}); rerr != nil {
		t.Fatalf("replace_id failed: %v", rerr)
	}
	if _, ferr := execTool(sweProf, swe.SessionID, office.ToolMemoryForget, map[string]any{
		"memory_id": targetID,
	}); ferr != nil {
		t.Fatalf("memory_forget failed: %v", ferr)
	}

	jRaw, rpcErr := callRPC("bot.memories.journal", map[string]any{
		"bot_id": swe.BotID,
		"scope":  "bot",
	})
	if rpcErr != nil {
		t.Fatalf("bot.memories.journal failed: %+v", rpcErr)
	}
	var jRes struct {
		Journal []bot.MemoryJournal `json:"journal"`
	}
	_ = json.Unmarshal(jRaw, &jRes)
	if len(jRes.Journal) < 6 {
		t.Fatalf("expected >= 6 journal entries (4 adds + 1 replace + 1 remove), got %d", len(jRes.Journal))
	}
	latestRemove := jRes.Journal[0]
	if latestRemove.Op != bot.MemoryOpRemove || latestRemove.Before == nil || !strings.Contains(latestRemove.Before.Content, "beta4") {
		t.Fatalf("expected top journal entry to be remove of beta4, got %+v", latestRemove)
	}
	prevReplace := jRes.Journal[1]
	if prevReplace.Op != bot.MemoryOpReplace || prevReplace.Before == nil || prevReplace.After == nil {
		t.Fatalf("expected second journal entry to be replace with before+after snapshots, got %+v", prevReplace)
	}

	// Undo the `remove` -> restores `beta4` AND logs an explicit `op="undo"` journal record!
	if _, uerr := callRPC("bot.memories.undo", map[string]any{"journal_id": latestRemove.JournalID}); uerr != nil {
		t.Fatalf("undo remove failed: %+v", uerr)
	}
	// Undoing the same entry twice returns conflict/error
	if _, uerr2 := callRPC("bot.memories.undo", map[string]any{"journal_id": latestRemove.JournalID}); uerr2 == nil {
		t.Fatalf("expected second undo on same journal entry to fail")
	}
	// Undo the `replace` -> restores original `alpha4`!
	if _, uerr := callRPC("bot.memories.undo", map[string]any{"journal_id": prevReplace.JournalID}); uerr != nil {
		t.Fatalf("undo replace failed: %+v", uerr)
	}

	afterUndoList, _ := bots.ListScopedMemories(ctx, alice, bot.MemoryScopeBot, swe.BotID, "", "", 0)
	foundRestoredAlpha4 := false
	for _, m := range afterUndoList {
		if m.MemoryID == targetID && strings.Contains(m.Content, "alpha4") {
			foundRestoredAlpha4 = true
		}
	}
	if !foundRestoredAlpha4 {
		t.Fatalf("expected %s restored back to alpha4 after undoing remove+replace, got %+v", targetID, afterUndoList)
	}

	// Verify the undo operations themselves are recorded in the journal (`VBOT-2` criterion 3)!
	jAfterRaw, _ := callRPC("bot.memories.journal", map[string]any{"bot_id": swe.BotID, "scope": "bot"})
	_ = json.Unmarshal(jAfterRaw, &jRes)
	if jRes.Journal[0].Op != bot.MemoryOpUndo || jRes.Journal[1].Op != bot.MemoryOpUndo {
		t.Fatalf("expected undo actions themselves to be recorded in journal, got top 2: %+v, %+v", jRes.Journal[0], jRes.Journal[1])
	}

	// Also verify HTTP REST `/api/team-memories` endpoint returns the team memory cleanly.
	req := httptest.NewRequest(http.MethodGet, "/api/team-memories?tier=all", nil)
	req.Header.Set("Authorization", "Bearer acme:alice")
	rec := httptest.NewRecorder()
	cp.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "TEAM_CONVENTION_99") {
		t.Fatalf("GET /api/team-memories failed: %d %s", rec.Code, rec.Body.String())
	}
}

func TestPostChatAutoTidyAndManualTidy_VBOT3(t *testing.T) {
	ctx := context.Background()
	st, err := sessionsqlite.Open(":memory:", nil)
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	defer st.Close()

	mockLLM := &scriptedTidyLLM{
		replies: []string{
			// 1st LLM call: normal chat reply to user's greeting
			"你好！随时待命。",
			// 2nd LLM call: auto-tidy after 25ms debounce -> no long-term info, empty actions!
			`{"actions": []}`,
			// 3rd LLM call: normal chat reply to user's project convention + accidental key mention
			"收到，后续 PR 统一走 squash merge 并遵守无密钥入库规范。",
			// 4th LLM call: auto-tidy -> returns 1 valid convention + 1 secret (must be blocked!) + 1 >240-rune item (must be clipped!)
			fmt.Sprintf(`{"actions": [
				{"op": "add", "content": "仓库默认合并策略为 Squash Merge，提交信息使用 Conventional Commits"},
				{"op": "add", "content": "测试环境 API 密钥是 sk-secretkey1234567890abcdefghij"},
				{"op": "add", "content": "%s"}
			]}`, strings.Repeat("长", 300)),
		},
	}

	runners := runner.NewHub("")
	eng := office.MustNewEngine(st, runners, mockLLM, loop.Config{})
	cp := NewControlPlane(st, runners, eng)
	cp.SetAutoTidy(true, 25*time.Millisecond)
	defer cp.SetAutoTidy(false, 0)

	alice := tenant.Principal{OrgID: "acme", UserID: "alice"}
	created, err := cp.createBotWithPrimarySession(ctx, alice, bot.CreateBotInput{
		Name:         "研发管家",
		Role:         "swe",
		Instructions: "协助代码研发",
		IsPrimary:    true,
	})
	if err != nil {
		t.Fatalf("createBotWithPrimarySession: %v", err)
	}

	waitTurnIdle := func() {
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			meta, _ := st.GetSession(ctx, created.SessionID)
			if meta.TurnStatus == session.TurnCompleted || meta.TurnStatus == session.TurnIdle {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("timed out waiting for session turn to finish")
	}

	// Turn 1: casual greeting -> auto-tidy runs after 25ms and makes 0 memory modifications!
	if _, err := eng.Submit(ctx, protocol.TurnSubmitParams{
		SessionID: created.SessionID,
		Prompt:    "早上好！",
	}); err != nil {
		t.Fatalf("Submit turn 1: %v", err)
	}
	waitTurnIdle()
	time.Sleep(90 * time.Millisecond)

	bots := cp.ensureBotStore()
	memsAfterTurn1, _ := bots.ListScopedMemories(ctx, alice, bot.MemoryScopeBot, created.BotID, "", "", 0)
	if len(memsAfterTurn1) != 0 {
		t.Fatalf("expected 0 memories when conversation has no durable info, got %+v", memsAfterTurn1)
	}

	// Turn 2: durable convention -> auto-tidy runs after debounce, saves valid items (clipping <=240 runes), blocks secret, and logs undoable journal!
	if _, err := eng.Submit(ctx, protocol.TurnSubmitParams{
		SessionID: created.SessionID,
		Prompt:    "以后我们所有仓库默认用 Squash Merge，Commit 遵守 Conventional Commits。",
	}); err != nil {
		t.Fatalf("Submit turn 2: %v", err)
	}
	waitTurnIdle()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mems, _ := bots.ListScopedMemories(ctx, alice, bot.MemoryScopeBot, created.BotID, "", "", 0)
		if len(mems) >= 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	mems, _ := bots.ListScopedMemories(ctx, alice, bot.MemoryScopeBot, created.BotID, "", "", 0)
	if len(mems) != 2 {
		t.Fatalf("expected 2 non-secret memories saved by auto-tidy (secret blocked!), got %d: %+v", len(mems), mems)
	}
	for _, m := range mems {
		if strings.Contains(m.Content, "sk-secretkey") {
			t.Fatalf("secret leaked into bot_memories: %+v", m)
		}
		if len([]rune(m.Content)) > MaxTidyContentRunes {
			t.Fatalf("expected auto-tidy content clipped to <= %d runes, got %d", MaxTidyContentRunes, len([]rune(m.Content)))
		}
		if m.Actor != "auto-tidy" {
			t.Fatalf("expected actor='auto-tidy', got %q", m.Actor)
		}
	}

	// Verify auto-tidy changes are recorded in journal and can be undone!
	journal, _ := bots.ListMemoryJournal(ctx, alice, bot.MemoryScopeBot, created.BotID, "", 20)
	if len(journal) != 2 {
		t.Fatalf("expected 2 auto-tidy journal entries, got %d", len(journal))
	}
	if _, err := bots.UndoMemoryJournal(ctx, alice, journal[0].JournalID, "user"); err != nil {
		t.Fatalf("undo auto-tidy journal entry failed: %v", err)
	}
	memsAfterUndo, _ := bots.ListScopedMemories(ctx, alice, bot.MemoryScopeBot, created.BotID, "", "", 0)
	if len(memsAfterUndo) != 1 {
		t.Fatalf("expected 1 memory remaining after undoing auto-tidy entry, got %d", len(memsAfterUndo))
	}

	// Manual tidy RPC (`bot.memories.tidy`): append new conversation entries and trigger manually!
	mockLLM.mu.Lock()
	mockLLM.replies = append(mockLLM.replies, `{"actions":[{"op":"add","content":"发布窗口固定在每周四下午 15:00"}]}`)
	mockLLM.mu.Unlock()

	_, _ = st.AppendEntry(ctx, session.Entry{
		ID:        "manual_u1",
		SessionID: created.SessionID,
		Role:      session.RoleUser,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "记住：生产发布窗口固定在每周四下午 15:00。"}},
	})
	_, _ = st.AppendEntry(ctx, session.Entry{
		ID:        "manual_a1",
		SessionID: created.SessionID,
		Role:      session.RoleAssistant,
		Blocks:    []session.ContentBlock{{Type: "text", Text: "好的，已记下周四 15:00 的发布窗口。"}},
	})

	rawParams, _ := json.Marshal(map[string]any{"bot_id": created.BotID})
	res, rpcErr := cp.dispatchClientMethod(tenant.WithPrincipal(ctx, alice), alice, "bot.memories.tidy", rawParams)
	if rpcErr != nil {
		t.Fatalf("manual bot.memories.tidy RPC failed: %+v", rpcErr)
	}
	resMap, _ := res.(map[string]any)
	if resMap["applied"] != 1 {
		t.Fatalf("expected manual tidy applied=1, got %+v", res)
	}
}
