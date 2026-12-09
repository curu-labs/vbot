package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/curu-labs/vbot-controld/internal/bot"
	"github.com/curu-labs/vbot-controld/internal/protocol"
	"github.com/curu-labs/vbot-controld/internal/session"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

const (
	exportToolMaxRunes = 4000
	exportArgsMaxRunes = 2000
)

var (
	ErrSessionExportNotFound = errors.New("会话不存在")
	exportTZ                 = time.FixedZone("CST", 8*3600)
	highEntropyTokenRedactRe = regexp.MustCompile(`\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{14,}|xox[baprs]-[A-Za-z0-9-]{14,})\b`)
)

// BuildSessionMarkdownExport renders a session's transcript into Markdown (`bot-lite/control/internal/api/export_chat.go` parity, VBOT-6).
// Strictly enforces `(OrgID, UserID)` session ownership: attempting to export another user's session returns `ErrSessionExportNotFound` (HTTP 404).
func (cp *ControlPlane) BuildSessionMarkdownExport(ctx context.Context, caller tenant.Principal, sessionID string, now time.Time) (string, string, error) {
	sid := strings.TrimSpace(sessionID)
	if sid == "" || cp.Store == nil {
		return "", "", ErrSessionExportNotFound
	}
	authCtx := tenant.WithPrincipal(ctx, caller)
	meta, err := cp.Store.GetSession(authCtx, sid)
	if err != nil || meta.OrgID != caller.OrgID || meta.UserID != caller.UserID {
		return "", "", ErrSessionExportNotFound
	}

	botName := "对话"
	if bots := cp.ensureBotStore(); bots != nil {
		if b, ok, berr := bots.GetBotBySession(ctx, sid); berr == nil && ok && strings.TrimSpace(b.Name) != "" {
			botName = strings.TrimSpace(b.Name)
		}
	}

	entries, err := cp.Store.ProjectActiveChain(authCtx, sid)
	if err != nil {
		return "", "", err
	}

	type toolResultRecord struct {
		content string
		isError bool
		found   bool
	}
	resultsByCallID := make(map[string]toolResultRecord)
	for _, ent := range entries {
		for _, blk := range ent.Blocks {
			if blk.Type == "tool_result" && blk.ToolCallID != "" {
				out := blk.Content
				if out == "" {
					out = blk.Text
				}
				resultsByCallID[blk.ToolCallID] = toolResultRecord{
					content: out,
					isError: blk.IsError,
					found:   true,
				}
			}
		}
	}

	var sb strings.Builder
	fmt.Fprintf(&sb, "# 与 %s 的聊天记录\n\n", botName)
	fmt.Fprintf(&sb, "- 会话 ID：`%s`\n- 导出时间：%s\n\n---\n\n", sid, now.In(exportTZ).Format("2006-01-02 15:04:05"))

	for _, ent := range entries {
		if ent.Subtype == "bootstrap" {
			continue
		}
		if ent.Subtype == "compact_boundary" {
			var sumParts []string
			for _, blk := range ent.Blocks {
				if blk.Type == "text" && strings.TrimSpace(blk.Text) != "" {
					sumParts = append(sumParts, strings.TrimSpace(blk.Text))
				}
			}
			if len(sumParts) > 0 {
				fmt.Fprintf(&sb, "## 早前对话摘要\n\n%s\n\n", strings.Join(sumParts, "\n\n"))
			}
			continue
		}

		switch ent.Role {
		case session.RoleUser:
			var textParts []string
			for _, blk := range ent.Blocks {
				if blk.Type == "text" && strings.TrimSpace(blk.Text) != "" {
					textParts = append(textParts, strings.TrimSpace(blk.Text))
				}
			}
			// Pure tool_result carrier rows are rendered alongside their tool_use blocks below.
			if len(textParts) == 0 {
				continue
			}
			fmt.Fprintf(&sb, "## 用户\n\n%s\n\n", strings.Join(textParts, "\n\n"))

		case session.RoleAssistant:
			var textParts []string
			for _, blk := range ent.Blocks {
				if blk.Type == "text" && strings.TrimSpace(blk.Text) != "" {
					textParts = append(textParts, strings.TrimSpace(blk.Text))
				}
			}
			if len(textParts) > 0 {
				fmt.Fprintf(&sb, "## %s\n\n%s\n\n", botName, strings.Join(textParts, "\n\n"))
			}
			for _, blk := range ent.Blocks {
				if blk.Type != "tool_use" {
					continue
				}
				res := resultsByCallID[blk.ToolCallID]
				statusLabel := "已完成"
				if !res.found {
					statusLabel = "未返回结果"
				} else if res.isError {
					statusLabel = "失败"
				}
				fmt.Fprintf(&sb, "<details><summary>🔧 工具 <code>%s</code>（%s）</summary>\n\n", blk.ToolName, statusLabel)
				argsStr := strings.TrimSpace(string(blk.Input))
				if argsStr != "" && argsStr != "{}" && argsStr != "null" {
					fmt.Fprintf(&sb, "参数：\n\n```json\n%s\n```\n\n", prettyExportJSON(clipExportRunes(argsStr, exportArgsMaxRunes)))
				}
				if out := strings.TrimSpace(res.content); out != "" {
					fmt.Fprintf(&sb, "结果：\n\n```\n%s\n```\n\n", escapeExportFence(clipExportRunes(out, exportToolMaxRunes)))
				}
				sb.WriteString("</details>\n\n")
			}
		}
	}

	filename := fmt.Sprintf("%s-%s.md", safeExportFileName(botName), now.In(exportTZ).Format("20060102-1504"))
	return filename, sb.String(), nil
}

