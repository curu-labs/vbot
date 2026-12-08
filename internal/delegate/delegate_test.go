package delegate

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/tenant"
	_ "modernc.org/sqlite"
)

func TestStore_DepthLimit_AndTransitiveDeadlockCycleDetection(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	st, err := NewStore(db, false)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	caller := tenant.Principal{OrgID: "acme", UserID: "u1"}

	botA := bot.Bot{BotID: "bot_a", Name: "Chief"}
	botB := bot.Bot{BotID: "bot_b", Name: "SWE"}
	botC := bot.Bot{BotID: "bot_c", Name: "Reviewer"}
	botD := bot.Bot{BotID: "bot_d", Name: "Sentinel"}

	// Depth 1: A -> B
	ch1, err := st.ValidateAndPrepare(ctx, caller, "turn_root", botA.BotID, botA.Name, botB, KindSendMessage)
	if err != nil || ch1.Depth != 1 {
		t.Fatalf("expected depth 1, got %+v (%v)", ch1, err)
	}
	_, _ = st.RecordDelegation(ctx, caller, "turn_root", "turn_b", botA.BotID, botB.BotID, KindSendMessage, ch1)

	// Depth 2: B -> C
	ch2, err := st.ValidateAndPrepare(ctx, caller, "turn_b", botB.BotID, botB.Name, botC, KindSendMessage)
	if err != nil || ch2.Depth != 2 {
		t.Fatalf("expected depth 2, got %+v (%v)", ch2, err)
	}
	_, _ = st.RecordDelegation(ctx, caller, "turn_b", "turn_c", botB.BotID, botC.BotID, KindSendMessage, ch2)

	// Transitive Cycle Check: C -> A MUST fail (`A` is waiting on `B`, `B` is waiting on `C`!)
	if _, err := st.ValidateAndPrepare(ctx, caller, "turn_c", botC.BotID, botC.Name, botA, KindSendMessage); !errors.Is(err, ErrDelegationCycle) {
		t.Fatalf("expected ErrDelegationCycle on C -> A transitive deadlock, got %v", err)
	}

	// Depth 3: C -> D succeeds
	ch3, err := st.ValidateAndPrepare(ctx, caller, "turn_c", botC.BotID, botC.Name, botD, KindSendMessage)
	if err != nil || ch3.Depth != 3 {
		t.Fatalf("expected depth 3, got %+v (%v)", ch3, err)
	}
	_, _ = st.RecordDelegation(ctx, caller, "turn_c", "turn_d", botC.BotID, botD.BotID, KindSendMessage, ch3)

	// Depth 4: D -> any other bot MUST fail (`MaxDelegationDepth == 3`)
	botE := bot.Bot{BotID: "bot_e", Name: "Extra"}
	if _, err := st.ValidateAndPrepare(ctx, caller, "turn_d", botD.BotID, botD.Name, botE, KindSendMessage); !errors.Is(err, ErrMaxDepthExceeded) {
		t.Fatalf("expected ErrMaxDepthExceeded at depth > 3, got %v", err)
	}
}
