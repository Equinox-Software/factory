#!/usr/bin/env bash
# agy-sandbox entrypoint: starts the chosen model backend (deterministic mock
# gateway, magpie alias proxy, or a real Enterprise Gateway passed through by
# run.sh), then runs agy directly (no trace harness needed).
set -euo pipefail

# Isolate the optional magpie upstream key from env/argv/proc surfaces before
# any child starts: move it off the environment into an anonymous pipe fd and
# re-exec this script, so the long-lived shell's /proc environment is clean.
if [ -n "${AGY_SANDBOX_MAGPIE_KEY+x}" ]; then
  _agy_sandbox_magpie_key="${AGY_SANDBOX_MAGPIE_KEY:-magpie-agy}"
  unset AGY_SANDBOX_MAGPIE_KEY
  exec 3< <(printf '%s\n' "$_agy_sandbox_magpie_key")
  unset _agy_sandbox_magpie_key
  export AGY_SANDBOX_INTERNAL_KEY_FD=3
  exec bash "$0" "$@"
fi
MAGPIE_KEY=""
if [ "${AGY_SANDBOX_INTERNAL_KEY_FD:-}" = "3" ]; then
  IFS= read -r MAGPIE_KEY <&3 || true
  exec 3<&-
  unset AGY_SANDBOX_INTERNAL_KEY_FD
fi

export HOME="${AGY_SANDBOX_HOME:-/sandbox/home}"
WORKSPACE="${AGY_SANDBOX_WORKSPACE:-/workspace}"
MODEL="${AGY_SANDBOX_MODEL:-gemini-4-neon}"
BACKEND="${AGY_SANDBOX_BACKEND:-mock}"
PORT="${AGY_SANDBOX_MOCK_PORT:-18787}"
LOG_DIR="${AGY_SANDBOX_LOG_DIR:-/sandbox/run}"
TIMEOUT_SECS="${AGY_SANDBOX_TIMEOUT:-0}"
BACKEND_PID=""

mkdir -p "$HOME" "$LOG_DIR"
git config --global --add safe.directory "$WORKSPACE" 2>/dev/null || true

export AGY_CLI_DISABLE_AUTO_UPDATE="${AGY_CLI_DISABLE_AUTO_UPDATE:-true}"
export AGY_LLM_GATEWAY_WIRE_PROTOCOL="${AGY_LLM_GATEWAY_WIRE_PROTOCOL:-genai}"
export AGY_LLM_GATEWAY_MODELS="${AGY_LLM_GATEWAY_MODELS:-$MODEL}"
export AGY_LLM_GATEWAY_TIER_PRO="${AGY_LLM_GATEWAY_TIER_PRO:-$MODEL}"
export AGY_LLM_GATEWAY_TIER_FLASH="${AGY_LLM_GATEWAY_TIER_FLASH:-$MODEL}"
export AGY_LLM_GATEWAY_TIER_FLASH_LITE="${AGY_LLM_GATEWAY_TIER_FLASH_LITE:-$MODEL}"

trap 'if [ -n "${BACKEND_PID:-}" ]; then kill "$BACKEND_PID" 2>/dev/null || true; wait "$BACKEND_PID" 2>/dev/null || true; fi' EXIT