// serveSessionExportHTTP serves `GET /api/sessions/{id}/export.md` as a downloadable `.md` attachment.
func (cp *ControlPlane) serveSessionExportHTTP(w http.ResponseWriter, r *http.Request) {
	setCORS(w)
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	caller, err := cp.authenticateRequest(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}

	// Expected path: `/api/sessions/{id}/export.md` (or `/api/sessions/{id}/export`)
	rest := strings.TrimPrefix(r.URL.Path, "/api/sessions/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) != 2 || (parts[1] != "export.md" && parts[1] != "export") {
		http.NotFound(w, r)
		return
	}
	sid, _ := url.PathUnescape(parts[0])
	filename, md, err := cp.BuildSessionMarkdownExport(r.Context(), caller, sid, time.Now())
	if err != nil {
		if errors.Is(err, ErrSessionExportNotFound) {
			http.Error(w, "会话不存在", http.StatusNotFound)
			return
		}
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", "attachment; filename=\"chat.md\"; filename*=UTF-8''"+url.PathEscape(filename))
	_, _ = w.Write([]byte(md))
}

// collectRedactedBotChats gathers selectable user & assistant messages for a Bot's conversation (`bot-lite` `chats.go` parity),
// stripping hidden bootstrap triggers and redacting the user's BYOK LLM key and high-entropy tokens.
func (cp *ControlPlane) collectRedactedBotChats(ctx context.Context, caller tenant.Principal, botID string, selectedIDs []string) ([]bot.BotSharedChatSession, error) {
	bots := cp.ensureBotStore()
	if bots == nil || cp.Store == nil {
		return nil, bot.ErrBotNotFound
	}
	b, err := bots.GetBot(ctx, caller, botID)
	if err != nil {
		return nil, err
	}
	authCtx := tenant.WithPrincipal(ctx, caller)
	meta, err := cp.Store.GetSession(authCtx, b.SessionID)
	if err != nil || meta.OrgID != caller.OrgID || meta.UserID != caller.UserID {
		return []bot.BotSharedChatSession{}, nil
	}
	entries, err := cp.Store.ProjectActiveChain(authCtx, b.SessionID)
	if err != nil {
		return nil, err
	}

	var userAPIKey string
	if apps := cp.ensureAppStore(); apps != nil {
		if _, plainKey, hasKey, kerr := apps.ResolveUserLLMSecret(ctx, caller); kerr == nil && hasKey {
			userAPIKey = strings.TrimSpace(plainKey)
		}
	}
	redactText := func(raw string) string {
		s := raw
		if userAPIKey != "" && len(userAPIKey) >= 6 {
			s = strings.ReplaceAll(s, userAPIKey, "[REDACTED]")
		}
		return highEntropyTokenRedactRe.ReplaceAllString(s, "[REDACTED]")
	}

	var filterSet map[string]bool
	if len(selectedIDs) > 0 {
		filterSet = make(map[string]bool, len(selectedIDs))
		for _, id := range selectedIDs {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				filterSet[trimmed] = true
			}
		}
	}

	var msgs []bot.BotSharedChatMsg
	for _, ent := range entries {
		if ent.Subtype == "bootstrap" || ent.Subtype == "compact_boundary" {
			continue
		}
		if ent.Role != session.RoleUser && ent.Role != session.RoleAssistant {
			continue
		}
		if filterSet != nil && !filterSet[ent.ID] {
			continue
		}
		var parts []string
		for _, blk := range ent.Blocks {
			if blk.Type == "text" && strings.TrimSpace(blk.Text) != "" {
				parts = append(parts, strings.TrimSpace(blk.Text))
			}
		}
		if len(parts) == 0 {
			continue
		}
		msgs = append(msgs, bot.BotSharedChatMsg{
			ID:      ent.ID,
			Role:    string(ent.Role),
			Content: redactText(strings.Join(parts, "\n\n")),
		})
	}
	if len(msgs) == 0 {
		return []bot.BotSharedChatSession{}, nil
	}
	return []bot.BotSharedChatSession{{
		ID:          b.SessionID,
		Title:       fmt.Sprintf("与 %s 的对话", b.Name),
		CreatedAtMs: meta.CreatedAtMs,
		Messages:    msgs,
	}}, nil
}

