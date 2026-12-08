package bot

// Cloud Skills knowledge base & runtime helpers (`0003-skill` parity from `bot-lite`):
// - Public seeded onboarding/meta skills (`scope = 'public'`) + per-user custom skills (`scope = 'user'`)
// - Strict `^[a-z0-9]+(-[a-z0-9]+)*$` naming, 64-char name, 1KB description, 32KB body caps
// - Single-step optimistic undo (`UndoUserSkill` guarded by `expect_sha256`)
// - Per-Bot skill usage tracking (`bot_skill_uses`) for `BotSpec` export bundling & `getting_started`
// - Bounded 30-item / 4KB skill index injected into Bot system prompts

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/curu-labs/vbot-controld/internal/tenant"
)

const (
	SkillScopePublic = "public"
	SkillScopeUser   = "user"

	MaxSkillNameBytes  = 64
	MaxSkillDescBytes  = 1024
	MaxSkillBodyBytes  = 32 * 1024
	MaxSkillIndexItems = 30
	MaxSkillIndexBytes = 4000
)

var (
	ErrSkillNotFound    = errors.New("skill not found")
	ErrSkillConflict    = errors.New("skill version conflict or read-only public skill")
	ErrSkillInvalid     = errors.New("invalid skill definition")
	validSkillNameRegex = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
)

type Skill struct {
	SkillID     string `json:"skill_id"`
	Scope       string `json:"scope"` // "public" | "user"
	OrgID       string `json:"org_id"`
	UserID      string `json:"user_id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Body        string `json:"body,omitempty"`
	SHA256      string `json:"sha256"`
	CanUndo     bool   `json:"can_undo"`
	Enabled     bool   `json:"enabled"`
	Source      string `json:"source"`
	UsedByBot   bool   `json:"used_by_bot,omitempty"`
	CreatedAtMs int64  `json:"created_at_ms"`
	UpdatedAtMs int64  `json:"updated_at_ms"`
}

type SaveSkillInput struct {
	SkillID     string `json:"skill_id,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Body        string `json:"body"`
	Enabled     *bool  `json:"enabled,omitempty"`
	Source      string `json:"source,omitempty"`
}

func ValidateSkill(name, desc, body string) (string, string, string, error) {
	n := strings.TrimSpace(name)
	d := strings.Join(strings.Fields(strings.TrimSpace(desc)), " ")
	b := strings.TrimSpace(body)
	if n == "" || len(n) > MaxSkillNameBytes || !validSkillNameRegex.MatchString(n) {
		return "", "", "", fmt.Errorf("%w: 技能名称只能使用小写字母、数字和连字符（1..%d 字符）", ErrSkillInvalid, MaxSkillNameBytes)
	}
	if d == "" || len(d) > MaxSkillDescBytes {
		return "", "", "", fmt.Errorf("%w: 技能描述不能为空且不超过 %d 字节", ErrSkillInvalid, MaxSkillDescBytes)
	}
	if b == "" || len(b) > MaxSkillBodyBytes {
		return "", "", "", fmt.Errorf("%w: 技能正文不能为空且不超过 32KB", ErrSkillInvalid)
	}
	return n, d, b, nil
}

func SkillSHA256(name, desc, body string) string {
	sum := sha256.Sum256([]byte(name + "\n" + desc + "\n" + body))
	return hex.EncodeToString(sum[:])
}

func RenderSkillMarkdown(name, desc, body string) string {
	return "---\nname: " + name + "\ndescription: " + desc + "\n---\n\n" + body + "\n"
}

func ParseSkillMarkdown(text string) (string, string, string, error) {
	t := strings.ReplaceAll(text, "\r\n", "\n")
	t = strings.TrimPrefix(t, "\ufeff")
	t = strings.TrimLeft(t, "\n")
	if !strings.HasPrefix(t, "---\n") {
		return "", "", "", fmt.Errorf("%w: 缺少 --- 围成的 YAML 头部", ErrSkillInvalid)
	}
	rest := t[4:]
	end := strings.Index("\n"+rest, "\n---")
	if end < 0 {
		return "", "", "", fmt.Errorf("%w: 头部未以 --- 结束", ErrSkillInvalid)
	}
	head := ("\n" + rest)[1:end]
	after := ("\n" + rest)[end+4:]
	if i := strings.Index(after, "\n"); i >= 0 {
		after = after[i+1:]
	} else {
		after = ""
	}
	var name, desc string
	for _, ln := range strings.Split(head, "\n") {
		k, v, ok := strings.Cut(ln, ":")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch strings.TrimSpace(k) {
		case "name":
			name = v
		case "description":
			desc = v
		}
	}
	return ValidateSkill(name, desc, after)
}

