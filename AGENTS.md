# AGENTS.md

## Code graph

This repo is indexed by code-graph (`.spannercg/`, `spannercg.json` repoId
`PXNX/software-factory`), a SpannerCG-compatible code-intelligence index: ask it
before you grep or read files.

- **MCP tool** (when the session offers it): `spannercg_explore` answers most
  code questions in one call - the relevant symbols' verbatim source plus the
  call paths between them, including dynamic dispatch grep cannot follow.
  `spannercg_node` reads one symbol or file with its dependents.
- **CLI** (always works): `bun run cg:explore "<question or symbol names>"`.

Use it for any question about this codebase - architecture, a bug, "where is
X", what a function does - and before editing code you have not located yet.
Name a file or symbol in the query to get its current line-numbered source.

### Rules

- Do not re-verify code-graph output with grep: it comes from full AST/SCIP
  analysis, and the source it prints is Read-equivalent. Use `rg`/`Read` only
  for unindexed files (configs, docs) or details it did not cover.
- Trust a file's source block over line numbers quoted elsewhere; if a
  staleness banner names files edited since the last sync, read those directly.
- After large edits, `bun run cg:sync` refreshes the index; the local index
  lags writes by about a second.
- Never run `code-graph index` on your own - indexing is the user's decision.

### Commands

| Script | What it does |
|---|---|
| `bun run cg:explore "<query>"` | relevant symbols' source + call paths |
| `bun run cg:node <symbol\|file>` | one symbol/file with its caller/callee trail |
| `bun run cg:status` | the shared instance: every indexed repo and its stats |
| `bun run cg:sync` | sync changes since the last index |
| `bun run cg:index` | full (re)build - only when asked |

The full CLI has more: `code-graph files`, `callers`, `callees`, `impact`,
`affected`, `query`, `repos`; `code-graph --help` lists them all. The
`spannercg` name remains an alias to the same binary.
