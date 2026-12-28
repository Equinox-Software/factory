#!/usr/bin/env bash
# Software factory custom CLI adapter: runs one headless agy turn inside the
# contrib/agy-sandbox container, using the current checkout as /workspace.
#
# Configured in factory.config.json, for example:
#   "ai": {
#     "cli": "custom",
#     "implementer": {
#       "command": ["/path/to/software-factory/bin/agy-sandbox-agent.sh", "--autonomous", "{model}", "{prompt}"],
#       "model": "gemini-4-neon"
#     },
#     "reviewers": {
#       "command": ["/path/to/software-factory/bin/agy-sandbox-agent.sh", "{model}", "{prompt}"],
#       "models": ["gemini-4-neon"]
#     }
#   }
#
# Usage: agy-sandbox-agent.sh [--autonomous] [--backend mock|magpie|gateway] <model> <prompt>
#
# Backend: --backend or AGY_SANDBOX_BACKEND. When neither is set, gateway is
# used if AGY_SANDBOX_GATEWAY_URL/AGY_LLM_GATEWAY_URL is set, magpie if
# AGY_SANDBOX_MAGPIE_URL is set, otherwise the adapter fails: mock is never
# chosen silently for a factory run (use --backend mock explicitly for smoke
# tests).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SANDBOX_DIR="${AGY_SANDBOX_DIR:-$SCRIPT_DIR/../contrib/agy-sandbox}"
RUNNER="${AGY_SANDBOX_RUNNER:-$SANDBOX_DIR/run.sh}"

die() {
  echo "ERROR: $*" >&2
  exit 64
}

usage() {
  cat <<'EOF'
usage: agy-sandbox-agent.sh [--autonomous] [--backend mock|magpie|gateway] <model> <prompt>

options:
  --autonomous            pass --dangerously-skip-permissions (the implementer)
  --backend BACKEND       mock, magpie or gateway (default: AGY_SANDBOX_BACKEND or inferred from env)
  -h, --help              show this help

environment:
  AGY_SANDBOX_DIR         sandbox directory (default: ../contrib/agy-sandbox)
  AGY_SANDBOX_RUNNER      runner script (default: $AGY_SANDBOX_DIR/run.sh)
  AGY_SANDBOX_RUN_DIR     explicit run dir; default a fresh temp dir
  AGY_SANDBOX_KEEP_RUN_DIR=1  keep the temporary run dir (home + traces)
EOF
}

autonomous=0
backend="${AGY_SANDBOX_BACKEND:-}"

while [ "$#" -gt 0 ]; do
  case "$1" in
  --autonomous | --yes)
    autonomous=1; shift
    ;;
  --backend)
    [ "$#" -ge 2 ] || die "--backend needs a value"
    backend="$2"; shift 2
    ;;
  --backend=*)
    backend="${1#--backend=}"; shift
    ;;
  -h | --help)
    usage; exit 0
    ;;
  --)
    shift; break
    ;;
  -*)
    die "unknown option '$1' (use --help)"
    ;;
  *)
    break
    ;;
  esac
done

[ "$#" -ge 2 ] || die "usage: agy-sandbox-agent.sh [--autonomous] [--backend mock|magpie|gateway] <model> <prompt>"
model="$1"
prompt="$2"
shift 2
[ "$#" -eq 0 ] || die "unexpected extra arguments: $*"

case "$backend" in
"" )
  if [ -n "${AGY_SANDBOX_GATEWAY_URL:-}" ] || [ -n "${AGY_LLM_GATEWAY_URL:-}" ]; then
    backend=gateway
  elif [ -n "${AGY_SANDBOX_MAGPIE_URL:-}" ]; then
    backend=magpie
  else
    die "no model backend: set AGY_SANDBOX_BACKEND=mock|magpie|gateway (or pass --backend); mock is offline/deterministic for smoke tests"
  fi
  ;;
mock | magpie | gateway) ;;
*) die "backend must be mock, magpie or gateway (got '$backend')" ;;
esac

[ -d "$PWD" ] || die "workspace not found: $PWD"
workspace="$PWD"

created_run_dir=0
if [ -n "${AGY_SANDBOX_RUN_DIR:-}" ]; then
  run_dir="$AGY_SANDBOX_RUN_DIR"
  mkdir -p "$run_dir"
else
  mkdir -p "${TMPDIR:-/tmp}/opencode"
  run_dir="$(mktemp -d "${TMPDIR:-/tmp}/opencode/agy-sandbox.XXXXXX")"
  created_run_dir=1
fi
cleanup() {
  if [ "$created_run_dir" -eq 1 ] && [ "${AGY_SANDBOX_KEEP_RUN_DIR:-0}" != "1" ]; then
    rm -rf -- "$run_dir"
  fi
}
trap cleanup EXIT INT TERM

[ -f "$RUNNER" ] || die "sandbox runner not found: $RUNNER"
agy_args=(--model "$model" --output-format text)
if [ "$autonomous" -eq 1 ]; then
  agy_args+=(--dangerously-skip-permissions)
fi
agy_args+=(--print "$prompt")

runner_args=(--backend "$backend" --model "$model" --workspace "$workspace" --run-dir "$run_dir")
if [ "${AGY_SANDBOX_NO_BUILD:-0}" = "1" ]; then
  runner_args+=(--no-build)
fi

bash "$RUNNER" "${runner_args[@]}" -- "${agy_args[@]}"
