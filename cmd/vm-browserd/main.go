package main

import (
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/curu-labs/vbot-controld/internal/browser"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:9330", "Local loopback HTTP listen address inside persistent Machine")
	cdpURL := flag.String("cdp-url", "http://127.0.0.1:9222", "Default Chromium remote debugging base URL when -manage-desktops=false")
	workspace := flag.String("workspace", "/workspace", "Machine persistent workspace directory")
	display := flag.String("display", ":10", "Default X11/Xvnc display number")
	autoLaunchBrowser := flag.Bool("auto-chromium", os.Getenv("VBOT_AUTO_CHROMIUM") == "1", "Automatically launch single Chromium when -manage-desktops=false")
	manageDesktops := flag.Bool("manage-desktops", os.Getenv("VBOT_MANAGE_DESKTOPS") == "1", "Manage per-Bot Xvnc + Chromium desktops with persistent profiles and idle reaping")
	maxDesktops := flag.Int("max-desktops", 4, "Maximum concurrent per-Bot Xvnc desktops inside the Machine")
	idleTTL := flag.Duration("desktop-idle-ttl", 30*time.Minute, "Idle TTL before unviewed Bot desktops are reaped")
	flag.Parse()

	var deskMgr *browser.DesktopManager
	if *manageDesktops {
		deskMgr = browser.NewDesktopManager(*workspace, *maxDesktops, *idleTTL)
		defer deskMgr.Close()
	}

	defaultCtrl := browser.NewController(*cdpURL, *workspace)
	var browserMu sync.Mutex
	var chromiumProc *exec.Cmd
	botCtrls := make(map[string]*browser.Controller)

	resolveController := func(botKey string) (*browser.Controller, error) {
		if deskMgr != nil {
			botCDP, err := deskMgr.Browser(botKey)
			if err != nil {
				return nil, err
			}
			browserMu.Lock()
			c := botCtrls[botCDP]
			if c == nil {
				c = browser.NewController(botCDP, *workspace)
				botCtrls[botCDP] = c
			}
			browserMu.Unlock()
			return c, nil
		}

		if *autoLaunchBrowser {
			browserMu.Lock()
			if chromiumProc == nil || chromiumProc.ProcessState != nil {
				bin := "chromium"
				if _, err := exec.LookPath(bin); err != nil {
					bin = "chromium-browser"
				}
				cmd := exec.Command(
					bin,
					"--no-sandbox",
					"--disable-dev-shm-usage",
					"--remote-debugging-address=127.0.0.1",
					"--remote-debugging-port=9222",
					"--window-size=1280,800",
					"about:blank",
				)
				cmd.Env = append(os.Environ(), "DISPLAY="+*display)
				if err := cmd.Start(); err == nil {
					chromiumProc = cmd
				}
			}
			browserMu.Unlock()
		}
		return defaultCtrl, nil
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/v1/browser/do", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			BotID string             `json:"bot_id"`
			Op    string             `json:"op"`
			Args  browser.ActionArgs `json:"args"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		ctrl, err := resolveController(req.BotID)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		res, err := ctrl.Execute(r.Context(), req.Op, req.Args)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(res)
	})
	mux.HandleFunc("/v1/desktop/ensure", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || deskMgr == nil {
			http.Error(w, "desktop manager disabled", http.StatusNotImplemented)
			return
		}
		var req struct {
			BotID string `json:"bot_id"`
			View  bool   `json:"view"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		d, err := deskMgr.Ensure(req.BotID, req.View)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(browser.DesktopStatus{
			Key:     d.Key,
			Display: d.Display(),
			VNCAddr: d.VNCAddr(),
			CDPURL:  d.CDPURL(),
		})
	})
	mux.HandleFunc("/v1/desktop/release", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || deskMgr == nil {
			http.Error(w, "desktop manager disabled", http.StatusNotImplemented)
			return
		}
		var req struct {
			BotID string `json:"bot_id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		deskMgr.Release(req.BotID)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	log.Printf("[vm-browserd] listening on %s (manage_desktops=%v, workspace=%s)", *addr, *manageDesktops, *workspace)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatalf("vm-browserd exited: %v", err)
	}
}
