#!/usr/bin/env bash
# Host-side launcher for the agy-sandbox container (software-factory edition).
#
# Runs pinned agy in Enterprise Gateway mode with a local model backend:
#   mock     deterministic offline gateway, no network (default)
#   magpie   recording alias proxy to a host magpie (network=host)
#   gateway  a real Enterprise Gateway: AGY_SANDBOX_GATEWAY_URL (or
#            AGY_LLM_GATEWAY_URL) + AGY_LLM_GATEWAY_API_KEY (or
#            AGY_SANDBOX_GATEWAY_KEY), network=host
#
# Works with rootless Podman (default when installed) or Docker
# (AGY_SANDBOX_ENGINE=podman|docker). No docker-compose needed.
#
# Examples:
#   ./run.sh
#   ./run.sh --backend mock -- --model gemini-4-neon --output-format text --print 'Reply with exactly: PONG'
#   ./run.sh --backend gateway --workspace /path/to/checkout -- --model gemini-4-neon --output-format text --print '...'
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

BACKEND="${AGY_SANDBOX_BACKEND:-mock}"
MODEL="${AGY_SANDBOX_MODEL:-gemini-4-neon}"
SCENARIO=""
WORKSPACE=""
RUN_DIR=""
TIMEOUT=""
NO_BUILD=0
INTERACTIVE=0
AGY_ARGS=()

die() {
  echo "ERROR: $*" >&2
  exit 64
}

usage() {
  cat <<'EOF'
usage: run.sh [options] [-- <agy args...>]

options:
  --backend mock|magpie|gateway  model backend (default: mock, offline deterministic)
  --model ID                     agy-side gateway model id (default: gemini-4-neon)
  --scenario FILE                mock scenario JSON (default: scenarios/software-factory-smoke.json)
  --workspace DIR                host workspace mounted at /workspace (default: fresh temp dir)
  --run-dir DIR                  host run directory holding home/ and traces/ (default: fresh mktemp)
  --timeout SECONDS              timeout around the agy run inside the container (default: off)
  --interactive                  run the agy TUI in the container
  --no-build                     skip the image build and require an existing local image
  -- <agy args...>               arguments passed to agy (default: --model <id> --output-format text --dangerously-skip-permissions --print 'Create hello.txt containing hello.')

environment:
  AGY_VERSION, AGY_SHA256        pinned agy release (default: 1.6.4)
  AGY_SANDBOX_ENGINE             podman or docker (default: podman when installed, else docker)
  AGY_SANDBOX_MOCK_PORT          loopback port of the mock/alias backend (default: 18787)
  AGY_SANDBOX_MAGPIE_URL         magpie URL (default: http://127.0.0.1:3425)
  AGY_SANDBOX_MAGPIE_MODEL       magpie route (default: group/agy-work)
  AGY_SANDBOX_MAGPIE_KEY         magpie key, forwarded at runtime only
  AGY_SANDBOX_GATEWAY_URL        gateway backend URL (fallback: AGY_LLM_GATEWAY_URL)
  AGY_SANDBOX_GATEWAY_KEY        gateway key (fallback: AGY_LLM_GATEWAY_API_KEY)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
  --backend)
    [ "$#" -ge 2 ] || die "--backend needs a value"
    BACKEND="$2"; shift 2
    ;;
  --backend=*)
    BACKEND="${1#--backend=}"; shift
    ;;
  --model)
    [ "$#" -ge 2 ] || die "--model needs a value"
    MODEL="$2"; shift 2
    ;;
  --model=*)
    MODEL="${1#--model=}"; shift
    ;;
  --scenario)
    [ "$#" -ge 2 ] || die "--scenario needs a value"
    SCENARIO="$2"; shift 2
    ;;
  --scenario=*)
    SCENARIO="${1#--scenario=}"; shift
    ;;
  --workspace)
    [ "$#" -ge 2 ] || die "--workspace needs a value"
    WORKSPACE="$2"; shift 2
    ;;
  --workspace=*)
    WORKSPACE="${1#--workspace=}"; shift
    ;;
  --run-dir)
    [ "$#" -ge 2 ] || die "--run-dir needs a value"
    RUN_DIR="$2"; shift 2
    ;;
  --run-dir=*)
    RUN_DIR="${1#--run-dir=}"; shift
    ;;
  --timeout)
    [ "$#" -ge 2 ] || die "--timeout needs a value"
    TIMEOUT="$2"; shift 2
    ;;
  --timeout=*)
    TIMEOUT="${1#--timeout=}"; shift
    ;;
  --interactive)
    INTERACTIVE=1; shift
    ;;
  --no-build)
    NO_BUILD=1; shift
    ;;
  -h | --help)
    usage; exit 0
    ;;
  --)
    shift
    AGY_ARGS=("$@"); break
    ;;
  *)
    die "unknown option '$1' (use --help)"
    ;;
  esac
