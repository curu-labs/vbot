package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/curu-labs/vbot-controld/control/bot"
	"github.com/curu-labs/vbot-controld/control/ecosystem"
	"github.com/curu-labs/vbot-controld/control/office"
	"github.com/curu-labs/vbot-controld/control/vcodercloud"
	"github.com/curu-labs/vbot-controld/internal/agent"
	"github.com/curu-labs/vbot-controld/internal/policy"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func (cp *ControlPlane) ensureVCoderCloudClient() *vcodercloud.Client {
	cp.appsMu.Lock()
	defer cp.appsMu.Unlock()
	if cp.VCoderCloud != nil {
		return cp.VCoderCloud
	}
	cp.VCoderCloud = vcodercloud.NewClient(vcodercloud.ClientConfig{
		BaseURL:         cp.VCoderCloudURL,
		ServiceToken:    cp.VCoderServiceToken,
		TrustedCoderURL: cp.TrustedCoderURL,
		AllowPrivate:    cp.AllowPrivateEndpoints,
		Authn:           cp.Authn,
	})
	return cp.VCoderCloud
}

func (cp *ControlPlane) withCoderCredentials(
	ctx context.Context,
	caller tenant.Principal,
	botID string,
	fn func(endpoint, token string) error,
) error {
	apps := cp.ensureAppStore()
	if apps == nil {
		return errors.New("app store unavailable")
	}
	return apps.WithGrantedCoderSecret(ctx, caller, botID, "", func(conn ecosystem.AppConnection, secret string) error {
		endpoint := strings.TrimSpace(conn.EndpointURL)
		if endpoint == "" {
			endpoint = cp.TrustedCoderURL
		}
		return fn(endpoint, secret)
	})
}

func (cp *ControlPlane) resolveCoderCredentials(ctx context.Context, caller tenant.Principal, botID string) (string, string, error) {
	var endpoint, secret string
	err := cp.withCoderCredentials(ctx, caller, botID, func(ep, tok string) error {
		endpoint = ep
		secret = tok
		return nil
	})
	return endpoint, secret, err
}

// taskKindVCoder marks background tasks that are VCoder Cloud coding tasks.
const taskKindVCoder = "vcoder"

// vcoderTaskTimeout bounds how long a dispatched coding task is followed.
const vcoderTaskTimeout = 24 * time.Hour

// pollVCoderTask reports whether a dispatched coding task reached a state the
// employee must act on (done, failed, or waiting for the user's approval).
func (cp *ControlPlane) pollVCoderTask(ctx context.Context, s agent.Session, taskID string) (bool, bool, string, error) {
	cli := cp.ensureVCoderCloudClient()
	if cli == nil || !cli.Enabled() {
		return false, false, "", errors.New("vcoder-cloud is not configured")
	}
	detail, err := cli.GetTask(ctx, s.Principal(), taskID)
	if err != nil {
		if strings.Contains(err.Error(), "404") || strings.Contains(strings.ToLower(err.Error()), "not found") {
			return true, true, fmt.Sprintf("VCoder Cloud 编程任务 %s 已找不到。", taskID), nil
		}
		return false, false, "", err
	}
	t := detail.Task
	switch t.Status {
	case "completed":
		msg := fmt.Sprintf("VCoder Cloud 编程任务 %s（%s）已完成。", taskID, t.Title)
		if t.PRURL != "" {
			msg += "\nPR：" + t.PRURL
		}
		return true, false, msg + "\n用 vcoder_task_status 查看结果摘要后告诉用户。", nil
	case "awaiting_approval", "awaiting_question":
		return true, false, fmt.Sprintf("VCoder Cloud 编程任务 %s（%s）在等用户审批或回答；用 vcoder_task_status 查看详情并转告用户。", taskID, t.Title), nil
	case "failed", "cancelled":
		msg := fmt.Sprintf("VCoder Cloud 编程任务 %s（%s）%s。", taskID, t.Title, t.Status)
		if t.CoderWebIDEURL != "" {
			msg += "\n现场：" + t.CoderWebIDEURL
		}
		return true, true, msg, nil
	}
	return false, false, "", nil
}

