package docker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	sandboxprovider "github.com/curu-labs/vbot-controld/sandbox-provider"
)

// Client implements both `sandboxprovider.Driver` and `sandboxprovider.HibernatableDriver` by delegating
// container / microVM lifecycle operations (`create`, `start`, `stop`, `destroy`) to the
// standalone `provisionerd` daemon over authenticated HTTP — keeping `controld` completely
// decoupled from `docker.sock` (`DEVELOPMENT.md` §2).
type Client struct {
	baseURL    string
	authToken  string
	httpClient *http.Client
}

func NewClient(baseURL, authToken string, client *http.Client) *Client {
	if client == nil {
		client = &http.Client{Timeout: 45 * time.Second}
	}
	return &Client{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		authToken:  strings.TrimSpace(authToken),
		httpClient: client,
	}
}

func (d *Client) Name() string {
	return "provisionerd-http"
}

func (d *Client) CreateSandbox(ctx context.Context, spec sandboxprovider.SandboxSpec) (string, error) {
	var out struct {
		WorkspaceDir string `json:"workspace_dir"`
	}
	if err := d.post(ctx, "/v1/machines/create", spec, &out); err != nil {
		return "", err
	}
	if out.WorkspaceDir == "" {
		out.WorkspaceDir = "/workspace"
	}
	return out.WorkspaceDir, nil
}

func (d *Client) StartSandbox(ctx context.Context, spec sandboxprovider.SandboxSpec) (string, error) {
	var out struct {
		WorkspaceDir string `json:"workspace_dir"`
	}
	if err := d.post(ctx, "/v1/machines/start", spec, &out); err != nil {
		return "", err
	}
	if out.WorkspaceDir == "" {
		out.WorkspaceDir = "/workspace"
	}
	return out.WorkspaceDir, nil
}

func (d *Client) StopSandbox(ctx context.Context, sandboxID string) error {
	return d.post(ctx, "/v1/machines/stop", map[string]string{"sandbox_id": sandboxID}, nil)
}

func (d *Client) DestroySandbox(ctx context.Context, sandboxID string) error {
	return d.post(ctx, "/v1/machines/destroy", map[string]string{"sandbox_id": sandboxID}, nil)
}

func (d *Client) post(ctx context.Context, path string, payload any, out any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if d.authToken != "" {
		req.Header.Set("Authorization", "Bearer "+d.authToken)
	}
	resp, err := d.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return fmt.Errorf("provisionerd %s HTTP %d: %s", path, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	if out != nil {
		return json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(out)
	}
	return nil
}
