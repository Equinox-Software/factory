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

Semantic resolution extracts imports, parameter arity/varargs/defaults, type
hierarchies and call argument counts. It filters by language, prefers matched
imports strongly over same-name symbols elsewhere, selects overloads by arity,
walks `self`/`this`/`super` and inheritance chains, links interface/trait/base
calls to concrete overrides, and separates test files from source in ranking,
callers and affected tests. An optional compiler-assisted overlay accepts a
protobuf SCIP index (`--scip <file>`, auto-detected `index.scip` /
`.spannercg/index.scip`, or `CG_SCIP_PATH`) and replaces heuristic edges on
matching call lines with exact compiler targets.

The default ranking adds exact snake_case/camelCase and qualified-name
bonuses, IDF weights from symbol-name document frequency, translation-bundle
downweighting, a match-coverage bonus and cached per-file source reads to the
segmented ranking and graph-neighbour budget.

Its A/B harness (`code-graph/bench/ab.py`, results in
`code-graph/bench/ab-results.md`) compares the baseline with the default
across 17 local repositories and 136 queries: top-1 symbol hit 87.5% → 92.6%,
caller/callee source included 0.7% → 23.5%, call path edges 13.2% → 38.2%,
median latency 1.9 ms → 1.5 ms, P95 43.3 ms → 18.0 ms and about 13.1 MB peak
RSS. A separate real-task harness (`code-graph/bench/ai_eval.py`, 13 curated
explain/trace tasks across six repositories with required-fact checklists)
raises complete contexts from 9/13 to 13/13 and required facts from 93.0% to
100.0%, at ~2343 vs ~1419 median context tokens; raw natural-language
questions still expose a gap (68.4% of facts, 2/13 complete). The task
results, edge-case testing and next ideas (BM25/docstrings, semantic sidecar,
token budgets, type inference) are recorded in `code-graph/bench/ai-eval.md`,
`bench/ai-eval-natural.md` and `bench/ai-eval-notes.md`; detailed low-RAM
quality research (BM25F, mapped postings, SCIP, optional vectors, graph signals)
is in `code-graph/docs/quality-research.md`.

The indexer and query path also keep memory lean: a single-copy compact string
interner, sorted name postings without per-lookup candidate copies, bounded
top-k candidate heaps for `explore`/`query`, streaming source-range reads, and
up to 8 extraction workers. On `words-sv` (126k symbols) indexing dropped from
~46 MB to ~30 MB RSS while getting faster (~0.33 s), and `explore` median
latency dropped from ~21 ms to ~13 ms.

On a 149-file copy of this repo the rewrite measured ~1.5–1.8 ms and ~5.6 MB
RSS per query, with a ~15 ms / ~7.7 MB full index. Compared with the former
Node.js upstream CLI plus a ~1.3 GB Spanner Omni container and a ~240 MB warm
MCP daemon, this keeps the whole tool in one small process.

A `.spannercg/spannercg.db` left by the older upstream SpannerCG is SQLite;
rebuild it once with `code-graph index`. Older v1 rewrite indexes also need one
rebuild for the v2 semantic metadata. The rewrite uses heuristic extraction
plus the optional SCIP overlay; it does not bundle SCIP emission, tree-sitter
parsing, shared Spanner/Omni instances, the watcher/daemon pool or the HTML
dashboard - see `code-graph/README.md` for the full comparison.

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