func (cp *ControlPlane) prepareVCoderCloudTool(
	ctx context.Context,
	caller tenant.Principal,
	prof office.BotRuntimeProfile,
	toolName string,
	rawArgs json.RawMessage,
) (handled bool, verdict policy.Verdict, reason string, outboundPreview any, err error) {
	if !office.IsVCoderCloudTool(toolName) {
		return false, "", "", nil, nil
	}
	switch toolName {
	case office.ToolCoderWorkspacesList, office.ToolCoderWorkspaceWake:
		if _, _, cerr := cp.resolveCoderCredentials(ctx, caller, prof.BotID); cerr != nil {
			return true, "", "", nil, cerr
		}
		return true, policy.VerdictAllow, "", nil, nil

	case office.ToolVCoderTaskStatus, office.ToolVCoderTaskSteer, office.ToolVCoderTaskCancel:
		cli := cp.ensureVCoderCloudClient()
		if cli == nil || !cli.Enabled() {
			return true, "", "", nil, vcodercloud.ErrNotConfigured
		}
		return true, policy.VerdictAllow, "", nil, nil

	case office.ToolVCoderTaskDispatch:
		cli := cp.ensureVCoderCloudClient()
		if cli == nil || !cli.Enabled() {
			return true, "", "", nil, vcodercloud.ErrNotConfigured
		}
		if _, _, cerr := cp.resolveCoderCredentials(ctx, caller, prof.BotID); cerr != nil {
			return true, "", "", nil, cerr
		}
		var p struct {
			WorkspaceName string `json:"workspace_name"`
			RepoPath      string `json:"repo_path"`
			Prompt        string `json:"prompt"`
		}
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", "", nil, fmt.Errorf("invalid vcoder_task_dispatch arguments: %w", jerr)
		}
		if strings.TrimSpace(p.WorkspaceName) == "" || strings.TrimSpace(p.Prompt) == "" {
			return true, "", "", nil, errors.New("workspace_name and prompt are required for vcoder_task_dispatch")
		}
		return true, policy.VerdictAllow, "", nil, nil
	}
	return false, "", "", nil, nil
}

func (cp *ControlPlane) buildDispatchRequestWithVaultSecrets(
	ctx context.Context,
	caller tenant.Principal,
	botID string,
	in vcodercloud.DispatchTaskRequest,
) (vcodercloud.DispatchTaskRequest, error) {
	coderURL, coderTok, err := cp.resolveCoderCredentials(ctx, caller, botID)
	if err != nil {
		return in, err
	}
	in.CoderURL = coderURL
	in.CoderToken = coderTok

	if apps := cp.ensureAppStore(); apps != nil {
		// Delegate optional per-user BYOK model config and granted Git Forge token securely over internal service link
		if cfg, apiKey, found, lerr := apps.ResolveUserLLMSecret(ctx, caller); lerr == nil && found && cfg.Enabled && apiKey != "" {
			in.LLMProvider = cfg.ProviderKind
			in.LLMBaseURL = cfg.BaseURL
			in.LLMAPIKey = apiKey
			if strings.TrimSpace(in.Model) == "" {
				in.Model = cfg.DefaultModel
			}
		}
		_ = apps.WithGrantedForgeSecret(ctx, caller, botID, "", func(fConn ecosystem.AppConnection, fSec string) error {
			if fSec != "" {
				in.ForgeKind = fConn.Kind
				in.ForgeURL = fConn.EndpointURL
				in.ForgeToken = fSec
			}
			return nil
		})
	}
	return in, nil
}

