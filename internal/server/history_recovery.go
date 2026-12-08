package server

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/queue"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

type PendingGateView struct {
	GateID           string                    `json:"gate_id"`
	GateKind         string                    `json:"gate_kind"`
	TurnID           string                    `json:"turn_id"`
	ToolCallID       string                    `json:"tool_call_id"`
	ToolName         string                    `json:"tool_name"`
	Reason           string                    `json:"reason,omitempty"`
	Arguments        json.RawMessage           `json:"arguments,omitempty"`
	OutboundRequest  json.RawMessage           `json:"outbound_request,omitempty"`
	CompletedResults []session.ContentBlock    `json:"completed_results,omitempty"`
	RemainingCalls   []session.PendingToolCall `json:"remaining_calls,omitempty"`
}

type QueuedMessageView struct {
	ID       string                `json:"id"`
	Prompt   string                `json:"prompt"`
	Priority protocol.TurnPriority `json:"priority"`
}

type ChangeLedgerItemView struct {
	Path        string `json:"path"`
	ChangeType  string `json:"change_type"` // "created" | "modified" | "deleted"
	Added       int    `json:"added"`
	Removed     int    `json:"removed"`
	TimestampMs uint64 `json:"timestamp_ms"`
	UpdatedAtMs uint64 `json:"updated_at_ms"`
}

type ChangeCheckpointFileView struct {
	Entry *ChangeLedgerItemView `json:"entry,omitempty"`
	Diff  *string               `json:"diff,omitempty"`
}

type ChangeCheckpointView struct {
	TurnID string                              `json:"turn_id"`
	Files  map[string]ChangeCheckpointFileView `json:"files"`
}

type SessionChangesSnapshot struct {
	Ledger      []ChangeLedgerItemView `json:"ledger"`
	Diffs       map[string]string      `json:"diffs"`
	Checkpoints []ChangeCheckpointView `json:"checkpoints"`
}

