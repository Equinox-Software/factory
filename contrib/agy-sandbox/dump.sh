#!/usr/bin/env bash
# Package an interactive agy-sandbox run directory into a timestamped dump
# archive (local-only; the sandbox home/workspace can contain private state).
set -euo pipefail
# Raw sandbox home/workspace state is private to the owning user: never let the
# caller's umask publish dump dirs, archives, or digests group/world-accessible.
umask 077

RUN_DIR=""
WORKSPACE=""
NAME="interactive"
DUMP_DIR="${AGY_SANDBOX_DUMP_DIR:-${TMPDIR:-/tmp}/opencode/agy-sandbox-dumps}"
OUTPUT=""
SKIP_WORKSPACE=0
INCLUDE_CACHES=0

die() {
  echo "ERROR: $*" >&2
  exit 64
}

usage() {
  cat <<'EOF'
usage: dump.sh --run-dir DIR [options]

options:
  --run-dir DIR          agy-sandbox run directory containing home/ and traces/
  --workspace DIR        workspace directory to archive as workspace/ (default: <run-dir>/workspace)
  --name NAME            label in the dump filename and metadata (default: interactive)
  --dump-dir DIR         directory for the archive (default: $AGY_SANDBOX_DUMP_DIR or /tmp/opencode/agy-sandbox-dumps)
  --output FILE          explicit .tar.gz output path
  --skip-workspace       omit workspace/ from the dump (smaller; logs/state still included)
  --include-caches       include home/.cache, home/.local, and home/.npm in the dump
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
  --run-dir)
    [ "$#" -ge 2 ] || die "--run-dir needs a value"
    RUN_DIR="$2"; shift 2
    ;;
  --run-dir=*)
    RUN_DIR="${1#--run-dir=}"; shift
    ;;
  --workspace)
    [ "$#" -ge 2 ] || die "--workspace needs a value"
    WORKSPACE="$2"; shift 2
    ;;
  --workspace=*)
    WORKSPACE="${1#--workspace=}"; shift
    ;;
  --name)
    [ "$#" -ge 2 ] || die "--name needs a value"
    NAME="$2"; shift 2
    ;;
  --name=*)
    NAME="${1#--name=}"; shift
    ;;
  --dump-dir)
    [ "$#" -ge 2 ] || die "--dump-dir needs a value"
    DUMP_DIR="$2"; shift 2
    ;;
  --dump-dir=*)
    DUMP_DIR="${1#--dump-dir=}"; shift
    ;;
  --output)
    [ "$#" -ge 2 ] || die "--output needs a value"
    OUTPUT="$2"; shift 2
    ;;
  --output=*)
    OUTPUT="${1#--output=}"; shift
    ;;
  --skip-workspace)
    SKIP_WORKSPACE=1; shift
    ;;
  --include-caches)
    INCLUDE_CACHES=1; shift
    ;;
  -h | --help)
    usage; exit 0
    ;;
  *)
    die "unknown option '$1' (use --help)"
    ;;
  esac
done

[ -n "$RUN_DIR" ] || die "--run-dir is required"
[ -d "$RUN_DIR" ] || die "run directory not found: $RUN_DIR"
case "$NAME" in
'' | *[!a-z0-9-]*) die "bad name '$NAME' (lowercase a-z, 0-9, - only)" ;;
esac
RUN_DIR="$(cd "$RUN_DIR" && pwd -P)"
if [ -n "$WORKSPACE" ]; then
  [ -d "$WORKSPACE" ] || die "workspace directory not found: $WORKSPACE"
  WORKSPACE="$(cd "$WORKSPACE" && pwd -P)"
elif [ -d "$RUN_DIR/workspace" ]; then
  WORKSPACE="$RUN_DIR/workspace"
