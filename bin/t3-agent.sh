#!/usr/bin/env bash
# Software factory agent backend that runs every agent turn as a T3 Code
# thread, so the whole loop can be watched in the T3 UI.
#
# Configured in factory.config.json:
#   "ai": { "cli": "custom", "command": [".../bin/t3-agent.sh", "{model}", "{prompt}"] }
#
# The thread is created in the current checkout (the factory runs the agent
# there) and the agent's reply is printed on stdout, like a normal CLI.
set -euo pipefail

model="${1:?usage: t3-agent.sh <model> <prompt>}"
prompt="${2:?usage: t3-agent.sh <model> <prompt>}"

t3_bin="${T3_BIN:-/home/nyx/.local/bin/t3}"
project="${T3_PROJECT:-$PWD}"

# A one-line title from the prompt's first non-empty line.
summary="$(printf '%s' "$prompt" | sed -n '/[^[:space:]]/{s/^[#[:space:]]*//;p;q;}' | cut -c1-70)"
title="factory: ${summary:-agent turn}"

# The prompt goes over stdin: it is several KB.
output="$(printf '%s' "$prompt" | "$t3_bin" thread start "$project" - \
	--title "$title" --provider opencode --model "$model" --wait --json)"

# The factory wants the agent's reply, not the CLI envelope.
printf '%s' "$output" | python3 -c '
import json, sys
data = json.load(sys.stdin)
sys.stdout.write(data.get("reply") or "")
sys.exit(0 if data.get("error") is None else 1)
'
