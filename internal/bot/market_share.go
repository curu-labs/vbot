package bot

// Bot Market templates & `XXXX-XXXX` 8-character Share Codes (`bot-lite/control/internal/api/{share,botpkg,templates}.go` parity):
// - `bot_export_drafts`: sanitized Bot export drafts generated via `bot_export` tool or UI
// - `bot_shares`: 8-char human-friendly share codes (`XXXX-XXXX`) for preview & one-click import across users
// - `bot_market_templates`: seeded official templates + admin-curated marketplace templates

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

const shareCodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ" // unambiguous 32-char Crockford-like alphabet

var (
	ErrShareNotFound          = errors.New("share code or export draft not found")
	ErrMarketTemplateNotFound = errors.New("market template not found")
)

type ExportDraft struct {
	DraftID     string         `json:"draft_id"`
	BotID       string         `json:"bot_id"`
	ShareCode   string         `json:"share_code,omitempty"`
	Package     BotSpecPackage `json:"package"`
	CreatedAtMs int64          `json:"created_at_ms"`
}

type MarketTemplate struct {
	TemplateID  string         `json:"template_id"`
	Name        string         `json:"name"`
	Avatar      string         `json:"avatar"`
	Role        string         `json:"role"`
	Tagline     string         `json:"tagline"`
	Source      string         `json:"source"`
	Enabled     bool           `json:"enabled"`
	CreatedBy   string         `json:"created_by,omitempty"`
	UpdatedAtMs int64          `json:"updated_at_ms"`
	Package     BotSpecPackage `json:"package"`
}

func FormatShareCode(raw string) string {
	clean := NormalizeShareCode(raw)
	if len(clean) == 8 {
		return clean[:4] + "-" + clean[4:]
	}
	return clean
}

func NormalizeShareCode(raw string) string {
	s := strings.ToUpper(strings.TrimSpace(raw))
	s = strings.ReplaceAll(s, "-", "")
	s = strings.ReplaceAll(s, " ", "")
	return s
}

func generateRawShareCode() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	var out [8]byte
	for i := 0; i < 8; i++ {
		out[i] = shareCodeAlphabet[int(b[i])%len(shareCodeAlphabet)]
	}
	return string(out[:])
}

func (s *SQLStore) initMarketShareSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS bot_export_drafts (
			draft_id TEXT PRIMARY KEY,
			bot_id TEXT NOT NULL,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			payload_json TEXT NOT NULL,
			created_at_ms BIGINT NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS bot_shares (
			share_code TEXT PRIMARY KEY,
			bot_id TEXT NOT NULL UNIQUE,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			payload_json TEXT NOT NULL,
			updated_at_ms BIGINT NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS bot_market_templates (
			template_id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			avatar TEXT NOT NULL DEFAULT '🤖',
			role TEXT NOT NULL DEFAULT 'general',
			tagline TEXT NOT NULL DEFAULT '',
			payload_json TEXT NOT NULL,
			source TEXT NOT NULL DEFAULT 'seed',
			enabled INTEGER NOT NULL DEFAULT 1,
			created_by TEXT NOT NULL DEFAULT '',
			updated_at_ms BIGINT NOT NULL
		);`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.Exec(stmt); err != nil {
			return err
		}
	}
	return s.seedBuiltinMarketTemplates()
}

func (s *SQLStore) seedBuiltinMarketTemplates() error {
	nowMs := time.Now().UnixMilli()
	for _, tpl := range OfficialTemplates() {
		pkg := BotSpecPackage{
			Format:         BotSpecFormatGrok1,
			Name:           tpl.Name,
			Avatar:         tpl.Avatar,
			Role:           tpl.Role,
			Description:    tpl.Tagline,
			Instructions:   tpl.Instructions,
			ToolsAllowlist: nonNilStrings(tpl.ToolsAllowlist),
			RequireRules:   nonNilStrings(tpl.RequireRules),
			AllowRules:     nonNilStrings(tpl.AllowRules),
			Skills:         []BotSpecSkill{},
			Routines:       []BotSpecRoutine{},
			Plugins:        []any{},
			Memories:       []string{},
		}
		if tpl.SuggestedSchedule != "" {
			pkg.Routines = append(pkg.Routines, BotSpecRoutine{
				Name:     "建议例行巡检",
				CronExpr: tpl.SuggestedSchedule,
				Prompt:   "请按岗位职责执行例行检查；若无异常调用 no_update 静默结束。",
			})
		}
		raw, _ := json.Marshal(pkg)
		_, err := s.db.Exec(
			s.rebind(`INSERT INTO bot_market_templates (template_id, name, avatar, role, tagline, payload_json, source, enabled, created_by, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'system', ?)
				ON CONFLICT (template_id) DO NOTHING`),
			"builtin-"+tpl.TemplateID, tpl.Name, tpl.Avatar, tpl.Role, tpl.Tagline, string(raw), "seed:"+tpl.TemplateID, nowMs,
		)
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLStore) CreateExportDraft(ctx context.Context, caller tenant.Principal, botID string, memories []string, skillNames []string, gettingStarted string) (ExportDraft, error) {
	pkg, err := s.ExportBotSpec(ctx, caller, botID, len(memories) == 0)
	if err != nil {
		return ExportDraft{}, err
	}
	if len(memories) > 0 {
		cleanMems := make([]string, 0, len(memories))
		for _, m := range memories {
			t := strings.TrimSpace(m)
			if t != "" {
				cleanMems = append(cleanMems, t)
			}
		}
		pkg.Memories = cleanMems
	}
	if len(skillNames) > 0 {
		pkg.Skills = []BotSpecSkill{}
		for _, sn := range skillNames {
			if sk, serr := s.GetVisibleSkillByName(ctx, caller, sn); serr == nil && sk.Scope == SkillScopeUser {
				pkg.Skills = append(pkg.Skills, BotSpecSkill{
					Name:        sk.Name,
					Description: sk.Description,
					Body:        sk.Body,
				})
			}
		}
	}
	if strings.TrimSpace(gettingStarted) != "" {
		pkg.GettingStarted = strings.TrimSpace(gettingStarted)
	}
	raw, err := json.Marshal(pkg)
	if err != nil {
		return ExportDraft{}, err
	}
	if len(raw) > MaxBotSpecBytes {
		return ExportDraft{}, ErrBotSpecTooLarge
	}
	draftID := "drf_" + strings.ReplaceAll(uuid.NewString()[:12], "-", "")
	nowMs := time.Now().UnixMilli()
	if _, err := s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_export_drafts (draft_id, bot_id, org_id, user_id, payload_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?)`),
		draftID, botID, caller.OrgID, caller.UserID, string(raw), nowMs,
	); err != nil {
		return ExportDraft{}, err
	}
	code, _ := s.GetBotShareCode(ctx, caller, botID)
	return ExportDraft{
		DraftID:     draftID,
		BotID:       botID,
		ShareCode:   FormatShareCode(code),
		Package:     pkg,
		CreatedAtMs: nowMs,
	}, nil
}

