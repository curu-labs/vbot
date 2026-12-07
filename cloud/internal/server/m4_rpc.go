package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/curu-labs/vbot/cloud/internal/bot"
	"github.com/curu-labs/vbot/cloud/internal/browser"
	"github.com/curu-labs/vbot/cloud/internal/channel"
	"github.com/curu-labs/vbot/cloud/internal/delegate"
	"github.com/curu-labs/vbot/cloud/internal/ecosystem"
	"github.com/curu-labs/vbot/cloud/internal/loop"
	"github.com/curu-labs/vbot/cloud/internal/protocol"
	"github.com/curu-labs/vbot/cloud/internal/session"
	"github.com/curu-labs/vbot/cloud/internal/takeover"
	"github.com/curu-labs/vbot/cloud/internal/tenant"
)

func (cp *ControlPlane) ensureDelegateStore() *delegate.Store {
	cp.m4Mu.Lock()
	if cp.Delegates != nil {
		d := cp.Delegates
		cp.m4Mu.Unlock()
		return d
	}
	cp.m4Mu.Unlock()
	if cp.Store == nil {
		return nil
	}
	dbProvider, ok := cp.Store.(interface{ Database() (*sql.DB, bool) })
	if !ok {
		return nil
	}
	db, pg := dbProvider.Database()
	d, err := delegate.NewStore(db, pg)
	if err != nil {
		return nil
	}
	cp.m4Mu.Lock()
	if cp.Delegates == nil {
		cp.Delegates = d
	} else {
		d = cp.Delegates
	}
	cp.m4Mu.Unlock()
	return d
}

func (cp *ControlPlane) ensureFeishuBridge() *channel.FeishuBridge {
	cp.m4Mu.Lock()
	if cp.Feishu != nil {
		f := cp.Feishu
		cp.m4Mu.Unlock()
		return f
	}
	cp.m4Mu.Unlock()
	if cp.Store == nil {
		return nil
	}
	dbProvider, ok := cp.Store.(interface{ Database() (*sql.DB, bool) })
	if !ok {
		return nil
	}
	db, pg := dbProvider.Database()
	fb, err := channel.NewFeishuBridge(db, pg, ecosystem.NewVault(cp.VaultMasterKey), cp.FeishuHTTPClient)
	if err != nil {
		return nil
	}
	cp.m4Mu.Lock()
	if cp.Feishu == nil {
		fb.SetOnScanConnected(func(ctx context.Context, caller tenant.Principal, _ string, paired bool) {
			cp.autoResolvePendingToolGate(ctx, caller, loop.ToolRequestFeishuConnect, "")
			if paired {
				cp.autoResolvePendingToolGate(ctx, caller, loop.ToolRequestFeishuPair, "")
			}
		})
		cp.Feishu = fb
	} else {
		fb = cp.Feishu
	}
	cp.m4Mu.Unlock()
	return fb
}

func (cp *ControlPlane) ensureTakeoverCoordinator() *takeover.Coordinator {
	cp.m4Mu.Lock()
	defer cp.m4Mu.Unlock()
	if cp.Takeovers == nil {
		cp.Takeovers = takeover.NewCoordinator(takeover.DefaultIdleTimeout)
	}
	return cp.Takeovers
}

func (cp *ControlPlane) syncFeishuApprovalResolved(ctx context.Context, approvalID, resolvedBy, decision string) {
	if fb := cp.ensureFeishuBridge(); fb != nil {
		fb.SyncCardResolved(ctx, approvalID, resolvedBy, decision)
	}
}

