package delegate

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

const (
	MaxDelegationDepth = 3

	KindSendMessage = "send_message"
	KindHandoff     = "handoff"

	StatusWaiting   = "waiting"
	StatusHandedOff = "handed_off"
	StatusCompleted = "completed"
	StatusFailed    = "failed"
)

var (
	ErrSelfDelegation   = errors.New("cannot delegate a task to yourself")
	ErrMaxDepthExceeded = fmt.Errorf("delegation depth limit (%d) reached; complete this task directly", MaxDelegationDepth)
	ErrDelegationCycle  = errors.New("delegation cycle or mutual-wait deadlock detected")
)

type ChainContext struct {
	Depth int      `json:"depth"`
	Path  []string `json:"path"` // ordered BotIDs from root initiator
}

type DelegationRecord struct {
	DelegationID string   `json:"delegation_id"`
	OrgID        string   `json:"org_id"`
	UserID       string   `json:"user_id"`
	ParentTurnID string   `json:"parent_turn_id"`
	ChildTurnID  string   `json:"child_turn_id"`
	HandedToTurn string   `json:"handed_to_turn,omitempty"`
	FromBotID    string   `json:"from_bot_id"`
	ToBotID      string   `json:"to_bot_id"`
	Kind         string   `json:"kind"`
	Depth        int      `json:"depth"`
	Chain        []string `json:"chain"`
	Status       string   `json:"status"`
	CreatedAtMs  int64    `json:"created_at_ms"`
	UpdatedAtMs  int64    `json:"updated_at_ms"`
}

// Store persists cross-Bot delegation chains and active `send_message` wait edges in SQL
// so stateless multi-pod `bot-controld` workers enforce depth caps (`<= 3`) and mutual-wait
// deadlock prevention without relying on single-process memory.
type Store struct {
	db       *sql.DB
	postgres bool
}

func NewStore(db *sql.DB, postgres bool) (*Store, error) {
	if db == nil {
		return nil, errors.New("delegate store requires non-nil *sql.DB")
	}
	s := &Store{db: db, postgres: postgres}
	if err := s.migrate(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *Store) rebind(query string) string {
	if !s.postgres {
		return query
	}
	var b strings.Builder
	b.Grow(len(query) + 16)
	idx := 1
	for i := 0; i < len(query); i++ {
		if query[i] == '?' {
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(idx))
			idx++
		} else {
			b.WriteByte(query[i])
		}
	}
	return b.String()
}