func (cp *ControlPlane) executeVCoderCloudTool(
	ctx context.Context,
	caller tenant.Principal,
	sessionID string,
	prof office.BotRuntimeProfile,
	toolName string,
	rawArgs json.RawMessage,
) (handled bool, output string, isError bool, taintTurn bool, err error) {
	if !office.IsVCoderCloudTool(toolName) {
		return false, "", false, false, nil
	}
	cli := cp.ensureVCoderCloudClient()

	switch toolName {
	case office.ToolCoderWorkspacesList:
		coderURL, coderTok, cerr := cp.resolveCoderCredentials(ctx, caller, prof.BotID)
		if cerr != nil {
			return true, "", true, false, cerr
		}
		list, lerr := cli.ListCoderWorkspaces(ctx, caller, coderURL, coderTok)
		if lerr != nil {
			return true, "", true, false, lerr
		}
		raw, _ := json.MarshalIndent(list, "", "  ")
		return true, string(raw), false, false, nil

	case office.ToolCoderWorkspaceWake:
		var p struct {
			WorkspaceOwner string `json:"workspace_owner"`
			WorkspaceName  string `json:"workspace_name"`
		}
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", true, false, jerr
		}
		coderURL, coderTok, cerr := cp.resolveCoderCredentials(ctx, caller, prof.BotID)
		if cerr != nil {
			return true, "", true, false, cerr
		}
		res, werr := cli.WakeCoderWorkspace(ctx, caller, coderURL, coderTok, p.WorkspaceOwner, p.WorkspaceName)
		if werr != nil {
			return true, "", true, false, werr
		}
		raw, _ := json.MarshalIndent(res, "", "  ")
		return true, string(raw), false, false, nil

	case office.ToolVCoderTaskDispatch:
		var p vcodercloud.DispatchTaskRequest
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", true, false, jerr
		}
		req, berr := cp.buildDispatchRequestWithVaultSecrets(ctx, caller, prof.BotID, p)
		if berr != nil {
			return true, "", true, false, berr
		}
		detail, derr := cli.DispatchTask(ctx, caller, req)
		if derr != nil {
			return true, "", true, false, derr
		}
		if detail.Task.CoderWebIDEURL != "" {
			if bots := cp.ensureBotStore(); bots != nil {
				_, _ = bots.UpsertDeliverable(ctx, caller, bot.UpsertDeliverableInput{
					BotID:     prof.BotID,
					SessionID: sessionID,
					Kind:      "link",
					Name:      "Coder Worktree: " + detail.Task.Title,
					TargetRef: detail.Task.CoderWebIDEURL,
					Note:      fmt.Sprintf("VCoder Cloud 任务 %s 独立工作树 (%s)", detail.Task.TaskID, detail.Task.BranchName),
				})
			}
		}
		if cp.Agent != nil {
			_, _ = cp.Agent.TrackRemoteTask(ctx, sessionID, taskKindVCoder, detail.Task.TaskID, "VCoder: "+detail.Task.Title, vcoderTaskTimeout)
		}
		raw, _ := json.MarshalIndent(detail, "", "  ")
		return true, string(raw) + "\n\n任务在后台执行，完成、失败或需要用户审批时会有消息进你的收件箱。", false, false, nil

	case office.ToolVCoderTaskStatus:
		var p struct {
			TaskID string `json:"task_id"`
		}
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", true, false, jerr
		}
		detail, gerr := cli.GetTask(ctx, caller, p.TaskID)
		if gerr != nil {
			return true, "", true, false, gerr
		}
		if detail.Task.PRURL != "" {
			if bots := cp.ensureBotStore(); bots != nil {
				_, _ = bots.UpsertDeliverable(ctx, caller, bot.UpsertDeliverableInput{
					BotID:     prof.BotID,
					SessionID: sessionID,
					Kind:      "pr",
					Name:      detail.Task.Title,
					TargetRef: detail.Task.PRURL,
					Note:      "由 VCoder Cloud 在 Coder 独立 Worktree 完成并提交 PR",
				})
			}
		}
		raw, _ := json.MarshalIndent(detail, "", "  ")
		return true, string(raw), false, false, nil

	case office.ToolVCoderTaskSteer:
		var p struct {
			TaskID   string `json:"task_id"`
			Prompt   string `json:"prompt"`
			Priority string `json:"priority"`
		}
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", true, false, jerr
		}
		res, serr := cli.SteerTask(ctx, caller, p.TaskID, p.Prompt, p.Priority)
		if serr != nil {
			return true, "", true, false, serr
		}
		raw, _ := json.Marshal(res)
		return true, string(raw), false, false, nil

	case office.ToolVCoderTaskCancel:
		var p struct {
			TaskID string `json:"task_id"`
		}
		if jerr := json.Unmarshal(rawArgs, &p); jerr != nil {
			return true, "", true, false, jerr
		}
		res, cerr := cli.CancelTask(ctx, caller, p.TaskID)
		if cerr != nil {
			return true, "", true, false, cerr
		}
		raw, _ := json.Marshal(res)
		return true, string(raw), false, false, nil
	}
	return false, "", false, false, nil
}

