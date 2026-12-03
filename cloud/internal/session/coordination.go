package session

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
	"github.com/weank1984/VBot/cloud/internal/protocol"
	"github.com/weank1984/VBot/cloud/internal/queue"
	"github.com/weank1984/VBot/cloud/internal/tenant"
)

var ErrTurnNotActive = errors.New("turn is no longer active")

const rewindLeaseMaxAgeMs = 2 * 60 * 1000

func turnBusy(status TurnStatus) bool {
	return status == TurnRunning || status == TurnAwaitingApproval || status == TurnAwaitingQuestion
}

func rewindLeaseExpired(turnID string, nowMs int64) bool {
	if !strings.HasPrefix(turnID, "rewind_") {
		return false
	}
	rest := strings.TrimPrefix(turnID, "rewind_")
	sep := strings.IndexByte(rest, '_')
	if sep <= 0 {
		return false
	}
	startedMs, err := strconv.ParseInt(rest[:sep], 10, 64)
	if err != nil {
		return false
	}
	return nowMs-startedMs > rewindLeaseMaxAgeMs
}

// A write lock on the session row serializes submit, suspend, resume and cancel
// on PostgreSQL as well as SQLite. No process-local mutex can guard these across pods.
func (s *SQLStore) lockTurn(ctx context.Context, tx *sql.Tx, sessionID string) (string, TurnStatus, error) {
	res, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET active_turn_id = active_turn_id WHERE session_id = ?`), sessionID)
	if err != nil {
		return "", "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", "", ErrSessionNotFound
	}
	var turnID string
	var status TurnStatus
	err = tx.QueryRowContext(ctx, s.rebind(`SELECT active_turn_id, turn_status FROM sessions WHERE session_id = ?`), sessionID).Scan(&turnID, &status)
	return turnID, status, err
}

func (s *SQLStore) QueueIfBusy(ctx context.Context, sessionID string, item queue.QueuedItem) (string, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()
	turnID, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return "", false, err
	}
	if status == TurnRewinding {
		if !rewindLeaseExpired(turnID, time.Now().UnixMilli()) {
			return "", false, ErrTurnNotActive
		}
		if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET turn_status = 'idle', active_turn_id = '' WHERE session_id = ?`), sessionID); err != nil {
			return "", false, err
		}
		return "", false, tx.Commit()
	}
	if !turnBusy(status) {
		return "", false, nil
	}
	if item.UUID == "" {
		item.UUID = uuid.NewString()
	}
	if item.Priority == "" {
		item.Priority = protocol.PriorityNext
	}
	_, err = tx.ExecContext(ctx, s.rebind(`INSERT INTO pending_messages (message_id, session_id, prompt, priority) VALUES (?, ?, ?, ?)`), item.UUID, sessionID, item.Prompt, string(item.Priority))
	if err != nil {
		return "", false, err
	}
	return turnID, true, tx.Commit()
}

func (s *SQLStore) TryStartTurn(ctx context.Context, sessionID, turnID string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rebind(`UPDATE sessions SET active_turn_id = ?, turn_status = 'running' WHERE session_id = ? AND turn_status NOT IN ('running', 'awaiting_approval', 'awaiting_question', 'rewinding')`), turnID, sessionID)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

