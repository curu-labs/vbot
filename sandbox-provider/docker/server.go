package docker

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	sandboxprovider "github.com/curu-labs/vbot-controld/sandbox-provider"
)

var validContainerIDRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$`)

// NormalizeCPUs converts Kubernetes CPU quantities (`2000m`, `500m`, `2`, `1.5`)
// into valid Docker `--cpus` decimal core strings (`2`, `0.5`, `2`, `1.5`).
func NormalizeCPUs(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if milli, ok := strings.CutSuffix(s, "m"); ok {
		v, err := strconv.ParseFloat(strings.TrimSpace(milli), 64)
		if err != nil || v <= 0 {
			return "", fmt.Errorf("invalid millicore cpu limit %q", raw)
		}
		return strconv.FormatFloat(v/1000.0, 'f', -1, 64), nil
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v <= 0 {
		return "", fmt.Errorf("invalid cpu limit %q", raw)
	}
	return strconv.FormatFloat(v, 'f', -1, 64), nil
}

// NormalizeMemory converts Kubernetes binary memory quantities (`2Gi`, `512Mi`, `1024Ki`)
// into Docker `--memory` flags (`2g`, `512m`, `1024k`).
func NormalizeMemory(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	return strings.ToLower(strings.TrimSuffix(s, "i"))
}

// ServerConfig configures the standalone Docker/Podman container provisioner service.
type ServerConfig struct {
	Token        string
	MachinesDir  string
	DefaultImage string
	DockerBin    string
}

// Server manages persistent per-user sandbox containers on a host daemon via Docker/Podman CLI.
type Server struct {
	cfg ServerConfig
}

func NewServer(cfg ServerConfig) *Server {
	if strings.TrimSpace(cfg.MachinesDir) == "" {
		cfg.MachinesDir = filepath.Join(os.TempDir(), "vbot-machines")
	}
	if strings.TrimSpace(cfg.DefaultImage) == "" {
		cfg.DefaultImage = "vbot-machine:latest"
	}
	if strings.TrimSpace(cfg.DockerBin) == "" {
		cfg.DockerBin = "docker"
	}
	return &Server{cfg: cfg}
}

func (s *Server) EnsureContainer(spec sandboxprovider.SandboxSpec) error {
	if !validContainerIDRe.MatchString(spec.SandboxID) {
		return fmt.Errorf("invalid sandbox_id %q", spec.SandboxID)
	}
	hostWS := filepath.Join(s.cfg.MachinesDir, spec.SandboxID, "workspace")
	if err := os.MkdirAll(hostWS, 0o777); err != nil {
		return err
	}
	_ = os.Chmod(hostWS, 0o777)
	_ = os.Chown(hostWS, 1000, 1000)

	img := strings.TrimSpace(spec.Image)
	if img == "" {
		img = s.cfg.DefaultImage
	}

	// If container already exists (hibernated via `docker stop`), start it with preserved volume
	// unless a freshly rotated `VCODER_DEVICE_TOKEN` requires recreating the container around `hostWS`.
	inspectCmd := exec.Command(s.cfg.DockerBin, "inspect", "--format", "{{.State.Running}}|{{range .Config.Env}}{{println .}}{{end}}", spec.SandboxID)
	if out, err := inspectCmd.CombinedOutput(); err == nil {
		parts := strings.SplitN(string(out), "|", 2)
		running := strings.TrimSpace(parts[0]) == "true"
		var existingToken string
		if len(parts) == 2 {
			for _, line := range strings.Split(parts[1], "\n") {
				if after, ok := strings.CutPrefix(strings.TrimSpace(line), "VCODER_DEVICE_TOKEN="); ok {
					existingToken = after
					break
				}
			}
		}
		tokenStale := spec.DeviceToken != "" && existingToken != spec.DeviceToken
		if running && !tokenStale {
			return nil
		}
		if !tokenStale {
			if startOut, serr := exec.Command(s.cfg.DockerBin, "start", spec.SandboxID).CombinedOutput(); serr != nil {
				return fmt.Errorf("docker start %s: %w (%s)", spec.SandboxID, serr, strings.TrimSpace(string(startOut)))
			}
			return nil
		}
		_, _ = exec.Command(s.cfg.DockerBin, "rm", "-f", spec.SandboxID).CombinedOutput()
	}

	args := []string{
		"run", "-d",
		"--name", spec.SandboxID,
		"--security-opt", "no-new-privileges",
		"--add-host=host.docker.internal:host-gateway",
		"-v", hostWS + ":/workspace",
		"-e", "VCODER_CONTROL_WS=" + spec.ControlPlaneWSURL,
		"-e", "VCODER_RUNNER_ID=" + spec.SandboxID,
		"-e", "VCODER_DEVICE_TOKEN=" + spec.DeviceToken,
	}
	if cpus, err := NormalizeCPUs(spec.CPULimit); err != nil {
		return err
	} else if cpus != "" {
		args = append(args, "--cpus", cpus)
	}
	if mem := NormalizeMemory(spec.MemoryLimit); mem != "" {
		args = append(args, "--memory", mem)
	}
	args = append(args, img)
	out, err := exec.Command(s.cfg.DockerBin, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("docker run %s: %w (%s)", spec.SandboxID, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (s *Server) StopContainer(sandboxID string) error {
	if !validContainerIDRe.MatchString(sandboxID) {
		return fmt.Errorf("invalid sandbox_id")
	}
	// `docker stop` stops compute only; host volume `/workspace` and container rootfs stay intact!
	_, _ = exec.Command(s.cfg.DockerBin, "stop", "-t", "5", sandboxID).CombinedOutput()
	return nil
}

func (s *Server) DestroyContainer(sandboxID string) error {
	if !validContainerIDRe.MatchString(sandboxID) {
		return fmt.Errorf("invalid sandbox_id")
	}
	_, _ = exec.Command(s.cfg.DockerBin, "rm", "-f", sandboxID).CombinedOutput()
	_ = os.RemoveAll(filepath.Join(s.cfg.MachinesDir, sandboxID))
	return nil
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.Token != "" {
			got := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
			if subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.Token)) != 1 {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
		}
		next(w, r)
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/v1/machines/create", s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var spec sandboxprovider.SandboxSpec
		if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.EnsureContainer(spec); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"workspace_dir": "/workspace"})
	}))
	mux.HandleFunc("/v1/machines/start", s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var spec sandboxprovider.SandboxSpec
		if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.EnsureContainer(spec); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"workspace_dir": "/workspace"})
	}))
	mux.HandleFunc("/v1/machines/stop", s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			SandboxID string `json:"sandbox_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil || s.StopContainer(p.SandboxID) != nil {
			http.Error(w, "invalid sandbox_id", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"stopped":true}`))
	}))
	mux.HandleFunc("/v1/machines/destroy", s.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			SandboxID string `json:"sandbox_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil || s.DestroyContainer(p.SandboxID) != nil {
			http.Error(w, "invalid sandbox_id", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"destroyed":true}`))
	}))
	return mux
}
