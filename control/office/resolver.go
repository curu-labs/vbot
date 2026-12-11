package office

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/curu-labs/agent-core/llm"
	"github.com/curu-labs/agent-core/loop"
	"github.com/curu-labs/agent-core/policy"
	"github.com/curu-labs/agent-core/profiles/coding"
	"github.com/curu-labs/agent-core/protocol"
	"github.com/curu-labs/agent-core/scenario"
	"github.com/curu-labs/agent-core/session"
	"github.com/curu-labs/agent-core/tenant"
)

const (
	ProfileOffice = "office"
	ProfileSWE    = "swe"

	GateKindDelegation = "delegation"
	TakeoverHandedBack = "User completed manual desktop operation and handed back control; you may take a fresh browser_snapshot and continue."

	vbotCodingIdentity = "You are VBot, an open-source AI coding and teammate assistant."
)

// Options configure the scenario profiles built for VBot sessions.
type Options struct {
	// WebSearch returns the pluggable web.search service tool when configured.
	WebSearch func() *scenario.Tool
	// MCP optionally supplies standalone coding-session MCP tools and instructions.
	MCP coding.MCPSource
	// RunnerSandboxed reports whether an online runner is a sandbox; ok is false
	// when the runner is unknown/offline.
	RunnerSandboxed func(ctx context.Context, runnerID string) (sandboxed, ok bool)
	// PermissionMode returns a session's permission mode for legacy desktop sessions.
	PermissionMode func(ctx context.Context, sessionID string) protocol.PermissionMode
}

func (o Options) webSearchTool() *scenario.Tool {
	if o.WebSearch == nil {
		return nil
	}
	return o.WebSearch()
}

func (o Options) desktopDevice(ctx context.Context, s scenario.SessionRef) *scenario.Device {
	if s.PrimaryRunnerID == "" || o.RunnerSandboxed == nil {
		return nil
	}
	if sandboxed, ok := o.RunnerSandboxed(ctx, s.PrimaryRunnerID); !ok || sandboxed {
		return nil
	}
	mode := protocol.PermissionModeDefault
	if o.PermissionMode != nil {
		mode = o.PermissionMode(ctx, s.SessionID)
	}
	return &scenario.Device{RunnerID: s.PrimaryRunnerID, Grant: GrantForMode(mode)}
}

// GrantForMode converts a legacy session permission mode into a standing device grant.
func GrantForMode(mode protocol.PermissionMode) scenario.DeviceGrant {
	switch mode {
	case protocol.PermissionModeAutoEdit:
		return scenario.GrantEdit
	case protocol.PermissionModeBypass:
		return scenario.GrantAll
	}
	return scenario.GrantAsk
}

// DefaultCodingResolver returns a baseline coding ProfileResolver suitable for
// initializing loop.NewEngine before ControlPlane attaches its domain resolver.
func DefaultCodingResolver() scenario.ProfileResolver {
	return CodingResolver(Options{})
}

// MustNewEngine constructs a loop.Engine seeded with DefaultCodingResolver and
// VBot's baseline default model when cfg leaves them unset.
func MustNewEngine(store session.Store, runners loop.RunnerClient, provider llm.Provider, cfg loop.Config) *loop.Engine {
	if cfg.Profiles == nil {
		cfg.Profiles = DefaultCodingResolver()
	}
	if cfg.DefaultModel == "" {
		cfg.DefaultModel = "claude-haiku-5.5"
	}
	eng, err := loop.NewEngine(store, runners, provider, cfg)
	if err != nil {
		panic(err)
	}
	return eng
}

func CodingResolver(opts Options) scenario.ProfileResolver {
	return scenario.ProfileResolverFunc(func(ctx context.Context, s scenario.SessionRef) (*scenario.Profile, error) {
		return codingProfile(opts, opts.desktopDevice(ctx, s), nil), nil
	})
}

