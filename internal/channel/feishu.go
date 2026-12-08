package channel

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/curu-labs/vbot-controld/internal/ecosystem"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

const defaultFeishuAPIBase = "https://open.feishu.cn"

// FeishuConfig stores an organization/user's Feishu self-built app credentials (encrypted at rest).
type FeishuConfig struct {
	OrgID             string `json:"org_id"`
	UserID            string `json:"user_id"`
	AppID             string `json:"app_id"`
	HasSecret         bool   `json:"has_secret"`
	SecretMask        string `json:"secret_mask,omitempty"`
	VerificationToken string `json:"verification_token,omitempty"`
	APIBaseURL        string `json:"api_base_url"`
	BoundOpenID       string `json:"bound_open_id,omitempty"`
	Away              bool   `json:"away"`
	UpdatedAtMs       int64  `json:"updated_at_ms"`
	appSecretCipher   string
}

type SaveFeishuConfigInput struct {
	AppID             string  `json:"app_id"`
	AppSecret         *string `json:"app_secret,omitempty"`
	VerificationToken string  `json:"verification_token,omitempty"`
	APIBaseURL        string  `json:"api_base_url,omitempty"`
}

type FeishuCardRecord struct {
	ApprovalID  string `json:"approval_id"`
	SessionID   string `json:"session_id"`
	OrgID       string `json:"org_id"`
	UserID      string `json:"user_id"`
	MessageID   string `json:"message_id"`
	Status      string `json:"status"` // pending | resolved_desktop | resolved_feishu
	UpdatedAtMs int64  `json:"updated_at_ms"`
}

// FeishuBridge manages Feishu private-chat bindings, event deduplication, outbound notifications,
// and bidirectional interactive approval card synchronization with VBot's Pending Hub.
type FeishuBridge struct {
	db         *sql.DB
	postgres   bool
	vault      *ecosystem.Vault
	httpClient *http.Client

	mu        sync.Mutex
	bindCodes map[string]bindTicket // 6-char code -> principal + expiry
	tokCache  map[string]cachedTenantToken
	scan      feishuScanRuntime
}

type bindTicket struct {
	caller  tenant.Principal
	expires time.Time
}

type cachedTenantToken struct {
	token   string
	expires time.Time
}

func NewFeishuBridge(db *sql.DB, postgres bool, vault *ecosystem.Vault, client *http.Client) (*FeishuBridge, error) {
	if db == nil {
		return nil, errors.New("feishu bridge requires non-nil *sql.DB")
	}
	if vault == nil {
		vault = ecosystem.NewVault("")
	}
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	b := &FeishuBridge{
		db:         db,
		postgres:   postgres,
		vault:      vault,
		httpClient: client,
		bindCodes:  make(map[string]bindTicket),
		tokCache:   make(map[string]cachedTenantToken),
	}
	if err := b.migrate(); err != nil {
		return nil, err
	}
	return b, nil
}

func (b *FeishuBridge) rebind(query string) string {
	if !b.postgres {
		return query
	}
	var sb strings.Builder
	sb.Grow(len(query) + 16)
	idx := 1
	for i := 0; i < len(query); i++ {
		if query[i] == '?' {
			sb.WriteByte('$')
			sb.WriteString(strconv.Itoa(idx))
			idx++
		} else {
			sb.WriteByte(query[i])
		}
	}
	return sb.String()
}

