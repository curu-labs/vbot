package sandboxpool

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/curu-labs/vbot/cloud/internal/tenant"
)

type memRoundTripper struct {
	handler http.Handler
}

func (rt memRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	rt.handler.ServeHTTP(rec, req)
	return rec.Result(), nil
}

func TestKubernetesSandboxPoolProvisionQuotaOwnershipAndIdleReap(t *testing.T) {
	var mu sync.Mutex
	createdPods := make(map[string]map[string]any)

	k8sMux := http.NewServeMux()
	k8sMux.HandleFunc("/api/v1/namespaces/vcoder-sandboxes/pods", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sa-token-secret" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		var pod map[string]any
		if err := json.Unmarshal(raw, &pod); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		meta := pod["metadata"].(map[string]any)
		name := meta["name"].(string)
		mu.Lock()
		createdPods[name] = pod
		mu.Unlock()
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write(raw)
	})
	k8sMux.HandleFunc("/api/v1/namespaces/vcoder-sandboxes/pods/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		parts := strings.Split(r.URL.Path, "/")
		name := parts[len(parts)-1]
		mu.Lock()
		delete(createdPods, name)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"Success"}`))
	})

	driver := NewKubernetesDriver(KubernetesDriverConfig{
		APIServerURL:     "https://k8s.internal",
		Namespace:        "vcoder-sandboxes",
		BearerToken:      "sa-token-secret",
		RuntimeClassName: "kata",
		HTTPClient:       &http.Client{Transport: memRoundTripper{handler: k8sMux}},
	})

	authn := tenant.NewAuthenticator("cluster-jwt-secret")
	mgr := NewManager(driver, authn, nil, ManagerConfig{
		ControlPlaneWSURL:   "ws://agent-cored.vcoder.svc:8787/ws/runner",
		MaxSandboxesPerUser: 2,
		IdleTTL:             10 * time.Minute,
	})

	alice := tenant.Principal{OrgID: "org_acme", UserID: "alice@example.com"}
	bob := tenant.Principal{OrgID: "org_acme", UserID: "bob@example.com"}

	// 1. Provision first sandbox for Alice (with git bootstrap)
	sb1, err := mgr.Provision(context.Background(), alice, ProvisionRequest{
		RepoURL:   "https://git.example.com/ai/vcoder.git",
		GitBranch: "main",
	})
	if err != nil {
		t.Fatalf("provision sb1: %v", err)
	}
	if !strings.HasPrefix(sb1.SandboxID, "vm-") || sb1.Status != StatusReady {
		t.Fatalf("unexpected sandbox instance: %+v", sb1)
	}

	// Verify hardened Kata K8s Pod manifest (automountServiceAccountToken=false + git-bootstrap initContainer)
	mu.Lock()
	podObj := createdPods["vcoder-"+sb1.SandboxID]
	mu.Unlock()
	specObj := podObj["spec"].(map[string]any)
	if specObj["runtimeClassName"] != "kata" || specObj["automountServiceAccountToken"] != false {
		t.Fatalf("expected hardened kata pod spec, got %+v", specObj)
	}
	if _, hasInit := specObj["initContainers"]; !hasInit {
		t.Fatalf("expected git-bootstrap initContainer when RepoURL is set")
	}

	// 2. Calling Provision again with the same repo reuses warm sandbox `sb1`
	reused, err := mgr.Provision(context.Background(), alice, ProvisionRequest{
		RepoURL:   "https://git.example.com/ai/vcoder.git",
		GitBranch: "main",
	})
	if err != nil || reused.SandboxID != sb1.SandboxID {
		t.Fatalf("expected warm sandbox reuse (%s), got %+v (err=%v)", sb1.SandboxID, reused, err)
	}

	// 3. Provision second distinct sandbox (`ForceNew: true`), then verify 3rd hits per-user quota (2)
	sb2, err := mgr.Provision(context.Background(), alice, ProvisionRequest{ForceNew: true})
	if err != nil || sb2.SandboxID == sb1.SandboxID {
		t.Fatalf("expected distinct second sandbox, got %+v (err=%v)", sb2, err)
	}
	if _, err := mgr.Provision(context.Background(), alice, ProvisionRequest{ForceNew: true}); !errors.Is(err, tenant.ErrQuotaExceeded) {
		t.Fatalf("expected ErrQuotaExceeded on 3rd sandbox, got %v", err)
	}

	// 4. Cross-user release & cross-user AuthorizeSandbox are strictly forbidden
	if err := mgr.Release(context.Background(), bob, sb1.SandboxID); !errors.Is(err, tenant.ErrForbidden) {
		t.Fatalf("expected ErrForbidden when Bob releases Alice's VM, got %v", err)
	}
	if err := mgr.AuthorizeSandbox(context.Background(), bob, sb1.SandboxID); !errors.Is(err, tenant.ErrForbidden) {
		t.Fatalf("expected ErrForbidden when Bob accesses Alice's VM, got %v", err)
	}
	if err := mgr.AuthorizeSandbox(context.Background(), alice, sb1.SandboxID); err != nil {
		t.Fatalf("expected Alice allowed to access her own VM, got %v", err)
	}

	// 4b. Option injection and unsafe schemes in RepoURL / GitBranch are rejected
	for _, bad := range []ProvisionRequest{
		{RepoURL: "--upload-pack=touch /tmp/pwn", ForceNew: true},
		{RepoURL: "ext::sh -c touch% /tmp/pwn", ForceNew: true},
		{RepoURL: "file:///etc/passwd", ForceNew: true},
		{RepoURL: "https://git.example.com/ai/vcoder.git", GitBranch: "--orphan=bad", ForceNew: true},
		{RepoURL: "https://git.example.com/ai/vcoder.git", GitBranch: "../refs/heads/main", ForceNew: true},
	} {
		if _, err := mgr.Provision(context.Background(), bob, bad); err == nil {
			t.Fatalf("expected malicious git clone input %+v to be rejected", bad)
		}
	}

	// 5. Alice releases sb1 cleanly; idle reaper cleans up sb2 after TTL
	if err := mgr.Release(context.Background(), alice, sb1.SandboxID); err != nil {
		t.Fatalf("release sb1: %v", err)
	}
	reaped := mgr.ReapExpired(context.Background(), time.Now().Add(15*time.Minute))
	if reaped != 1 {
		t.Fatalf("expected 1 expired sandbox reaped, got %d", reaped)
	}
	mu.Lock()
	remainingPods := len(createdPods)
	mu.Unlock()
	if remainingPods != 0 {
		t.Fatalf("expected 0 K8s pods remaining after release + reap, got %d", remainingPods)
	}
}