// RequestCancel keeps a running turn owned until its worker acknowledges cancellation.
// It must not make a live side-effecting turn appear idle to a different pod.
func (s *SQLStore) RequestCancel(ctx context.Context, sessionID string) (string, bool, []string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", false, nil, err
	}
	defer tx.Rollback()
	turnID, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return "", false, nil, err
	}
	if !turnBusy(status) {
		return turnID, false, nil, nil
	}
	_, err = tx.ExecContext(ctx, s.rebind(`INSERT INTO turn_cancellations (session_id, turn_id) VALUES (?, ?) ON CONFLICT (session_id, turn_id) DO NOTHING`), sessionID, turnID)
	if err != nil {
		return "", false, nil, err
	}
	if status != TurnRunning {
		if _, err = tx.ExecContext(ctx, s.rebind(`DELETE FROM turn_checkpoints WHERE session_id = ? AND turn_id = ?`), sessionID, turnID); err != nil {
			return "", false, nil, err
		}
		if _, err = tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET turn_status = 'cancelled' WHERE session_id = ? AND active_turn_id = ?`), sessionID, turnID); err != nil {
			return "", false, nil, err
		}
	}
	// Return exactly the removed IDs so a delayed cancellation event cannot
	// erase messages submitted after this transaction committed.
	rows, err := tx.QueryContext(ctx, s.rebind(`SELECT message_id FROM pending_messages WHERE session_id = ?`), sessionID)
	if err != nil {
		return "", false, nil, err
	}
	var removed []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return "", false, nil, err
		}
		removed = append(removed, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return "", false, nil, err
	}
	// A user's stop must not immediately launch queued work in the background.
	if _, err = tx.ExecContext(ctx, s.rebind(`DELETE FROM pending_messages WHERE session_id = ?`), sessionID); err != nil {
		return "", false, nil, err
	}
	return turnID, true, removed, tx.Commit()
}

func (s *SQLStore) TurnCancelled(ctx context.Context, sessionID, turnID string) (bool, error) {
	var active string
	var cancelled bool
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT active_turn_id, EXISTS(SELECT 1 FROM turn_cancellations WHERE session_id = ? AND turn_id = ?) FROM sessions WHERE session_id = ?`), sessionID, turnID, sessionID).Scan(&active, &cancelled)
	if err != nil {
		return true, err
	}
	return active != turnID || cancelled, nil
}

func (s *SQLStore) FinishTurn(ctx context.Context, sessionID, turnID string, status TurnStatus) (TurnStatus, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return status, false, err
	}
	defer tx.Rollback()
	active, current, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return status, false, err
	}
	if active != turnID || current != TurnRunning {
		return current, false, nil
	}
	var cancelled bool
	if err = tx.QueryRowContext(ctx, s.rebind(`SELECT EXISTS(SELECT 1 FROM turn_cancellations WHERE session_id = ? AND turn_id = ?)`), sessionID, turnID).Scan(&cancelled); err != nil {
		return status, false, err
	}
	if cancelled {
		status = TurnCancelled
	}
	if _, err = tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET turn_status = ? WHERE session_id = ? AND active_turn_id = ?`), string(status), sessionID, turnID); err != nil {
		return status, false, err
	}
	return status, true, tx.Commit()
}

func (s *SQLStore) takeQueued(ctx context.Context, tx *sql.Tx, sessionID string, steering bool) ([]queue.QueuedItem, error) {
	query := `SELECT message_id, prompt, priority FROM pending_messages WHERE session_id = ?`
	if steering {
		query += ` AND priority <> 'later'`
	}
	query += ` ORDER BY CASE priority WHEN 'now' THEN 0 WHEN 'later' THEN 2 ELSE 1 END, seq_order`
	if !steering {
		query += ` LIMIT 1`
	}
	rows, err := tx.QueryContext(ctx, s.rebind(query), sessionID)
	if err != nil {
		return nil, err
	}
	var items []queue.QueuedItem
	for rows.Next() {
		var item queue.QueuedItem
		if err = rows.Scan(&item.UUID, &item.Prompt, &item.Priority); err != nil {
			rows.Close()
			return nil, err
		}
		items = append(items, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		if _, err = tx.ExecContext(ctx, s.rebind(`DELETE FROM pending_messages WHERE message_id = ?`), item.UUID); err != nil {
			return nil, err
		}
	}
	return items, nil
}

func (s *SQLStore) TakeSteering(ctx context.Context, sessionID, turnID string) ([]queue.QueuedItem, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	active, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return nil, err
	}
	if active != turnID || status != TurnRunning {
		return nil, ErrTurnNotActive
	}
	var cancelled bool
	if err = tx.QueryRowContext(ctx, s.rebind(`SELECT EXISTS(SELECT 1 FROM turn_cancellations WHERE session_id = ? AND turn_id = ?)`), sessionID, turnID).Scan(&cancelled); err != nil {
		return nil, err
	}
	if cancelled {
		return nil, context.Canceled
	}
	items, err := s.takeQueued(ctx, tx, sessionID, true)
	if err != nil {
		return nil, err
	}
	return items, tx.Commit()
}

func (s *SQLStore) StartQueuedTurn(ctx context.Context, sessionID, turnID string) (queue.QueuedItem, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return queue.QueuedItem{}, false, err
	}
	defer tx.Rollback()
	_, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return queue.QueuedItem{}, false, err
	}
	if turnBusy(status) || status == TurnRewinding {
		return queue.QueuedItem{}, false, nil
	}
	items, err := s.takeQueued(ctx, tx, sessionID, false)
	if err != nil {
		return queue.QueuedItem{}, false, err
	}
	if len(items) == 0 {
		return queue.QueuedItem{}, false, nil
	}
	if _, err = tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET active_turn_id = ?, turn_status = 'running' WHERE session_id = ?`), turnID, sessionID); err != nil {
		return queue.QueuedItem{}, false, err
	}
	return items[0], true, tx.Commit()
}