func (b *FeishuBridge) migrate() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS feishu_configs (
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			app_id TEXT NOT NULL,
			app_secret_cipher TEXT NOT NULL DEFAULT '',
			secret_mask TEXT NOT NULL DEFAULT '',
			verification_token TEXT NOT NULL DEFAULT '',
			api_base_url TEXT NOT NULL DEFAULT 'https://open.feishu.cn',
			bound_open_id TEXT NOT NULL DEFAULT '',
			away_mode INTEGER NOT NULL DEFAULT 0,
			updated_at_ms BIGINT NOT NULL,
			PRIMARY KEY (org_id, user_id)
		)`,
		`CREATE TABLE IF NOT EXISTS feishu_event_dedup (
			event_id TEXT PRIMARY KEY,
			created_at_ms BIGINT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS feishu_approval_cards (
			approval_id TEXT PRIMARY KEY,
			session_id TEXT NOT NULL,
			org_id TEXT NOT NULL,
			user_id TEXT NOT NULL,
			message_id TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'pending',
			updated_at_ms BIGINT NOT NULL
		)`,
	}
	for _, stmt := range stmts {
		if _, err := b.db.Exec(stmt); err != nil {
			return fmt.Errorf("migrate feishu tables: %w", err)
		}
	}
	b.ensureAwayColumn()
	return nil
}

func (b *FeishuBridge) SaveConfig(ctx context.Context, caller tenant.Principal, in SaveFeishuConfigInput) (FeishuConfig, error) {
	appID := strings.TrimSpace(in.AppID)
	if appID == "" {
		return FeishuConfig{}, errors.New("app_id is required")
	}
	apiBase := strings.TrimRight(strings.TrimSpace(in.APIBaseURL), "/")
	if apiBase == "" {
		apiBase = defaultFeishuAPIBase
	}

	cur, _ := b.GetConfig(ctx, caller)
	cipher := cur.appSecretCipher
	mask := cur.SecretMask
	if in.AppSecret != nil && strings.TrimSpace(*in.AppSecret) != "" {
		raw := strings.TrimSpace(*in.AppSecret)
		enc, err := b.vault.Encrypt(raw)
		if err != nil {
			return FeishuConfig{}, err
		}
		cipher = enc
		mask = ecosystem.MaskSecret(raw)
	}
	nowMs := time.Now().UnixMilli()
	vTok := strings.TrimSpace(in.VerificationToken)
	if vTok == "" {
		vTok = cur.VerificationToken
	}

	_, err := b.db.ExecContext(
		ctx,
		b.rebind(`INSERT INTO feishu_configs (org_id, user_id, app_id, app_secret_cipher, secret_mask, verification_token, api_base_url, bound_open_id, updated_at_ms)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (org_id, user_id) DO UPDATE SET app_id=EXCLUDED.app_id, app_secret_cipher=EXCLUDED.app_secret_cipher, secret_mask=EXCLUDED.secret_mask, verification_token=EXCLUDED.verification_token, api_base_url=EXCLUDED.api_base_url, updated_at_ms=EXCLUDED.updated_at_ms`),
		caller.OrgID, caller.UserID, appID, cipher, mask, vTok, apiBase, cur.BoundOpenID, nowMs,
	)
	if err != nil {
		return FeishuConfig{}, err
	}
	return b.GetConfig(ctx, caller)
}

func (b *FeishuBridge) GetConfig(ctx context.Context, caller tenant.Principal) (FeishuConfig, error) {
	var cfg FeishuConfig
	var awayInt int
	err := b.db.QueryRowContext(
		ctx,
		b.rebind(`SELECT org_id, user_id, app_id, app_secret_cipher, secret_mask, verification_token, api_base_url, bound_open_id, away_mode, updated_at_ms FROM feishu_configs WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	).Scan(&cfg.OrgID, &cfg.UserID, &cfg.AppID, &cfg.appSecretCipher, &cfg.SecretMask, &cfg.VerificationToken, &cfg.APIBaseURL, &cfg.BoundOpenID, &awayInt, &cfg.UpdatedAtMs)
	if errors.Is(err, sql.ErrNoRows) {
		return FeishuConfig{OrgID: caller.OrgID, UserID: caller.UserID, APIBaseURL: defaultFeishuAPIBase}, nil
	}
	if err != nil {
		return FeishuConfig{}, err
	}
	cfg.HasSecret = cfg.appSecretCipher != ""
	cfg.Away = awayInt != 0
	return cfg, nil
}