func codingProfile(opts Options, device *scenario.Device, extra []scenario.Tool) *scenario.Profile {
	if device != nil {
		return coding.Profile(coding.Options{
			Identity:  vbotCodingIdentity,
			Device:    device,
			WebSearch: opts.webSearchTool(),
			MCP:       opts.MCP,
			Extra:     extra,
		})
	}
	return coding.Profile(coding.Options{
		Identity:   vbotCodingIdentity,
		HasPrimary: true,
		WebSearch:  opts.webSearchTool(),
		MCP:        opts.MCP,
		Extra:      extra,
	})
}

func onDevice(p *scenario.Profile, d *scenario.Device) *scenario.Profile {
	tools := make([]scenario.Tool, 0, len(p.Tools))
	for _, t := range p.Tools {
		if t.Op == "agent.spawn" && t.Handler == nil {
			continue
		}
		if t.Target == scenario.TargetPrimary {
			t.Target = scenario.TargetDevice
		}
		tools = append(tools, t)
	}
	p.Tools, p.Subagents, p.Device = tools, nil, d
	return p
}

// Resolver builds VBot's scenario.ProfileResolver across office Bot colleagues,
// SWE Bot colleagues, and standalone coding sessions.
func Resolver(h BotHooks, opts Options) scenario.ProfileResolver {
	var models scenario.ModelResolver
	if up, ok := h.(UserProviderResolver); ok {
		models = UserModels(up)
	}
	return scenario.ProfileResolverFunc(func(ctx context.Context, s scenario.SessionRef) (*scenario.Profile, error) {
		device := opts.desktopDevice(ctx, s)
		prof, isBot := h.ResolveSessionBot(ctx, s.SessionID)
		var p *scenario.Profile
		if isBot {
			p = botProfile(ctx, h, opts, s, prof, device)
		} else {
			p = codingProfile(opts, device, nil)
			p.Lifecycle = sessionLifecycle{h: h}
		}
		p.Models = models
		return p, nil
	})
}

func UserModels(up UserProviderResolver) scenario.ModelResolver { return userModels{up} }

type userModels struct{ up UserProviderResolver }

func (m userModels) Main(ctx context.Context, s scenario.SessionRef) (llm.Provider, string, error) {
	p, def := m.up.ResolveUserProvider(ctx, principal(s))
	if strings.TrimSpace(s.Model) != "" {
		return p, s.Model, nil
	}
	return p, strings.TrimSpace(def), nil
}

func (m userModels) Compact(ctx context.Context, s scenario.SessionRef) (llm.Provider, string, error) {
	return m.Main(ctx, s)
}

func botProfile(ctx context.Context, h BotHooks, opts Options, s scenario.SessionRef, prof BotRuntimeProfile, device *scenario.Device) *scenario.Profile {
	service := serviceTools(ctx, h, s, prof)
	var p *scenario.Profile
	if prof.EffectiveScenario() == ScenarioOffice {
		p = officeProfile(opts, prof, service)
		if device != nil {
			p = onDevice(p, device)
		}
	} else {
		p = codingProfile(opts, device, service)
		p.Name = ProfileSWE
		base := p.SystemPrompt
		p.SystemPrompt = func(pc scenario.PromptContext) string {
			pc.AppendSystemPrompt = withSection(pc.AppendSystemPrompt, prof.PromptSection)
			return base(pc)
		}
	}
	kept := p.Tools[:0:0]
	hasSWEPropose := false
	for _, t := range p.Tools {
		if IsToolPermittedForBot(t.Spec.Name, prof) {
			kept = append(kept, t)
			if t.Spec.Name == ToolSWEProposePR {
				hasSWEPropose = true
			}
		}
	}
	p.Tools = kept
	pushReason := ""
	if hasSWEPropose {
		pushReason = "direct git push to protected branch or force-push is forbidden; use swe_propose_pr for controlled branch PR publishing"
	}
	p.Rules = scenario.Rules{
		AllowRules:          prof.AllowRules,
		RequireRules:        prof.RequireRules,
		ProtectedPushReason: pushReason,
		ConfirmWhenTainted:  true,
	}
	if p.Device != nil {
		p.Device.AllowRules = append(p.Device.AllowRules, prof.AllowRules...)
	}
	p.Lifecycle = botLifecycle{sessionLifecycle: sessionLifecycle{h: h}, prof: prof}
	return p
}

