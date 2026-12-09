package ecosystem

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/curu-labs/vbot-controld/internal/tenant"
)

// Cursor PKCE Login & Grok Bot Link Importer (`VBOT-8` parity with `bot-lite/control/internal/cursor` + `api/{cursor,grok}.go`):
// Includes all 3 mandatory VBot architectural upgrades over `bot-lite`:
// 1. Cursor access_token / refresh_token / PKCE verifier are AES-256-GCM Vault-encrypted at rest (`access_cipher`, `refresh_cipher`, `verifier_cipher`).
// 2. Pending sign-in state lives in SQL (`cursor_pending_logins`), surviving pod restarts and multi-replica load balancing.
// 3. Strictly isolated by `(org_id, user_id)` so users never see or share each other's Cursor sessions.

const (
	DefaultCursorAPIBase       = "https://api2.cursor.sh"
	DefaultCursorLoginPage     = "https://cursor.com/loginDeepControl"
	DefaultCursorCLIClientID   = "KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB"
	DefaultXAIBase             = "https://x.ai"
	cursorImportDetailsPath    = "/aiserver.v1.GrokBotService/GetGrokBotTemplateImportDetails"
	CursorSignInWindow         = 10 * time.Minute
	cursorMaxResponseBytes     = 4 << 20
)

var (
	ErrCursorNotConnected = errors.New("请先在「个人设置 → 账号与连接」中连接你的 Cursor 账号后再导入 Grok 岗位链接")
	ErrCursorUnauthorized = errors.New("Cursor 登录已过期或失效，请重新连接 Cursor 账号")
	ErrCursorPlanRequired = errors.New("该 Cursor 账号没有 Grok Bot 权限（需要 Ultra 或 Premium 团队席位）")
	ErrGrokNotShared      = errors.New("该 Grok 岗位没有公开分享配置")
	ErrGrokBadLink        = errors.New("无法识别的 Grok 岗位链接（支持 x.ai/bot/、grokbot:// 及市场岗位地址）")
	ErrGrokCardMissing    = errors.New("没有在 x.ai 上找到这个岗位")
	ErrGrokBadAnswer      = errors.New("Cursor / x.ai 返回内容无法识别，可能是外部接口已变化")

	grokShareIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{21}$`)
	grokSlugRe    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,79}$`)
	grokHexColor  = regexp.MustCompile(`(?i)^#[0-9a-f]{3,8}$`)
	grokAddHrefRe = regexp.MustCompile(`"addHref"\s*:\s*"/bot/([A-Za-z0-9_-]{21})"`)
	grokBotPathRe = regexp.MustCompile(`/bot/([A-Za-z0-9_-]{21})`)
	grokCtrlRe    = regexp.MustCompile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
	cursorPlanRe  = regexp.MustCompile(`(?i)requires an ultra|premium .*seat|ERROR_UNAUTHORIZED`)
	cursorUnauth  = regexp.MustCompile(`ERROR_NOT_LOGGED_IN`)
	grokSlugSanRe = regexp.MustCompile(`[^a-z0-9]+`)
)

type CursorEndpoints struct {
	APIBase           string
	LoginPage         string
	ClientID          string
	XAIBase           string
	AllowInsecureBlob bool
	HTTPClient        *http.Client
}

type CursorStatus struct {
	SignedIn bool   `json:"signed_in"`
	Waiting  bool   `json:"waiting"`
	LoginURL string `json:"login_url,omitempty"`
	Error    string `json:"error,omitempty"`
}

type GrokCard struct {
	ShareID     string `json:"share_id"`
	Name        string `json:"name"`
	Creator     string `json:"creator,omitempty"`
	Description string `json:"description,omitempty"`
	Color       string `json:"color,omitempty"`
	URL         string `json:"url"`
	Slug        string `json:"slug,omitempty"`
}

type GrokExportSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Body        string `json:"body"`
}

type GrokExportPkg struct {
	Format         string            `json:"format"`
	Name           string            `json:"name"`
	Description    string            `json:"description"`
	Instructions   string            `json:"instructions"`
	GettingStarted string            `json:"getting_started,omitempty"`
	Skills         []GrokExportSkill `json:"skills"`
	Routines       []json.RawMessage `json:"routines"`
	Plugins        []json.RawMessage `json:"plugins"`
	Memories       []string          `json:"memories"`
}

func (s *AppStore) SetCursorEndpoints(ep CursorEndpoints) {
	s.mu.Lock()
	s.cursorEndpoints = ep
	s.mu.Unlock()
}