func (cp *ControlPlane) handleVCoderCloudRPC(
	ctx context.Context,
	caller tenant.Principal,
	method string,
	params json.RawMessage,
) (any, *protocol.RpcError, bool) {
	switch method {
	case "coder.workspaces.list":
		var p struct {
			BotID string `json:"bot_id"`
		}
		_ = json.Unmarshal(params, &p)
		coderURL, coderTok, err := cp.resolveCoderCredentials(ctx, caller, p.BotID)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		list, err := cp.ensureVCoderCloudClient().ListCoderWorkspaces(ctx, caller, coderURL, coderTok)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return map[string]any{
			"workspaces":         list,
			"vcoder_cloud_ready": cp.ensureVCoderCloudClient().Enabled(),
		}, nil, true

	case "coder.workspaces.wake":
		var p struct {
			BotID          string `json:"bot_id"`
			WorkspaceOwner string `json:"workspace_owner"`
			WorkspaceName  string `json:"workspace_name"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.WorkspaceName) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "workspace_name is required"}, true
		}
		coderURL, coderTok, err := cp.resolveCoderCredentials(ctx, caller, p.BotID)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		res, err := cp.ensureVCoderCloudClient().WakeCoderWorkspace(ctx, caller, coderURL, coderTok, p.WorkspaceOwner, p.WorkspaceName)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return res, nil, true

	case "vcoder.tasks.list":
		list, err := cp.ensureVCoderCloudClient().ListTasks(ctx, caller)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return map[string]any{
			"tasks":              list,
			"vcoder_cloud_ready": cp.ensureVCoderCloudClient().Enabled(),
		}, nil, true

	case "vcoder.tasks.get":
		var p struct {
			TaskID string `json:"task_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.TaskID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "task_id is required"}, true
		}
		detail, err := cp.ensureVCoderCloudClient().GetTask(ctx, caller, p.TaskID)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return detail, nil, true

	case "vcoder.tasks.dispatch":
		var p struct {
			BotID string `json:"bot_id"`
			vcodercloud.DispatchTaskRequest
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		req, err := cp.buildDispatchRequestWithVaultSecrets(ctx, caller, p.BotID, p.DispatchTaskRequest)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		detail, err := cp.ensureVCoderCloudClient().DispatchTask(ctx, caller, req)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return detail, nil, true

	case "vcoder.tasks.steer":
		var p struct {
			TaskID   string `json:"task_id"`
			Prompt   string `json:"prompt"`
			Priority string `json:"priority"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.TaskID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "task_id and prompt are required"}, true
		}
		res, err := cp.ensureVCoderCloudClient().SteerTask(ctx, caller, p.TaskID, p.Prompt, p.Priority)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return res, nil, true

	case "vcoder.tasks.approve":
		var p map[string]any
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		taskID, _ := p["task_id"].(string)
		if strings.TrimSpace(taskID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "task_id is required"}, true
		}
		res, err := cp.ensureVCoderCloudClient().ApproveTaskGate(ctx, caller, taskID, p)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return res, nil, true

	case "vcoder.tasks.cancel":
		var p struct {
			TaskID string `json:"task_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.TaskID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "task_id is required"}, true
		}
		res, err := cp.ensureVCoderCloudClient().CancelTask(ctx, caller, p.TaskID)
		if err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: err.Error()}, true
		}
		return res, nil, true
	}
	return nil, nil, false
}
