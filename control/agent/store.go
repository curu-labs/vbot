package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/curu-labs/vbot-controld/control/api"
	"github.com/curu-labs/vbot-controld/control/runner/protocol"
	"github.com/curu-labs/vbot-controld/control/storage/cluster"
	"github.com/google/uuid"
)

// Store persists the runtime: sessions, the model stream, chat messages,
// client events, the inbox, background tasks and pending actions.
type Store struct {
	db       *sql.DB
	postgres bool
	bus      cluster.EventBus
}

// NewStore creates the runtime tables. bus carries client events across pods;
// nil uses an in-memory bus.
func NewStore(db *sql.DB, postgres bool, bus cluster.EventBus) (*Store, error) {
	if bus == nil {
		bus = cluster.NewMemoryEventBus(0)
	}
	s := &Store{db: db, postgres: postgres, bus: bus}
	if err := s.initSchema(); err != nil {
		return nil, err
	}
	return s, nil
}

// DB exposes the underlying connection for business stores sharing it.
func (s *Store) DB() (*sql.DB, bool) { return s.db, s.postgres }

func (s *Store) rebind(q string) string {
	if !s.postgres {
		return q
	}
	var b strings.Builder
	n := 1
	for i := 0; i < len(q); i++ {
		if q[i] == '?' {
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(n))
			n++
			continue
		}
		b.WriteByte(q[i])
	}
	return b.String()
}

func (s *Store) exec(ctx context.Context, q string, args ...any) (sql.Result, error) {
	return s.db.ExecContext(ctx, s.rebind(q), args...)
}

