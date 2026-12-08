package server

import (
	"context"
	"encoding/json"
	"os"
	"strings"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/sandboxpool"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func (cp *ControlPlane) isAdminPrincipal(ctx context.Context, caller tenant.Principal) bool {
	if cp.DevSSO {
		return true
	}
	for _, entry := range cp.AdminUsers {
		t := strings.TrimSpace(entry)
		if t != "" && (strings.EqualFold(t, caller.UserID) || strings.EqualFold(t, caller.Email)) {
			return true
		}
	}
	if admins := strings.TrimSpace(os.Getenv("VBOT_ADMIN_USERS")); admins != "" {
		for _, entry := range strings.Split(admins, ",") {
			t := strings.TrimSpace(entry)
			if t != "" && (strings.EqualFold(t, caller.UserID) || strings.EqualFold(t, caller.Email)) {
				return true
			}
		}
	}
	if caller.UserID == "admin_root" {
		return true
	}
	if apps := cp.ensureAppStore(); apps != nil && apps.IsUserAdmin(ctx, caller) {
		return true
	}
	return false
}

// ResolveUserProvider implements `loop.UserProviderResolver` so user-level BYOK LLM settings seamlessly
// override the platform default LLM provider per Turn without leaking raw API keys outside `ecosystem`.
func (cp *ControlPlane) ResolveUserProvider(ctx context.Context, caller tenant.Principal) (llm.Provider, string) {
	apps := cp.ensureAppStore()
	if apps == nil {
		return nil, ""
	}
	return apps.BuildUserLLMProvider(ctx, caller)
}

func (cp *ControlPlane) handleUserLLMRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	apps := cp.ensureAppStore()

	switch method {
	case "user.llm.get":
		if apps == nil {
			return ecosystem.UserLLMConfig{OrgID: caller.OrgID, UserID: caller.UserID}, nil, true
		}
		cfg, err := apps.GetUserLLMConfig(ctx, caller)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return cfg, nil, true

	case "user.llm.save":
		if apps == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "ecosystem store unavailable"}, true
		}
		var in ecosystem.SaveUserLLMInput
		if err := json.Unmarshal(params, &in); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		cfg, err := apps.SaveUserLLMConfig(ctx, caller, in)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return cfg, nil, true

	case "user.llm.probe_models":
		if apps == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "ecosystem store unavailable"}, true
		}
		var p struct {
			ProviderKind string `json:"provider_kind"`
			BaseURL      string `json:"base_url"`
			APIKey       string `json:"api_key"`
		}
		_ = json.Unmarshal(params, &p)
		models, err := apps.ProbeLLMModels(ctx, caller, p.ProviderKind, p.BaseURL, p.APIKey)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"models": models}, nil, true
	}
	return nil, nil, false
}

func (cp *ControlPlane) handleAdminDomainRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	if !strings.HasPrefix(method, "admin.") {
		return nil, nil, false
	}
	if !cp.isAdminPrincipal(ctx, caller) {
		return nil, &protocol.RpcError{Code: CodeForbidden, Message: "admin privilege required"}, true
	}
	return cp.handleAdminRPC(ctx, caller, method, params)
}

