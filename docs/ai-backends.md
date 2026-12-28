# AI backends: BYOK and local models

The factory does not call a model API itself - it drives an agent CLI in the
checkout. By default that is `opencode`, but the `ai` block of
`factory.config.json` can switch the implementer and the council to **Claude
Code**, **Codex**, **OpenCode**, **Antigravity CLI (`agy`)** or a **custom
command**, and can carry your own API keys (BYOK) or point the CLI at a local
server.

Everything is configured under the top-level `ai` key:

```json
{
  "ai": {
    "cli": "opencode",
    "env": { "OPENAI_API_KEY": "$MY_OPENAI_KEY" },
    "implementer": { "model": "ollama/qwen2.5-coder:14b" },
    "reviewers": { "cli": "claude", "models": ["sonnet"] }
  }
}
```

Shared fields apply to both roles; `ai.implementer` and `ai.reviewers`
override them (their `env` is merged, their `extraArgs` appended).

## Fields

| Field | Meaning |
| --- | --- |
| `cli` | `opencode` (default), `claude`, `codex`, `agy` or `custom`. |
| `model` | The implementer's model id. Defaults to `agent.model`. |
| `models` | The reviewers' model ids. Defaults to `council.models`. |
| `command` | For `custom`: argv template, e.g. `["my-agent", "--print", "{prompt}"]`. `{model}` and `{prompt}` are substituted; the prompt is appended when no token contains `{prompt}`. |
| `extraArgs` | Extra arguments appended to the built-in ones (e.g. `["--json"]`). |
| `env` | Extra environment for the CLI. `$VAR` and `${VAR}` are read from the shell, `$$` is a literal dollar. |
| `baseUrl` | A server URL for the CLI - local models or a proxy. Defaults to `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` for `claude`, or `AGY_LLM_GATEWAY_URL` for `agy`. |
| `baseUrlEnv` | Put `baseUrl` in this variable instead of the default one. |
| `autonomy` | Auto-approve the CLI's tool permissions. Default `true` for the implementer, `false` for reviewers. Maps to `--auto` (opencode), `--dangerously-skip-permissions` (claude and agy) and `--full-auto` (codex). |
| `timeoutMinutes` | Per-role timeout, overriding `agent.timeoutMinutes` (the council defaults to 15). |

Model ids are the CLI's own: an OpenCode `provider/model`, a Claude Code model
name, a Codex model name. Nothing is translated.

Secrets never belong in the config: name the environment variable that holds
them (`"$MY_KEY"`) and export it in the shell that starts the factory.

## Recipes

### BYOK with Claude Code

```json
"ai": {
  "implementer": {
    "cli": "claude",
    "model": "sonnet",
    "env": { "ANTHROPIC_API_KEY": "$ANTHROPIC_API_KEY" }
  },
  "reviewers": {
    "cli": "claude",
    "models": ["sonnet"],
    "env": { "ANTHROPIC_API_KEY": "$ANTHROPIC_API_KEY" }
  }
}
```

### BYOK with Codex

```json
"ai": {
  "cli": "codex",
  "env": { "OPENAI_API_KEY": "$OPENAI_API_KEY" },
  "implementer": { "model": "<codex-model>" },
  "reviewers": { "models": ["<codex-model>"] }
}
```

### Local models with OpenCode + Ollama

OpenCode's `ollama` provider talks to `localhost:11434` by default:

```json
"ai": {
  "cli": "opencode",
  "implementer": { "model": "ollama/qwen2.5-coder:14b" },
  "reviewers": { "models": ["ollama/qwen2.5-coder:14b"] }
}
```

### Local OpenAI-compatible server (LM Studio, llama.cpp, vLLM) with Codex

```json
"ai": {
  "cli": "codex",
  "baseUrl": "http://localhost:1234/v1",
  "env": { "OPENAI_API_KEY": "local" },
  "implementer": { "model": "qwen2.5-coder-14b" },
  "reviewers": { "models": ["qwen2.5-coder-14b"] }
}
```

Most local servers ignore the key but the OpenAI client still requires one.

### Local server behind Claude Code

Claude Code speaks the Anthropic API, so point it at an Anthropic-compatible
proxy (LiteLLM, claude-code-router, ...):

```json
"ai": {
  "cli": "claude",
  "baseUrl": "http://localhost:4000",
  "env": { "ANTHROPIC_API_KEY": "local" },
  "implementer": { "model": "local-coder" },
  "reviewers": { "models": ["local-coder"] }
}
```

### Mixed: local implementer, hosted reviewers

```json
"ai": {
  "implementer": {
    "cli": "opencode",
    "model": "ollama/qwen2.5-coder:14b"
  },
  "reviewers": {
    "cli": "claude",
    "models": ["sonnet"],
    "env": { "ANTHROPIC_API_KEY": "$ANTHROPIC_API_KEY" }
  }
}
```

### A custom CLI

```json
"ai": {
  "cli": "custom",
  "command": ["my-agent", "run", "--model", "{model}", "--yes", "{prompt}"],
  "implementer": { "model": "my-model" },
  "reviewers": { "models": ["my-model"] }
}
```

### Antigravity CLI (`agy`) with Enterprise Gateway mode

`agy` runs headless with `--output-format text --model <id> --print <prompt>`;
its Enterprise Gateway environment (`AGY_LLM_GATEWAY_*`) pairs with `baseUrl`:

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

Model ids are listed via `AGY_LLM_GATEWAY_MODELS` (and optionally
`AGY_LLM_GATEWAY_TIER_PRO`, `..._TIER_FLASH`, `..._TIER_FLASH_LITE`); the
default `gemini-4-neon` gets agy's full built-in profile. `agy` supports
`--effort low|medium|high|xhigh|max` through `extraArgs`.

To run `agy` in a container with an isolated `HOME` and no Google account,
use the bundled [agy-sandbox](../contrib/agy-sandbox/README.md). Its
`bin/agy-sandbox-agent.sh` adapter is a custom CLI for the factory: it mounts
the current checkout as `/workspace`, prints only agy's reply on stdout and
keeps logs in a temporary run directory outside the checkout:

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

Set `AGY_SANDBOX_BACKEND=gateway` (with `AGY_SANDBOX_GATEWAY_URL` and
`AGY_LLM_GATEWAY_API_KEY`), `magpie`, or `mock` for a deterministic offline
smoke run. The sandbox works with rootless Podman or Docker; see its README
for the backend options, the pinned agy version and the mock scenarios.

### Every agent turn as a T3 Code thread

When a T3 Code server runs on the same host, `bin/t3-agent.sh` submits each
implementer and council turn as a T3 thread and prints its reply back as the
CLI output - the whole factory becomes watchable in the T3 UI:

```json
"ai": {
  "cli": "custom",
  "command": ["/path/to/software-factory/bin/t3-agent.sh", "{model}", "{prompt}"]
}
```

`{model}` is a T3 model slug (`provider/model`, e.g. `opencode/subq-savant-1.4-free`).
The thread opens in the factory's checkout, so the agent works on the same tree.

## Things to keep in mind

- The implementer must be able to edit files and run commands in the checkout;
  only use models and CLIs with tool use.
- The council needs to answer one JSON object. Small local models often miss
  the format - the factory then treats the round as having no usable review.
- Autonomy is a real permission bypass. Run the factory on checkouts you
  trust, or set `autonomy` to `false` and grant tools explicitly.
- `bun run factory doctor --config factory.config.json` prints the resolved
  backend per role (CLI, models, env var names) and warns when a CLI is not
  on `PATH`.
