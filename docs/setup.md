# Setup

How the Forgejo side of the software factory is laid out, and how to rebuild it
for another project.

## Identities

| Forgejo user | Role | Owns |
| --- | --- | --- |
| `acme` | Owner, mirror keeper | Pull mirrors of the GitHub repos: `acme/<repo>` |
| `factory` | Orchestrator | Writable clones: `factory/<repo>` - branches, pull requests, merges |
| `judge-spec` | Review seat | Nothing; the identity of the Spec judge |
| `judge-craft` | Review seat | Nothing; the identity of the Craft judge |
| `judge-breaker` | Review seat | Nothing; the identity of the Breaker judge |
| `judge-ui` | Review seat | Nothing; the identity of the UI judge |

The mirrors are read-only: Forgejo rejects every push with
`mirror repository is read-only`. The factory therefore works on
`factory/<repo>`, never on the mirror. The four judge accounts match the seats
of the [deep-review](../skills/deep-review/SKILL.md) skill.

## Accounts and secrets

Nothing here belongs in git. On the host that runs the factory:

| File | Holds |
| --- | --- |
| `~/.config/software-factory/forgejo-accounts.env` (0600) | Passwords of the `factory` and judge users |
| `~/.config/software-factory/forgejo.env` (0600) | `FORGEJO_TOKEN` (the factory user's API token) and `FORGEJO_ADMIN_TOKEN` (an admin-scoped `acme` token) |

`GITHUB_TOKEN` is only needed for the GitHub upstream remote and the milestone
sync; `gh auth token` provides one if the GitHub CLI is logged in.

Token scopes:

- factory token: `write:repository`, `write:issue`, `read:user`
- admin token: `write:admin`, `read:admin`, `write:repository`, `write:issue`, `read:user`

The admin token is only for creating users and moving repos. Never put a token
in a remote URL or in `factory.config.json` - the config names the environment
variable.

## Creating a user

```sh
curl -s -X POST -H "Authorization: token $FORGEJO_ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"username":"judge-spec","email":"judge-spec@example.com","password":"...","must_change_password":false,"send_notify":false,"visibility":"private"}' \
  http://127.0.0.1:3000/api/v1/admin/users
```

The avatar is uploaded as the user itself (the image is base64 in JSON):

```sh
curl -s -u "judge-spec:$PASSWORD" -H 'Content-Type: application/json' \
  -d "{\"image\":\"$(base64 -w0 avatar.png)\"}" \
  http://127.0.0.1:3000/api/v1/user/avatar
```

## Creating the writable clone of a project

The mirror of the project is `acme/<repo>`. The factory needs a writable copy
under `factory`:

1. Fork the mirror (the fork is created under the caller, `acme`):
   `POST /api/v1/repos/acme/<repo>/forks` with `{"name":"<repo>-factory"}`
2. Hand it to the factory user:
   `POST /api/v1/repos/acme/<repo>-factory/transfer` with `{"new_owner":"factory"}`
3. Rename it to the project name:
   `PATCH /api/v1/repos/factory/<repo>-factory` with `{"name":"<repo>"}`
4. Forks can inherit issues turned off; enable them:
   `PATCH /api/v1/repos/factory/<repo>` with `{"has_issues":true,"has_pull_requests":true}`
5. Seed the work:
   `bun run factory seed --config factory.config.json --file issues.json`

## Local factory config

`factory.config.json` is git-ignored. For a project it names the Forgejo owner
and repo, the GitHub upstream and the test command:

```json
{
  "forgejo": { "url": "http://127.0.0.1:3000", "tokenEnv": "FORGEJO_TOKEN", "owner": "factory" },
  "repos": ["bike-sv"],
  "github": { "owner": "PXNX", "tokenEnv": "GITHUB_TOKEN", "repos": { "bike-sv": "PXNX/bike-sv" } },
  "agent": { "testCommands": { "bike-sv": "bun run check && bun test" } }
}
```

## Running a factory run

```sh
set -a; . ~/.config/software-factory/forgejo.env; set +a
export GITHUB_TOKEN=$(gh auth token)
bun run factory doctor --config factory.config.json   # reachability, resources, skills, board
bun run factory run --config factory.config.json --dry-run
bun run factory run --config factory.config.json
```

The board keeps task claims across runs. A claim left by an interrupted run is
released with `bun run board release '<repo>#<issue>' --agent factory`.