// DispatchCheckpointedDelegation launches a consulted colleague's Turn AFTER the caller's
// `GateKind == "delegation"` TurnCheckpoint is safely persisted in SQL (`G6` zero-goroutine wait).
func (cp *ControlPlane) DispatchCheckpointedDelegation(
	ctx context.Context,
	caller tenant.Principal,
	fromSessionID, fromTurnID, gateID string,
	prof loop.BotRuntimeProfile,
	rawArgs json.RawMessage,
) error {
	bots := cp.ensureBotStore()
	delegs := cp.ensureDelegateStore()
	if bots == nil || delegs == nil || cp.Engine == nil {
		return errors.New("delegation subsystem unavailable")
	}
	var p struct {
		Bot     string `json:"bot"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return fmt.Errorf("invalid send_message arguments: %w", err)
	}
	bodyText := strings.TrimSpace(p.Message)
	if bodyText == "" {
		return errors.New("send_message requires non-empty message")
	}
	target, err := delegate.ResolveTargetBot(ctx, bots, caller, prof.BotID, p.Bot)
	if err != nil {
		return err
	}
	nextChain, err := delegs.ValidateAndPrepare(ctx, caller, fromTurnID, prof.BotID, prof.Name, target, delegate.KindSendMessage)
	if err != nil {
		return err
	}

	dispatchedPrompt := fmt.Sprintf(
		"【来自同事 %s 的问询】\n%s\n\n（%s 正在等待你的答复：请直接用文字给出明确结论，本轮最终回复会自动回传给 %s，切勿反向调用 send_message 或 handoff 给 %s。）",
		prof.Name, bodyText, prof.Name, prof.Name, prof.Name,
	)

	waitIdleDeadline := time.Now().Add(15 * time.Second)
	var submitRes protocol.TurnSubmitResult
	for {
		meta, merr := cp.Store.GetSession(ctx, target.SessionID)
		if merr != nil {
			return fmt.Errorf("target Bot session unavailable: %w", merr)
		}
		if meta.TurnStatus == session.TurnIdle || meta.TurnStatus == session.TurnCompleted || meta.TurnStatus == session.TurnFailed || meta.TurnStatus == session.TurnCancelled {
			submitRes, err = cp.Engine.Submit(ctx, protocol.TurnSubmitParams{
				SessionID: target.SessionID,
				Prompt:    dispatchedPrompt,
				Priority:  protocol.PriorityNext,
			})
			if err == nil && !submitRes.Queued {
				break
			}
		}
		if time.Now().After(waitIdleDeadline) {
			return fmt.Errorf("同事 %s 当前正忙或等待审批，请稍后再试或改用 handoff", target.Name)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}

	rec, err := delegs.RecordDelegation(ctx, caller, fromTurnID, submitRes.TurnID, prof.BotID, target.BotID, delegate.KindSendMessage, nextChain)
	if err != nil {
		return err
	}
	if err := delegs.BindCheckpointGate(ctx, rec.DelegationID, fromSessionID, gateID, target.Name); err != nil {
		delegs.CompleteDelegation(context.Background(), rec.DelegationID, delegate.StatusFailed)
		return err
	}

	_, _ = cp.Store.AppendEvent(context.Background(), fromSessionID, fromTurnID, "bot_delegated", map[string]any{
		"delegation_id": rec.DelegationID,
		"kind":          delegate.KindSendMessage,
		"from_bot":      prof.Name,
		"to_bot":        target.Name,
		"to_bot_id":     target.BotID,
		"child_turn_id": submitRes.TurnID,
		"checkpointed":  true,
	})

	// Handle ultra-fast child turns that completed before `BindCheckpointGate` committed;
	// `ClaimCheckpoint` guarantees exact-once resumption even if `MarkBotTurnFinished` also ran!
	if latestMeta, merr := cp.Store.GetSession(context.Background(), target.SessionID); merr == nil {
		if latestMeta.ActiveTurnID != submitRes.TurnID ||
			latestMeta.TurnStatus == session.TurnIdle ||
			latestMeta.TurnStatus == session.TurnCompleted ||
			latestMeta.TurnStatus == session.TurnFailed ||
			latestMeta.TurnStatus == session.TurnCancelled {
			isFailed := latestMeta.TurnStatus == session.TurnFailed || latestMeta.TurnStatus == session.TurnCancelled
			go cp.resumeCompletedDelegations(context.Background(), target.SessionID, isFailed)
		}
	}
	return nil
}

func (cp *ControlPlane) resumeCompletedDelegations(ctx context.Context, finishedSessionID string, failed bool) {
	bots := cp.ensureBotStore()
	delegs := cp.ensureDelegateStore()
	if bots == nil || delegs == nil || cp.Engine == nil {
		return
	}
	childBot, ok, err := bots.GetBotBySession(ctx, finishedSessionID)
	if err != nil || !ok {
		return
	}
	waiters, err := delegs.FindWaitingGatesForTerminalBot(ctx, childBot.BotID)
	if err != nil || len(waiters) == 0 {
		return
	}
	meta, err := cp.Store.GetSession(ctx, finishedSessionID)
	if err != nil {
		return
	}
	for _, w := range waiters {
		// Ensure `w.TerminalTurnID` is actually finished (not still running or parked on an approval gate)
		turnDone := meta.ActiveTurnID != w.TerminalTurnID ||
			meta.TurnStatus == session.TurnIdle ||
			meta.TurnStatus == session.TurnCompleted ||
			meta.TurnStatus == session.TurnFailed ||
			meta.TurnStatus == session.TurnCancelled
		if !turnDone {
			continue
		}
		if delegs.LookupHandedToTurn(ctx, w.TerminalTurnID) != "" {
			continue
		}
		var content string
		status := delegate.StatusCompleted
		if failed || meta.TurnStatus == session.TurnFailed || meta.TurnStatus == session.TurnCancelled {
			status = delegate.StatusFailed
			content = fmt.Sprintf("同事 %s 执行失败或被取消，未能返回结果。", w.TargetBotName)
		} else {
			reply := cp.extractLastTurnReply(ctx, finishedSessionID, w.TerminalTurnID)
			content = fmt.Sprintf("来自 %s 的回复：\n%s", w.TargetBotName, reply)
		}
		waiter := w
		finalStatus := status
		finalContent := content
		ownerPrin := tenant.Principal{OrgID: childBot.OrgID, UserID: childBot.UserID}
		// Resume asynchronously so the finishing child Turn's `defer releaseSlot()` completes first
		// (allowing even `MaxConcurrentTurnsPerUser == 1` chains to hand back the single slot cleanly!).
		go func() {
			authBg := tenant.WithPrincipal(context.Background(), ownerPrin)
			deadline := time.Now().Add(10 * time.Second)
			for {
				rerr := cp.Engine.ResumeDelegation(authBg, waiter.GateID, waiter.ParentSessionID, finalContent, finalStatus == delegate.StatusFailed)
				if rerr == nil || errors.Is(rerr, session.ErrCheckpointNotFound) || errors.Is(rerr, session.ErrTurnNotActive) {
					delegs.CompleteDelegation(authBg, waiter.DelegationID, finalStatus)
					return
				}
				if !errors.Is(rerr, tenant.ErrQuotaExceeded) || time.Now().After(deadline) {
					return
				}
				time.Sleep(20 * time.Millisecond)
			}
		}()
	}
}

// --- M4 Cross-Bot Delegation (`send_message` & `handoff`) ---

func (cp *ControlPlane) executeDelegationTool(
	ctx context.Context,
	caller tenant.Principal,
	fromSessionID, fromTurnID string,
	prof loop.BotRuntimeProfile,
	toolName string,
	rawArgs json.RawMessage,
) (reply string, concludeTurn bool, err error) {
	bots := cp.ensureBotStore()
	delegs := cp.ensureDelegateStore()
	if bots == nil || delegs == nil || cp.Engine == nil {
		return "", false, errors.New("delegation subsystem unavailable")
	}

	var p struct {
		Bot     string `json:"bot"`
		Message string `json:"message"`
		Task    string `json:"task"`
	}
	if err := json.Unmarshal(rawArgs, &p); err != nil {
		return "", false, fmt.Errorf("invalid %s arguments: %w", toolName, err)
	}

	target, err := delegate.ResolveTargetBot(ctx, bots, caller, prof.BotID, p.Bot)
	if err != nil {
		return "", false, err
	}

	kind := delegate.KindSendMessage
	bodyText := strings.TrimSpace(p.Message)
	if toolName == loop.ToolHandoff {
		kind = delegate.KindHandoff
		bodyText = strings.TrimSpace(p.Task)
		if bodyText == "" {
			bodyText = strings.TrimSpace(p.Message)
		}
	}
	if bodyText == "" {
		return "", false, fmt.Errorf("%s requires non-empty prompt/task text", toolName)
	}

	nextChain, err := delegs.ValidateAndPrepare(ctx, caller, fromTurnID, prof.BotID, prof.Name, target, kind)
	if err != nil {
		return "", false, err
	}

	var dispatchedPrompt string
	if kind == delegate.KindSendMessage {
		dispatchedPrompt = fmt.Sprintf(
			"【来自同事 %s 的问询】\n%s\n\n（%s 正在等待你的答复：请直接用文字给出明确结论，本轮最终回复会自动回传给 %s，切勿反向调用 send_message 或 handoff 给 %s。）",
			prof.Name, bodyText, prof.Name, prof.Name, prof.Name,
		)
	} else {
		ctxSummary := cp.extractRecentSessionContext(ctx, fromSessionID, 1200)
		if ctxSummary != "" {
			dispatchedPrompt = fmt.Sprintf("【来自同事 %s 的移交任务】\n%s\n\n## 前序上下文摘要\n%s", prof.Name, bodyText, ctxSummary)
		} else {
			dispatchedPrompt = fmt.Sprintf("【来自同事 %s 的移交任务】\n%s", prof.Name, bodyText)
		}
	}

	// If target Bot is currently busy, poll briefly until its active Turn clears so `childTurnID` is exact
	waitIdleDeadline := time.Now().Add(45 * time.Second)
	var submitRes protocol.TurnSubmitResult
	for {
		meta, merr := cp.Store.GetSession(ctx, target.SessionID)
		if merr != nil {
			return "", false, fmt.Errorf("target Bot session unavailable: %w", merr)
		}
		if meta.TurnStatus == session.TurnIdle || meta.TurnStatus == session.TurnCompleted || meta.TurnStatus == session.TurnFailed || meta.TurnStatus == session.TurnCancelled {
			submitRes, err = cp.Engine.Submit(ctx, protocol.TurnSubmitParams{
				SessionID: target.SessionID,
				Prompt:    dispatchedPrompt,
				Priority:  protocol.PriorityNext,
			})
			if err == nil && !submitRes.Queued {
				break
			}
		}
		if time.Now().After(waitIdleDeadline) {
			return "", false, fmt.Errorf("timed out waiting for colleague %s to become idle", target.Name)
		}
		select {
		case <-ctx.Done():
			return "", false, ctx.Err()
		case <-time.After(80 * time.Millisecond):
		}
	}

	rec, err := delegs.RecordDelegation(ctx, caller, fromTurnID, submitRes.TurnID, prof.BotID, target.BotID, kind, nextChain)
	if err != nil {
		return "", false, err
	}

	_, _ = cp.Store.AppendEvent(context.Background(), fromSessionID, fromTurnID, "bot_delegated", map[string]any{
		"delegation_id": rec.DelegationID,
		"kind":          kind,
		"from_bot":      prof.Name,
		"to_bot":        target.Name,
		"to_bot_id":     target.BotID,
		"child_turn_id": submitRes.TurnID,
	})

	if kind == delegate.KindHandoff {
		return fmt.Sprintf("已将任务连同上下文正式移交给 %s（%s），对方已开始处理。", target.Name, target.Avatar), true, nil
	}

	// `send_message`: wait synchronously for target Turn (and any transitive `handoff` chain) to finish
	replyText, waitErr := cp.waitForDelegatedTurnReply(ctx, delegs, target.SessionID, submitRes.TurnID, target.Name)
	if waitErr != nil {
		delegs.CompleteDelegation(context.Background(), rec.DelegationID, delegate.StatusFailed)
		return "", false, waitErr
	}
	delegs.CompleteDelegation(context.Background(), rec.DelegationID, delegate.StatusCompleted)
	return fmt.Sprintf("来自 %s 的回复：\n%s", target.Name, replyText), false, nil
}

func (cp *ControlPlane) waitForDelegatedTurnReply(
	ctx context.Context,
	delegs *delegate.Store,
	initialSessionID, initialTurnID, targetName string,
) (string, error) {
	curSessionID := initialSessionID
	curTurnID := initialTurnID
	deadline := time.Now().Add(90 * time.Second)
	bots := cp.ensureBotStore()

	for {
		meta, err := cp.Store.GetSession(context.Background(), curSessionID)
		if err != nil {
			return "", fmt.Errorf("failed reading %s session status: %w", targetName, err)
		}
		turnDone := meta.ActiveTurnID != curTurnID ||
			meta.TurnStatus == session.TurnIdle ||
			meta.TurnStatus == session.TurnCompleted ||
			meta.TurnStatus == session.TurnFailed ||
			meta.TurnStatus == session.TurnCancelled
		if turnDone {
			// Turn finished! Check if it handed off to another colleague Turn first (`0001` §B2):
			if handedTurn := delegs.LookupHandedToTurn(context.Background(), curTurnID); handedTurn != "" && bots != nil {
				// Locate the session owning `handedTurn`
				var nextSession string
				if dbProv, ok := cp.Store.(interface{ Database() (*sql.DB, bool) }); ok {
					db, pg := dbProv.Database()
					q := `SELECT b.session_id FROM bot_delegations d JOIN bots b ON d.to_bot_id = b.bot_id WHERE d.child_turn_id = ? LIMIT 1`
					if pg {
						q = `SELECT b.session_id FROM bot_delegations d JOIN bots b ON d.to_bot_id = b.bot_id WHERE d.child_turn_id = $1 LIMIT 1`
					}
					_ = db.QueryRowContext(context.Background(), q, handedTurn).Scan(&nextSession)
				}
				if nextSession != "" {
					curSessionID = nextSession
					curTurnID = handedTurn
					continue
				}
			}
			return cp.extractLastTurnReply(context.Background(), curSessionID, curTurnID), nil
		}

		if meta.TurnStatus == session.TurnAwaitingApproval || meta.TurnStatus == session.TurnAwaitingQuestion {
			return fmt.Sprintf("%s 当前已挂起等待用户在待办收件箱审批或确认，用户处理后对方将继续推进。", targetName), nil
		}

		if time.Now().After(deadline) {
			return "", fmt.Errorf("等待 %s 回复超时（当前状态：%s）", targetName, meta.TurnStatus)
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (cp *ControlPlane) extractLastTurnReply(ctx context.Context, sessionID, turnID string) string {
	chain, err := cp.Store.ProjectActiveChain(ctx, sessionID)
	if err != nil {
		return ""
	}
	for i := len(chain) - 1; i >= 0; i-- {
		e := chain[i]
		if e.Role != session.RoleAssistant {
			continue
		}
		if turnID != "" && e.TurnID != "" && e.TurnID != turnID {
			continue
		}
		for j := len(e.Blocks) - 1; j >= 0; j-- {
			if e.Blocks[j].Type == "text" && strings.TrimSpace(e.Blocks[j].Text) != "" {
				return strings.TrimSpace(e.Blocks[j].Text)
			}
		}
	}
	return "（已完成执行，未附带额外文字说明）"
}

func (cp *ControlPlane) extractRecentSessionContext(ctx context.Context, sessionID string, maxChars int) string {
	chain, err := cp.Store.ProjectActiveChain(ctx, sessionID)
	if err != nil || len(chain) == 0 {
		return ""
	}
	var lines []string
	start := len(chain) - 6
	if start < 0 {
		start = 0
	}
	for _, e := range chain[start:] {
		for _, b := range e.Blocks {
			if b.Type == "text" && strings.TrimSpace(b.Text) != "" {
				lines = append(lines, fmt.Sprintf("[%s]: %s", e.Role, strings.TrimSpace(b.Text)))
			}
		}
	}
	joined := strings.Join(lines, "\n")
	if len(joined) > maxChars {
		joined = joined[len(joined)-maxChars:]
	}
	return joined
}

// --- M4 Cloud Machine Companion `vm-browserd` Execution ---

func (cp *ControlPlane) executeBrowserToolOnRunner(
	ctx context.Context,
	sessionID, botID, runnerID, op string,
	rawArgs json.RawMessage,
) (string, error) {
	if cp.BrowserExecutor != nil {
		return cp.BrowserExecutor(ctx, runnerID, op, rawArgs)
	}
	exec := cp.resolveRunnerExecutor()
	if exec == nil || runnerID == "" {
		return "", errors.New("browser tools require an active persistent Cloud Machine runner")
	}
	var parsed browser.ActionArgs
	if len(rawArgs) > 0 {
		_ = json.Unmarshal(rawArgs, &parsed)
	}
	reqBytes, _ := json.Marshal(map[string]any{
		"bot_id": botID,
		"op":     op,
		"args":   parsed,
	})
	// Invoke loopback `vm-browserd` (`127.0.0.1:9330`) inside the persistent Machine without shell interpolation
	escapedJSON := strings.ReplaceAll(string(reqBytes), "'", `'\''`)
	curlCmd := fmt.Sprintf("curl -sS -X POST http://127.0.0.1:9330/v1/browser/do -H 'Content-Type: application/json' -d '%s'", escapedJSON)
	bashArgs, _ := json.Marshal(map[string]any{"command": curlCmd})
	res, err := exec.ExecuteTool(ctx, runnerID, protocol.ToolExecuteParams{
		ExecutionID: "brw_" + uuid.NewString()[:8],
		SessionID:   sessionID,
		ToolName:    "Bash",
		Arguments:   bashArgs,
		TimeoutMs:   30_000,
	}, nil)
	if err != nil {
		return "", err
	}
	if res.Status != protocol.ToolStatusOk {
		return "", fmt.Errorf("vm-browserd invocation failed: %s", strings.TrimSpace(res.Output))
	}
	var bRes browser.ActionResult
	if json.Unmarshal([]byte(res.Output), &bRes) == nil && bRes.Snapshot != "" {
		return bRes.Snapshot, nil
	}
	return res.Output, nil
}

// --- M4 JSON-RPC Endpoints (`bot.handoff_fork`, `takeover.*`, `channel.feishu.*`) ---

func (cp *ControlPlane) handleM4RPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	switch method {
	case "bot.handoff_fork":
		bots := cp.ensureBotStore()
		if bots == nil || cp.Engine == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		var p struct {
			FromBotID string `json:"from_bot_id"`
			ToBotID   string `json:"to_bot_id"`
			Note      string `json:"note"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.FromBotID == "" || p.ToBotID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "from_bot_id and to_bot_id are required"}, true
		}
		fromBot, err := bots.GetBot(ctx, caller, p.FromBotID)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		toBot, err := bots.GetBot(ctx, caller, p.ToBotID)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		summary := cp.extractRecentSessionContext(ctx, fromBot.SessionID, 1800)
		note := strings.TrimSpace(p.Note)
		if note == "" {
			note = "请接手推进上述任务。"
		}
		promptText := fmt.Sprintf("【用户从 %s 一键转交（Handoff Fork）】\n%s\n\n## 来源对话上下文\n%s", fromBot.Name, note, summary)
		res, err := cp.Engine.Submit(ctx, protocol.TurnSubmitParams{
			SessionID: toBot.SessionID,
			Prompt:    promptText,
			Priority:  protocol.PriorityNext,
		})
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{
			"to_bot_id":  toBot.BotID,
			"session_id": toBot.SessionID,
			"turn_id":    res.TurnID,
		}, nil, true

	case "takeover.status":
		var p struct {
			BotID string `json:"bot_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.BotID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing bot_id"}, true
		}
		if bots := cp.ensureBotStore(); bots != nil {
			if _, err := bots.GetBot(ctx, caller, p.BotID); err != nil {
				return nil, mapDomainError(err), true
			}
		}
		return cp.ensureTakeoverCoordinator().Status(p.BotID), nil, true

	case "takeover.acquire":
		var p struct {
			BotID     string `json:"bot_id"`
			ConnID    string `json:"conn_id"`
			TargetURL string `json:"target_url"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.BotID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing bot_id"}, true
		}
		bots := cp.ensureBotStore()
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		b, err := bots.GetBot(ctx, caller, p.BotID)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		lease := cp.ensureTakeoverCoordinator().Acquire(b.BotID, p.ConnID, p.TargetURL, time.Now())
		_, _ = cp.Store.AppendEvent(ctx, b.SessionID, "", "desktop_taken", map[string]any{
			"bot_id":  b.BotID,
			"conn_id": lease.ConnID,
		})
		return lease, nil, true

	case "takeover.touch":
		var p struct {
			BotID  string `json:"bot_id"`
			ConnID string `json:"conn_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.BotID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing bot_id"}, true
		}
		ok := cp.ensureTakeoverCoordinator().Touch(p.BotID, p.ConnID, time.Now())
		return map[string]any{"ok": ok}, nil, true

	case "takeover.release":
		var p struct {
			BotID  string `json:"bot_id"`
			ConnID string `json:"conn_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.BotID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing bot_id"}, true
		}
		bots := cp.ensureBotStore()
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		b, err := bots.GetBot(ctx, caller, p.BotID)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		released := cp.ensureTakeoverCoordinator().Release(b.BotID, p.ConnID)
		_, _ = cp.Store.AppendEvent(ctx, b.SessionID, "", "desktop_released", map[string]any{
			"bot_id": b.BotID,
			"reason": "manual",
		})
		// Auto-resume suspended `takeover` checkpoint if one was waiting on human desktop help (`0007` §2.4)!
		resumedGate := false
		if activeCP, cerr := cp.Store.ActiveCheckpoint(ctx, b.SessionID); cerr == nil && activeCP != nil && activeCP.GateKind == "takeover" && cp.Engine != nil {
			if rerr := cp.Engine.RespondApproval(ctx, protocol.ApprovalRespondParams{
				SessionID:  b.SessionID,
				ApprovalID: activeCP.GateID,
				Decision:   protocol.ApprovalAllowOnce,
			}); rerr == nil {
				cp.syncFeishuApprovalResolved(ctx, activeCP.GateID, "desktop", "takeover_completed")
				resumedGate = true
			}
		}
		return map[string]any{"released": released, "resumed_gate": resumedGate}, nil, true

	case "channel.feishu.status":
		fb := cp.ensureFeishuBridge()
		if fb == nil {
			return channel.FeishuConfig{}, nil, true
		}
		cfg, err := fb.GetConfig(ctx, caller)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return cfg, nil, true

	case "channel.feishu.configure":
		fb := cp.ensureFeishuBridge()
		if fb == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "feishu bridge unavailable"}, true
		}
		var in channel.SaveFeishuConfigInput
		if err := json.Unmarshal(params, &in); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		cfg, err := fb.SaveConfig(ctx, caller, in)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		cp.autoResolvePendingToolGate(ctx, caller, loop.ToolRequestFeishuConnect, "")
		return cfg, nil, true

	case "channel.feishu.bind_code":
		fb := cp.ensureFeishuBridge()
		if fb == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "feishu bridge unavailable"}, true
		}
		code := fb.GenerateBindCode(caller)
		return map[string]any{
			"code":        code,
			"instruction": fmt.Sprintf("请在飞书私聊机器人发送：绑定 %s（10 分钟内有效）", code),
		}, nil, true
	}

	return nil, nil, false
}