func (cp *ControlPlane) handleExportChatRPC(ctx context.Context, caller tenant.Principal, method string, params json.RawMessage) (any, *protocol.RpcError, bool) {
	switch method {
	case "session.export_markdown":
		var p struct {
			SessionID string `json:"session_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.SessionID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing session_id"}, true
		}
		filename, md, err := cp.BuildSessionMarkdownExport(ctx, caller, p.SessionID, time.Now())
		if err != nil {
			if errors.Is(err, ErrSessionExportNotFound) {
				return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "404: 会话不存在"}, true
			}
			return nil, mapDomainError(err), true
		}
		return map[string]any{
			"session_id": strings.TrimSpace(p.SessionID),
			"filename":   filename,
			"markdown":   md,
		}, nil, true

	case "bot.chats.list":
		var p struct {
			BotID string `json:"bot_id"`
		}
		if err := json.Unmarshal(params, &p); err != nil || strings.TrimSpace(p.BotID) == "" {
			return nil, &protocol.RpcError{Code: protocol.CodeInvalidParams, Message: "missing bot_id"}, true
		}
		sessions, err := cp.collectRedactedBotChats(ctx, caller, p.BotID, nil)
		if err != nil {
			return nil, mapDomainError(err), true
		}
		return map[string]any{"sessions": sessions}, nil, true
	}
	return nil, nil, false
}

func prettyExportJSON(s string) string {
	var v any
	if json.Unmarshal([]byte(s), &v) != nil {
		return escapeExportFence(s)
	}
	out, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return escapeExportFence(s)
	}
	return escapeExportFence(string(out))
}

func escapeExportFence(s string) string {
	return strings.ReplaceAll(s, "```", "ˋˋˋ")
}

func clipExportRunes(s string, maxRunes int) string {
	r := []rune(s)
	if len(r) > maxRunes {
		return string(r[:maxRunes]) + fmt.Sprintf("\n…（已截断，原长 %d 字）", len(r))
	}
	return s
}

func safeExportFileName(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "chat"
	}
	return strings.Map(func(r rune) rune {
		if strings.ContainsRune(`\/:*?"<>|`, r) || r < 32 {
			return '_'
		}
		return r
	}, s)
}