func defaultSeededPublicSkills() []SaveSkillInput {
	return []SaveSkillInput{
		{
			Name:        "assistant-getting-started",
			Description: "首席助理首次接待引导：梳理日常办公偏好、常驻 K8s Coder 工作区与长期记忆约定",
			Body:        "1. 用简短两三句话了解用户当前负责的核心项目、日常协作工具（飞书/Plane/GitHub/Gitea/K8s Coder）与汇报偏好。\n2. 将稳定的全局背景通过抽屉或 `memory_save` 沉淀为长期记忆，不要一次性连珠炮发问。\n3. 日常办公处理在用户专属轻办公云电脑中闭环；若涉及跨模块代码修改或仓库构建，建议委派「SWE 工程师」或直接派发至用户常驻 K8s Coder 工作区（`vcoder_task_dispatch`）。",
		},
		{
			Name:        "swe-onboarding",
			Description: "SWE 工程师与 VCoder Cloud 作业规范：唤醒个人常驻 K8s Coder 工作区、隔离 Git Worktree 编码并提审 PR",
			Body:        "1. 若尚未授权 K8s Coder 应用，先调用 `app_connect(app=\"coder\")` 或 `app_grant(app=\"coder\")` 请用户授权个人 Coder 令牌。\n2. 调用 `coder_workspaces_list` 确认用户常驻 Coder 主工作区与仓库路径（如 `workspace/my-repo`），严禁新建或销毁 Coder Workspace。\n3. 调用 `vcoder_task_dispatch` 将编码与测试任务派发给 `vcoder-cloud`（自动按需唤醒休眠工作区并在 `~/.vcoder/worktrees/<repo>-<task_id>` 隔离执行，绝不污染主开发目录），随后调用 `wait_for(event=\"vcoder_task\", process_id=task_id)` 零占用挂起等待完成。\n4. 任务完成后汇总测试结果、PR 提案与 Coder Web IDE / VS Code 深链交付用户审阅。",
		},
		{
			Name:        "codereview-onboarding",
			Description: "代码评审员作业规范：只读拉取 PR Diff、按 P0/P1 分层定位文件行号并跟进历史评审线程",
			Body:        "1. 使用 `repo_list` / `pr_list` 定位待审 PR，调用 `pr_fetch` 获取元数据、Diff 及上一轮未关闭评审线程。\n2. 严禁修改仓库代码；聚焦并发竞态、越权漏洞、边界条件与回归测试缺口，按 P0/P1 给出精确文件与行号。\n3. 二次复审时，若上一轮指出的问题已修复，调用 `pr_resolve_thread` 收口对应评审线程，再通过 `pr_comment` 提交结论。",
		},
		{
			Name:        "plane-onboarding",
			Description: "Plane 项目协同规范：查询项目周期与工作项，写操作前说明变更范围并等待用户批准",
			Body:        "1. 若尚未连接或授权 Plane 应用，先向用户说明原因并调用 `app_connect` 或 `app_grant`。\n2. 先用只读工具拉取 workspace、project 与 state 字典，再整理状态汇总或排期建议。\n3. 创建或批量更新工作项前，先用简洁表格列出拟变更项，获批后再执行写操作。",
		},
		{
			Name:        "feishu-onboarding",
			Description: "飞书外勤管家引导：协助扫码/填写应用凭据、完成配对码绑定并合理使用外出免打扰模式",
			Body:        "1. 若用户尚未配置飞书应用，调用 `request_feishu_connect` 引导扫码一键创建或填写凭据。\n2. 连接完成后调用 `request_feishu_pair_code` 生成一次性配对码绑定私聊账号。\n3. 用户离开电脑时可调用 `set_away(away=true)` 开启外出推送；回到桌面发消息会自动关闭外出模式。",
		},
		{
			Name:        "playtest-onboarding",
			Description: "浏览器走查与验收规范：用 browser_* 快照驱动页面验证，遇登录或验证码立即请求人工接管",
			Body:        "1. 使用 `browser_open` 与 `browser_snapshot` 获取可交互元素编号（`[e1]`），配合 `browser_click` / `browser_type` / `browser_upload` / `browser_tabs` 完成端到端走查。\n2. 关键步骤调用 `browser_screenshot` 留存证据，并通过 `deliver_file` 交付验收报告。\n3. 一旦遇到 SSO 登录框、双因素认证或任何 CAPTCHA 人机验证，严禁尝试绕过，立即调用 `request_takeover` 请用户接管桌面。",
		},
		{
			Name:        "committer-onboarding",
			Description: "代码提审与发布把关规范：核查变更范围、敏感路径、版本号与发版检查单",
			Body:        "1. 核查待合入分支的工作树状态、CI 单测结果以及是否触碰 `.github/workflows`、密钥或生产配置。\n2. 生成清晰的变更影响面说明与回滚预案，所有远端写操作必须经用户审批确认。",
		},
		{
			Name:        "write-skill",
			Description: "沉淀可复用技能 SOP 的编写规范：何时以及如何用 skill_save 为用户保存高质量技能",
			Body:        "1. 当你与用户共同跑通了一套可复用的多步流程（如特定仓库发版检查、周报汇总口径、特定环境排障步骤），可提议用 `skill_save` 沉淀为技能。\n2. `name` 使用小写英文与连字符（如 `weekly-release-check`），`description` 用一句话写明触发时机，`body` 只写可复用步骤与约束，严禁写入任何 Token、密码或内网密钥。",
		},
		{
			Name:        "export-bot-template",
			Description: "导出分享岗位包（bot_export）前的脱敏自检清单：剔除隐私记忆、精选通用技能",
			Body:        "1. 调用 `bot_export` 生成分享草稿前，逐条检查长期记忆与自建技能：剔除包含人名、仓库私有路径、内部域名或任何凭据的条目。\n2. 仅保留普适的工作方法论记忆与本岗位实际用到的自建技能，可指定一篇入门技能作为 `getting_started`。",
		},
	}
}

