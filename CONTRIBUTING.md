# Contributing to VBot

Thank you for your interest in contributing to **VBot**! This document outlines the development setup, architectural guardrails, and pull request workflow.

## Prerequisites

- **Go** `>= 1.26.2` (see [`go.mod`](go.mod))
- **Rust** stable, only if you want to run the real-runner e2e tests (the runner is built from [`agent-core`](https://github.com/curu-labs/agent-core))

## Local Development Setup

Follow the [local build section in the README](README.md#本地构建与启动) to build and start `bot-controld`, then connect the [`vbot-app`](https://github.com/curu-labs/vbot-app) desktop workbench.

Use the checks below to validate your changes before submitting a pull request.

## Architectural Guardrails

Before submitting changes, make sure your code respects VBot's core boundaries (see [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for full details):

1. **Zero-Secret Sandbox**: Never pass plaintext LLM API keys, GitHub/Gitea PATs, or MCP tokens into `vcoder-runner` environments or tool outputs. All secrets must stay encrypted inside the control plane (`internal/ecosystem.Vault`).
2. **Stateless Multi-Pod Control Plane**: Do not store cross-request coordination state solely in process memory inside `bot-controld`; persist checkpoints, delegations, and schedules in SQL / Redis so horizontal scaling works out of the box.
3. **Agent core lives in `agent-core`**: The Agent Loop, model gateway, prompts, approval policy, runner hub, session store and the `agent-rpc` contract come from [`github.com/curu-labs/agent-core`](https://github.com/curu-labs/agent-core). Do not copy or patch them here; change agent-core, release, then bump the version in `go.mod`.
4. **Contract-First RPC**: Any change to JSON-RPC frames or event payloads between Client, Control Plane, and Runner must update `specs/agent-rpc/` in agent-core (Go and Rust sides in the same PR) and maintain backward compatibility.

## Pre-Submission Checklist

Please run the following checks locally before opening a Pull Request:

```bash
gofmt -l .
go vet ./...
go test -count=1 -race ./...   # set VCODER_RUNNER_BIN to also run the real-runner e2e tests
git diff --check
```

## Commit & Pull Request Style

- Use Conventional Commits (`feat: ...`, `fix(server): ...`, `docs: ...`, `test: ...`).
- Keep PRs focused and include unit or end-to-end `-race` tests for behavioral changes.
- Never commit `.env` files, API keys, SQLite databases, or compiled binaries.

## License

By contributing to VBot, you agree that your contributions will be licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