func officeProfile(opts Options, prof BotRuntimeProfile, service []scenario.Tool) *scenario.Profile {
	explicitAllow := make(map[string]bool, len(prof.ToolsAllowlist))
	for _, name := range prof.ToolsAllowlist {
		explicitAllow[strings.ToLower(strings.TrimSpace(name))] = true
	}
	var tools []scenario.Tool
	for _, spec := range OfficeBotToolSpecs(explicitAllow) {
		c, ok := protocol.Tools().Lookup(spec.Name)
		if !ok {
			continue
		}
		t := scenario.Tool{Spec: spec, Op: c.Name}
		if c.Executor == protocol.ExecutorRunner {
			t.Target = scenario.TargetPrimary
		}
		tools = append(tools, t)
	}
	if ws := opts.webSearchTool(); ws != nil {
		tools = append(tools, *ws)
	}
	tools = append(tools, service...)

	p := &scenario.Profile{
		Name:          ProfileOffice,
		CompactPrompt: GetOfficeCompactPrompt(""),
		Tools:         tools,
	}
	p.SystemPrompt = func(pc scenario.PromptContext) string {
		mode := protocol.PermissionModeDefault
		if pc.Plan {
			mode = protocol.PermissionModePlan
		}
		return BuildOfficeBotSystemPrompt(coding.SystemPromptOptions{
			EnabledTools:       pc.EnabledTools,
			Snapshot:           pc.Snapshot,
			MCPInstructions:    pc.MCPInstructions,
			AppendSystemPrompt: withSection(pc.AppendSystemPrompt, prof.PromptSection),
			PermissionMode:     mode,
		})
	}
	if _, ok := p.Tool("Agent"); ok {
		p.Subagents = codingProfile(opts, nil, nil).Subagents
	}
	return p
}

func withSection(appendSys, section string) string {
	if section == "" {
		return appendSys
	}
	return strings.TrimSpace(appendSys + "\n" + section)
}

func serviceTools(ctx context.Context, h BotHooks, s scenario.SessionRef, prof BotRuntimeProfile) []scenario.Tool {
	specs := BotIntrinsicToolSpecs()
	specs = append(specs, h.ResolveBotCloudTools(ctx, principal(s), s.PrimaryRunnerID, prof)...)
	seen := make(map[string]bool, len(specs))
	out := make([]scenario.Tool, 0, len(specs))
	for _, spec := range specs {
		if spec.Name == "" || seen[spec.Name] {
			continue
		}
		seen[spec.Name] = true
		t := scenario.Tool{Spec: spec}
		switch spec.Name {
		case ToolMemorySave, ToolMemoryForget, ToolMemoryList, ToolMemoryRecall:
			t.Handler, t.Effect = memoryTool{h: h, prof: prof}, protocol.EffectNone
		case ToolWaitFor:
			t.Handler, t.Effect = waitTool{h: h}, protocol.EffectNone
		case ToolNoUpdate:
			t.Handler, t.Effect = noUpdateTool{}, protocol.EffectNone
		default:
			t.Handler = cloudTool{h: h, prof: prof}
		}
		out = append(out, t)
	}
	return out
}

func principal(s scenario.SessionRef) tenant.Principal {
	return tenant.Principal{OrgID: s.OrgID, UserID: s.UserID}
}

type noPrepare struct{}

func (noPrepare) Prepare(context.Context, scenario.ToolCall) (scenario.Preflight, error) {
	return scenario.Preflight{}, nil
}

type memoryTool struct {
	noPrepare
	h    BotHooks
	prof BotRuntimeProfile
}

