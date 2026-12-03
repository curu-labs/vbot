package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/weank1984/VBot/cloud/internal/cluster"
	"github.com/weank1984/VBot/cloud/internal/ecosystem"
	"github.com/weank1984/VBot/cloud/internal/llm"
	"github.com/weank1984/VBot/cloud/internal/loop"
	"github.com/weank1984/VBot/cloud/internal/policy"
	"github.com/weank1984/VBot/cloud/internal/runner"
	"github.com/weank1984/VBot/cloud/internal/sandboxpool"
	"github.com/weank1984/VBot/cloud/internal/server"
	"github.com/weank1984/VBot/cloud/internal/session"
	"github.com/weank1984/VBot/cloud/internal/tenant"
)

func main() {
	addr := flag.String("addr", ":8787", "HTTP/WebSocket listen address")
	pgDSN := flag.String("pg-dsn", os.Getenv("VCODER_PG_DSN"), "PostgreSQL DSN for multi-pod production clusters")
	dbPath := flag.String("db", ":memory:", "SQLite database path when -pg-dsn is unset")
	redisAddr := flag.String("redis-addr", os.Getenv("VCODER_REDIS_ADDR"), "Optional Redis host:port for cross-pod routing & hot streams")
	redisPass := flag.String("redis-pass", os.Getenv("VCODER_REDIS_PASS"), "Optional Redis password")
	podID := flag.String("pod-id", os.Getenv("POD_NAME"), "Unique pod identifier in K8s cluster")
	podPeerURL := flag.String("pod-peer-url", os.Getenv("VCODER_POD_PEER_URL"), "Internal HTTP URL reachable by peer pods")
	jwtSecret := flag.String("jwt-secret", os.Getenv("VCODER_JWT_SECRET"), "HMAC-SHA256 JWT secret for multi-tenant auth")
	internalSecret := flag.String("internal-secret", os.Getenv("VCODER_INTERNAL_SECRET"), "Shared secret for /internal/runner-rpc")
	runnerToken := flag.String("runner-token", os.Getenv("VCODER_RUNNER_TOKEN"), "Static runner token (when jwt-secret is unset)")
	maxTurnsPerUser := flag.Int("max-turns-per-user", 5, "Maximum concurrent running turns per user")
	maxTPMPerUser := flag.Int("max-tpm-per-user", 250000, "Maximum tokens per minute per user")
	providerKind := flag.String("provider", "anthropic", "LLM provider: anthropic | openai")
	baseURL := flag.String("llm-base-url", os.Getenv("VCODER_LLM_BASE_URL"), "LLM gateway base URL")
	webDist := flag.String("web-dist", os.Getenv("VCODER_WEB_DIST"), "Optional Web Bot static dist directory to serve at /")

	// Enterprise OIDC / SSO flags
	oidcIssuer := flag.String("oidc-issuer", os.Getenv("VCODER_OIDC_ISSUER"), "Enterprise OIDC Issuer URL")
	oidcClientID := flag.String("oidc-client-id", os.Getenv("VCODER_OIDC_CLIENT_ID"), "Enterprise OIDC Client ID")
	oidcClientSecret := flag.String("oidc-client-secret", os.Getenv("VCODER_OIDC_CLIENT_SECRET"), "Enterprise OIDC Client Secret")
	oidcRedirectURL := flag.String("oidc-redirect-url", os.Getenv("VCODER_OIDC_REDIRECT_URL"), "Enterprise OIDC Redirect Callback URL")
	oidcProviderName := flag.String("oidc-provider-name", os.Getenv("VCODER_OIDC_PROVIDER_NAME"), "Display name for SSO login button")
	allowedOriginsFlag := flag.String("allowed-origins", os.Getenv("VCODER_ALLOWED_ORIGINS"), "Comma-separated allowed return origins for /auth/login redirects")
	devSSO := flag.Bool("dev-sso", os.Getenv("VCODER_DEV_SSO") == "1", "Enable local developer SSO login redirect (/auth/login)")

	// Cloud Sandbox VM Pool flags
	sandboxDriverName := flag.String("sandbox-driver", os.Getenv("VCODER_SANDBOX_DRIVER"), "Cloud sandbox VM driver: k8s | local | none")
	sandboxK8sNS := flag.String("sandbox-k8s-ns", os.Getenv("VCODER_SANDBOX_K8S_NS"), "Kubernetes namespace for sandbox runner Pods")
	sandboxRuntimeClass := flag.String("sandbox-runtime-class", os.Getenv("VCODER_SANDBOX_RUNTIME_CLASS"), "K8s RuntimeClassName (e.g. kata | gvisor)")
	sandboxRunnerImage := flag.String("sandbox-runner-image", os.Getenv("VCODER_SANDBOX_IMAGE"), "Container image for Cloud VM vcoder-runner")
	sandboxRunnerBin := flag.String("sandbox-runner-bin", os.Getenv("VCODER_SANDBOX_RUNNER_BIN"), "Local vcoder-runner binary path when -sandbox-driver=local")
	provisionerURL := flag.String("provisioner-url", os.Getenv("VCODER_PROVISIONER_URL"), "HTTP base URL of standalone provisionerd when -sandbox-driver=provisioner")
	provisionerToken := flag.String("provisioner-token", os.Getenv("VCODER_PROVISIONER_TOKEN"), "Bearer secret for standalone provisionerd")
	sandboxWSURL := flag.String("sandbox-ws-url", os.Getenv("VCODER_SANDBOX_WS_URL"), "Control plane /ws/runner URL injected into sandbox VMs")
	maxSandboxesPerUser := flag.Int("max-sandboxes-per-user", 3, "Maximum concurrent Cloud Sandbox VMs per user")
	sandboxIdleTTL := flag.Duration("sandbox-idle-ttl", 30*time.Minute, "Idle TTL before Cloud Sandbox VMs are reaped")

	// Trusted Cloud WebSearch flags (Anthropic Messages WebSearch or Brave Search)
	webSearchBackend := flag.String("websearch-backend", os.Getenv("VCODER_WEBSEARCH_BACKEND"), "WebSearch backend: anthropic | brave (auto-detected from env if unset)")
	webSearchBaseURL := flag.String("websearch-base-url", os.Getenv("VCODER_WEBSEARCH_BASE_URL"), "Anthropic-compatible WebSearch gateway base URL")
	webSearchModel := flag.String("websearch-model", os.Getenv("VCODER_WEBSEARCH_MODEL"), "WebSearch orchestration model")
	webSearchMaxResults := flag.Int("websearch-max-results", 0, "Maximum results per WebSearch call")
	vaultMasterKey := flag.String("vault-key", os.Getenv("VCODER_MASTER_KEY"), "AES-256-GCM master key material for encrypting stored user credentials")
	allowPrivateMCP := flag.Bool("allow-private-mcp", os.Getenv("VCODER_ALLOW_PRIVATE_MCP") == "1", "Allow private/internal IPs for self-hosted Gitea/MCP in trusted networks")
	flag.Parse()

	providerExplicit := false
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "provider" {
			providerExplicit = true
		}
	})
	getenv := makeLayeredGetenv()

	var hotBus cluster.EventBus
	var dir cluster.RunnerDirectory
	if *redisAddr != "" {
		rc := cluster.NewRedisClusterBackend(*redisAddr, *redisPass)
		hotBus = rc
		dir = rc
	} else {
		hotBus = cluster.NewMemoryEventBus(2048)
		dir = cluster.NewMemoryRunnerDirectory()
	}

	var store *session.SQLStore
	var err error
	if *pgDSN != "" {
		store, err = session.NewPostgresStore(*pgDSN, hotBus)
	} else {
		store, err = session.NewSQLiteStoreWithBus(*dbPath, hotBus)
	}
	if err != nil {
		log.Fatalf("init session store: %v", err)
	}
	defer store.Close()

	llmAuthToken := strings.TrimSpace(getenv("VBOT_AUTH_TOKEN"))
	llmAPIKey := strings.TrimSpace(getenv("VBOT_API_KEY"))
	llmCred := llmAuthToken
	if llmCred == "" {
		llmCred = llmAPIKey
	}
	resolvedBaseURL := strings.TrimSpace(*baseURL)
	if resolvedBaseURL == "" {
		resolvedBaseURL = strings.TrimSpace(getenv("VBOT_LLM_BASE_URL"))
	}
	if resolvedBaseURL == "" {
		resolvedBaseURL = strings.TrimSpace(getenv("VCODER_LLM_BASE_URL"))
	}
	if !providerExplicit && getenv("OPENAI_API_KEY") != "" && getenv("ANTHROPIC_API_KEY") == "" && getenv("ANTHROPIC_AUTH_TOKEN") == "" {
		*providerKind = "openai"
	}

	var modelProvider llm.Provider
	switch *providerKind {
	case "openai":
		apiKey := llmCred
		if apiKey == "" {
			apiKey = strings.TrimSpace(getenv("OPENAI_API_KEY"))
		}
		if resolvedBaseURL == "" {
			resolvedBaseURL = strings.TrimSpace(getenv("OPENAI_BASE_URL"))
		}
		modelProvider = llm.NewOpenAICompatibleProvider(resolvedBaseURL, apiKey)
	default:
		apiKey := llmCred
		useBearer := llmAuthToken != ""
		if apiKey == "" {
			if tok := strings.TrimSpace(getenv("ANTHROPIC_AUTH_TOKEN")); tok != "" {
				apiKey = tok
				useBearer = true
			} else {
				apiKey = strings.TrimSpace(getenv("ANTHROPIC_API_KEY"))
			}
		}
		if resolvedBaseURL == "" {
			resolvedBaseURL = strings.TrimSpace(getenv("ANTHROPIC_BASE_URL"))
		}
		prov := llm.NewAnthropicProvider(resolvedBaseURL, apiKey)
		prov.UseBearerAuth = useBearer
		modelProvider = prov
	}

	var allowedOrigins []string
	for _, part := range strings.Split(*allowedOriginsFlag, ",") {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			allowedOrigins = append(allowedOrigins, trimmed)
		}
	}

	authn := tenant.NewAuthenticator(*jwtSecret)
	var oidcProv *tenant.OIDCProvider
	if *oidcIssuer != "" && *oidcClientID != "" {
		oidcProv = tenant.NewOIDCProvider(tenant.OIDCConfig{
			ProviderName:   *oidcProviderName,
			IssuerURL:      *oidcIssuer,
			ClientID:       *oidcClientID,
			ClientSecret:   *oidcClientSecret,
			RedirectURL:    *oidcRedirectURL,
			AllowedOrigins: allowedOrigins,
		}, authn)
	}

	limiter := tenant.NewLimiter(tenant.QuotaConfig{
		MaxConcurrentTurnsPerUser: *maxTurnsPerUser,
		MaxTokensPerMinutePerUser: *maxTPMPerUser,
	})
	hub := runner.NewClusterHub(*runnerToken, runner.HubOptions{
		PodID:          *podID,
		PodPeerURL:     *podPeerURL,
		Directory:      dir,
		Authenticator:  authn,
		InternalSecret: *internalSecret,
	})

	var sandboxMgr *sandboxpool.Manager
	wsTarget := *sandboxWSURL
	if wsTarget == "" {
		hostAddr := strings.TrimSpace(*addr)
		if strings.HasPrefix(hostAddr, ":") {
			hostAddr = "127.0.0.1" + hostAddr
		}
		wsTarget = "ws://" + hostAddr + "/ws/runner"
	}
	var drv sandboxpool.Driver
	switch *sandboxDriverName {
	case "k8s", "kubernetes":
		drv = sandboxpool.NewKubernetesDriver(sandboxpool.KubernetesDriverConfig{
			Namespace:        *sandboxK8sNS,
			RuntimeClassName: *sandboxRuntimeClass,
		})
	case "local":
		drv = sandboxpool.NewLocalProcessDriver(*sandboxRunnerBin, "")
	case "provisioner", "provisionerd":
		drv = sandboxpool.NewProvisionerHTTPDriver(*provisionerURL, *provisionerToken, nil)
	}
	if drv != nil {
		sandboxMgr = sandboxpool.NewManager(drv, authn, hub, sandboxpool.ManagerConfig{
			ControlPlaneWSURL:   wsTarget,
			DefaultRunnerImage:  *sandboxRunnerImage,
			MaxSandboxesPerUser: *maxSandboxesPerUser,
			IdleTTL:             *sandboxIdleTTL,
			WaitForRunnerOnline: *sandboxDriverName == "k8s" || *sandboxDriverName == "provisioner" || *sandboxDriverName == "provisionerd" || *sandboxRunnerBin != "",
		})
		db, pg := store.Database()
		sandboxMgr.AttachSQLStore(db, pg)
		sandboxMgr.StartReaper(context.Background(), time.Minute)
	}

	webSearchMgr := ecosystem.NewWebSearchFromEnv(
		*webSearchBackend,
		*webSearchBaseURL,
		*webSearchModel,
		*webSearchMaxResults,
		getenv,
	)

	broker := policy.NewBroker()
	engine := loop.NewEngine(store, hub, broker, modelProvider, loop.Config{
		Limiter:   limiter,
		WebSearch: webSearchMgr,
	})
	cp := server.NewAuthenticatedControlPlane(store, hub, engine, authn)
	cp.OIDC = oidcProv
	cp.DevSSO = *devSSO
	cp.AllowedOrigins = allowedOrigins
	cp.Sandboxes = sandboxMgr
	cp.WebDistDir = *webDist
	vKey := strings.TrimSpace(*vaultMasterKey)
	if vKey == "" {
		vKey = strings.TrimSpace(*jwtSecret)
	}
	cp.VaultMasterKey = vKey
	cp.AllowPrivateEndpoints = *allowPrivateMCP
	cp.StartScheduler(context.Background(), 15*time.Second)

	log.Printf("[bot-controld] listening on %s (provider=%s, pg=%t, redis=%t, auth=%t, oidc=%t, websearch=%t, sandbox=%q, web=%q)",
		*addr, *providerKind, *pgDSN != "", *redisAddr != "", authn.Enabled(), oidcProv != nil && oidcProv.Enabled(), webSearchMgr.Enabled(), *sandboxDriverName, *webDist)
	if err := http.ListenAndServe(*addr, cp.Handler()); err != nil {
		log.Fatalf("server exited: %v", err)
	}
}

func makeLayeredGetenv() func(string) string {
	var fileEnv map[string]string
	home := os.Getenv("VCODER_HOME")
	if home == "" {
		if userHome, err := os.UserHomeDir(); err == nil && userHome != "" {
			home = filepath.Join(userHome, ".vcoder")
		}
	}
	if home != "" {
		if raw, err := os.ReadFile(filepath.Join(home, "settings.json")); err == nil {
			var parsed struct {
				Env map[string]string `json:"env"`
			}
			if json.Unmarshal(raw, &parsed) == nil {
				fileEnv = parsed.Env
			}
		}
	}
	return func(key string) string {
		if v := os.Getenv(key); v != "" {
			return v
		}
		if fileEnv != nil {
			return fileEnv[key]
		}
		return ""
	}
}