func (s *Store) initSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS agent_sessions (
			session_id TEXT PRIMARY KEY,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			bot_id TEXT NOT NULL DEFAULT '',
			runner_id TEXT NOT NULL DEFAULT '',
			model TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT 'idle',
			active_run_id TEXT NOT NULL DEFAULT '',
			loop_owner TEXT NOT NULL DEFAULT '',
			lease_until_ms BIGINT NOT NULL DEFAULT 0,
			cancel_requested INTEGER NOT NULL DEFAULT 0,
			notes_md TEXT NOT NULL DEFAULT '',
			notes_version BIGINT NOT NULL DEFAULT 0,
			window_start_seq BIGINT NOT NULL DEFAULT 0,
			created_at_ms BIGINT NOT NULL,
			updated_at_ms BIGINT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_sessions_user ON agent_sessions (org_id, user_id)`,
		`CREATE TABLE IF NOT EXISTS agent_entries (
			session_id TEXT NOT NULL,
			seq BIGINT NOT NULL,
			run_id TEXT NOT NULL DEFAULT '',
			role TEXT NOT NULL,
			kind TEXT NOT NULL,
			blocks_json TEXT NOT NULL,
			thinking TEXT NOT NULL DEFAULT '',
			created_at_ms BIGINT NOT NULL,
			PRIMARY KEY (session_id, seq)
		)`,
		`CREATE TABLE IF NOT EXISTS agent_messages (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			direction TEXT NOT NULL,
			peer TEXT NOT NULL,
			peer_name TEXT NOT NULL DEFAULT '',
			text TEXT NOT NULL,
			attachments_json TEXT NOT NULL DEFAULT '',
			created_at_ms BIGINT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_messages_session ON agent_messages (session_id, created_at_ms)`,
		`CREATE TABLE IF NOT EXISTS agent_events (
			session_id TEXT NOT NULL,
			seq BIGINT NOT NULL,
			run_id TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL,
			payload_json TEXT NOT NULL,
			created_at_ms BIGINT NOT NULL,
			PRIMARY KEY (session_id, seq)
		)`,
		`CREATE TABLE IF NOT EXISTS agent_inbox (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			kind TEXT NOT NULL,
			sender TEXT NOT NULL,
			sender_name TEXT NOT NULL DEFAULT '',
			text TEXT NOT NULL,
			data_json TEXT NOT NULL DEFAULT '',
			depth INTEGER NOT NULL DEFAULT 0,
			taint INTEGER NOT NULL DEFAULT 0,
			deliver_at_ms BIGINT NOT NULL,
			dedupe_key TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL,
			created_at_ms BIGINT NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_inbox_due ON agent_inbox (status, deliver_at_ms)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_inbox_session ON agent_inbox (session_id, status)`,
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_inbox_dedupe ON agent_inbox (dedupe_key) WHERE dedupe_key <> ''`,
		`CREATE TABLE IF NOT EXISTS agent_tasks (
			handle TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			kind TEXT NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			remote_id TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL,
			result TEXT NOT NULL DEFAULT '',
			timeout_ms BIGINT NOT NULL DEFAULT 0,
			started_at_ms BIGINT NOT NULL,
			ended_at_ms BIGINT NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_tasks (status)`,
		`CREATE TABLE IF NOT EXISTS agent_actions (
			id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			run_id TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL,
			tool_call_id TEXT NOT NULL DEFAULT '',
			tool_name TEXT NOT NULL,
			args_json TEXT NOT NULL DEFAULT '',
			reason TEXT NOT NULL DEFAULT '',
			preview_json TEXT NOT NULL DEFAULT '',
			tainted INTEGER NOT NULL DEFAULT 0,
			status TEXT NOT NULL,
			created_at_ms BIGINT NOT NULL,
			decided_at_ms BIGINT NOT NULL DEFAULT 0
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_actions_session ON agent_actions (session_id, status)`,
	}
	for _, q := range stmts {
		if _, err := s.db.Exec(q); err != nil {
			return err
		}
	}
	return nil
}

func nowMs() int64 { return time.Now().UnixMilli() }

func newID(prefix string) string { return prefix + strings.ReplaceAll(uuid.NewString(), "-", "")[:20] }

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ── Sessions ────────────────────────────────────────────────────────────────

const sessionCols = `session_id, org_id, user_id, bot_id, runner_id, model, status, active_run_id, notes_md, notes_version, window_start_seq, created_at_ms, updated_at_ms`

func scanSession(row interface{ Scan(...any) error }) (Session, error) {
	var m Session
	err := row.Scan(&m.SessionID, &m.OrgID, &m.UserID, &m.BotID, &m.RunnerID, &m.Model, &m.Status, &m.ActiveRunID, &m.Notes, &m.NotesVersion, &m.WindowStartSeq, &m.CreatedAtMs, &m.UpdatedAtMs)
	if errors.Is(err, sql.ErrNoRows) {
		return Session{}, ErrSessionNotFound
	}
	return m, err
}

// CreateSession inserts a session; SessionID is generated when empty.
func (s *Store) CreateSession(ctx context.Context, m Session) (Session, error) {
	if m.SessionID == "" {
		m.SessionID = uuid.NewString()
	}
	now := nowMs()
	m.Status, m.CreatedAtMs, m.UpdatedAtMs = SessionIdle, now, now
	_, err := s.exec(ctx, `INSERT INTO agent_sessions (session_id, org_id, user_id, bot_id, runner_id, model, status, created_at_ms, updated_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, m.SessionID, m.OrgID, m.UserID, m.BotID, m.RunnerID, m.Model, m.Status, now, now)
	return m, err
}

func (s *Store) GetSession(ctx context.Context, sessionID string) (Session, error) {
	return scanSession(s.db.QueryRowContext(ctx, s.rebind(`SELECT `+sessionCols+` FROM agent_sessions WHERE session_id = ?`), sessionID))
}

// ListSessions lists a user's sessions, most recently updated first.
func (s *Store) ListSessions(ctx context.Context, orgID, userID string, limit int) ([]Session, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	rows, err := s.db.QueryContext(ctx, s.rebind(`SELECT `+sessionCols+` FROM agent_sessions WHERE org_id = ? AND user_id = ?
		ORDER BY updated_at_ms DESC LIMIT `+strconv.Itoa(limit)), orgID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Session
	for rows.Next() {
		m, err := scanSession(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// SetBot binds a session to its bot.
func (s *Store) SetBot(ctx context.Context, sessionID, botID string) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET bot_id = ?, updated_at_ms = ? WHERE session_id = ?`, botID, nowMs(), sessionID)
	return err
}

func (s *Store) SetRunner(ctx context.Context, sessionID, runnerID string) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET runner_id = ?, updated_at_ms = ? WHERE session_id = ?`, runnerID, nowMs(), sessionID)
	return err
}

func (s *Store) SetModel(ctx context.Context, sessionID, model string) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET model = ?, updated_at_ms = ? WHERE session_id = ?`, model, nowMs(), sessionID)
	return err
}