fi
mkdir -p "$DUMP_DIR"
DUMP_DIR="$(cd "$DUMP_DIR" && pwd -P)"
if [ -z "$OUTPUT" ]; then
  STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  while :; do
    TOKEN_PATH="$(mktemp "$DUMP_DIR/.dump-name.XXXXXX")"
    TOKEN="$(basename "$TOKEN_PATH")"
    TOKEN="${TOKEN#.dump-name.}"
    rm -f -- "$TOKEN_PATH"
    CANDIDATE="$DUMP_DIR/${STAMP}-${TOKEN}-${NAME}-dump.tar.gz"
    if [ ! -e "$CANDIDATE" ] && [ ! -L "$CANDIDATE" ] && [ ! -e "${CANDIDATE}.sha256" ] && [ ! -L "${CANDIDATE}.sha256" ]; then
      OUTPUT="$CANDIDATE"
      break
    fi
  done
fi
[ ! -d "$OUTPUT" ] || die "output path is a directory: $OUTPUT"
[ ! -d "${OUTPUT}.sha256" ] || die "checksum path is a directory: ${OUTPUT}.sha256"
mkdir -p "$(dirname "$OUTPUT")"
OUTPUT_DIR="$(cd "$(dirname "$OUTPUT")" && pwd -P)"
OUTPUT_ABS="$OUTPUT_DIR/$(basename "$OUTPUT")"