done

case "$BACKEND" in
mock | magpie | gateway) ;;
*) die "--backend must be 'mock', 'magpie' or 'gateway' (got '$BACKEND')" ;;
esac
case "$TIMEOUT" in
"" | *[!0-9]*) [ -z "$TIMEOUT" ] || die "--timeout must be a whole number of seconds" ;;
esac

if [ -z "$SCENARIO" ]; then SCENARIO="$SCRIPT_DIR/scenarios/software-factory-smoke.json"; fi
[ -f "$SCENARIO" ] || die "scenario file not found: $SCENARIO"
SCENARIO="$(cd "$(dirname "$SCENARIO")" && pwd -P)/$(basename "$SCENARIO")"

if [ -z "$RUN_DIR" ]; then
  mkdir -p /tmp/opencode
  RUN_DIR="$(mktemp -d /tmp/opencode/agy-sandbox.XXXXXX)"
fi
mkdir -p "$RUN_DIR"
RUN_DIR="$(cd "$RUN_DIR" && pwd -P)"
if [ -z "$WORKSPACE" ]; then
  WORKSPACE="$RUN_DIR/workspace"
fi
mkdir -p "$WORKSPACE" "$RUN_DIR/home" "$RUN_DIR/traces"
WORKSPACE="$(cd "$WORKSPACE" && pwd -P)"

export AGY_VERSION="${AGY_VERSION:-1.6.4}"
export AGY_SHA256="${AGY_SHA256:-043f28fec0cb2dcf11e48e3789bef1c3588ed820a852bb0f02ddcd666132c9b9}"
IMAGE="agy-sandbox:${AGY_VERSION}"
PORT="${AGY_SANDBOX_MOCK_PORT:-18787}"

ENGINE="${AGY_SANDBOX_ENGINE:-}"
if [ -z "$ENGINE" ]; then
  if command -v podman >/dev/null 2>&1; then ENGINE=podman
  elif command -v docker >/dev/null 2>&1; then ENGINE=docker
  else die "neither podman nor docker is on PATH (set AGY_SANDBOX_ENGINE)"
  fi
fi
command -v "$ENGINE" >/dev/null 2>&1 || die "container engine '$ENGINE' not found (set AGY_SANDBOX_ENGINE)"
case "$ENGINE" in
podman | docker) ;;
*) die "AGY_SANDBOX_ENGINE must be 'podman' or 'docker' (got '$ENGINE')" ;;
esac

if [ "$NO_BUILD" -eq 0 ]; then
  "$ENGINE" build -t "$IMAGE" \
    --build-arg "AGY_VERSION=$AGY_VERSION" \
    --build-arg "AGY_SHA256=$AGY_SHA256" \
    "$SCRIPT_DIR" >&2
else
  "$ENGINE" image inspect "$IMAGE" >/dev/null 2>&1 || die "local image $IMAGE not found; run without --no-build first"
fi

# Gateway settings: URL/key are never echoed and not baked into the image.
GATEWAY_URL="${AGY_SANDBOX_GATEWAY_URL:-${AGY_LLM_GATEWAY_URL:-}}"
if [ "$BACKEND" = "gateway" ]; then
  [ -n "$GATEWAY_URL" ] || die "gateway backend needs AGY_SANDBOX_GATEWAY_URL or AGY_LLM_GATEWAY_URL"
  [ -n "${AGY_SANDBOX_GATEWAY_KEY:-${AGY_LLM_GATEWAY_API_KEY:-}}" ] || die "gateway backend needs AGY_SANDBOX_GATEWAY_KEY or AGY_LLM_GATEWAY_API_KEY"
fi

RUN_ARGS=(run --rm --workdir /workspace)
if [ "$INTERACTIVE" -eq 1 ]; then
  [ -t 0 ] && [ -t 1 ] || die "--interactive needs a terminal"
  RUN_ARGS+=(-it)
fi
if [ "$ENGINE" = "podman" ]; then
  RUN_ARGS+=(--userns=keep-id:uid=1000,gid=1000 --user 1000:1000)
else
  RUN_ARGS+=(--user "$(id -u):$(id -g)")
fi

case "$BACKEND" in
mock) RUN_ARGS+=(--network none) ;;
magpie | gateway) RUN_ARGS+=(--network host) ;;
esac