// DeleteSession removes a session and everything it owns.
func (s *Store) DeleteSession(ctx context.Context, sessionID string) error {
	for _, t := range []string{"agent_entries", "agent_messages", "agent_events", "agent_inbox", "agent_tasks", "agent_actions", "agent_sessions"} {
		if _, err := s.exec(ctx, `DELETE FROM `+t+` WHERE session_id = ?`, sessionID); err != nil {
			return err
		}
	}
	return nil
}

// TryAcquire takes the session's loop lease when it is free or expired.
func (s *Store) TryAcquire(ctx context.Context, sessionID, owner string, leaseMs int64) (bool, error) {
	now := nowMs()
	res, err := s.exec(ctx, `UPDATE agent_sessions SET loop_owner = ?, lease_until_ms = ?, cancel_requested = 0
		WHERE session_id = ? AND (loop_owner = '' OR loop_owner = ? OR lease_until_ms < ?)`, owner, now+leaseMs, sessionID, owner, now)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// Renew extends a held lease and reports whether it is still held and whether
// a cancel was requested.
func (s *Store) Renew(ctx context.Context, sessionID, owner string, leaseMs int64) (held, cancel bool, err error) {
	res, err := s.exec(ctx, `UPDATE agent_sessions SET lease_until_ms = ? WHERE session_id = ? AND loop_owner = ?`, nowMs()+leaseMs, sessionID, owner)
	if err != nil {
		return false, false, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return false, false, nil
	}
	var c int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT cancel_requested FROM agent_sessions WHERE session_id = ?`), sessionID).Scan(&c)
	return true, c != 0, nil
}

func (s *Store) Release(ctx context.Context, sessionID, owner string) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET loop_owner = '', lease_until_ms = 0, cancel_requested = 0 WHERE session_id = ? AND loop_owner = ?`, sessionID, owner)
	return err
}

// RequestCancel flags a running loop on any pod to stop.
func (s *Store) RequestCancel(ctx context.Context, sessionID string) (bool, error) {
	res, err := s.exec(ctx, `UPDATE agent_sessions SET cancel_requested = 1 WHERE session_id = ? AND loop_owner <> ''`, sessionID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func (s *Store) SetStatus(ctx context.Context, sessionID, status, runID string) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET status = ?, active_run_id = ?, updated_at_ms = ? WHERE session_id = ?`, status, runID, nowMs(), sessionID)
	return err
}

// SaveNotes replaces the employee's notes and returns the new notes version.
func (s *Store) SaveNotes(ctx context.Context, sessionID, notes string) (int64, error) {
	if _, err := s.exec(ctx, `UPDATE agent_sessions SET notes_md = ?, notes_version = notes_version + 1, updated_at_ms = ? WHERE session_id = ?`, notes, nowMs(), sessionID); err != nil {
		return 0, err
	}
	var v int64
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT notes_version FROM agent_sessions WHERE session_id = ?`), sessionID).Scan(&v)
	return v, err
}

func (s *Store) SetWindowStart(ctx context.Context, sessionID string, seq int64) error {
	_, err := s.exec(ctx, `UPDATE agent_sessions SET window_start_seq = ? WHERE session_id = ?`, seq, sessionID)
	return err
}

// ── Stream entries ──────────────────────────────────────────────────────────

// AppendEntry appends to the stream; only the loop holding the lease writes.
func (s *Store) AppendEntry(ctx context.Context, e Entry) (Entry, error) {
	if e.CreatedAtMs == 0 {
		e.CreatedAtMs = nowMs()
	}
	raw, err := json.Marshal(e.Blocks)
	if err != nil {
		return e, err
	}
	var maxSeq int64
	if err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COALESCE(MAX(seq), 0) FROM agent_entries WHERE session_id = ?`), e.SessionID).Scan(&maxSeq); err != nil {
		return e, err
	}
	e.Seq = maxSeq + 1
	_, err = s.exec(ctx, `INSERT INTO agent_entries (session_id, seq, run_id, role, kind, blocks_json, thinking, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.SessionID, e.Seq, e.RunID, string(e.Role), e.Kind, string(raw), e.Thinking, e.CreatedAtMs)
	return e, err
}

