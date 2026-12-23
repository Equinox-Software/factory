#!/usr/bin/env bash
# android-preview - run an Android APK headlessly in apksim, drive it and save
# screenshots + UI dumps. No emulator, no KVM needed.
#
# Usage:
#   android-preview.sh APP.apk [--drive 'CMD' ...] [--port N] [--keep]
#
#   --drive 'CMD'  one apksim control command, repeatable. Examples:
#                    'wait 3000'          give the app time to settle
#                    'permission allow'   answer a permission request
#                    'nodes'              print every UI node with bounds
#                    'ui tree /work/tree.json'
#                    'tap-text Connect'   tap by label (first match!)
#                    'tap 411 1036'       tap device pixels
#                    'type admin'         type into the focused field
#                    'shot /work/home.png'
#                  Without --drive the script captures the first frame.
#   --port N       control port (default: 7400)
#   --keep         leave the instance running for further drive.py commands
#
# Env: OUT (default /tmp/opencode/android-preview) holds the APK, screenshots,
#      the UI tree and the instance log. APKSIM_IMAGE selects another image.
#
# Examples:
#   android-preview.sh app-debug.apk
#   android-preview.sh app-debug.apk --drive 'permission allow' --drive 'wait 3000' \
#     --drive 'shot /work/home.png' --drive 'nodes'
set -euo pipefail

OUT="${OUT:-/tmp/opencode/android-preview}"
DRIVE=()
PORT=7400
KEEP=0
APK=""

while [ $# -gt 0 ]; do
    case "$1" in
        --drive) DRIVE+=("$2"); shift 2 ;;
        --port) PORT="$2"; shift 2 ;;
        --keep) KEEP=1; shift ;;
        *) APK="$1"; shift ;;
    esac
done
[ -n "$APK" ] && [ -f "$APK" ] || { echo "usage: android-preview.sh APP.apk [--drive 'CMD' ...]" >&2; exit 2; }

mkdir -p "$OUT"
APK_NAME="$(basename "$APK")"
cp -f "$APK" "$OUT/$APK_NAME"

NAME="android-preview-$$"
LOG="$OUT/instance.log"
cleanup() {
    if [ "$KEEP" != 1 ]; then
        podman rm -f "$NAME" > /dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

# Start the instance with the control channel published on loopback.
# APKSIM_WORKDIR pins /work to OUT, so every relative path (the APK, shots,
# ui tree dumps) resolves there no matter where the script is called from.
APKSIM_WORKDIR="$OUT" APKSIM_PODMAN_ARGS="--name $NAME -d -p 127.0.0.1:$PORT:$PORT" \
    apksim --control "$PORT" --control-bind 0.0.0.0 "$APK_NAME" > /dev/null

# Wait for the app's first frame (the port proxy accepts earlier than the app).
for _ in $(seq 1 120); do
    if podman logs "$NAME" 2>&1 | grep -q 'first-frame'; then break; fi
    sleep 1
done
podman logs "$NAME" > "$LOG" 2>&1 || true
if ! grep -q 'first-frame' "$LOG"; then
    echo "app did not reach its first frame, see $LOG" >&2
    exit 1
fi

# Permission requests are logged; answer them before driving if the script says so.
if grep -q 'permission request waiting' "$LOG" && [[ ! " ${DRIVE[*]} " =~ "permission" ]]; then
    echo "note: the app is waiting for a permission - add --drive 'permission allow' (or deny)" >&2
fi

# drive.py lives next to this script (extracted from the apksim image).
DRIVE_PY="$(dirname "$(readlink -f "$0")")/drive.py"

if [ ${#DRIVE[@]} -eq 0 ]; then
    DRIVE=('wait 1000' 'shot /work/first-frame.png')
fi
python3 "$DRIVE_PY" "$PORT" "${DRIVE[@]}"

if [ "$KEEP" = 1 ]; then
    echo "instance '$NAME' left running on port $PORT - drive it with:"
    echo "  python3 $DRIVE_PY $PORT 'nodes' 'shot /work/x.png' 'quit'"
    echo "  podman rm -f $NAME   # when done"
else
    python3 "$DRIVE_PY" "$PORT" 'quit' > /dev/null 2>&1 || true
fi

echo "output in $OUT"
