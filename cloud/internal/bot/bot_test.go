package bot

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"

	"github.com/weank1984/VBot/cloud/internal/tenant"
	_ "modernc.org/sqlite"
)

func TestBotLifecycleMemoriesSchedulesAndWakeups(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()

	st, err := NewSQLStore(db, false)
	if err != nil {
		t.Fatalf("NewSQLStore: %v", err)
	}

	alice := tenant.Principal{OrgID: "org_acme", UserID: "alice"}

	// 1. Create Chief Bot & SWE Bot; verify single-primary invariant
	chief, err := st.CreateBot(context.Background(), alice, "sess_chief", CreateBotInput{
		TemplateID: "chief-assistant",
		RunnerID:   "vm-user-alice",
	})
	if err != nil || !chief.IsPrimary || chief.Avatar != "👑" {
		t.Fatalf("unexpected chief bot: %+v (err=%v)", chief, err)
	}

	swe, err := st.CreateBot(context.Background(), alice, "sess_swe", CreateBotInput{
		TemplateID: "swe-engineer",
		RunnerID:   "vm-user-alice",
		IsPrimary:  true, // promoting SWE demotes previous chief
	})
	if err != nil || !swe.IsPrimary {
		t.Fatalf("create swe: %+v (err=%v)", swe, err)
	}
	reloadedChief, _ := st.GetBot(context.Background(), alice, chief.BotID)
	if reloadedChief.IsPrimary {
		t.Fatalf("expected previous primary bot to be demoted atomically")
	}

	// 2. Two-tier memory (`user_facts` shared + `bot_memories` isolated & capped at 500 bytes)
	if err := st.SetUserFact(context.Background(), alice, "主仓库", "acme/vbot"); err != nil {
		t.Fatalf("SetUserFact: %v", err)
	}
	if _, err := st.SaveBotMemory(context.Background(), alice, swe.BotID, strings.Repeat("x", 501)); err == nil {
		t.Fatalf("expected >500 byte memory to be rejected")
	}
	mem, err := st.SaveBotMemory(context.Background(), alice, swe.BotID, "发布前必须跑 go test -race ./...")
	if err != nil {
		t.Fatalf("SaveBotMemory: %v", err)
	}

	promptSec := st.BuildSystemPromptSection(context.Background(), swe)
	if !strings.Contains(promptSec, "acme/vbot") || !strings.Contains(promptSec, mem.MemoryID) || !strings.Contains(promptSec, "首席助理") {
		t.Fatalf("expected prompt section to include user_facts, private memory, and colleague roster:\n%s", promptSec)
	}
	// Chief Bot must NOT see SWE Bot's private memory!
	chiefSec := st.BuildSystemPromptSection(context.Background(), reloadedChief)
	if strings.Contains(chiefSec, "发布前必须跑") {
		t.Fatalf("private bot memory leaked across bots!")
	}

	// 3. Cron < 3 min rejected; valid schedule & `process_exit` wakeup work + exemption check
	now := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	if _, err := st.SaveSchedule(context.Background(), alice, SaveScheduleInput{
		BotID:    swe.BotID,
		CronExpr: "* * * * *",
		Prompt:   "too frequent",
	}, now); err == nil {
		t.Fatalf("expected every-1-minute cron to be rejected (< 3m rule)")
	}

	sched, err := st.SaveSchedule(context.Background(), alice, SaveScheduleInput{
		BotID:           swe.BotID,
		Name:            "每15分钟巡检",
		IntervalMinutes: 15,
		Prompt:          "检查 CI 状态",
	}, now)
	if err != nil {
		t.Fatalf("SaveSchedule: %v", err)
	}

	wake, err := st.RegisterWakeup(context.Background(), RegisterWakeupInput{
		SessionID:    "sess_swe",
		EventKind:    "process_exit",
		TargetID:     "bg_42",
		Minutes:      30,
		Note:         "查看编译产物并汇总",
		OriginPrompt: "编译全量镜像",
	}, now)
	if err != nil || wake.WakeupID == "" {
		t.Fatalf("RegisterWakeup: %+v (err=%v)", wake, err)
	}
	if !st.HasActiveProcessWakeupForRunner(context.Background(), "vm-user-alice") {
		t.Fatalf("expected runner to report active process_exit wakeup for sleep exemption")
	}

	// Advance clock 31 minutes -> both schedule (missed multiple ticks -> fires ONCE!) and wakeup fire
	var triggered []string
	n := st.DispatchDue(context.Background(), now.Add(31*time.Minute), func(_ context.Context, sessionID, _ string, prompt string) error {
		triggered = append(triggered, sessionID+"::"+prompt)
		return nil
	})
	if n != 2 || len(triggered) != 2 {
		t.Fatalf("expected 2 due triggers (1 schedule + 1 wakeup), got %d (%+v)", n, triggered)
	}
	if st.HasActiveProcessWakeupForRunner(context.Background(), "vm-user-alice") {
		t.Fatalf("expected fired wakeup to clear runner sleep exemption")
	}
	_ = sched
}
