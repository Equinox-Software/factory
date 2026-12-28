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

t3_bin="${T3_BIN:-$HOME/.local/bin/t3}"
project="${T3_PROJECT:-$PWD}"

# Prompts can be tens of kilobytes (a full diff), so keep them in a file
# instead of piping through commands that may close the pipe early.
prompt_file="$(mktemp)"
trap 'rm -f "$prompt_file"' EXIT
printf '%s' "$prompt" > "$prompt_file"

summary="$(python3 - "$prompt_file" <<'PY'
import sys
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    text = line.strip().lstrip("#").strip()
    if text:
        print(text[:70])
        break
else:
    print("agent turn")
PY
)"
title="factory: ${summary:-agent turn}"

output="$("$t3_bin" thread start "$project" - \
	--title "$title" --provider opencode --model "$model" --wait --json < "$prompt_file")"

# The factory wants the agent's reply, not the CLI envelope.
printf '%s' "$output" | python3 -c '
import json, sys
data = json.load(sys.stdin)
sys.stdout.write(data.get("reply") or "")
sys.exit(0 if data.get("error") is None else 1)
'