func (s *AppStore) resolveCursorEndpoints() CursorEndpoints {
	s.mu.Lock()
	ep := s.cursorEndpoints
	s.mu.Unlock()
	if strings.TrimSpace(ep.APIBase) == "" {
		ep.APIBase = DefaultCursorAPIBase
	}
	ep.APIBase = strings.TrimRight(strings.TrimSpace(ep.APIBase), "/")
	if strings.TrimSpace(ep.LoginPage) == "" {
		ep.LoginPage = DefaultCursorLoginPage
	}
	if strings.TrimSpace(ep.ClientID) == "" {
		ep.ClientID = DefaultCursorCLIClientID
	}
	if strings.TrimSpace(ep.XAIBase) == "" {
		ep.XAIBase = DefaultXAIBase
	}
	ep.XAIBase = strings.TrimRight(strings.TrimSpace(ep.XAIBase), "/")
	if ep.HTTPClient == nil {
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.Proxy = http.ProxyFromEnvironment
		tr.TLSHandshakeTimeout = 15 * time.Second
		ep.HTTPClient = &http.Client{
			Timeout:   30 * time.Second,
			Transport: tr,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	return ep
}

// ParseGrokLink recognizes `https://x.ai/bot/<id>`, `grokbot://...?id=<id>`,
// `https://x.ai/bot/marketplace/bots/<slug>`, and bare 21-char share IDs.
func ParseGrokLink(raw string) (shareID, slug string, err error) {
	trimmed := strings.TrimSpace(raw)
	if grokShareIDRe.MatchString(trimmed) {
		return trimmed, "", nil
	}
	u, perr := url.Parse(trimmed)
	if perr != nil {
		return "", "", ErrGrokBadLink
	}
	switch strings.ToLower(u.Scheme) {
	case "grokbot":
		if id := u.Query().Get("id"); grokShareIDRe.MatchString(id) {
			return id, "", nil
		}
	case "https", "http":
		h := strings.ToLower(u.Hostname())
		if u.Scheme == "http" && h != "127.0.0.1" && h != "localhost" {
			break
		}
		if u.Scheme == "https" && h != "x.ai" && h != "www.x.ai" {
			break
		}
		parts := strings.Split(strings.Trim(u.Path, "/"), "/")
		if len(parts) == 4 && parts[0] == "bot" && parts[1] == "marketplace" && parts[2] == "bots" && grokSlugRe.MatchString(parts[3]) {
			return "", parts[3], nil
		}
		if len(parts) == 2 && parts[0] == "bot" && grokShareIDRe.MatchString(parts[1]) {
			return parts[1], "", nil
		}
	}
	return "", "", ErrGrokBadLink
}

func (s *AppStore) StartCursorSignIn(ctx context.Context, caller tenant.Principal) (string, error) {
	ep := s.resolveCursorEndpoints()
	var rawVerifier [32]byte
	if _, err := rand.Read(rawVerifier[:]); err != nil {
		return "", err
	}
	verifier := base64.RawURLEncoding.EncodeToString(rawVerifier[:])
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])

	var id [16]byte
	_, _ = rand.Read(id[:])
	id[6] = id[6]&0x0f | 0x40
	id[8] = id[8]&0x3f | 0x80
	loginUUID := fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:])

	q := url.Values{
		"challenge":      {challenge},
		"uuid":           {loginUUID},
		"mode":           {"login"},
		"redirectTarget": {"cli"},
	}
	loginURL := ep.LoginPage + "?" + q.Encode()

	verifierCipher, err := s.vault.Encrypt(verifier)
	if err != nil {
		return "", err
	}
	nowMs := time.Now().UnixMilli()
	// Opportunistically reap expired pending rows (> 10m)
	_, _ = s.db.ExecContext(
		ctx,
		s.rebind(`DELETE FROM cursor_pending_logins WHERE started_at_ms < ? AND last_error = ''`),
		time.Now().Add(-CursorSignInWindow).UnixMilli(),
	)
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO cursor_pending_logins (org_id, user_id, login_uuid, verifier_cipher, login_url, started_at_ms, last_error)
			VALUES (?, ?, ?, ?, ?, ?, '')
			ON CONFLICT (org_id, user_id) DO UPDATE SET
				login_uuid = EXCLUDED.login_uuid,
				verifier_cipher = EXCLUDED.verifier_cipher,
				login_url = EXCLUDED.login_url,
				started_at_ms = EXCLUDED.started_at_ms,
				last_error = ''`),
		caller.OrgID, caller.UserID, loginUUID, verifierCipher, loginURL, nowMs,
	)
	if err != nil {
		return "", err
	}
	return loginURL, nil
}

func (s *AppStore) GetCursorStatus(ctx context.Context, caller tenant.Principal) (CursorStatus, error) {
	var loginUUID, verifierCipher, loginURL, lastErr string
	var startedMs int64
	perr := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT login_uuid, verifier_cipher, login_url, started_at_ms, last_error
			FROM cursor_pending_logins WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	).Scan(&loginUUID, &verifierCipher, &loginURL, &startedMs, &lastErr)

	waiting := false
	if perr == nil && loginUUID != "" && verifierCipher != "" && lastErr == "" {
		if time.Since(time.UnixMilli(startedMs)) > CursorSignInWindow {
			lastErr = "Cursor 登录超时，请重新发起连接"
			_, _ = s.db.ExecContext(
				ctx,
				s.rebind(`UPDATE cursor_pending_logins SET login_uuid = '', verifier_cipher = '', last_error = ? WHERE org_id = ? AND user_id = ?`),
				lastErr, caller.OrgID, caller.UserID,
			)
		} else if verifier, derr := s.vault.Decrypt(verifierCipher); derr == nil && verifier != "" {
			access, refresh, stillWaiting, pollErr := s.pollCursorAuth(ctx, loginUUID, verifier)
			if stillWaiting {
				waiting = true
			} else if pollErr != nil {
				lastErr = pollErr.Error()
				_, _ = s.db.ExecContext(
					ctx,
					s.rebind(`UPDATE cursor_pending_logins SET login_uuid = '', verifier_cipher = '', last_error = ? WHERE org_id = ? AND user_id = ?`),
					lastErr, caller.OrgID, caller.UserID,
				)
			} else if serr := s.saveEncryptedCursorSession(ctx, caller, access, refresh); serr != nil {
				lastErr = "保存加密登录态失败"
			} else {
				_, _ = s.db.ExecContext(
					ctx,
					s.rebind(`DELETE FROM cursor_pending_logins WHERE org_id = ? AND user_id = ?`),
					caller.OrgID, caller.UserID,
				)
			}
		}
	}

	signedIn := s.hasCursorSession(ctx, caller)
	out := CursorStatus{
		SignedIn: signedIn,
		Waiting:  waiting,
	}
	if waiting {
		out.LoginURL = loginURL
	}
	if !signedIn && !waiting && lastErr != "" {
		out.Error = lastErr
	}
	return out, nil
}

func (s *AppStore) SignOutCursor(ctx context.Context, caller tenant.Principal) error {
	_, _ = s.db.ExecContext(
		ctx,
		s.rebind(`DELETE FROM cursor_pending_logins WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	)
	_, err := s.db.ExecContext(
		ctx,
		s.rebind(`DELETE FROM cursor_sessions WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	)
	return err
}

func (s *AppStore) hasCursorSession(ctx context.Context, caller tenant.Principal) bool {
	var cipher string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT access_cipher FROM cursor_sessions WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	).Scan(&cipher)
	return err == nil && cipher != ""
}

func (s *AppStore) saveEncryptedCursorSession(ctx context.Context, caller tenant.Principal, access, refresh string) error {
	accCipher, err := s.vault.Encrypt(strings.TrimSpace(access))
	if err != nil {
		return err
	}
	refCipher := ""
	if strings.TrimSpace(refresh) != "" {
		refCipher, err = s.vault.Encrypt(strings.TrimSpace(refresh))
		if err != nil {
			return err
		}
	}
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO cursor_sessions (org_id, user_id, access_cipher, refresh_cipher, updated_at_ms)
			VALUES (?, ?, ?, ?, ?)
			ON CONFLICT (org_id, user_id) DO UPDATE SET
				access_cipher = EXCLUDED.access_cipher,
				refresh_cipher = EXCLUDED.refresh_cipher,
				updated_at_ms = EXCLUDED.updated_at_ms`),
		caller.OrgID, caller.UserID, accCipher, refCipher, time.Now().UnixMilli(),
	)
	return err
}

