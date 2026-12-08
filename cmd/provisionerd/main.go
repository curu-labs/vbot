package main

import (
	"crypto/subtle"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/curu-labs/vbot-controld/internal/sandboxpool"
)

var validContainerIDRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$`)

// normalizeDockerCPUs converts Kubernetes CPU quantities (`2000m`, `500m`, `2`, `1.5`)
// into valid Docker `--cpus` decimal core strings (`2`, `0.5`, `2`, `1.5`).
func normalizeDockerCPUs(raw string) (string, error) {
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

// normalizeDockerMemory converts Kubernetes binary memory quantities (`2Gi`, `512Mi`, `1024Ki`)
// into Docker `--memory` flags (`2g`, `512m`, `1024k`).
func normalizeDockerMemory(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	return strings.ToLower(strings.TrimSuffix(s, "i"))
}

func main() {
	addr := flag.String("addr", ":8795", "HTTP listen address for provisionerd")
	token := flag.String("token", os.Getenv("PROVISIONER_TOKEN"), "Shared Bearer secret between bot-controld and provisionerd")
	machinesDir := flag.String("machines-dir", os.Getenv("HOST_MACHINES_DIR"), "Host base directory storing persistent per-user /workspace volumes")
	defaultImage := flag.String("image", os.Getenv("VBOT_MACHINE_IMAGE"), "Default Docker image for persistent user Machines")
	dockerBin := flag.String("docker-bin", "docker", "Container CLI binary (docker or podman)")
	flag.Parse()

	if *machinesDir == "" {
		*machinesDir = filepath.Join(os.TempDir(), "vbot-machines")
	}
	if *defaultImage == "" {
		*defaultImage = "vbot-machine:latest"
	}

	requireAuth := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if *token != "" {
				got := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
				if subtle.ConstantTimeCompare([]byte(got), []byte(*token)) != 1 {
					http.Error(w, "unauthorized", http.StatusUnauthorized)
					return
				}
			}
			next(w, r)
		}
	}

	ensureContainer := func(spec sandboxpool.SandboxSpec) error {
		if !validContainerIDRe.MatchString(spec.SandboxID) {
			return fmt.Errorf("invalid sandbox_id %q", spec.SandboxID)
		}
		hostWS := filepath.Join(*machinesDir, spec.SandboxID, "workspace")
		if err := os.MkdirAll(hostWS, 0o777); err != nil {
			return err
		}
		_ = os.Chmod(hostWS, 0o777)
		_ = os.Chown(hostWS, 1000, 1000)

		img := strings.TrimSpace(spec.Image)
		if img == "" {
			img = *defaultImage
		}

		// If container already exists (hibernated via `docker stop`), start it with preserved volume
		// unless a freshly rotated `VCODER_DEVICE_TOKEN` requires recreating the container around `hostWS`.
		inspectCmd := exec.Command(*dockerBin, "inspect", "--format", "{{.State.Running}}|{{range .Config.Env}}{{println .}}{{end}}", spec.SandboxID)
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
				if startOut, serr := exec.Command(*dockerBin, "start", spec.SandboxID).CombinedOutput(); serr != nil {
					return fmt.Errorf("docker start %s: %w (%s)", spec.SandboxID, serr, strings.TrimSpace(string(startOut)))
				}
				return nil
			}
			_, _ = exec.Command(*dockerBin, "rm", "-f", spec.SandboxID).CombinedOutput()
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
		if cpus, err := normalizeDockerCPUs(spec.CPULimit); err != nil {
			return err
		} else if cpus != "" {
			args = append(args, "--cpus", cpus)
		}
		if mem := normalizeDockerMemory(spec.MemoryLimit); mem != "" {
			args = append(args, "--memory", mem)
		}
		args = append(args, img)
		out, err := exec.Command(*dockerBin, args...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("docker run %s: %w (%s)", spec.SandboxID, err, strings.TrimSpace(string(out)))
		}
		return nil
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/v1/machines/create", requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var spec sandboxpool.SandboxSpec
		if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := ensureContainer(spec); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"workspace_dir": "/workspace"})
	}))
	mux.HandleFunc("/v1/machines/start", requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var spec sandboxpool.SandboxSpec
		if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := ensureContainer(spec); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"workspace_dir": "/workspace"})
	}))
	mux.HandleFunc("/v1/machines/stop", requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			SandboxID string `json:"sandbox_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil || !validContainerIDRe.MatchString(p.SandboxID) {
			http.Error(w, "invalid sandbox_id", http.StatusBadRequest)
			return
		}
		// `docker stop` stops compute only; host volume `/workspace` and container rootfs stay intact!
		_, _ = exec.Command(*dockerBin, "stop", "-t", "5", p.SandboxID).CombinedOutput()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"stopped":true}`))
	}))
	mux.HandleFunc("/v1/machines/destroy", requireAuth(func(w http.ResponseWriter, r *http.Request) {
		var p struct {
			SandboxID string `json:"sandbox_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&p); err != nil || !validContainerIDRe.MatchString(p.SandboxID) {
			http.Error(w, "invalid sandbox_id", http.StatusBadRequest)
			return
		}
		_, _ = exec.Command(*dockerBin, "rm", "-f", p.SandboxID).CombinedOutput()
		_ = os.RemoveAll(filepath.Join(*machinesDir, p.SandboxID))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"destroyed":true}`))
	}))

	log.Printf("[provisionerd] listening on %s (machines_dir=%s, image=%s)", *addr, *machinesDir, *defaultImage)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatalf("provisionerd exited: %v", err)
	}
}
