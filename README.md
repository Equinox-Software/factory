# software-factory

An AI factory for my Forgejo: it opens issues for the projects, lets an agent
implement one on a branch, has a council of three LLMs review the pull
request, and merges only once the council scores it 9/10 or better.

It is project-agnostic: every project is just an entry in the config. (storefront
was only the example project it was first applied to, the factory itself does
not live there.)

```
seed issues ──► pick a random ready issue ──► branch from main ──► agent implements
                                                                       │
                                    merge ◄── council >= 9 ◄── PR ◄── tests pass
                                      │                        │
                                      └──────────── no ────────┘
                                              iterate (max N rounds, then "needs-human")
```

## What runs

- **Implementer**: one headless `opencode run` session per round in the repo
  checkout, with the issue, the host limits, the skills catalog and (from round
  2) the council's feedback in the prompt.
- **Tests**: after each implementer run the factory executes the repo's
  configured test command itself. A failure goes back to the agent instead of
  the council.
- **Council**: three LLMs (any `opencode` models) each review the PR diff and
  answer one JSON object with a score 1-10 and required changes. Average (or
  min) must reach the threshold - 9 by default - before the PR is merged.
- **Forgejo**: issues, labels, PRs, diffs and merges go through the Forgejo REST
  API. The token comes from an env var and is never written to the config or
  the git checkout.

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
- **Skills**: every skill in `~/.config/opencode/skills` is listed for the
  agent by name and description, with the ones whose descriptions match the
  issue ranked first and their `SKILL.md` paths given.

## Config

See `factory.config.example.json`. The token is only ever named by
`forgejo.tokenEnv`; everything else lives in the JSON.

## Tests

```sh
bun test          # unit + orchestration tests (no network, no LLMs)
bunx tsc --noEmit
```

The orchestration is tested through `FactoryRuntime`, an injected interface:
the fake Forgejo, agent, council and resource snapshot drive the full loop
(merge, iterate, escalate, test-feedback, mirror skip, dry-run).