func (s *SQLStore) PublishBotShare(ctx context.Context, caller tenant.Principal, botID, draftID string) (string, BotSpecPackage, error) {
	var payloadRaw string
	var resolvedBotID string
	if strings.TrimSpace(draftID) != "" {
		err := s.db.QueryRowContext(
			ctx,
			s.rebind(`SELECT bot_id, payload_json FROM bot_export_drafts WHERE draft_id = ? AND org_id = ? AND user_id = ?`),
			strings.TrimSpace(draftID), caller.OrgID, caller.UserID,
		).Scan(&resolvedBotID, &payloadRaw)
		if errors.Is(err, sql.ErrNoRows) {
			return "", BotSpecPackage{}, ErrShareNotFound
		}
		if err != nil {
			return "", BotSpecPackage{}, err
		}
	} else {
		resolvedBotID = strings.TrimSpace(botID)
		pkg, err := s.ExportBotSpec(ctx, caller, resolvedBotID, false)
		if err != nil {
			return "", BotSpecPackage{}, err
		}
		raw, _ := json.Marshal(pkg)
		payloadRaw = string(raw)
	}

	var pkg BotSpecPackage
	_ = json.Unmarshal([]byte(payloadRaw), &pkg)
	nowMs := time.Now().UnixMilli()

	// Preserve existing share code if already published for this Bot (`bot-lite` parity: code stays stable, payload updates)
	var existingCode string
	_ = s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT share_code FROM bot_shares WHERE bot_id = ? AND org_id = ? AND user_id = ?`),
		resolvedBotID, caller.OrgID, caller.UserID,
	).Scan(&existingCode)

	if existingCode != "" {
		_, err := s.db.ExecContext(
			ctx,
			s.rebind(`UPDATE bot_shares SET payload_json = ?, updated_at_ms = ? WHERE share_code = ?`),
			payloadRaw, nowMs, existingCode,
		)
		return FormatShareCode(existingCode), pkg, err
	}

	for attempt := 0; attempt < 8; attempt++ {
		code := generateRawShareCode()
		_, err := s.db.ExecContext(
			ctx,
			s.rebind(`INSERT INTO bot_shares (share_code, bot_id, org_id, user_id, payload_json, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)`),
			code, resolvedBotID, caller.OrgID, caller.UserID, payloadRaw, nowMs,
		)
		if err == nil {
			return FormatShareCode(code), pkg, nil
		}
	}
	return "", BotSpecPackage{}, errors.New("failed to allocate unique share code")
}

func (s *SQLStore) GetBotShareCode(ctx context.Context, caller tenant.Principal, botID string) (string, error) {
	if _, err := s.GetBot(ctx, caller, botID); err != nil {
		return "", err
	}
	var code string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT share_code FROM bot_shares WHERE bot_id = ? AND org_id = ? AND user_id = ?`),
		botID, caller.OrgID, caller.UserID,
	).Scan(&code)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return FormatShareCode(code), err
}

