---
name: web-search-cli
description: Web search from the shell when the built-in websearch tool is missing, not configured or out of credits ("Web search isn't available in this session"). Runs the local `websearch` CLI, which queries DuckDuckGo Lite, SearXNG and other engines without API keys. Use whenever a session needs to look something up online and has no native search tool, or when native search fails with a billing/configuration error.
---

# Web search from the shell

Some sessions have no working web search tool (not configured, or "requires
payment"). The local CLI `websearch` fills that gap - it is a plain Bun script
on the PATH at `~/.local/bin/websearch` that queries public search engines and
prints the first engine's relevant hits.

## Usage

```sh
websearch "<query>"                 # DDG Lite -> SearXNG -> Bing -> brave -> ...
websearch "<query>" --limit 5       # fewer results (default 8)
websearch "<query>" --engine searx # force one engine
websearch "<query>" --all          # try every engine, show each block
websearch "<query>" --json         # machine-readable output
```

Engines available: `ddg`, `searx`, `bing`, `brave`, `mojeek`, `ecosia`,
`startpage`, `yandex`.

## Notes

- Always quote multi-word queries.
- If one engine is blocked or empty, the script automatically tries the next;
  with `--all` you see each engine's state.
- It needs network access from the shell. If every engine fails, say so
  instead of inventing results.
- To fetch one page afterwards, use `curl -sL "<url>"` or the session's own
  fetch tool.