func (m memoryTool) Execute(ctx context.Context, call scenario.ToolCall) (scenario.ToolResult, error) {
	caller := principal(call.Session)
	if scoped, ok := m.h.(ScopedMemoryHooks); ok {
		out, err := scoped.ExecuteScopedMemoryTool(ctx, caller, call.Session.SessionID, call.TurnID, m.prof, call.Name, call.Arguments)
		if err != nil {
			return scenario.ToolResult{}, err
		}
		return scenario.ToolResult{Output: out}, nil
	}
	switch call.Name {
	case ToolMemorySave:
		var p struct {
			Content string `json:"content"`
		}
		if err := json.Unmarshal(call.Arguments, &p); err != nil {
			return scenario.ToolResult{}, fmt.Errorf("invalid memory_save arguments: %w", err)
		}
		memID, err := m.h.SaveMemory(ctx, caller, m.prof.BotID, p.Content)
		if err != nil {
			return scenario.ToolResult{}, err
		}
		return scenario.ToolResult{Output: fmt.Sprintf("Saved to long-term memory (%s).", memID)}, nil
	case ToolMemoryForget:
		var p struct {
			MemoryID string `json:"memory_id"`
			ID       string `json:"id"`
		}
		if err := json.Unmarshal(call.Arguments, &p); err != nil {
			return scenario.ToolResult{}, fmt.Errorf("invalid memory_forget arguments: %w", err)
		}
		mid := strings.TrimSpace(p.MemoryID)
		if mid == "" {
			mid = strings.TrimSpace(p.ID)
		}
		if err := m.h.ForgetMemory(ctx, caller, m.prof.BotID, mid); err != nil {
			return scenario.ToolResult{}, err
		}
		return scenario.ToolResult{Output: fmt.Sprintf("Forgot memory %s.", mid)}, nil
	}
	return scenario.ToolResult{}, fmt.Errorf("%s is unavailable", call.Name)
}

type waitTool struct {
	noPrepare
	h BotHooks
}

func (w waitTool) Execute(ctx context.Context, call scenario.ToolCall) (scenario.ToolResult, error) {
	var p struct {
		Event     string `json:"event"`
		ProcessID string `json:"process_id"`
		Minutes   int    `json:"minutes"`
		Note      string `json:"note"`
	}
	if err := json.Unmarshal(call.Arguments, &p); err != nil {
		return scenario.ToolResult{}, fmt.Errorf("invalid wait_for arguments: %w", err)
	}
	wakeID, err := w.h.RegisterWakeup(ctx, call.Session.SessionID, p.Event, p.ProcessID, p.Minutes, p.Note, call.OriginPrompt)
	if err != nil {
		return scenario.ToolResult{}, err
	}
	return scenario.ToolResult{Output: fmt.Sprintf("Wakeup %s registered (%s, %d min). Conclude your current response now; you will be woken up automatically.", wakeID, p.Event, p.Minutes)}, nil
}

type noUpdateTool struct{ noPrepare }

func (noUpdateTool) Execute(context.Context, scenario.ToolCall) (scenario.ToolResult, error) {
	return scenario.ToolResult{
		Output: "Marked current turn as quiet (no_update); unread badge will stay suppressed.",
		Quiet:  true,
	}, nil
}

type cloudTool struct {
	h    BotHooks
	prof BotRuntimeProfile
}

var readOnlyCloudTools = map[string]bool{
	ToolRepoList: true, ToolPRList: true, ToolPRFetch: true,
	ToolSkillList: true, ToolSkillLoad: true, ToolCoderWorkspacesList: true, ToolVCoderTaskStatus: true,
}

var alwaysConfirm = map[string]bool{
	ToolSWEProposePR: true, ToolPRComment: true, ToolRequestTakeover: true, ToolScheduleCreate: true,
}