RUN_ARGS+=(
  -v "$WORKSPACE:/workspace:z"
  -v "$RUN_DIR/home:/sandbox/home:z"
  -v "$RUN_DIR/traces:/sandbox/run:z"
  -v "$SCENARIO:/sandbox/scenario.json:ro,z"
  -e "HOME=/sandbox/home"
  -e "AGY_SANDBOX_HOME=/sandbox/home"
  -e "AGY_SANDBOX_WORKSPACE=/workspace"
  -e "AGY_SANDBOX_BACKEND=$BACKEND"
  -e "AGY_SANDBOX_INTERACTIVE=$INTERACTIVE"
  -e "AGY_SANDBOX_MODEL=$MODEL"
  -e "AGY_SANDBOX_MOCK_PORT=$PORT"
  -e "AGY_SANDBOX_LOG_DIR=/sandbox/run"
  -e "AGY_SANDBOX_SCENARIO=/sandbox/scenario.json"
)
if [ -n "$TIMEOUT" ] && [ "$TIMEOUT" != "0" ]; then
  RUN_ARGS+=(-e "AGY_SANDBOX_TIMEOUT=$TIMEOUT")
fi
case "$BACKEND" in
magpie)
  if [ -n "${AGY_SANDBOX_MAGPIE_KEY:-}" ]; then RUN_ARGS+=(-e AGY_SANDBOX_MAGPIE_KEY); fi
  if [ -n "${AGY_SANDBOX_MAGPIE_URL:-}" ]; then RUN_ARGS+=(-e "AGY_SANDBOX_MAGPIE_URL=$AGY_SANDBOX_MAGPIE_URL"); fi
  if [ -n "${AGY_SANDBOX_MAGPIE_MODEL:-}" ]; then RUN_ARGS+=(-e "AGY_SANDBOX_MAGPIE_MODEL=$AGY_SANDBOX_MAGPIE_MODEL"); fi
  ;;
gateway)
  RUN_ARGS+=(-e "AGY_LLM_GATEWAY_URL=$GATEWAY_URL")
  if [ -n "${AGY_SANDBOX_GATEWAY_KEY:-}" ]; then
    export AGY_LLM_GATEWAY_API_KEY="$AGY_SANDBOX_GATEWAY_KEY"
  fi
  RUN_ARGS+=(-e AGY_LLM_GATEWAY_API_KEY)
  if [ -n "${AGY_SANDBOX_GATEWAY_MODELS:-}" ]; then RUN_ARGS+=(-e "AGY_LLM_GATEWAY_MODELS=$AGY_SANDBOX_GATEWAY_MODELS"); fi
  if [ -n "${AGY_SANDBOX_GATEWAY_TIER_PRO:-}" ]; then RUN_ARGS+=(-e "AGY_LLM_GATEWAY_TIER_PRO=$AGY_SANDBOX_GATEWAY_TIER_PRO"); fi
  if [ -n "${AGY_SANDBOX_GATEWAY_TIER_FLASH:-}" ]; then RUN_ARGS+=(-e "AGY_LLM_GATEWAY_TIER_FLASH=$AGY_SANDBOX_GATEWAY_TIER_FLASH"); fi
  if [ -n "${AGY_SANDBOX_GATEWAY_TIER_FLASH_LITE:-}" ]; then RUN_ARGS+=(-e "AGY_LLM_GATEWAY_TIER_FLASH_LITE=$AGY_SANDBOX_GATEWAY_TIER_FLASH_LITE"); fi
  if [ -n "${AGY_LLM_GATEWAY_CA_CERT:-}" ]; then RUN_ARGS+=(-e AGY_LLM_GATEWAY_CA_CERT); fi
  if [ -n "${AGY_SANDBOX_GATEWAY_WIRE_PROTOCOL:-}" ]; then RUN_ARGS+=(-e "AGY_LLM_GATEWAY_WIRE_PROTOCOL=$AGY_SANDBOX_GATEWAY_WIRE_PROTOCOL"); fi
  ;;
esac

echo "agy-sandbox: engine=$ENGINE backend=$BACKEND model=$MODEL" >&2
echo "agy-sandbox: workspace=$WORKSPACE" >&2
echo "agy-sandbox: run_dir=$RUN_DIR" >&2
echo "agy-sandbox: logs=$RUN_DIR/traces" >&2

set +e
"$ENGINE" "${RUN_ARGS[@]}" "$IMAGE" "${AGY_ARGS[@]}"
rc=$?
set -e

if [ "$INTERACTIVE" -eq 1 ]; then
  DUMP_DIR="${AGY_SANDBOX_DUMP_DIR:-${TMPDIR:-/tmp}/opencode/agy-sandbox-dumps}"
  if ! bash "$SCRIPT_DIR/dump.sh" --run-dir "$RUN_DIR" --workspace "$WORKSPACE" --name "${AGY_SANDBOX_NAME:-interactive}" --dump-dir "$DUMP_DIR"; then
    echo "WARN: interactive dump failed; raw data remains under $RUN_DIR" >&2
  fi
fi
exit "$rc"
