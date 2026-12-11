package server

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/curu-labs/vbot-controld/internal/agent"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

// Client view of an employee's resident session. The chat view is the send
// exchange between the user and the employee; thoughts, tools and colleague
// messages stay in the stream (design §7).

type sessionView struct {
	SessionID      string `json:"session_id"`
	Title          string `json:"title"`
	BotID          string `json:"bot_id,omitempty"`
	RunnerID       string `json:"runner_id"`
	Model          string `json:"model"`
	PermissionMode string `json:"permission_mode"`
	TurnStatus     string `json:"turn_status"`
	ActiveTurnID   string `json:"active_turn_id,omitempty"`
	CreatedAtMs    int64  `json:"created_at_ms"`
	UpdatedAtMs    int64  `json:"updated_at_ms"`
}

func viewOf(s agent.Session) sessionView {
	return sessionView{
		SessionID: s.SessionID, BotID: s.BotID, RunnerID: s.RunnerID, Model: s.Model,
		PermissionMode: "default", TurnStatus: s.Status, ActiveTurnID: s.ActiveRunID,
		CreatedAtMs: s.CreatedAtMs, UpdatedAtMs: s.UpdatedAtMs,
	}
}

// pendingGateView is one action waiting for the user, in the client's gate shape.
type pendingGateView struct {
	GateID          string          `json:"gate_id"`
	GateKind        string          `json:"gate_kind"`
	TurnID          string          `json:"turn_id"`
	ToolCallID      string          `json:"tool_call_id"`
	ToolName        string          `json:"tool_name"`
	Reason          string          `json:"reason,omitempty"`
	Tainted         bool            `json:"tainted,omitempty"`
	Arguments       json.RawMessage `json:"arguments,omitempty"`
	OutboundRequest json.RawMessage `json:"outbound_request,omitempty"`
	CreatedAtMs     int64           `json:"created_at_ms"`
}

func gateOf(a agent.Action) pendingGateView {
	return pendingGateView{
		GateID: a.ActionID, GateKind: a.Kind, ToolCallID: a.ToolCallID, ToolName: a.ToolName, Reason: a.Reason,
		Tainted: a.Tainted, Arguments: a.Arguments, OutboundRequest: a.Preview, CreatedAtMs: a.CreatedAtMs,
	}
}

type queuedView struct {
	ID       string `json:"id"`
	Prompt   string `json:"prompt"`
	Priority string `json:"priority"`
}

type chatEntryView struct {
	ID          string           `json:"id"`
	SessionID   string           `json:"session_id"`
	Role        string           `json:"role"`
	Blocks      []map[string]any `json:"blocks"`
	Attachments json.RawMessage  `json:"attachments,omitempty"`
	CreatedAtMs int64            `json:"created_at_ms"`
}

// historyLimit bounds the chat messages returned by session.history.
const historyLimit = 300