// ListEntries returns entries with seq in [fromSeq, toSeq] (toSeq 0 = no bound),
// oldest first, at most limit (0 = all).
func (s *Store) ListEntries(ctx context.Context, sessionID string, fromSeq, toSeq int64, limit int) ([]Entry, error) {
	q := `SELECT seq, run_id, role, kind, blocks_json, thinking, created_at_ms FROM agent_entries WHERE session_id = ? AND seq >= ?`
	args := []any{sessionID, fromSeq}
	if toSeq > 0 {
		q += ` AND seq <= ?`
		args = append(args, toSeq)
	}
	q += ` ORDER BY seq ASC`
	if limit > 0 {
		q += ` LIMIT ` + strconv.Itoa(limit)
	}
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Entry
	for rows.Next() {
		e := Entry{SessionID: sessionID}
		var role, blocks string
		if err := rows.Scan(&e.Seq, &e.RunID, &role, &e.Kind, &blocks, &e.Thinking, &e.CreatedAtMs); err != nil {
			return nil, err
		}
		e.Role = roleOf(role)
		_ = json.Unmarshal([]byte(blocks), &e.Blocks)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ListEntriesBefore pages the stream backwards: up to limit entries with seq
// below beforeSeq (0 = from the end), optionally of one run, oldest first.
func (s *Store) ListEntriesBefore(ctx context.Context, sessionID string, beforeSeq int64, runID string, limit int) ([]Entry, error) {
	q := `SELECT seq FROM agent_entries WHERE session_id = ?`
	args := []any{sessionID}
	if beforeSeq > 0 {
		q += ` AND seq < ?`
		args = append(args, beforeSeq)
	}
	if runID != "" {
		q += ` AND run_id = ?`
		args = append(args, runID)
	}
	q += ` ORDER BY seq DESC LIMIT ` + strconv.Itoa(limit)
	var from, to int64
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var seq int64
		if err := rows.Scan(&seq); err != nil {
			rows.Close()
			return nil, err
		}
		if to == 0 {
			to = seq
		}
		from = seq
	}
	rows.Close()
	if to == 0 {
		return nil, rows.Err()
	}
	entries, err := s.ListEntries(ctx, sessionID, from, to, 0)
	if err != nil || runID == "" {
		return entries, err
	}
	out := entries[:0]
	for _, e := range entries {
		if e.RunID == runID {
			out = append(out, e)
		}
	}
	return out, nil
}

// ── Chat messages ───────────────────────────────────────────────────────────

func (s *Store) AppendMessage(ctx context.Context, m ChatMessage) (ChatMessage, error) {
	if m.ID == "" {
		m.ID = newID("msg_")
	}
	if m.CreatedAtMs == 0 {
		m.CreatedAtMs = nowMs()
	}
	_, err := s.exec(ctx, `INSERT INTO agent_messages (id, session_id, direction, peer, peer_name, text, attachments_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		m.ID, m.SessionID, m.Direction, m.Peer, m.PeerName, m.Text, string(m.Attachments), m.CreatedAtMs)
	return m, err
}

// ListMessages returns chat messages newest last. peer filters by counterpart,
// query by substring; beforeMs pages backwards.
func (s *Store) ListMessages(ctx context.Context, sessionID, peer, query string, beforeMs int64, limit int) ([]ChatMessage, error) {
	q := `SELECT id, direction, peer, peer_name, text, attachments_json, created_at_ms FROM agent_messages WHERE session_id = ?`
	args := []any{sessionID}
	if peer != "" {
		q += ` AND peer = ?`
		args = append(args, peer)
	}
	if query != "" {
		q += ` AND text LIKE ?`
		args = append(args, "%"+query+"%")
	}
	if beforeMs > 0 {
		q += ` AND created_at_ms < ?`
		args = append(args, beforeMs)
	}
	if limit <= 0 {
		limit = 50
	}
	q += ` ORDER BY created_at_ms DESC LIMIT ` + strconv.Itoa(limit)
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ChatMessage
	for rows.Next() {
		m := ChatMessage{SessionID: sessionID}
		var att string
		if err := rows.Scan(&m.ID, &m.Direction, &m.Peer, &m.PeerName, &m.Text, &att, &m.CreatedAtMs); err != nil {
			return nil, err
		}
		if att != "" {
			m.Attachments = json.RawMessage(att)
		}
		out = append(out, m)
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, rows.Err()
}

// ── Inbox ───────────────────────────────────────────────────────────────────

// Enqueue adds an inbox item. A duplicate dedupe key returns ok=false.
func (s *Store) Enqueue(ctx context.Context, it InboxItem) (InboxItem, bool, error) {
	if it.ID == "" {
		it.ID = newID("in_")
	}
	now := nowMs()
	if it.CreatedAtMs == 0 {
		it.CreatedAtMs = now
	}
	if it.DeliverAtMs == 0 {
		it.DeliverAtMs = now
	}
	it.Status = statusPending
	if it.DedupeKey != "" {
		var n int
		if err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM agent_inbox WHERE dedupe_key = ?`), it.DedupeKey).Scan(&n); err == nil && n > 0 {
			return it, false, nil
		}
	}
	_, err := s.exec(ctx, `INSERT INTO agent_inbox (id, session_id, kind, sender, sender_name, text, data_json, depth, taint, deliver_at_ms, dedupe_key, status, created_at_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		it.ID, it.SessionID, it.Kind, it.Sender, it.SenderName, it.Text, string(it.Data), it.Depth, boolInt(it.Taint), it.DeliverAtMs, it.DedupeKey, it.Status, it.CreatedAtMs)
	if err != nil && it.DedupeKey != "" && strings.Contains(strings.ToLower(err.Error()), "unique") {
		return it, false, nil
	}
	return it, err == nil, err
}

const inboxCols = `id, session_id, kind, sender, sender_name, text, data_json, depth, taint, deliver_at_ms, dedupe_key, status, created_at_ms`

func (s *Store) queryInbox(ctx context.Context, q string, args ...any) ([]InboxItem, error) {
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []InboxItem
	for rows.Next() {
		var it InboxItem
		var data string
		var taint int
		if err := rows.Scan(&it.ID, &it.SessionID, &it.Kind, &it.Sender, &it.SenderName, &it.Text, &data, &it.Depth, &taint, &it.DeliverAtMs, &it.DedupeKey, &it.Status, &it.CreatedAtMs); err != nil {
			return nil, err
		}
		if data != "" {
			it.Data = json.RawMessage(data)
		}
		it.Taint = taint != 0
		out = append(out, it)
	}
	return out, rows.Err()
}

// ClaimDue marks the session's due items consumed and returns them oldest first.
func (s *Store) ClaimDue(ctx context.Context, sessionID string, at int64) ([]InboxItem, error) {
	items, err := s.queryInbox(ctx, `SELECT `+inboxCols+` FROM agent_inbox WHERE session_id = ? AND status = ? AND deliver_at_ms <= ? ORDER BY deliver_at_ms ASC, created_at_ms ASC LIMIT 50`, sessionID, statusPending, at)
	if err != nil {
		return nil, err
	}
	out := items[:0]
	for _, it := range items {
		res, err := s.exec(ctx, `UPDATE agent_inbox SET status = ? WHERE id = ? AND status = ?`, statusConsumed, it.ID, statusPending)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			it.Status = statusConsumed
			out = append(out, it)
		}
	}
	return out, nil
}

// FindByDedupe returns the inbox item holding a dedupe key.
func (s *Store) FindByDedupe(ctx context.Context, key string) (InboxItem, bool, error) {
	items, err := s.queryInbox(ctx, `SELECT `+inboxCols+` FROM agent_inbox WHERE dedupe_key = ? LIMIT 1`, key)
	if err != nil || len(items) == 0 {
		return InboxItem{}, false, err
	}
	return items[0], true, nil
}

// HasDue reports whether the session has due pending items.
func (s *Store) HasDue(ctx context.Context, sessionID string, at int64) bool {
	var n int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM agent_inbox WHERE session_id = ? AND status = ? AND deliver_at_ms <= ?`), sessionID, statusPending, at).Scan(&n)
	return n > 0
}

