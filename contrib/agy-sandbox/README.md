# agy-sandbox (software factory edition)

Run the pinned Antigravity CLI (`agy` 1.6.4) in **Enterprise Gateway mode**
inside a container with a local model backend. The factory can then use `agy`
as an implementer or council CLI without a Google account or Google quota, and
smoke-test the whole agent loop deterministically with the offline mock.

Adapted from
[Heretek-AI/opencode-teamwork-v2 `contrib/agy-sandbox`](https://github.com/Heretek-AI/opencode-teamwork-v2/tree/main/contrib/agy-sandbox)
(MIT, see [LICENSE](LICENSE)):

- no dependency on the upstream repo's `.audit-traces/bin/trace-agy.sh` or its
  `/teamwork` prompt: `entrypoint.sh` runs `agy` directly,
- runs with rootless **Podman** (default when installed) or **Docker**, without
  needing `docker compose`,
- logs (`mock-requests.jsonl`, proxy logs, server logs) go to
  `<run-dir>/traces/`, never into the mounted workspace, so a factory checkout
  stays clean,
- adds a `gateway` backend for a real Enterprise Gateway URL,
- the smoke scenario is factory-oriented: it exercises a `write_file` tool
  call in the workspace (`hello.txt`), not the `/teamwork` swarm,
- `bin/agy-sandbox-agent.sh` in the repository root wires this sandbox into
  the software factory's `custom` AI backend.

## Quick start (offline deterministic mock)

Requires Podman or Docker. Run from this directory:

```bash
./run.sh
```

What it does:

1. Builds the image (Ubuntu 24.04 + pinned `agy` 1.6.4, sha256
   `043f28fec0cb2dcf11e48e3789bef1c3588ed820a852bb0f02ddcd666132c9b9`,
   verified during build; override `AGY_VERSION` and `AGY_SHA256` together).
2. Starts `mock_gateway.py` on `127.0.0.1:18787` with
   `scenarios/software-factory-smoke.json` inside `network_mode: none`.
3. Runs headless `agy` with the default prompt
   `Create hello.txt containing hello.` and `--dangerously-skip-permissions`.
4. The scripted gateway answers with a `write_file` function call for
   `/workspace/hello.txt`, then an acknowledgement, so the run proves gateway
   authentication, tool execution and workspace writes at once.

The fresh run directory is printed on stderr (`run_dir=...`); it contains
`workspace/hello.txt` with `hello`, `home/` (the isolated `HOME`), and
`traces/mock-requests.jsonl` with the full gateway requests (credential
headers redacted) plus `traces/mock-server.log`. The host `~/.gemini` is never
touched.

## Options

```text
./run.sh [options] [-- <agy args...>]

--backend mock|magpie|gateway  model backend (default: mock, offline deterministic)
--model ID                     agy-side gateway model id (default: gemini-4-neon)
--scenario FILE                mock scenario JSON (default: scenarios/software-factory-smoke.json)
--workspace DIR                host workspace mounted at /workspace (default: fresh temp dir)
--run-dir DIR                  host run directory holding home/ and traces/ (default: fresh mktemp)
--timeout SECONDS              timeout around agy inside the container (default: off)
--interactive                  run the agy TUI in the container (then dump.sh archives the run)
--no-build                     skip the image build and require an existing local image
-- <agy args...>               arguments passed to agy (default: --model <id> --output-format text
                               --dangerously-skip-permissions --print 'Create hello.txt containing hello.')
```

Environment overrides: `AGY_VERSION`, `AGY_SHA256`, `AGY_SANDBOX_ENGINE`
(`podman` or `docker`), `AGY_SANDBOX_MOCK_PORT` (default `18787`; the upstream
default `8787` conflicts with services on some hosts), `AGY_SANDBOX_MAGPIE_URL`,
`AGY_SANDBOX_MAGPIE_MODEL`, `AGY_SANDBOX_MAGPIE_KEY`,
`AGY_SANDBOX_GATEWAY_URL`, `AGY_SANDBOX_GATEWAY_KEY`.

## Backends

- **`mock`** - deterministic offline gateway driven by a scenario file; no
  network in the container. This is the default for smoke tests.
- **`magpie`** - `alias_proxy.py` maps the agy-side model id onto a magpie
  route (default `group/agy-work`), swaps in the magpie key, streams SSE back,
  and records requests to `<run-dir>/traces/proxy-requests.jsonl`. The key is
  moved off the environment into a pipe fd inside the container and never
  appears in argv. Uses host networking so it can reach a loopback magpie at
  `http://127.0.0.1:3425`; override with `AGY_SANDBOX_MAGPIE_URL`.
- **`gateway`** - talk directly to a real Enterprise Gateway (HTTPS, Gemini
  `genai` wire protocol). The URL and key come from the host environment, are
  passed at container runtime only and are never baked into the image:

  ```bash
  export AGY_SANDBOX_BACKEND=gateway
  export AGY_SANDBOX_GATEWAY_URL="https://gateway.example.com"
  export AGY_LLM_GATEWAY_API_KEY="..."   # or AGY_SANDBOX_GATEWAY_KEY
  ./run.sh --workspace /path/to/checkout -- --model gemini-4-neon \
    --output-format text --print 'Reply with exactly: PONG'
  ```

  `AGY_SANDBOX_GATEWAY_MODELS`, `AGY_SANDBOX_GATEWAY_TIER_PRO/FLASH/FLASH_LITE`
  and `AGY_SANDBOX_GATEWAY_WIRE_PROTOCOL` override the gateway defaults for a
  model; `AGY_LLM_GATEWAY_CA_CERT` is forwarded for a private CA.

## Using agy in the software factory

### Sandboxed (recommended): `bin/agy-sandbox-agent.sh`

[`bin/agy-sandbox-agent.sh`](../../bin/agy-sandbox-agent.sh) is a custom CLI
adapter for the factory: it mounts the factory's current checkout
(`$PWD`) at `/workspace` in the sandbox, forwards stdout as the agent reply
and cleans up the temporary home/traces afterwards. Configure it in
`factory.config.json`:

```json
"ai": {
  "cli": "custom",
  "implementer": {
    "command": ["/path/to/software-factory/bin/agy-sandbox-agent.sh", "--autonomous", "{model}", "{prompt}"],
    "model": "gemini-4-neon"
  },
  "reviewers": {
    "command": ["/path/to/software-factory/bin/agy-sandbox-agent.sh", "{model}", "{prompt}"],
    "models": ["gemini-4-neon"]
  }
}
```

The adapter picks the backend from `AGY_SANDBOX_BACKEND` (or `--backend`), or
infers `gateway` from `AGY_SANDBOX_GATEWAY_URL`/`AGY_LLM_GATEWAY_URL` and
`magpie` from `AGY_SANDBOX_MAGPIE_URL`. It **never** silently uses `mock`: set
`AGY_SANDBOX_BACKEND=mock` explicitly for a dry smoke run. Useful overrides:

| Variable | Effect |
|---|---|
| `AGY_SANDBOX_BACKEND` | `mock`, `magpie` or `gateway` |
| `AGY_SANDBOX_GATEWAY_URL`, `AGY_LLM_GATEWAY_API_KEY` | gateway backend settings |
| `AGY_SANDBOX_NO_BUILD=1` | skip the (cached) image build; image must exist |
| `AGY_SANDBOX_RUN_DIR=<dir>` | explicit run dir instead of a temp dir |
| `AGY_SANDBOX_KEEP_RUN_DIR=1` | keep the temporary run dir (home + traces) for debugging |

The first run builds `agy-sandbox:<version>` (cached afterwards); you can prime
it once with `./run.sh` in `contrib/agy-sandbox`. The adapter never passes
`--dangerously-skip-permissions` to reviewer turns; only the `--autonomous`
implementer command does.

### Native `agy` backend

The factory also knows `agy` as a built-in AI CLI (`"cli": "agy"`), for a host
with `agy` on `PATH` and Enterprise Gateway settings configured:

```json
"ai": {
  "cli": "agy",
  "baseUrl": "https://gateway.example.com",
  "env": {
    "AGY_LLM_GATEWAY_API_KEY": "$AGY_KEY",
    "AGY_LLM_GATEWAY_WIRE_PROTOCOL": "genai",
    "AGY_LLM_GATEWAY_MODELS": "gemini-4-neon",
    "AGY_CLI_DISABLE_AUTO_UPDATE": "true"
  },
  "implementer": { "model": "gemini-4-neon" },
  "reviewers": { "models": ["gemini-4-neon"] }
}
```

`baseUrl` maps to `AGY_LLM_GATEWAY_URL`; the factory adds
`--output-format text`, `--model <id>`, `--print <prompt>` and, for the
implementer, `--dangerously-skip-permissions`.

## Interactive TUI and dumps

```bash
./run.sh --interactive --backend gateway --workspace /tmp/opencode/agy-session/workspace \
  --run-dir /tmp/opencode/agy-session -- --model gemini-4-neon
```

When `agy` exits, `run.sh` calls `dump.sh` to write a timestamped archive (plus
`.sha256`) under `$AGY_SANDBOX_DUMP_DIR` (default
`/tmp/opencode/agy-sandbox-dumps`), containing `home/`, `traces/` and
`workspace/`. `dump.sh --run-dir DIR` can also be run manually; see
`dump.sh --help`. Dumps contain raw state: keep them local.

## Scenarios

`mock_gateway.py` speaks the Gemini gateway protocol used by agy in `genai`
mode (`/v1beta/models`, `:generateContent`, `:streamGenerateContent?alt=sse`,
`:countTokens`) plus basic OpenAI `/v1/chat/completions` and `/v1/models`, and
answers `/healthz` with its backend id. Routes are matched exactly, model ids
must be in the scenario's `models` list, and every request is logged with
credential headers redacted.

The default scenario scripts one `write_file` function call and a final text
reply. A minimal text-only scenario:

```json
{
  "models": ["gemini-4-neon"],
  "responses": [{ "text": "PONG" }],
  "fallback": { "text": "PONG" }
}
```

Mount it with `--scenario FILE` and pass `-- --model gemini-4-neon
--output-format text --print 'Reply with exactly: PONG'`.

## Isolation and safety

- No Google account, OAuth token or Google endpoint is used in gateway mode;
  `mock` runs with no network at all.
- The agy binary is pinned by sha256 and never patched.
- The container `HOME` is `<run-dir>/home`, fresh per run; the host `~/.gemini`
  is never touched. `run_dir` is a temporary directory by default (removed by
  the factory adapter unless kept).
- The default smoke prompt uses `--dangerously-skip-permissions` inside the
  disposable temp workspace so the scripted `write_file` tool call is allowed;
  the factory implementer needs it too. Run the factory on checkouts you trust.