// Checkpoint is a non-destructive preflight; ClaimCheckpoint repeats all checks
// under the session lock after the caller obtains its execution quota.
func (s *SQLStore) Checkpoint(ctx context.Context, gateID string) (TurnCheckpoint, error) {
	var raw string
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT payload_json FROM turn_checkpoints WHERE gate_id = ?`), gateID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return TurnCheckpoint{}, ErrCheckpointNotFound
	}
	if err != nil {
		return TurnCheckpoint{}, err
	}
	var cp TurnCheckpoint
	if err = json.Unmarshal([]byte(raw), &cp); err != nil {
		return cp, err
	}
	caller := tenant.FromContext(ctx)
	if caller.OrgID != cp.OrgID || caller.UserID != cp.UserID {
		return TurnCheckpoint{}, tenant.ErrForbidden
	}
	meta, err := s.GetSession(ctx, cp.SessionID)
	if err != nil {
		return TurnCheckpoint{}, err
	}
	if meta.ActiveTurnID != cp.TurnID || (meta.TurnStatus != TurnAwaitingApproval && meta.TurnStatus != TurnAwaitingQuestion) {
		return TurnCheckpoint{}, ErrTurnNotActive
	}
	return cp, nil
}

// ActiveCheckpoint returns the currently parked approval/question gate for `sessionID` (if any).
func (s *SQLStore) ActiveCheckpoint(ctx context.Context, sessionID string) (*TurnCheckpoint, error) {
	meta, err := s.GetSession(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	if meta.ActiveTurnID == "" || (meta.TurnStatus != TurnAwaitingApproval && meta.TurnStatus != TurnAwaitingQuestion) {
		return nil, nil
	}
	var raw string
	err = s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT payload_json FROM turn_checkpoints WHERE session_id = ? AND turn_id = ? ORDER BY created_at_ms DESC LIMIT 1`),
		sessionID,
		meta.ActiveTurnID,
	).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var cp TurnCheckpoint
	if err := json.Unmarshal([]byte(raw), &cp); err != nil {
		return nil, err
	}
	return &cp, nil
}