func (s *SQLStore) RevokeBotShare(ctx context.Context, caller tenant.Principal, botID string) error {
	if _, err := s.GetBot(ctx, caller, botID); err != nil {
		return err
	}
	_, err := s.db.ExecContext(
		ctx,
		s.rebind(`DELETE FROM bot_shares WHERE bot_id = ? AND org_id = ? AND user_id = ?`),
		botID, caller.OrgID, caller.UserID,
	)
	return err
}

func (s *SQLStore) ResolveSharePackage(ctx context.Context, rawCode string) (BotSpecPackage, error) {
	code := NormalizeShareCode(rawCode)
	if len(code) != 8 {
		return BotSpecPackage{}, ErrShareNotFound
	}
	var payload string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT payload_json FROM bot_shares WHERE share_code = ?`),
		code,
	).Scan(&payload)
	if errors.Is(err, sql.ErrNoRows) {
		return BotSpecPackage{}, ErrShareNotFound
	}
	if err != nil {
		return BotSpecPackage{}, err
	}
	return ParseBotSpecPackage([]byte(payload))
}

func (s *SQLStore) ListMarketTemplates(ctx context.Context, includeDisabled bool) ([]MarketTemplate, error) {
	q := `SELECT template_id, name, avatar, role, tagline, payload_json, source, enabled, created_by, updated_at_ms
		FROM bot_market_templates`
	if !includeDisabled {
		q += ` WHERE enabled = 1`
	}
	q += ` ORDER BY CASE WHEN source LIKE 'seed:%' THEN 0 ELSE 1 END, updated_at_ms DESC`

	rows, err := s.db.QueryContext(ctx, s.rebind(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []MarketTemplate{}
	for rows.Next() {
		var item MarketTemplate
		var payload string
		var enInt int
		if err := rows.Scan(
			&item.TemplateID, &item.Name, &item.Avatar, &item.Role, &item.Tagline,
			&payload, &item.Source, &enInt, &item.CreatedBy, &item.UpdatedAtMs,
		); err != nil {
			return nil, err
		}
		item.Enabled = enInt != 0
		_ = json.Unmarshal([]byte(payload), &item.Package)
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *SQLStore) GetMarketTemplate(ctx context.Context, templateID string) (MarketTemplate, error) {
	var item MarketTemplate
	var payload string
	var enInt int
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT template_id, name, avatar, role, tagline, payload_json, source, enabled, created_by, updated_at_ms
			FROM bot_market_templates WHERE template_id = ?`),
		strings.TrimSpace(templateID),
	).Scan(
		&item.TemplateID, &item.Name, &item.Avatar, &item.Role, &item.Tagline,
		&payload, &item.Source, &enInt, &item.CreatedBy, &item.UpdatedAtMs,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return MarketTemplate{}, ErrMarketTemplateNotFound
	}
	if err != nil {
		return MarketTemplate{}, err
	}
	item.Enabled = enInt != 0
	_ = json.Unmarshal([]byte(payload), &item.Package)
	return item, nil
}

func (s *SQLStore) SaveMarketTemplateAdmin(ctx context.Context, templateID, tagline string, enabled bool, createdBy string, pkg BotSpecPackage) (MarketTemplate, error) {
	raw, err := json.Marshal(pkg)
	if err != nil {
		return MarketTemplate{}, err
	}
	validPkg, err := ParseBotSpecPackage(raw)
	if err != nil {
		return MarketTemplate{}, err
	}
	normalizedRaw, _ := json.Marshal(validPkg)
	id := strings.TrimSpace(templateID)
	if id == "" {
		id = "mkt_" + strings.ReplaceAll(uuid.NewString()[:10], "-", "")
	}
	tl := strings.TrimSpace(tagline)
	if tl == "" {
		tl = validPkg.Description
	}
	enInt := 0
	if enabled {
		enInt = 1
	}
	nowMs := time.Now().UnixMilli()
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_market_templates (template_id, name, avatar, role, tagline, payload_json, source, enabled, created_by, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, 'admin', ?, ?, ?)
			ON CONFLICT (template_id) DO UPDATE SET
				name = EXCLUDED.name,
				avatar = EXCLUDED.avatar,
				role = EXCLUDED.role,
				tagline = EXCLUDED.tagline,
				payload_json = EXCLUDED.payload_json,
				enabled = EXCLUDED.enabled,
				updated_at_ms = EXCLUDED.updated_at_ms`),
		id, validPkg.Name, validPkg.Avatar, validPkg.Role, tl, string(normalizedRaw), enInt, createdBy, nowMs,
	)
	if err != nil {
		return MarketTemplate{}, err
	}
	return s.GetMarketTemplate(ctx, id)
}

func (s *SQLStore) DeleteMarketTemplateAdmin(ctx context.Context, templateID string) error {
	_, err := s.db.ExecContext(ctx, s.rebind(`DELETE FROM bot_market_templates WHERE template_id = ?`), strings.TrimSpace(templateID))
	return err
}