func (cp *ControlPlane) sessionHistory(ctx context.Context, s agent.Session) (map[string]any, error) {
	st := cp.Agent.Store()
	id := s.SessionID
	lastSeq, err := st.LatestEventSeq(ctx, id)
	if err != nil {
		return nil, err
	}
	msgs, err := st.ListMessages(ctx, id, agent.SenderUser, "", 0, historyLimit)
	if err != nil {
		return nil, err
	}
	entries := make([]chatEntryView, 0, len(msgs))
	for _, m := range msgs {
		role := "user"
		if m.Direction == "out" {
			role = "assistant"
		}
		entries = append(entries, chatEntryView{
			ID: m.ID, SessionID: id, Role: role, Attachments: m.Attachments, CreatedAtMs: m.CreatedAtMs,
			Blocks: []map[string]any{{"type": "text", "text": m.Text}},
		})
	}

	queue := []queuedView{}
	if items, err := st.PendingInbox(ctx, id); err == nil {
		for _, it := range items {
			if it.Kind == agent.KindMessage && it.Sender == agent.SenderUser {
				queue = append(queue, queuedView{ID: it.ID, Prompt: it.Text, Priority: "next"})
			}
		}
	}
	gates := []pendingGateView{}
	var gate *pendingGateView
	if acts, err := st.PendingActions(ctx, id); err == nil {
		for _, a := range acts {
			gates = append(gates, gateOf(a))
		}
		if len(gates) > 0 {
			gate = &gates[0]
		}
	}
	tasks, _ := st.ListTasks(ctx, id, 20)
	if tasks == nil {
		tasks = []agent.Task{}
	}

	inflight := []protocol.SessionEventParams{}
	if s.Status == agent.SessionRunning && s.ActiveRunID != "" {
		from := uint64(0)
		if lastSeq > 500 {
			from = lastSeq - 500
		}
		if evs, err := st.ListEventsSince(ctx, id, from); err == nil {
			for _, e := range evs {
				if e.Seq <= lastSeq && e.TurnID == s.ActiveRunID && e.Kind != "message" {
					inflight = append(inflight, e)
				}
			}
		}
	}

	return map[string]any{
		"session":         viewOf(s),
		"entries":         entries,
		"todos":           []any{},
		"last_seq":        lastSeq,
		"pending_gate":    gate,
		"pending_actions": gates,
		"queue":           queue,
		"notes":           s.Notes,
		"tasks":           tasks,
		"inflight_events": inflight,
	}, nil
}

