package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// HubSyncStatus reports the current external `vbot-hub` hot-reload configuration and latest sync result.
type HubSyncStatus struct {
	Configured       bool   `json:"configured"`
	HubDir           string `json:"hub_dir,omitempty"`
	BotsDir          string `json:"bots_dir,omitempty"`
	SkillsDir        string `json:"skills_dir,omitempty"`
	MCPDir           string `json:"mcp_dir,omitempty"`
	LastSyncedAtMs   int64  `json:"last_synced_at_ms,omitempty"`
	TemplatesUpdated int    `json:"templates_updated"`
	SkillsUpdated    int    `json:"skills_updated"`
	AppsUpdated      int    `json:"apps_updated"`
	Digest           string `json:"digest,omitempty"`
	LastError        string `json:"last_error,omitempty"`
}

func (cp *ControlPlane) resolveHubDirs() (botsDir, skillsDir, mcpDir string, configured bool) {
	hubRoot := strings.TrimSpace(cp.HubDir)
	mcpOverride := strings.TrimSpace(cp.HubMCPDir)
	if hubRoot != "" {
		botsDir = filepath.Join(hubRoot, "bots")
		skillsDir = filepath.Join(hubRoot, "skills")
		mcpDir = filepath.Join(hubRoot, "mcp")
	}
	if mcpOverride != "" {
		mcpDir = mcpOverride
	}
	configured = botsDir != "" || skillsDir != "" || mcpDir != ""
	return
}

func computeHubDigest(botsDir, skillsDir, mcpDir string) string {
	h := sha256.New()
	hashDir := func(label, dir, ext string) {
		h.Write([]byte(label + ":"))
		if dir == "" {
			h.Write([]byte("none\n"))
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			h.Write([]byte("missing\n"))
			return
		}
		names := make([]string, 0, len(entries))
		for _, ent := range entries {
			if !ent.IsDir() && strings.HasSuffix(ent.Name(), ext) && !strings.HasPrefix(ent.Name(), ".") {
				names = append(names, ent.Name())
			}
		}
		sort.Strings(names)
		for _, name := range names {
			raw, rerr := os.ReadFile(filepath.Join(dir, name))
			if rerr != nil {
				continue
			}
			sum := sha256.Sum256(raw)
			h.Write([]byte(name + "=" + hex.EncodeToString(sum[:]) + ";"))
		}
		h.Write([]byte("\n"))
	}
	hashDir("bots", botsDir, ".json")
	hashDir("skills", skillsDir, ".md")
	hashDir("mcp", mcpDir, ".json")
	// MCP 图标存放在 mcp/icons/*.svg，也要计入摘要，这样只换图标、不改 json 时同步照样会触发。
	if mcpDir != "" {
		hashDir("mcp-icons", filepath.Join(mcpDir, "icons"), ".svg")
	}
	return hex.EncodeToString(h.Sum(nil))
}

// GetHubSyncStatus returns the latest snapshot of external Hub hot-reload state.
func (cp *ControlPlane) GetHubSyncStatus() HubSyncStatus {
	botsDir, skillsDir, mcpDir, configured := cp.resolveHubDirs()
	cp.hubMu.Lock()
	defer cp.hubMu.Unlock()
	st := cp.hubStatus
	st.Configured = configured
	st.HubDir = strings.TrimSpace(cp.HubDir)
	st.BotsDir = botsDir
	st.SkillsDir = skillsDir
	st.MCPDir = mcpDir
	return st
}

func (cp *ControlPlane) ensureHubSyncedOnce(ctx context.Context) {
	_, _, _, configured := cp.resolveHubDirs()
	if !configured {
		return
	}
	cp.hubMu.Lock()
	already := cp.hubSyncedOnce
	cp.hubMu.Unlock()
	if already {
		return
	}
	_, _ = cp.SyncHub(ctx, false)
}