// GenerateBindCode creates a 10-minute one-time 6-hex-char code (`绑定 a1b2c3`) so a Feishu DM user
// can securely bind their `open_id` to their VBot `(org_id, user_id)` account (`0006` §3).
func (b *FeishuBridge) GenerateBindCode(caller tenant.Principal) string {
	var raw [3]byte
	_, _ = rand.Read(raw[:])
	code := strings.ToUpper(hex.EncodeToString(raw[:]))
	b.mu.Lock()
	b.bindCodes[code] = bindTicket{caller: caller, expires: time.Now().Add(10 * time.Minute)}
	b.mu.Unlock()
	return code
}

func (b *FeishuBridge) RedeemBindCode(ctx context.Context, code, openID string) (tenant.Principal, bool) {
	clean := strings.ToUpper(strings.TrimSpace(code))
	b.mu.Lock()
	ticket, ok := b.bindCodes[clean]
	if ok {
		delete(b.bindCodes, clean)
	}
	b.mu.Unlock()
	if !ok || time.Now().After(ticket.expires) || strings.TrimSpace(openID) == "" {
		return tenant.Principal{}, false
	}
	_, _ = b.db.ExecContext(
		ctx,
		b.rebind(`UPDATE feishu_configs SET bound_open_id = ?, updated_at_ms = ? WHERE org_id = ? AND user_id = ?`),
		strings.TrimSpace(openID), time.Now().UnixMilli(), ticket.caller.OrgID, ticket.caller.UserID,
	)
	return ticket.caller, true
}

func (b *FeishuBridge) LookupPrincipalByOpenID(ctx context.Context, appID, openID string) (tenant.Principal, bool) {
	if openID == "" {
		return tenant.Principal{}, false
	}
	var orgID, userID string
	var err error
	if appID != "" {
		err = b.db.QueryRowContext(
			ctx,
			b.rebind(`SELECT org_id, user_id FROM feishu_configs WHERE app_id = ? AND bound_open_id = ? LIMIT 1`),
			appID, openID,
		).Scan(&orgID, &userID)
	} else {
		err = b.db.QueryRowContext(
			ctx,
			b.rebind(`SELECT org_id, user_id FROM feishu_configs WHERE bound_open_id = ? LIMIT 1`),
			openID,
		).Scan(&orgID, &userID)
	}
	if err != nil || orgID == "" {
		return tenant.Principal{}, false
	}
	return tenant.Principal{OrgID: orgID, UserID: userID}, true
}

// MarkEventSeen returns `true` the first time `eventID` is seen, and `false` on duplicate retries.
func (b *FeishuBridge) MarkEventSeen(ctx context.Context, eventID string) bool {
	if eventID == "" {
		return true
	}
	res, err := b.db.ExecContext(
		ctx,
		b.rebind(`INSERT INTO feishu_event_dedup (event_id, created_at_ms) VALUES (?, ?) ON CONFLICT (event_id) DO NOTHING`),
		eventID, time.Now().UnixMilli(),
	)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n > 0
}