// --- Feishu HTTP Webhook Endpoints (`/webhooks/feishu/events` & `/webhooks/feishu/card`) ---

func (cp *ControlPlane) serveFeishuEvents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	fb := cp.ensureFeishuBridge()
	if fb == nil {
		http.Error(w, "feishu unavailable", http.StatusServiceUnavailable)
		return
	}
	rawBody, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return
	}

	var envelope struct {
		Type      string `json:"type"`
		Token     string `json:"token"`
		Challenge string `json:"challenge"`
		Header    struct {
			EventID   string `json:"event_id"`
			EventType string `json:"event_type"`
			AppID     string `json:"app_id"`
			Token     string `json:"token"`
		} `json:"header"`
		Event struct {
			Sender struct {
				SenderID struct {
					OpenID string `json:"open_id"`
				} `json:"sender_id"`
			} `json:"sender"`
			Message struct {
				ChatType    string `json:"chat_type"`
				MessageType string `json:"message_type"`
				Content     string `json:"content"`
			} `json:"message"`
		} `json:"event"`
	}
	if err := json.Unmarshal(rawBody, &envelope); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	incomingTok := envelope.Header.Token
	if incomingTok == "" {
		incomingTok = envelope.Token
	}
	if !fb.VerifyWebhookToken(r.Context(), nil, envelope.Header.AppID, incomingTok) {
		http.Error(w, "invalid feishu verification token", http.StatusForbidden)
		return
	}

	// 1. Feishu URL Verification handshake
	if envelope.Type == "url_verification" || envelope.Challenge != "" {
		writeJSON(w, map[string]string{"challenge": envelope.Challenge})
		return
	}

	if envelope.Header.EventType != "im.message.receive_v1" {
		writeJSON(w, map[string]any{"ok": true})
		return
	}
	openID := strings.TrimSpace(envelope.Event.Sender.SenderID.OpenID)
	var contentObj struct {
		Text string `json:"text"`
	}
	_ = json.Unmarshal([]byte(envelope.Event.Message.Content), &contentObj)
	text := strings.TrimSpace(contentObj.Text)
	if text == "" || openID == "" {
		writeJSON(w, map[string]any{"ok": true})
		return
	}

	// 2. One-time bind code redemption (`绑定 ABC123`)
	if after, ok := strings.CutPrefix(text, "绑定"); ok {
		if !fb.MarkEventSeen(r.Context(), envelope.Header.EventID) {
			writeJSON(w, map[string]any{"ok": true, "deduped": true})
			return
		}
		code := strings.TrimSpace(after)
		if prin, bound := fb.RedeemBindCode(r.Context(), code, openID); bound {
			cp.autoResolvePendingToolGate(r.Context(), prin, loop.ToolRequestFeishuPair, "")
			_ = fb.SendPrivateText(r.Context(), prin, "VBot", "飞书私聊已成功绑定！现在你可以直接在这里给首席助理下达指令或处理待办审批。")
			writeJSON(w, map[string]any{"ok": true, "bound": true})
			return
		}
	}

	// 3. Route bound user's Feishu DM to Chief Assistant (`0006` §3), enforcing tenant verification token
	// even if `header.app_id` was omitted by an attacker!
	caller, ok := fb.LookupPrincipalByOpenID(r.Context(), envelope.Header.AppID, openID)
	if !ok {
		writeJSON(w, map[string]any{"ok": true, "ignored": "unbound_sender"})
		return
	}
	if !fb.VerifyWebhookToken(r.Context(), &caller, envelope.Header.AppID, incomingTok) {
		http.Error(w, "invalid feishu verification token", http.StatusForbidden)
		return
	}
	if !fb.MarkEventSeen(r.Context(), envelope.Header.EventID) {
		writeJSON(w, map[string]any{"ok": true, "deduped": true})
		return
	}
	bots := cp.ensureBotStore()
	if bots == nil || cp.Engine == nil {
		writeJSON(w, map[string]any{"ok": false})
		return
	}
	list, _ := bots.ListBots(r.Context(), caller)
	var chief *bot.Bot
	for i := range list {
		if list[i].IsPrimary {
			chief = &list[i]
			break
		}
	}
	if chief == nil && len(list) > 0 {
		chief = &list[0]
	}
	if chief == nil {
		if seeded, serr := cp.createBotWithPrimarySession(r.Context(), caller, bot.CreateBotInput{
			TemplateID: "chief-assistant",
			IsPrimary:  true,
		}); serr == nil {
			chief = &seeded
		}
	}
	if chief != nil {
		_, _ = cp.Engine.Submit(r.Context(), protocol.TurnSubmitParams{
			SessionID: chief.SessionID,
			Prompt:    "【来自用户飞书私聊】\n" + text,
			Priority:  protocol.PriorityNext,
		})
	}
	writeJSON(w, map[string]any{"ok": true, "routed_bot": chief.BotID})
}