// SyncHub incrementally reloads changed `bots/*.json`, `skills/*.md`, and `mcp/*.json` files from the
// external `vbot-hub` directory into the Control Plane database without restarting or overwriting `source='admin'` edits.
func (cp *ControlPlane) SyncHub(ctx context.Context, force bool) (HubSyncStatus, error) {
	botsDir, skillsDir, mcpDir, configured := cp.resolveHubDirs()
	if !configured {
		return HubSyncStatus{Configured: false}, nil
	}
	bots := cp.ensureBotStore()
	apps := cp.ensureAppStore()

	cp.hubMu.Lock()
	defer cp.hubMu.Unlock()

	digest := computeHubDigest(botsDir, skillsDir, mcpDir)
	if !force && cp.hubSyncedOnce && digest == cp.hubLastDigest && cp.hubStatus.LastError == "" {
		st := cp.hubStatus
		st.Configured = true
		st.TemplatesUpdated = 0
		st.SkillsUpdated = 0
		st.AppsUpdated = 0
		return st, nil
	}

	var errs []string
	var nTpl, nSk, nApps int
	if bots != nil && botsDir != "" {
		n, err := bots.SyncTemplatesFromDir(ctx, botsDir)
		nTpl = n
		if err != nil {
			errs = append(errs, "bots: "+err.Error())
		}
	}
	if bots != nil && skillsDir != "" {
		n, err := bots.SyncPublicSkillsFromDir(ctx, skillsDir)
		nSk = n
		if err != nil {
			errs = append(errs, "skills: "+err.Error())
		}
	}
	if apps != nil && mcpDir != "" {
		n, err := apps.SyncCatalogFromDir(mcpDir)
		nApps = n
		if err != nil {
			errs = append(errs, "mcp: "+err.Error())
		}
	}

	var firstErr error
	errText := strings.Join(errs, "; ")
	if len(errs) > 0 {
		firstErr = os.ErrInvalid
	} else {
		cp.hubLastDigest = digest
	}
	cp.hubSyncedOnce = true
	cp.hubStatus = HubSyncStatus{
		Configured:       true,
		HubDir:           strings.TrimSpace(cp.HubDir),
		BotsDir:          botsDir,
		SkillsDir:        skillsDir,
		MCPDir:           mcpDir,
		LastSyncedAtMs:   time.Now().UnixMilli(),
		TemplatesUpdated: nTpl,
		SkillsUpdated:    nSk,
		AppsUpdated:      nApps,
		Digest:           digest,
		LastError:        errText,
	}
	return cp.hubStatus, firstErr
}

// StartHubSync performs an initial non-blocking sync of `vbot-hub` on startup and polls for file changes
// every `interval` so prompt, skill, and MCP edits take effect live without rebuilding or restarting `controld`.
func (cp *ControlPlane) StartHubSync(ctx context.Context, interval time.Duration) {
	if cp == nil {
		return
	}
	_, _, _, configured := cp.resolveHubDirs()
	if !configured {
		log.Printf("[bot-controld] hub directory not configured (-hub-dir / VBOT_HUB_DIR empty); starting without external hub seeds")
		return
	}
	st, err := cp.SyncHub(ctx, true)
	if err != nil {
		log.Printf("[bot-controld] initial hub sync completed with warnings (%s)", st.LastError)
	} else {
		log.Printf("[bot-controld] synced external hub (%s): templates=%d skills=%d mcp=%d",
			firstNonEmpty(st.HubDir, st.MCPDir), st.TemplatesUpdated, st.SkillsUpdated, st.AppsUpdated)
	}
	if interval <= 0 {
		return
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				res, serr := cp.SyncHub(ctx, false)
				if serr != nil {
					log.Printf("[bot-controld] hub hot-reload warning: %s", res.LastError)
				} else if res.TemplatesUpdated > 0 || res.SkillsUpdated > 0 || res.AppsUpdated > 0 {
					log.Printf("[bot-controld] hub hot-reloaded changes: templates=%d skills=%d mcp=%d",
						res.TemplatesUpdated, res.SkillsUpdated, res.AppsUpdated)
				}
			}
		}
	}()
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