func (s *SQLStore) initSkillsAndMarketSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS bot_skills (
			skill_id TEXT PRIMARY KEY,
			scope TEXT NOT NULL,
			org_id TEXT NOT NULL DEFAULT '',
			user_id TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL,
			description TEXT NOT NULL,
			body TEXT NOT NULL,
			sha256 TEXT NOT NULL,
			prev_name TEXT NOT NULL DEFAULT '',
			prev_description TEXT NOT NULL DEFAULT '',
			prev_body TEXT NOT NULL DEFAULT '',
			enabled INTEGER NOT NULL DEFAULT 1,
			source TEXT NOT NULL DEFAULT '',
			created_at_ms BIGINT NOT NULL,
			updated_at_ms BIGINT NOT NULL,
			UNIQUE (scope, org_id, user_id, name)
		);`,
		`CREATE INDEX IF NOT EXISTS idx_bot_skills_lookup ON bot_skills(scope, org_id, user_id, enabled);`,
		`CREATE TABLE IF NOT EXISTS bot_skill_uses (
			bot_id TEXT NOT NULL,
			skill_id TEXT NOT NULL,
			updated_at_ms BIGINT NOT NULL,
			PRIMARY KEY (bot_id, skill_id)
		);`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.Exec(stmt); err != nil {
			return err
		}
	}
	if err := s.seedPublicSkills(); err != nil {
		return err
	}
	return s.initMarketShareSchema()
}

func (s *SQLStore) seedPublicSkills() error {
	nowMs := time.Now().UnixMilli()
	for _, item := range defaultSeededPublicSkills() {
		name, desc, body, err := ValidateSkill(item.Name, item.Description, item.Body)
		if err != nil {
			continue
		}
		sum := SkillSHA256(name, desc, body)
		id := "sk_pub_" + name
		_, err = s.db.Exec(
			s.rebind(`INSERT INTO bot_skills (skill_id, scope, org_id, user_id, name, description, body, sha256, enabled, source, created_at_ms, updated_at_ms)
				VALUES (?, 'public', '', '', ?, ?, ?, ?, 1, 'seed:builtin', ?, ?)
				ON CONFLICT (scope, org_id, user_id, name) DO NOTHING`),
			id, name, desc, body, sum, nowMs, nowMs,
		)
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *SQLStore) ListVisibleSkills(ctx context.Context, caller tenant.Principal, botID string, includeBody bool) ([]Skill, error) {
	used := map[string]bool{}
	if strings.TrimSpace(botID) != "" {
		uRows, err := s.db.QueryContext(ctx, s.rebind(`SELECT skill_id FROM bot_skill_uses WHERE bot_id = ?`), botID)
		if err == nil {
			for uRows.Next() {
				var sid string
				if uRows.Scan(&sid) == nil {
					used[sid] = true
				}
			}
			uRows.Close()
		}
	}

	rows, err := s.db.QueryContext(
		ctx,
		s.rebind(`SELECT skill_id, scope, org_id, user_id, name, description, body, sha256, prev_body, enabled, source, created_at_ms, updated_at_ms
			FROM bot_skills
			WHERE (scope = 'public' AND enabled = 1)
			   OR (scope = 'user' AND org_id = ? AND user_id = ?)
			ORDER BY CASE WHEN scope = 'user' THEN 0 ELSE 1 END, name ASC`),
		caller.OrgID, caller.UserID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Skill{}
	for rows.Next() {
		var sk Skill
		var prevBody string
		var enInt int
		if err := rows.Scan(
			&sk.SkillID, &sk.Scope, &sk.OrgID, &sk.UserID,
			&sk.Name, &sk.Description, &sk.Body, &sk.SHA256,
			&prevBody, &enInt, &sk.Source, &sk.CreatedAtMs, &sk.UpdatedAtMs,
		); err != nil {
			return nil, err
		}
		sk.Enabled = enInt != 0
		sk.CanUndo = sk.Scope == SkillScopeUser && prevBody != ""
		sk.UsedByBot = used[sk.SkillID]
		if !includeBody {
			sk.Body = ""
		}
		out = append(out, sk)
	}
	return out, rows.Err()
}

func (s *SQLStore) GetVisibleSkillByName(ctx context.Context, caller tenant.Principal, name string) (Skill, error) {
	clean := strings.TrimSpace(name)
	var sk Skill
	var prevBody string
	var enInt int
	// User skill takes precedence if enabled, otherwise public skill
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT skill_id, scope, org_id, user_id, name, description, body, sha256, prev_body, enabled, source, created_at_ms, updated_at_ms
			FROM bot_skills
			WHERE enabled = 1 AND name = ?
			  AND ((scope = 'user' AND org_id = ? AND user_id = ?) OR scope = 'public')
			ORDER BY CASE WHEN scope = 'user' THEN 0 ELSE 1 END
			LIMIT 1`),
		clean, caller.OrgID, caller.UserID,
	).Scan(
		&sk.SkillID, &sk.Scope, &sk.OrgID, &sk.UserID,
		&sk.Name, &sk.Description, &sk.Body, &sk.SHA256,
		&prevBody, &enInt, &sk.Source, &sk.CreatedAtMs, &sk.UpdatedAtMs,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Skill{}, ErrSkillNotFound
	}
	sk.Enabled = enInt != 0
	sk.CanUndo = sk.Scope == SkillScopeUser && prevBody != ""
	return sk, err
}

