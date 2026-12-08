package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/curu-labs/vbot-controld/internal/browser"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/takeover"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func (cp *ControlPlane) ensureTakeoverCoordinator() *takeover.Coordinator {
	cp.subsysMu.Lock()
	defer cp.subsysMu.Unlock()
	if cp.Takeovers == nil {
		cp.Takeovers = takeover.NewCoordinator(takeover.DefaultIdleTimeout)
	}
	return cp.Takeovers
}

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

func (cp *ControlPlane) handleTakeoverRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	switch method {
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
	}
	return nil, nil, false
}