func (s *Store) migrate() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS bot_delegations (
			delegation_id TEXT PRIMARY KEY,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			parent_turn_id TEXT NOT NULL,
			child_turn_id TEXT NOT NULL,
			handed_to_turn TEXT NOT NULL DEFAULT '',
			from_bot_id TEXT NOT NULL,
			to_bot_id TEXT NOT NULL,
			kind TEXT NOT NULL,
			depth INTEGER NOT NULL DEFAULT 1,
			chain_json TEXT NOT NULL DEFAULT '[]',
			status TEXT NOT NULL DEFAULT 'waiting',
			created_at_ms BIGINT NOT NULL,
			updated_at_ms BIGINT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_bot_deleg_child_turn ON bot_delegations(child_turn_id)`,
		`CREATE INDEX IF NOT EXISTS idx_bot_deleg_parent_turn ON bot_delegations(parent_turn_id)`,
		`CREATE INDEX IF NOT EXISTS idx_bot_deleg_waiting ON bot_delegations(org_id, user_id, status)`,
		`CREATE TABLE IF NOT EXISTS bot_delegation_gates (
			delegation_id TEXT PRIMARY KEY,
			parent_session_id TEXT NOT NULL,
			gate_id TEXT NOT NULL,
			target_bot_name TEXT NOT NULL
		)`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.Exec(stmt); err != nil {
			return fmt.Errorf("migrate bot_delegations: %w", err)
		}
	}
	return nil
}

// ResolveTargetBot resolves a colleague Bot by `bot_id`, exact `name`, case-insensitive `name`,
// or `role` (`swe`, `pr_review`, `oncall`, `chief`) strictly within `(caller.OrgID, caller.UserID)`.
func ResolveTargetBot(ctx context.Context, bots *bot.SQLStore, caller tenant.Principal, selfBotID, targetRef string) (bot.Bot, error) {
	ref := strings.TrimSpace(targetRef)
	if ref == "" {
		return bot.Bot{}, errors.New("target bot name or ID is required")
	}
	list, err := bots.ListBots(ctx, caller)
	if err != nil {
		return bot.Bot{}, err
	}
	for _, b := range list {
		if b.BotID == ref {
			if b.BotID == selfBotID {
				return bot.Bot{}, ErrSelfDelegation
			}
			return b, nil
		}
	}
	for _, b := range list {
		if b.Name == ref {
			if b.BotID == selfBotID {
				return bot.Bot{}, ErrSelfDelegation
			}
			return b, nil
		}
	}
	for _, b := range list {
		if strings.EqualFold(b.Name, ref) || strings.EqualFold(b.Role, ref) {
			if b.BotID == selfBotID {
				return bot.Bot{}, ErrSelfDelegation
			}
			return b, nil
		}
	}
	return bot.Bot{}, fmt.Errorf("colleague Bot %q not found in your roster", ref)
}

// ChainForTurn looks up the incoming delegation chain that spawned `turnID` (if any).
func (s *Store) ChainForTurn(ctx context.Context, turnID string) ChainContext {
	if s == nil || turnID == "" {
		return ChainContext{}
	}
	var depth int
	var rawChain string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT depth, chain_json FROM bot_delegations WHERE child_turn_id = ? ORDER BY created_at_ms DESC LIMIT 1`),
		turnID,
	).Scan(&depth, &rawChain)
	if err != nil {
		return ChainContext{}
	}
	var path []string
	_ = json.Unmarshal([]byte(rawChain), &path)
	return ChainContext{Depth: depth, Path: path}
}

// HasWaitPath checks SQL for any active `waiting` `send_message` chain from `startBotID` to `goalBotID`
// across all pods, preventing `A -> B -> A` or `A -> B -> C -> A` mutual-wait deadlocks.
func (s *Store) HasWaitPath(ctx context.Context, caller tenant.Principal, startBotID, goalBotID string) (bool, error) {
	rows, err := s.db.QueryContext(
		ctx,
		s.rebind(`SELECT from_bot_id, to_bot_id FROM bot_delegations WHERE org_id = ? AND user_id = ? AND kind = ? AND status = ?`),
		caller.OrgID, caller.UserID, KindSendMessage, StatusWaiting,
	)
	if err != nil {
		return false, err
	}
	defer rows.Close()

	edges := make(map[string][]string)
	for rows.Next() {
		var fromID, toID string
		if err := rows.Scan(&fromID, &toID); err == nil {
			edges[fromID] = append(edges[fromID], toID)
		}
	}

	visited := map[string]bool{startBotID: true}
	queue := []string{startBotID}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if cur == goalBotID {
			return true, nil
		}
		for _, nxt := range edges[cur] {
			if !visited[nxt] {
				visited[nxt] = true
				queue = append(queue, nxt)
			}
		}
	}
	return false, nil
}