func (s *SQLStore) GetSkillByID(ctx context.Context, caller tenant.Principal, skillID string, allowAdminPublic bool) (Skill, error) {
	var sk Skill
	var prevBody string
	var enInt int
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT skill_id, scope, org_id, user_id, name, description, body, sha256, prev_body, enabled, source, created_at_ms, updated_at_ms
			FROM bot_skills WHERE skill_id = ?`),
		strings.TrimSpace(skillID),
	).Scan(
		&sk.SkillID, &sk.Scope, &sk.OrgID, &sk.UserID,
		&sk.Name, &sk.Description, &sk.Body, &sk.SHA256,
		&prevBody, &enInt, &sk.Source, &sk.CreatedAtMs, &sk.UpdatedAtMs,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Skill{}, ErrSkillNotFound
	}
	if err != nil {
		return Skill{}, err
	}
	if sk.Scope == SkillScopeUser && (sk.OrgID != caller.OrgID || sk.UserID != caller.UserID) {
		return Skill{}, ErrSkillNotFound
	}
	if sk.Scope == SkillScopePublic && !sk.Enabled && !allowAdminPublic && enInt == 0 {
		return Skill{}, ErrSkillNotFound
	}
	sk.Enabled = enInt != 0
	sk.CanUndo = sk.Scope == SkillScopeUser && prevBody != ""
	return sk, nil
}

func (s *SQLStore) RecordSkillUse(ctx context.Context, botID, skillID string) {
	if strings.TrimSpace(botID) == "" || strings.TrimSpace(skillID) == "" {
		return
	}
	_, _ = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_skill_uses (bot_id, skill_id, updated_at_ms) VALUES (?, ?, ?)
			ON CONFLICT (bot_id, skill_id) DO UPDATE SET updated_at_ms = EXCLUDED.updated_at_ms`),
		botID, skillID, time.Now().UnixMilli(),
	)
}

