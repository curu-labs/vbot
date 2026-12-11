package sandboxprovider_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/curu-labs/vbot-controld/internal/tenant"
	sandboxprovider "github.com/curu-labs/vbot-controld/sandbox-provider"
	"github.com/curu-labs/vbot-controld/sandbox-provider/local"
	_ "modernc.org/sqlite"
)

func TestPersistentUserMachine_HibernateWakeAndActivityExemption(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()

	baseDir := t.TempDir()
	driver := local.NewDriver("", baseDir)
	mgr := sandboxprovider.NewManager(driver, tenant.NewAuthenticator("secret"), nil, sandboxprovider.ManagerConfig{
		IdleTTL: 5 * time.Minute,
	})
	mgr.AttachSQLStore(db, false)

	alice := tenant.Principal{OrgID: "org_acme", UserID: "alice"}

	// 1. EnsureUserMachine creates Alice's deterministic persistent Machine
	m1, err := mgr.EnsureUserMachine(context.Background(), alice)
	if err != nil {
		t.Fatalf("EnsureUserMachine: %v", err)
	}
	if !m1.Persistent || m1.Status != sandboxprovider.StatusReady {
		t.Fatalf("expected ready persistent machine, got %+v", m1)
	}

	// Write a marker file inside Alice's persistent `/workspace`
	markerPath := filepath.Join(m1.WorkspaceDir, "yesterday_notes.md")
	if err := os.WriteFile(markerPath, []byte("keep-across-sleep"), 0o644); err != nil {
		t.Fatalf("write marker: %v", err)
	}

	// 2. When ActivityGuard reports active `process_exit` wakeup, ReapExpired MUST NOT hibernate
	exempt := true
	mgr.SetActivityGuard(func(_ context.Context, sandboxID string) bool {
		return exempt && sandboxID == m1.SandboxID
	})
	reaped := mgr.ReapExpired(context.Background(), time.Now().Add(10*time.Minute))
	if reaped != 0 {
		t.Fatalf("expected 0 hibernated while exempted by ActivityGuard, got %d", reaped)
	}

	// 3. Once wakeup finishes (`exempt = false`), ReapExpired hibernates (`stopped`) WITHOUT deleting files!
	exempt = false
	reaped = mgr.ReapExpired(context.Background(), time.Now().Add(20*time.Minute))
	if reaped != 1 {
		t.Fatalf("expected 1 machine hibernated, got %d", reaped)
	}
	list := mgr.ListForUser(alice)
	if len(list) != 1 || list[0].Status != sandboxprovider.StatusStopped {
		t.Fatalf("expected machine in stopped state, got %+v", list)
	}
	if raw, err := os.ReadFile(markerPath); err != nil || string(raw) != "keep-across-sleep" {
		t.Fatalf("persistent workspace file lost during hibernation! err=%v", err)
	}

	// 4. WakeIfStopped (or EnsureUserMachine) wakes the exact same Machine with files intact
	woken, didWake, err := mgr.WakeIfStopped(context.Background(), m1.SandboxID)
	if err != nil || !didWake || woken.Status != sandboxprovider.StatusReady || woken.SandboxID != m1.SandboxID {
		t.Fatalf("WakeIfStopped failed: woken=%+v didWake=%v err=%v", woken, didWake, err)
	}
	if raw, err := os.ReadFile(markerPath); err != nil || string(raw) != "keep-across-sleep" {
		t.Fatalf("persistent workspace file lost after wakeup! err=%v", err)
	}
}