func (cp *ControlPlane) handleAdminRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	bots := cp.ensureBotStore()
	apps := cp.ensureAppStore()

	switch method {
	case "admin.overview":
		var users []ecosystem.AdminUserSummary
		if apps != nil {
			users, _ = apps.ListTenantUsersAdmin(ctx)
		}
		type adminUserWithMachine struct {
			ecosystem.AdminUserSummary
			MachineID     string `json:"machine_id"`
			MachineStatus string `json:"machine_status"`
		}
		enriched := make([]adminUserWithMachine, 0, len(users))
		for _, u := range users {
			p := tenant.Principal{OrgID: u.OrgID, UserID: u.UserID}
			mid := sandboxpool.UserMachineID(p)
			mStatus := "absent"
			if cp.Sandboxes != nil {
				for _, inst := range cp.Sandboxes.ListForUser(p) {
					if inst.SandboxID == mid || inst.Persistent {
						mid = inst.SandboxID
						mStatus = string(inst.Status)
						break
					}
				}
			}
			enriched = append(enriched, adminUserWithMachine{
				AdminUserSummary: u,
				MachineID:        mid,
				MachineStatus:    mStatus,
			})
		}
		var catalog []ecosystem.CatalogApp
		if apps != nil {
			catalog, _ = apps.ListCatalog(ctx, true)
		}
		var pubSkills []bot.Skill
		var market []bot.MarketTemplate
		if bots != nil {
			pubSkills, _ = bots.ListPublicSkillsAdmin(ctx)
			market, _ = bots.ListMarketTemplates(ctx, true)
		}
		return map[string]any{
			"users":         enriched,
			"catalog_apps":  catalog,
			"public_skills": pubSkills,
			"market":        market,
			"hub_status":    cp.GetHubSyncStatus(),
		}, nil, true

	case "admin.hub.status":
		return cp.GetHubSyncStatus(), nil, true

	case "admin.hub.sync":
		st, _ := cp.SyncHub(ctx, true)
		return st, nil, true

	case "admin.users.update":
		if apps == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "ecosystem store unavailable"}, true
		}
		var p struct {
			OrgID    string `json:"org_id"`
			UserID   string `json:"user_id"`
			Disabled *bool  `json:"disabled"`
			IsAdmin  *bool  `json:"is_admin"`
		}
		if err := json.Unmarshal(params, &p); err != nil || p.UserID == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "user_id is required"}, true
		}
		if p.OrgID == "" {
			p.OrgID = caller.OrgID
		}
		if p.Disabled != nil && *p.Disabled && p.OrgID == caller.OrgID && p.UserID == caller.UserID {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "不能禁用当前管理员自身账号"}, true
		}
		if err := apps.SetUserAdminControl(ctx, p.OrgID, p.UserID, p.Disabled, p.IsAdmin); err != nil {
			return nil, mapDomainError(err), true
		}
		if p.Disabled != nil && *p.Disabled && cp.Sandboxes != nil {
			mid := sandboxpool.UserMachineID(tenant.Principal{OrgID: p.OrgID, UserID: p.UserID})
			_ = cp.Sandboxes.Hibernate(ctx, mid)
		}
		return map[string]any{"ok": true}, nil, true

	case "admin.machines.control":
		if cp.Sandboxes == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "sandbox pool unavailable"}, true
		}
		var p struct {
			OrgID     string `json:"org_id"`
			UserID    string `json:"user_id"`
			MachineID string `json:"machine_id"`
			Action    string `json:"action"` // start | stop
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		mid := strings.TrimSpace(p.MachineID)
		if mid == "" && p.UserID != "" {
			org := p.OrgID
			if org == "" {
				org = caller.OrgID
			}
			mid = sandboxpool.UserMachineID(tenant.Principal{OrgID: org, UserID: p.UserID})
		}
		switch strings.ToLower(strings.TrimSpace(p.Action)) {
		case "start":
			if p.UserID != "" {
				org := p.OrgID
				if org == "" {
					org = caller.OrgID
				}
				inst, err := cp.Sandboxes.EnsureUserMachine(ctx, tenant.Principal{OrgID: org, UserID: p.UserID})
				if err != nil {
					return nil, mapDomainError(err), true
				}
				return inst, nil, true
			}
			inst, _, err := cp.Sandboxes.WakeIfStopped(ctx, mid)
			if err != nil {
				return nil, mapDomainError(err), true
			}
			return inst, nil, true
		case "stop":
			if err := cp.Sandboxes.Hibernate(ctx, mid); err != nil {
				return nil, mapDomainError(err), true
			}
			return map[string]any{"machine_id": mid, "status": "stopped"}, nil, true
		default:
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "action must be start or stop"}, true
		}

	case "admin.skills.list":
		if bots == nil {
			return map[string]any{"skills": []bot.Skill{}}, nil, true
		}
		list, err := bots.ListPublicSkillsAdmin(ctx)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"skills": list}, nil, true

	case "admin.skills.save":
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		var in bot.SaveSkillInput
		if err := json.Unmarshal(params, &in); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		sk, err := bots.SavePublicSkillAdmin(ctx, in)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return sk, nil, true

	case "admin.skills.delete":
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		var p struct {
			SkillID string `json:"skill_id"`
		}
		_ = json.Unmarshal(params, &p)
		if err := bots.DeletePublicSkillAdmin(ctx, p.SkillID); err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"deleted": true}, nil, true

	case "admin.mcp.catalog.list":
		if apps == nil {
			return map[string]any{"apps": []ecosystem.CatalogApp{}}, nil, true
		}
		list, err := apps.ListCatalog(ctx, true)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"apps": list}, nil, true

	case "admin.mcp.catalog.save":
		if apps == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "ecosystem store unavailable"}, true
		}
		var in ecosystem.SaveCatalogAppInput
		if err := json.Unmarshal(params, &in); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		saved, err := apps.SaveCatalogAppAdmin(ctx, in)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return saved, nil, true

	case "admin.mcp.catalog.delete":
		if apps == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "ecosystem store unavailable"}, true
		}
		var p struct {
			AppID string `json:"app_id"`
		}
		_ = json.Unmarshal(params, &p)
		if err := apps.DeleteCatalogAppAdmin(ctx, p.AppID); err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"deleted": true}, nil, true

	case "admin.market.list":
		if bots == nil {
			return map[string]any{"templates": []bot.MarketTemplate{}}, nil, true
		}
		list, err := bots.ListMarketTemplates(ctx, true)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"templates": list}, nil, true

	case "admin.market.save":
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		var p struct {
			TemplateID string              `json:"template_id"`
			Tagline    string              `json:"tagline"`
			Enabled    *bool               `json:"enabled"`
			RawJSON    string              `json:"raw_json"`
			Package    *bot.BotSpecPackage `json:"package"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: err.Error()}, true
		}
		var pkg bot.BotSpecPackage
		var err error
		if p.Package != nil {
			pkg = *p.Package
		} else {
			pkg, err = bot.ParseBotSpecPackage([]byte(p.RawJSON))
			if err != nil {
				return nil, mapDomainError(err), true
			}
		}
		enabled := true
		if p.Enabled != nil {
			enabled = *p.Enabled
		}
		saved, err := bots.SaveMarketTemplateAdmin(ctx, p.TemplateID, p.Tagline, enabled, caller.UserID, pkg)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return saved, nil, true

	case "admin.market.delete":
		if bots == nil {
			return nil, &protocol.RpcError{Code: protocol.CodeInternalError, Message: "bot store unavailable"}, true
		}
		var p struct {
			TemplateID string `json:"template_id"`
		}
		_ = json.Unmarshal(params, &p)
		if err := bots.DeleteMarketTemplateAdmin(ctx, p.TemplateID); err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"deleted": true}, nil, true
	}

	return nil, &protocol.RpcError{Code: protocol.CodeMethodNotFound, Message: method}, true
}