// ValidateAndPrepare checks depth (`<= 3`), ancestor chain cycles, and live SQL mutual-wait edges.
func (s *Store) ValidateAndPrepare(
	ctx context.Context,
	caller tenant.Principal,
	currentTurnID, fromBotID, fromBotName string,
	target bot.Bot,
	kind string,
) (ChainContext, error) {
	if fromBotID == target.BotID {
		return ChainContext{}, ErrSelfDelegation
	}
	cur := s.ChainForTurn(ctx, currentTurnID)
	if cur.Depth >= MaxDelegationDepth {
		return ChainContext{}, ErrMaxDepthExceeded
	}
	for _, id := range cur.Path {
		if id == target.BotID {
			if len(cur.Path) > 0 && cur.Path[len(cur.Path)-1] == target.BotID {
				return ChainContext{}, fmt.Errorf("%w: %s is already waiting for your reply; answer directly in text instead of calling %s back", ErrDelegationCycle, target.Name, kind)
			}
			return ChainContext{}, fmt.Errorf("%w: %s already appeared earlier in this delegation chain", ErrDelegationCycle, target.Name)
		}
	}
	if kind == KindSendMessage {
		if waits, err := s.HasWaitPath(ctx, caller, target.BotID, fromBotID); err == nil && waits {
			return ChainContext{}, fmt.Errorf("%w: %s is currently waiting on %s; mutual send_message would deadlock", ErrDelegationCycle, target.Name, fromBotName)
		}
	}
	nextPath := make([]string, 0, len(cur.Path)+1)
	nextPath = append(nextPath, cur.Path...)
	nextPath = append(nextPath, fromBotID)
	return ChainContext{
		Depth: cur.Depth + 1,
		Path:  nextPath,
	}, nil
}

func (s *Store) RecordDelegation(
	ctx context.Context,
	caller tenant.Principal,
	parentTurnID, childTurnID, fromBotID, toBotID, kind string,
	next ChainContext,
) (DelegationRecord, error) {
	nowMs := time.Now().UnixMilli()
	chainBytes, _ := json.Marshal(next.Path)
	status := StatusWaiting
	if kind == KindHandoff {
		status = StatusHandedOff
	}
	rec := DelegationRecord{
		DelegationID: "del_" + strings.ReplaceAll(uuid.NewString()[:12], "-", ""),
		OrgID:        caller.OrgID,
		UserID:       caller.UserID,
		ParentTurnID: parentTurnID,
		ChildTurnID:  childTurnID,
		FromBotID:    fromBotID,
		ToBotID:      toBotID,
		Kind:         kind,
		Depth:        next.Depth,
		Chain:        next.Path,
		Status:       status,
		CreatedAtMs:  nowMs,
		UpdatedAtMs:  nowMs,
	}
	_, err := s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_delegations (delegation_id, org_id, user_id, parent_turn_id, child_turn_id, handed_to_turn, from_bot_id, to_bot_id, kind, depth, chain_json, status, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`),
		rec.DelegationID, rec.OrgID, rec.UserID, rec.ParentTurnID, rec.ChildTurnID,
		rec.FromBotID, rec.ToBotID, rec.Kind, rec.Depth, string(chainBytes), rec.Status,
		rec.CreatedAtMs, rec.UpdatedAtMs,
	)
	if err != nil {
		return DelegationRecord{}, err
	}
	// If `parentTurnID` was itself a `send_message` target and just handed off to `childTurnID`,
	// record `handed_to_turn` so the upstream waiter seamlessly follows the handoff chain!
	if kind == KindHandoff && parentTurnID != "" {
		_, _ = s.db.ExecContext(
			ctx,
			s.rebind(`UPDATE bot_delegations SET handed_to_turn = ?, updated_at_ms = ? WHERE child_turn_id = ?`),
			childTurnID, nowMs, parentTurnID,
		)
	}
	return rec, nil
}

func (s *Store) CompleteDelegation(ctx context.Context, delegationID, status string) {
	if s == nil || delegationID == "" {
		return
	}
	_, _ = s.db.ExecContext(
		ctx,
		s.rebind(`UPDATE bot_delegations SET status = ?, updated_at_ms = ? WHERE delegation_id = ?`),
		status, time.Now().UnixMilli(), delegationID,
	)
}

// FailWaitingByParentTurn clears any active `waiting` edge initiated by `parentTurnID`
// when that parent turn is cancelled or its checkpoint expires, preventing stale deadlock edges.
func (s *Store) FailWaitingByParentTurn(ctx context.Context, parentTurnID string) {
	if s == nil || parentTurnID == "" {
		return
	}
	_, _ = s.db.ExecContext(
		ctx,
		s.rebind(`UPDATE bot_delegations SET status = ?, updated_at_ms = ? WHERE parent_turn_id = ? AND status = ?`),
		StatusFailed, time.Now().UnixMilli(), parentTurnID, StatusWaiting,
	)
}

func (s *Store) LookupHandedToTurn(ctx context.Context, turnID string) string {
	if s == nil || turnID == "" {
		return ""
	}
	var handed string
	_ = s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT handed_to_turn FROM bot_delegations WHERE child_turn_id = ? AND handed_to_turn <> '' ORDER BY updated_at_ms DESC LIMIT 1`),
		turnID,
	).Scan(&handed)
	return handed
}

