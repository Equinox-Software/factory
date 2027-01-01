# Code graph

code-graph is an **optional dependency** of the factory: a local
code-intelligence index that stores a repository as a queryable graph of
symbols, calls and dependencies, served over MCP and a CLI to coding agents.
When it is set up, an agent can ask "which functions call this method, what
breaks if I change it, which tests are relevant" instead of grepping through
files. When it is not set up, the factory works exactly as before - the agent
falls back to its normal search and read tools.

Nothing in the factory requires it. It is a local tool that makes the agent
cheaper and more accurate, so it is worth setting up once.

The project merges the former `code-graph` and SpannerCG local rewrite into one
repository: <https://github.com/Equinox-Software/code-graph>. The former
`Equinox-Software/spannercg` repository is archived. The merged binary keeps
the SpannerCG-compatible surface (`.spannercg/`, `spannercg.json`, the CLI
commands and the nine `spannercg_*` MCP tools) while remaining one
dependency-free Rust binary with no Node.js, tree-sitter WASM or Spanner Omni
backend.

## What it gives an agent

- **Relevant source in one call** - `spannercg_explore` returns the verbatim,
  line-numbered source of the symbols that matter for a question, grouped by
  file, plus call paths and caller/callee context.
- **Blast radius** - callers, callees and dependents of a symbol, including
  dynamic dispatch (callbacks, re-renders) that grep cannot follow.
- **Cross-repo context** - a local registry tracks indexed repositories, so
  queries can select a repo with `--repo` without checking it out inside the
  current tree.
- **Fewer round trips** - one explore call usually replaces dozens of
  grep/read/search steps, which is exactly the token budget the agent would
  otherwise burn on finding code.

## Submodule and build

`code-graph/` is a git submodule:
<https://github.com/Equinox-Software/code-graph>. It indexes a repository into
one compact memory-mapped file, `.spannercg/spannercg.db`, and supports 18
languages: Go, TypeScript, TSX, JavaScript, Python, Java, C#, Rust, Ruby, PHP,
C, C++, Swift, Kotlin, HTML, TOML, YAML and JSON.

```sh
./code-graph/install.sh    # builds release and installs spannercg + cg/code-graph symlinks
code-graph index .
code-graph explore "FactoryConfig"
code-graph serve --mcp
```

Manual build without installing:

```sh
cargo build --release --offline --manifest-path code-graph/Cargo.toml
code-graph/target/release/spannercg explore "FactoryConfig"
```

The MCP server exposes `spannercg_explore`, `spannercg_node`,
`spannercg_search`, `spannercg_callers`, `spannercg_callees`,
`spannercg_impact`, `spannercg_status`, `spannercg_files` and
`spannercg_list_repos`. The CLI also answers as `cg` and `spannercg` through
the installed symlinks. The local registry lives in
`~/.local/share/spannercg/repos.json`.

Its A/B harness (`code-graph/bench/ab.py`, results in
`code-graph/bench/ab-results.md`) compares the baseline ranking with the
default segmented ranking plus a graph-neighbour budget across 17 local
repositories and 136 queries: top-1 symbol hit 86.8% → 91.9%, caller/callee
source included 2.2% → 16.9%, call path edges 11.8% → 32.4%, median latency
5.8 ms → 4.2 ms and about 12 MB peak RSS. On a 149-file copy of this repo the
rewrite measured ~1.5–1.8 ms and ~5.6 MB RSS per query, with a ~15 ms /
~7.7 MB full index. Compared with the former Node.js upstream CLI plus a
~1.3 GB Spanner Omni container and a ~240 MB warm MCP daemon, this keeps the
whole tool in one small process.

A `.spannercg/spannercg.db` left by the older upstream SpannerCG is SQLite;
rebuild it once with `code-graph index`. The rewrite uses heuristic extraction
instead of tree-sitter/SCIP and does not implement shared Spanner/Omni
instances, the watcher/daemon pool or the HTML dashboard - see
`code-graph/README.md` for the full comparison.

## Using it in this repo

This repository ships convenience scripts:

| Script | What it does |
| --- | --- |
| `bun run cg` | run the code-graph CLI |
| `bun run cg:explore "<query>"` | relevant symbols' source plus call paths |
| `bun run cg:node <symbol\|file>` | one symbol or file with its caller/callee trail |
| `bun run cg:status` | indexed repositories and their stats |
| `bun run cg:sync` | refresh the index after changes |
| `bun run cg:index` | full rebuild - only when the user asks |

The full CLI has more: `code-graph files`, `callers`, `callees`, `impact`,
`affected`, `query`, `repos`; `code-graph --help` lists them all.

Rules of thumb:

- Ask code-graph before grep/read in an indexed repo, and do not re-verify its
  output with grep - it comes from structured extraction and graph analysis.
- Never index a repository on your own initiative; indexing is a user choice.
- If a repo has no `.spannercg/` directory, skip it entirely and use the
  built-in tools.
