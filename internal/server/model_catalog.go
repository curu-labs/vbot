package server

import (
	"context"
	"fmt"
	"strings"

	"github.com/curu-labs/agent-core/llm"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/tenant"
)

// CatalogModel is one model the platform gateway serves, as clients list it.
type CatalogModel struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Tier            string `json:"tier"`
	ContextWindow   int    `json:"context_window"`
	MaxOutputTokens int    `json:"max_output_tokens"`
}

// ModelCatalogResult answers `llm.models`.
type ModelCatalogResult struct {
	DefaultModel string         `json:"default_model"`
	Models       []CatalogModel `json:"models"`
}

// modelCatalog is agent-core's model catalogue: the models the engine's default
// provider must serve. A user with their own gateway (BYOK) lists theirs with
// `user.llm.probe_models` instead.
func modelCatalog() ModelCatalogResult {
	out := ModelCatalogResult{DefaultModel: llm.DefaultModel}
	for _, m := range llm.Models() {
		out.Models = append(out.Models, CatalogModel{
			ID:              m.ID,
			Name:            m.Name,
			Tier:            m.Tier,
			ContextWindow:   m.ContextWindow,
			MaxOutputTokens: m.MaxOutputTokens,
		})
	}
	return out
}

// usesOwnGateway reports whether the caller's turns run on their own enabled
// BYOK gateway, whose models the platform catalogue does not describe.
func (cp *ControlPlane) usesOwnGateway(ctx context.Context, caller tenant.Principal) bool {
	apps := cp.ensureAppStore()
	if apps == nil {
		return false
	}
	_, _, ok, err := apps.ResolveUserLLMSecret(ctx, caller)
	return err == nil && ok
}

// platformModel checks a model a client asks for. Empty means the default and
// passes. On the platform gateway the model must be in the catalogue and is
// returned under its catalogue ID ("claude-haiku-5-5" becomes
// "claude-haiku-5.5"); a model the gateway does not serve would fail every turn.
// Models for a user's own gateway pass unchanged.
func (cp *ControlPlane) platformModel(ctx context.Context, caller tenant.Principal, model string) (string, *protocol.RpcError) {
	model = strings.TrimSpace(model)
	if model == "" || cp.usesOwnGateway(ctx, caller) {
		return model, nil
	}
	return catalogModel(model)
}

// catalogModel returns model under its catalogue ID, or an invalid-params error
// naming the models the platform gateway serves. Empty passes.
func catalogModel(model string) (string, *protocol.RpcError) {
	model = strings.TrimSpace(model)
	if model == "" {
		return "", nil
	}
	if m, ok := llm.LookupModel(model); ok {
		return m.ID, nil
	}
	ids := make([]string, 0, len(llm.Models()))
	for _, m := range llm.Models() {
		ids = append(ids, m.ID)
	}
	return "", &protocol.RpcError{
		Code:    protocol.CodeInvalidParams,
		Message: fmt.Sprintf("model %q is not served by the platform gateway; choose one of %s", model, strings.Join(ids, ", ")),
	}
}