path_within() {
  case "$1" in
  "$2" | "$2"/*) return 0 ;;
  esac
  return 1
}

# If the output (and its sibling temp/meta paths) would sit inside an archived
# tree, stage the archive/metadata outside it so tar never walks its own inputs.
STAGE_OUTSIDE=0
TAR_EXCLUDES=()
if [ -n "$WORKSPACE" ] && [ "$SKIP_WORKSPACE" -eq 0 ] && path_within "$OUTPUT_ABS" "$WORKSPACE"; then
  STAGE_OUTSIDE=1
  REL="${OUTPUT_ABS#"$WORKSPACE"/}"
  if [ "$WORKSPACE" = "$RUN_DIR/workspace" ]; then
    TAR_EXCLUDES+=("workspace/$REL" "workspace/$REL.sha256")
  else
    TAR_EXCLUDES+=("./$REL" "./$REL.sha256")
  fi
fi
if [ -d "$RUN_DIR/home" ] && path_within "$OUTPUT_ABS" "$RUN_DIR/home"; then
  STAGE_OUTSIDE=1
  REL="${OUTPUT_ABS#"$RUN_DIR/home"/}"
  TAR_EXCLUDES+=("home/$REL" "home/$REL.sha256")
fi

STAGE_DIR=""
META_DIR=""
TAR_OUTPUT=""
TMP_OUTPUT=""
TMP_SHA=""

cleanup() {
  if [ -n "$STAGE_DIR" ]; then rm -rf -- "$STAGE_DIR"; fi
  if [ -n "$META_DIR" ]; then rm -rf -- "$META_DIR"; fi
  if [ -n "$TMP_OUTPUT" ]; then rm -f -- "$TMP_OUTPUT"; fi
  if [ -n "$TMP_SHA" ]; then rm -f -- "$TMP_SHA"; fi
}
trap cleanup EXIT INT TERM

if [ "$STAGE_OUTSIDE" -eq 1 ]; then
  STAGE_BASE="${TMPDIR:-/tmp}"
  if [ -n "$WORKSPACE" ] && path_within "$STAGE_BASE" "$WORKSPACE"; then STAGE_BASE="/tmp"; fi
  if [ -d "$RUN_DIR/home" ] && path_within "$STAGE_BASE" "$RUN_DIR/home"; then STAGE_BASE="/tmp"; fi
  STAGE_DIR="$(mktemp -d "$STAGE_BASE/agy-dump.XXXXXX")"
  META_DIR="$STAGE_DIR/meta"
  mkdir -p "$META_DIR"
  TAR_OUTPUT="$STAGE_DIR/archive.tar.gz"
else
  META_DIR="$(mktemp -d "${OUTPUT_ABS}.meta.XXXXXX")"
  TMP_OUTPUT="$(mktemp -- "${OUTPUT_ABS}.tmp.XXXXXX")"
  chmod 0600 "$TMP_OUTPUT"
fi
python3 - "$META_DIR/dump.meta.json" "$NAME" "$RUN_DIR" "$OUTPUT" <<'PYEOF'
import json
import os
import sys
import time

meta_path, name, run_dir, output = sys.argv[1:5]
flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(meta_path, flags, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    json.dump(
        {
            "name": name,
            "run_dir": run_dir,
            "output": output,
            "created_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "kind": "interactive-dump",
        },
        handle,
        indent=2,
        sort_keys=True,
    )
    handle.write("\n")
PYEOF

if [ "$STAGE_OUTSIDE" -eq 1 ]; then
  TAR_ARGS=(-czf "$TAR_OUTPUT" -C "$META_DIR")
else
  TAR_ARGS=(-czf - -C "$META_DIR")
fi
TAR_ARGS+=(--anchored)
if [ "${#TAR_EXCLUDES[@]}" -gt 0 ]; then TAR_ARGS+=(--no-wildcards); fi
if [ "$INCLUDE_CACHES" -eq 0 ]; then
  TAR_ARGS+=(--exclude=home/.cache --exclude=home/.local --exclude=home/.npm)
fi
if [ "${#TAR_EXCLUDES[@]}" -gt 0 ]; then
  for EXCLUDE_PATTERN in "${TAR_EXCLUDES[@]}"; do TAR_ARGS+=("--exclude=$EXCLUDE_PATTERN"); done
fi
TAR_ARGS+=(dump.meta.json)
if [ -d "$RUN_DIR/home" ]; then TAR_ARGS+=(-C "$RUN_DIR" home); fi
if [ -d "$RUN_DIR/traces" ]; then TAR_ARGS+=(-C "$RUN_DIR" traces); fi
if [ "$SKIP_WORKSPACE" -eq 0 ] && [ -n "$WORKSPACE" ]; then
  if [ "$WORKSPACE" = "$RUN_DIR/workspace" ]; then
    TAR_ARGS+=(-C "$RUN_DIR" workspace)
  else
    TAR_ARGS+=(-C "$WORKSPACE" --transform='flags=rh;s,^\.,workspace,' .)
  fi
fi
if [ "$STAGE_OUTSIDE" -eq 1 ]; then
  tar "${TAR_ARGS[@]}"
  TMP_OUTPUT="$(mktemp -- "${OUTPUT_ABS}.tmp.XXXXXX")"
  chmod 0600 "$TMP_OUTPUT"
  python3 -c 'import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
flags = os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(dst, flags)
with os.fdopen(fd, "wb") as out, open(src, "rb") as inp:
    shutil.copyfileobj(inp, out, 1024 * 1024)
' "$TAR_OUTPUT" "$TMP_OUTPUT"
else
  tar "${TAR_ARGS[@]}" | python3 -c 'import os, shutil, sys
dst = sys.argv[1]
flags = os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(dst, flags)
with os.fdopen(fd, "wb") as out:
    shutil.copyfileobj(sys.stdin.buffer, out, 1024 * 1024)
' "$TMP_OUTPUT"
fi
SHA="$(sha256sum "$TMP_OUTPUT" | awk '{print $1}')"
TMP_SHA="$(mktemp -- "${OUTPUT_ABS}.sha256.tmp.XXXXXX")"
chmod 0600 "$TMP_SHA"
python3 -c 'import os, sys
path, digest, name = sys.argv[1], sys.argv[2], sys.argv[3]
flags = os.O_WRONLY | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(path, flags)
with os.fdopen(fd, "w", encoding="utf-8") as handle:
    handle.write(f"{digest}  {name}\n")
' "$TMP_SHA" "$SHA" "$(basename "$OUTPUT_ABS")"
mv -fT "$TMP_OUTPUT" "$OUTPUT_ABS"
TMP_OUTPUT=""
mv -fT "$TMP_SHA" "${OUTPUT_ABS}.sha256"
TMP_SHA=""
echo "dump: $OUTPUT"
echo "sha256: $SHA"
