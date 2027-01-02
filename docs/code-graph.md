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

The default ranking (mode C) builds on the segmented B ranking with a
code-aware BM25F score from a memory-mapped `.spannercg/search.bin` sidecar
containing extracted doc comments and Python docstrings, stopword filtering,
light stemming and synonym expansion; exact snake_case/camelCase and
qualified-name bonuses, IDF weights from symbol-name document frequency,
translation-bundle downweighting, a match-coverage bonus and cached per-file
source reads remain in the ranking and graph-neighbour budget. Mode C falls
back to B when the sidecar is missing, corrupt or stale, and `--mode a|b`
keeps the earlier baselines available.

Its benchmark harness (`code-graph/bench/ab.py`, results in
`code-graph/bench/ab-results.md`) compares A/B/C across 17 local repositories
and 136 queries: top-1 symbol hit 86.0% → 91.9% → 95.6%, top-5 97.1% → 97.1%
→ 100%, caller/callee source included 1.5% → 23.5% → 25.7%, call path edges
14.7% → 39.0% → 41.9%, median latency 1.9 ms → 1.5 ms → 1.4 ms and about 13 MB
peak RSS. A separate real-task harness (`code-graph/bench/ai_eval.py`, 13
curated explain/trace tasks across six repositories with required-fact
checklists) keeps keyword queries at 100% facts / 13/13 complete while raising
raw natural-language question results from B's 68.4% facts and 2/13 complete
to C's 84.2% and 5/13. The task results, edge-case testing and next ideas are
recorded in `code-graph/bench/ai-eval.md`, `bench/ai-eval-natural.md` and
`bench/ai-eval-notes.md`; detailed low-RAM quality research (BM25F, mapped
postings, SCIP, optional vectors, graph signals) is in
`code-graph/docs/quality-research.md`.

The indexer and query path also keep memory lean: a single-copy compact string
interner, sorted name postings without per-lookup candidate copies, bounded
top-k candidate heaps for `explore`/`query`, streaming source-range reads,
external spill-sort sidecar construction and up to 8 extraction workers. On
`words-sv` (126k symbols) indexing takes ~0.68 s and ~31 MB RSS, the sidecar
is 2.6 MB on top of the 14 MB graph, and `explore` takes ~7.4 MB RSS.

On a 149-file copy of this repo the rewrite measured ~1.5–1.8 ms and ~5.6 MB
RSS per query, with a ~15 ms / ~7.7 MB full index. Compared with the former
Node.js upstream CLI plus a ~1.3 GB Spanner Omni container and a ~240 MB warm
MCP daemon, this keeps the whole tool in one small process.

A `.spannercg/spannercg.db` left by the older upstream SpannerCG is SQLite;
rebuild it once with `code-graph index`. Older rewrite indexes also need one
rebuild for the v3 doc/sidecar metadata (the `search.bin` sidecar is written
alongside). The rewrite uses heuristic extraction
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
