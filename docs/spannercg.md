# SpannerCG

SpannerCG is an **optional dependency** of the factory: a code-intelligence
index that stores a repository as a queryable graph of symbols, calls and
dependencies, served over MCP (and a CLI) to coding agents. When it is set up,
the implementer agent can ask "which functions call this method, what breaks if
I change it, which tests are relevant" instead of grepping through files. When
it is not set up, the factory works exactly as before - the agent falls back to
its normal search and read tools.

Nothing in the factory requires SpannerCG. It is a local/team tool that makes
the agent cheaper and more accurate, so it is worth setting up once and
sharing the index.

## What it gives an agent

- **Relevant source in one call** - `spannercg_explore` returns the verbatim,
  line-numbered source of the symbols that matter for a question, grouped by
  file, plus the call path between them.
- **Blast radius** - callers, callees and dependents of a symbol, including
  dynamic dispatch (callbacks, re-renders) that grep cannot follow.
- **Cross-repo context** - one shared index can serve many repositories, so a
  question can name a repo that is not even checked out.
- **Fewer round trips** - one explore call usually replaces dozens of
  grep/read/search steps, which is exactly the token budget the agent would
  otherwise burn on finding code.

## Lean local rewrite (submodule)

`spannercg/` is a git submodule for our low-memory rewrite of SpannerCG:
<https://github.com/Equinox-Software/spannercg>. It keeps the same local
workflow (`.spannercg/`, `spannercg.json`, the core CLI commands and the nine
`spannercg_*` MCP tools) but replaces Node.js, tree-sitter WASM and the
Spanner Omni backend with one dependency-free Rust binary and a compact
memory-mapped index in `.spannercg/spannercg.db`.

On a 149-file copy of this repo the rewrite measured ~1.5–1.8 ms and ~5.6 MB
RSS per query, with a ~15 ms / ~7.7 MB full index. The upstream Node CLI uses
~66–159 MB RSS per call plus a ~1.3 GB Spanner Omni container, and its warm MCP
daemon sits around ~240 MB.

```sh
cargo build --release --offline --manifest-path spannercg/Cargo.toml
spannercg/target/release/spannercg index .
spannercg/target/release/spannercg explore "FactoryConfig"
spannercg/target/release/spannercg serve --mcp
```

A `.spannercg/spannercg.db` left by upstream SpannerCG is SQLite; rebuild it
once with the rewrite (or keep using the installed upstream CLI until you are
ready to switch). The rewrite covers 14 languages with heuristic extraction and
does not implement SCIP, shared Spanner/Omni instances, the watcher/daemon pool
or the HTML dashboard — see `spannercg/README.md` for the full comparison.

## Setup

SpannerCG runs on Node.js 22.16 or later. The CLI is the npm package
`@google-cloud/spannercg`:

```sh
npm i -g @google-cloud/spannercg
spannercg --version
```

It needs a Spanner backend - either Google Cloud Spanner (a shared instance for
a team) or a local Spanner Omni container on a single machine:

```sh
# cloud: sign in, then provision or connect
gcloud auth application-default login
spannercg setup            # guided: provision/verify the shared instance

# local: Spanner Omni in a container, then
spannercg setup --backend omni
```

Indexing is per repository and always the user's decision:

```sh
cd <repo>
spannercg census          # classify files, suggest exclude patterns
spannercg index --store-source
```

This writes a small `spannercg.json` (the repo id and exclude patterns - never
cloud coordinates) and a local `.spannercg/` state directory. Commit
`spannercg.json` so other clones can attach to the same graph. After changes,
`spannercg sync` pushes only the delta; the MCP server also auto-syncs while an
agent works in a repo.

Finally, wire the MCP server into the agents:

```sh
spannercg install         # detects Claude Code, Codex, opencode, Cursor, ...
```

## Using it in this repo

This repository ships convenience scripts:

| Script | What it does |
| --- | --- |
| `bun run cg:explore "<query>"` | relevant symbols' source plus call paths |
| `bun run cg:node <symbol\|file>` | one symbol or file with its caller/callee trail |
| `bun run cg:status` | every indexed repo on the shared instance and its stats |
| `bun run cg:sync` | push changes since the last index |
| `bun run cg:index` | full rebuild - only when the user asks |

The full CLI has more: `spannercg files`, `callers`, `callees`, `impact`,
`affected`, `query`, `repos`; `spannercg --help` lists them all.

Rules of thumb:

- Ask SpannerCG before grep/read in an indexed repo, and do not re-verify its
  output with grep - it comes from full AST analysis.
- Never index a repository on your own initiative; indexing is a user choice.
- If a repo has no `.spannercg/` directory, skip it entirely and use the
  built-in tools.