// buildSessionHistory constructs a consistent recovery snapshot bounded by `last_seq`,
// allowing `session.subscribe({ after_seq: last_seq })` to resume gaplessly across chat,
// streaming turns, approval/question gates, message queue, change ledger, diffs, and rewind checkpoints.
func (cp *ControlPlane) buildSessionHistory(
	ctx context.Context,
	caller tenant.Principal,
	sessionID string,
) (map[string]any, *protocol.RpcError) {
	snap, err := cp.Store.ReadHistorySnapshot(ctx, caller, sessionID)
	if err != nil {
		return nil, mapDomainError(err)
	}
	meta := snap.Meta
	entries := snap.Entries
	if entries == nil {
		entries = []session.Entry{}
	}
	todos := snap.Todos
	if todos == nil {
		todos = []session.TodoItem{}
	}

	entryIDs := make(map[string]bool, len(entries))
	for _, e := range entries {
		entryIDs[e.ID] = true
	}

	var inflightEvents []protocol.SessionEventParams
	if meta.TurnStatus == session.TurnRunning || meta.TurnStatus == session.TurnAwaitingApproval || meta.TurnStatus == session.TurnAwaitingQuestion {
		for _, evt := range snap.InflightEvents {
			if evt.TurnID != "" && meta.ActiveTurnID != "" && evt.TurnID != meta.ActiveTurnID {
				continue
			}
			switch evt.Kind {
			case "turn_started":
				var p struct {
					EntryID   string `json:"entry_id"`
					MessageID string `json:"message_id"`
				}
				_ = json.Unmarshal(evt.Payload, &p)
				id := p.EntryID
				if id == "" {
					id = p.MessageID
				}
				if id == "" || !entryIDs[id] {
					inflightEvents = append(inflightEvents, evt)
				}
			case "steering_injected":
				var p struct {
					UUID    string `json:"uuid"`
					EntryID string `json:"entry_id"`
				}
				_ = json.Unmarshal(evt.Payload, &p)
				id := p.EntryID
				if id == "" {
					id = p.UUID
				}
				if id == "" || !entryIDs[id] {
					inflightEvents = append(inflightEvents, evt)
				}
			case "thinking_delta", "text_delta", "tool_started", "tool_stream", "tool_finished", "subagent_started", "subagent_completed":
				if meta.TurnStatus == session.TurnRunning {
					inflightEvents = append(inflightEvents, evt)
				} else if evt.Kind == "subagent_started" || evt.Kind == "subagent_completed" {
					inflightEvents = append(inflightEvents, evt)
				}
			}
		}
	}
	if inflightEvents == nil {
		inflightEvents = []protocol.SessionEventParams{}
	}

	var pendingGate *PendingGateView
	if snap.ActiveCheckpoint != nil && (meta.TurnStatus == session.TurnAwaitingApproval || meta.TurnStatus == session.TurnAwaitingQuestion) {
		activeCP := snap.ActiveCheckpoint
		pendingGate = &PendingGateView{
			GateID:           activeCP.GateID,
			GateKind:         activeCP.GateKind,
			TurnID:           activeCP.TurnID,
			ToolCallID:       activeCP.GatedCall.ID,
			ToolName:         activeCP.GatedCall.Name,
			Reason:           activeCP.Reason,
			Arguments:        activeCP.GatedCall.Arguments,
			OutboundRequest:  activeCP.OutboundRequest,
			CompletedResults: activeCP.CompletedResults,
			RemainingCalls:   activeCP.RemainingCalls,
		}
	}

	queueViews := make([]QueuedMessageView, 0, len(snap.Queue))
	for _, item := range snap.Queue {
		prio := item.Priority
		if prio == "" || prio == protocol.PriorityLater {
			prio = protocol.PriorityNext
		}
		queueViews = append(queueViews, QueuedMessageView{
			ID:       item.UUID,
			Prompt:   item.Prompt,
			Priority: prio,
		})
	}

	changes := foldMilestoneChanges(snap.MilestoneEvents)

	return map[string]any{
		"session":         meta,
		"entries":         entries,
		"todos":           todos,
		"last_seq":        snap.LastSeq,
		"pending_gate":    pendingGate,
		"queue":           queueViews,
		"changes":         changes,
		"inflight_events": inflightEvents,
	}, nil
}

var (
	diffPlusHeaderRE  = regexp.MustCompile(`(?m)^\+\+\+\s+(?:b/)?(.+)$`)
	diffMinusHeaderRE = regexp.MustCompile(`(?m)^---\s+(?:a/)?(.+)$`)
	wroteOutputRE     = regexp.MustCompile(`^Wrote ([\s\S]+)$`)
	updatedOutputRE   = regexp.MustCompile(`^Updated ([\s\S]+) \(\d+ replacements?\)$`)
)

func extractDiffPath(unifiedDiff, fallbackPath string) string {
	if m := diffPlusHeaderRE.FindStringSubmatch(unifiedDiff); len(m) > 1 {
		target := strings.TrimSpace(m[1])
		if target != "" && target != "/dev/null" {
			return target
		}
	}
	if m := diffMinusHeaderRE.FindStringSubmatch(unifiedDiff); len(m) > 1 {
		target := strings.TrimSpace(m[1])
		if target != "" && target != "/dev/null" {
			return target
		}
	}
	if strings.TrimSpace(fallbackPath) != "" {
		return strings.TrimLeft(strings.TrimPrefix(strings.TrimSpace(fallbackPath), "./"), "/")
	}
	return "workspace-change"
}

func countUnifiedDiffLines(unifiedDiff string) (added int, removed int) {
	for _, line := range strings.Split(unifiedDiff, "\n") {
		if strings.HasPrefix(line, "+++") || strings.HasPrefix(line, "---") {
			continue
		}
		if strings.HasPrefix(line, "+") {
			added++
		} else if strings.HasPrefix(line, "-") {
			removed++
		}
	}
	return added, removed
}