wait_health() {
  local port="$1"
  local backend="$2"
  local pid="$3"
  local attempt=0
  local rc=0
  while [ "$attempt" -lt 80 ]; do
    rc=0
    python3 - "$port" "$backend" "$pid" <<'PYEOF' || rc=$?
import json
import os
import sys
import urllib.request

port, expected_backend, pid_arg = sys.argv[1], sys.argv[2], sys.argv[3]
pid = int(pid_arg)


def process_alive(pid_value):
    try:
        os.kill(pid_value, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    try:
        with open(
            f"/proc/{pid_value}/stat", encoding="utf-8", errors="replace"
        ) as handle:
            state = handle.read().rsplit(")", 1)[1].split()[0]
        if state == "Z":
            return False
    except (OSError, IndexError):
        pass
    return True


if not process_alive(pid):
    sys.exit(2)
try:
    with urllib.request.urlopen(
        f"http://127.0.0.1:{port}/healthz", timeout=0.5
    ) as response:
        if response.status != 200:
            sys.exit(1)
        raw = response.read()
except Exception:
    sys.exit(1)
try:
    payload = json.loads(raw.decode("utf-8"))
except (UnicodeDecodeError, json.JSONDecodeError):
    sys.exit(3)
if not isinstance(payload, dict) or payload.get("ok") is not True:
    sys.exit(3)
if payload.get("backend") != expected_backend:
    sys.exit(3)
sys.exit(0)
PYEOF
    if [ "$rc" -eq 0 ]; then
      return 0
    fi
    if [ "$rc" -eq 2 ] || [ "$rc" -eq 3 ]; then
      return 1
    fi
    attempt=$((attempt + 1))
    sleep 0.1
  done
  return 1
}

if [ "$BACKEND" = "mock" ]; then
  unset MAGPIE_KEY
  export AGY_LLM_GATEWAY_URL="http://127.0.0.1:${PORT}"
  export AGY_LLM_GATEWAY_API_KEY="sandbox-key"
  scenario="${AGY_SANDBOX_SCENARIO:-/sandbox/scenario.json}"
  if [ ! -f "$scenario" ]; then
    scenario="/opt/agy-sandbox/scenarios/software-factory-smoke.json"
  fi
  python3 -u /opt/agy-sandbox/mock_gateway.py \
    --host 127.0.0.1 \
    --port "$PORT" \
    --log "$LOG_DIR/mock-requests.jsonl" \
    --scenario "$scenario" \
    --model "$MODEL" \
    >"$LOG_DIR/mock-server.log" 2>&1 &
  BACKEND_PID=$!
elif [ "$BACKEND" = "magpie" ]; then
  export AGY_LLM_GATEWAY_URL="http://127.0.0.1:${PORT}"
  export AGY_LLM_GATEWAY_API_KEY="sandbox-key"
  upstream="${AGY_SANDBOX_MAGPIE_URL:-http://127.0.0.1:3425}"
  upstream_model="${AGY_SANDBOX_MAGPIE_MODEL:-group/agy-work}"
  upstream_key="${MAGPIE_KEY:-magpie-agy}"
  unset MAGPIE_KEY
  # Feed the key via stdin only; it never appears in argv or the environment.
  python3 -u /opt/agy-sandbox/alias_proxy.py \
    --listen-host 127.0.0.1 \
    --port "$PORT" \
    --upstream "$upstream" \
    --map "${MODEL}=${upstream_model}" \
    --upstream-key-stdin \
    --log "$LOG_DIR/proxy-requests.jsonl" \
    >"$LOG_DIR/proxy-server.log" 2>&1 \
    < <(printf '%s\n' "$upstream_key") &
  BACKEND_PID=$!
  unset upstream_key
elif [ "$BACKEND" = "gateway" ]; then
  unset MAGPIE_KEY
  if [ -z "${AGY_LLM_GATEWAY_URL:-}" ]; then
    echo "ERROR: gateway backend needs AGY_LLM_GATEWAY_URL" >&2
    exit 64
  fi
  if [ -z "${AGY_LLM_GATEWAY_API_KEY:-}" ]; then
    echo "ERROR: gateway backend needs AGY_LLM_GATEWAY_API_KEY" >&2
    exit 64
  fi
else
  echo "ERROR: AGY_SANDBOX_BACKEND must be 'mock', 'magpie' or 'gateway' (got '$BACKEND')" >&2
  exit 64
fi

if [ "$BACKEND" != "gateway" ]; then
  if ! wait_health "$PORT" "$BACKEND" "$BACKEND_PID"; then
    echo "ERROR: model backend did not become healthy on 127.0.0.1:${PORT}; see $LOG_DIR/*.log" >&2
    exit 1
  fi
fi

if [ "${AGY_SANDBOX_INTERACTIVE:-0}" = "1" ]; then
  cd "$WORKSPACE"
  has_model=0
  for arg in "$@"; do
    case "$arg" in
    --model | --model=*) has_model=1 ;;
    esac
  done
  if [ "$has_model" -eq 0 ]; then
    set -- --model "$MODEL" "$@"
  fi
  set +e
  agy "$@"
  rc=$?
  set -e
  exit "$rc"
fi

if [ "$#" -eq 0 ]; then
  set -- --model "$MODEL" --output-format text --dangerously-skip-permissions \
    --print "Create hello.txt containing hello."
fi

cd "$WORKSPACE"
set +e
if [ "$TIMEOUT_SECS" != "0" ] && [ -n "$TIMEOUT_SECS" ]; then
  timeout "$TIMEOUT_SECS" agy "$@"
else
  agy "$@"
fi
rc=$?
set -e
exit "$rc"