func (s *AppStore) getDecryptedCursorSession(ctx context.Context, caller tenant.Principal) (string, string, error) {
	var accCipher, refCipher string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT access_cipher, refresh_cipher FROM cursor_sessions WHERE org_id = ? AND user_id = ?`),
		caller.OrgID, caller.UserID,
	).Scan(&accCipher, &refCipher)
	if errors.Is(err, sql.ErrNoRows) || accCipher == "" {
		return "", "", ErrCursorNotConnected
	}
	if err != nil {
		return "", "", err
	}
	access, err := s.vault.Decrypt(accCipher)
	if err != nil {
		return "", "", ErrCursorUnauthorized
	}
	var refresh string
	if refCipher != "" {
		refresh, _ = s.vault.Decrypt(refCipher)
	}
	return access, refresh, nil
}

func (s *AppStore) withCursorToken(ctx context.Context, caller tenant.Principal, fn func(accessToken string) error) error {
	access, refresh, err := s.getDecryptedCursorSession(ctx, caller)
	if err != nil {
		return err
	}
	renew := func() bool {
		newAcc, newRef, rerr := s.renewCursorToken(ctx, refresh)
		if rerr != nil {
			return false
		}
		access, refresh = newAcc, newRef
		_ = s.saveEncryptedCursorSession(ctx, caller, newAcc, newRef)
		return true
	}
	if cursorJWTExpired(access, time.Now()) && !renew() {
		_ = s.SignOutCursor(ctx, caller)
		return ErrCursorUnauthorized
	}
	err = fn(access)
	if errors.Is(err, ErrCursorUnauthorized) {
		if renew() {
			err = fn(access)
		}
		if errors.Is(err, ErrCursorUnauthorized) {
			_ = s.SignOutCursor(ctx, caller)
		}
	}
	return err
}

func cursorJWTExpired(token string, now time.Time) bool {
	parts := strings.Split(token, ".")
	if len(parts) < 2 {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return false
	}
	var p struct {
		Exp float64 `json:"exp"`
	}
	if json.Unmarshal(raw, &p) != nil || p.Exp == 0 {
		return false
	}
	return int64(p.Exp) <= now.Unix()
}

func parseCursorTokenPair(data []byte) (string, string) {
	var m map[string]any
	if json.Unmarshal(data, &m) != nil {
		return "", ""
	}
	pick := func(keys ...string) string {
		for _, k := range keys {
			if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
				return strings.TrimSpace(v)
			}
		}
		return ""
	}
	return pick("accessToken", "access_token"), pick("refreshToken", "refresh_token")
}

func (s *AppStore) cursorSend(ctx context.Context, method, fullURL string, body any, bearer string, extra map[string]string) (int, []byte, error) {
	ep := s.resolveCursorEndpoints()
	var payload []byte
	if body != nil {
		payload, _ = json.Marshal(body)
	}
	var reader io.Reader
	if payload != nil {
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, fullURL, reader)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range extra {
		req.Header.Set(k, v)
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := ep.HTTPClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, cursorMaxResponseBytes+1))
	if err != nil {
		return resp.StatusCode, nil, err
	}
	if len(data) > cursorMaxResponseBytes {
		return resp.StatusCode, nil, errors.New("响应体超过 4MB 上限")
	}
	return resp.StatusCode, data, nil
}

func (s *AppStore) pollCursorAuth(ctx context.Context, loginUUID, verifier string) (string, string, bool, error) {
	ep := s.resolveCursorEndpoints()
	cliHdr := map[string]string{"x-cursor-client-type": "cli"}
	code, data, err := s.cursorSend(ctx, http.MethodPost, ep.APIBase+"/auth/poll", map[string]string{
		"uuid":     loginUUID,
		"verifier": verifier,
	}, "", cliHdr)
	if err != nil {
		return "", "", true, err
	}
	if code == http.StatusNotFound || code == http.StatusMethodNotAllowed {
		q := url.Values{"uuid": {loginUUID}, "verifier": {verifier}}
		code, data, err = s.cursorSend(ctx, http.MethodGet, ep.APIBase+"/auth/poll?"+q.Encode(), nil, "", cliHdr)
		if err != nil {
			return "", "", true, err
		}
	}
	if code == http.StatusNotFound {
		return "", "", true, nil
	}
	if code != http.StatusOK {
		return "", "", false, fmt.Errorf("Cursor 拒绝了本次登录（HTTP %d）", code)
	}
	acc, ref := parseCursorTokenPair(data)
	if acc == "" {
		return "", "", false, ErrGrokBadAnswer
	}
	return acc, ref, false, nil
}

func (s *AppStore) renewCursorToken(ctx context.Context, refresh string) (string, string, error) {
	if strings.TrimSpace(refresh) == "" {
		return "", "", ErrCursorUnauthorized
	}
	ep := s.resolveCursorEndpoints()
	code, data, err := s.cursorSend(ctx, http.MethodPost, ep.APIBase+"/oauth/token", map[string]string{
		"grant_type":    "refresh_token",
		"client_id":     ep.ClientID,
		"refresh_token": refresh,
	}, "", map[string]string{"x-cursor-client-type": "cli"})
	if err != nil || code != http.StatusOK {
		return "", "", ErrCursorUnauthorized
	}
	acc, ref := parseCursorTokenPair(data)
	if acc == "" {
		return "", "", ErrCursorUnauthorized
	}
	if ref == "" {
		ref = refresh
	}
	return acc, ref, nil
}

// FetchGrokBotFromLink resolves any of the 3 supported Grok Bot link formats into a card + `vcoderbot.grok/1` package JSON.
func (s *AppStore) FetchGrokBotFromLink(ctx context.Context, caller tenant.Principal, rawLink string) (GrokCard, GrokExportPkg, []byte, error) {
	if !s.hasCursorSession(ctx, caller) {
		return GrokCard{}, GrokExportPkg{}, nil, ErrCursorNotConnected
	}
	shareID, slug, err := ParseGrokLink(rawLink)
	if err != nil {
		return GrokCard{}, GrokExportPkg{}, nil, err
	}
	ep := s.resolveCursorEndpoints()
	var card GrokCard
	if shareID != "" {
		card, err = s.fetchGrokCardByID(ctx, ep, shareID)
	} else {
		card, err = s.fetchGrokCardBySlug(ctx, ep, slug)
	}
	if err != nil {
		return card, GrokExportPkg{}, nil, err
	}

	var recipe map[string]any
	err = s.withCursorToken(ctx, caller, func(access string) error {
		var ferr error
		recipe, ferr = s.fetchCursorRecipe(ctx, ep, access, card.ShareID)
		return ferr
	})
	if err != nil {
		return card, GrokExportPkg{}, nil, err
	}
	pkg, err := ExportGrokRecipe(recipe, card)
	if err != nil {
		return card, GrokExportPkg{}, nil, err
	}
	rawJSON, err := json.Marshal(pkg)
	return card, pkg, rawJSON, err
}

func xaiHostAllowed(u *url.URL, xaiBase string) bool {
	if u == nil {
		return false
	}
	if base, err := url.Parse(xaiBase); err == nil && base.Host != "" && strings.EqualFold(u.Host, base.Host) {
		return true
	}
	if u.Scheme != "https" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "x.ai" || h == "www.x.ai"
}

func (s *AppStore) fetchXAIPage(ctx context.Context, ep CursorEndpoints, pageURL string) (string, error) {
	u, err := url.Parse(pageURL)
	if err != nil || !xaiHostAllowed(u, ep.XAIBase) {
		return "", ErrGrokBadLink
	}
	code, data, err := s.cursorSend(ctx, http.MethodGet, pageURL, nil, "", map[string]string{
		"Accept":     "text/html",
		"User-Agent": "vbot-grok-import/1.0",
	})
	if err != nil {
		return "", err
	}
	if code == http.StatusNotFound {
		return "", ErrGrokCardMissing
	}
	if code != http.StatusOK {
		return "", fmt.Errorf("x.ai 返回 HTTP %d", code)
	}
	return string(data), nil
}

func (s *AppStore) fetchGrokCardByID(ctx context.Context, ep CursorEndpoints, shareID string) (GrokCard, error) {
	html, err := s.fetchXAIPage(ctx, ep, ep.XAIBase+"/bot/"+shareID)
	if err != nil {
		return GrokCard{}, err
	}
	for _, c := range GrokCardsFromHTML(html, ep.XAIBase) {
		if c.ShareID == shareID {
			return c, nil
		}
	}
	return GrokCard{}, ErrGrokCardMissing
}

func (s *AppStore) fetchGrokCardBySlug(ctx context.Context, ep CursorEndpoints, slug string) (GrokCard, error) {
	html, err := s.fetchXAIPage(ctx, ep, ep.XAIBase+"/bot/marketplace/bots/"+slug)
	if err != nil {
		return GrokCard{}, err
	}
	cards := GrokCardsFromHTML(html, ep.XAIBase)
	for _, c := range cards {
		if c.Slug == slug {
			return c, nil
		}
	}
	if len(cards) == 1 {
		return cards[0], nil
	}
	return GrokCard{}, ErrGrokCardMissing
}

func safeSignedBlobURL(v any, allowInsecure bool) string {
	raw, ok := v.(string)
	if !ok || strings.TrimSpace(raw) == "" {
		return ""
	}
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.User != nil {
		return ""
	}
	if allowInsecure && (u.Scheme == "http" || u.Scheme == "https") {
		return u.String()
	}
	if u.Scheme != "https" {
		return ""
	}
	h := u.Hostname()
	if h == "" || strings.EqualFold(h, "localhost") || net.ParseIP(h) != nil {
		return ""
	}
	return u.String()
}

func (s *AppStore) fetchCursorRecipe(ctx context.Context, ep CursorEndpoints, access, shareID string) (map[string]any, error) {
	code, data, err := s.cursorSend(
		ctx,
		http.MethodPost,
		ep.APIBase+cursorImportDetailsPath,
		map[string]string{"shareId": shareID},
		access,
		map[string]string{"connect-protocol-version": "1"},
	)
	if err != nil {
		return nil, err
	}
	var details map[string]any
	_ = json.Unmarshal(data, &details)
	text := string(data)
	dcode, _ := details["code"].(string)
	switch {
	case cursorPlanRe.MatchString(text):
		return nil, ErrCursorPlanRequired
	case code == http.StatusUnauthorized || dcode == "unauthenticated" || cursorUnauth.MatchString(text):
		return nil, ErrCursorUnauthorized
	case code == http.StatusNotFound:
		return nil, ErrGrokNotShared
	case code != http.StatusOK:
		return nil, fmt.Errorf("Cursor 暂时无法提供该模板（HTTP %d）", code)
	case details == nil:
		return nil, ErrGrokBadAnswer
	}
	if r, ok := details["recipe"].(map[string]any); ok {
		return r, nil
	}
	tmpl, _ := details["template"].(map[string]any)
	var blobURL string
	for _, v := range []any{details["blobGetUrl"], details["blob_get_url"], tmpl["blobGetUrl"]} {
		if blobURL = safeSignedBlobURL(v, ep.AllowInsecureBlob); blobURL != "" {
			break
		}
	}
	if blobURL == "" {
		return nil, ErrGrokBadAnswer
	}
	// Signed blob URL is fetched WITHOUT sending the user's Cursor token!
	bCode, bData, err := s.cursorSend(ctx, http.MethodGet, blobURL, nil, "", nil)
	if err != nil {
		return nil, err
	}
	if bCode != http.StatusOK {
		return nil, fmt.Errorf("模板内容下载失败（HTTP %d）", bCode)
	}
	var recipe map[string]any
	if json.Unmarshal(bData, &recipe) != nil {
		return nil, ErrGrokBadAnswer
	}
	return recipe, nil
}

// --- Next.js Flight HTML Card Extraction & Recipe Conversion (`bot-lite` `grok.go` exact parity) ---

const nextFlightMarker = `self.__next_f.push([1,`

func extractNextFlightText(html string) string {
	var sb strings.Builder
	at := strings.Index(html, nextFlightMarker)
	for at >= 0 {
		start := at + len(nextFlightMarker)
		if start < len(html) && html[start] == '"' {
			end := start + 1
			for end < len(html) && html[end] != '"' {
				if html[end] == '\\' {
					end += 2
				} else {
					end++
				}
			}
			if end < len(html) {
				var chunk string
				if json.Unmarshal([]byte(html[start:end+1]), &chunk) == nil {
					sb.WriteString(chunk)
				}
			}
		}
		next := strings.Index(html[at+len(nextFlightMarker):], nextFlightMarker)
		if next < 0 {
			break
		}
		at = at + len(nextFlightMarker) + next
	}
	return sb.String()
}

func findMatchingBrace(text string, start int) int {
	depth, quoted, escaped := 0, false, false
	for i := start; i < len(text); i++ {
		c := text[i]
		if quoted {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				quoted = false
			}
			continue
		}
		switch c {
		case '"':
			quoted = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i
			}
		}
	}
	return -1
}

func jsonObjectAt(text string, start int) map[string]any {
	if start < 0 || start >= len(text) || text[start] != '{' {
		return nil
	}
	end := findMatchingBrace(text, start)
	if end < 0 {
		return nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(text[start:end+1]), &m) != nil {
		return nil
	}
	return m
}

func walkJSONObjects(text string, yield func(map[string]any)) {
	at := 0
	for {
		i := strings.IndexByte(text[at:], '{')
		if i < 0 {
			return
		}
		start := at + i
		end := findMatchingBrace(text, start)
		if end < 0 {
			return
		}
		var m map[string]any
		if json.Unmarshal([]byte(text[start:end+1]), &m) != nil {
			walkJSONObjects(text[start+1:end], yield)
		} else {
			yield(m)
		}
		at = end + 1
	}
}

func grokCleanStr(v any, limit int) string {
	var s string
	switch t := v.(type) {
	case string:
		s = t
	case float64:
		s = fmt.Sprint(t)
	default:
		return ""
	}
	s = strings.TrimSpace(grokCtrlRe.ReplaceAllString(s, ""))
	if utf8.RuneCountInString(s) > limit {
		s = string([]rune(s)[:limit])
	}
	return s
}

func grokOneLine(v any, limit int) string {
	s := strings.Join(strings.Fields(grokCleanStr(v, 100000)), " ")
	if utf8.RuneCountInString(s) > limit {
		s = string([]rune(s)[:limit])
	}
	return s
}

func grokFirstStr(vals ...any) string {
	for _, v := range vals {
		if s := grokCleanStr(v, 100000); s != "" {
			return s
		}
	}
	return ""
}

func grokGetField(m map[string]any, keys ...string) any {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil && v != "" {
			return v
		}
	}
	return nil
}

func grokCardFromEntry(e map[string]any, xaiBase string) *GrokCard {
	href := grokCleanStr(grokGetField(e, "addHref", "add_href", "href", "installUrl", "url"), 300)
	id := ""
	if m := grokBotPathRe.FindStringSubmatch(href); m != nil {
		id = m[1]
	} else {
		for _, f := range []string{"shareId", "templateId", "botTemplateId", "publicShareId", "id"} {
			if c := grokCleanStr(e[f], 40); grokShareIDRe.MatchString(c) {
				id = c
				break
			}
		}
	}
	if id == "" {
		return nil
	}
	name := grokOneLine(grokGetField(e, "botName", "name"), 100)
	if name == "" {
		return nil
	}
	c := &GrokCard{
		ShareID:     id,
		Name:        name,
		Creator:     grokOneLine(grokGetField(e, "sharerName", "creator", "author"), 100),
		Description: grokCleanStr(grokGetField(e, "description", "summary", "tagline"), 2000),
		URL:         strings.TrimRight(xaiBase, "/") + "/bot/" + id,
	}
	if col := grokCleanStr(grokGetField(e, "color", "avatarColor"), 40); grokHexColor.MatchString(col) {
		c.Color = col
	}
	if slug := grokCleanStr(grokGetField(e, "slug", "marketplaceSlug", "id"), 80); grokSlugRe.MatchString(slug) && slug != id {
		c.Slug = slug
	}
	return c
}

func grokCardsFromTree(e map[string]any, xaiBase string, found map[string]*GrokCard, order *[]string) {
	if c := grokCardFromEntry(e, xaiBase); c != nil {
		if _, ok := found[c.ShareID]; !ok {
			found[c.ShareID] = c
			*order = append(*order, c.ShareID)
		}
	}
	for _, v := range e {
		switch t := v.(type) {
		case map[string]any:
			grokCardsFromTree(t, xaiBase, found, order)
		case []any:
			for _, it := range t {
				if m, ok := it.(map[string]any); ok {
					grokCardsFromTree(m, xaiBase, found, order)
				}
			}
		}
	}
}

func GrokCardsFromHTML(html, xaiBase string) []GrokCard {
	if xaiBase == "" {
		xaiBase = DefaultXAIBase
	}
	text := strings.ReplaceAll(extractNextFlightText(html), `\"`, `"`)
	if text == "" {
		text = strings.ReplaceAll(html, `\"`, `"`)
	}
	found := map[string]*GrokCard{}
	var order []string
	walkJSONObjects(text, func(m map[string]any) { grokCardsFromTree(m, xaiBase, found, &order) })
	for _, m := range grokAddHrefRe.FindAllStringSubmatchIndex(text, -1) {
		id := text[m[2]:m[3]]
		if _, ok := found[id]; ok {
			continue
		}
		entry := jsonObjectAt(text, strings.LastIndex(text[:m[0]], "{"))
		if entry == nil {
			entry = map[string]any{}
		}
		entry["shareId"] = id
		if c := grokCardFromEntry(entry, xaiBase); c != nil {
			found[c.ShareID] = c
			order = append(order, c.ShareID)
		}
	}
	out := make([]GrokCard, 0, len(order))
	for _, id := range order {
		out = append(out, *found[id])
	}
	return out
}

func slugifyGrokSkillName(raw string) string {
	s := strings.Trim(grokSlugSanRe.ReplaceAllString(strings.ToLower(strings.TrimSpace(raw)), "-"), "-")
	if len(s) > 64 {
		s = strings.Trim(s[:64], "-")
	}
	return s
}

func ExportGrokRecipe(recipe map[string]any, card GrokCard) (GrokExportPkg, error) {
	asMap := func(v any) map[string]any {
		if m, ok := v.(map[string]any); ok && m != nil {
			return m
		}
		return map[string]any{}
	}
	asList := func(v any) []any {
		l, _ := v.([]any)
		return l
	}
	firstNonNil := func(vs ...any) any {
		for _, v := range vs {
			if v != nil {
				return v
			}
		}
		return nil
	}

	persona := asMap(firstNonNil(recipe["persona"], recipe["profile"]))

	var jobParts, factParts []string
	rawMem := grokGetField(recipe, "memories", "memory")
	var entries []any
	if s, ok := rawMem.(string); ok {
		entries = []any{s}
	} else {
		entries = asList(rawMem)
	}
	for _, e := range entries {
		if s, ok := e.(string); ok {
			if grokCleanStr(s, 100000) != "" {
				factParts = append(factParts, strings.TrimSpace(s))
			}
			continue
		}
		m := asMap(e)
		txt := grokFirstStr(m["content"], m["text"], m["profile"], m["md"])
		if txt == "" {
			continue
		}
		if grokCleanStr(m["kind"], 40) == "profile" {
			jobParts = append(jobParts, txt)
		} else {
			factParts = append(factParts, txt)
		}
	}

	skills := []GrokExportSkill{}
	gettingStartedSlug := ""
	switch st := recipe["gettingStarted"].(type) {
	case string:
		if strings.TrimSpace(st) != "" {
			skills = append(skills, GrokExportSkill{
				Name:        "getting-started",
				Description: "Getting started with this bot.",
				Body:        st,
			})
			gettingStartedSlug = "getting-started"
		}
	case map[string]any:
		if body := grokFirstStr(st["content"], st["body"], st["text"]); body != "" {
			n := slugifyGrokSkillName(grokFirstStr(st["name"]))
			if n == "" {
				n = "getting-started"
			}
			d := grokFirstStr(st["description"])
			if d == "" {
				d = "Getting started with this bot."
			}
			skills = append(skills, GrokExportSkill{Name: n, Description: d, Body: body})
			if n == "getting-started" {
				gettingStartedSlug = n
			}
		}
	}
	for _, item := range asList(recipe["skills"]) {
		var sk GrokExportSkill
		if s, ok := item.(string); ok {
			sk = GrokExportSkill{Name: slugifyGrokSkillName(s)}
		} else {
			m := asMap(item)
			sk = GrokExportSkill{
				Name:        slugifyGrokSkillName(grokFirstStr(m["name"], m["title"], m["slug"])),
				Description: grokFirstStr(m["description"], m["summary"]),
				Body:        grokFirstStr(m["body"], m["instructions"], m["content"], m["text"]),
			}
		}
		if sk.Name == "" {
			continue
		}
		if sk.Description == "" {
			sk.Description = sk.Name
		}
		if sk.Name == "getting-started" {
			gettingStartedSlug = "getting-started"
		}
		skills = append(skills, sk)
	}

	instructions := grokFirstStr(recipe["instructions"], persona["instructions"], persona["systemPrompt"])
	if instructions == "" && len(jobParts) > 0 {
		instructions = strings.Join(jobParts, "\n\n")
	}
	if instructions == "" {
		instructions, _ = persona["description"].(string)
		instructions = strings.TrimSpace(instructions)
	}
	name := grokFirstStr(persona["name"], recipe["botName"], recipe["name"], card.Name)
	if name == "" {
		name = "Grok Bot"
	}
	rawList := func(v any) []json.RawMessage {
		out := []json.RawMessage{}
		for _, it := range asList(v) {
			if b, err := json.Marshal(it); err == nil {
				out = append(out, b)
			}
		}
		return out
	}
	if factParts == nil {
		factParts = []string{}
	}
	pkg := GrokExportPkg{
		Format:         "vcoderbot.grok/1",
		Name:           name,
		Description:    grokFirstStr(card.Description, persona["description"], recipe["description"]),
		Instructions:   instructions,
		GettingStarted: gettingStartedSlug,
		Skills:         skills,
		Routines:       rawList(recipe["routines"]),
		Plugins:        rawList(firstNonNil(recipe["plugins"], recipe["integrations"])),
		Memories:       factParts,
	}
	if pkg.Instructions == "" && len(pkg.Skills) == 0 {
		return pkg, ErrGrokBadAnswer
	}
	return pkg, nil
}