// ListQueuedMessages returns queued prompts in exact delivery order without consuming them.
func (s *SQLStore) ListQueuedMessages(ctx context.Context, sessionID string) ([]queue.QueuedItem, error) {
	rows, err := s.db.QueryContext(
		ctx,
		s.rebind(`SELECT message_id, prompt, priority FROM pending_messages WHERE session_id = ? ORDER BY CASE priority WHEN 'now' THEN 0 WHEN 'later' THEN 2 ELSE 1 END, seq_order`),
		sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var items []queue.QueuedItem
	for rows.Next() {
		var item queue.QueuedItem
		if err := rows.Scan(&item.UUID, &item.Prompt, &item.Priority); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// EnsureTurnIdle verifies under the session row lock that no turn is currently running, suspended, or rewinding.
func (s *SQLStore) EnsureTurnIdle(ctx context.Context, sessionID string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	active, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return err
	}
	if turnBusy(status) || (status == TurnRewinding && !rewindLeaseExpired(active, time.Now().UnixMilli())) {
		return ErrTurnNotActive
	}
	return tx.Commit()
}

// BeginRewind acquires an exclusive cross-pod `rewinding` lease on `sessionID` and pre-validates
// `toEntryID` BEFORE any workspace files are mutated on the Runner, preventing `turn.submit` from
// starting a concurrent turn between workspace rewind and transcript rewind.
func (s *SQLStore) BeginRewind(ctx context.Context, sessionID, toEntryID string, rewindConversation bool) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback() }()

	active, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return "", err
	}
	nowMs := time.Now().UnixMilli()
	if turnBusy(status) || (status == TurnRewinding && !rewindLeaseExpired(active, nowMs)) {
		return "", ErrTurnNotActive
	}
	if rewindConversation && toEntryID != "" {
		var exists int
		err := tx.QueryRowContext(ctx, s.rebind(`SELECT 1 FROM entries WHERE id = ? AND session_id = ?`), toEntryID, sessionID).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrEntryNotFound
		}
		if err != nil {
			return "", err
		}
	}

	rewindID := fmt.Sprintf("rewind_%d_%s", nowMs, uuid.NewString()[:8])
	if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET active_turn_id = ?, turn_status = 'rewinding' WHERE session_id = ?`), rewindID, sessionID); err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return rewindID, nil
}

func (s *SQLStore) CompleteRewind(ctx context.Context, sessionID, rewindID, toEntryID string, rewindConversation bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	active, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return err
	}
	if status != TurnRewinding || active != rewindID {
		return ErrTurnNotActive
	}
	if rewindConversation {
		if toEntryID != "" {
			var exists int
			err := tx.QueryRowContext(ctx, s.rebind(`SELECT 1 FROM entries WHERE id = ? AND session_id = ?`), toEntryID, sessionID).Scan(&exists)
			if errors.Is(err, sql.ErrNoRows) {
				return ErrEntryNotFound
			}
			if err != nil {
				return err
			}
		}
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM turn_checkpoints WHERE session_id = ?`), sessionID)
		_, _ = tx.ExecContext(ctx, s.rebind(`DELETE FROM pending_messages WHERE session_id = ?`), sessionID)
		if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET active_leaf_id = ?, turn_status = 'idle', active_turn_id = '' WHERE session_id = ? AND active_turn_id = ?`), toEntryID, sessionID, rewindID); err != nil {
			return err
		}
	} else {
		if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET turn_status = 'idle', active_turn_id = '' WHERE session_id = ? AND active_turn_id = ?`), sessionID, rewindID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *SQLStore) AbortRewind(ctx context.Context, sessionID, rewindID string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	active, status, err := s.lockTurn(ctx, tx, sessionID)
	if err != nil {
		return err
	}
	if status != TurnRewinding || active != rewindID {
		return nil
	}
	if _, err := tx.ExecContext(ctx, s.rebind(`UPDATE sessions SET turn_status = 'idle', active_turn_id = '' WHERE session_id = ? AND active_turn_id = ?`), sessionID, rewindID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *SQLStore) RemoveQueuedMessage(ctx context.Context, sessionID, messageID string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rebind(`DELETE FROM pending_messages WHERE session_id = ? AND message_id = ?`), sessionID, messageID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (s *SQLStore) ClearQueuedMessages(ctx context.Context, sessionID string) ([]string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.QueryContext(ctx, s.rebind(`SELECT message_id FROM pending_messages WHERE session_id = ?`), sessionID)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if len(ids) > 0 {
		if _, err := tx.ExecContext(ctx, s.rebind(`DELETE FROM pending_messages WHERE session_id = ?`), sessionID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ids, nil
}

func (s *SQLStore) SteerQueuedMessage(ctx context.Context, sessionID, messageID string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rebind(`UPDATE pending_messages SET priority = 'now' WHERE session_id = ? AND message_id = ?`), sessionID, messageID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

func (s *SQLStore) UpdateQueuedMessage(ctx context.Context, sessionID, messageID, prompt string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rebind(`UPDATE pending_messages SET prompt = ? WHERE session_id = ? AND message_id = ?`), prompt, sessionID, messageID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}