func (c cloudTool) Prepare(ctx context.Context, call scenario.ToolCall) (scenario.Preflight, error) {
	handled, verdict, reason, preview, err := c.h.PrepareBotCloudTool(
		ctx, principal(call.Session), call.Session.SessionID, call.TurnID, call.Session.PrimaryRunnerID,
		c.prof, call.Name, call.Arguments,
	)
	if handled && err != nil {
		return scenario.Preflight{}, err
	}
	if !handled {
		verdict, reason, preview = policy.VerdictAsk, "tool execution requires confirmation: "+call.Name, nil
	}

	switch {
	case verdict == policy.VerdictDeny:
		return scenario.Preflight{}, &scenario.DeniedError{Reason: reason}
	case call.Name == ToolSendMessage:
		return scenario.Preflight{Effect: protocol.EffectNone, Reason: reason, Preview: preview}, nil
	case verdict == policy.VerdictAsk:
		pf := scenario.Preflight{Effect: protocol.EffectExternal, Reason: reason, Preview: preview, AlwaysConfirm: alwaysConfirm[call.Name]}
		if call.Name == ToolRequestTakeover {
			pf.GateKind = "takeover"
		}
		return pf, nil
	case readOnlyCloudTools[call.Name]:
		return scenario.Preflight{Effect: protocol.EffectNone, Preview: preview}, nil
	}
	return scenario.Preflight{Effect: protocol.EffectSandbox, Preview: preview}, nil
}

func (c cloudTool) Execute(ctx context.Context, call scenario.ToolCall) (scenario.ToolResult, error) {
	caller := principal(call.Session)
	switch call.Name {
	case ToolSendMessage:
		sessionID, turnID, args := call.Session.SessionID, call.TurnID, call.Arguments
		return scenario.ToolResult{Suspend: &scenario.Suspend{
			Kind: GateKindDelegation,
			Dispatch: func(ctx context.Context, gateID string) error {
				return c.h.DispatchCheckpointedDelegation(ctx, caller, sessionID, turnID, gateID, c.prof, args)
			},
		}}, nil
	case ToolRequestTakeover:
		return scenario.ToolResult{Output: TakeoverHandedBack}, nil
	}
	out, isErr, taint, conclude, err := c.h.ExecuteBotCloudTool(
		ctx, caller, call.Session.SessionID, call.TurnID, call.Session.PrimaryRunnerID,
		c.prof, call.Name, call.Arguments,
	)
	return scenario.ToolResult{Output: out, IsError: isErr, Taint: taint, EndTurn: conclude}, err
}

type sessionLifecycle struct {
	scenario.NopLifecycle
	h BotHooks
}

func (l sessionLifecycle) BeforeTurn(ctx context.Context, t scenario.TurnInfo) error {
	if t.Session.PrimaryRunnerID == "" {
		return nil
	}
	return l.h.EnsureRunnerAwake(ctx, t.Session.SessionID, t.TurnID, t.Session.PrimaryRunnerID)
}

func (l sessionLifecycle) OnTurnEnd(ctx context.Context, t scenario.TurnEnd) {
	switch t.Status {
	case session.TurnCompleted:
		l.h.MarkBotTurnFinished(ctx, t.Session.SessionID, t.Seq, t.Quiet)
	case session.TurnFailed, session.TurnCancelled:
		l.h.OnBotTurnTerminated(ctx, t.Session.SessionID, t.TurnID, t.Status)
	}
}

type botLifecycle struct {
	sessionLifecycle
	prof BotRuntimeProfile
}

func (l botLifecycle) BeforeTurn(ctx context.Context, t scenario.TurnInfo) error {
	if err := l.sessionLifecycle.BeforeTurn(ctx, t); err != nil {
		return err
	}
	return l.h.CheckBotDailyBudget(ctx, t.Session.SessionID)
}

func (l botLifecycle) OnUsage(ctx context.Context, u scenario.UsageInfo) {
	l.h.RecordBotUsage(ctx, u.Session.SessionID, u.Model, u.Usage)
}

func (l botLifecycle) OnGate(ctx context.Context, g scenario.GateInfo) {
	reason := g.Reason
	switch g.Kind {
	case "approval", "takeover":
	case "question":
		if reason == "" {
			reason = "需要你回答确认问题"
		}
	default:
		return
	}
	l.h.OnGateCreated(ctx, principal(g.Session), g.Session.SessionID, g.GateID, g.Kind, l.prof.Name, g.ToolName, reason, g.Arguments)
}
