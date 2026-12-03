package sandboxpool

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type KubernetesDriverConfig struct {
	APIServerURL     string
	Namespace        string
	BearerToken      string
	RuntimeClassName string // e.g. "kata" or "gvisor" for hardware/kernel VM isolation
	GitInitImage     string
	HTTPClient       *http.Client
}

// KubernetesDriver provisions isolated K8s Sandbox Pods (`vcoder-runner --mode vm`) via CoreV1 REST API
// without pulling in heavy `k8s.io/client-go` dependency trees.
type KubernetesDriver struct {
	cfg KubernetesDriverConfig
	hc  *http.Client
}

func NewKubernetesDriver(cfg KubernetesDriverConfig) *KubernetesDriver {
	if cfg.APIServerURL == "" {
		host := os.Getenv("KUBERNETES_SERVICE_HOST")
		port := os.Getenv("KUBERNETES_SERVICE_PORT")
		if host != "" && port != "" {
			cfg.APIServerURL = fmt.Sprintf("https://%s:%s", host, port)
		} else {
			cfg.APIServerURL = "https://kubernetes.default.svc"
		}
	}
	if cfg.Namespace == "" {
		if nsBytes, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace"); err == nil {
			cfg.Namespace = strings.TrimSpace(string(nsBytes))
		}
		if cfg.Namespace == "" {
			cfg.Namespace = "vcoder-sandboxes"
		}
	}
	if cfg.BearerToken == "" {
		if tokBytes, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/token"); err == nil {
			cfg.BearerToken = strings.TrimSpace(string(tokBytes))
		}
	}
	if cfg.GitInitImage == "" {
		cfg.GitInitImage = "alpine/git:2.47.2"
	}
	hc := cfg.HTTPClient
	if hc == nil {
		hc = &http.Client{
			Timeout: 20 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
			},
		}
	}
	return &KubernetesDriver{cfg: cfg, hc: hc}
}

func (d *KubernetesDriver) Name() string {
	return "kubernetes"
}

// BuildPodManifest constructs a hardened, tenant-labeled K8s Pod object for `vcoder-runner --mode vm`.
func (d *KubernetesDriver) BuildPodManifest(spec SandboxSpec) map[string]any {
	podName := "vcoder-" + spec.SandboxID
	nonRoot := true
	allowPrivEsc := false
	uid := int64(1000)

	args := []string{
		"--connect", spec.ControlPlaneWSURL,
		"--runner-id", spec.SandboxID,
		"--workspace", "/workspace",
		"--mode", "vm",
	}
	var envList []map[string]any
	if spec.DeviceToken != "" {
		args = append(args, "--token", "$(VCODER_RUNNER_TOKEN)")
		envList = append(envList, map[string]any{
			"name":  "VCODER_RUNNER_TOKEN",
			"value": spec.DeviceToken,
		})
	}

	var initContainers []map[string]any
	if spec.RepoURL != "" {
		cloneArgs := []string{"clone", "--depth", "1"}
		if spec.GitBranch != "" {
			cloneArgs = append(cloneArgs, "--branch", spec.GitBranch)
		}
		cloneArgs = append(cloneArgs, "--", spec.RepoURL, "/workspace")
		initContainers = append(initContainers, map[string]any{
			"name":         "git-bootstrap",
			"image":        d.cfg.GitInitImage,
			"args":         cloneArgs,
			"volumeMounts": []map[string]any{{"name": "workspace", "mountPath": "/workspace"}},
		})
	}

	podSpec := map[string]any{
		"automountServiceAccountToken": false,
		"restartPolicy":                "Never",
		"securityContext": map[string]any{
			"runAsNonRoot": true,
			"runAsUser":    uid,
			"fsGroup":      uid,
			"seccompProfile": map[string]any{
				"type": "RuntimeDefault",
			},
		},
		"volumes": []map[string]any{
			{
				"name": "workspace",
				"emptyDir": map[string]any{
					"sizeLimit": "10Gi",
				},
			},
		},
		"containers": []map[string]any{
			{
				"name":            "vcoder-runner",
				"image":           spec.Image,
				"imagePullPolicy": "IfNotPresent",
				"args":            args,
				"env":             envList,
				"workingDir":      "/workspace",
				"volumeMounts": []map[string]any{
					{"name": "workspace", "mountPath": "/workspace"},
				},
				"securityContext": map[string]any{
					"runAsNonRoot":             nonRoot,
					"allowPrivilegeEscalation": allowPrivEsc,
					"capabilities": map[string]any{
						"drop": []string{"ALL"},
					},
				},
				"resources": map[string]any{
					"requests": map[string]string{
						"cpu":    "250m",
						"memory": "512Mi",
					},
					"limits": map[string]string{
						"cpu":               spec.CPULimit,
						"memory":            spec.MemoryLimit,
						"ephemeral-storage": "10Gi",
					},
				},
			},
		},
	}
	if d.cfg.RuntimeClassName != "" {
		podSpec["runtimeClassName"] = d.cfg.RuntimeClassName
	}
	if len(initContainers) > 0 {
		podSpec["initContainers"] = initContainers
	}

	return map[string]any{
		"apiVersion": "v1",
		"kind":       "Pod",
		"metadata": map[string]any{
			"name":      podName,
			"namespace": d.cfg.Namespace,
			"labels": map[string]string{
				"app.kubernetes.io/name":       "vcoder-sandbox-vm",
				"app.kubernetes.io/managed-by": "agent-cored",
				"vbot.dev/runner-id": spec.SandboxID,
				"vbot.dev/org":       sanitizeK8sLabel(spec.OrgID),
				"vbot.dev/owner":     sanitizeK8sLabel(spec.OwnerUserID),
			},
		},
		"spec": podSpec,
	}
}

func (d *KubernetesDriver) CreateSandbox(ctx context.Context, spec SandboxSpec) (string, error) {
	if err := ValidateGitCloneInputs(spec.RepoURL, spec.GitBranch); err != nil {
		return "", err
	}
	manifest := d.BuildPodManifest(spec)
	rawBody, err := json.Marshal(manifest)
	if err != nil {
		return "", err
	}

	endpoint := fmt.Sprintf("%s/api/v1/namespaces/%s/pods", strings.TrimRight(d.cfg.APIServerURL, "/"), d.cfg.Namespace)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(rawBody))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if d.cfg.BearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+d.cfg.BearerToken)
	}

	resp, err := d.hc.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return "", fmt.Errorf("k8s create pod failed (%d): %s", resp.StatusCode, strings.TrimSpace(string(errBytes)))
	}
	return "/workspace", nil
}

func (d *KubernetesDriver) DestroySandbox(ctx context.Context, sandboxID string) error {
	podName := "vcoder-" + sandboxID
	endpoint := fmt.Sprintf(
		"%s/api/v1/namespaces/%s/pods/%s?gracePeriodSeconds=2",
		strings.TrimRight(d.cfg.APIServerURL, "/"),
		d.cfg.Namespace,
		podName,
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, endpoint, nil)
	if err != nil {
		return err
	}
	if d.cfg.BearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+d.cfg.BearerToken)
	}
	resp, err := d.hc.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode < 300 {
		return nil
	}
	return fmt.Errorf("k8s delete pod %s returned %d", podName, resp.StatusCode)
}

func sanitizeK8sLabel(val string) string {
	cleaned := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			return r
		}
		return '-'
	}, val)
	cleaned = strings.Trim(cleaned, "-_.")
	if len(cleaned) > 63 {
		cleaned = strings.Trim(cleaned[:63], "-_.")
	}
	if cleaned == "" {
		return "default"
	}
	return cleaned
}
