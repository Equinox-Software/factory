# Changelog

User-visible changes to the software factory,
newest first. One section per day with changes; internal work (refactors,
tests, tooling, deployment) is left out.

## 2026-12-28

### Added

- **Antigravity CLI backend and sandbox** - the implementer and the council can
  run through the Antigravity CLI (`agy`) in Enterprise Gateway mode, either
  natively (`"cli": "agy"`) or inside the containerized
  `contrib/agy-sandbox/` via `bin/agy-sandbox-agent.sh` with deterministic
  mock, magpie alias proxy or a real gateway backend. The sandbox works with
  rootless Podman or Docker and keeps its logs outside the factory checkout.

## 2026-12-23

### Added

- **BYOK and local AI backends** - the implementer and the council can run
  through OpenCode, Claude Code, Codex or a custom command, with your own API
  keys or a local model server, configured in the `ai` block of the factory
  config.
