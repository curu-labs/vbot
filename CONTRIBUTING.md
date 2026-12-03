# Contributing to VBot

Thank you for your interest in contributing to **VBot**! This document outlines the development setup, architectural guardrails, and pull request workflow.

## Prerequisites

- **Go** `>= 1.24`
- **Rust** `>= 1.85` (`cargo`, `rustfmt`, `clippy`)
- **Node.js** `>= 20.19` (or `>= 22.12`) and **pnpm** `10.x`
- Platform dependencies for Tauri 2 (only needed when compiling the native desktop shell `vcoder-desktop` with `--features tauri-shell`):
  - **macOS**: Xcode Command Line Tools
  - **Linux (Debian/Ubuntu)**: `libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`
  - **Windows**: Microsoft C++ Build Tools + WebView2

## Local Development Setup

1. Clone the repository and install frontend dependencies:
   ```bash
   git clone https://github.com/weank1984/VBot.git
   cd VBot
   pnpm install
   ```
2. Build the web workbench, Rust runner, and Go control plane:
   ```bash
   pnpm build
   cargo build --manifest-path crates/Cargo.toml -p vcoder-runner
   go -C cloud build -o bin/ ./cmd/...
   ```
3. Start a local development stack:
   ```bash
   cp .env.example .env
   ./cloud/bin/bot-controld \
     -addr 127.0.0.1:8787 \
     -db ./data/vbot.sqlite \
     -sandbox-driver local \
     -sandbox-runner-bin ./crates/target/debug/vcoder-runner \
     -web-dist ./apps/desktop-web/dist \
     -dev-sso
   ```

## Architectural Guardrails

Before submitting changes, make sure your code respects VBot's core boundaries (see [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for full details):

1. **Zero-Secret Sandbox**: Never pass plaintext LLM API keys, GitHub/Gitea PATs, or MCP tokens into `vcoder-runner` environments or tool outputs. All secrets must stay encrypted inside the `cloud/` control plane (`ecosystem.Vault`).
2. **Stateless Multi-Pod Control Plane**: Do not store cross-request coordination state solely in process memory inside `bot-controld`; persist checkpoints, delegations, and schedules in SQL / Redis so horizontal scaling works out of the box.
3. **Contract-First RPC**: Any change to JSON-RPC frames or event payloads between Client, Control Plane, and Runner must update [`specs/agent-rpc/`](specs/agent-rpc/README.md) and maintain backward compatibility.
4. **Shared UI Mirror Integrity**: `packages/` is guarded by `pnpm check:ui-sync`. Put VBot-specific views, modals, and cloud bridge logic under `apps/desktop-web/`.

## Pre-Submission Checklist

Please run the following checks locally before opening a Pull Request:

```bash
pnpm check:ui-sync
pnpm typecheck
pnpm build
cargo test --locked --workspace --manifest-path crates/Cargo.toml
go -C cloud test -count=1 -race ./...
git diff --check
```

## Commit & Pull Request Style

- Use Conventional Commits (`feat(cloud): ...`, `fix(runner): ...`, `docs: ...`, `test: ...`).
- Keep PRs focused and include unit or end-to-end `-race` tests for behavioral changes.
- Never commit `.env` files, API keys, SQLite databases, or compiled binaries.

## License

By contributing to VBot, you agree that your contributions will be licensed under the [MIT License](LICENSE).