func (s *SQLStore) SaveUserSkill(ctx context.Context, caller tenant.Principal, in SaveSkillInput) (Skill, error) {
	name, desc, body, err := ValidateSkill(in.Name, in.Description, in.Body)
	if err != nil {
		return Skill{}, err
	}
	// Do not allow user skill to shadow a read-only public skill name (`bot-lite` parity)
	var pubExists int
	_ = s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT 1 FROM bot_skills WHERE scope = 'public' AND name = ? LIMIT 1`),
		name,
	).Scan(&pubExists)
	if pubExists == 1 {
		return Skill{}, fmt.Errorf("%w: 公共技能「%s」只读，请换一个名称保存自建技能", ErrSkillConflict, name)
	}

	nowMs := time.Now().UnixMilli()
	sum := SkillSHA256(name, desc, body)
	enInt := 1
	if in.Enabled != nil && !*in.Enabled {
		enInt = 0
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = "user"
	}

	var curID, curName, curDesc, curBody string
	lookupErr := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT skill_id, name, description, body FROM bot_skills WHERE scope = 'user' AND org_id = ? AND user_id = ? AND (skill_id = ? OR name = ?) LIMIT 1`),
		caller.OrgID, caller.UserID, strings.TrimSpace(in.SkillID), name,
	).Scan(&curID, &curName, &curDesc, &curBody)

	if lookupErr == nil && curID != "" {
		_, err = s.db.ExecContext(
			ctx,
			s.rebind(`UPDATE bot_skills SET name = ?, description = ?, body = ?, sha256 = ?, prev_name = ?, prev_description = ?, prev_body = ?, enabled = ?, source = ?, updated_at_ms = ?
				WHERE skill_id = ? AND org_id = ? AND user_id = ?`),
			name, desc, body, sum, curName, curDesc, curBody, enInt, src, nowMs, curID, caller.OrgID, caller.UserID,
		)
		if err != nil {
			return Skill{}, err
		}
		return s.GetSkillByID(ctx, caller, curID, false)
	}

	newID := "sk_" + strings.ReplaceAll(uuid.NewString()[:12], "-", "")
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_skills (skill_id, scope, org_id, user_id, name, description, body, sha256, enabled, source, created_at_ms, updated_at_ms)
			VALUES (?, 'user', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
		newID, caller.OrgID, caller.UserID, name, desc, body, sum, enInt, src, nowMs, nowMs,
	)
	if err != nil {
		return Skill{}, err
	}
	return s.GetSkillByID(ctx, caller, newID, false)
}

