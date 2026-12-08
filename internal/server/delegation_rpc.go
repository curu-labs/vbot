package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/curu-labs/vbot-controld/internal/delegate"
	"github.com/curu-labs/vbot-controld/internal/loop"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func (cp *ControlPlane) ensureDelegateStore() *delegate.Store {
	cp.subsysMu.Lock()
	if cp.Delegates != nil {
		d := cp.Delegates
		cp.subsysMu.Unlock()
		return d
	}
	cp.subsysMu.Unlock()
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
	cp.subsysMu.Lock()
	if cp.Delegates == nil {
		cp.Delegates = d
	} else {
		d = cp.Delegates
	}
	cp.subsysMu.Unlock()
	return d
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
			if handedTurn := delegs.LookupHandedToTurn(context.Background(), curTurnID); handedTurn != "" && bots != nil {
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

func (cp *ControlPlane) handleDelegationRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	if method != "bot.handoff_fork" {
		return nil, nil, false
	}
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
}