type WaitingGateBinding struct {
	DelegationID    string
	ParentSessionID string
	GateID          string
	TargetBotName   string
	TerminalTurnID  string
	TerminalBotID   string
}

func (s *Store) BindCheckpointGate(ctx context.Context, delegationID, parentSessionID, gateID, targetBotName string) error {
	if s == nil || delegationID == "" || gateID == "" {
		return nil
	}
	_, err := s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_delegation_gates (delegation_id, parent_session_id, gate_id, target_bot_name)
			VALUES (?, ?, ?, ?)
			ON CONFLICT (delegation_id) DO UPDATE SET gate_id = EXCLUDED.gate_id`),
		delegationID, parentSessionID, gateID, targetBotName,
	)
	return err
}

// FindWaitingGatesForTerminalBot returns all active `send_message` checkpoint bindings whose
// terminal turn (following any `handed_to_turn` chain) belongs to `botID` and has NOT handed off further.
func (s *Store) FindWaitingGatesForTerminalBot(ctx context.Context, botID string) ([]WaitingGateBinding, error) {
	if s == nil || botID == "" {
		return nil, nil
	}
	rows, err := s.db.QueryContext(
		ctx,
		s.rebind(`SELECT d.delegation_id, d.child_turn_id, d.to_bot_id, g.parent_session_id, g.gate_id, g.target_bot_name
			FROM bot_delegations d
			JOIN bot_delegation_gates g ON d.delegation_id = g.delegation_id
			WHERE d.kind = ? AND d.status = ?`),
		KindSendMessage, StatusWaiting,
	)
	if err != nil {
		return nil, err
	}
	type rawWaiter struct {
		delegID       string
		childTurnID   string
		toBotID       string
		parentSession string
		gateID        string
		targetBotName string
	}
	var list []rawWaiter
	for rows.Next() {
		var w rawWaiter
		if err := rows.Scan(&w.delegID, &w.childTurnID, &w.toBotID, &w.parentSession, &w.gateID, &w.targetBotName); err == nil {
			list = append(list, w)
		}
	}
	rows.Close()

	var matched []WaitingGateBinding
	for _, w := range list {
		curTurn := w.childTurnID
		curBot := w.toBotID
		// Follow transitive `handoff` links (`A -send_message-> B -handoff-> C`) up to MaxDelegationDepth+2 hops
		for hop := 0; hop < MaxDelegationDepth+2; hop++ {
			nextTurn := s.LookupHandedToTurn(ctx, curTurn)
			if nextTurn == "" {
				break
			}
			var nextBot string
			_ = s.db.QueryRowContext(
				ctx,
				s.rebind(`SELECT to_bot_id FROM bot_delegations WHERE child_turn_id = ? LIMIT 1`),
				nextTurn,
			).Scan(&nextBot)
			if nextBot == "" {
				break
			}
			curTurn = nextTurn
			curBot = nextBot
		}
		if curBot == botID {
			matched = append(matched, WaitingGateBinding{
				DelegationID:    w.delegID,
				ParentSessionID: w.parentSession,
				GateID:          w.gateID,
				TargetBotName:   w.targetBotName,
				TerminalTurnID:  curTurn,
				TerminalBotID:   curBot,
			})
		}
	}
	return matched, nil
}