func (s *SQLStore) UndoUserSkill(ctx context.Context, caller tenant.Principal, skillID, expectSHA256 string) (Skill, error) {
	var curSHA, prevName, prevDesc, prevBody string
	err := s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT sha256, prev_name, prev_description, prev_body FROM bot_skills WHERE skill_id = ? AND scope = 'user' AND org_id = ? AND user_id = ?`),
		strings.TrimSpace(skillID), caller.OrgID, caller.UserID,
	).Scan(&curSHA, &prevName, &prevDesc, &prevBody)
	if errors.Is(err, sql.ErrNoRows) {
		return Skill{}, ErrSkillNotFound
	}
	if err != nil {
		return Skill{}, err
	}
	if expectSHA256 != "" && expectSHA256 != curSHA {
		return Skill{}, fmt.Errorf("%w: 技能已被再次修改，无法撤销旧版本", ErrSkillConflict)
	}
	if strings.TrimSpace(prevBody) == "" {
		return Skill{}, fmt.Errorf("%w: 没有可撤销的上一版本", ErrSkillConflict)
	}
	sum := SkillSHA256(prevName, prevDesc, prevBody)
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`UPDATE bot_skills SET name = ?, description = ?, body = ?, sha256 = ?, prev_name = '', prev_description = '', prev_body = '', updated_at_ms = ?
			WHERE skill_id = ? AND org_id = ? AND user_id = ?`),
		prevName, prevDesc, prevBody, sum, time.Now().UnixMilli(), strings.TrimSpace(skillID), caller.OrgID, caller.UserID,
	)
	if err != nil {
		return Skill{}, err
	}
	return s.GetSkillByID(ctx, caller, skillID, false)
}

func (s *SQLStore) DeleteUserSkill(ctx context.Context, caller tenant.Principal, idOrName string) error {
	clean := strings.TrimSpace(idOrName)
	res, err := s.db.ExecContext(
		ctx,
		s.rebind(`DELETE FROM bot_skills WHERE scope = 'user' AND org_id = ? AND user_id = ? AND (skill_id = ? OR name = ?)`),
		caller.OrgID, caller.UserID, clean, clean,
	)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrSkillNotFound
	}
	return nil
}

// Admin public skills management (`0004-admin` & `0003-skill`)
func (s *SQLStore) ListPublicSkillsAdmin(ctx context.Context) ([]Skill, error) {
	rows, err := s.db.QueryContext(
		ctx,
		s.rebind(`SELECT skill_id, scope, name, description, body, sha256, enabled, source, created_at_ms, updated_at_ms
			FROM bot_skills WHERE scope = 'public' ORDER BY name ASC`),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Skill{}
	for rows.Next() {
		var sk Skill
		var enInt int
		if err := rows.Scan(&sk.SkillID, &sk.Scope, &sk.Name, &sk.Description, &sk.Body, &sk.SHA256, &enInt, &sk.Source, &sk.CreatedAtMs, &sk.UpdatedAtMs); err != nil {
			return nil, err
		}
		sk.Enabled = enInt != 0
		out = append(out, sk)
	}
	return out, rows.Err()
}

func (s *SQLStore) SavePublicSkillAdmin(ctx context.Context, in SaveSkillInput) (Skill, error) {
	name, desc, body, err := ValidateSkill(in.Name, in.Description, in.Body)
	if err != nil {
		return Skill{}, err
	}
	enInt := 1
	if in.Enabled != nil && !*in.Enabled {
		enInt = 0
	}
	nowMs := time.Now().UnixMilli()
	sum := SkillSHA256(name, desc, body)
	id := strings.TrimSpace(in.SkillID)
	if id == "" {
		id = "sk_pub_" + name
	}
	_, err = s.db.ExecContext(
		ctx,
		s.rebind(`INSERT INTO bot_skills (skill_id, scope, org_id, user_id, name, description, body, sha256, enabled, source, created_at_ms, updated_at_ms)
			VALUES (?, 'public', '', '', ?, ?, ?, ?, ?, 'admin', ?, ?)
			ON CONFLICT (scope, org_id, user_id, name) DO UPDATE SET
				description = EXCLUDED.description,
				body = EXCLUDED.body,
				sha256 = EXCLUDED.sha256,
				enabled = EXCLUDED.enabled,
				updated_at_ms = EXCLUDED.updated_at_ms`),
		id, name, desc, body, sum, enInt, nowMs, nowMs,
	)
	if err != nil {
		return Skill{}, err
	}
	var sk Skill
	var gotEn int
	err = s.db.QueryRowContext(
		ctx,
		s.rebind(`SELECT skill_id, scope, name, description, body, sha256, enabled, source, created_at_ms, updated_at_ms FROM bot_skills WHERE scope = 'public' AND name = ?`),
		name,
	).Scan(&sk.SkillID, &sk.Scope, &sk.Name, &sk.Description, &sk.Body, &sk.SHA256, &gotEn, &sk.Source, &sk.CreatedAtMs, &sk.UpdatedAtMs)
	sk.Enabled = gotEn != 0
	return sk, err
}

func (s *SQLStore) DeletePublicSkillAdmin(ctx context.Context, skillID string) error {
	_, err := s.db.ExecContext(ctx, s.rebind(`DELETE FROM bot_skills WHERE scope = 'public' AND (skill_id = ? OR name = ?)`), skillID, skillID)
	return err
}

func (s *SQLStore) BuildSkillIndexSection(ctx context.Context, b Bot) string {
	caller := tenant.Principal{OrgID: b.OrgID, UserID: b.UserID}
	list, err := s.ListVisibleSkills(ctx, caller, b.BotID, false)
	if err != nil || len(list) == 0 {
		return ""
	}
	var sb strings.Builder
	sb.WriteString("\n## 可用云端技能（遇到匹配任务请先调用 skill_load(name) 读取操作规程）\n")
	usedBytes := 0
	shown := 0
	for _, sk := range list {
		if !sk.Enabled {
			continue
		}
		line := fmt.Sprintf("- `%s`：%s\n", sk.Name, sk.Description)
		if shown >= MaxSkillIndexItems || usedBytes+len(line) > MaxSkillIndexBytes {
			break
		}
		sb.WriteString(line)
		usedBytes += len(line)
		shown++
	}
	if rest := len(list) - shown; rest > 0 {
		sb.WriteString(fmt.Sprintf("- （另有 %d 个技能未展开，可调用 skill_list 查看完整目录）\n", rest))
	}
	return sb.String()
}
