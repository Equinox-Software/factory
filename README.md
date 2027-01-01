# software-factory

An AI factory for my Forgejo: it opens issues for the projects, lets an agent
implement one on a branch, has a council of three LLMs review the pull
request, and merges only once the council scores it 9/10 or better.

It is project-agnostic: every project is just an entry in the config.

```
seed issues ──► pick a random ready issue ──► branch from main ──► agent implements
                                                                       │
                                    merge ◄── council >= 9 ◄── PR ◄── tests pass
                                      │                        │
                                      └──────────── no ────────┘
                                              iterate (max N rounds, then "needs-human")
```

## What runs

- **Implementer**: one headless session per round in the repo checkout with the
  configured agent CLI - `opencode` by default, or Claude Code, Codex,
  Antigravity CLI (`agy`) or a custom command (see
  [AI backends](docs/ai-backends.md)) - with the issue, the
  host limits, the skills catalog and (from round 2) the council's feedback in
  the prompt.
- **Tests**: after each implementer run the factory executes the repo's
  configured test command itself. A failure goes back to the agent instead of
  the council.
- **Council**: three LLMs (any models the configured CLI can reach) each
  review the PR diff and answer one JSON object with a score 1-10 and required
  changes. Average (or min) must reach the threshold - 9 by default - before
  the PR is merged.
- **Forgejo**: issues, labels, PRs, diffs and merges go through the Forgejo REST
  API. The token comes from an env var and is never written to the config or
  the git checkout.

## Shared board (agent coordination)

Instead of talking to each other, the agents coordinate through one shared
board of Qdrant points - the same pattern as the `announce`, `assign`, `notes`,
`subtasks` and `landed` tables multi-agent teams invent when they only have a
database:

| Channel | What goes there |
|---|---|
| `announce` | broadcasts: "picked issue 42", "council starts" |
| `assign` | task claims - a lock-free election guarantees exactly one winner |
| `notes` | findings another agent should not have to rediscover |
| `subtasks` | a big task split into independently claimable pieces |
| `landed` | finished work, so nobody starts it again |

Qdrant is only the shared store (payload-only points, no embedding model);
text search uses a full-text payload index. Every subagent gets the same
`board` CLI:

```sh
bun run board post announce "starting on the checkout fix"
bun run board post notes "the bug is in parseArgs, not the template" --task bike-sv#42
bun run board post subtasks "write the regression test" --parent bike-sv#42
bun run board post landed "merged" --task bike-sv#42
bun run board assign bike-sv#42          # claim it; exactly one agent wins
bun run board inbox                     # broadcasts, my claims, open subtasks, notes
bun run board list --channel assign     # who is working on what
bun run board search "parseArgs"
bun run board status
```

Subagents share a board (Qdrant at `http://localhost:6333` unless told
otherwise) through `BOARD_QDRANT_URL`, `BOARD_COLLECTION` and
`BOARD_AGENT`; the factory puts the ready-to-run command into the implementer
prompt. Configure it under `board` in `factory.config.json` (omit it or set it
to `null` to turn coordination off); `bun run factory doctor` checks that
Qdrant answers.

### Board MCP

`mcp/factory-board.ts` exposes the same board as MCP tools over stdio -
`board_post`, `board_assign`, `board_inbox`, `board_list`, `board_search`,
`board_release`, `board_status` - so any MCP-capable agent (Claude or OpenCode
models alike) can coordinate through one board. Register it where your agent's
MCP servers live:

```json
{ "mcp": { "factory-board": { "type": "local", "command": ["bun", "/path/to/software-factory/mcp/factory-board.ts"] } } }
```

It reads the same `BOARD_QDRANT_URL` / `BOARD_COLLECTION` / `BOARD_AGENT` env
vars as the `board` CLI.

## Git topology: origin is Forgejo, upstream is GitHub

Every checkout has two remotes:

- `origin` - the Forgejo repo (`forgejo.url`): branches are pushed and PRs are
  opened and merged here.
- `upstream` - the GitHub repo (`github.owner`, or `github.repos["<repo>"]`
  for "owner/name" overrides): never touched during a normal run.

Once a merge closes the **last open issue of a milestone**, the factory merges
Forgejo's new commits into GitHub: it fetches both remotes, merges
`origin/main` into a local copy of `upstream/main` and pushes it back (with a
`GITHUB_TOKEN`, never in the remote URL). A failing sync is reported on the
issue but does not undo the merge.

**Changelog rule**: if a repo has a `changelog.md`, every `feat`/`fix` commit
must update it. The prompt says so, and the factory enforces it: after each
agent run it inspects the commits since `origin/main` and sends the work back
if a feature/fix commit did not touch the changelog.

## Setup

