## Summary

<!-- Briefly describe what this PR changes and why. -->

## Changes

- 

## Verification

- [ ] `pnpm check:ui-sync && pnpm typecheck && pnpm build`
- [ ] `cargo test --locked --workspace --manifest-path crates/Cargo.toml`
- [ ] `go -C cloud test -count=1 -race ./...`
- [ ] Verified no secrets, internal URLs, or build artifacts are included
