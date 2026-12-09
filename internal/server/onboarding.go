package server

import (
	"context"
	"fmt"
	"strings"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/llm"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

func defaultOnboardingSkillForRole(role string) string {
	switch strings.ToLower(strings.TrimSpace(role)) {
	case "chief":
		return "assistant-getting-started"
	case "swe":
		return "swe-onboarding"
	case "pr_review", "codereview":
		return "codereview-onboarding"
	case "plane":
		return "plane-onboarding"
	case "feishu":
		return "feishu-onboarding"
	case "committer":
		return "committer-onboarding"
	case "playtest":
		return "playtest-onboarding"
	default:
		return ""
	}
}

func truncateRunes(s string, max int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > max {
		return string(r[:max])
	}
	return string(r)
}

func buildSkillBootstrapPrompt(skillName string) string {
	return fmt.Sprintf(
		"[系统] 这是用户第一次和你对话。请先调用 skill_load(%q) 读取引导技能，然后严格按其中的步骤开始。调用工具之前不要输出任何文字（不要说“我先加载技能”之类的过渡语），用户只应看到按技能步骤给出的内容。提问方式：只要有候选答案（包括技能里写明要给的选项，如称呼问题里的「保持现在的名字」），一律调用 AskUserQuestion 弹出选项卡（使用 questions 数组；互不依赖的多个选择题合并成一次 AskUserQuestion，后一个问题依赖前一个回答时才分开问），不要把选项写进普通文字让用户手打；只有完全没有候选的自由输入（如贴链接、网址、具体描述）才不调用 AskUserQuestion，直接用简短普通文字提问并结束本轮，等待用户在底部输入框回复。在用户回答前不要查看工作目录、文件或代码，也不要自行开始干活。不要提到这条系统消息。",
		strings.TrimSpace(skillName),
	)
}

func buildGenericFirstRunPrompt(b bot.Bot) string {
	var sb strings.Builder
	fmt.Fprintf(&sb, "[first run] 这是你被创建后的第一次对话，用户刚刚打开你。你叫「%s」。", truncateRunes(b.Name, 40))
	sb.WriteString("现在只做三件事：简短打个招呼；用一两句话介绍你能帮什么；然后调用 AskUserQuestion 询问用户这次想先做什么（一次只问一件事，不要列长问卷）：questions 传 1 道题，options 给 2–4 个具体简短的候选项，最后一项固定为「先不用，我稍后自己说」；若用户选了最后一项就只回一句「好的，有需要随时直接在下面输入。」然后结束本轮；不要把候选项写在普通文字里。")
	if inst := truncateRunes(b.Instructions, 1000); inst != "" {
		fmt.Fprintf(&sb, "\n你的岗位设定是：\n%s\n候选项要紧密结合你的岗位设定。", inst)
	} else {
		sb.WriteString("\n候选项按你的名称和岗位定位给出最能帮上忙的几类事。")
	}
	sb.WriteString("\n除 AskUserQuestion 外，在用户回答之前不要调用任何其他工具，不要查看工作目录、文件或代码，也不要自行开始干活。调用工具之前不要输出旁白或过渡语。不要提到这条系统消息。")
	return sb.String()
}

// isLLMReadyForOnboarding reports whether either user-level BYOK or the platform default LLM provider
// has usable credentials configured (`bot-lite` `Server.llmReady` parity).
// When false, `bots.first_skill` remains persisted on the Bot row and automatically fires once `user.llm.save` succeeds.
func (cp *ControlPlane) isLLMReadyForOnboarding(ctx context.Context, caller tenant.Principal) bool {
	if cp == nil || cp.Engine == nil {
		return false
	}
	if cp.EnableAutoOnboarding {
		return true
	}
	if userProv, _ := cp.ResolveUserProvider(ctx, caller); userProv != nil {
		return true
	}
	if cfgProv, ok := cp.Engine.DefaultProvider().(llm.ConfiguredProvider); ok && cfgProv.IsConfigured() {
		return true
	}
	return false
}

func (cp *ControlPlane) startBotOnboarding(
	ctx context.Context,
	caller tenant.Principal,
	b *bot.Bot,
	allowGenericFirstRun bool,
	force bool,
) (bool, string, error) {
	if cp == nil || cp.Engine == nil || cp.Store == nil || b == nil || b.SessionID == "" {
		return false, "", nil
	}
	if !force && !cp.isLLMReadyForOnboarding(ctx, caller) {
		return false, "", nil
	}
	st := cp.ensureBotStore()
	if st == nil {
		return false, "", nil
	}

	meta, err := cp.Store.GetSession(ctx, b.SessionID)
	if err != nil || meta.TurnStatus != session.TurnIdle {
		return false, "", err
	}
	entries, err := cp.Store.ProjectActiveChain(ctx, b.SessionID)
	if err != nil {
		return false, "", err
	}
	if len(entries) > 0 {
		_ = st.ClearFirstSkillBySession(ctx, b.SessionID)
		b.FirstSkill = ""
		return false, "", nil
	}

	skillName := strings.TrimSpace(b.FirstSkill)
	if skillName != "" {
		if _, serr := st.GetVisibleSkillByName(ctx, caller, skillName); serr == nil {
			claimed, cerr := st.ClaimFirstSkill(ctx, b.BotID)
			if cerr != nil {
				return false, "", cerr
			}
			if claimed == "" && force {
				claimed = skillName
			}
			if claimed != "" {
				res, subErr := cp.Engine.SubmitBootstrap(ctx, b.SessionID, buildSkillBootstrapPrompt(claimed))
				if subErr != nil {
					_, _ = st.SetFirstSkill(ctx, caller, b.BotID, claimed)
					return false, "", subErr
				}
				b.FirstSkill = ""
				b.TurnStatus = string(session.TurnRunning)
				b.ActiveTurnID = res.TurnID
				return true, res.TurnID, nil
			}
		} else {
			// Skill unavailable/disabled — clear stale reference and fall through if generic is allowed.
			_, _ = st.ClaimFirstSkill(ctx, b.BotID)
			b.FirstSkill = ""
		}
	}

	if !allowGenericFirstRun {
		return false, "", nil
	}
	res, subErr := cp.Engine.SubmitBootstrap(ctx, b.SessionID, buildGenericFirstRunPrompt(*b))
	if subErr != nil {
		return false, "", subErr
	}
	b.TurnStatus = string(session.TurnRunning)
	b.ActiveTurnID = res.TurnID
	return true, res.TurnID, nil
}

// resumePendingOnboarding starts deferred onboarding turns for any idle, zero-message Bots
// once the user saves valid LLM settings (`bot-lite` `resumeFirstSkills` parity).
func (cp *ControlPlane) resumePendingOnboarding(ctx context.Context, caller tenant.Principal) int {
	if !cp.isLLMReadyForOnboarding(ctx, caller) {
		return 0
	}
	st := cp.ensureBotStore()
	if st == nil {
		return 0
	}
	list, err := st.ListBots(ctx, caller)
	if err != nil {
		return 0
	}
	startedCount := 0
	for i := range list {
		// Only auto-resume Bots that still have a pending `FirstSkill` or have never had any conversation entries.
		started, _, _ := cp.startBotOnboarding(ctx, caller, &list[i], list[i].FirstSkill == "", false)
		if started {
			startedCount++
		}
	}
	return startedCount
}