func (b *FeishuBridge) tenantAccessToken(ctx context.Context, cfg FeishuConfig) (string, error) {
	if cfg.AppID == "" || cfg.appSecretCipher == "" {
		return "", errors.New("feishu app_id or app_secret is not configured")
	}
	b.mu.Lock()
	if cached, ok := b.tokCache[cfg.AppID]; ok && time.Now().Before(cached.expires) {
		b.mu.Unlock()
		return cached.token, nil
	}
	b.mu.Unlock()

	secret, err := b.vault.Decrypt(cfg.appSecretCipher)
	if err != nil {
		return "", err
	}
	body, _ := json.Marshal(map[string]string{
		"app_id":     cfg.AppID,
		"app_secret": secret,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.APIBaseURL+"/open-apis/auth/v3/tenant_access_token/internal", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	var parsed struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
		Expire            int    `json:"expire"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&parsed); err != nil {
		return "", err
	}
	if parsed.Code != 0 || parsed.TenantAccessToken == "" {
		return "", fmt.Errorf("feishu auth error (%d): %s", parsed.Code, parsed.Msg)
	}
	ttl := time.Duration(parsed.Expire-60) * time.Second
	if ttl <= 0 {
		ttl = 30 * time.Minute
	}
	b.mu.Lock()
	b.tokCache[cfg.AppID] = cachedTenantToken{token: parsed.TenantAccessToken, expires: time.Now().Add(ttl)}
	b.mu.Unlock()
	return parsed.TenantAccessToken, nil
}

// SendPrivateText pushes a message directly to the user's bound Feishu `open_id` (`notify_feishu`).
func (b *FeishuBridge) SendPrivateText(ctx context.Context, caller tenant.Principal, botName, text string) error {
	cfg, err := b.GetConfig(ctx, caller)
	if err != nil {
		return err
	}
	if cfg.BoundOpenID == "" {
		return errors.New("feishu account is not bound yet (generate a bind code in VBot settings)")
	}
	tok, err := b.tenantAccessToken(ctx, cfg)
	if err != nil {
		return err
	}
	prefix := ""
	if botName != "" {
		prefix = fmt.Sprintf("【%s】", botName)
	}
	contentBytes, _ := json.Marshal(map[string]string{"text": prefix + text})
	payload, _ := json.Marshal(map[string]string{
		"receive_id": cfg.BoundOpenID,
		"msg_type":   "text",
		"content":    string(contentBytes),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.APIBaseURL+"/open-apis/im/v1/messages?receive_id_type=open_id", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("feishu send message HTTP %d: %s", resp.StatusCode, string(raw))
	}
	return nil
}

// PushApprovalCard sends an interactive approval card to Feishu and stores `message_id` in SQL
// so resolving it on EITHER Desktop or Feishu updates the card state idempotently (`0006` §5).
func (b *FeishuBridge) PushApprovalCard(ctx context.Context, caller tenant.Principal, sessionID, approvalID, botName, toolName, reason string) (string, error) {
	cfg, err := b.GetConfig(ctx, caller)
	if err != nil || cfg.BoundOpenID == "" || !cfg.HasSecret {
		return "", nil
	}
	tok, err := b.tenantAccessToken(ctx, cfg)
	if err != nil {
		return "", err
	}
	card := map[string]any{
		"header": map[string]any{
			"title": map[string]any{"tag": "plain_text", "content": fmt.Sprintf("待审批 · %s (%s)", botName, toolName)},
		},
		"elements": []map[string]any{
			{
				"tag":     "markdown",
				"content": reason,
			},
			{
				"tag": "action",
				"actions": []map[string]any{
					{
						"tag":  "button",
						"type": "primary",
						"text": map[string]any{"tag": "plain_text", "content": "批准执行"},
						"value": map[string]any{
							"approval_id": approvalID,
							"session_id":  sessionID,
							"decision":    "allow_once",
						},
					},
					{
						"tag":  "button",
						"type": "danger",
						"text": map[string]any{"tag": "plain_text", "content": "拒绝"},
						"value": map[string]any{
							"approval_id": approvalID,
							"session_id":  sessionID,
							"decision":    "deny",
						},
					},
				},
			},
		},
	}
	cardBytes, _ := json.Marshal(card)
	payload, _ := json.Marshal(map[string]string{
		"receive_id": cfg.BoundOpenID,
		"msg_type":   "interactive",
		"content":    string(cardBytes),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.APIBaseURL+"/open-apis/im/v1/messages?receive_id_type=open_id", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var res struct {
		Data struct {
			MessageID string `json:"message_id"`
		} `json:"data"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&res)
	if res.Data.MessageID != "" {
		_, _ = b.db.ExecContext(
			ctx,
			b.rebind(`INSERT INTO feishu_approval_cards (approval_id, session_id, org_id, user_id, message_id, status, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, 'pending', ?)
				ON CONFLICT (approval_id) DO UPDATE SET message_id=EXCLUDED.message_id, updated_at_ms=EXCLUDED.updated_at_ms`),
			approvalID, sessionID, caller.OrgID, caller.UserID, res.Data.MessageID, time.Now().UnixMilli(),
		)
	}
	return res.Data.MessageID, nil
}

// SyncCardResolved updates a previously pushed Feishu approval card when resolved in Desktop or Feishu,
// graying out action buttons and displaying where it was handled (`resolved_desktop` vs `resolved_feishu`).
func (b *FeishuBridge) SyncCardResolved(ctx context.Context, approvalID, resolvedBy, decision string) {
	if b == nil || approvalID == "" {
		return
	}
	var rec FeishuCardRecord
	err := b.db.QueryRowContext(
		ctx,
		b.rebind(`SELECT approval_id, session_id, org_id, user_id, message_id, status, updated_at_ms FROM feishu_approval_cards WHERE approval_id = ?`),
		approvalID,
	).Scan(&rec.ApprovalID, &rec.SessionID, &rec.OrgID, &rec.UserID, &rec.MessageID, &rec.Status, &rec.UpdatedAtMs)
	if err != nil || rec.MessageID == "" {
		return
	}
	newStatus := "resolved_" + resolvedBy
	_, _ = b.db.ExecContext(
		ctx,
		b.rebind(`UPDATE feishu_approval_cards SET status = ?, updated_at_ms = ? WHERE approval_id = ?`),
		newStatus, time.Now().UnixMilli(), approvalID,
	)

	caller := tenant.Principal{OrgID: rec.OrgID, UserID: rec.UserID}
	cfg, err := b.GetConfig(ctx, caller)
	if err != nil || !cfg.HasSecret {
		return
	}
	tok, err := b.tenantAccessToken(ctx, cfg)
	if err != nil {
		return
	}
	note := fmt.Sprintf("✓ 已在%s处理（%s）", map[string]string{"desktop": "桌面端", "feishu": "飞书端"}[resolvedBy], decision)
	updatedCard, _ := json.Marshal(map[string]any{
		"header": map[string]any{
			"title": map[string]any{"tag": "plain_text", "content": note},
		},
		"elements": []map[string]any{
			{"tag": "markdown", "content": note},
		},
	})
	body, _ := json.Marshal(map[string]string{"content": string(updatedCard)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPatch, cfg.APIBaseURL+"/open-apis/im/v1/messages/"+rec.MessageID, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err == nil && resp != nil {
		_ = resp.Body.Close()
	}
}

func (b *FeishuBridge) CardStatus(ctx context.Context, approvalID string) string {
	var status string
	_ = b.db.QueryRowContext(
		ctx,
		b.rebind(`SELECT status FROM feishu_approval_cards WHERE approval_id = ?`),
		approvalID,
	).Scan(&status)
	return status
}

func (b *FeishuBridge) GetCardRecord(ctx context.Context, gateID string) (FeishuCardRecord, bool) {
	if b == nil || strings.TrimSpace(gateID) == "" {
		return FeishuCardRecord{}, false
	}
	var rec FeishuCardRecord
	err := b.db.QueryRowContext(
		ctx,
		b.rebind(`SELECT approval_id, session_id, org_id, user_id, message_id, status, updated_at_ms FROM feishu_approval_cards WHERE approval_id = ?`),
		strings.TrimSpace(gateID),
	).Scan(&rec.ApprovalID, &rec.SessionID, &rec.OrgID, &rec.UserID, &rec.MessageID, &rec.Status, &rec.UpdatedAtMs)
	return rec, err == nil
}

// VerifyWebhookToken validates `header.token` / `token` when `verification_token` is configured for `(org_id, user_id)` or `app_id`.
func (b *FeishuBridge) VerifyWebhookToken(ctx context.Context, caller *tenant.Principal, appID, incomingToken string) bool {
	if b == nil {
		return false
	}
	var expected string
	if caller != nil && caller.UserID != "" {
		_ = b.db.QueryRowContext(
			ctx,
			b.rebind(`SELECT verification_token FROM feishu_configs WHERE org_id = ? AND user_id = ?`),
			caller.OrgID, caller.UserID,
		).Scan(&expected)
	} else if strings.TrimSpace(appID) != "" {
		_ = b.db.QueryRowContext(
			ctx,
			b.rebind(`SELECT verification_token FROM feishu_configs WHERE app_id = ? AND verification_token <> '' LIMIT 1`),
			strings.TrimSpace(appID),
		).Scan(&expected)
	}
	expected = strings.TrimSpace(expected)
	if expected == "" {
		return true
	}
	got := strings.TrimSpace(incomingToken)
	return len(got) == len(expected) && subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1
}

// PushQuestionCard pushes an interactive `AskUserQuestion` card to Feishu so users can answer
// clarifying option questions directly from mobile Feishu DM (`G7` dual-channel parity).
func (b *FeishuBridge) PushQuestionCard(ctx context.Context, caller tenant.Principal, sessionID, questionID, botName string, rawArgs json.RawMessage) (string, error) {
	cfg, err := b.GetConfig(ctx, caller)
	if err != nil || cfg.BoundOpenID == "" || !cfg.HasSecret {
		return "", nil
	}
	tok, err := b.tenantAccessToken(ctx, cfg)
	if err != nil {
		return "", err
	}

	var parsed struct {
		Questions []struct {
			Header   string `json:"header"`
			Question string `json:"question"`
			Options  []struct {
				Label string `json:"label"`
			} `json:"options"`
		} `json:"questions"`
	}
	_ = json.Unmarshal(rawArgs, &parsed)

	qPrompt := "AI 同事请教你的确认意见"
	qKey := "default"
	var actionButtons []map[string]any
	if len(parsed.Questions) > 0 {
		q0 := parsed.Questions[0]
		if strings.TrimSpace(q0.Question) != "" {
			qPrompt = strings.TrimSpace(q0.Question)
		}
		if strings.TrimSpace(q0.Header) != "" {
			qKey = strings.TrimSpace(q0.Header)
		} else if strings.TrimSpace(q0.Question) != "" {
			qKey = strings.TrimSpace(q0.Question)
		}
		for i, opt := range q0.Options {
			if i >= 6 || strings.TrimSpace(opt.Label) == "" {
				continue
			}
			btnType := "default"
			if i == 0 {
				btnType = "primary"
			}
			actionButtons = append(actionButtons, map[string]any{
				"tag":  "button",
				"type": btnType,
				"text": map[string]any{"tag": "plain_text", "content": opt.Label},
				"value": map[string]any{
					"question_id":  questionID,
					"session_id":   sessionID,
					"question_key": qKey,
					"answer":       opt.Label,
				},
			})
		}
	}

	elements := []map[string]any{
		{"tag": "markdown", "content": qPrompt},
	}
	if len(actionButtons) > 0 {
		elements = append(elements, map[string]any{
			"tag":     "action",
			"actions": actionButtons,
		})
	}
	cardBytes, _ := json.Marshal(map[string]any{
		"header": map[string]any{
			"title": map[string]any{"tag": "plain_text", "content": fmt.Sprintf("待确认问题 · %s", botName)},
		},
		"elements": elements,
	})
	payload, _ := json.Marshal(map[string]string{
		"receive_id": cfg.BoundOpenID,
		"msg_type":   "interactive",
		"content":    string(cardBytes),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.APIBaseURL+"/open-apis/im/v1/messages?receive_id_type=open_id", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var res struct {
		Data struct {
			MessageID string `json:"message_id"`
		} `json:"data"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&res)
	if res.Data.MessageID != "" {
		_, _ = b.db.ExecContext(
			ctx,
			b.rebind(`INSERT INTO feishu_approval_cards (approval_id, session_id, org_id, user_id, message_id, status, updated_at_ms)
				VALUES (?, ?, ?, ?, ?, 'pending', ?)
				ON CONFLICT (approval_id) DO UPDATE SET message_id=EXCLUDED.message_id, updated_at_ms=EXCLUDED.updated_at_ms`),
			questionID, sessionID, caller.OrgID, caller.UserID, res.Data.MessageID, time.Now().UnixMilli(),
		)
	}
	return res.Data.MessageID, nil
}