// PendingInbox lists a session's undelivered items (queued messages and reminders).
func (s *Store) PendingInbox(ctx context.Context, sessionID string) ([]InboxItem, error) {
	return s.queryInbox(ctx, `SELECT `+inboxCols+` FROM agent_inbox WHERE session_id = ? AND status = ? ORDER BY deliver_at_ms ASC`, sessionID, statusPending)
}

// CancelInbox cancels pending items; empty ids cancels the session's pending
// user messages. It returns the cancelled ids.
func (s *Store) CancelInbox(ctx context.Context, sessionID string, ids []string) ([]string, error) {
	pending, err := s.PendingInbox(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	want := map[string]bool{}
	for _, id := range ids {
		want[id] = true
	}
	var out []string
	for _, it := range pending {
		if len(ids) == 0 && it.Sender != SenderUser || len(ids) > 0 && !want[it.ID] {
			continue
		}
		res, err := s.exec(ctx, `UPDATE agent_inbox SET status = ? WHERE id = ? AND status = ?`, statusCancelled, it.ID, statusPending)
		if err != nil {
			return out, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			out = append(out, it.ID)
		}
	}
	return out, nil
}

// UpdateInboxText edits a still-pending item.
func (s *Store) UpdateInboxText(ctx context.Context, sessionID, id, text string) (bool, error) {
	res, err := s.exec(ctx, `UPDATE agent_inbox SET text = ? WHERE id = ? AND session_id = ? AND status = ?`, text, id, sessionID, statusPending)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

// DueSessions lists sessions with due items and no live loop.
func (s *Store) DueSessions(ctx context.Context, at int64, limit int) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rebind(`SELECT DISTINCT i.session_id FROM agent_inbox i JOIN agent_sessions a ON a.session_id = i.session_id
		WHERE i.status = ? AND i.deliver_at_ms <= ? AND (a.loop_owner = '' OR a.lease_until_ms < ?) LIMIT `+strconv.Itoa(limit)), statusPending, at, at)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// CountFuture counts pending items scheduled after now (reminders).
func (s *Store) CountFuture(ctx context.Context, sessionID string, at int64) int {
	var n int
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM agent_inbox WHERE session_id = ? AND status = ? AND deliver_at_ms > ?`), sessionID, statusPending, at).Scan(&n)
	return n
}

// ── Background tasks ────────────────────────────────────────────────────────

func (s *Store) CreateTask(ctx context.Context, t Task) (Task, error) {
	if t.Handle == "" {
		t.Handle = newID("task_")
	}
	t.Status = taskRunning
	if t.StartedAtMs == 0 {
		t.StartedAtMs = nowMs()
	}
	_, err := s.exec(ctx, `INSERT INTO agent_tasks (handle, session_id, kind, title, remote_id, status, timeout_ms, started_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		t.Handle, t.SessionID, t.Kind, t.Title, t.RemoteID, t.Status, t.TimeoutMs, t.StartedAtMs)
	return t, err
}

// FinishTask moves a running task to a final status; ok is false when it was
// already final.
func (s *Store) FinishTask(ctx context.Context, handle, status, result string) (bool, error) {
	res, err := s.exec(ctx, `UPDATE agent_tasks SET status = ?, result = ?, ended_at_ms = ? WHERE handle = ? AND status = ?`, status, result, nowMs(), handle, taskRunning)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func (s *Store) queryTasks(ctx context.Context, q string, args ...any) ([]Task, error) {
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Task
	for rows.Next() {
		var t Task
		if err := rows.Scan(&t.Handle, &t.SessionID, &t.Kind, &t.Title, &t.RemoteID, &t.Status, &t.Result, &t.TimeoutMs, &t.StartedAtMs, &t.EndedAtMs); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

const taskCols = `handle, session_id, kind, title, remote_id, status, result, timeout_ms, started_at_ms, ended_at_ms`

// ListTasks lists a session's tasks, running first, then the latest finished.
func (s *Store) ListTasks(ctx context.Context, sessionID string, limit int) ([]Task, error) {
	if limit <= 0 {
		limit = 20
	}
	return s.queryTasks(ctx, `SELECT `+taskCols+` FROM agent_tasks WHERE session_id = ? ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, started_at_ms DESC LIMIT `+strconv.Itoa(limit), sessionID)
}

func (s *Store) GetTask(ctx context.Context, handle string) (Task, error) {
	ts, err := s.queryTasks(ctx, `SELECT `+taskCols+` FROM agent_tasks WHERE handle = ?`, handle)
	if err != nil {
		return Task{}, err
	}
	if len(ts) == 0 {
		return Task{}, ErrTaskNotFound
	}
	return ts[0], nil
}

// RunningTasks lists running tasks of every session.
func (s *Store) RunningTasks(ctx context.Context, limit int) ([]Task, error) {
	return s.queryTasks(ctx, `SELECT `+taskCols+` FROM agent_tasks WHERE status = ? ORDER BY started_at_ms ASC LIMIT `+strconv.Itoa(limit), taskRunning)
}

// HasRunningTaskOnRunner reports whether a session on the computer has a running
// background task (the computer must stay awake).
func (s *Store) HasRunningTaskOnRunner(ctx context.Context, runnerID string) bool {
	var n int
	err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COUNT(*) FROM agent_tasks t JOIN agent_sessions a ON a.session_id = t.session_id
		WHERE t.status = ? AND a.runner_id = ?`), taskRunning, runnerID).Scan(&n)
	return err == nil && n > 0
}

// ── Pending actions ─────────────────────────────────────────────────────────

func (s *Store) CreateAction(ctx context.Context, a Action) (Action, error) {
	if a.ActionID == "" {
		a.ActionID = newID("act_")
	}
	a.Status = statusPending
	a.CreatedAtMs = nowMs()
	_, err := s.exec(ctx, `INSERT INTO agent_actions (id, session_id, run_id, kind, tool_call_id, tool_name, args_json, reason, preview_json, tainted, status, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		a.ActionID, a.SessionID, a.RunID, a.Kind, a.ToolCallID, a.ToolName, string(a.Arguments), a.Reason, string(a.Preview), boolInt(a.Tainted), a.Status, a.CreatedAtMs)
	return a, err
}

const actionCols = `id, session_id, run_id, kind, tool_call_id, tool_name, args_json, reason, preview_json, tainted, status, created_at_ms`

func (s *Store) queryActions(ctx context.Context, q string, args ...any) ([]Action, error) {
	rows, err := s.db.QueryContext(ctx, s.rebind(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Action
	for rows.Next() {
		var a Action
		var args, preview string
		var tainted int
		if err := rows.Scan(&a.ActionID, &a.SessionID, &a.RunID, &a.Kind, &a.ToolCallID, &a.ToolName, &args, &a.Reason, &preview, &tainted, &a.Status, &a.CreatedAtMs); err != nil {
			return nil, err
		}
		if args != "" {
			a.Arguments = json.RawMessage(args)
		}
		if preview != "" {
			a.Preview = json.RawMessage(preview)
		}
		a.Tainted = tainted != 0
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) GetAction(ctx context.Context, id string) (Action, error) {
	as, err := s.queryActions(ctx, `SELECT `+actionCols+` FROM agent_actions WHERE id = ?`, id)
	if err != nil {
		return Action{}, err
	}
	if len(as) == 0 {
		return Action{}, ErrActionNotFound
	}
	return as[0], nil
}

// DecideAction moves a pending action to status; it fails when already decided.
func (s *Store) DecideAction(ctx context.Context, id, status string) error {
	res, err := s.exec(ctx, `UPDATE agent_actions SET status = ?, decided_at_ms = ? WHERE id = ? AND status = ?`, status, nowMs(), id, statusPending)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrActionDecided
	}
	return nil
}

// PendingActions lists a session's pending actions.
func (s *Store) PendingActions(ctx context.Context, sessionID string) ([]Action, error) {
	return s.queryActions(ctx, `SELECT `+actionCols+` FROM agent_actions WHERE session_id = ? AND status = ? ORDER BY created_at_ms ASC`, sessionID, statusPending)
}

// PendingActionsForUser lists every pending action of a user's employees.
func (s *Store) PendingActionsForUser(ctx context.Context, orgID, userID string) ([]Action, error) {
	return s.queryActions(ctx, `SELECT a.id, a.session_id, a.run_id, a.kind, a.tool_call_id, a.tool_name, a.args_json, a.reason, a.preview_json, a.tainted, a.status, a.created_at_ms
		FROM agent_actions a JOIN agent_sessions s ON s.session_id = a.session_id
		WHERE s.org_id = ? AND s.user_id = ? AND a.status = ? ORDER BY a.created_at_ms ASC`, orgID, userID, statusPending)
}

// StaleActions lists pending actions created before cutoff.
func (s *Store) StaleActions(ctx context.Context, cutoffMs int64) ([]Action, error) {
	return s.queryActions(ctx, `SELECT `+actionCols+` FROM agent_actions WHERE status = ? AND created_at_ms < ? LIMIT 100`, statusPending, cutoffMs)
}

// ── Client events ───────────────────────────────────────────────────────────

// transientEvent kinds stream through the bus only.
func transientEvent(kind string) bool { return api.Transient(kind) }

// AppendEvent publishes a client event and persists the non-transient ones.
func (s *Store) AppendEvent(ctx context.Context, sessionID, runID, kind string, payload any) (protocol.SessionEventParams, error) {
	if adv, ok := s.bus.(cluster.SequenceAdvancer); ok {
		var maxSeq uint64
		if err := s.db.QueryRowContext(ctx, s.rebind(`SELECT COALESCE(MAX(seq), 0) FROM agent_events WHERE session_id = ?`), sessionID).Scan(&maxSeq); err == nil && maxSeq > 0 {
			adv.EnsureMinSequence(sessionID, maxSeq)
		}
	}
	evt, err := s.bus.Publish(ctx, sessionID, runID, kind, payload)
	if err != nil {
		return evt, err
	}
	if !transientEvent(kind) {
		_, err = s.exec(ctx, `INSERT INTO agent_events (session_id, seq, run_id, kind, payload_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (session_id, seq) DO NOTHING`,
			sessionID, int64(evt.Seq), runID, kind, string(evt.Payload), int64(evt.TimestampMs))
	}
	return evt, err
}

// ListEventsSince merges persisted events with the bus's recent ones.
func (s *Store) ListEventsSince(ctx context.Context, sessionID string, afterSeq uint64) ([]protocol.SessionEventParams, error) {
	rows, err := s.db.QueryContext(ctx, s.rebind(`SELECT run_id, seq, created_at_ms, kind, payload_json FROM agent_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC`), sessionID, int64(afterSeq))
	if err != nil {
		return nil, err
	}
	bySeq := map[uint64]protocol.SessionEventParams{}
	for rows.Next() {
		var e protocol.SessionEventParams
		var payload string
		var seq, ts int64
		if err := rows.Scan(&e.TurnID, &seq, &ts, &e.Kind, &payload); err != nil {
			rows.Close()
			return nil, err
		}
		e.SessionID, e.Seq, e.TimestampMs, e.Payload = sessionID, uint64(seq), uint64(ts), json.RawMessage(payload)
		bySeq[e.Seq] = e
	}
	rows.Close()
	if hot, err := s.bus.ReplaySince(ctx, sessionID, afterSeq); err == nil {
		for _, e := range hot {
			bySeq[e.Seq] = e
		}
	}
	out := make([]protocol.SessionEventParams, 0, len(bySeq))
	for _, e := range bySeq {
		out = append(out, e)
	}
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j-1].Seq > out[j].Seq; j-- {
			out[j-1], out[j] = out[j], out[j-1]
		}
	}
	return out, nil
}

func (s *Store) LatestEventSeq(ctx context.Context, sessionID string) (uint64, error) {
	var sqlSeq int64
	_ = s.db.QueryRowContext(ctx, s.rebind(`SELECT COALESCE(MAX(seq), 0) FROM agent_events WHERE session_id = ?`), sessionID).Scan(&sqlSeq)
	hot, err := s.bus.LatestSequence(ctx, sessionID)
	if err != nil || uint64(sqlSeq) > hot {
		return uint64(sqlSeq), nil
	}
	return hot, nil
}

func (s *Store) SubscribeEvents(sessionID string) (<-chan protocol.SessionEventParams, func()) {
	return s.bus.Subscribe(sessionID)
}