func (cp *ControlPlane) serveFeishuCardAction(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	fb := cp.ensureFeishuBridge()
	if fb == nil {
		http.Error(w, "feishu unavailable", http.StatusServiceUnavailable)
		return
	}
	var payload struct {
		Challenge string `json:"challenge"`
		Token     string `json:"token"`
		Header    struct {
			Token string `json:"token"`
		} `json:"header"`
		Action struct {
			Value struct {
				ApprovalID  string `json:"approval_id"`
				QuestionID  string `json:"question_id"`
				QuestionKey string `json:"question_key"`
				Answer      string `json:"answer"`
				SessionID   string `json:"session_id"`
				Decision    string `json:"decision"`
			} `json:"value"`
		} `json:"action"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 512<<10)).Decode(&payload); err != nil {
		http.Error(w, "invalid json", http.StatusBadRequest)
		return
	}
	if payload.Challenge != "" {
		writeJSON(w, map[string]string{"challenge": payload.Challenge})
		return
	}
	val := payload.Action.Value
	gateID := strings.TrimSpace(val.ApprovalID)
	if gateID == "" {
		gateID = strings.TrimSpace(val.QuestionID)
	}
	cardRec, hasCard := fb.GetCardRecord(r.Context(), gateID)
	if !hasCard || (val.SessionID != "" && cardRec.SessionID != val.SessionID) {
		http.Error(w, "unknown or unauthorized feishu approval card", http.StatusForbidden)
		return
	}
	cardOwner := tenant.Principal{OrgID: cardRec.OrgID, UserID: cardRec.UserID}
	incomingTok := payload.Header.Token
	if incomingTok == "" {
		incomingTok = payload.Token
	}
	if !fb.VerifyWebhookToken(r.Context(), &cardOwner, "", incomingTok) {
		http.Error(w, "invalid feishu verification token", http.StatusForbidden)
		return
	}
	reqCtx := tenant.WithPrincipal(r.Context(), cardOwner)
	val.SessionID = cardRec.SessionID
	if val.QuestionID != "" && cp.Engine != nil {
		qKey := val.QuestionKey
		if qKey == "" {
			qKey = "default"
		}
		err := cp.Engine.RespondQuestion(reqCtx, protocol.QuestionRespondParams{
			SessionID:  val.SessionID,
			QuestionID: val.QuestionID,
			Answers:    map[string]string{qKey: val.Answer},
		})
		if err != nil {
			writeJSON(w, map[string]any{
				"toast": map[string]any{"type": "info", "content": "该问题已在桌面端或其他入口回答完毕"},
			})
			return
		}
		cp.syncFeishuApprovalResolved(reqCtx, val.QuestionID, "feishu", val.Answer)
		writeJSON(w, map[string]any{
			"toast": map[string]any{"type": "success", "content": "已在飞书提交回答，AI 同事继续执行"},
		})
		return
	}
	if val.ApprovalID == "" || cp.Engine == nil {
		writeJSON(w, map[string]any{"toast": map[string]any{"type": "warning", "content": "无效的审批卡片参数"}})
		return
	}
	dec := protocol.ApprovalAllowOnce
	if val.Decision == "deny" {
		dec = protocol.ApprovalDeny
	}
	err := cp.Engine.RespondApproval(reqCtx, protocol.ApprovalRespondParams{
		SessionID:  val.SessionID,
		ApprovalID: val.ApprovalID,
		Decision:   dec,
	})
	if err != nil {
		// Conditional SQL claim (`ClaimCheckpoint`) guarantees idempotency if already handled on Desktop!
		writeJSON(w, map[string]any{
			"toast": map[string]any{"type": "info", "content": "该事项已在桌面端或其他入口处理完毕"},
		})
		return
	}
	cp.syncFeishuApprovalResolved(r.Context(), val.ApprovalID, "feishu", string(dec))
	writeJSON(w, map[string]any{
		"toast": map[string]any{"type": "success", "content": "已在飞书完成审批，AI 同事继续执行"},
	})
}