func (cp *ControlPlane) handleSessionRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError) {
	if cp.Agent == nil {
		return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "agent runtime unavailable"}
	}
	st := cp.Agent.Store()
	invalid := func(msg string) (any, *protocol.RpcError) {
		return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: msg}
	}

	if method == "session.list" {
		var p struct {
			Limit int `json:"limit,omitempty"`
		}
		_ = json.Unmarshal(params, &p)
		list, err := st.ListSessions(ctx, caller.OrgID, caller.UserID, p.Limit)
		if err != nil {
			return nil, mapDomainError(err)
		}
		out := make([]sessionView, 0, len(list))
		for _, s := range list {
			out = append(out, viewOf(s))
		}
		return map[string]any{"sessions": out}, nil
	}

	var p struct {
		SessionID         string            `json:"session_id"`
		Model             string            `json:"model"`
		Prompt            string            `json:"prompt"`
		MessageID         string            `json:"message_id"`
		ApprovalID        string            `json:"approval_id"`
		QuestionID        string            `json:"question_id"`
		Decision          string            `json:"decision"`
		Feedback          string            `json:"feedback"`
		ModifiedArguments json.RawMessage   `json:"modified_arguments"`
		Answers           map[string]string `json:"answers"`
		AlwaysAllowTool   bool              `json:"always_allow_tool"`
	}
	if err := json.Unmarshal(params, &p); err != nil {
		return invalid(err.Error())
	}

	// Answers address the action; the session comes from it.
	if method == "approval.respond" || method == "question.respond" {
		actionID := p.ApprovalID
		if method == "question.respond" {
			actionID = p.QuestionID
		}
		if actionID == "" {
			return invalid("invalid " + method)
		}
		d := agent.Decision{Via: "desktop", Feedback: p.Feedback, Answers: p.Answers, Allow: true}
		if method == "approval.respond" {
			d.Allow = p.Decision != protocol.ApprovalDeny
			d.Args = p.ModifiedArguments
			if p.AlwaysAllowTool && d.Allow {
				if err := cp.persistMcpToolAllow(ctx, caller, actionID); err != nil {
					return nil, mapDomainError(err)
				}
			}
		}
		if rpcErr := cp.respondAction(ctx, caller, actionID, d); rpcErr != nil {
			return nil, rpcErr
		}
		return map[string]any{"ok": true}, nil
	}

	if p.SessionID == "" {
		return invalid("missing session_id")
	}
	s, err := cp.authorizedSession(ctx, caller, p.SessionID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	id := s.SessionID

	switch method {
	case "session.get":
		return viewOf(s), nil

	case "session.history":
		h, err := cp.sessionHistory(ctx, s)
		if err != nil {
			return nil, mapDomainError(err)
		}
		return h, nil

	case "session.notes":
		return map[string]any{"notes": s.Notes, "notes_version": s.NotesVersion}, nil

	case "session.delete":
		cp.Agent.Cancel(ctx, id)
		if err := st.DeleteSession(ctx, id); err != nil {
			return nil, mapDomainError(err)
		}
		return map[string]any{"deleted": true}, nil

	case "session.set_model":
		if p.Model == "" {
			return invalid("invalid session.set_model")
		}
		model, rpcErr := cp.platformModel(ctx, caller, p.Model)
		if rpcErr != nil {
			return nil, rpcErr
		}
		if err := st.SetModel(ctx, id, model); err != nil {
			return nil, mapDomainError(err)
		}
		if bots := cp.ensureBotStore(); bots != nil {
			_ = bots.UpdateBotModelBySession(ctx, caller, id, model)
		}
		return map[string]any{"ok": true, "model": model}, nil

	case "turn.submit":
		if strings.TrimSpace(p.Prompt) == "" {
			return invalid("invalid turn.submit")
		}
		if fb := cp.ensureFeishuBridge(); fb != nil {
			fb.ClearAwayIfActive(ctx, caller)
		}
		if bots := cp.ensureBotStore(); bots != nil {
			_ = bots.ClearFirstSkillBySession(ctx, id)
		}
		it, err := cp.deliverFromUser(ctx, caller, id, p.Prompt)
		if err != nil {
			return nil, mapDomainError(err)
		}
		return map[string]any{"turn_id": "", "queued": true, "message_id": it.ID}, nil

	case "turn.cancel":
		return map[string]any{"cancelled": cp.Agent.Cancel(ctx, id)}, nil

	case "queue.remove", "queue.clear":
		var ids []string
		if method == "queue.remove" {
			if p.MessageID == "" {
				return invalid("invalid queue.remove")
			}
			ids = []string{p.MessageID}
		}
		removed, err := st.CancelInbox(ctx, id, ids)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if len(removed) > 0 {
			cp.emitEvent(ctx, id, "", "messages_cancelled", map[string]any{"message_ids": removed})
		}
		if method == "queue.remove" {
			return map[string]any{"removed": len(removed) > 0}, nil
		}
		if removed == nil {
			removed = []string{}
		}
		return map[string]any{"removed_ids": removed}, nil

	case "queue.steer":
		// The employee reads every due message before its next step; there is
		// nothing to move ahead.
		if p.MessageID == "" {
			return invalid("invalid queue.steer")
		}
		return map[string]any{"updated": false}, nil

	case "queue.update":
		if p.MessageID == "" || strings.TrimSpace(p.Prompt) == "" {
			return invalid("invalid queue.update")
		}
		updated, err := st.UpdateInboxText(ctx, id, p.MessageID, p.Prompt)
		if err != nil {
			return nil, mapDomainError(err)
		}
		if updated {
			cp.emitEvent(ctx, id, "", "queue_updated", map[string]any{"message_id": p.MessageID, "prompt": p.Prompt})
		}
		return map[string]any{"updated": updated}, nil
	}
	return nil, &protocol.RpcError{Code: protocol.CodeMethodNotFound, Message: method}
}

// respondAction answers a pending action the caller owns and resolves its card
// on the other channels.
func (cp *ControlPlane) respondAction(ctx context.Context, caller tenant.Principal, actionID string, d agent.Decision) *protocol.RpcError {
	a, err := cp.Agent.Store().GetAction(ctx, actionID)
	if err != nil {
		return mapDomainError(err)
	}
	if _, err := cp.authorizedSession(ctx, caller, a.SessionID); err != nil {
		return mapDomainError(err)
	}
	if _, err := cp.Agent.RespondAction(ctx, actionID, d); err != nil {
		return mapDomainError(err)
	}
	decision := "deny"
	switch {
	case a.Kind == agent.ActionQuestion:
		decision = "answered"
	case d.Allow:
		decision = protocol.ApprovalAllowOnce
	}
	cp.syncFeishuApprovalResolved(ctx, actionID, d.Via, decision)
	return nil
}
