# code-graph

A pre-indexed code knowledge graph for coding agents, built for speed and a small
memory footprint. It is a standalone, dependency-free Rust binary that indexes a
repository into one compact `.code-graph/graph.bin` file and answers questions
from that file through memory-mapped, zero-copy lookups.

It implements the core workflow of
[codegraph-go](https://github.com/seanb4t/codegraph-go): `init`, `index`, `sync`,
`explore`, `search`, `node`, `callers`, `callees`, `impact`, `affected`, `files`,
`status`, and an MCP stdio server exposing the same eight `codegraph_*` tools.
The engine is deliberately leaner than the Go original:

- no CGo, no tree-sitter, no Pebble LSM, no protobuf, no runtime dependencies
- bounded-memory parallel indexing: files are parsed by worker threads and
  spilled to a temporary record file; no source or per-file parse tree stays in
  memory
- one compact fixed-width binary index, read through `mmap`; queries touch only
  the pages they need and allocate only the rows they return
- sorted on-disk symbol and edge indexes for binary-search lookups
- incremental `sync` reuses extracted records for unchanged files and updates
  call edges globally for changed files
- the MCP server reloads the graph if `sync` replaces it

## Build

No crates are fetched; only the Rust standard library is used.

```sh
cargo build --release --offline
install -m755 target/release/code-graph ~/.local/bin/code-graph
```

The release binary is under 1 MB. `cargo test --offline` runs the integration
suite against a temporary multi-language repository and the MCP server.

## Quick start

```sh
cd your-project
code-graph init
code-graph explore "authentication middleware"
code-graph search ParseToken
code-graph node ParseToken
code-graph callers ParseToken
code-graph impact ParseToken
code-graph affected internal/auth/token.go
code-graph status
```

`init` and `index` build `.code-graph/graph.bin`. `sync` updates it from changed
files (mtime/size based). All query commands accept `-p/--path`, `--json`,
`--limit`; `node`, `callers`, `callees` and `impact` accept `-f/--file`;
`affected` accepts `-d/--depth`, `--stdin`, `--quiet`, `--filter`. Options may
appear before or after the command.

Add `.code-graph/` to your repository's `.gitignore`.

## MCP server

```sh
code-graph serve --mcp
```

It speaks newline-delimited JSON-RPC 2.0 over stdio and exposes:

| Tool | Purpose |
| --- | --- |
| `codegraph_explore` | ranked symbols, verbatim source, call paths |
| `codegraph_node` | symbol source, callers, callees (or numbered file read) |
| `codegraph_search` | name / qualified-name search with kind filter |
| `codegraph_callers` | reverse callers |
| `codegraph_callees` | forward call targets, including unresolved names |
| `codegraph_impact` | depth-bounded reverse blast radius |
| `codegraph_files` | indexed file listing |
| `codegraph_status` | index health and counts |

Example OpenCode / Claude Code style MCP entry (use the absolute path of the
built binary):

```json
{
  "mcp": {
    "code-graph": {
      "type": "local",
      "command": ["/path/to/code-graph/target/release/code-graph", "serve", "--mcp"]
    }
  }
}
```

## Languages

Source is tokenized by a small comment/string-aware lexer and extracted by
language-aware scanners for 14 languages:

| Tier | Languages |
| --- | --- |
| Full workflow | Go, TypeScript, TSX, JavaScript, Python, Java, C#, Rust |
| Supported with heuristic extraction | Ruby, PHP, C, C++, Swift, Kotlin |

Extraction covers files, symbols (functions, methods, classes, structs,
interfaces, traits, enums, types, constants, variables, fields, modules,
macros), call sites with receiver/qualifier chains, and imports. Cross-file
resolution uses same-file precedence, package/module context, import aliases and
name uniqueness; unresolved calls stay in the graph by name so `callers` and
`impact` still find them.

## Performance

The repository includes `bench/gen_corpus.py`, which generates the same style of
deterministic 120,000-file synthetic corpus (85% Go with same-package and
cross-package call chains, 10% Python, 5% JavaScript) used by codegraph-go's
benchmark. Measured on this machine (Linux, amd64, 14 logical CPUs):

| Metric | code-graph | codegraph-go published baseline |
| --- | --- | --- |
| Full index, 120k files | **~3.0 s median** (~40k files/s) | 13.8k files/s |
| Peak RSS during full index | **~116 MB** | 977 MB |
| `callers` query | **~1.3 ms** | — |
| `search` query | **~7.6 ms** | 214 ms |
| `explore` query | **~16 ms** | — |
| No-op `sync` (120k files) | **~2.2 s**, **~44 MB** | — |
| Cold start (`--version`) | **~1.2 ms** | 8.4 ms |

The two columns were recorded on different machines (codegraph-go's numbers come
from its `docs/BENCHMARKS.md` Linux CI baseline), so treat the speed ratios as
indicative and the memory/cold-start differences as architectural. The synthetic
corpus was 120,000 files / 105 MB; code-graph resolved all 101,999 Go call edges
in the chain. Reproduce:

```sh
python3 bench/gen_corpus.py /tmp/corpus 120000
cargo build --release --offline
./target/release/code-graph init /tmp/corpus
./target/release/code-graph -p /tmp/corpus status
```

## Layout

```
code-graph/
  src/main.rs          CLI parsing and command dispatch
  src/index.rs         parallel extraction, record spill, resolution, index writer
  src/format.rs        binary format definitions and mmap-backed Graph reader
  src/discover.rs      directory walk, built-in skip rules and .gitignore matcher
  src/lexer.rs         comment/string-aware tokenizer
  src/extract.rs       Python/Ruby extractors and shared extraction helpers
  src/extract_clike.rs Go/Rust/TS/JS/Java/C#/Kotlin/Swift/C/C++/PHP extractors
  src/record.rs        compact per-file extraction record encoding
  src/query.rs         explore/search/node/callers/callees/impact/affected/files/status
  src/mcp.rs           MCP stdio server
  src/json.rs          minimal JSON parser/writer
  bench/gen_corpus.py  120k-file synthetic benchmark corpus generator
  tests/integration.rs CLI, sync, gitignore and MCP tests
```

### How the index stays small and fast

1. Discovery sorts source files by relative path and honours skip rules and
   `.gitignore`.
2. Worker threads parse changed files in parallel, send only metadata through a
   bounded channel and write per-file extraction records to worker spill files.
3. Records are streamed once into a symbol table and once for call resolution;
   edges are compact 32-byte structs. Nothing reads the corpus source back into
   long-lived memory.
4. The final file contains a string blob, fixed-width file/symbol/edge arrays,
   sorted index arrays and the per-file extraction records (for incremental
   `sync`). Sections are written sequentially and renamed into place atomically.
5. Readers `mmap` the file read-only and slice strings directly out of the map;
   symbol and edge lookups are binary searches over sorted index arrays.

## Differences from codegraph-go

This is a focused, lean implementation rather than a full clone. It does not
include the TUI/web UI, release self-upgrade, agent installers, git hooks, route
detection or the same depth of language semantics (overload sets, interface
dispatch, data-symbol reference edges, type environments). Its extractors are
heuristic token scanners rather than tree-sitter parsers, so some calls inside
anonymous callbacks (for example a TypeScript `test("...", () => { boot(); })`)
are recorded at file level and are not followed by `affected`. For the common
explore/search/callers/impact/affected workflow it produces the same shape of
answers from a much lighter process.
