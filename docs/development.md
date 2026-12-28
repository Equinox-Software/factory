# Development

## Requirements

Bun (the repo's package scripts all run through it) and, optionally, Node.js
22.16+ for SpannerCG (see [SpannerCG](spannercg.md)).

```sh
bun install
```

## Checks and tests

```sh
bun test             # unit + orchestration tests (no network, no LLMs)
bunx tsc --noEmit    # type check
bun run build        # compile the AOT factory binary into dist/
bun run e2e          # end-to-end CLI suite against dist/factory
```

The orchestration is tested through `FactoryRuntime`, an injected interface:
a fake Forgejo, agent, council and resource snapshot drive the full loop
(merge, iterate, escalate, test feedback, mirror skip, dry run).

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
| `bin/` | The `factory` and `board` CLI entry points. |
| `src/` | The factory: config, Forgejo client, council, checkouts, prompts, resources, skills. |
| `test/` | Unit, orchestration and e2e tests. |
| `docs/` | This documentation. |
| `mcp/` | MCP servers (the factory board). |
| `contrib/` | Optional integrations: `contrib/agy-sandbox/` runs Antigravity CLI in a container. |
| `skills/` | The vendored agent skill catalog. |