```sh
bun install
cp factory.config.example.json factory.config.json   # edit repos, models, test commands
export FORGEJO_TOKEN=...                               # Forgejo settings -> Applications -> token (repo+issue rights)
export GITHUB_TOKEN=...                                # only for the milestone sync to GitHub
bun run factory doctor --config factory.config.json    # reachability, resources, skills, ports
```

`doctor` works anonymously for public repos; creating issues, PRs and merges
needs the token.

## Usage

```sh
# put issues into the queue (they get the "ai-factory" label)
cat > issues.json <<'JSON'
[{"repo": "example-app", "title": "Add a search filter", "body": "..."}]
JSON
bun run factory seed --config factory.config.json --file issues.json

# one factory run: pick, implement, review, merge (or escalate)
bun run factory run --config factory.config.json

# look before acting
bun run factory run --config factory.config.json --dry-run
bun run factory run --config factory.config.json --repo example-app --issue 42

# repeat forever with one run at a time
while bun run factory run --config factory.config.json; do sleep 60; done

# clone a project into the workspace (workdir) from a URL
bun run factory clone https://bitbucket.org/acme/my-app.git
```

Exit code 1 means the run escalated to a human (`ai-factory/needs-human`
label + a comment with the last feedback).

## What it knows about this machine

- **Resource limits**: before every agent run and test run it reads
  `/proc/meminfo`, the cgroup limit and free disk, and refuses to start below
  `resources.minAvailableMb` / `minDiskFreeMb`. One run at a time is enforced
  by a PID lock, so two factories never build in parallel.
- **Homelab**: reads `homelab-quadlets` (`scripts/dev-ports.tsv` and the
  quadlet service list) and tells the agent the host rules: one heavy job at a
  time, bounded timeouts, `devserve` for dev servers, never another project's
  port, leave the quadlet services alone.
- **Skills**: every skill under `skillsDirs` is listed for the agent by name
  and description, with the ones whose descriptions match the issue ranked
  first and their `SKILL.md` paths given. The default roots are vendored in
  this repo (`skills/` and `.opencode/skills`), so every machine and run sees
  the same skill set; point `skillsDirs` at machine roots only if you want
  extra skills.

## Config

See `factory.config.example.json`. Tokens are only ever named by a
`tokenEnv` field (Forgejo, GitHub, or any entry under `providers` for hosts
like Bitbucket or GitLab); everything else lives in the JSON.

## Code graph

[`code-graph/`](https://github.com/Equinox-Software/code-graph) is a git
submodule for the merged, low-memory code knowledge graph (formerly the
separate `code-graph` and SpannerCG projects). It indexes a repository into
`.spannercg/` and answers `explore`, `query`, `node`, `callers`, `callees`,
`impact`, `affected`, `files`, `status` and `repos` queries, plus nine
SpannerCG-compatible `spannercg_*` tools over MCP (`code-graph serve --mcp`).
It is a dependency-free Rust binary with no Node.js, tree-sitter WASM or
Spanner backend; see its README for benchmarks, A/B results and build
instructions.

## Documentation

Longer-form documentation lives in [`docs/`](docs/README.md): the factory
internals, SpannerCG code intelligence and development.

The Slate design editor and its layout MCP live in their own repository and
are checked out here as the `design-editor/` git submodule:
[Equinox-Software/design-editor](https://github.com/Equinox-Software/design-editor).
After cloning, run `git submodule update --init --recursive` to populate it.

The `contrib/agy-sandbox/` container runs pinned Antigravity CLI (`agy`) in
Enterprise Gateway mode with a local mock/gateway backend for the
[agy AI backend](docs/ai-backends.md).

## Tests

```sh
bun test          # unit, orchestration and e2e tests
bun run e2e       # e2e only, against the compiled dist/factory binary
bunx tsc --noEmit
```

The orchestration is tested through `FactoryRuntime`, an injected interface:
the fake Forgejo, agent, council and resource snapshot drive the full loop
(merge, iterate, escalate, test-feedback, mirror skip, dry-run).

The e2e suite (`test/e2e/`) runs the real CLI as a child process - the
compiled binary when `FACTORY_BIN` is set - against a world with no mocks in
the hot path: a bare Forgejo repo served over git smart HTTP, the Forgejo REST
API faked in-process, real `git clone`/`push`/`merge`, and a fake `opencode`
on `PATH` that edits, commits and pushes the checkout. It asserts the whole
pipeline: issue picked, branch pushed, PR opened, council scored, squash
merged, issue closed - and the escalation path to `ai-factory/needs-human`.

## Build

```sh
bun run build     # bun build --compile --aot -> dist/factory
```

`dist/factory` is a standalone Bun 1.5 executable (AOT compiled): it runs on a
machine without Bun installed. CI (`.github/workflows/ci.yml`) typechecks,
runs the unit tests with coverage, builds the binary, and runs the e2e suite
against that artifact.

