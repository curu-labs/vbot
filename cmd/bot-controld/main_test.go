package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseDotEnvAndLayeredGetenvPrecedence(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, ".env")
	raw := `# comment line
VCODER_JWT_SECRET="dotenv-jwt-secret"
export VCODER_DEV_SSO=1
VBOT_LLM_BASE_URL=https://gateway.example.com # inline comment
QUOTED_WITH_HASH="val # keep"
`
	if err := os.WriteFile(envPath, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	parsed, err := parseDotEnvFile(envPath)
	if err != nil {
		t.Fatalf("parseDotEnvFile: %v", err)
	}
	if parsed["VCODER_JWT_SECRET"] != "dotenv-jwt-secret" ||
		parsed["VCODER_DEV_SSO"] != "1" ||
		parsed["VBOT_LLM_BASE_URL"] != "https://gateway.example.com" ||
		parsed["QUOTED_WITH_HASH"] != "val # keep" {
		t.Fatalf("unexpected parsed dotenv map: %+v", parsed)
	}

	vcoderHome := filepath.Join(dir, "vcoder-home")
	_ = os.MkdirAll(vcoderHome, 0o700)
	_ = os.WriteFile(
		filepath.Join(vcoderHome, "settings.json"),
		[]byte(`{"env":{"VCODER_JWT_SECRET":"settings-jwt","SETTINGS_ONLY":"from-settings"}}`),
		0o600,
	)

	t.Setenv("VCODER_HOME", vcoderHome)
	t.Setenv("VBOT_LLM_BASE_URL", "https://os-env-wins.example.com")

	getenv, loaded := makeLayeredGetenv(envPath)
	if loaded != envPath {
		t.Fatalf("expected loaded path %q, got %q", envPath, loaded)
	}
	if got := getenv("VBOT_LLM_BASE_URL"); got != "https://os-env-wins.example.com" {
		t.Fatalf("OS env must beat .env, got %q", got)
	}
	if got := getenv("VCODER_JWT_SECRET"); got != "dotenv-jwt-secret" {
		t.Fatalf(".env must beat settings.json, got %q", got)
	}
	if got := getenv("SETTINGS_ONLY"); got != "from-settings" {
		t.Fatalf("settings.json fallback failed, got %q", got)
	}
}