func foldMilestoneChanges(events []protocol.SessionEventParams) SessionChangesSnapshot {
	ledgerMap := make(map[string]ChangeLedgerItemView)
	var ledgerOrder []string
	diffsMap := make(map[string]string)
	var checkpoints []ChangeCheckpointView
	toolInputs := make(map[string]string)

	recordCheckpoint := func(turnID, path string) {
		if path == "" {
			return
		}
		idx := -1
		for i := range checkpoints {
			if checkpoints[i].TurnID == turnID {
				idx = i
				break
			}
		}
		if idx < 0 {
			checkpoints = append(checkpoints, ChangeCheckpointView{
				TurnID: turnID,
				Files:  make(map[string]ChangeCheckpointFileView),
			})
			idx = len(checkpoints) - 1
		}
		if _, exists := checkpoints[idx].Files[path]; !exists {
			var prevEntry *ChangeLedgerItemView
			if cur, ok := ledgerMap[path]; ok {
				cp := cur
				prevEntry = &cp
			}
			var prevDiff *string
			if d, ok := diffsMap[path]; ok {
				cpDiff := d
				prevDiff = &cpDiff
			}
			checkpoints[idx].Files[path] = ChangeCheckpointFileView{
				Entry: prevEntry,
				Diff:  prevDiff,
			}
		}
	}

	for _, evt := range events {
		switch evt.Kind {
		case "tool_started":
			var p struct {
				ToolCallID string          `json:"tool_call_id"`
				Arguments  json.RawMessage `json:"arguments"`
			}
			if json.Unmarshal(evt.Payload, &p) == nil && p.ToolCallID != "" && len(p.Arguments) > 0 {
				var args struct {
					FilePath string `json:"file_path"`
					Path     string `json:"path"`
				}
				if json.Unmarshal(p.Arguments, &args) == nil {
					fp := strings.TrimSpace(args.FilePath)
					if fp == "" {
						fp = strings.TrimSpace(args.Path)
					}
					if fp != "" {
						toolInputs[p.ToolCallID] = fp
					}
				}
			}

		case "tool_finished":
			var p struct {
				ToolCallID  string `json:"tool_call_id"`
				ToolName    string `json:"tool_name"`
				Status      string `json:"status"`
				Output      string `json:"output"`
				UnifiedDiff string `json:"unified_diff"`
				FilePath    string `json:"file_path"`
			}
			if json.Unmarshal(evt.Payload, &p) != nil {
				continue
			}
			status := p.Status
			if status == "" {
				status = "ok"
			}
			if status != "ok" {
				continue
			}
			rawPath := strings.TrimSpace(p.FilePath)
			if rawPath == "" {
				rawPath = toolInputs[p.ToolCallID]
			}

			if p.UnifiedDiff == "" {
				isWrite := p.ToolName == "fs.write" || p.ToolName == "Write"
				isEdit := p.ToolName == "fs.edit" || p.ToolName == "Edit"
				if isWrite || isEdit {
					var reported string
					if isWrite {
						if m := wroteOutputRE.FindStringSubmatch(p.Output); len(m) > 1 {
							reported = m[1]
						}
					} else if m := updatedOutputRE.FindStringSubmatch(p.Output); len(m) > 1 {
						reported = m[1]
					}
					filePath := reported
					if filePath == "" && rawPath != "" {
						filePath = strings.TrimPrefix(rawPath, "./")
					}
					if filePath != "" {
						recordCheckpoint(evt.TurnID, filePath)
					}
				}
				continue
			}

			filePath := extractDiffPath(p.UnifiedDiff, rawPath)
			recordCheckpoint(evt.TurnID, filePath)
			diffsMap[filePath] = p.UnifiedDiff

			changeType := "modified"
			if strings.Contains(p.UnifiedDiff, "--- /dev/null") {
				changeType = "created"
			} else if strings.Contains(p.UnifiedDiff, "+++ /dev/null") {
				changeType = "deleted"
			}
			added, removed := countUnifiedDiffLines(p.UnifiedDiff)
			prev, hadPrev := ledgerMap[filePath]
			if !hadPrev {
				ledgerOrder = append(ledgerOrder, filePath)
			}
			effectiveType := changeType
			if hadPrev && prev.ChangeType == "created" && changeType == "modified" {
				effectiveType = "created"
			}
			ts := evt.TimestampMs
			if hadPrev && prev.TimestampMs > 0 {
				ts = prev.TimestampMs
			}
			ledgerMap[filePath] = ChangeLedgerItemView{
				Path:        filePath,
				ChangeType:  effectiveType,
				Added:       prev.Added + added,
				Removed:     prev.Removed + removed,
				TimestampMs: ts,
				UpdatedAtMs: evt.TimestampMs,
			}

		case "session_rewound":
			var p struct {
				FromTurnID      string   `json:"from_turn_id"`
				TurnIDs         []string `json:"turn_ids"`
				RewindCode      *bool    `json:"rewind_code"`
				RestoredFiles   []string `json:"restored_files"`
				DeletedNewFiles []string `json:"deleted_new_files"`
			}
			if json.Unmarshal(evt.Payload, &p) != nil {
				continue
			}
			if p.RewindCode != nil && !*p.RewindCode {
				continue
			}
			var restoredPaths []string
			restoredPaths = append(restoredPaths, p.RestoredFiles...)
			restoredPaths = append(restoredPaths, p.DeletedNewFiles...)

			start := -1
			if len(p.TurnIDs) > 0 {
				turnSet := make(map[string]bool, len(p.TurnIDs))
				for _, tid := range p.TurnIDs {
					turnSet[tid] = true
				}
				for i, cp := range checkpoints {
					if turnSet[cp.TurnID] {
						start = i
						break
					}
				}
			} else if p.FromTurnID != "" {
				for i, cp := range checkpoints {
					if cp.TurnID == p.FromTurnID {
						start = i
						break
					}
				}
			} else if len(checkpoints) > 0 {
				start = len(checkpoints) - 1
			}

			var rewound []ChangeCheckpointView
			if start >= 0 {
				rewound = append(rewound, checkpoints[start:]...)
				checkpoints = checkpoints[:start]
			}
			recovered := make(map[string]bool, len(restoredPaths))
			for i := len(rewound) - 1; i >= 0; i-- {
				cp := rewound[i]
				for _, path := range restoredPaths {
					before, ok := cp.Files[path]
					if !ok {
						continue
					}
					if before.Entry != nil {
						if _, exists := ledgerMap[path]; !exists {
							ledgerOrder = append(ledgerOrder, path)
						}
						ledgerMap[path] = *before.Entry
					} else {
						delete(ledgerMap, path)
					}
					if before.Diff != nil {
						diffsMap[path] = *before.Diff
					} else {
						delete(diffsMap, path)
					}
					recovered[path] = true
				}
			}
			for _, path := range restoredPaths {
				if !recovered[path] {
					delete(ledgerMap, path)
					delete(diffsMap, path)
				}
			}
		}
	}

	ledgerSlice := make([]ChangeLedgerItemView, 0, len(ledgerMap))
	for _, path := range ledgerOrder {
		if item, ok := ledgerMap[path]; ok {
			ledgerSlice = append(ledgerSlice, item)
		}
	}
	if checkpoints == nil {
		checkpoints = []ChangeCheckpointView{}
	}
	return SessionChangesSnapshot{
		Ledger:      ledgerSlice,
		Diffs:       diffsMap,
		Checkpoints: checkpoints,
	}
}

// Keep `queue` package import used cleanly if needed by future helpers.
var _ = queue.QueuedItem{}
