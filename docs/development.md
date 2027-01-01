# Development

## Requirements

Bun (the repo's package scripts all run through it) and, optionally, Rust for
the code-graph submodule (see [Code graph](code-graph.md)).

```sh
bun install
```

## Checks and tests

```sh
bun run test:unit    # unit + orchestration tests (no network, no LLMs)
bunx tsc --noEmit    # type check
bun run build        # compile the AOT factory binary into dist/
bun run e2e          # end-to-end CLI suite against dist/factory
```

The orchestration is tested through `FactoryRuntime`, an injected interface:
a fake Forgejo, agent, council and resource snapshot drive the full loop
(merge, iterate, escalate, test feedback, mirror skip, dry run).

On Windows the tests that start the shell adapters of `bin/` or a stand-in
agent script are skipped; CI runs them on Linux.

On a small machine run the heavy jobs one at a time - `bun test` and a
`svelte-check`-style type check do not share workers.

## CI

`.github/workflows/ci.yml` runs two jobs: `check` (typecheck and unit tests
with coverage) and `e2e` (compiles `dist/factory` with `bun run build`, then
runs the end-to-end suite against it).

## The board MCP

`mcp/factory-board.ts` is a small MCP server backed by Qdrant that lets several
agents announce, claim tasks and leave notes for each other:

```sh
bun run board        # start the board MCP server
```

## Repository layout

| Path | Contents |
| --- | --- |
| `bin/` | The `factory` and `board` CLI entry points and the shell adapters for agents. |
| `src/` | The factory, one folder per topic (see [Architecture](#architecture)). |
| `test/unit/` | Unit and orchestration tests, in the same folders as `src/`. |
| `test/e2e/` | The end-to-end suite against the real CLI. |
| `docs/` | This documentation. |
| `mcp/` | MCP servers (the factory board). |
| `contrib/` | Optional integrations: `contrib/agy-sandbox/` runs Antigravity CLI in a container. |
| `skills/` | The vendored agent skill catalog. |

## Architecture

`bin/` and `mcp/` only start what is in `src/`. A folder of `src/` may import
from the ones listed next to it and from itself; `test/unit/architecture.test.ts`
fails when that is broken.

| Folder | Contents | May import from |
| --- | --- | --- |
| `shared/` | Processes, paths, the run lock and text helpers. | - |
| `config/` | The shape of `factory.config.json`, its defaults, reading and checking it. | `shared` |
| `forgejo/` | What the factory needs from Forgejo (`api.ts`) and the REST client (`http.ts`). | `shared` |
| `host/` | Memory and disk checks, the homelab's ports and services. | `shared` |
| `skills/` | Finding and ranking skills. | `shared` |
| `git/` | Providers and tokens, checkout, clone, sync to GitHub, the changelog rule. | `shared`, `config` |
| `agents/` | The `ai` settings and running an agent CLI with them. | `shared`, `config` |
| `board/` | The shared board, its Qdrant storage and its text format. | `shared`, `config` |
| `mcp/` | An MCP server over stdio and the board's tools. | `shared`, `board` |
| `factory/` | The run itself: queue, rounds, council, milestones. | all above except `mcp` |
| `cli/` | One file per command, connecting everything. | all above except `mcp` |

Where a change goes:

- **A step in a round** (a new check before the review): a function in
  `factory/round.ts`, added to the chain in `playRound`. It returns `null` to go
  on, or how the round ended.
- **Something the run needs from outside**: a field in `FactoryRuntime`
  (`factory/runtime.ts`), connected in `cli/run.ts` and faked in the tests.
- **An agent CLI**: its name in `agents/settings.ts`, its arguments in
  `agents/invocation.ts`.
- **A git host**: its kind in `config/types.ts`, its login in `gitAuthArgs`
  (`git/providers.ts`).
- **A setting**: its type in `config/types.ts`, its default in
  `config/defaults.ts`, its check in `config/load.ts`.
- **A command**: a file in `cli/` and a line in `cli/factory.ts`.
- **A board tool for agents**: an entry in `mcp/board-tools.ts`.
