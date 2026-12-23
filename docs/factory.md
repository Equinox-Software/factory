# The factory

The factory is a small CLI (`bin/factory.ts`) that turns one ready issue into a
merged pull request - or escalates it to a human. It is project-agnostic:
everything it needs to know about a project lives in one JSON config.

```
seed issues ──► pick a random ready issue ──► branch from main ──► agent implements
                                                                       │
                                    merge ◄── council >= 9 ◄── PR ◄── tests pass
                                      │                        │
                                      └──────────── no ────────┘
                                              iterate (max N rounds, then "needs-human")
```

## The run loop

`factory run` executes exactly one issue per invocation (and holds a PID lock
so two runs never overlap). For the picked issue it repeats up to
`agent.maxIterations` rounds:

1. **Checkout** - clone or refresh the repo under `workdir` and create the
   issue branch from the default branch.
2. **Implement** - one headless session of the configured agent CLI
   (`opencode` by default, Claude Code, Codex or a custom command; see
   [AI backends](ai-backends.md)) gets the issue, the host limits, the skills
   catalog and - from round two - the council's feedback. It commits its work
   on the branch.
3. **Tests** - the factory runs the repo's configured test command itself. A
   failure is fed straight back to the agent, not to the council.
4. **Pull request** - the branch is pushed and a PR is opened (or reused).
5. **Council** - each configured LLM reviews the PR diff and answers one JSON
   object with a score (1-10), a verdict and the required changes. The
   aggregate (average or minimum) must reach `council.threshold`, 9 by default.
6. **Merge** - an approved PR is squash-merged, the issue is labelled done and
   closed, and a milestone sync may follow.

When the rounds run out, the issue gets the `needs-human` label plus a comment
with the last feedback, and the command exits with code 1.

## Configuration

Copy `factory.config.example.json` to `factory.config.json` and edit it. Every
field except the token is plain JSON:

| Field | Meaning |
| --- | --- |
| `forgejo.url`, `forgejo.owner` | The Forgejo instance and the user owning the repos. |
| `forgejo.tokenEnv` | Name of the env var holding the API token (never the token itself). |
| `repos` | Repos the factory may work on. |
| `github.owner`, `github.repos`, `github.tokenEnv` | The upstream GitHub side used for milestone syncs. |
| `providers` | Extra git hosts (Bitbucket, GitLab, another Forgejo, ...) for cloning and pushing, keyed by name. A key `forgejo` or `github` overrides that role. |
| `labels` | The four labels the workflow uses. |
| `workdir` | The workspace: where checkouts and the lock file live. |
| `skillsDirs` | Directories scanned for agent skills. |
| `homelab` | Optional: dev-server ports and quadlet service lists shown to the agent. |
| `agent.model` | The model that implements issues (an OpenCode model by default). |
| `agent.maxIterations`, `agent.timeoutMinutes` | Round cap and hard timeout per run. |
| `agent.testCommands` | Per-repo command that must pass before the council sees the PR. |
| `council.models`, `council.threshold`, `council.aggregate` | The reviewers and the merge bar. |
| `ai` | Which CLI runs the agents, BYOK keys and local model servers - see [AI backends](ai-backends.md). |
| `resources.minAvailableMb`, `minDiskFreeMb` | Refuse to start heavy work below these limits. |

The token is read from the environment (`export FORGEJO_TOKEN=...`) and is
never written to the config, the checkout or a remote URL. `GITHUB_TOKEN` is
only needed when a milestone sync pushes to GitHub.

### Git providers

`forgejo` and `github` are always configured as providers (from their blocks).
Add any other host under `providers`:

```json
"providers": {
  "bitbucket": {
    "kind": "bitbucket",
    "url": "https://bitbucket.org",
    "owner": "acme",
    "tokenEnv": "BITBUCKET_TOKEN",
    "user": "acme-bot"
  }
}
```

`kind` (`forgejo`, `gitea`, `github`, `bitbucket`, `gitlab`, `generic`) decides
how the token is sent to git; `tokenEnv` names the environment variable, and
the token itself is never stored. `user` is the basic-auth username where a
host needs one (Bitbucket app passwords). `doctor` lists every provider and
whether its token is set.

## Commands

```sh
# check reachability, resources, skills, ports, providers, AI backends and the council models
bun run factory doctor --config factory.config.json

# put issues into the queue (they get the "ai-factory" label)
bun run factory seed --config factory.config.json --file issues.json

# one run: pick, implement, review, merge (or escalate)
bun run factory run --config factory.config.json

# look before acting, or target one repo/issue
bun run factory run --config factory.config.json --dry-run
bun run factory run --config factory.config.json --repo my-app --issue 42

# clone a project into the workspace (workdir), using the matching provider's token
bun run factory clone https://bitbucket.org/acme/my-app.git
bun run factory clone git@github.com:acme/my-app.git --name app --into ~/factory-work
```

`seed` reads a JSON array of `{ "repo", "title", "body" }` drafts and creates
the issues on Forgejo. `doctor` works anonymously for public repos; everything
that writes needs the token. `clone` reuses an existing checkout only when its
origin matches; otherwise it refuses rather than overwriting it.

## Labels and milestones

The workflow is driven by four labels: `ai-factory` (ready to pick),
`ai-factory/working`, `ai-factory/needs-human` and `ai-factory/done`. Only
issues carrying the ready label are candidates; `run --issue N` overrides the
random pick.

Issues can belong to a milestone. When a merge closes the **last open issue of
its milestone**, the factory merges Forgejo's new commits into the GitHub
upstream (a local merge of `upstream/main`, pushed with `GITHUB_TOKEN`). A
failing sync is reported on the issue but does not undo the merge.

## Git topology

Each checkout has two remotes:

- `origin` - the Forgejo repo. Branches are pushed, PRs are opened and merged
  here.
- `upstream` - the GitHub repo. Untouched during a normal run; only the
  milestone sync writes to it.

## The changelog rule

If a repo has a `changelog.md`, every `feat`/`fix` commit must update it. The
prompt says so, and the factory enforces it: after each agent run it inspects
the commits since `origin/main` and sends the work back when a feature or fix
commit did not touch the changelog.

## What it knows about the machine

- **Resources** - before every agent and test run it reads `/proc/meminfo`, the
  cgroup limit and free disk, and refuses to start below the configured
  minimums.
- **Homelab** - with a `homelab` config it tells the agent which dev-server
  ports exist and which services run, so it never binds another project's port.
- **Skills** - every skill in `skillsDir` is listed for the agent by name and
  description; skills whose description matches the issue are ranked first and
  their `SKILL.md` paths are handed over.
